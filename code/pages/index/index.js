// index.js
// 地图首页：并行获取公开任务与设备位置，推荐最近待打卡任务，保留手动选中的标记。
const api = require('../../utils/api')
const theme = require('../../utils/theme')
const presentation = require('../../utils/presentation')
const { sortTasksByDistance } = require('../../utils/location')

Page({
  // data 是可渲染状态；_position、_selectedId、请求代次等内部状态放在页面实例上。
  data: { loading: true, error: '', permissionScope: '', locationError: '', tasks: [], markers: [], selected: null, recommended: false,
    latitude: 0, longitude: 0, hasCenter: false, hasLocation: false, locating: false, nearbyExpanded: false },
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
  onPullDownRefresh() { return this.refresh().finally(() => wx.stopPullDownRefresh()) },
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
  applyTasks() {
    const tasks = sortTasksByDistance((this._tasks || []).map(presentation.taskView), this._position)
      .map((task, index) => ({ ...task, mapNumber: index + 1 }))
    const nearest = tasks.find(task => task.canChallenge) || null
    // 手选优先，其后为最近待打卡任务，最后允许查看已结束任务或空列表。
    const selected = tasks.find(task => task.id === this._selectedId) || nearest || tasks[0] || null
    this.setData({ tasks, selected, recommended: !!(this._position && selected && nearest && selected.id === nearest.id),
      // 保留原生图钉，编号与附近任务列表对应。
      markers: tasks.map(task => {
        const isSelected = task.id === selected.id
        return {
          id: task.id, latitude: task.latitude, longitude: task.longitude, width: 30, height: 45,
          zIndex: isSelected ? 2 : 1,
          label: { content: String(task.mapNumber), color: isSelected ? '#172b24' : '#ffffff',
            bgColor: isSelected ? '#eaf28a' : '#096448', borderColor: '#ffffff', borderWidth: 1,
            borderRadius: 12, padding: 4, fontSize: 12, textAlign: 'center', anchorX: 9, anchorY: -24 },
          callout: { content: task.place_name + ' · ' + task.statusText, display: 'BYCLICK' }
        }
      }) })
    if (selected && !this.data.hasCenter) this.setData({ latitude: selected.latitude,
      longitude: selected.longitude, hasCenter: true })
  },
  selectTask(event) {
    const selected = this.data.tasks.find(task => task.id === Number(event.detail.markerId))
    if (selected) { this._selectedId = selected.id; this.applyTasks() }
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
  createTask() { wx.navigateTo({ url: '/pages/create/index' }) },
  showTasks() { wx.switchTab({ url: '/pages/tasks/index' }) }
})
