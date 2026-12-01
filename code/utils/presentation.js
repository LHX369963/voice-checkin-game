// AI-created: company=OpenAI; model=gpt-6.1-sol; agent=Codex; date=2026-11-12
const PRESET_SPELLS = Object.freeze([
  '今日打卡完成',
  '按时到达地点',
  '坚持运动打卡',
  '早起学习打卡',
  '目标地点打卡',
  '散步打卡成功'
])

function taskView(task) {
  let status = ({ active: 'open', closed: 'completed' })[task.status] || task.status
  if (status === 'open' && task.deadline && Date.parse(task.deadline) <= Date.now()) status = 'expired'
  const closedAt = task.closed_at || (status === 'expired' ? task.deadline : null)
  const myCount = task.my_checkin_count === undefined ? (task.my_checkin_at ? 1 : 0) : task.my_checkin_count
  const canChallenge = status === 'open' && (typeof task.can_checkin === 'boolean'
    ? task.can_checkin
    : (myCount > 0 ? !!task.allow_repeat : true))
  let participationText = ''
  if (status === 'open') {
    if (myCount > 0) participationText = canChallenge ? '可再次语音打卡' : '已完成该地点打卡'
    else participationText = canChallenge ? '到达地点后可语音打卡' : task.is_full ? '参与名额已满' : '当前不可打卡，请刷新'
  }
  const title = task.place_name || task.title || '个人打卡点'
  return {
    ...task,
    title,
    status,
    closed_at: closedAt,
    my_checkin_count: myCount,
    timeText: formatTime(task.created_at),
    completedTimeText: closedAt ? formatTime(closedAt) : '',
    participationStatus: canChallenge ? 'open' : 'ended',
    statusText: canChallenge ? '进行中' : '已结束',
    statusClass: canChallenge ? 'active' : '',
    completionText: myCount > 0 ? '已打卡' : '未打卡',
    completionClass: myCount > 0 ? 'info' : 'unchecked',
    deadlineText: task.deadline ? formatTime(task.deadline) : '不限时间',
    myCompleted: myCount > 0,
    myCompletedAt: task.my_checkin_at ? formatTime(task.my_checkin_at) : '',
    participationText,
    canChallenge
  }
}

function recordView(record) {
  return {
    ...record,
    title: record.place_name || record.title || '个人打卡点',
    ordinal: record.ordinal || 1,
    timeText: formatTime(record.created_at)
  }
}

function formatTime(value) {
  const date = new Date(value)
  return (date.getMonth() + 1) + '月' + date.getDate() + '日 ' + String(date.getHours()).padStart(2, '0') + ':' + String(date.getMinutes()).padStart(2, '0')
}

module.exports = { PRESET_SPELLS, taskView, recordView, formatTime }
