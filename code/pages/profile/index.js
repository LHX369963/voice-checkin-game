// AI-created: company=OpenAI; model=unknown; agent=Codex; date=2026-10-14
// 个人页：服务器恢复账号资料和打卡记录，头像与昵称分别保存，游戏会话继续保留。
const api = require('../../utils/api')
const theme = require('../../utils/theme')
const presentation = require('../../utils/presentation')
Page({
  data: { loading: false, saving: false, avatarSaving: false, avatarSrc: '', error: '', errorArea: '', player: null, nickname: '', records: [], hasMore: false, editingNickname: false },
  onLoad() { this._visible = true; this._destroyed = false; this._load = 0 },
  onShow() { theme.applyTheme(this); this._visible = true; this.loadProfile() },
  onHide() { this._visible = false; this._load += 1 },
  onUnload() { this._destroyed = true; this.onHide() },
  onPullDownRefresh() { return this.loadProfile().finally(() => wx.stopPullDownRefresh()) },
  onReachBottom() { if (this.data.hasMore && !this.data.loading && this.data.errorArea !== 'records') return this.loadProfile(true) },
  loadMoreRecords() { return this.loadProfile(true) },
  async loadProfile(append = false) {
    append = append === true
    // 写入过程中暂停资料刷新，避免旧响应把刚保存的头像或昵称覆盖掉。
    if (this.data.saving || this.data.avatarSaving || this._destroyed) return
    if (append && (this.data.loading || !this._cursor)) return
    const request = ++this._load
    this.setData({ loading: true, error: '', errorArea: '' })
    try {
      await api.ensurePlayer()
      if (!this._visible || request !== this._load) return
      const player = await api.request('/me' + (append ? '?before=' + this._cursor : ''))
      if (!this._visible || request !== this._load) return
      const records = player.records.map(presentation.recordView)
      this._cursor = player.next_cursor
      this.setData({ player, nickname: this.data.editingNickname ? this.data.nickname : player.nickname,
        avatarSrc: presentation.avatarUrl(player.avatar_url),
        records: append ? this.data.records.concat(records) : records, hasMore: !!player.next_cursor })
    } catch (error) {
      if (this._visible && request === this._load) this.setData({ error: api.errorText(error), errorArea: append && error.statusCode !== 401 ? 'records' : '',
        ...(error.statusCode === 401 ? { player: null, records: [], hasMore: false } : {}) })
    } finally {
      if (this._visible && request === this._load) this.setData({ loading: false })
    }
  },
  onNicknameInput(event) { this.setData({ nickname: event.detail.value, ...(this.data.errorArea === 'nickname' ? { error: '' } : {}) }) },
  async editNickname() {
    if (this.data.saving || this.data.loading || this.data.avatarSaving || !this.data.player) return
    if (this.hasNicknameChanges() && !await this.confirmNicknameDiscard()) return
    this.setData({ editingNickname: !this.data.editingNickname, nickname: this.data.player.nickname,
      ...(this.data.errorArea === 'nickname' ? { error: '' } : {}) })
  },
  hasNicknameChanges() {
    return !!(this.data.editingNickname && this.data.player && this.data.nickname.trim() !== this.data.player.nickname)
  },
  async confirmNicknameDiscard() {
    if (this._confirmingLeave) return false
    this._confirmingLeave = true
    try {
      const { confirm } = await api.invoke('showModal', { title: '放弃昵称修改', content: '昵称尚未保存，离开将放弃本次修改。',
        confirmText: '放弃修改', cancelText: '继续编辑' })
      return confirm && this._visible && !this._destroyed && !!this.data.player
    } catch (error) {
      if (!this._destroyed) this.setData({ error: api.errorText(error), errorArea: 'nickname' })
      return false
    } finally { this._confirmingLeave = false }
  },
  async openProfilePage(url) {
    if (this.data.saving || this.data.avatarSaving || this._destroyed) return
    if (this.hasNicknameChanges()) {
      if (!await this.confirmNicknameDiscard()) return
      this.setData({ nickname: this.data.player.nickname, editingNickname: false })
    }
    wx.navigateTo({ url })
  },
  async onChooseAvatar(event) {
    // 原生 chooseAvatar 返回临时文件路径；取消或未通过组件检测时没有有效图片回调。
    const filePath = event.detail.avatarUrl
    if (!filePath || this.data.avatarSaving || this.data.saving || this._destroyed) return
    // 使选择器返回时可能触发的 onShow 资料请求失效，头像保存结果优先。
    this._load += 1
    this.setData({ avatarSaving: true, loading: false, error: '' })
    try {
      await api.ensurePlayer()
      if (this._destroyed) return
      const result = await api.uploadAvatar(filePath)
      if (!this._destroyed) {
        this.setData({ player: { ...this.data.player, avatar_url: result.avatar_url },
          avatarSrc: presentation.avatarUrl(result.avatar_url) })
        if (this._visible) wx.showToast({ title: '头像已保存', icon: 'success' })
      }
    } catch (error) {
      if (!this._destroyed) this.setData({ error: api.errorText(error), errorArea: 'avatar' })
    } finally {
      if (!this._destroyed) this.setData({ avatarSaving: false })
    }
  },
  async saveNickname() {
    // 昵称与头像共用写入互斥条件，避免重复按钮操作和资料刷新争抢同一界面状态。
    const nickname = this.data.nickname.trim()
    if (this.data.saving || this.data.avatarSaving || this.data.loading || this._destroyed) return
    if (!nickname) { this.setData({ error: '请输入昵称', errorArea: 'nickname' }); return }
    this._load += 1
    this.setData({ saving: true, error: '' })
    try {
      await api.ensurePlayer()
      if (this._destroyed) return
      const result = await api.updatePlayerProfile({ nickname })
      if (!this._destroyed) {
        this.setData({ player: { ...this.data.player, nickname: result.nickname }, nickname: result.nickname, editingNickname: false })
        if (this._visible) wx.showToast({ title: '昵称已保存', icon: 'success' })
      }
    } catch (error) {
      if (!this._destroyed) this.setData({ error: api.errorText(error), errorArea: 'nickname' })
    } finally {
      if (!this._destroyed) this.setData({ saving: false })
    }
  },
  openFriends() { return this.openProfilePage('/pages/friends/index') },
  openRankings() { return this.openProfilePage('/pages/rankings/index') },
  openSettings() { return this.openProfilePage('/pages/settings/index') },
  openTask(event) { return this.openProfilePage('/pages/task/index?id=' + event.currentTarget.dataset.id) }
})
