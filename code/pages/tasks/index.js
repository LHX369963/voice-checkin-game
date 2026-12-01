// AI-created: company=OpenAI; model=unknown; agent=Codex; date=2026-10-14
const api = require('../../utils/api')
const theme = require('../../utils/theme')
const presentation = require('../../utils/presentation')
const { TASK_SORTS, queryTasks, createTaskFilters, updateTaskFilters, hasTaskFilters } = require('../../utils/task-query')
const PAGE_SIZE = 20

Page({
  data: { loading: false, error: '', permissionScope: '', locationError: '', locating: false, hasLocation: false,
    tasks: [], allTasks: [], hasMore: false, totalCount: 0, filters: createTaskFilters(), filtersActive: true, activeFilter: '', sortIndex: 0,
    sortOptions: TASK_SORTS },
  onPermissionSettings(event) {
    if (event.detail.authSetting && event.detail.authSetting[this.data.permissionScope]) {
      this.setData({ permissionScope: '', locationError: '' })
    }
  },
  onLoad() { this._visible = true; this._load = 0; this._locate = 0; this._visibleCount = PAGE_SIZE },
  onShow() { theme.applyTheme(this); this._visible = true; return this.refresh() },
  onHide() { this._visible = false; this._load += 1; this._locate += 1; this.setData({ locating: false, activeFilter: '' }) },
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
      await api.ensurePlayer()
      if (!this._visible || request !== this._load) return
      const { tasks } = await api.request('/tasks?scope=available')
      if (!this._visible || request !== this._load) return
      this.setData({ allTasks: tasks })
      this.applyFilter()
    } catch (error) {
      if (this._visible && request === this._load) this.setData({ error: api.errorText(error) })
    } finally {
      if (this._visible && request === this._load) this.setData({ loading: false })
    }
  },
  async locate() {
    const request = ++this._locate
    this.setData({ locating: true, locationError: '', permissionScope: '' })
    try {
      const position = await api.location()
      if (!this._visible || request !== this._locate) return
      this._position = position
      this.setData({ hasLocation: true })
      this.applyFilter()
    } catch (error) {
      if (this._visible && request === this._locate) this.setData({ locationError: api.errorText(error), permissionScope: error.permissionScope || '' })
    } finally {
      if (this._visible && request === this._locate) this.setData({ locating: false })
    }
  },
  toggleFilter(event) {
    const group = event.currentTarget.dataset.group
    this.setData({ activeFilter: this.data.activeFilter === group ? '' : group })
  },
  closeFilters() { this.setData({ activeFilter: '' }) },
  onFilterChange(event) {
    const filters = updateTaskFilters(this.data.filters, event.currentTarget.dataset.group, event.detail.value)
    this._visibleCount = PAGE_SIZE
    this.setData({ filters, filtersActive: hasTaskFilters(filters) })
    this.applyFilter()
  },
  onSortChange(event) {
    const sortIndex = Number(event.currentTarget.dataset.index)
    if (!Number.isInteger(sortIndex) || !TASK_SORTS[sortIndex]) return
    this._visibleCount = PAGE_SIZE
    this.setData({ sortIndex, activeFilter: '' })
    this.applyFilter()
  },
  applyFilter() {
    const filtered = queryTasks(this.data.allTasks.map(presentation.taskView), this._position, {
      filters: this.data.filters, sort: TASK_SORTS[this.data.sortIndex].value
    })
    this.setData({ tasks: filtered.slice(0, this._visibleCount), hasMore: filtered.length > this._visibleCount,
      totalCount: filtered.length })
  },
  openTask(event) { wx.navigateTo({ url: '/pages/task/index?id=' + event.currentTarget.dataset.id }) },
  createTask() { wx.navigateTo({ url: '/pages/create/index' }) }
})
