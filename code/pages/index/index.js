// index.js
// 地图首页：并行获取公开任务与设备位置，推荐最近待打卡任务，保留手动选中的标记。
const api = require('../../utils/api')
const theme = require('../../utils/theme')
const presentation = require('../../utils/presentation')
const { sortTasksByDistance } = require('../../utils/location')

Page({
  // data 是可渲染状态；_position、_selectedId、请求代次等内部状态放在页面实例上。
  data: { loading: true, error: '', permissionScope: '', locationError: '', tasks: [], markers: [], selected: null, recommended: false,
    latitude: 0, longitude: 0, hasCenter: false, hasLocation: false, locating: false, nearbyExpanded: false,
    markerFiltersOpen: false, markerFilters: [
      { value: 'checkable', label: '可打卡', checked: true },
      { value: 'open', label: '进行中', checked: false },
      { value: 'completed', label: '已结束', checked: false },
      { value: 'expired', label: '已截止', checked: false }
    ] },
  // 任务刷新和定位各用一个计数器，较早返回的请求不能覆盖新结果。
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
  // 位置与任务互不等待；任一结果返回后都可基于已知数据更新画面。
  refresh() { return Promise.all([this.loadTasks(), this.locate()]) },
  async loadTasks() {
    const request = ++this._load
    this.setData({ loading: true, error: '' })
    try {
      if (api.player()) await api.ensurePlayer()
      if (!this._visible || request !== this._load) return
      const { tasks } = await api.request('/tasks' + (api.player() ? '?scope=available' : ''))
      if (!this._visible || request !== this._load) return
      this._tasks = tasks
      this.applyTasks()
    } catch (error) {
      if (this._visible && request === this._load) this.setData({ error: api.errorText(error) })
    } finally {
      if (this._visible && request === this._load) this.setData({ loading: false })
    }
  },
  toggleMarkerFilters() {
    this.setData({ markerFiltersOpen: !this.data.markerFiltersOpen })
  },
  changeMarkerFilters(event) {
    const selected = new Set(event.detail.value)
    this.setData({ markerFilters: this.data.markerFilters.map(filter => ({ ...filter, checked: selected.has(filter.value) })) })
    this.applyTasks()
  },
  applyTasks() {
    const tasks = sortTasksByDistance((this._tasks || []).map(presentation.taskView), this._position)
    const filters = new Set(this.data.markerFilters.filter(filter => filter.checked).map(filter => filter.value))
    const visibleTasks = tasks.filter(task => filters.has(task.status) || (filters.has('checkable') && task.canChallenge))
    const selectable = visibleTasks.length ? visibleTasks : tasks
    const nearest = selectable.find(task => task.canChallenge) || null
    const selected = selectable.find(task => task.id === this._selectedId) || nearest || selectable[0] || null
    const markers = visibleTasks.map(task => {
      const isSelected = task.id === selected.id
      return {
        id: task.id, latitude: task.latitude, longitude: task.longitude,
        width: isSelected ? 34 : 30, height: isSelected ? 51 : 45,
        zIndex: isSelected ? 2 : 1,
        callout: { content: task.title + ' · ' + task.statusText, display: isSelected ? 'ALWAYS' : 'BYCLICK',
          color: '#172b24', bgColor: '#ffffff', padding: 8, borderRadius: 8 }
      }
    })
    this.setData({ tasks, markers, selected,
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
      // 主动更新定位后恢复就近推荐，单纯刷新任务时则保持用户的手选任务。
      this._selectedId = null
      this.setData({ latitude: position.latitude, longitude: position.longitude, hasCenter: true, hasLocation: true }, () => {
        if (this._visible && request === this._locate) wx.createMapContext('game-map', this)
          // 原生重新居中；坐标与上次相同时，仍能将用户拖动后的地图移回当前位置。
          .moveToLocation()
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
