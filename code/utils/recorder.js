// AI-created: company=OpenAI; model=gpt-6.1-sol; agent=Codex; date=2026-11-12
let recorderManager
let recorderSession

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
        const session = recorderSession
        // 先释放归属，再通知原页面，页面才能在停止回调后启动下一次录音。
        if (event === 'Stop' || event === 'Error') recorderSession = null
        if (session && session.canDispatch()) session.handlers[event](result)
      })
    })
  }
  return recorderManager
}
// 页面启动失败时按归属释放，防止清掉另一个页面持有的录音。
function releaseRecorder(owner) { if (recorderSession && recorderSession.owner === owner) recorderSession = null }
// owner 为归属标识；handlers 提供 Start/Stop/Error/InterruptionBegin/Pause；canDispatch 判断页面是否可接收事件。
function startRecorder(owner, options, handlers, canDispatch) {
  if (recorderSession) throw new Error('上一段录音正在停止，请稍后重试')
  const manager = getRecorder()
  recorderSession = { owner, handlers, canDispatch }
  try { manager.start(options) } catch (error) { releaseRecorder(owner); throw error }
}

// 原生停止完成前保留归属，并将重复停止请求合并。
function stopRecorder(owner) {
  if (!recorderSession || recorderSession.owner !== owner || recorderSession.stopping) return
  const session = recorderSession
  session.stopping = true
  try { recorderManager.stop() } catch (error) { session.stopping = false; throw error }
}
// 返回有效录音文件的字节数，供提交和回放前检查使用。
function statRecording(filePath) {
  return new Promise((resolve, reject) => {
    wx.getFileSystemManager().stat({
      path: filePath,
      success: ({ stats }) => {
        if (stats.isFile() && stats.size > 0) resolve(stats.size)
        else reject(new Error('录音文件为空或不是音频文件路径，请重新录制'))
      },
      fail: reject
    })
  })
}

const MAX_SPELL_LENGTH = 20
const MIN_RECORDING_SECONDS = 5

function recordingLimitSeconds(spell) {
  const length = Array.from(String(spell || '').trim()).length
  return Math.min(MAX_SPELL_LENGTH, Math.max(MIN_RECORDING_SECONDS, length))
}

module.exports = { MAX_SPELL_LENGTH, MIN_RECORDING_SECONDS, recordingLimitSeconds, startRecorder, stopRecorder, statRecording }
