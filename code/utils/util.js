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

function sortFriendsByNickname(friends) {
  if (friends.length === 0) return []
  let pinyin
  try {
    pinyin = require('pinyin-pro').pinyin
  } catch {
    throw new Error('好友排序组件未能加载，请在微信开发者工具中构建 npm 后重新编译。')
  }
  const initials = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ#'
  return friends.map(friend => {
    const nickname = friend.nickname || ''
    const fullPinyin = pinyin(nickname, { toneType: 'none' }).toLowerCase()
    const firstLetter = fullPinyin.charAt(0).toUpperCase()
    const initial = /^[A-Z]$/.test(firstLetter) ? firstLetter : '#'
    return { friend: { ...friend, initial }, nickname, fullPinyin }
  }).sort((a, b) => initials.indexOf(a.friend.initial) - initials.indexOf(b.friend.initial)
    || a.fullPinyin.localeCompare(b.fullPinyin)
    || a.nickname.localeCompare(b.nickname)
    || a.friend.id - b.friend.id
  ).map(item => item.friend)
}

function jumpToLetter(anchor) {
  if (typeof wx.vibrateShort === 'function') wx.vibrateShort({ type: 'light', fail() {} })
  wx.pageScrollTo({ selector: '#' + anchor, duration: 0 })
}

function updateLetterDrag(page, drag) {
  if (!drag.items?.length || (!drag.anchor && Math.abs(drag.y - drag.startY) < 6)) return
  const item = drag.items.find(rect => drag.y <= rect.bottom) || drag.items[drag.items.length - 1]
  const anchor = item.dataset.anchor
  if (anchor === drag.anchor) return
  drag.anchor = anchor
  page.setData({ activeLetterAnchor: anchor })
  jumpToLetter(anchor)
}

const letterNavigation = {
  onLetterTap(event) {
    jumpToLetter(event.currentTarget.dataset.anchor)
  },

  onLetterTouchStart(event) {
    const touch = event.touches[0]
    if (!touch || this._letterDrag) return
    const drag = { startY: touch.clientY, y: touch.clientY }
    this._letterDrag = drag
    const query = wx.createSelectorQuery()
    query.selectAll('.letter-bar-item').fields({ rect: true, dataset: true })
    query.exec(([items]) => {
      if (this._destroyed || this._letterDrag !== drag) return
      drag.items = items
      updateLetterDrag(this, drag)
    })
  },

  onLetterTouchMove(event) {
    const drag = this._letterDrag
    const touch = event.touches[0]
    if (!drag || !touch) return
    drag.y = touch.clientY
    updateLetterDrag(this, drag)
  },

  onLetterTouchEnd() {
    this._letterDrag = null
    if (this.data.activeLetterAnchor) this.setData({ activeLetterAnchor: '' })
  }
}

module.exports = { formatTime, sortFriendsByNickname, letterNavigation }
