// AI-created: company=OpenAI; model=unknown; agent=Codex; date=2026-10-14
// 设置页连接原生授权设置和独立基础验证入口，不在打开设置时发起录音或定位。
const api = require('../../utils/api')
Page({
  data: { glassTheme: false },
  onShow() { api.applyTheme(this) },
  onThemeChange(event) { api.setGlassTheme(event.detail.value, this) },
  openInfrastructure() { wx.navigateTo({ url: '/pages/infrastructure/index' }) },
  openPermissions() { wx.openSetting({}) }
})
