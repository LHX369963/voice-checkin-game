// AI-created: company=OpenAI; model=unknown; agent=Codex; date=2026-10-14
// 设置页连接原生授权设置和独立基础验证入口，不在打开设置时发起录音或定位。
const theme = require('../../utils/theme')
Page({
  data: { errorAction: '' },
  onShow() { theme.applyTheme(this) },
  onUnload() { this._destroyed = true },
  openInfrastructure() {
    this.setData({ errorAction: '' })
    wx.navigateTo({ url: '/pages/infrastructure/index', fail: () => { if (!this._destroyed) this.setData({ errorAction: 'infrastructure' }) } })
  },
  openPermissions() {
    this.setData({ errorAction: '' })
    wx.openSetting({ fail: () => { if (!this._destroyed) this.setData({ errorAction: 'permissions' }) } })
  }
})
