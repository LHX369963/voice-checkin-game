// AI-created: company=OpenAI; model=unknown; agent=Codex; date=2026-10-14
const api = require('../../utils/api')
Page({
  data: { loading: false, saving: false, avatarSaving: false, avatarSrc: '', error: '', player: null, nickname: '', records: [] },
  onLoad() { this._visible = true; this._destroyed = false; this._load = 0 },
  onShow() { this._visible = true; this.loadProfile() },
  onHide() { this._visible = false; this._load += 1 },
  onUnload() { this._destroyed = true; this.onHide() },
  onPullDownRefresh() { return this.loadProfile().finally(() => wx.stopPullDownRefresh()) },
  async loadProfile() {
    if (this.data.saving || this.data.avatarSaving || this._destroyed) return
    const request = ++this._load
    this.setData({ loading: true, error: '' })
    try {
      await api.ensurePlayer()
      if (!this._visible || request !== this._load) return
      const player = await api.request('/me')
      if (!this._visible || request !== this._load) return
      this.setData({ player, nickname: player.nickname, avatarSrc: player.avatar_url ? api.SERVICE_URL + player.avatar_url : '',
        records: player.records.map(record => ({ ...record, timeText: api.formatTime(record.created_at) })) })
    } catch (error) {
      if (this._visible && request === this._load) this.setData({ error: api.errorText(error) })
    } finally {
      if (this._visible && request === this._load) this.setData({ loading: false })
    }
  },
  onNicknameInput(event) { this.setData({ nickname: event.detail.value }) },
  async onChooseAvatar(event) {
    const filePath = event.detail.avatarUrl
    if (!filePath || this.data.avatarSaving || this.data.saving || this._destroyed) return
    this._load += 1
    this.setData({ avatarSaving: true, loading: false, error: '' })
    try {
      await api.ensurePlayer()
      if (this._destroyed) return
      const result = await api.uploadAvatar(filePath)
      api.savePlayer({ ...api.player(), ...result })
      if (!this._destroyed) {
        this.setData({ player: { ...this.data.player, avatar_url: result.avatar_url },
          avatarSrc: api.SERVICE_URL + result.avatar_url })
        if (this._visible) wx.showToast({ title: '头像已保存', icon: 'success' })
      }
    } catch (error) {
      if (!this._destroyed) this.setData({ error: api.errorText(error) })
    } finally {
      if (!this._destroyed) this.setData({ avatarSaving: false })
    }
  },
  async saveNickname() {
    const nickname = this.data.nickname.trim()
    if (!nickname || this.data.saving || this.data.avatarSaving || this.data.loading || this._destroyed) return
    this._load += 1
    this.setData({ saving: true, error: '' })
    try {
      const result = await api.request('/me', { method: 'PATCH', data: { nickname } })
      api.savePlayer({ ...api.player(), ...result })
      if (!this._destroyed) {
        this.setData({ player: { ...this.data.player, nickname: result.nickname } })
        if (this._visible) wx.showToast({ title: '昵称已保存', icon: 'success' })
      }
    } catch (error) {
      if (!this._destroyed) this.setData({ error: api.errorText(error) })
    } finally {
      if (!this._destroyed) this.setData({ saving: false })
    }
  },
  openSettings() { wx.navigateTo({ url: '/pages/settings/index' }) },
  openTask(event) { wx.navigateTo({ url: '/pages/task/index?id=' + event.currentTarget.dataset.id }) }
})
