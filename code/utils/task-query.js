// AI-created: company=OpenAI; model=unknown; agent=Codex; date=2026-10-26
const { sortTasksByDistance } = require('./location')

/** 在完整可访问任务集合上筛选和排序，页面随后截取可见批次。 */
function queryTasks(tasks, position, { mode = 'public', playerId, keyword = '', status = 'all', sort = 'default' } = {}) {
  const search = keyword.trim().toLowerCase()
  const result = sortTasksByDistance(tasks, position).filter(task =>
    (mode !== 'mine' || task.creator_id === playerId)
    && (mode !== 'public' || !task.visibility || task.visibility === 'public')
    && (status === 'all' || (status === 'checked' ? task.myCompleted : status === 'full' ? task.is_full : task.status === status))
    && (!search || [task.title, task.place_name, task.address, task.spell, task.creator_name]
      .some(value => typeof value === 'string' && value.toLowerCase().includes(search))))
  return result.sort((a, b) => {
    if (sort === 'created') return Date.parse(b.created_at) - Date.parse(a.created_at) || b.id - a.id
    const aClosed = a.status !== 'open'
    const bClosed = b.status !== 'open'
    if (aClosed !== bClosed) return (aClosed ? 1 : -1) * (sort === 'ended' ? -1 : 1)
    return aClosed ? Date.parse(b.closed_at) - Date.parse(a.closed_at) || b.id - a.id : 0
  })
}

module.exports = { queryTasks }
