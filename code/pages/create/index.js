// AI-created: company=OpenAI; model=unknown; agent=Codex; date=2026-10-14
// 发布和编辑共用一个页面；路由 id 表示编辑现有任务，未传入时创建公开任务。
const api = require('../../utils/api')
const theme = require('../../utils/theme')
const { CHECKIN_RADIUS_METERS, isCoordinate } = require('../../utils/location')
Page({
  data: { place: null, markers: [], spell: '', choosing: false, publishing: false, error: '', permissionScope: '',
    editing: false, loading: false, loaded: true, maxSuccessCount: '1', radius: String(CHECKIN_RADIUS_METERS), moreSettings: false,
    hasDeadline: false, deadlineDate: '', deadlineTime: '', today: '' },
  onPermissionSettings(event) {
    if (event.detail.authSetting && event.detail.authSetting[this.data.permissionScope]) {
      this.setData({ permissionScope: '', error: '' })
    }
  },
  onLoad(options = {}) {
    this._visible = true
    this._destroyed = false
    const today = new Date()
    const date = today.getFullYear() + '-' + String(today.getMonth() + 1).padStart(2, '0') + '-' + String(today.getDate()).padStart(2, '0')
    this.setData({ today: date, deadlineDate: date })
    if (options.id) {
      this._taskId = Number(options.id)
      this.setData({ editing: true, loaded: false })
      wx.setNavigationBarTitle({ title: '编辑任务' })
      this._initialLoad = this.loadTask()
    }
  },
  onShow() { theme.applyTheme(this); this._visible = true; this.finishPublish() },
  onHide() { this._visible = false },
  onUnload() { this._visible = false; this._destroyed = true },
  finishPublish() {
    if (this._destroyed || !this._visible || !this._publishedTask || this._publishHandled) return
    this._publishHandled = true
    if (this.data.editing) { wx.navigateBack(); wx.showToast({ title: '已保存', icon: 'success' }) }
    else wx.redirectTo({ url: '/pages/task/index?id=' + this._publishedTask.id })
  },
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
      if (task.success_count) throw new Error('已有成功记录，任务内容已锁定')
      // 保存读取时的版本，提交后端进行乐观并发控制，避免覆盖其他编辑。
      this._version = task.version
      const deadline = task.deadline ? new Date(task.deadline) : null
      this.setData({ place: { latitude: task.latitude, longitude: task.longitude, name: task.place_name, address: task.address },
        spell: task.spell, loaded: true, maxSuccessCount: String(task.max_success_count), radius: String(task.radius),
        hasDeadline: !!deadline, moreSettings: task.radius !== CHECKIN_RADIUS_METERS || !!deadline,
        ...(deadline ? { deadlineDate: deadline.getFullYear() + '-' + String(deadline.getMonth() + 1).padStart(2, '0') + '-' + String(deadline.getDate()).padStart(2, '0'),
          deadlineTime: String(deadline.getHours()).padStart(2, '0') + ':' + String(deadline.getMinutes()).padStart(2, '0') } : {}),
        markers: [{ id: 1, latitude: task.latitude, longitude: task.longitude, width: 30, height: 45 }] })
    } catch (error) {
      if (!this._destroyed) this.setData({ error: api.errorText(error) })
    } finally {
      if (!this._destroyed) this.setData({ loading: false })
    }
  },
  onSpellInput(event) { this.setData({ spell: event.detail.value }) },
  onCountInput(event) { this.setData({ maxSuccessCount: event.detail.value }) },
  onRadiusInput(event) { this.setData({ radius: event.detail.value }) },
  toggleMore() { this.setData({ moreSettings: !this.data.moreSettings }) },
  onDeadlineSwitch(event) { this.setData({ hasDeadline: event.detail.value }) },
  onDeadlineDate(event) { this.setData({ deadlineDate: event.detail.value }) },
  onDeadlineTime(event) { this.setData({ deadlineTime: event.detail.value }) },
  async choosePlace() {
    // 使用微信原生选点界面，返回地点名、地址及 GCJ-02 坐标。
    if (this.data.choosing || this.data.publishing || !this.data.loaded) return
    this.setData({ choosing: true, error: '', permissionScope: '' })
    try {
      await api.authorize('scope.userLocation')
      if (this._destroyed || !this._visible) return
      const place = await api.invoke('chooseLocation')
      if (this._destroyed) return
      if (!isCoordinate(place)) throw new Error('选点坐标无效，请重新选择')
      this.setData({ place: { latitude: place.latitude, longitude: place.longitude,
        name: place.name || '选定地点', address: place.address || '' },
        markers: [{ id: 1, latitude: place.latitude, longitude: place.longitude, width: 30, height: 45 }] })
    } catch (error) {
      if (!this._destroyed && error.errMsg !== 'chooseLocation:fail cancel') this.setData({ error: api.errorText(error), permissionScope: error.permissionScope || '' })
    } finally {
      if (!this._destroyed) this.setData({ choosing: false })
    }
  },
  async publish() {
    // 互斥按钮操作，编辑版本冲突后需要重新读取任务才能继续提交。
    if (this.data.publishing || this._publishedTask || this.data.choosing || !this.data.loaded) return
    const place = this.data.place
    const spell = this.data.spell.trim()
    if (!place || !spell) { this.setData({ error: '请选择地点并填写咒语' }); return }
    const maxSuccessCount = Number(this.data.maxSuccessCount)
    const radius = Number(this.data.radius)
    if (!Number.isSafeInteger(maxSuccessCount) || maxSuccessCount < 1) { this.setData({ error: '完成名额请输入正整数' }); return }
    if (!Number.isSafeInteger(radius) || radius < 1) { this.setData({ error: '打卡半径请输入正整数' }); return }
    let deadline = null
    if (this.data.hasDeadline) {
      const date = new Date(this.data.deadlineDate + 'T' + this.data.deadlineTime + ':00')
      if (!this.data.deadlineTime || !Number.isFinite(date.getTime()) || date.getTime() <= Date.now()) {
        this.setData({ error: '请选择未来的截止日期和时间' }); return
      }
      deadline = date.toISOString()
    }
    this.setData({ publishing: true, error: '' })
    try {
      await api.ensurePlayer()
      if (this._destroyed || !this._visible) return
      // 咒语内容安全检查由服务器在写入前完成，错误通过公共 API 包装器显示。
      const task = await api.request(this.data.editing ? '/tasks/' + this._taskId : '/tasks', {
        method: this.data.editing ? 'PATCH' : 'POST',
        data: { place_name: place.name, address: place.address,
          latitude: place.latitude, longitude: place.longitude, spell, max_success_count: maxSuccessCount, radius, deadline,
          ...(this.data.editing ? { version: this._version } : {}) } })
      if (this._destroyed) return
      this._publishedTask = task
      this.finishPublish()
    } catch (error) {
      if (!this._destroyed) this.setData({ error: api.errorText(error),
        loaded: !this.data.editing || (this.data.loaded && ![401, 403, 409].includes(error.statusCode)) })
    } finally {
      if (!this._destroyed) this.setData({ publishing: false })
    }
  }
})
