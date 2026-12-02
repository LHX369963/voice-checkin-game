// AI-created: company=OpenAI; model=unknown; agent=Codex; date=2026-10-14
const api = require('../../utils/api')
const theme = require('../../utils/theme')
const presentation = require('../../utils/presentation')

Page({
  data: { loading: false, loadingMore: false, avatarSrc: '', error: '', player: null, records: [], hasMore: false },
  onLoad() { this._visible = true; this._destroyed = false; this._load = 0; this._cursor = null },
  onShow() { theme.applyTheme(this); this._visible = true; return this.loadProfile() },
  onHide() { this._visible = false; this._load += 1 },
  onUnload() { this._destroyed = true; this.onHide() },
  onPullDownRefresh() { return this.loadProfile().finally(() => wx.stopPullDownRefresh()) },
  onReachBottom() { if (this.data.hasMore && !this.data.loadingMore) return this.loadMoreRecords() },
  async loadProfile() {
    if (this._destroyed) return
    const request = ++this._load
    this._cursor = null
    this.setData({ loading: true, error: '' })
    try {
      await api.ensurePlayer()
      if (!this._visible || request !== this._load) return
      const player = await api.request('/me')
      if (!this._visible || request !== this._load) return
      this._cursor = player.next_cursor || null
      this.setData({
        player,
        avatarSrc: presentation.avatarUrl(player.avatar_url),
        records: (player.records || []).map(presentation.recordView),
        hasMore: !!player.next_cursor
      })
    } catch (error) {
      if (this._visible && request === this._load) {
        this.setData({ error: api.errorText(error), ...(error.statusCode === 401 ? { player: null, records: [], hasMore: false } : {}) })
      }
    } finally {
      if (this._visible && request === this._load) this.setData({ loading: false })
    }
  },
  async loadMoreRecords() {
    if (this._destroyed || !this._visible || this.data.loadingMore || !this._cursor) return
    const request = ++this._load
    this.setData({ loadingMore: true })
    try {
      const result = await api.request('/me?before=' + this._cursor)
      if (!this._visible || request !== this._load) return
      this._cursor = result.next_cursor || null
      this.setData({
        records: this.data.records.concat((result.records || []).map(presentation.recordView)),
        hasMore: !!result.next_cursor
      })
    } catch (error) {
      if (this._visible && request === this._load) this.setData({ error: api.errorText(error) })
    } finally {
      if (this._visible && request === this._load) this.setData({ loadingMore: false })
    }
  },
  openProfilePage(url) {
    if (!this._destroyed) wx.navigateTo({ url })
  },
  openProfileEditor() { return this.openProfilePage('/pages/profile-edit/index') },
  openTasksTab() { wx.switchTab({ url: '/pages/tasks/index' }) },
  openRankings() { return this.openProfilePage('/pages/rankings/index') },
  openSettings() { return this.openProfilePage('/pages/settings/index') },
  openTask(event) { return this.openProfilePage('/pages/task/index?id=' + event.currentTarget.dataset.id) }
})
