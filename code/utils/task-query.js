// AI-created: company=OpenAI; model=unknown; agent=Codex; date=2026-10-26
const { sortTasksByDistance } = require('./location')

const TASK_SORTS = [
  { value: 'default', label: '默认排序', shortLabel: '默认排序' },
  { value: 'distance_asc', label: '距离 近→远', shortLabel: '由近到远', field: 'distance', direction: 1 },
  { value: 'distance_desc', label: '距离 远→近', shortLabel: '由远到近', field: 'distance', direction: -1 },
  { value: 'created', label: '创建时间 新→旧', shortLabel: '最新创建', field: 'created_at', type: 'time', direction: -1 },
  { value: 'created_asc', label: '创建时间 旧→新', shortLabel: '最早创建', field: 'created_at', type: 'time', direction: 1 },
  { value: 'ended', label: '结束时间 晚→早', shortLabel: '最近结束', field: 'closed_at', type: 'time', direction: -1 },
  { value: 'ended_asc', label: '结束时间 早→晚', shortLabel: '最早结束', field: 'closed_at', type: 'time', direction: 1 },
  { value: 'deadline_asc', label: '截止时间 早→晚', shortLabel: '最早截止', field: 'deadline', type: 'time', direction: 1 },
  { value: 'deadline_desc', label: '截止时间 晚→早', shortLabel: '最晚截止', field: 'deadline', type: 'time', direction: -1 },
  { value: 'checkins_asc', label: '打卡次数 少→多', shortLabel: '次数最少', field: 'my_checkin_count', direction: 1 },
  { value: 'checkins_desc', label: '打卡次数 多→少', shortLabel: '次数最多', field: 'my_checkin_count', direction: -1 }
]

function taskSortValue(task, option) {
  const value = option.type === 'time' ? Date.parse(task[option.field]) : task[option.field]
  return Number.isFinite(value) ? value : null
}

function createTaskFilters() {
  return [
    { value: 'participation', label: '计划状态', options: [
      { value: 'open', label: '进行中', className: 'active', checked: true },
      { value: 'ended', label: '已结束', className: '', checked: false }
    ] },
    { value: 'completion', label: '完成情况', options: [
      { value: 'checked', label: '已打卡', className: 'info', checked: true },
      { value: 'unchecked', label: '未打卡', className: 'unchecked', checked: true }
    ] }
  ]
}

function updateTaskFilters(filters, group, values) {
  return filters.map(item => item.value === group ? { ...item,
    options: item.options.map(option => ({ ...option, checked: values.includes(option.value) })) } : item)
}

function matchesTaskFilters(task, filters) {
  const values = [task.participationStatus, task.myCompleted ? 'checked' : 'unchecked']
  return filters.every(group => group.options.some(option => option.checked && values.includes(option.value)))
}

function hasTaskFilters(filters) {
  return filters.some(group => group.options.some(option => !option.checked))
}

function queryTasks(tasks, position, { filters = createTaskFilters(), sort = 'default' } = {}) {
  const result = sortTasksByDistance(tasks, position).filter(task => matchesTaskFilters(task, filters))
  const option = TASK_SORTS.find(item => item.value === sort) || TASK_SORTS[0]
  return result.sort((a, b) => {
    if (option.field) {
      const aValue = taskSortValue(a, option)
      const bValue = taskSortValue(b, option)
      if (aValue === null && bValue === null) return b.id - a.id
      if (aValue === null) return 1
      if (bValue === null) return -1
      return option.direction * (aValue - bValue) || b.id - a.id
    }
    const aClosed = a.participationStatus === 'ended'
    const bClosed = b.participationStatus === 'ended'
    if (aClosed !== bClosed) return aClosed ? 1 : -1
    return aClosed ? Date.parse(b.closed_at || b.my_checkin_at || b.created_at)
      - Date.parse(a.closed_at || a.my_checkin_at || a.created_at) || b.id - a.id : 0
  })
}

module.exports = { TASK_SORTS, createTaskFilters, updateTaskFilters, matchesTaskFilters, hasTaskFilters, queryTasks }
