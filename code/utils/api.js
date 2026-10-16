// AI-created: company=OpenAI; model=unknown; agent=Codex; date=2026-10-14
const SERVICE_URL = 'https://spell.haarry.top'
const PLAYER_KEY = 'game.player'
let pendingPlayer
let loggedIn = false
let recorderManager
let recorderOwner

function getRecorder() {
  if (!recorderManager) {
    recorderManager = wx.getRecorderManager()
    // RecorderManager 无 off 接口，跨页面复用一组监听并按录音归属分发。
    ;['Start', 'Stop', 'Error', 'InterruptionBegin', 'Pause'].forEach(event => {
      recorderManager['on' + event](result => {
        const owner = recorderOwner
        if (event === 'Stop' || event === 'Error') recorderOwner = null
        if (owner && !owner._destroyed) owner._recorderHandlers[event](result)
      })
    })
  }
  return recorderManager
}
function getRecorderOwner() { return recorderOwner }
function releaseRecorder(owner) { if (recorderOwner === owner) recorderOwner = null }
function startRecorder(owner, options) {
  if (recorderOwner) throw new Error('上一段录音正在停止，请稍后重试')
  const manager = getRecorder()
  recorderOwner = owner
  try { manager.start(options) } catch (error) { releaseRecorder(owner); throw error }
}

function errorText(error) { return error.errMsg || error.message || '操作失败，请重试' }
function invoke(name, options = {}) {
  return new Promise((resolve, reject) => wx[name]({ ...options, success: resolve, fail: reject }))
}
function player() { return wx.getStorageSync(PLAYER_KEY) || null }
function savePlayer(value) { wx.setStorageSync(PLAYER_KEY, value) }

function response(result) {
  let body
  try { body = typeof result.data === 'string' ? JSON.parse(result.data) : result.data } catch (error) {
    throw new Error('服务返回无效内容（HTTP ' + result.statusCode + '）')
  }
  if (result.statusCode < 200 || result.statusCode >= 300) {
    if (result.statusCode === 401) wx.removeStorageSync(PLAYER_KEY)
    const detail = body && body.detail
    const error = new Error(typeof detail === 'string' ? detail
      : Array.isArray(detail) ? detail.map(item => item.msg).join('；') : '请求失败（HTTP ' + result.statusCode + '）')
    error.statusCode = result.statusCode
    throw error
  }
  return body
}

function call(name, options) {
  return new Promise((resolve, reject) => wx[name]({
    ...options,
    success: result => { try { resolve(response(result)) } catch (error) { reject(error) } },
    fail: reject
  }))
}
function request(path, options = {}) {
  const current = path === '/login' ? null : player()
  return call('request', { url: SERVICE_URL + '/api' + path, ...options,
    header: { 'content-type': 'application/json', ...(current ? { Authorization: 'Bearer ' + current.token } : {}) } })
}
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
async function authorize(scope) {
  await invoke('requirePrivacyAuthorize')
  const { authSetting } = await invoke('getSetting')
  if (authSetting[scope] === false) throw new Error('权限已被拒绝，请在设置中开启相应权限')
  if (!authSetting[scope]) await invoke('authorize', { scope })
}
async function location() {
  await authorize('scope.userLocation')
  return invoke('getLocation', { type: 'gcj02', isHighAccuracy: true })
}
async function chooseLocation() {
  await authorize('scope.userLocation')
  return invoke('chooseLocation')
}
function upload(taskId, filePath, position, version) {
  const current = player()
  return call('uploadFile', { url: SERVICE_URL + '/api/tasks/' + taskId + '/checkins', filePath, name: 'file',
    header: { Authorization: 'Bearer ' + current.token },
    formData: { version: String(version), latitude: String(position.latitude), longitude: String(position.longitude),
      accuracy: String(position.horizontalAccuracy > 0 ? position.horizontalAccuracy : position.accuracy) } })
}
function uploadAvatar(filePath) {
  const current = player()
  return call('uploadFile', { url: SERVICE_URL + '/api/me/avatar', filePath, name: 'file',
    header: { Authorization: 'Bearer ' + current.token } })
}
function taskView(task) {
  return { ...task, creatorAvatarSrc: task.creator_avatar_url ? SERVICE_URL + task.creator_avatar_url : '' }
}
function formatTime(value) {
  const date = new Date(value)
  return (date.getMonth() + 1) + '月' + date.getDate() + '日 ' + String(date.getHours()).padStart(2, '0') + ':' + String(date.getMinutes()).padStart(2, '0')
}
module.exports = { SERVICE_URL, errorText, invoke, player, savePlayer, ensurePlayer,
  request, authorize, location, chooseLocation, upload, uploadAvatar, taskView, formatTime,
  getRecorder, getRecorderOwner, startRecorder, releaseRecorder }
