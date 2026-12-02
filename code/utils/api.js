// AI-created: company=OpenAI; model=unknown; agent=Codex; date=2026-10-14
/**
 * 微信登录、游戏 HTTP 请求、隐私授权及会话缓存。
 * 页面负责展示和交互；服务器负责身份校验、任务状态和打卡结果。
 * AppSecret、微信 access_token 及模型配置均留在服务器，前端保存游戏会话。
 */
const { BUILD_TARGET, V1_URL, resolveService } = require('./service-config')
const SERVICE_URL = resolveService(wx)
const PLAYER_KEY = 'game.player' + (SERVICE_URL === V1_URL ? '' : '@' + SERVICE_URL)
const CHECKIN_KEY = 'game.pendingCheckin' + (SERVICE_URL === V1_URL ? '' : '@' + SERVICE_URL)
const CAPABILITIES_KEY = 'game.capabilities' + (SERVICE_URL === V1_URL ? '' : '@' + SERVICE_URL)
const { isCoordinate, locationAccuracy } = require('./location')
// 共用登录、能力检测与并发读取 Promise，优先复用本机缓存以减少网络往返。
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
  if (error?.statusCode === 404) return '这项内容可能已移除，请返回列表查看。'
  return '操作未能完成，请重试。'
}
/** 将微信 success/fail 回调包装成 Promise；options 中的参数原样传给对应接口。 */
function invoke(name, options = {}) {
  return new Promise((resolve, reject) => wx[name]({ ...options, success: resolve, fail: reject }))
}
function player() { return wx.getStorageSync(PLAYER_KEY) || null }
function savePlayer(value) { wx.setStorageSync(PLAYER_KEY, value) }

/**
 * wx.request 的 HTTP 非 2xx 也进入 success，因此在这里统一检查状态码。
 * uploadFile 的 data 通常为 JSON 字符串；普通 request 通常已解析成对象。
 * 401 清除缓存，下次 ensurePlayer 将重新调用微信登录。
 */
function responseError(message, statusCode) {
  const error = new Error(message)
  error.statusCode = statusCode
  return error
}
function response(result, authorization) {
  // 过期请求只能使它实际携带的会话失效，不能清掉随后建立的新身份。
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
    const unsupported = Array.isArray(detail) && detail.some(item => item && item.type === 'extra_forbidden'
      && Array.isArray(item.loc) && ['title', 'participant_limit', 'visibility', 'recipient_ids', 'allow_repeat'].includes(item.loc[item.loc.length - 1]))
    if (unsupported) {
      cachedCapabilities = null
      wx.removeStorageSync(CAPABILITIES_KEY)
      const error = responseError('服务器版本较旧，暂不支持此功能，请联系管理员升级', result.statusCode)
      error.code = 'UPGRADE_REQUIRED'
      throw error
    }
    if (body.code === 'UPGRADE_REQUIRED') {
      cachedCapabilities = null
      wx.removeStorageSync(CAPABILITIES_KEY)
    }
    const messages = Array.isArray(detail) ? [...new Set(detail.filter(item => item && typeof item.msg === 'string')
      .map(item => /[\u3400-\u9fff]/.test(item.msg) ? item.msg : '输入参数有误，请检查后重试'))].join('；') : ''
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
/** 游戏 API 统一挂在 /api 下；登录提交微信 code，其余身份请求携带游戏 Bearer 会话。 */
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
      header: { 'X-Client-Protocol': '2' } }).catch(() => { throw responseError('无法确认服务器版本，请检查网络后重试', 503) })
      .finally(() => { pendingCapabilities = null })
  }
  const health = await pendingCapabilities
  if (!health || health.ok !== true) throw responseError('无法确认服务器版本，请稍后重试', 503)
  if (Array.isArray(health.protocols) && health.protocols.includes(2) && Array.isArray(health.capabilities)) {
    cachedCapabilities = health
    wx.setStorageSync(CAPABILITIES_KEY, health)
  }
  if (!validCapabilities(health, required)) {
    const error = responseError('服务器版本较旧，暂不支持此功能，请联系管理员升级', 409)
    error.code = 'UPGRADE_REQUIRED'
    throw error
  }
  return health
}
function validateRankings(result, metric) {
  const scoreField = metric === 'checkins' ? 'checkin_count' : 'completed_task_count'
  const validCount = value => Number.isSafeInteger(value) && value >= 0
  const validRow = row => row && Number.isSafeInteger(row.id) && row.id > 0 && Number.isSafeInteger(row.rank) && row.rank > 0
    && validCount(row.completed_task_count) && validCount(row.checkin_count) && row.checkin_count >= row.completed_task_count
    && validCount(row.score) && row.score === row[scoreField]
  if (!result || result.metric !== metric || !Array.isArray(result.players) || !validCount(result.total_count)
    || !Number.isSafeInteger(result.limit) || result.limit < 1 || result.players.length > result.limit || !result.players.every(validRow)
    || (result.my_rank !== null && !validRow(result.my_rank))) throw new Error('排行榜统计口径或数据格式不一致，请联系管理员检查服务版本')
  return result
}
async function request(path, options = {}) {
  if (options.method && options.method !== 'GET' && /^\/tasks(?:\/|$)/.test(path)) {
    const required = ['task_management']
    if ((options.data && options.data.visibility === 'directed') || path.endsWith('/assignment')) required.push('directed_tasks')
    if (options.data && options.data.allow_repeat) required.push('repeat_checkins')
    await requireCapabilities(required)
  }
  const current = path === '/login' ? null : player()
  return call('request', { url: SERVICE_URL + '/api' + path, ...options,
    header: { 'content-type': 'application/json', 'X-Client-Protocol': '2', ...(current ? { Authorization: 'Bearer ' + current.token } : {}) } })
}
function validPlayer(value) {
  return !!(value && Number.isSafeInteger(value.id) && value.id > 0 && typeof value.token === 'string' && value.token.trim()
    && typeof value.nickname === 'string' && value.identity_mode === 'wechat')
}
/**
 * 本机已保存完整微信玩家会话时直接复用，收到 401 后清空并重新向微信换取临时 code。
 */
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
/**
 * 隐私指引同意与 scope 授权是两个步骤，前者由微信官方隐私弹窗处理。
 * 用户明确拒绝过 scope 时提示前往设置，避免反复唤起无效授权弹窗。
 * 后台所需声明和申请文案见 docs/微信后台配置清单.md。
 */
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
  // GCJ-02 与微信选点、地图及服务器距离计算一致；高精度定位可能增加等待时间。
  const position = await invoke('getLocation', { type: 'gcj02', isHighAccuracy: true })
  if (!isCoordinate(position)) throw new Error('定位返回了无效的经纬度，请重新定位')
  return position
}
async function upload(taskId, filePath, position, version, requestId) {
  const current = player()
  await requireCapabilities(['idempotency'])
  if (!current || !player() || player().token !== current.token) throw responseError('登录状态已变化，请重新登录', 401)
  // version 固定为开始录音时看到的任务版本；提交文字或本地判断不能代替音频验证。
  return call('uploadFile', { url: SERVICE_URL + '/api/tasks/' + taskId + '/checkins', filePath, name: 'file',
    header: { Authorization: 'Bearer ' + current.token, 'X-Client-Protocol': '2' },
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
async function uploadAvatar(filePath) {
  const current = player()
  const result = await call('uploadFile', { url: SERVICE_URL + '/api/me/avatar', filePath, name: 'file',
    header: { Authorization: 'Bearer ' + current.token } })
  const cached = player()
  if (cached && cached.token === current.token) savePlayer({ ...cached, avatar_url: result.avatar_url })
  return result
}
async function updatePlayerProfile({ nickname }) {
  const current = player()
  const result = await request('/me', { method: 'PATCH', data: { nickname } })
  const cached = player()
  if (current && cached && cached.token === current.token) savePlayer({ ...cached, nickname: result.nickname })
  return result
}
module.exports = { SERVICE_URL, BUILD_TARGET, errorText, invoke, player, savePlayer, ensurePlayer,
  requireCapabilities, validateRankings, newRequestId, pendingCheckin, saveCheckin, clearCheckin,
  request, authorize, location, upload, uploadAvatar, updatePlayerProfile }
