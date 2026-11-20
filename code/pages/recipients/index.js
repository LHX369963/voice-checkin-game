// AI-created: company=OpenAI; model=unknown; agent=Codex; date=2026-10-26
const api = require('../../utils/api')
const theme = require('../../utils/theme')
// 1. 引入 pinyin-pro
const { pinyin } = require('pinyin-pro'); 

function getFirstLetter(str) {
  if (!str) return '#';
  const letter = pinyin(str, { style: 'first-letter' })?.[0]?.toUpperCase();
  return /^[A-Z]$/.test(letter) ? letter : '#';
}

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
    error: '',
    letterList: [],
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
    const generation = ++this._generation
    this.setData({ loading: true, error: '' })
    try {
      await api.ensurePlayer()
      const { friends } = await api.request('/friends')
      if (this._destroyed || generation !== this._generation) return
      
      let processedFriends = friends.map(friend => {
        const fullPinyin = pinyin(friend.nickname, { toneType: 'none' }); // 获取全拼用于排序
        return {
          ...friend,
          initial: getFirstLetter(friend.nickname), // 首字母用于分组
          _fullPinyin: fullPinyin || friend.nickname // 兜底：如果没拼音用原昵称
        }
      })

      // 全局按拼音排序（拼音相同按原昵称兜底）
      processedFriends.sort((a, b) => {
        if (a._fullPinyin === b._fullPinyin) {
          return (a.nickname || '').localeCompare(b.nickname || '');
        }
        return a._fullPinyin.localeCompare(b._fullPinyin);
      })

      // 提取去重后的字母列表，并将 # 移到末尾
      let letterList = [...new Set(processedFriends.map(f => f.initial))]
      if (letterList.includes('#')) {
        letterList = letterList.filter(l => l !== '#');
        letterList.push('#');
      }

      this.setData({ 
        friends: processedFriends, 
        letterList: letterList
      })
      
      // 恢复并计算勾选状态（这会同时更新 visibleFriends）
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
      selectedCount: this._selected.size,
      isAllSelected: isAllSelected
    });
  },

  onFriendSearchInput(event) {
    const friendKeyword = event.detail.value
    this.setData({ friendKeyword }, () => {
      this.applySelection() // 搜索后重新应用状态
    })
  },

  onToggleAll() {
    const { visibleFriends, isAllSelected } = this.data;
    if (visibleFriends.length === 0) return;

    if (isAllSelected) {
      visibleFriends.forEach(friend => this._selected.delete(friend.id));
    } else {
      visibleFriends.forEach(friend => this._selected.add(friend.id));
    }
    this.applySelection();
  },

  onSelection(event) {
    const currentVisibleIds = this.data.visibleFriends.map(f => f.id)
    const newSelectedIds = event.detail.value.map(Number)

    currentVisibleIds.forEach(id => {
      if (!newSelectedIds.includes(id)) this._selected.delete(id)
    })
    newSelectedIds.forEach(id => {
      this._selected.add(id)
    })

    this.applySelection()
  },

  // 字母条点击滚动
  onLetterTap(e) {
    const letter = e.currentTarget.dataset.letter
    wx.pageScrollTo({
      selector: '#anchor-' + letter,
      duration: 0
    })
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
