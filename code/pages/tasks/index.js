// AI-created: company=OpenAI; model=unknown; agent=Codex; date=2026-10-14
const api = require('../../utils/api')
const { sortTasksByDistance } = require('../../utils/location')
const PAGE_SIZE = 20
Page({
  data: { loading: false, error: '', locationError: '', locating: false, hasLocation: false,
    mode: 'public', tasks: [], allTasks: [], hasMore: false, totalCount: 0 },
  onLoad() { this._visible = true; this._load = 0; this._locate = 0; this._visibleCount = PAGE_SIZE },
  onShow() { this._visible = true; return this.refresh() },
  onHide() { this._visible = false; this._load += 1; this._locate += 1; this.setData({ locating: false }) },
  onUnload() { this.onHide() },
  refresh() { return Promise.all([this.loadTasks(), this.locate()]) },
  onPullDownRefresh() {
    this._visibleCount = PAGE_SIZE
    return this.refresh().finally(() => wx.stopPullDownRefresh())
  },
  onReachBottom() {
    if (!this._visible || this.data.loading || !this.data.hasMore) return
    this._visibleCount += PAGE_SIZE
    this.applyFilter()
  },
  async loadTasks() {
    const request = ++this._load
    this.setData({ loading: true, error: '' })
    try {
      if (this.data.mode === 'mine') await api.ensurePlayer()
      if (!this._visible || request !== this._load) return
      const { tasks } = await api.request('/tasks')
      if (!this._visible || request !== this._load) return
      this.setData({ allTasks: tasks.map(task => ({ ...api.taskView(task), timeText: api.formatTime(task.created_at),
        completedTimeText: task.status === 'completed' ? api.formatTime(task.closed_at) : '' })) })
      this.applyFilter()
    } catch (error) {
      if (this._visible && request === this._load) this.setData({ error: api.errorText(error) })
    } finally {
      if (this._visible && request === this._load) this.setData({ loading: false })
    }
  },
  async locate() {
    const request = ++this._locate
    this.setData({ locating: true, locationError: '' })
    try {
      const position = await api.location()
      if (!this._visible || request !== this._locate) return
      this._position = position
      this.setData({ hasLocation: true })
      this.applyFilter()
    } catch (error) {
      if (this._visible && request === this._locate) this.setData({ locationError: api.errorText(error) })
    } finally {
      if (this._visible && request === this._locate) this.setData({ locating: false })
    }
  },
  setMode(event) {
    this._visibleCount = PAGE_SIZE
    this.setData({ mode: event.currentTarget.dataset.mode })
    this.applyFilter()
    if (this.data.mode === 'mine') return this.loadTasks()
  },
  applyFilter() {
    const player = api.player()
    const tasks = sortTasksByDistance(this.data.allTasks, this._position).sort((a, b) => {
      const aCompleted = a.status === 'completed'
      const bCompleted = b.status === 'completed'
      if (aCompleted !== bCompleted) return aCompleted ? 1 : -1
      return aCompleted ? Date.parse(b.closed_at) - Date.parse(a.closed_at) || b.id - a.id : 0
    })
    const filtered = this.data.mode === 'mine' ? tasks.filter(task => player && task.creator_id === player.id) : tasks
    this.setData({ tasks: filtered.slice(0, this._visibleCount), hasMore: filtered.length > this._visibleCount,
      totalCount: filtered.length })
  },
  openTask(event) { wx.navigateTo({ url: '/pages/task/index?id=' + event.currentTarget.dataset.id }) },
  createTask() { wx.navigateTo({ url: '/pages/create/index' }) }
})
