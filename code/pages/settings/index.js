// AI-created: company=OpenAI; model=unknown; agent=Codex; date=2026-10-14
// 设置入口使用微信原生权限、隐私指引和反馈能力。
const api = require('../../utils/api')
const theme = require('../../utils/theme')
Page({
  data: { error: '' },
  onShow() { theme.applyTheme(this) },
  onUnload() { this._destroyed = true },
  async runAction(name, options) {
    if (this._destroyed) return
    this.setData({ error: '' })
    try { await api.invoke(name, options) }
    catch (error) { if (!this._destroyed) this.setData({ error: api.errorText(error) }) }
  },
  openProfileEditor() { return this.runAction('navigateTo', { url: '/pages/profile-edit/index' }) },
  openPrivacyContract() { return this.runAction('openPrivacyContract') },
  openAbout() {
    const { miniProgram } = wx.getAccountInfoSync()
    return this.runAction('showModal', { title: '关于小程序', content: 'BIT 声控打卡\n版本 ' + (miniProgram.version || '开发版'), showCancel: false })
  },
  clearError() { this.setData({ error: '' }) },
  onActionError(event) {
    if (!this._destroyed) this.setData({ error: api.errorText(event.detail) })
  }
})
