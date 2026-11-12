// AI-created: company=OpenAI; model=gpt-6.1-sol; agent=Codex; date=2026-11-12
/** 所有页面使用统一的微信原生导航外观。 */
function applyTheme() {
  wx.setNavigationBarColor({ frontColor: '#000000', backgroundColor: '#ffffff' })
  wx.setTabBarStyle({ backgroundColor: '#ffffff', color: '#52645b', selectedColor: '#087f5b' })
}
module.exports = { applyTheme }
