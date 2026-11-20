// AI-created: company=OpenAI; model=unknown; agent=Codex; date=2026-10-26
const api = require('../../utils/api')
const theme = require('../../utils/theme')
const { sortFriendsByNickname, letterNavigation } = require('../../utils/util')

function filterFriends(friends, value) {
  const keyword = value.trim().toLowerCase()
  return keyword ? friends.filter(friend => friend.nickname.toLowerCase().includes(keyword)) : friends
}

Page({
  ...letterNavigation,
  data: { 
    friends: [], 
    visibleFriends: [], 
    friendKeyword: '', 
    selectedCount: 0, 
    loading: false, 
    error: '',
    letterList: [],
    activeLetterAnchor: '',
    isAllSelected: false 
  },

  onLoad() {
    this._generation = 0
    this._selected = new Set()
    const channel = this.getOpenerEventChannel()
    if (channel) {
      this._channel = channel;
      if (typeof this._channel.on === 'function') {
        this._channel.on('initial', recipients => {
          if (this._destroyed) return;
          this._selected = new Set(recipients.map(item => item.id));
          this.applySelection();
        });
      }
    }
  },

  onShow() { theme.applyTheme(this); return this.loadFriends() },
  onUnload() { this._destroyed = true; this._generation += 1 },

  async loadFriends() {
    this.onLetterTouchEnd()
    const generation = ++this._generation
    this.setData({ loading: true, error: '' })
    try {
      await api.ensurePlayer()
      const { friends } = await api.request('/friends')
      if (this._destroyed || generation !== this._generation) return

      const sortedFriends = sortFriendsByNickname(friends)
      this.setData({
        friends: sortedFriends,
        letterList: [...new Set(sortedFriends.map(friend => friend.initial))]
      })
      this.applySelection()
    } catch (error) {
      if (!this._destroyed && generation === this._generation) this.setData({ error: api.errorText(error) })
    } finally {
      if (!this._destroyed && generation === this._generation) this.setData({ loading: false })
    }
  },

  applySelection() {
    // 1. 更新完整列表中的 checked 状态
    const updatedFriends = this.data.friends.map(friend => ({
      ...friend,
      checked: this._selected.has(friend.id)
    }));

    // 2. 从更新后的全量列表中，提取当前应该显示的列表
    const updatedVisible = filterFriends(updatedFriends, this.data.friendKeyword);

    // 3. 计算当前显示的列表中，是否所有项都已被选中（全选状态）
    const isAllSelected = updatedVisible.length > 0 && updatedVisible.every(friend => this._selected.has(friend.id));

    this.setData({
      friends: updatedFriends,
      visibleFriends: updatedVisible,
      selectedCount: updatedFriends.filter(friend => friend.checked).length,
      isAllSelected: isAllSelected
    });
  },

  onFriendSearchInput(event) {
    this.onLetterTouchEnd()
    const friendKeyword = event.detail.value
    this.setData({ friendKeyword }, () => {
      this.applySelection() // 搜索后重新应用状态
    })
  },

  onToggleAll() {
    const { visibleFriends, isAllSelected } = this.data;
    if (this.data.loading || this.data.error || visibleFriends.length === 0) return

    if (isAllSelected) {
      visibleFriends.forEach(friend => this._selected.delete(friend.id));
    } else {
      visibleFriends.forEach(friend => this._selected.add(friend.id));
    }
    this.applySelection();
  },

  onSelection(event) {
    const newSelectedIds = new Set(event.detail.value.map(Number))
    for (const { id } of this.data.visibleFriends) {
      if (newSelectedIds.has(id)) this._selected.add(id)
      else this._selected.delete(id)
    }

    this.applySelection()
  },


  confirm() {
    if (this.data.loading || this.data.error) return
    const finalSelected = this.data.friends
      .filter(friend => this._selected.has(friend.id))
      .map(({ id, nickname }) => ({ id, nickname }))

    if (this._channel && typeof this._channel.emit === 'function') {
      this._channel.emit('recipientsSelected', finalSelected)
    } else {
      const app = getApp();
      app.globalData = app.globalData || {};
      app.globalData.tempSelectedRecipients = finalSelected;
    }
    wx.navigateBack()
  }
})
