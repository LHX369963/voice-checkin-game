// app.js
// 路由、tabBar 和定位声明由 app.json 管理；账号登录在实际需要身份的页面触发。
// 原生 tabBar 图标采用 WeUI 的 location、note、me，灰色描边与绿色填充各一组。
// 来源：https://github.com/wechat-miniprogram/weui-miniprogram/blob/master/src/components/icon/icondata.ts
// 导出的 PNG 元信息保留上游来源与完整 MIT 许可，资源位于 assets/tabbar/。
const api = require('./utils/api')
App({ globalData: { serviceUrl: api.SERVICE_URL, serviceTarget: api.BUILD_TARGET } })
