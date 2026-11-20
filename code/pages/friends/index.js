// AI-created: company=OpenAI; model=GPT-6; agent=Codex; date=2026-10-23
import { pinyin } from 'pinyin-pro';
const api = require('../../utils/api')
const theme = require('../../utils/theme')
const presentation = require('../../utils/presentation')
function filterFriends(friends, value) {
  const keyword = value.trim().toLowerCase()
  return keyword ? friends.filter(friend => friend.nickname.toLowerCase().includes(keyword)) : friends
}
function getFirstLetter(str) {
  if (!str) return '#';
  // pinyin-pro 的 'first-letter' 模式可以直接取首字母
  const letter = pinyin(str, { style: 'first-letter' })?.[0]?.toUpperCase();
  // 如果不是 A-Z，则归入 '#'
  return /^[A-Z]$/.test(letter) ? letter : '#';
}

Page({
  data: { loading: false, busy: false, error: '', searchError: '', searchUnavailable: false, keyword: '', friendKeyword: '', view: 'friends', friendTab: 'incoming', visibleFriends: [], searching: false, searched: false, results: [], hasMore: false, friends: [], incoming: [], outgoing: [], letterList: [] },
  onLoad(options = {}) {
    this._destroyed = false
    this._load = 0
    this._search = 0
    this.setData({ view: ['add', 'requests'].includes(options.view) ? options.view : 'friends' })
  },
  async onShow() {
    theme.applyTheme(this)
    wx.setNavigationBarTitle({ title: { friends: '我的好友', add: '添加好友', requests: '好友申请' }[this.data.view] })
    await this.refresh()
    if (this.data.view === 'add' && this.data.keyword.trim()) return this.searchPlayers()
  },
  onUnload() { this._destroyed = true; this._load += 1; this._search += 1 },
  onPullDownRefresh() { return this.refresh().finally(() => wx.stopPullDownRefresh()) },
  clearRelationships() {
    this._load += 1
    this._search += 1
    this.setData({ friends: [], visibleFriends: [], incoming: [], outgoing: [], results: [],
      loading: false, searching: false, searched: false, hasMore: false, letterList: []})
  },
  onLetterTap(e) {
    const letter = e.currentTarget.dataset.letter
    wx.pageScrollTo({
      selector: '#anchor-' + letter,
      duration: 0 // 设为 0 立即跳转，或 200 平滑滚动
    })
  },

  openAddFriend() { wx.navigateTo({ url: '/pages/friends/index?view=add' }) },
  openRequests() { wx.navigateTo({ url: '/pages/friends/index?view=requests' }) },
  setFriendTab(event) { this.setData({ friendTab: event.currentTarget.dataset.tab }) },
  onFriendSearchInput(event) {
    const friendKeyword = event.detail.value
    this.setData({ friendKeyword, visibleFriends: filterFriends(this.data.friends, friendKeyword) })
  },
  onSearchInput(event) {
    this._search += 1
    this.setData({ keyword: event.detail.value, searchError: '', results: [], searching: false, searched: false, hasMore: false })
  },
  async searchPlayers() {
    if (this.data.busy || this.data.loading || this.data.searching || this._destroyed) return
    const keyword = this.data.keyword.trim()
    if (!keyword) { this.setData({ searchError: '请输入玩家昵称' }); return }
    const generation = ++this._search
    this.setData({ searching: true, searched: false, searchError: '', searchUnavailable: false, results: [] })
    try {
      await api.ensurePlayer()
      if (this._destroyed || generation !== this._search) return
      const result = await api.request('/players/search?q=' + encodeURIComponent(keyword))
      if (this._destroyed || generation !== this._search) return
      this.setData({ results: result.players.map(item => ({ ...item,
        avatarSrc: presentation.avatarUrl(item.avatar_url),
        actionText: { friends: '已是好友', incoming: '待处理', outgoing: '已申请', none: '添加' }[item.relationship] })),
      searched: true, hasMore: result.has_more })
    } catch (error) {
      if (!this._destroyed && generation === this._search) {
        if (error.statusCode === 401) this.clearRelationships()
        this.setData({ searchUnavailable: error.statusCode === 404, searchError: error.statusCode === 404
          ? '添加好友暂不可用，请稍后重试。'
          : api.errorText(error) })
      }
    } finally {
      if (!this._destroyed && generation === this._search) this.setData({ searching: false })
    }
  },
  async refresh() {
    if (this.data.busy || this._destroyed) return
    const generation = ++this._load
    this._search += 1
    this.setData({ loading: true, error: '', searchError: '', results: [], searched: false, searching: false, hasMore: false })
    try {
      await api.ensurePlayer()
      if (this._destroyed || generation !== this._load) return
      const result = await api.request('/friends')
      if (this._destroyed || generation !== this._load) return
      
      const view = items => items.map(item => ({ ...item, avatarSrc: presentation.avatarUrl(item.avatar_url) }))
    
    // 核心修改：使用 pinyin-pro 进行全拼音排序
    let friends = view(result.friends)
    
    // 1. 为每个好友同时添加首字母（用于分组）和完整拼音（用于排序）
    friends = friends.map(friend => {
      const fullPinyin = pinyin(friend.nickname, { toneType: 'none' }); // 无声调全拼
      return {
        ...friend,
        initial: getFirstLetter(friend.nickname), // 用于字母条和锚点
        _fullPinyin: fullPinyin || friend.nickname // 用于精确排序
      }
    })

    // 2. 先按完整拼音全局排序（中文拼音顺序）
    friends.sort((a, b) => {
      // 如果拼音相同（比如同名），再按原始昵称排序，保证顺序稳定
      if (a._fullPinyin === b._fullPinyin) {
        return (a.nickname || '').localeCompare(b.nickname || '');
      }
      return a._fullPinyin.localeCompare(b._fullPinyin);
    })

    // 3. 提取去重后的字母列表（此时已是按拼音顺序排好的，但 # 需要特殊处理）
    const letterList = [...new Set(friends.map(f => f.initial))]
    // 确保 # 永远排在字母列表最后
    if (letterList.includes('#')) {
      letterList.splice(letterList.indexOf('#'), 1);
      letterList.push('#');
    }

      this.setData({ 
        friends, 
        visibleFriends: filterFriends(friends, this.data.friendKeyword), 
        incoming: view(result.incoming), 
        outgoing: view(result.outgoing),
        letterList // 更新字母列表
      })
    } catch (error) {
      if (!this._destroyed && generation === this._load) {
        if (error.statusCode === 401) this.clearRelationships()
        this.setData({ error: api.errorText(error) })
      }
    } finally {
      if (!this._destroyed && generation === this._load) this.setData({ loading: false })
    }
  },
  async mutate(path, method, data) {
    if (this.data.busy || this.data.loading || this._destroyed) return
    this._search += 1
    this.setData({ busy: true, searching: false, error: '' })
    let succeeded = false
    let conflict = ''
    try {
      await api.ensurePlayer()
      if (this._destroyed) return
      await api.request(path, { method, ...(data ? { data } : {}) })
      succeeded = true
    } catch (error) {
      if (!this._destroyed) {
        if (error.statusCode === 401) this.clearRelationships()
        if (error.statusCode === 404 || error.statusCode === 409) conflict = api.errorText(error)
        this.setData({ error: api.errorText(error) })
      }
    } finally {
      if (!this._destroyed) this.setData({ busy: false })
    }
    if ((succeeded || conflict) && !this._destroyed) {
      this._search += 1
      this.setData({ results: [], searched: false, searching: false, hasMore: false })
      if (succeeded) wx.showToast({ title: '操作成功', icon: 'success' })
      await this.refresh()
      if (this.data.view === 'add' && this.data.keyword.trim()) await this.searchPlayers()
      if (conflict && !this._destroyed && !this.data.error) this.setData({ error: conflict })
    }
  },
  addFriend(event) {
    const selected = this.data.results.find(item => item.id === Number(event.currentTarget.dataset.id))
    if (!selected || selected.relationship !== 'none') return
    return this.mutate('/friends', 'POST', { player_id: selected.id })
  },
  openFriend(event) {
    const id = Number(event.currentTarget.dataset.id)
    if (this.data.friends.some(friend => friend.id === id)) wx.navigateTo({ url: '/pages/friend-profile/index?id=' + id })
  },
  decide(event) {
    return this.mutate('/friends/' + event.currentTarget.dataset.id, 'PATCH', { accept: event.currentTarget.dataset.accept === 'yes' })
  },
  async remove(event) {
    if (this.data.busy || this.data.loading || this._confirming || this._destroyed) return
    const { id } = event.currentTarget.dataset
    this._confirming = true
    try {
      const result = await api.invoke('showModal', { title: '撤回申请', content: '确认撤回这条好友申请？' })
      if (result.confirm && !this._destroyed) return this.mutate('/friends/' + id, 'DELETE')
    } catch (error) {
      if (!this._destroyed) this.setData({ error: api.errorText(error) })
    } finally {
      this._confirming = false
    }
  }
})
