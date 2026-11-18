// AI-created: company=OpenAI; model=unknown; agent=Codex; date=2026-10-26
const api = require('../../utils/api')
const theme = require('../../utils/theme')

function filterFriends(friends, value) {
  const keyword = value.trim().toLowerCase()
  return keyword ? friends.filter(friend => friend.nickname.toLowerCase().includes(keyword)) : friends
}

Page({
  data: { 
    friends: [], 
    visibleFriends: [], 
    friendKeyword: '', 
    selectedCount: 0, 
    loading: false, 
    error: '' 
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
    const generation = ++this._generation
    this.setData({ loading: true, error: '' })
    try {
      await api.ensurePlayer()
      const { friends } = await api.request('/friends')
      if (this._destroyed || generation !== this._generation) return
      
      this.setData({ friends, visibleFriends: friends })
      this.applySelection()
    } catch (error) {
      if (!this._destroyed && generation === this._generation) this.setData({ error: api.errorText(error) })
    } finally {
      if (!this._destroyed && generation === this._generation) this.setData({ loading: false })
    }
  },

  applySelection() {
    const updatedVisible = this.data.visibleFriends.map(friend => ({ 
      ...friend, 
      checked: this._selected.has(friend.id) 
    }))
    
    this.setData({ 
      visibleFriends: updatedVisible,
      selectedCount: this._selected.size 
    })
  },

  onFriendSearchInput(event) {
    const friendKeyword = event.detail.value
    const filtered = filterFriends(this.data.friends, friendKeyword)
    this.setData({ friendKeyword, visibleFriends: filtered }, () => {
      this.applySelection()
    })
  },

  openFriends() { wx.navigateTo({ url: '/pages/friends/index' }) },

  onSelection(event) {
    const currentVisibleIds = this.data.visibleFriends.map(f => f.id)
    const newSelectedIds = event.detail.value.map(Number)

    currentVisibleIds.forEach(id => {
      if (!newSelectedIds.includes(id)) {
        this._selected.delete(id)
      }
    })

    newSelectedIds.forEach(id => {
      this._selected.add(id)
    })

    this.applySelection()
  },

  confirm() {
    if (this.data.loading || this.data.error) return
    
    const finalSelected = this.data.friends.filter(friend => this._selected.has(friend.id))
      .map(({ id, nickname }) => ({ id, nickname }))

    if (this._channel && typeof this._channel.emit === 'function') {
      this._channel.emit('recipientsSelected', finalSelected)
    } 
    wx.navigateBack()
  }
})
