// AI-created: company=OpenAI; model=GPT-6; agent=Codex; date=2026-10-23
const api = require('../../utils/api')
const theme = require('../../utils/theme')
const presentation = require('../../utils/presentation')
Page({
  data: { loading: false, busy: false, error: '', searchError: '', searchUnavailable: false, keyword: '', friendTab: 'friends', searching: false, searched: false, results: [], hasMore: false, friends: [], incoming: [], outgoing: [] },
  onLoad() { this._destroyed = false; this._load = 0; this._search = 0 },
  onShow() { theme.applyTheme(this); return this.refresh() },
  onUnload() { this._destroyed = true; this._load += 1; this._search += 1 },
  onPullDownRefresh() { return this.refresh().finally(() => wx.stopPullDownRefresh()) },
  clearRelationships() {
    this._load += 1
    this._search += 1
    this.setData({ friends: [], incoming: [], outgoing: [], results: [],
      loading: false, searching: false, searched: false, hasMore: false })
  },
  setFriendTab(event) { this.setData({ friendTab: event.currentTarget.dataset.tab }) },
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
        actionText: { friends: '已是好友', incoming: '请处理收到的申请', outgoing: '已发送申请', none: '添加' }[item.relationship] })),
      searched: true, hasMore: result.has_more })
    } catch (error) {
      if (!this._destroyed && generation === this._search) {
        if (error.statusCode === 401) this.clearRelationships()
        this.setData({ searchUnavailable: error.statusCode === 404, searchError: error.statusCode === 404
          ? '玩家搜索暂不可用。你仍可以查看已有好友和收到的申请。'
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
      this.setData({ friends: view(result.friends), incoming: view(result.incoming), outgoing: view(result.outgoing) })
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
    const { id, pending } = event.currentTarget.dataset
    this._confirming = true
    try {
      const result = await api.invoke('showModal', { title: pending ? '撤回申请' : '解除好友',
        content: pending ? '确认撤回这条好友申请？' : '确认解除与该玩家的好友关系？' })
      if (result.confirm && !this._destroyed) return this.mutate('/friends/' + id, 'DELETE')
    } catch (error) {
      if (!this._destroyed) this.setData({ error: api.errorText(error) })
    } finally {
      this._confirming = false
    }
  }
})
