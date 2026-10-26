// AI-created: company=OpenAI; model=unknown; agent=Codex; date=2026-10-14
/**
 * 小程序公共边界：微信登录、游戏 HTTP 请求、隐私授权及全局录音管理。
 * 页面负责展示和交互；服务器负责身份校验、任务状态和打卡结果。
 * AppSecret、微信 access_token 及模型配置均留在服务器，前端保存游戏会话。
 */
const DEFAULT_SERVICE_URL = 'https://spell.haarry.top'
function serviceUrl() {
  if (typeof wx.getAccountInfoSync !== 'function' || wx.getAccountInfoSync().miniProgram.envVersion !== 'develop') return DEFAULT_SERVICE_URL
  const value = wx.getStorageSync('game.integrationServiceUrl')
  const local = typeof value === 'string' && value.match(/^http:\/\/127\.0\.0\.1:(\d{1,5})$/)
  return (local && Number(local[1]) > 0 && Number(local[1]) <= 65535) || value === 'https://spell-v2-test.haarry.top' ? value : DEFAULT_SERVICE_URL
}
const SERVICE_URL = serviceUrl()
const PLAYER_KEY = 'game.player' + (SERVICE_URL === DEFAULT_SERVICE_URL ? '' : '@' + SERVICE_URL)
const THEME_KEY = 'game.glassTheme'
const CHECKIN_KEY = 'game.pendingCheckin' + (SERVICE_URL === DEFAULT_SERVICE_URL ? '' : '@' + SERVICE_URL)
const { isCoordinate, positionAccuracy } = require('./location')
// 一个运行周期共用登录 Promise，避免多个页面同时用不同 code 重复创建登录请求。
let pendingPlayer
let loggedIn = false
let pendingCapabilities
let recorderManager
let recorderOwner

/**
 * RecorderManager 是小程序级单例，监听器也在此统一注册。
 * 事件发给发起本次录音的页面，避免基础验证和游戏页收到彼此的录音。
 */
function getRecorder() {
  if (!recorderManager) {
    recorderManager = wx.getRecorderManager()
    // RecorderManager 无 off 接口，跨页面复用一组监听并按录音归属分发。
    ;['Start', 'Stop', 'Error', 'InterruptionBegin', 'Pause'].forEach(event => {
      recorderManager['on' + event](result => {
        const owner = recorderOwner
        // 先释放归属，再通知原页面，页面才能在停止回调后启动下一次录音。
        if (event === 'Stop' || event === 'Error') recorderOwner = null
        if (owner && !owner._destroyed) owner._recorderHandlers[event](result)
      })
    })
  }
  return recorderManager
}
function getRecorderOwner() { return recorderOwner }
// 页面启动失败时按归属释放，防止清掉另一个页面持有的录音。
function releaseRecorder(owner) { if (recorderOwner === owner) recorderOwner = null }
function startRecorder(owner, options) {
  if (recorderOwner) throw new Error('上一段录音正在停止，请稍后重试')
  const manager = getRecorder()
  recorderOwner = owner
  try { manager.start(options) } catch (error) { releaseRecorder(owner); throw error }
}

function errorText(error) { return error.errMsg || error.message || '操作失败，请重试' }
/** 将微信 success/fail 回调包装成 Promise；options 中的参数原样传给对应接口。 */
function invoke(name, options = {}) {
  return new Promise((resolve, reject) => wx[name]({ ...options, success: resolve, fail: reject }))
}
function player() { return wx.getStorageSync(PLAYER_KEY) || null }
function savePlayer(value) { wx.setStorageSync(PLAYER_KEY, value) }

/** 外观偏好保存在当前设备，未设置时使用简洁样式；页面显示时同步读取。 */
function isGlassTheme() { return wx.getStorageSync(THEME_KEY) === true }
function applyTheme(page) {
  const glassTheme = isGlassTheme()
  page.setData({ glassTheme })
  wx.setNavigationBarColor({ frontColor: '#000000', backgroundColor: glassTheme ? '#eff8f6' : '#ffffff' })
  wx.setTabBarStyle({ backgroundColor: glassTheme ? '#f4faf8' : '#ffffff' })
}
function setGlassTheme(enabled, page) {
  wx.setStorageSync(THEME_KEY, enabled)
  applyTheme(page)
}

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
      && Array.isArray(item.loc) && ['participant_limit', 'visibility', 'recipient_ids', 'allow_repeat'].includes(item.loc[item.loc.length - 1]))
    if (unsupported) {
      const error = responseError('服务器版本较旧，暂不支持此功能，请联系管理员升级', result.statusCode)
      error.code = 'UPGRADE_REQUIRED'
      throw error
    }
    const messages = Array.isArray(detail) ? [...new Set(detail.filter(item => item && typeof item.msg === 'string')
      .map(item => /[\u3400-\u9fff]/.test(item.msg) ? item.msg : '输入参数有误，请检查后重试'))].join('；') : ''
    const error = responseError(typeof detail === 'string' ? detail : messages || '请求失败（HTTP ' + result.statusCode + '）', result.statusCode)
    error.code = body.code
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
async function requireCapabilities(required) {
  if (!pendingCapabilities) {
    pendingCapabilities = call('request', { url: SERVICE_URL + '/api/health', method: 'GET', timeout: 10000,
      header: { 'X-Client-Protocol': '2' } }).catch(() => { throw responseError('无法确认服务器版本，请检查网络后重试', 503) })
      .finally(() => { pendingCapabilities = null })
  }
  const health = await pendingCapabilities
  if (!health || health.ok !== true) throw responseError('无法确认服务器版本，请稍后重试', 503)
  if (!Array.isArray(health.protocols) || !health.protocols.includes(2) || !Array.isArray(health.capabilities)
    || required.some(name => !health.capabilities.includes(name))) {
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
    || result.limit !== 50 || result.players.length > result.limit || !result.players.every(validRow)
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
    }).then(value => {
      if (!Number.isSafeInteger(value.id) || value.id <= 0 || typeof value.token !== 'string' || !value.token.trim()
        || typeof value.nickname !== 'string' || value.identity_mode !== 'wechat') throw new Error('登录服务返回格式无效，请重试')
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
  await invoke('requirePrivacyAuthorize')
  const { authSetting } = await invoke('getSetting')
  if (authSetting[scope] === false) throw new Error('权限已被拒绝，请在设置中开启相应权限')
  if (!authSetting[scope]) await invoke('authorize', { scope })
}
async function location() {
  await authorize('scope.userLocation')
  // GCJ-02 与微信选点、地图及服务器距离计算一致；高精度定位可能增加等待时间。
  const position = await invoke('getLocation', { type: 'gcj02', isHighAccuracy: true })
  if (!isCoordinate(position)) throw new Error('定位返回了无效的经纬度，请重新定位')
  return position
}
async function chooseLocation() {
  await authorize('scope.userLocation')
  return invoke('chooseLocation')
}
async function upload(taskId, filePath, position, version, requestId) {
  const current = player()
  await requireCapabilities(['idempotency'])
  if (!current || !player() || player().token !== current.token) throw responseError('登录状态已变化，请重新登录', 401)
  // version 固定为开始录音时看到的任务版本；提交文字或本地判断不能代替音频验证。
  return call('uploadFile', { url: SERVICE_URL + '/api/tasks/' + taskId + '/checkins', filePath, name: 'file',
    header: { Authorization: 'Bearer ' + current.token, 'X-Client-Protocol': '2' },
    formData: { version: String(version), latitude: String(position.latitude), longitude: String(position.longitude),
      accuracy: String(positionAccuracy(position)), request_id: requestId } })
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
function uploadAvatar(filePath) {
  const current = player()
  return call('uploadFile', { url: SERVICE_URL + '/api/me/avatar', filePath, name: 'file',
    header: { Authorization: 'Bearer ' + current.token } })
}
/** 图片地址由服务器返回相对路径，统一拼接服务域名，保持各任务页面展示一致。 */
function taskView(task) {
  let status = ({ active: 'open', closed: 'completed' })[task.status] || task.status
  if (status === 'open' && task.deadline && Date.parse(task.deadline) <= Date.now()) status = 'expired'
  const closedAt = task.closed_at || (status === 'expired' ? task.deadline : null)
  const count = task.participant_count === undefined ? task.success_count : task.participant_count
  const limit = task.participant_limit === undefined ? task.max_success_count : task.participant_limit
  const myCount = task.my_checkin_count === undefined ? (task.my_checkin_at ? 1 : 0) : task.my_checkin_count
  return { ...task, status, closed_at: closedAt, success_count: count, max_success_count: limit, my_checkin_count: myCount,
    is_full: count >= limit,
    timeText: formatTime(task.created_at), completedTimeText: closedAt ? formatTime(closedAt) : '',
    creatorAvatarSrc: task.creator_avatar_url ? SERVICE_URL + task.creator_avatar_url : '',
    statusText: status === 'open' ? '进行中' : status === 'expired' ? '已截止' : status === 'deleted' ? '已删除' : '已结束',
    assignmentText: ({ pending: '待接受', accepted: '已接受', rejected: '已拒绝', cancelled: '已取消' })[task.assignment_state] || '',
    progressText: count + ' / ' + limit + ' 人已打卡',
    deadlineText: task.deadline ? formatTime(task.deadline) : '不限时间',
    myCompleted: myCount > 0, myCompletedAt: task.my_checkin_at ? formatTime(task.my_checkin_at) : '',
    canChallenge: status === 'open' && (typeof task.can_checkin === 'boolean' ? task.can_checkin : !task.my_checkin_at) }
}
function recordView(record) {
  return { ...record, ordinal: record.ordinal || 1, timeText: formatTime(record.created_at),
    avatarSrc: record.avatar_url ? SERVICE_URL + record.avatar_url : '' }
}
function formatTime(value) {
  // 服务器保存带时区的 ISO 时间，Date 转为当前设备本地时间后展示。
  const date = new Date(value)
  return (date.getMonth() + 1) + '月' + date.getDate() + '日 ' + String(date.getHours()).padStart(2, '0') + ':' + String(date.getMinutes()).padStart(2, '0')
}
module.exports = { SERVICE_URL, errorText, invoke, player, savePlayer, ensurePlayer, isGlassTheme, applyTheme, setGlassTheme,
  requireCapabilities, validateRankings,
  newRequestId, pendingCheckin, saveCheckin, clearCheckin,
  request, authorize, location, chooseLocation, upload, uploadAvatar, taskView, recordView, formatTime,
  getRecorder, getRecorderOwner, startRecorder, releaseRecorder }
