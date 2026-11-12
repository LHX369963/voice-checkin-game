// AI-created: company=OpenAI; model=unknown; agent=Codex; date=2026-10-14
// 原生可滚动任务列表：服务端返回完整列表，客户端排序、筛选后按批次展示。
const api = require('../../utils/api')
const theme = require('../../utils/theme')
const presentation = require('../../utils/presentation')
const { sortTasksByDistance } = require('../../utils/location')
const PAGE_SIZE = 20
Page({
  data: { loading: false, error: '', permissionScope: '', locationError: '', locating: false, hasLocation: false,
    mode: 'public', tasks: [], allTasks: [], hasMore: false, totalCount: 0 },
  onPermissionSettings(event) {
    if (event.detail.authSetting && event.detail.authSetting[this.data.permissionScope]) {
      this.setData({ permissionScope: '', locationError: '' })
    }
  },
  onLoad() { this._visible = true; this._load = 0; this._locate = 0; this._visibleCount = PAGE_SIZE },
  onShow() { theme.applyTheme(this); this._visible = true; return this.refresh() },
  onHide() { this._visible = false; this._load += 1; this._locate += 1; this.setData({ locating: false }) },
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
      if (this.data.mode === 'mine') await api.ensurePlayer()
      if (!this._visible || request !== this._load) return
      const { tasks } = await api.request('/tasks')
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
    this.setData({ mode: event.currentTarget.dataset.mode })
    this.applyFilter()
    if (this.data.mode === 'mine') return this.loadTasks()
  },
  applyFilter() {
    const player = api.player()
    // 先形成距离顺序，再用稳定排序把已结束任务放到底部并按完成时间倒序排列。
    const views = this.data.allTasks.map(task => {
      const view = presentation.taskView(task)
      return { ...view, timeText: presentation.formatTime(view.created_at),
        completedTimeText: view.status !== 'open' ? presentation.formatTime(view.closed_at) : '' }
    })
    const tasks = sortTasksByDistance(views, this._position).sort((a, b) => {
      const aCompleted = a.status !== 'open'
      const bCompleted = b.status !== 'open'
      if (aCompleted !== bCompleted) return aCompleted ? 1 : -1
      return aCompleted ? Date.parse(b.closed_at) - Date.parse(a.closed_at) || b.id - a.id : 0
    })
    // 原列表不做破坏性修改，公开/个人筛选共用同一份真实接口数据。
    const filtered = this.data.mode === 'mine' ? tasks.filter(task => player && task.creator_id === player.id) : tasks
    this.setData({ tasks: filtered.slice(0, this._visibleCount), hasMore: filtered.length > this._visibleCount,
      totalCount: filtered.length })
  },
  openTask(event) { wx.navigateTo({ url: '/pages/task/index?id=' + event.currentTarget.dataset.id }) },
  createTask() { wx.navigateTo({ url: '/pages/create/index' }) }
})
