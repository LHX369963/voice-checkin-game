// AI-created: company=OpenAI; model=gpt-6.1-sol; agent=Codex; date=2026-11-12
const { SERVICE_URL } = require('./api')
function avatarUrl(path) { return path ? SERVICE_URL + path : '' }
function taskView(task) {
  let status = ({ active: 'open', closed: 'completed' })[task.status] || task.status
  if (status === 'open' && task.deadline && Date.parse(task.deadline) <= Date.now()) status = 'expired'
  const closedAt = task.closed_at || (status === 'expired' ? task.deadline : null)
  const count = task.participant_count === undefined ? task.success_count : task.participant_count
  const limit = task.participant_limit === undefined ? task.max_success_count : task.participant_limit
  const myCount = task.my_checkin_count === undefined ? (task.my_checkin_at ? 1 : 0) : task.my_checkin_count
  const canChallenge = status === 'open' && (typeof task.can_checkin === 'boolean' ? task.can_checkin
    : (task.visibility !== 'directed' || task.assignment_state === 'accepted')
      && (myCount > 0 ? !!task.allow_repeat : count < limit))
  let participationText = ''
  if (status === 'open') {
    if (task.visibility === 'directed' && task.assignment_state !== 'accepted') {
      participationText = ({ pending: '等待你接受任务', rejected: '你已拒绝这项任务', cancelled: '邀请已取消' })[task.assignment_state] || '受邀好友接受后可以打卡'
    } else if (myCount > 0) participationText = canChallenge ? '你可以再次打卡' : '你已完成这项任务'
    else if (count >= limit) participationText = '首次打卡名额已满'
    else participationText = canChallenge ? '到达地点后可以打卡' : '当前无法打卡，请刷新任务'
  }
  const created = new Date(task.created_at)
  const defaultTitle = '打卡任务' + created.getFullYear() + [created.getMonth() + 1, created.getDate(),
    created.getHours(), created.getMinutes(), created.getSeconds()].map(value => String(value).padStart(2, '0')).join('')
  // 新增判断：任务是否真正处于“进行中”状态
  const isTaskOngoing = status === 'open' && (
    // 如果是定向任务，且处于“等待接受”状态，说明任务仍在进行中
    (task.visibility === 'directed')
      ? true
      : canChallenge // 其他情况（如公开任务满员、已打卡结束等）沿用原有的 canChallenge 逻辑
  )
  return { ...task, title: task.title || defaultTitle, status, closed_at: closedAt, success_count: count, max_success_count: limit, my_checkin_count: myCount,
    is_full: count >= limit,
    timeText: formatTime(task.created_at), completedTimeText: closedAt ? formatTime(closedAt) : '',
    creatorAvatarSrc: avatarUrl(task.creator_avatar_url),
    
    // 将原本依赖 canChallenge 的三个属性，改为依赖 isTaskOngoing
    participationStatus: isTaskOngoing ? 'open' : 'ended',
    statusText: isTaskOngoing ? '进行中' : '已结束', 
    statusClass: isTaskOngoing ? 'active' : '',
    
    completionText: myCount > 0 ? '已打卡' : '未打卡', completionClass: myCount > 0 ? 'info' : 'unchecked',
    assignmentText: task.visibility === 'directed' ? ({ pending: '待接受', rejected: '已拒绝', cancelled: '已取消' })[task.assignment_state] || '' : '',
    progressText: count + ' / ' + limit + ' 人已打卡',
    deadlineText: task.deadline ? formatTime(task.deadline) : '不限时间',
    myCompleted: myCount > 0, myCompletedAt: task.my_checkin_at ? formatTime(task.my_checkin_at) : '',
    participationText, canChallenge }
}
function recordView(record) {
  return { ...record, ordinal: record.ordinal || 1, timeText: formatTime(record.created_at),
    avatarSrc: avatarUrl(record.avatar_url) }
}
function formatTime(value) {
  // 服务器保存带时区的 ISO 时间，Date 转为当前设备本地时间后展示。
  const date = new Date(value)
  return (date.getMonth() + 1) + '月' + date.getDate() + '日 ' + String(date.getHours()).padStart(2, '0') + ':' + String(date.getMinutes()).padStart(2, '0')
}
module.exports = { avatarUrl, taskView, recordView, formatTime }
