// AI-created: company=OpenAI; model=unknown; agent=Codex; date=2026-10-14
const api = require('../../utils/api')
const theme = require('../../utils/theme')
const { PRESET_SPELLS } = require('../../utils/presentation')
const { CHECKIN_RADIUS_METERS, isCoordinate } = require('../../utils/location')

Page({
  data: {
    place: null,
    markers: [],
    presetSpells: PRESET_SPELLS,
    spell: PRESET_SPELLS[0],
    choosing: false,
    publishing: false,
    error: '',
    permissionScope: '',
    editing: false,
    loading: false,
    loaded: true,
    radius: CHECKIN_RADIUS_METERS,
    showDeadline: false,
    hasDeadline: false,
    deadlineDate: '',
    deadlineTime: '',
    today: '',
    allowRepeat: false,
    participantLimit: 1,
    serviceReady: false,
    checkingService: false,
    serviceError: '',
    errorArea: '',
    fieldErrors: {}
  },
  onPermissionSettings(event) {
    if (event.detail.authSetting && event.detail.authSetting[this.data.permissionScope]) {
      this.setData({ permissionScope: '', error: '' })
    }
  },
  onLoad(options = {}) {
    this._visible = true
    this._destroyed = false
    this._serviceLoad = 0
    const today = new Date()
    const date = today.getFullYear() + '-' + String(today.getMonth() + 1).padStart(2, '0') + '-' + String(today.getDate()).padStart(2, '0')
    this.setData({ today: date, deadlineDate: date })
    if (options.id) {
      this._taskId = Number(options.id)
      this.setData({ editing: true, loaded: false })
      wx.setNavigationBarTitle({ title: '编辑打卡点' })
      this._initialLoad = this.loadTask()
    }
    this._savedForm = this.formSnapshot()
    this._hasChanges = false
  },
  onShow() {
    theme.applyTheme(this)
    this._visible = true
    if (this._publishedTask) return this.finishPublish()
    this.updateLeaveAlert()
    return this.checkService()
  },
  onHide() { this._visible = false },
  onUnload() { this._visible = false; this._destroyed = true },
  finishPublish() {
    if (this._destroyed || !this._visible || !this._publishedTask || this._publishHandled) return
    this._publishHandled = true
    wx.disableAlertBeforeUnload()
    if (this.data.editing) { wx.navigateBack(); wx.showToast({ title: '已保存', icon: 'success' }) }
    else wx.redirectTo({ url: '/pages/task/index?id=' + this._publishedTask.id })
  },
  async checkService() {
    const request = ++this._serviceLoad
    this.setData({ checkingService: true, serviceReady: false, serviceError: '',
      ...(this.data.error === this.data.serviceError ? { error: '' } : {}) })
    try {
      await api.requireCapabilities(['task_management'])
      if (!this._destroyed && this._visible && request === this._serviceLoad) this.setData({ serviceReady: true })
      return !this._destroyed && this._visible && request === this._serviceLoad
    } catch (error) {
      if (!this._destroyed && this._visible && request === this._serviceLoad) this.setData({ serviceError: api.errorText(error), error: api.errorText(error) })
      return false
    } finally {
      if (!this._destroyed && request === this._serviceLoad) this.setData({ checkingService: false })
    }
  },
  async loadTask() {
    if (this.data.loading) return
    this.setData({ loading: true, loaded: false, error: '' })
    try {
      await api.ensurePlayer()
      if (this._destroyed) return
      const { task } = await api.request('/tasks/' + this._taskId)
      if (this._destroyed) return
      if (!['open', 'active'].includes(task.status)) throw new Error('该打卡点已经结束')
      if (task.can_edit === false) throw new Error('已有打卡记录，内容已锁定')
      this._version = task.version
      const deadline = task.deadline ? new Date(task.deadline) : null
      const spell = PRESET_SPELLS.includes(task.spell) ? task.spell : PRESET_SPELLS[0]
      const radius = Math.max(5, Math.min(100, Number(task.radius) || CHECKIN_RADIUS_METERS))
      this.setData({
        place: { latitude: task.latitude, longitude: task.longitude, name: task.place_name, address: task.address },
        spell,
        loaded: true,
        radius,
        allowRepeat: !!task.allow_repeat,
        participantLimit: task.participant_limit,
        hasDeadline: !!deadline,
        showDeadline: !!deadline,
        ...(deadline ? {
          deadlineDate: deadline.getFullYear() + '-' + String(deadline.getMonth() + 1).padStart(2, '0') + '-' + String(deadline.getDate()).padStart(2, '0'),
          deadlineTime: String(deadline.getHours()).padStart(2, '0') + ':' + String(deadline.getMinutes()).padStart(2, '0')
        } : {}),
        markers: [{ id: 1, latitude: task.latitude, longitude: task.longitude, width: 30, height: 45 }]
      })
      this._savedForm = this.formSnapshot()
      this.updateLeaveAlert()
    } catch (error) {
      if (!this._destroyed) this.setData({ error: api.errorText(error) })
    } finally {
      if (!this._destroyed) this.setData({ loading: false })
    }
  },
  formSnapshot() {
    const d = this.data
    return JSON.stringify([d.place, d.spell, d.radius, d.participantLimit, d.allowRepeat, d.hasDeadline, d.deadlineDate, d.deadlineTime])
  },
  updateLeaveAlert() {
    if (!this._visible || this._destroyed) return
    const changed = this.formSnapshot() !== this._savedForm
    if (changed === this._hasChanges) return
    this._hasChanges = changed
    if (changed) wx.enableAlertBeforeUnload({ message: '设置尚未保存，离开将放弃修改。' })
    else wx.disableAlertBeforeUnload()
  },
  updateForm(values) {
    const fieldErrors = { ...this.data.fieldErrors }
    Object.keys(values).forEach(key => {
      const field = key.startsWith('deadline') || key === 'hasDeadline' ? 'deadline' : key
      delete fieldErrors[field]
    })
    this.setData({ ...values, fieldErrors, error: '' })
    this.updateLeaveAlert()
  },
  selectSpell(event) {
    const spell = event.currentTarget.dataset.spell
    if (PRESET_SPELLS.includes(spell) && !this.data.publishing && this.data.loaded) {
      this.updateForm({ spell })
    }
  },
  onRadiusSlide(event) {
    this.updateForm({ radius: Number(event.detail.value) || CHECKIN_RADIUS_METERS })
  },
  onParticipantLimitChange(event) { this.updateForm({ participantLimit: Number(event.detail.value) }) },
  onRepeatSwitch(event) { this.updateForm({ allowRepeat: event.detail.value }) },
  toggleDeadline() { this.setData({ showDeadline: !this.data.showDeadline }) },
  onDeadlineSwitch(event) { this.updateForm({ hasDeadline: event.detail.value }) },
  onDeadlineDate(event) { this.updateForm({ deadlineDate: event.detail.value }) },
  onDeadlineTime(event) { this.updateForm({ deadlineTime: event.detail.value }) },
  async choosePlace() {
    if (this.data.choosing || this.data.publishing || !this.data.loaded) return
    this.setData({ choosing: true, error: '', errorArea: 'place', permissionScope: '' })
    try {
      await api.authorize('scope.userLocation')
      if (this._destroyed || !this._visible) return
      const place = await api.invoke('chooseLocation')
      if (this._destroyed) return
      if (!isCoordinate(place)) throw new Error('选点坐标无效，请重新选择')
      this.updateForm({
        place: { latitude: place.latitude, longitude: place.longitude, name: place.name || '打卡地点', address: place.address || '' },
        markers: [{ id: 1, latitude: place.latitude, longitude: place.longitude, width: 30, height: 45 }]
      })
    } catch (error) {
      if (!this._destroyed && error.errMsg !== 'chooseLocation:fail cancel') {
        this.setData({ error: api.errorText(error), permissionScope: error.permissionScope || '' })
      }
    } finally {
      if (!this._destroyed) this.setData({ choosing: false })
    }
  },
  async publish() {
    if (this.data.publishing || this._publishedTask || this.data.choosing || !this.data.loaded) return
    const place = this.data.place
    const spell = this.data.spell
    if (!place) { this.setData({ fieldErrors: { place: '请选择打卡地点' }, error: '请选择打卡地点' }); return }
    if (!PRESET_SPELLS.includes(spell)) { this.setData({ fieldErrors: { spell: '请选择核验口令' }, error: '请选择核验口令' }); return }
    if (!Number.isSafeInteger(this.data.participantLimit) || this.data.participantLimit < 1) {
      this.setData({ fieldErrors: { participantLimit: '请输入大于零的整数名额' }, error: '请输入大于零的整数名额' })
      return
    }
    let deadline = null
    if (this.data.hasDeadline) {
      const date = new Date(this.data.deadlineDate + 'T' + this.data.deadlineTime + ':00')
      if (!this.data.deadlineTime || !Number.isFinite(date.getTime()) || date.getTime() <= Date.now()) {
        this.setData({ showDeadline: true, fieldErrors: { deadline: '请选择未来的截止日期和时间' }, error: '请选择未来的截止日期和时间' })
        return
      }
      deadline = date.toISOString()
    }
    this.setData({ publishing: true, error: '', errorArea: 'publish', permissionScope: '', fieldErrors: {} })
    try {
      if (!this.data.serviceReady && !await this.checkService()) return
      await api.ensurePlayer()
      if (this._destroyed || !this._visible) return
      const task = await api.request(this.data.editing ? '/tasks/' + this._taskId : '/tasks', {
        method: this.data.editing ? 'PATCH' : 'POST',
        data: {
          title: place.name,
          place_name: place.name,
          address: place.address,
          latitude: place.latitude,
          longitude: place.longitude,
          spell,
          participant_limit: this.data.participantLimit,
          visibility: 'public',
          recipient_ids: [],
          allow_repeat: this.data.allowRepeat,
          radius: Number(this.data.radius) || CHECKIN_RADIUS_METERS,
          deadline,
          ...(this.data.editing ? { version: this._version } : {})
        }
      })
      if (this._destroyed) return
      this._publishedTask = task
      this.finishPublish()
    } catch (error) {
      if (!this._destroyed) {
        this.setData({
          error: api.errorText(error),
          loaded: !this.data.editing || (this.data.loaded && ![401, 403, 409].includes(error.statusCode))
        })
      }
    } finally {
      if (!this._destroyed) this.setData({ publishing: false })
    }
  }
})
