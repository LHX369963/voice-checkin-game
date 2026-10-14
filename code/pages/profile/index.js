// AI-created: company=OpenAI; model=unknown; agent=Codex; date=2026-10-14
const api = require('../../utils/api')
Page({
  data: { loading: false, saving: false, error: '', player: null, nickname: '', records: [] },
  onLoad() { this._visible = true; this._load = 0 },
  onShow() { this._visible = true; this.loadProfile() },
  onHide() { this._visible = false; this._load += 1; this.setData({ saving: false }) },
  onUnload() { this.onHide() },
  onPullDownRefresh() { return this.loadProfile().finally(() => wx.stopPullDownRefresh()) },
  async loadProfile() {
    const request = ++this._load
    this.setData({ loading: true, error: '' })
    try {
      await api.ensurePlayer()
      if (!this._visible || request !== this._load) return
      const player = await api.request('/me')
      if (!this._visible || request !== this._load) return
      this.setData({ player, nickname: player.nickname,
        records: player.records.map(record => ({ ...record, timeText: api.formatTime(record.created_at) })) })
    } catch (error) {
      if (this._visible && request === this._load) this.setData({ error: api.errorText(error) })
    } finally {
      if (this._visible && request === this._load) this.setData({ loading: false })
    }
  },
  onNicknameInput(event) { this.setData({ nickname: event.detail.value }) },
  async saveNickname() {
    const nickname = this.data.nickname.trim()
    if (!nickname || this.data.saving) return
    this.setData({ saving: true, error: '' })
    try {
      const result = await api.request('/me', { method: 'PATCH', data: { nickname } })
      api.savePlayer({ ...api.player(), ...result })
      if (this._visible) {
        this.setData({ player: { ...this.data.player, nickname: result.nickname } })
        wx.showToast({ title: '昵称已保存', icon: 'success' })
      }
    } catch (error) {
      if (this._visible) this.setData({ error: api.errorText(error) })
    } finally {
      if (this._visible) this.setData({ saving: false })
    }
  },
  openSettings() { wx.navigateTo({ url: '/pages/settings/index' }) },
  openTask(event) { wx.navigateTo({ url: '/pages/task/index?id=' + event.currentTarget.dataset.id }) }
})
