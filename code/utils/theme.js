// AI-created: company=OpenAI; model=gpt-6.1-sol; agent=Codex; date=2026-11-12
const THEME_KEY = 'game.glassTheme'
/** 外观偏好保存在当前设备，未设置时使用简洁样式；页面显示时同步读取。 */
function isGlassTheme() { return wx.getStorageSync(THEME_KEY) === true }
function applyTheme(page) {
  const glassTheme = isGlassTheme()
  page.setData({ glassTheme })
  wx.setNavigationBarColor({ frontColor: '#000000', backgroundColor: glassTheme ? '#eff8f6' : '#ffffff' })
  wx.setTabBarStyle({ backgroundColor: glassTheme ? '#f4faf8' : '#ffffff' })
}
function setGlassTheme(enabled, page) {
  wx.setStorageSync(THEME_KEY, enabled)
  applyTheme(page)
}

module.exports = { isGlassTheme, applyTheme, setGlassTheme }
