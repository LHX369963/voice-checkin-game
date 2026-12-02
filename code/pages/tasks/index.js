// AI-created: company=OpenAI; model=unknown; agent=Codex; date=2026-10-14
// 原生可滚动任务列表：服务端返回完整列表，客户端排序、筛选后按批次展示。
const api = require('../../utils/api')
const theme = require('../../utils/theme')
const presentation = require('../../utils/presentation')
const { TASK_SORTS, queryTasks, createTaskFilters, updateTaskFilters, hasTaskFilters } = require('../../utils/task-query')
const PAGE_SIZE = 20
Page({
  data: { loading: false, error: '', permissionScope: '', locationError: '', locating: false, hasLocation: false,
    mode: 'public', tasks: [], allTasks: [], hasMore: false, totalCount: 0, keyword: '', filters: createTaskFilters(), filtersActive: true, activeFilter: '', sortIndex: 0, pendingCount: 0,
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
    // 原生页面触底时扩展可见区；此处没有发起服务端分页请求。
    if (!this._visible || this.data.loading || !this.data.hasMore) return
    this._visibleCount += PAGE_SIZE
    this.applyFilter()
  },
  async loadTasks() {
    const request = ++this._load
    this.setData({ loading: true, error: '' })
    try {
      // 公开任务无需登录；“我发布的”筛选需要先确认当前微信玩家身份。
      if (this.data.mode !== 'public' || api.player()) await api.ensurePlayer()
      if (!this._visible || request !== this._load) return
      const { tasks } = await api.request('/tasks' + (this.data.mode === 'public' ? '' : '?scope=' + this.data.mode))
      if (!this._visible || request !== this._load) return
      this.setData({ allTasks: tasks.filter(item => !item.visibility || item.visibility === 'public') })
      this.applyFilter()
    } catch (error) {
      if (this._visible && request === this._load) this.setData({ error: api.errorText(error) })
    } finally {
      if (this._visible && request === this._load) this.setData({ loading: false })
    }
  },
  async locate() {
    // 定位完成后重排已有任务，保留已经展开的数量。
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
  setMode(event) {
    // 切换筛选重置展示批次，避免从另一筛选继承已展开的页数。
    this._visibleCount = PAGE_SIZE
    this._load += 1
    this.setData({ mode: event.currentTarget.dataset.mode, allTasks: [], tasks: [] })
    this.applyFilter()
    return this.loadTasks()
  },
  onSearchInput(event) {
    this._visibleCount = PAGE_SIZE
    this.setData({ keyword: event.detail.value })
    this.applyFilter()
  },
  clearSearch() { this.onSearchInput({ detail: { value: '' } }) },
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
    const player = api.player()
    // 每次交互重算截止状态，避免已过期任务继续占用进行中筛选。
    const filtered = queryTasks(this.data.allTasks.map(presentation.taskView), this._position, {
      mode: this.data.mode, playerId: player && player.id, keyword: this.data.keyword,
      filters: this.data.filters, sort: TASK_SORTS[this.data.sortIndex].value
    })
    this.setData({ tasks: filtered.slice(0, this._visibleCount), hasMore: filtered.length > this._visibleCount,
      totalCount: filtered.length })
  },
  openTask(event) { wx.navigateTo({ url: '/pages/task/index?id=' + event.currentTarget.dataset.id }) },
  createTask() { wx.navigateTo({ url: '/pages/create/index' }) }
})
