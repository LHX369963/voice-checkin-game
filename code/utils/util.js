// 日志模板的完整日期格式化工具；游戏页面的简短时间展示由 utils/presentation.js 负责。
const formatTime = date => {
  const year = date.getFullYear()
  const month = date.getMonth() + 1
  const day = date.getDate()
  const hour = date.getHours()
  const minute = date.getMinutes()
  const second = date.getSeconds()

  return `${[year, month, day].map(formatNumber).join('/')} ${[hour, minute, second].map(formatNumber).join(':')}`
}

const formatNumber = n => {
  // 将不足两位的月份、日期和时分秒补零，保持日志列对齐。
  n = n.toString()
  return n[1] ? n : `0${n}`
}

module.exports = {
  formatTime
}
