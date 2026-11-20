// AI-created: company=OpenAI; model=unknown; agent=Codex; date=2026-10-26
const api = require('../../utils/api')
const theme = require('../../utils/theme')

function filterFriends(friends, value) {
  const keyword = value.trim().toLowerCase()
  return keyword ? friends.filter(friend => friend.nickname.toLowerCase().includes(keyword)) : friends
}
function getFirstLetter(str) {
  if (!str) return '#';
  const char = str.charAt(0);
  if (/[a-zA-Z]/.test(char)) return char.toUpperCase();
  if (char >= '\u4e00' && char <= '\u9fa5') {
    // 常用汉字拼音首字母 Unicode 边界
    const pinyin = 'ABCDEFGHJKLMNOPQRSTWXYZ';
    const boundaryChar = '阿八嚓哒妸发旮哈讥咔垃痳拏噢妑七呥扨它穵夕丫帀';
    for (let i = 0; i < boundaryChar.length; i++) {
      if (char.localeCompare(boundaryChar.charAt(i), 'zh-Hans-CN') < 0) {
        return pinyin.charAt(i - 1) || '#';
      }
    }
    return 'Z';
  }
  return '#'; // 数字、特殊符号等归为 #
}

Page({
  data: { 
    friends: [], 
    visibleFriends: [], 
    friendKeyword: '', 
    selectedCount: 0, 
    loading: false, 
    error: '',
    letterList: [], // 右侧导航条字母集合
    toView: '' ,     // 用于 scroll-view 跳转的锚点 ID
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
    // ... 其他方法 ...

    applySelection() {
      // 1. 更新完整列表中的 checked 状态（保证数据一致性）
      const updatedFriends = this.data.friends.map(friend => ({
        ...friend,
        checked: this._selected.has(friend.id)
      }));
  
      // 2. 从更新后的全量列表中，提取当前应该显示的列表（基于当前的搜索关键词）
      const updatedVisible = filterFriends(updatedFriends, this.data.friendKeyword);
  
      // 3. 更新到页面
      this.setData({
        friends: updatedFriends,
        visibleFriends: updatedVisible,
        selectedCount: this._selected.size // 直接使用 Set 的 size 更准确
      });
    },
 async loadFriends() {
    const generation = ++this._generation
    this.setData({ loading: true, error: '' })
    try {
      await api.ensurePlayer()
      const { friends } = await api.request('/friends')
      if (this._destroyed || generation !== this._generation) return
      
      // 1. 给每个好友打上首字母标签
      const processedFriends = friends.map(friend => ({
        ...friend,
        initial: getFirstLetter(friend.nickname)
      }))

      // 2. 按照首字母 A-Z 排序，并将 # 排在最后
      processedFriends.sort((a, b) => {
        if (a.initial !== b.initial) {
          if (a.initial === '#') return 1;
          if (b.initial === '#') return -1;
          return a.initial < b.initial ? -1 : 1;
        }
        // 同首字母内，按昵称拼音排序
        return (a.nickname || '').localeCompare(b.nickname || '', 'zh-Hans-CN');
      })

      // 3. 提取右侧导航条需要的字母列表（去重）
      const letterList = [...new Set(processedFriends.map(f => f.initial))]

      this.setData({ 
        friends: processedFriends, 
        visibleFriends: processedFriends,
        letterList: letterList
      })
      this.applySelection()
    } catch (error) {
      if (!this._destroyed && generation === this._generation) this.setData({ error: api.errorText(error) })
    } finally {
      if (!this._destroyed && generation === this._generation) this.setData({ loading: false })
    }
  },
  applySelection() {
    const updatedFriends = this.data.friends.map(friend => ({
      ...friend,
      checked: this._selected.has(friend.id)
    }));
    const updatedVisible = filterFriends(updatedFriends, this.data.friendKeyword);
    
    // 计算当前显示的列表中，是否所有项都已被选中
    const isAllSelected = updatedVisible.length > 0 && updatedVisible.every(friend => this._selected.has(friend.id));

    this.setData({
      friends: updatedFriends,
      visibleFriends: updatedVisible,
      selectedCount: this._selected.size,
      isAllSelected: isAllSelected // 更新全选状态
    });
  },

  // 全选/取消全选事件
  onToggleAll() {
    const { visibleFriends, isAllSelected } = this.data;
    if (visibleFriends.length === 0) return; // 没有数据时不可操作

    if (isAllSelected) {
      // 如果当前已全选，则取消全选当前显示的列表
      visibleFriends.forEach(friend => this._selected.delete(friend.id));
    } else {
      // 如果未全选，则把当前显示的列表全部加入选中集合
      visibleFriends.forEach(friend => this._selected.add(friend.id));
    }
    
    // 重新应用选中状态
    this.applySelection();
  },
  onFriendSearchInput(event) {
    const friendKeyword = event.detail.value
    const filtered = filterFriends(this.data.friends, friendKeyword)
    // 搜索时重置一下 toView，防止滚动位置错乱
    this.setData({ friendKeyword, visibleFriends: filtered, toView: '' }, () => {
      this.applySelection()
    })
  },

  // 新增：点击右侧字母条跳转
  onLetterTap(e) {
    const letter = e.currentTarget.dataset.letter
    // 先清空再赋值，确保连续点击同一个字母时也能正确触发滚动
    this.setData({ toView: '' }, () => {
      this.setData({ toView: 'anchor-' + letter })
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
