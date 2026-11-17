// AI-created: company=OpenAI; model=unknown; agent=Codex; date=2026-10-14
// 发布和编辑共用一个页面；路由 id 表示编辑现有任务，未传入时创建公开任务。
const api = require('../../utils/api')
const theme = require('../../utils/theme')
const presentation = require('../../utils/presentation')
const { MAX_SPELL_LENGTH } = require('../../utils/recorder')
const { CHECKIN_RADIUS_METERS, isCoordinate } = require('../../utils/location')
Page({
  data: { title: '', place: null, markers: [], spell: '', choosing: false, publishing: false, error: '', permissionScope: '',
    editing: false, loading: false, loaded: true, maxSuccessCount: '1', radius: String(CHECKIN_RADIUS_METERS), showRadius: false, showDeadline: false,
    hasDeadline: false, deadlineDate: '', deadlineTime: '', today: '', visibility: 'public', recipients: [], allowRepeat: false, radiusSlider: CHECKIN_RADIUS_METERS,
    serviceReady: false, checkingService: false, serviceError: '', errorArea: '', fieldErrors: {}, invalidField: '' },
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
      wx.setNavigationBarTitle({ title: '编辑任务' })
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
      if (!['open', 'active'].includes(task.status)) throw new Error('这项任务已经结束')
      if (task.success_count) throw new Error('已有成功记录，任务内容已锁定')
      if (task.can_edit === false) throw new Error('任务已被响应，内容已锁定')
      let recipients = []
      if (task.visibility === 'directed') {
        const result = await api.request('/tasks/' + this._taskId + '/assignments')
        if (this._destroyed) return
        recipients = result.assignments.map(item => ({ id: item.player_id, nickname: item.nickname }))
      }
      // 保存读取时的版本，提交后端进行乐观并发控制，避免覆盖其他编辑。
      this._version = task.version
      const deadline = task.deadline ? new Date(task.deadline) : null
      this.setData({ title: presentation.taskView(task).title,
        place: { latitude: task.latitude, longitude: task.longitude, name: task.place_name, address: task.address },
        spell: task.spell, loaded: true, maxSuccessCount: String(task.participant_limit || task.max_success_count), radius: String(task.radius),
        visibility: task.visibility || 'public', recipients, allowRepeat: !!task.allow_repeat, radiusSlider: Math.min(100, task.radius),
        hasDeadline: !!deadline, showRadius: task.radius !== CHECKIN_RADIUS_METERS, showDeadline: !!deadline,
        ...(deadline ? { deadlineDate: deadline.getFullYear() + '-' + String(deadline.getMonth() + 1).padStart(2, '0') + '-' + String(deadline.getDate()).padStart(2, '0'),
          deadlineTime: String(deadline.getHours()).padStart(2, '0') + ':' + String(deadline.getMinutes()).padStart(2, '0') } : {}),
        markers: [{ id: 1, latitude: task.latitude, longitude: task.longitude, width: 30, height: 45 }] })
      this._savedForm = this.formSnapshot()
      this.updateLeaveAlert()
    } catch (error) {
      if (!this._destroyed) this.setData({ error: api.errorText(error) })
    } finally {
      if (!this._destroyed) this.setData({ loading: false })
    }
  },
  formSnapshot() {
    const data = this.data
    return JSON.stringify([data.title.trim(), data.place, data.spell.trim(), data.visibility,
      data.recipients.map(item => item.id), data.maxSuccessCount, data.radius, data.allowRepeat,
      data.hasDeadline, data.deadlineDate, data.deadlineTime])
  },
  updateLeaveAlert() {
    if (!this._visible || this._destroyed) return
    const changed = this.formSnapshot() !== this._savedForm
    if (changed === this._hasChanges) return
    this._hasChanges = changed
    if (changed) wx.enableAlertBeforeUnload({ message: '任务修改尚未保存，离开将放弃修改。' })
    else wx.disableAlertBeforeUnload()
  },
  updateForm(values) {
    const fieldErrors = { ...this.data.fieldErrors }
    let invalidField = this.data.invalidField
    for (const key of Object.keys(values)) {
      const field = key.startsWith('deadline') || key === 'hasDeadline' ? 'deadline' : key
      delete fieldErrors[field]
      if (field === invalidField) invalidField = ''
    }
    if (Object.prototype.hasOwnProperty.call(values, 'visibility')) {
      delete fieldErrors.recipients
      delete fieldErrors.maxSuccessCount
      if (['recipients', 'maxSuccessCount'].includes(invalidField)) invalidField = ''
    }
    this.setData({ ...values, fieldErrors, invalidField, error: invalidField ? this.data.error : '' })
    this.updateLeaveAlert()
  },
  showFieldError(field, message) {
    this.setData({ fieldErrors: { [field]: message }, invalidField: field, error: message,
      ...(field === 'radius' ? { showRadius: true } : {}),
      ...(field === 'deadline' ? { showDeadline: true } : {}) }, () => wx.pageScrollTo({ selector: '#field-' + field }))
  },
  onTitleInput(event) { this.updateForm({ title: event.detail.value }) },
  onSpellInput(event) { this.updateForm({ spell: event.detail.value }) },
  onCountInput(event) { this.updateForm({ maxSuccessCount: event.detail.value }) },
  onRadiusInput(event) {
    const radius = event.detail.value
    this.updateForm({ radius, radiusSlider: Math.max(1, Math.min(100, Number(radius) || 1)) })
  },
  onRadiusSlide(event) { this.updateForm({ radius: String(event.detail.value), radiusSlider: event.detail.value }) },
  onRepeatSwitch(event) { this.updateForm({ allowRepeat: event.detail.value }) },
  onVisibility(event) {
    if (!this.data.editing && !this.data.publishing) this.updateForm({ visibility: event.detail.value })
  },
  chooseRecipients() {
    if (this.data.publishing || !this.data.loaded) return
    wx.navigateTo({ url: '/pages/recipients/index', events: {
      recipientsSelected: recipients => { if (!this._destroyed) this.updateForm({ recipients }) }
    }, success: result => result.eventChannel.emit('initial', this.data.recipients) })
  },
  toggleRadius() { this.setData({ showRadius: !this.data.showRadius }) },
  toggleDeadline() { this.setData({ showDeadline: !this.data.showDeadline }) },
  onDeadlineSwitch(event) { this.updateForm({ hasDeadline: event.detail.value }) },
  onDeadlineDate(event) { this.updateForm({ deadlineDate: event.detail.value }) },
  onDeadlineTime(event) { this.updateForm({ deadlineTime: event.detail.value }) },
  async choosePlace() {
    // 使用微信原生选点界面，返回地点名、地址及 GCJ-02 坐标。
    if (this.data.choosing || this.data.publishing || !this.data.loaded) return
    this.setData({ choosing: true, error: '', errorArea: 'place', permissionScope: '' })
    try {
      await api.authorize('scope.userLocation')
      if (this._destroyed || !this._visible) return
      const place = await api.invoke('chooseLocation')
      if (this._destroyed) return
      if (!isCoordinate(place)) throw new Error('选点坐标无效，请重新选择')
      this.updateForm({ place: { latitude: place.latitude, longitude: place.longitude,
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
    if (!place) { this.showFieldError('place', '请选择任务地点'); return }
    if (!spell) { this.showFieldError('spell', '请填写打卡咒语'); return }
    if (Array.from(spell).length > MAX_SPELL_LENGTH) { this.showFieldError('spell', '打卡咒语最多 ' + MAX_SPELL_LENGTH + ' 个字'); return }
    const maxSuccessCount = Number(this.data.maxSuccessCount)
    const radius = Number(this.data.radius)
    if (this.data.visibility === 'directed' && !this.data.recipients.length) { this.showFieldError('recipients', '请选择接收好友'); return }
    if (this.data.visibility === 'public' && (!/^\d+$/.test(this.data.maxSuccessCount) || !Number.isSafeInteger(maxSuccessCount) || maxSuccessCount < 1)) { this.showFieldError('maxSuccessCount', '人数上限请输入正整数'); return }
    if (!/^\d+$/.test(this.data.radius) || !Number.isSafeInteger(radius) || radius < 1) { this.showFieldError('radius', '打卡半径请输入正整数'); return }
    let deadline = null
    if (this.data.hasDeadline) {
      const date = new Date(this.data.deadlineDate + 'T' + this.data.deadlineTime + ':00')
      if (!this.data.deadlineTime || !Number.isFinite(date.getTime()) || date.getTime() <= Date.now()) {
        this.showFieldError('deadline', '请选择未来的截止日期和时间'); return
      }
      deadline = date.toISOString()
    }
    this.setData({ publishing: true, error: '', errorArea: 'publish', permissionScope: '', invalidField: '', fieldErrors: {} })
    try {
      if (!this.data.serviceReady && !await this.checkService()) return
      await api.ensurePlayer()
      if (this._destroyed || !this._visible) return
      // 咒语内容安全检查由服务器在写入前完成，错误通过公共 API 包装器显示。
      const task = await api.request(this.data.editing ? '/tasks/' + this._taskId : '/tasks', {
        method: this.data.editing ? 'PATCH' : 'POST',
        data: { title: this.data.title.trim(), place_name: place.name, address: place.address,
          latitude: place.latitude, longitude: place.longitude, spell, participant_limit: this.data.visibility === 'directed' ? this.data.recipients.length : maxSuccessCount,
          visibility: this.data.visibility, recipient_ids: this.data.visibility === 'directed' ? this.data.recipients.map(item => item.id) : [], allow_repeat: this.data.allowRepeat, radius, deadline,
          ...(this.data.editing ? { version: this._version } : {}) } })
      if (this._destroyed) return
      this._publishedTask = task
      this.finishPublish()
    } catch (error) {
      if (!this._destroyed) {
        this.setData({ error: api.errorText(error),
          errorArea: this.data.editing && [401, 403, 409].includes(error.statusCode) ? 'edit' : 'publish',
          loaded: !this.data.editing || (this.data.loaded && ![401, 403, 409].includes(error.statusCode)) })
        const fields = { title: 'title', place_name: 'place', address: 'place', latitude: 'place', longitude: 'place',
          spell: 'spell', participant_limit: 'maxSuccessCount', radius: 'radius', deadline: 'deadline', recipient_ids: 'recipients' }
        const invalid = (error.validationErrors || []).find(item => item.loc && fields[item.loc[1]])
        if (invalid) this.showFieldError(fields[invalid.loc[1]], /[\u3400-\u9fff]/.test(invalid.msg) ? invalid.msg : '填写有误，请检查后重试')
      }
    } finally {
      if (!this._destroyed) this.setData({ publishing: false })
    }
  }
})
