// AI-created: company=OpenAI; model=gpt-6.1-sol; agent=Codex; date=2026-11-12
const { SERVICE_URL } = require('./api')
/** 图片地址由服务器返回相对路径，统一拼接服务域名，保持各任务页面展示一致。 */
function avatarUrl(path) { return path ? SERVICE_URL + path : '' }
function taskView(task) {
  // 个人成功与任务结束分别展示；截止时间到达后，页面也立即停止提供挑战入口。
  const status = task.status === 'open' && task.deadline && Date.parse(task.deadline) <= Date.now() ? 'expired' : task.status
  return { ...task, status, closed_at: task.closed_at || (status === 'expired' ? task.deadline : null),
    creatorAvatarSrc: avatarUrl(task.creator_avatar_url),
    statusText: status === 'open' ? '进行中' : status === 'expired' ? '已截止' : '已结束',
    progressText: task.success_count + ' / ' + task.max_success_count + ' 人已打卡',
    deadlineText: task.deadline ? formatTime(task.deadline) : '不限时间',
    myCompleted: !!task.my_checkin_at,
    myCompletedAt: task.my_checkin_at ? formatTime(task.my_checkin_at) : '',
    canChallenge: status === 'open' && !task.my_checkin_at }
}
function recordView(record) {
  return { ...record, timeText: formatTime(record.created_at),
    avatarSrc: avatarUrl(record.avatar_url) }
}
function formatTime(value) {
  // 服务器保存带时区的 ISO 时间，Date 转为当前设备本地时间后展示。
  const date = new Date(value)
  return (date.getMonth() + 1) + '月' + date.getDate() + '日 ' + String(date.getHours()).padStart(2, '0') + ':' + String(date.getMinutes()).padStart(2, '0')
}
module.exports = { avatarUrl, taskView, recordView, formatTime }
