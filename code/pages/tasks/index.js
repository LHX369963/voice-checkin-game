// AI-created: company=OpenAI; model=unknown; agent=Codex; date=2026-10-14
const api = require('../../utils/api')
Page({
  data: { loading: false, error: '', mode: 'public', tasks: [], allTasks: [], noPlayer: false },
  onLoad() { this._visible = true; this._load = 0 },
  onShow() { this._visible = true; this.loadTasks() },
  onHide() { this._visible = false; this._load += 1 },
  onUnload() { this.onHide() },
  onPullDownRefresh() { return this.loadTasks().finally(() => wx.stopPullDownRefresh()) },
  async loadTasks() {
    const request = ++this._load
    this.setData({ loading: true, error: '' })
    try {
      const { tasks } = await api.request('/tasks')
      if (!this._visible || request !== this._load) return
      this.setData({ allTasks: tasks.map(task => ({ ...task, timeText: api.formatTime(task.created_at) })) })
      this.applyFilter()
    } catch (error) {
      if (this._visible && request === this._load) this.setData({ error: api.errorText(error) })
    } finally {
      if (this._visible && request === this._load) this.setData({ loading: false })
    }
  },
  setMode(event) { this.setData({ mode: event.currentTarget.dataset.mode }); this.applyFilter() },
  applyFilter() {
    const player = api.player()
    this.setData({ noPlayer: this.data.mode === 'mine' && !player,
      tasks: this.data.mode === 'mine' ? this.data.allTasks.filter(task => player && task.creator_id === player.id) : this.data.allTasks })
  },
  openTask(event) { wx.navigateTo({ url: '/pages/task/index?id=' + event.currentTarget.dataset.id }) },
  createTask() { wx.navigateTo({ url: '/pages/create/index' }) },
  openProfile() { wx.switchTab({ url: '/pages/profile/index' }) }
})
