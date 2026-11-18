// AI-created: company=OpenAI; model=unknown; agent=Codex; date=2026-10-26
const api = require('../../utils/api')
const theme = require('../../utils/theme')
Page({
  data: { friends: [], selectedCount: 0, loading: false, error: '' },
  onLoad() {
    this._generation = 0
    this._selected = new Set()
    const channel = this.getOpenerEventChannel()
    if (channel && typeof channel.on === 'function') {
      this._channel = channel;
      this._channel.on('initial', recipients => {
        if (this._destroyed) return;
        this._selected = new Set(recipients.map(item => item.id));
        this.applySelection();
      });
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
      this.setData({ friends })
      this.applySelection()
    } catch (error) {
      if (!this._destroyed && generation === this._generation) this.setData({ error: api.errorText(error) })
    } finally {
      if (!this._destroyed && generation === this._generation) this.setData({ loading: false })
    }
  },
  applySelection() {
    this.setData({ friends: this.data.friends.map(friend => ({ ...friend, checked: this._selected.has(friend.id) })),
      selectedCount: this.data.friends.filter(friend => this._selected.has(friend.id)).length })
  },
  openFriends() { wx.navigateTo({ url: '/pages/friends/index' }) },
  onSelection(event) { this._selected = new Set(event.detail.value.map(Number)); this.applySelection() },
  confirm() {
    if (this.data.loading || this.data.error) return
    this._channel.emit('recipientsSelected', this.data.friends.filter(friend => this._selected.has(friend.id)).map(({ id, nickname }) => ({ id, nickname })))
    wx.navigateBack()
  }
})
