// index.js
const api = require('../../utils/api')
const { distanceMeters } = require('../../utils/location')

Page({
  data: { loading: true, error: '', tasks: [], markers: [], selected: null,
    latitude: 0, longitude: 0, hasCenter: false, hasLocation: false, locating: false, distance: '' },
  onLoad() { this._visible = true; this._load = 0; this._locate = 0 },
  onShow() {
    this._visible = true
    this.loadTasks()
    if (!this._position) this.locate()
  },
  onHide() { this._visible = false; this._load += 1; this._locate += 1; this.setData({ locating: false }) },
  onUnload() { this.onHide() },
  onPullDownRefresh() { return this.loadTasks().finally(() => wx.stopPullDownRefresh()) },
  async loadTasks() {
    const request = ++this._load
    this.setData({ loading: true, error: '' })
    try {
      const { tasks } = await api.request('/tasks')
      if (!this._visible || request !== this._load) return
      const selected = tasks.find(task => this.data.selected && task.id === this.data.selected.id) || tasks[0] || null
      this.setData({ tasks, selected, markers: tasks.map(task => ({ id: task.id,
        latitude: task.latitude, longitude: task.longitude, width: 30, height: 45,
        callout: { content: task.place_name + ' · ' + (task.status === 'open' ? '待打卡' : '已结束'), display: 'BYCLICK' } })) })
      if (selected && !this.data.hasCenter) this.setData({ latitude: selected.latitude,
        longitude: selected.longitude, hasCenter: true })
      this.updateDistance()
    } catch (error) {
      if (this._visible && request === this._load) this.setData({ error: api.errorText(error) })
    } finally {
      if (this._visible && request === this._load) this.setData({ loading: false })
    }
  },
  selectTask(event) {
    const selected = this.data.tasks.find(task => task.id === Number(event.detail.markerId))
    if (selected) { this.setData({ selected }); this.updateDistance() }
  },
  updateDistance() {
    this.setData({ distance: this._position && this.data.selected
      ? Math.round(distanceMeters(this._position, this.data.selected)) + ' 米' : '' })
  },
  async locate() {
    if (this.data.locating) return
    const request = ++this._locate
    this.setData({ locating: true, error: '' })
    try {
      const position = await api.location()
      if (!this._visible || request !== this._locate) return
      this._position = position
      this.setData({ latitude: position.latitude, longitude: position.longitude, hasCenter: true, hasLocation: true })
      this.updateDistance()
    } catch (error) {
      if (this._visible && request === this._locate) this.setData({ error: api.errorText(error) })
    } finally {
      if (this._visible && request === this._locate) this.setData({ locating: false })
    }
  },
  openTask() { if (this.data.selected) wx.navigateTo({ url: '/pages/task/index?id=' + this.data.selected.id }) },
  createTask() { wx.navigateTo({ url: '/pages/create/index' }) },
  showTasks() { wx.switchTab({ url: '/pages/tasks/index' }) }
})
