// AI-created: company=OpenAI; model=unknown; agent=Codex; date=2026-10-14
// 发布和编辑共用一个页面；路由 id 表示编辑现有任务，未传入时创建公开任务。
const api = require('../../utils/api')
const { isCoordinate } = require('../../utils/location')
Page({
  data: { place: null, markers: [], spell: '', choosing: false, publishing: false, error: '',
    editing: false, loading: false, loaded: true },
  onLoad(options = {}) {
    this._visible = true
    this._destroyed = false
    if (options.id) {
      this._taskId = Number(options.id)
      this.setData({ editing: true, loaded: false })
      wx.setNavigationBarTitle({ title: '编辑任务' })
      this._initialLoad = this.loadTask()
    }
  },
  onShow() { this._visible = true },
  onHide() { this._visible = false },
  onUnload() { this._visible = false; this._destroyed = true },
  async loadTask() {
    // 读取发布者与任务状态供界面提示；最终编辑权限仍由服务器校验。
    if (this.data.loading) return
    this.setData({ loading: true, loaded: false, error: '' })
    try {
      await api.ensurePlayer()
      if (this._destroyed) return
      const { task } = await api.request('/tasks/' + this._taskId)
      if (this._destroyed) return
      const player = api.player()
      if (!player || player.id !== task.creator_id) throw new Error('当前玩家无法编辑这项任务')
      if (task.status !== 'open') throw new Error('这项任务已经结束')
      // 保存读取时的版本，提交后端进行乐观并发控制，避免覆盖其他编辑。
      this._version = task.version
      this.setData({ place: { latitude: task.latitude, longitude: task.longitude, name: task.place_name, address: task.address },
        spell: task.spell, loaded: true,
        markers: [{ id: 1, latitude: task.latitude, longitude: task.longitude, width: 30, height: 45 }] })
    } catch (error) {
      if (!this._destroyed) this.setData({ error: api.errorText(error) })
    } finally {
      if (!this._destroyed) this.setData({ loading: false })
    }
  },
  onSpellInput(event) { this.setData({ spell: event.detail.value }) },
  async choosePlace() {
    // 使用微信原生选点界面，返回地点名、地址及 GCJ-02 坐标。
    if (this.data.choosing || this.data.publishing || !this.data.loaded) return
    this.setData({ choosing: true, error: '' })
    try {
      const place = await api.chooseLocation()
      if (this._destroyed) return
      if (!isCoordinate(place)) throw new Error('选点坐标无效，请重新选择')
      this.setData({ place: { latitude: place.latitude, longitude: place.longitude,
        name: place.name || '选定地点', address: place.address || '' },
        markers: [{ id: 1, latitude: place.latitude, longitude: place.longitude, width: 30, height: 45 }] })
    } catch (error) {
      if (!this._destroyed && error.errMsg !== 'chooseLocation:fail cancel') this.setData({ error: api.errorText(error) })
    } finally {
      if (!this._destroyed) this.setData({ choosing: false })
    }
  },
  async publish() {
    // 互斥按钮操作，编辑版本冲突后需要重新读取任务才能继续提交。
    if (this.data.publishing || this.data.choosing || !this.data.loaded) return
    const place = this.data.place
    const spell = this.data.spell.trim()
    if (!place || !spell) { this.setData({ error: '请选择地点并填写咒语' }); return }
    this.setData({ publishing: true, error: '' })
    try {
      await api.ensurePlayer()
      if (this._destroyed || !this._visible) return
      // 咒语内容安全检查由服务器在写入前完成，错误通过公共 API 包装器显示。
      const task = await api.request(this.data.editing ? '/tasks/' + this._taskId : '/tasks', {
        method: this.data.editing ? 'PATCH' : 'POST',
        data: { place_name: place.name, address: place.address,
          latitude: place.latitude, longitude: place.longitude, spell,
          ...(this.data.editing ? { version: this._version } : {}) } })
      if (!this._destroyed && this._visible) {
        if (this.data.editing) { wx.navigateBack(); wx.showToast({ title: '已保存', icon: 'success' }) }
        else wx.redirectTo({ url: '/pages/task/index?id=' + task.id })
      }
    } catch (error) {
      if (!this._destroyed && this._visible) this.setData({ error: api.errorText(error),
        loaded: !this.data.editing || (this.data.loaded && ![401, 403, 409].includes(error.statusCode)) })
    } finally {
      if (!this._destroyed) this.setData({ publishing: false })
    }
  }
})
