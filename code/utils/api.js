// AI-created: company=OpenAI; model=unknown; agent=Codex; date=2026-10-14
/**
 * 微信登录、个人打卡 HTTP 请求、隐私授权及会话缓存。
 */
const { BUILD_TARGET, V1_URL, resolveService } = require('./service-config')
const SERVICE_URL = resolveService(wx)
const EDITION_HEADER = { 'X-Client-Protocol': '2', 'X-Client-Edition': 'personal' }
const PLAYER_KEY = 'game.player.personal' + (SERVICE_URL === V1_URL ? '' : '@' + SERVICE_URL)
const CHECKIN_KEY = 'game.pendingCheckin.personal' + (SERVICE_URL === V1_URL ? '' : '@' + SERVICE_URL)
const CAPABILITIES_KEY = 'game.capabilities.personal' + (SERVICE_URL === V1_URL ? '' : '@' + SERVICE_URL)
const { isCoordinate, locationAccuracy } = require('./location')

let pendingPlayer
let loggedIn = false
let pendingCapabilities
let cachedCapabilities = null
let privacyAuthorized = false

function errorText(error) {
  const message = String(error?.errMsg || error?.message || '')
  if (/requirePrivacyAuthorize:/i.test(message)) return '请阅读并同意小程序隐私保护指引，再重新操作。'
  if (/[\u3400-\u9fff]/.test(message) && !/^(请求失败|服务返回无效内容)（HTTP /.test(message)) return message
  if (/stop failed/i.test(message)) return '停止录音失败，请再次停止。'
  if (/^getLocation:/i.test(message)) return '暂时无法获取当前位置，请检查手机的定位服务后再试。'
  if (/^chooseLocation:/i.test(message)) return '暂时无法打开地图选点，请稍后重新选择。'
  if (/^openLocation:/i.test(message)) return '暂时无法打开地点地图，请稍后再试。'
  if (/^login:/i.test(message) || error?.statusCode === 401) return '微信登录未完成，请重试以恢复登录。'
  if (/timeout|timed out/i.test(message) || error?.statusCode === 504) return '请求超时，请检查网络后重试。'
  if (/network|offline|connection|request:fail|uploadFile:fail/i.test(message)) return '连接失败，请检查网络后重试。'
  if (error?.statusCode >= 500) return '服务暂时不可用，请稍后重试。'
  if (error?.statusCode === 403) return '当前账号无法执行此操作。'
  if (error?.statusCode === 404) return '这项打卡记录不存在，请返回列表查看。'
  return '操作未能完成，请重试。'
}

function invoke(name, options = {}) {
  return new Promise((resolve, reject) => wx[name]({ ...options, success: resolve, fail: reject }))
}

function player() { return wx.getStorageSync(PLAYER_KEY) || null }
function savePlayer(value) { wx.setStorageSync(PLAYER_KEY, value) }

function responseError(message, statusCode) {
  const error = new Error(message)
  error.statusCode = statusCode
  return error
}

function response(result, authorization) {
  const current = player()
  if (result.statusCode === 401 && current && authorization === 'Bearer ' + current.token) {
    loggedIn = false
    wx.removeStorageSync(PLAYER_KEY)
  }
  let body
  try { body = typeof result.data === 'string' ? JSON.parse(result.data) : result.data } catch (error) {
    throw responseError('服务返回无效内容（HTTP ' + result.statusCode + '）', result.statusCode)
  }
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw responseError('服务返回格式无效', result.statusCode)
  if (result.statusCode < 200 || result.statusCode >= 300) {
    const detail = body && body.detail
    if (body.code === 'UPGRADE_REQUIRED') {
      cachedCapabilities = null
      wx.removeStorageSync(CAPABILITIES_KEY)
    }
    const messages = Array.isArray(detail) ? [...new Set(detail.filter(item => item && typeof item.msg === 'string')
      .map(item => /[\u3400-\u9fff]/.test(item.msg) ? item.msg : '提交参数有误，请重试'))].join('；') : ''
    const error = responseError(typeof detail === 'string' ? detail : messages || '请求失败（HTTP ' + result.statusCode + '）', result.statusCode)
    error.code = body.code
    error.validationErrors = Array.isArray(detail) ? detail : []
    throw error
  }
  return body
}

function call(name, options) {
  return new Promise((resolve, reject) => wx[name]({
    ...options,
    success: result => { try { resolve(response(result, options.header && options.header.Authorization)) } catch (error) { reject(error) } },
    fail: reject
  }))
}

function validCapabilities(health, required) {
  return !!(health && health.ok === true && Array.isArray(health.protocols) && health.protocols.includes(2)
    && Array.isArray(health.capabilities) && required.every(name => health.capabilities.includes(name)))
}

async function requireCapabilities(required) {
  const saved = cachedCapabilities || wx.getStorageSync(CAPABILITIES_KEY) || null
  if (validCapabilities(saved, required)) {
    cachedCapabilities = saved
    return saved
  }
  if (!pendingCapabilities) {
    pendingCapabilities = call('request', { url: SERVICE_URL + '/api/health', method: 'GET', timeout: 10000,
      header: EDITION_HEADER }).catch(() => { throw responseError('无法连接打卡服务，请检查网络后重试', 503) })
      .finally(() => { pendingCapabilities = null })
  }
  const health = await pendingCapabilities
  if (!health || health.ok !== true) throw responseError('无法确认服务状态，请稍后重试', 503)
  if (Array.isArray(health.protocols) && health.protocols.includes(2) && Array.isArray(health.capabilities)) {
    cachedCapabilities = health
    wx.setStorageSync(CAPABILITIES_KEY, health)
  }
  if (!validCapabilities(health, required)) {
    const error = responseError('服务版本暂不支持此操作，请稍后再试', 409)
    error.code = 'UPGRADE_REQUIRED'
    throw error
  }
  return health
}

async function request(path, options = {}) {
  if (options.method && options.method !== 'GET' && /^\/tasks(?:\/|$)/.test(path)) {
    const required = ['task_management']
    if (options.data && options.data.allow_repeat) required.push('repeat_checkins')
    await requireCapabilities(required)
  }
  const current = path === '/login' ? null : player()
  return call('request', { url: SERVICE_URL + '/api' + path, ...options,
    header: { 'content-type': 'application/json', ...EDITION_HEADER, ...(current ? { Authorization: 'Bearer ' + current.token } : {}) } })
}

function validPlayer(value) {
  return !!(value && Number.isSafeInteger(value.id) && value.id > 0 && typeof value.token === 'string' && value.token.trim()
    && value.identity_mode === 'wechat')
}

async function ensurePlayer() {
  const current = player()
  if (current && (loggedIn || validPlayer(current))) {
    loggedIn = true
    return current
  }
  if (!pendingPlayer) {
    pendingPlayer = invoke('login').then(({ code }) => {
      if (!code) throw new Error('未获取到微信登录凭证，请重试')
      return request('/login', { method: 'POST', data: { code } })
    }).then(value => {
      if (!validPlayer(value)) throw new Error('登录服务返回格式无效，请重试')
      savePlayer(value)
      loggedIn = true
      return value
    })
      .finally(() => { pendingPlayer = null })
  }
  return pendingPlayer
}

async function authorize(scope) {
  if (!privacyAuthorized) {
    await invoke('requirePrivacyAuthorize')
    privacyAuthorized = true
  }
  const { authSetting } = await invoke('getSetting')
  const denied = () => Object.assign(new Error(
    (scope === 'scope.record' ? '麦克风' : '位置') + '权限已关闭，请点击权限设置开启'), { permissionScope: scope })
  if (authSetting[scope] === false) throw denied()
  if (!authSetting[scope]) {
    try { await invoke('authorize', { scope }) }
    catch (error) {
      if (/auth deny|auth denied/i.test(error.errMsg || '')) throw denied()
      throw error
    }
  }
}

async function location() {
  await authorize('scope.userLocation')
  const position = await invoke('getLocation', { type: 'gcj02', isHighAccuracy: true })
  if (!isCoordinate(position)) throw new Error('定位返回了无效的经纬度，请重新定位')
  return position
}

async function upload(taskId, filePath, position, version, requestId) {
  const current = player()
  await requireCapabilities(['idempotency'])
  if (!current || !player() || player().token !== current.token) throw responseError('登录状态已变化，请重新登录', 401)
  return call('uploadFile', { url: SERVICE_URL + '/api/tasks/' + taskId + '/checkins', filePath, name: 'file',
    header: { Authorization: 'Bearer ' + current.token, ...EDITION_HEADER },
    formData: { version: String(version), latitude: String(position.latitude), longitude: String(position.longitude),
      accuracy: String(locationAccuracy(position)), request_id: requestId } })
}

function newRequestId() {
  const counter = (Number(wx.getStorageSync('game.checkinSequence')) || 0) + 1
  wx.setStorageSync('game.checkinSequence', counter)
  return Date.now().toString(36) + '_' + counter.toString(36) + '_' + Math.random().toString(36).slice(2)
}

function pendingCheckin(taskId) {
  const current = player()
  const values = wx.getStorageSync(CHECKIN_KEY) || {}
  return current ? values[current.id + ':' + taskId] || null : null
}

function saveCheckin(value) {
  const values = wx.getStorageSync(CHECKIN_KEY) || {}
  values[player().id + ':' + value.taskId] = { ...value, playerId: player().id }
  wx.setStorageSync(CHECKIN_KEY, values)
}

function clearCheckin(requestId) {
  const values = wx.getStorageSync(CHECKIN_KEY) || {}
  Object.keys(values).forEach(key => { if (values[key].requestId === requestId) delete values[key] })
  wx.setStorageSync(CHECKIN_KEY, values)
}

module.exports = { SERVICE_URL, BUILD_TARGET, errorText, invoke, player, savePlayer, ensurePlayer,
  requireCapabilities, newRequestId, pendingCheckin, saveCheckin, clearCheckin,
  request, authorize, location, upload }
