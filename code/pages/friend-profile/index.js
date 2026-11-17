// AI-created: company=OpenAI; model=GPT-6; agent=Codex; date=2026-10-24
const api = require('../../utils/api')
const theme = require('../../utils/theme')
const presentation = require('../../utils/presentation')
function uniqueTasks(records) {
  const taskIds = new Set()
  return records.filter(record => {
    const duplicate = taskIds.has(record.task_id)
    taskIds.add(record.task_id)
    return !duplicate
  })
}
Page({
  data: { view: 'profile', self: false, profile: null, records: [], tasks: [], loading: false, busy: false, error: '', hasMore: false },
  onLoad(options = {}) {
    this._friendId = Number(options.id)
    this._generation = 0
    this._visible = true
    this._self = options.owner === 'me'
    const views = this._self ? ['records', 'published', 'completed'] : ['profile', 'records']
    this.setData({ self: this._self, view: views.includes(options.view) ? options.view : views[0] })
  },
  onShow() {
    this._visible = true
    theme.applyTheme(this)
    wx.setNavigationBarTitle({ title: { profile: '好友主页', records: this._self ? '我的打卡记录' : '成功打卡记录', published: '发布任务', completed: '完成任务' }[this.data.view] })
    return this.loadProfile()
  },
  onHide() {
    this._visible = false
    this._generation += 1
    this._cursor = null
    if (!this._destroyed) this.setData({ profile: null, records: [], tasks: [], hasMore: false, loading: false })
  },
  onUnload() { this._destroyed = true; this.onHide() },
  onPullDownRefresh() { return this.loadProfile().finally(() => wx.stopPullDownRefresh()) },
  onReachBottom() { if (this.data.view !== 'profile' && this.data.hasMore && !this.data.loading && !this.data.recordsFailed) return this.loadProfile(true) },
  returnToFriends() { wx.navigateBack() },
  openAllRecords() {
    if (this.data.profile && !this.data.busy && !this._confirming) wx.navigateTo({ url: '/pages/friend-profile/index?id=' + this._friendId + '&view=records' })
  },
  loadMoreRecords() { return this.loadProfile(true) },
  async loadProfile(append = false) {
    // 模板事件对象不能作为追加标志；新一轮读取使旧请求失效。
    append = append === true
    if (!this._visible || this.data.busy || this._confirming || (append && (this.data.loading || !this._cursor))) return
    const generation = ++this._generation
    this.setData({ loading: true, error: '', profileUnavailable: false, recordsFailed: false, ...(!append ? { profile: null, records: [], tasks: [], hasMore: false } : {}) })
    try {
      if (!this._self && (!Number.isSafeInteger(this._friendId) || this._friendId <= 0)) throw new Error('好友信息无效，请返回好友列表')
      const player = await api.ensurePlayer()
      if (!this._visible || generation !== this._generation) return
      if (this.data.view === 'published') {
        const [active, deleted] = await Promise.all([
          api.request('/tasks?scope=mine'),
          api.request('/tasks?scope=mine&deleted=true')
        ])
        if (!this._visible || generation !== this._generation) return
        const byId = new Map(active.tasks.concat(deleted.tasks).map(task => [task.id, task]))
        const tasks = Array.from(byId.values()).sort((a, b) => b.id - a.id).map(presentation.taskView)
        this.setData({ profile: player, tasks, hasMore: false })
        return
      }
      const result = await api.request((this._self ? '/me' : '/friends/' + this._friendId + '/profile') + (append ? '?before=' + this._cursor : ''))
      if (!this._visible || generation !== this._generation) return
      let records = result.records.map(presentation.recordView)
      if (append) records = this.data.records.concat(records)
      if (this.data.view === 'profile') records = records.slice(0, 2)
      if (this.data.view === 'completed') records = uniqueTasks(records)
      this._cursor = result.next_cursor
      this.setData({ profile: { id: this._self ? result.id : this._friendId, nickname: result.nickname, completed_count: result.completed_count,
        completed_task_count: result.completed_task_count, checkin_count: result.checkin_count, visible_record_count: result.visible_record_count,
        avatarSrc: presentation.avatarUrl(result.avatar_url) },
      records, hasMore: !!result.next_cursor })
    } catch (error) {
      if (!this._visible || generation !== this._generation) return
      this.setData({ error: !this._self && error.statusCode === 404 ? '好友主页暂不可用，请返回好友列表。' : api.errorText(error),
        profileUnavailable: !this._self && [403, 404].includes(error.statusCode), recordsFailed: append && ![401, 403, 404].includes(error.statusCode),
        ...([401, 403, 404].includes(error.statusCode) ? { profile: null, records: [], hasMore: false } : {}) })
    } finally {
      if (this._visible && generation === this._generation) this.setData({ loading: false })
    }
  },
  async removeFriend() {
    if (this._self || this.data.view !== 'profile' || !this._visible || !this.data.profile || this.data.loading || this.data.busy || this._confirming) return
    const generation = this._generation
    this._confirming = true
    try {
      const result = await api.invoke('showModal', { title: '解除好友',
        content: '确认解除与“' + this.data.profile.nickname + '”的好友关系？' })
      if (!result.confirm || !this._visible || generation !== this._generation) return
      this.setData({ busy: true, error: '', recordsFailed: false })
      await api.ensurePlayer()
      if (!this._visible || generation !== this._generation) return
      await api.request('/friends/' + this._friendId, { method: 'DELETE' })
      if (!this._visible || generation !== this._generation) return
      this.setData({ profile: null, records: [], hasMore: false })
      wx.showToast({ title: '已解除好友', icon: 'success' })
      wx.navigateBack()
    } catch (error) {
      if (this._visible && generation === this._generation) {
        this.setData({ error: api.errorText(error), recordsFailed: false,
          profileUnavailable: !this._self && [403, 404].includes(error.statusCode),
          ...([401, 403, 404].includes(error.statusCode) ? { profile: null, records: [], hasMore: false } : {}) })
      }
    } finally {
      this._confirming = false
      if (!this._destroyed) {
        this.setData({ busy: false })
        if (this._visible && generation !== this._generation) this.loadProfile()
      }
    }
  },
  openTask(event) {
    const id = Number(event.currentTarget.dataset.id)
    if (!this.data.busy && !this._confirming && this.data.profile && (this.data.records.some(record => record.task_id === id) || this.data.tasks.some(task => task.id === id))) wx.navigateTo({ url: '/pages/task/index?id=' + id })
  }
})
