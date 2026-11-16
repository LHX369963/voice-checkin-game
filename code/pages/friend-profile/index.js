// AI-created: company=OpenAI; model=GPT-6; agent=Codex; date=2026-10-24
const api = require('../../utils/api')
const theme = require('../../utils/theme')
const presentation = require('../../utils/presentation')
Page({
  data: { profile: null, records: [], loading: false, error: '', hasMore: false },
  onLoad(options) { this._friendId = Number(options.id); this._generation = 0; this._visible = true },
  onShow() { this._visible = true; theme.applyTheme(this); return this.loadProfile() },
  onHide() {
    this._visible = false
    this._generation += 1
    this._cursor = null
    this.setData({ profile: null, records: [], hasMore: false, loading: false })
  },
  onUnload() { this.onHide() },
  onPullDownRefresh() { return this.loadProfile().finally(() => wx.stopPullDownRefresh()) },
  onReachBottom() { if (this.data.hasMore && !this.data.loading && !this.data.recordsFailed) return this.loadProfile(true) },
  returnToFriends() { wx.navigateBack() },
  loadMoreRecords() { return this.loadProfile(true) },
  async loadProfile(append = false) {
    // 模板事件对象不能作为追加标志；新一轮读取使旧请求失效。
    append = append === true
    if (!this._visible || (append && (this.data.loading || !this._cursor))) return
    const generation = ++this._generation
    this.setData({ loading: true, error: '', profileUnavailable: false, recordsFailed: false, ...(!append ? { profile: null, records: [], hasMore: false } : {}) })
    try {
      if (!Number.isSafeInteger(this._friendId) || this._friendId <= 0) throw new Error('好友信息无效，请返回好友列表')
      await api.ensurePlayer()
      if (!this._visible || generation !== this._generation) return
      const result = await api.request('/friends/' + this._friendId + '/profile' + (append ? '?before=' + this._cursor : ''))
      if (!this._visible || generation !== this._generation) return
      const records = result.records.map(presentation.recordView)
      this._cursor = result.next_cursor
      this.setData({ profile: { nickname: result.nickname, completed_count: result.completed_count,
        completed_task_count: result.completed_task_count, checkin_count: result.checkin_count, visible_record_count: result.visible_record_count,
        avatarSrc: presentation.avatarUrl(result.avatar_url) },
      records: append ? this.data.records.concat(records) : records, hasMore: result.next_cursor !== null })
    } catch (error) {
      if (!this._visible || generation !== this._generation) return
      this.setData({ error: error.statusCode === 404 ? '好友主页暂不可用，请返回好友列表。' : api.errorText(error),
        profileUnavailable: [403, 404].includes(error.statusCode), recordsFailed: append && ![401, 403, 404].includes(error.statusCode),
        ...([401, 403, 404].includes(error.statusCode) ? { profile: null, records: [], hasMore: false } : {}) })
    } finally {
      if (this._visible && generation === this._generation) this.setData({ loading: false })
    }
  },
  openTask(event) {
    const id = Number(event.currentTarget.dataset.id)
    if (this.data.profile && this.data.records.some(record => record.task_id === id)) wx.navigateTo({ url: '/pages/task/index?id=' + id })
  }
})
