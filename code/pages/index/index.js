// index.js
const api = require('../../utils/api')
const { sortTasksByDistance } = require('../../utils/location')

Page({
  data: { loading: true, error: '', locationError: '', tasks: [], markers: [], selected: null, recommended: false,
    latitude: 0, longitude: 0, hasCenter: false, hasLocation: false, locating: false },
  onLoad() { this._visible = true; this._load = 0; this._locate = 0 },
  onShow() {
    this._visible = true
    return this.refresh()
  },
  onHide() { this._visible = false; this._load += 1; this._locate += 1; this.setData({ locating: false }) },
  onUnload() { this.onHide() },
  refresh() { return Promise.all([this.loadTasks(), this.locate()]) },
  onPullDownRefresh() { return this.refresh().finally(() => wx.stopPullDownRefresh()) },
  async loadTasks() {
    const request = ++this._load
    this.setData({ loading: true, error: '' })
    try {
      const { tasks } = await api.request('/tasks')
      if (!this._visible || request !== this._load) return
      this._tasks = tasks.map(api.taskView)
      this.applyTasks()
    } catch (error) {
      if (this._visible && request === this._load) this.setData({ error: api.errorText(error) })
    } finally {
      if (this._visible && request === this._load) this.setData({ loading: false })
    }
  },
  applyTasks() {
    const tasks = sortTasksByDistance(this._tasks || [], this._position)
    const nearest = tasks.find(task => task.status === 'open') || null
    const selected = tasks.find(task => task.id === this._selectedId) || nearest || tasks[0] || null
    this.setData({ tasks, selected, recommended: !!(this._position && selected && nearest && selected.id === nearest.id),
      markers: tasks.map(task => ({ id: task.id,
      latitude: task.latitude, longitude: task.longitude, width: 30, height: 45,
      callout: { content: task.place_name + ' · ' + (task.status === 'open' ? '待打卡' : '已结束'), display: 'BYCLICK' } })) })
    if (selected && !this.data.hasCenter) this.setData({ latitude: selected.latitude,
      longitude: selected.longitude, hasCenter: true })
  },
  selectTask(event) {
    const selected = this.data.tasks.find(task => task.id === Number(event.detail.markerId))
    if (selected) { this._selectedId = selected.id; this.applyTasks() }
  },
  async locate() {
    const request = ++this._locate
    this.setData({ locating: true, locationError: '' })
    try {
      const position = await api.location()
      if (!this._visible || request !== this._locate) return
      this._position = position
      this._selectedId = null
      this.setData({ latitude: position.latitude, longitude: position.longitude, hasCenter: true, hasLocation: true }, () => {
        if (this._visible && request === this._locate) wx.createMapContext('game-map', this)
          .moveToLocation()
      })
      this.applyTasks()
    } catch (error) {
      if (this._visible && request === this._locate) this.setData({ locationError: api.errorText(error) })
    } finally {
      if (this._visible && request === this._locate) this.setData({ locating: false })
    }
  },
  openTask() { if (this.data.selected) wx.navigateTo({ url: '/pages/task/index?id=' + this.data.selected.id }) },
  createTask() { wx.navigateTo({ url: '/pages/create/index' }) },
  showTasks() { wx.switchTab({ url: '/pages/tasks/index' }) }
})
