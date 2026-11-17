// AI-created: company=OpenAI; model=unknown; agent=Codex; date=2026-10-14
// 个人主页展示账号资料、统计和最近打卡记录。
const api = require('../../utils/api')
const theme = require('../../utils/theme')
const presentation = require('../../utils/presentation')
Page({
  data: { loading: false, avatarSrc: '', error: '', player: null, records: [] },
  onLoad() { this._visible = true; this._destroyed = false; this._load = 0 },
  onShow() { theme.applyTheme(this); this._visible = true; return this.loadProfile() },
  onHide() { this._visible = false; this._load += 1 },
  onUnload() { this._destroyed = true; this.onHide() },
  onPullDownRefresh() { return this.loadProfile().finally(() => wx.stopPullDownRefresh()) },
  async loadProfile() {
    if (this._destroyed) return
    const request = ++this._load
    this.setData({ loading: true, error: '' })
    try {
      await api.ensurePlayer()
      if (!this._visible || request !== this._load) return
      const player = await api.request('/me')
      if (!this._visible || request !== this._load) return
      const records = player.records.slice(0, 2).map(presentation.recordView)
      this.setData({ player,
        avatarSrc: presentation.avatarUrl(player.avatar_url),
        records })
    } catch (error) {
      if (this._visible && request === this._load) this.setData({ error: api.errorText(error),
        ...(error.statusCode === 401 ? { player: null, records: [] } : {}) })
    } finally {
      if (this._visible && request === this._load) this.setData({ loading: false })
    }
  },
  openProfilePage(url) {
    if (!this._destroyed) wx.navigateTo({ url })
  },
  openProfileEditor() { return this.openProfilePage('/pages/profile-edit/index') },
  openPublishedTasks() { return this.openProfilePage('/pages/friend-profile/index?owner=me&view=published') },
  openCompletedTasks() { return this.openProfilePage('/pages/friend-profile/index?owner=me&view=completed') },
  openAllRecords() { return this.openProfilePage('/pages/friend-profile/index?owner=me&view=records') },
  openFriends() { return this.openProfilePage('/pages/friends/index') },
  openRankings() { return this.openProfilePage('/pages/rankings/index') },
  openSettings() { return this.openProfilePage('/pages/settings/index') },
  openTask(event) { return this.openProfilePage('/pages/task/index?id=' + event.currentTarget.dataset.id) }
})
