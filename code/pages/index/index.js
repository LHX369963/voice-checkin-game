// index.js
const api = require('../../utils/api')
const theme = require('../../utils/theme')
const presentation = require('../../utils/presentation')
const { sortTasksByDistance } = require('../../utils/location')
const { createTaskFilters, updateTaskFilters, matchesTaskFilters } = require('../../utils/task-query')

Page({
  data: { loading: true, error: '', permissionScope: '', locationError: '', tasks: [], markers: [], selected: null, recommended: false,
    latitude: 0, longitude: 0, hasCenter: false, hasLocation: false, locating: false, nearbyExpanded: false,
    filtersOpen: false, filters: createTaskFilters(), totalTaskCount: 0 },
  onPermissionSettings(event) {
    if (event.detail.authSetting && event.detail.authSetting[this.data.permissionScope]) {
      this.setData({ permissionScope: '', locationError: '' })
    }
  },
  onLoad() { this._visible = true; this._load = 0; this._locate = 0 },
  onShow() {
    theme.applyTheme(this)
    this._visible = true
    return this.refresh()
  },
  onHide() { this._visible = false; this._load += 1; this._locate += 1; this.setData({ locating: false }) },
  onUnload() { this.onHide() },
  refresh() { return Promise.all([this.loadTasks(), this.locate()]) },
  async loadTasks() {
    const request = ++this._load
    this.setData({ loading: true, error: '' })
    try {
      await api.ensurePlayer()
      if (!this._visible || request !== this._load) return
      const { tasks } = await api.request('/tasks?scope=available')
      if (!this._visible || request !== this._load) return
      this._tasks = tasks
      this.applyTasks()
    } catch (error) {
      if (this._visible && request === this._load) this.setData({ error: api.errorText(error) })
    } finally {
      if (this._visible && request === this._load) this.setData({ loading: false })
    }
  },
  toggleFilters() {
    this.setData({ filtersOpen: !this.data.filtersOpen })
  },
  changeFilters(event) {
    this.setData({ filters: updateTaskFilters(this.data.filters, event.currentTarget.dataset.group, event.detail.value) })
    this.applyTasks()
  },
  applyTasks() {
    const allTasks = sortTasksByDistance((this._tasks || []).map(presentation.taskView), this._position)
    const tasks = allTasks.filter(task => matchesTaskFilters(task, this.data.filters))
    const nearest = tasks.find(task => task.canChallenge) || null
    const selected = tasks.find(task => task.id === this._selectedId) || nearest || tasks[0] || null
    const markers = tasks.map(task => {
      const isSelected = task.id === selected.id
      return {
        id: task.id, latitude: task.latitude, longitude: task.longitude,
        width: isSelected ? 34 : 30, height: isSelected ? 51 : 45,
        zIndex: isSelected ? 2 : 1,
        callout: { content: task.title + ' · ' + task.statusText + ' · ' + task.completionText, display: isSelected ? 'ALWAYS' : 'BYCLICK',
          color: '#172b24', bgColor: '#ffffff', padding: 8, borderRadius: 8 }
      }
    })
    this.setData({ tasks, markers, selected, totalTaskCount: allTasks.length,
      recommended: !!(this._position && selected && nearest && selected.id === nearest.id) })
    if (selected && !this.data.hasCenter) this.setData({ latitude: selected.latitude,
      longitude: selected.longitude, hasCenter: true })
  },
  selectTask(event) {
    const id = Number(event.detail.markerId)
    if (!this.data.markers.some(marker => marker.id === id)) return
    this._selectedId = id
    this.applyTasks()
  },
  async locate() {
    const request = ++this._locate
    this.setData({ locating: true, locationError: '', permissionScope: '' })
    try {
      const position = await api.location()
      if (!this._visible || request !== this._locate) return
      this._position = position
      this._selectedId = null
      this.setData({ latitude: position.latitude, longitude: position.longitude, hasCenter: true, hasLocation: true }, () => {
        if (this._visible && request === this._locate) wx.createMapContext('game-map', this).moveToLocation()
      })
      this.applyTasks()
    } catch (error) {
      if (this._visible && request === this._locate) this.setData({ locationError: api.errorText(error), permissionScope: error.permissionScope || '' })
    } finally {
      if (this._visible && request === this._locate) this.setData({ locating: false })
    }
  },
  toggleNearby() {
    if (this._sheetSwiped) { this._sheetSwiped = false; return }
    this.setData({ nearbyExpanded: !this.data.nearbyExpanded })
  },
  onSheetTouchStart(event) {
    this._sheetSwiped = false
    this._sheetStart = event.touches[0].clientY
  },
  onSheetTouchEnd(event) {
    const distance = event.changedTouches[0].clientY - this._sheetStart
    if (Math.abs(distance) >= 28) {
      this._sheetSwiped = true
      this.setData({ nearbyExpanded: distance < 0 })
    }
  },
  openTask(event) {
    const id = (event && event.currentTarget.dataset.id) || (this.data.selected && this.data.selected.id)
    if (id) wx.navigateTo({ url: '/pages/task/index?id=' + id })
  },
  createTask() { wx.navigateTo({ url: '/pages/create/index' }) }
})
