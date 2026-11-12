// AI-created: company=OpenAI; model=unknown; agent=Codex; date=2026-10-14
/**
 * 微信登录、游戏 HTTP 请求、隐私授权及会话缓存。
 * 页面负责展示和交互；服务器负责身份校验、任务状态和打卡结果。
 * AppSecret、微信 access_token 及模型配置均留在服务器，前端保存游戏会话。
 */
const SERVICE_URL = 'https://spell.haarry.top'
const { locationAccuracy } = require('./location')
const PLAYER_KEY = 'game.player'
// 一个运行周期共用登录 Promise，避免多个页面同时用不同 code 重复创建登录请求。
let pendingPlayer
let loggedIn = false
function errorText(error) { return error.errMsg || error.message || '操作失败，请重试' }
/** 将微信 success/fail 回调包装成 Promise；options 中的参数原样传给对应接口。 */
function invoke(name, options = {}) {
  return new Promise((resolve, reject) => wx[name]({ ...options, success: resolve, fail: reject }))
}
function player() { return wx.getStorageSync(PLAYER_KEY) || null }
function savePlayer(value) { wx.setStorageSync(PLAYER_KEY, value) }

/**
 * wx.request 的 HTTP 非 2xx 也进入 success，因此在这里统一检查状态码。
 * uploadFile 的 data 通常为 JSON 字符串；普通 request 通常已解析成对象。
 * 当前会话收到 401 时清除缓存，下次 ensurePlayer 将重新调用微信登录。
 */
function response(result, token) {
  let body
  try { body = typeof result.data === 'string' ? JSON.parse(result.data) : result.data } catch (error) {
    throw new Error('服务返回无效内容（HTTP ' + result.statusCode + '）')
  }
  if (result.statusCode < 200 || result.statusCode >= 300) {
    if (result.statusCode === 401 && token && player()?.token === token) wx.removeStorageSync(PLAYER_KEY)
    const detail = body && body.detail
    const error = new Error(typeof detail === 'string' ? detail
      : Array.isArray(detail) ? detail.map(item => item.msg).join('；') : '请求失败（HTTP ' + result.statusCode + '）')
    error.statusCode = result.statusCode
    throw error
  }
  return body
}

function call(name, options, token) {
  return new Promise((resolve, reject) => wx[name]({
    ...options,
    success: result => { try { resolve(response(result, token)) } catch (error) { reject(error) } },
    fail: reject
  }))
}
/** 游戏 API 统一挂在 /api 下；登录提交微信 code，其余身份请求携带游戏 Bearer 会话。 */
function request(path, options = {}) {
  const current = path === '/login' ? null : player()
  return call('request', { url: SERVICE_URL + '/api' + path, ...options,
    header: { 'content-type': 'application/json', ...(current ? { Authorization: 'Bearer ' + current.token } : {}) } }, current && current.token)
}
/**
 * 缓存用于业务请求，首次进入当前运行周期仍向微信获取新的临时 code。
 * OpenID 由服务器换取，客户端不能指定玩家身份；失败后清空 pending 供用户重试。
 */
async function ensurePlayer() {
  const current = player()
  if (current && loggedIn) return current
  if (!pendingPlayer) {
    pendingPlayer = invoke('login').then(({ code }) => {
      if (!code) throw new Error('未获取到微信登录凭证，请重试')
      return request('/login', { method: 'POST', data: { code } })
    }).then(value => { savePlayer(value); loggedIn = true; return value })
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
  await invoke('requirePrivacyAuthorize')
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
  return invoke('getLocation', { type: 'gcj02', isHighAccuracy: true })
}
function upload(taskId, filePath, position, version) {
  const current = player()
  // version 固定为开始录音时看到的任务版本；提交文字或本地判断不能代替音频验证。
  return call('uploadFile', { url: SERVICE_URL + '/api/tasks/' + taskId + '/checkins', filePath, name: 'file',
    header: { Authorization: 'Bearer ' + current.token },
    formData: { version: String(version), latitude: String(position.latitude), longitude: String(position.longitude),
      accuracy: String(locationAccuracy(position)) } }, current.token)
}
async function uploadAvatar(filePath) {
  const current = player()
  const result = await call('uploadFile', { url: SERVICE_URL + '/api/me/avatar', filePath, name: 'file',
    header: { Authorization: 'Bearer ' + current.token } }, current.token)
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
module.exports = { SERVICE_URL, errorText, invoke, player, ensurePlayer,
  request, authorize, location, upload, uploadAvatar, updatePlayerProfile }
