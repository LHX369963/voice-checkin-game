// AI-created: company=OpenAI; model=GPT-6; agent=Codex; date=2026-11-17
// 个人资料编辑页，头像与昵称分别保存，ID 由服务器提供。
const api = require('../../utils/api')
const theme = require('../../utils/theme')
const presentation = require('../../utils/presentation')
Page({
  data: { loading: false, saving: false, avatarSaving: false, avatarSrc: '', error: '', errorArea: '', player: null, nickname: '' },
  onLoad() { this._visible = true; this._destroyed = false; this._load = 0 },
  onShow() { theme.applyTheme(this); this._visible = true; return this.loadProfile() },
  onHide() { this._visible = false; this._load += 1 },
  onUnload() { this._destroyed = true; this.onHide(); wx.disableAlertBeforeUnload() },
  onPullDownRefresh() { return this.loadProfile().finally(() => wx.stopPullDownRefresh()) },
  async loadProfile() {
    // 写入过程中暂停资料刷新，避免旧响应把刚保存的头像或昵称覆盖掉。
    if (this.data.saving || this.data.avatarSaving || this._destroyed) return
    const request = ++this._load
    this.setData({ loading: true, error: '', errorArea: '' })
    try {
      await api.ensurePlayer()
      if (!this._visible || request !== this._load) return
      const player = await api.request('/me')
      if (!this._visible || request !== this._load) return
      this.setData({ player, nickname: this.hasNicknameChanges() ? this.data.nickname : player.nickname,
        avatarSrc: presentation.avatarUrl(player.avatar_url) })
    } catch (error) {
      if (this._visible && request === this._load) this.setData({ error: api.errorText(error), errorArea: '',
        ...(error.statusCode === 401 ? { player: null } : {}) })
    } finally {
      if (this._visible && request === this._load) this.setData({ loading: false })
    }
  },
  onNicknameInput(event) {
    this.setData({ nickname: event.detail.value, ...(this.data.errorArea === 'nickname' ? { error: '' } : {}) })
    if (this.hasNicknameChanges()) wx.enableAlertBeforeUnload({ message: '昵称尚未保存，离开将放弃修改。' })
    else wx.disableAlertBeforeUnload()
  },
  hasNicknameChanges() {
    return !!(this.data.player && this.data.nickname.trim() !== this.data.player.nickname)
  },
  async onChooseAvatar(event) {
    // 原生 chooseAvatar 返回临时文件路径；取消或未通过组件检测时没有有效图片回调。
    const filePath = event.detail.avatarUrl
    if (!filePath || this.data.avatarSaving || this.data.saving || this._destroyed) return
    // 使选择器返回时可能触发的 onShow 资料请求失效，头像保存结果优先。
    this._load += 1
    this.setData({ avatarSaving: true, loading: false, error: '' })
    try {
      await api.ensurePlayer()
      if (this._destroyed) return
      const result = await api.uploadAvatar(filePath)
      if (!this._destroyed) {
        this.setData({ player: { ...this.data.player, avatar_url: result.avatar_url },
          avatarSrc: presentation.avatarUrl(result.avatar_url) })
        if (this._visible) wx.showToast({ title: '头像已保存', icon: 'success' })
      }
    } catch (error) {
      if (!this._destroyed) this.setData({ error: api.errorText(error), errorArea: 'avatar' })
    } finally {
      if (!this._destroyed) this.setData({ avatarSaving: false })
    }
  },
  async saveNickname() {
    // 昵称与头像共用写入互斥条件，避免重复按钮操作和资料刷新争抢同一界面状态。
    const nickname = this.data.nickname.trim()
    if (this.data.saving || this.data.avatarSaving || this.data.loading || this._destroyed) return
    if (!nickname) { this.setData({ error: '请输入昵称', errorArea: 'nickname' }); return }
    this._load += 1
    this.setData({ saving: true, error: '' })
    try {
      await api.ensurePlayer()
      if (this._destroyed) return
      const result = await api.updatePlayerProfile({ nickname })
      if (!this._destroyed) {
        this.setData({ player: { ...this.data.player, nickname: result.nickname }, nickname: result.nickname })
        wx.disableAlertBeforeUnload()
        if (this._visible) wx.showToast({ title: '昵称已保存', icon: 'success' })
      }
    } catch (error) {
      if (!this._destroyed) this.setData({ error: api.errorText(error), errorArea: 'nickname' })
    } finally {
      if (!this._destroyed) this.setData({ saving: false })
    }
  }
})
