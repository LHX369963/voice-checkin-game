// AI-created: company=OpenAI; model=unknown; agent=Codex; date=2026-10-14
const api = require('../../utils/api')
const theme = require('../../utils/theme')
const presentation = require('../../utils/presentation')
const { recordingLimitSeconds, startRecorder, stopRecorder, statRecording } = require('../../utils/recorder')
const { assessLocation } = require('../../utils/location')

function vibrateMic() {
  if (typeof wx.vibrateShort === 'function') wx.vibrateShort({ type: 'light', fail() {} })
}

function formatClock(seconds) {
  return String(Math.floor(seconds / 60)).padStart(2, '0') + ':' + String(seconds % 60).padStart(2, '0')
}

Page({
  data: {
    task: null, markers: [], records: [], visibleRecords: [], loading: false, error: '', permissionScope: '',
    errorArea: '', phase: 'idle', statusText: '', seconds: 0, recordingTime: '00:00', maxSeconds: 5,
    maxRecordingTime: '00:05', distanceText: '', withinRadius: false, success: false, completedAt: '',
    elapsedText: '', isDevtools: false, canEdit: false, canManage: false, managing: false,
    pendingUpload: false, pendingState: '', recordsError: '', recordsLoading: false, recordsMore: false,
    recordCount: 0, locating: false, locationExpanded: true, locationState: 'unknown',
    locationHint: '先定位，确认是否到达打卡地点', locationAccuracyText: '', cancelling: false,
    holdRecording: false, holdCancel: false
  },
  onPermissionSettings(event) {
    if (event.detail.authSetting && event.detail.authSetting[this.data.permissionScope]) {
      this.setData({ permissionScope: '', error: '' })
    }
  },
  onLoad(options) {
    this._taskId = Number(options.id)
    this._visible = true
    this._destroyed = false
    this._load = 0
    this._operation = 0
    this._recordsLoad = 0
    this._locate = 0
    this._recorderHandlers = {
      Start: () => this.onRecordStart(), Stop: result => this.onRecordStop(result),
      Error: error => this.onRecordError(error),
      InterruptionBegin: () => this.onRecordInterruptionBegin(), Pause: () => this.onRecordPause()
    }
    this.setData({ isDevtools: wx.getDeviceInfo().platform === 'devtools' })
  },
  async onShow() {
    theme.applyTheme(this)
    this._visible = true
    if (this._stopError) this.startTimer()
    const loading = this.loadTask()
    const request = this._load
    const loaded = await loading
    if (loaded && this._visible && !this._destroyed && request === this._load && this.data.task.canChallenge) await this.locate()
  },
  onHide() {
    this._visible = false
    this._load += 1
    this._operation += 1
    this._recordsLoad += 1
    this._locate += 1
    this.setData({ locating: false, cancelling: false })
    this.clearHoldRecording()
    this.clearTimer()
    this._discard = true
    if (this.requestRecordingStop()) {
      this.setData({ phase: this.data.task && !this.data.task.canChallenge ? 'completed' : 'idle', seconds: 0,
        ...(this.data.phase === 'submitting' ? { statusText: '' } : {}) })
    }
  },
  onUnload() { this.onHide(); this._destroyed = true },
  async loadTask(allowBusy = false) {
    if (!this._visible || this._destroyed || (allowBusy !== true && ['preparing', 'recording', 'submitting'].includes(this.data.phase))) return
    const request = ++this._load
    this.setData({ loading: true, error: this._stopError || (this.data.permissionScope ? this.data.error : ''),
      errorArea: this._stopError ? 'voice' : this.data.permissionScope ? this.data.errorArea : '' })
    try {
      await api.ensurePlayer()
      if (!this._visible || request !== this._load) return
      const result = await api.request('/tasks/' + this._taskId)
      if (!this._visible || request !== this._load) return
      this.applyResult(result)
      this.setData({ pendingUpload: !!api.pendingCheckin(this._taskId), pendingState: '',
        distanceText: '', withinRadius: false, locationExpanded: true, locationState: 'unknown',
        locationHint: '先定位，确认是否到达打卡地点', locationAccuracyText: '' })
      return true
    } catch (error) {
      if (this._visible && request === this._load && error.statusCode === 404) {
        const pending = api.pendingCheckin(this._taskId)
        if (pending) api.clearCheckin(pending.requestId)
      }
      if (this._visible && request === this._load) {
        this.setData({ error: api.errorText(error), errorArea: '',
          ...([401, 403, 404].includes(error.statusCode) ? { task: null, records: [], visibleRecords: [], canManage: false, canEdit: false, pendingUpload: false, recordCount: 0, recordsMore: false } : {}) })
      }
    } finally {
      if (this._visible && request === this._load) this.setData({ loading: false })
    }
  },
  applyResult(result) {
    const task = presentation.taskView(result.task)
    const maxSeconds = recordingLimitSeconds(task.spell)
    const player = api.player()
    const records = (result.records || []).map(presentation.recordView)
    this._recordsLoad += 1
    this._recordsCursor = result.next_cursor
    this.setData({
      task,
      records,
      visibleRecords: records,
      maxSeconds,
      maxRecordingTime: formatClock(maxSeconds),
      phase: this._stopError ? 'recording' : task.canChallenge ? 'idle' : 'completed',
      success: task.myCompleted,
      completedAt: task.myCompletedAt,
      canEdit: !!(player && player.id === task.creator_id && (typeof task.can_edit === 'boolean'
        ? task.can_edit : task.status === 'open' && !task.myCompleted)),
      canManage: !!(player && player.id === task.creator_id),
      recordCount: result.visible_record_count !== undefined ? result.visible_record_count : records.length,
      recordsMore: !!result.next_cursor,
      recordsLoading: false,
      recordsError: '',
      markers: [{ id: task.id, latitude: task.latitude, longitude: task.longitude, width: 30, height: 45 }]
    })
  },
  async loadRecords(append = false) {
    append = append === true
    if (!this._visible || !this.data.task || (append && (this.data.recordsLoading || !this._recordsCursor))) return
    const request = ++this._recordsLoad
    this.setData({ recordsLoading: true, recordsError: '' })
    try {
      const result = await api.request('/tasks/' + this._taskId + '/records?scope=mine' + (append ? '&before=' + this._recordsCursor : ''))
      if (!this._visible || request !== this._recordsLoad) return
      this._recordsCursor = result.next_cursor
      const mapped = (result.records || []).map(presentation.recordView)
      this.setData({
        visibleRecords: append ? this.data.visibleRecords.concat(mapped) : mapped,
        recordsMore: !!result.next_cursor,
        recordCount: result.visible_record_count
      })
    } catch (error) {
      if (this._visible && request === this._recordsLoad) this.setData({ recordsError: api.errorText(error) })
    } finally {
      if (this._visible && request === this._recordsLoad) this.setData({ recordsLoading: false })
    }
  },
  onReachBottom() { if (this.data.recordsMore && !this.data.recordsError) return this.loadRecords(true) },
  loadMoreRecords() { return this.loadRecords(true) },
  async manageTask(event) {
    if (!this.data.canManage || this.data.managing || ['preparing', 'recording', 'submitting'].includes(this.data.phase)) return
    const action = event.currentTarget.dataset.action
    const version = this.data.task.version
    this.setData({ managing: true, error: '' })
    try {
      const { confirm } = await api.invoke('showModal', {
        title: action === 'delete' ? '删除打卡点' : '结束打卡',
        content: action === 'delete' ? '删除后该打卡点及所有参与者的打卡记录将一并清除，确认删除？' : '结束后将停止继续打卡，已有打卡记录会保留。'
      })
      if (!confirm || !this._visible || this._destroyed) return
      await api.request('/tasks/' + this._taskId + (action === 'delete' ? '?version=' + version : '/close'), {
        method: action === 'delete' ? 'DELETE' : 'POST', ...(action === 'delete' ? {} : { data: { version } })
      })
      if (this._visible && !this._destroyed) {
        if (action === 'delete') {
          const pending = api.pendingCheckin(this._taskId)
          if (pending) api.clearCheckin(pending.requestId)
          wx.showToast({ title: '已删除', icon: 'success' })
          wx.navigateBack({ fail: () => wx.switchTab({ url: '/pages/tasks/index' }) })
        } else await this.loadTask()
      }
    } catch (error) {
      if (this._visible && !this._destroyed) { await this.loadTask(); this.setData({ error: api.errorText(error), errorArea: 'management' }) }
    } finally {
      if (!this._destroyed) this.setData({ managing: false })
    }
  },
  updatePosition(position) {
    const check = assessLocation(position, this.data.task)
    this.setData({
      locationExpanded: !check.withinRadius,
      distanceText: '距打卡点 ' + Math.round(check.distance) + ' 米',
      withinRadius: check.withinRadius,
      locationAccuracyText: check.accuracy === null ? '' : '定位误差约 ' + Math.round(check.accuracy) + ' 米',
      locationState: check.status,
      locationHint: check.status === 'inside' ? '已进入打卡范围，可以开始口令核验'
        : check.status === 'uncertain' ? '定位精度不足，请重新定位' : '请靠近打卡地点后重新定位'
    })
    return check
  },
  checkPosition(position) {
    const check = this.updatePosition(position)
    if (!check.withinRadius) throw new Error(check.accuracy === null ? '未提供有效定位精度，请重新定位' : '尚未到达打卡地点，请靠近后再核验')
    return check
  },
  toggleLocation() {
    if (this.data.withinRadius) this.setData({ locationExpanded: !this.data.locationExpanded })
  },
  async locate() {
    if (!this._visible || !this.data.task || this.data.locating || this.data.loading || this.data.managing
      || this.data.pendingUpload || ['preparing', 'recording', 'submitting'].includes(this.data.phase)) return
    const request = ++this._locate
    this.setData({ locating: true, error: '', errorArea: 'location', permissionScope: '', locationHint: '正在获取当前位置' })
    try {
      const position = await api.location()
      if (this._visible && !this._destroyed && request === this._locate) this.updatePosition(position)
    } catch (error) {
      if (this._visible && !this._destroyed && request === this._locate) {
        this.setData({ locationState: 'unknown', withinRadius: false, locationExpanded: true, distanceText: '',
          locationAccuracyText: '', locationHint: '定位失败，请重试', errorArea: 'location',
          error: api.errorText(error), permissionScope: error.permissionScope || '' })
      }
    } finally {
      if (this._visible && !this._destroyed && request === this._locate) this.setData({ locating: false })
    }
  },
  pressMic(event) {
    const { phase, loading, managing, pendingUpload, locating, cancelling, holdRecording, locationState } = this.data
    if (event.touches.length !== 1 || holdRecording || loading || managing || pendingUpload || locating || cancelling) return
    if (phase === 'idle' && ['outside', 'uncertain'].includes(locationState)) return
    if (phase === 'idle' || phase === 'recording') vibrateMic()
  },
  startHoldRecording(event) {
    if (this.data.phase !== 'idle' || ['outside', 'uncertain'].includes(this.data.locationState)) return
    const touch = (event.touches || [])[0] || (event.changedTouches || [])[0]
    if (!touch) return
    const recording = this.action(true)
    if (this.data.holdRecording) {
      this._holdTouch = touch
      this._holdCancelEdge = null
      wx.createSelectorQuery().select('#record-mic').boundingClientRect(rect => {
        if (this._holdTouch === touch && rect) this._holdCancelEdge = rect.left
      }).exec()
    }
    return recording
  },
  getHoldTouch(event) {
    if (this._holdTouch) return event.changedTouches.find(touch => touch.identifier === this._holdTouch.identifier)
  },
  isHoldCancel(touch) {
    return this._holdCancelEdge !== null && touch.clientX < this._holdCancelEdge
  },
  moveHoldRecording(event) {
    const touch = this.getHoldTouch(event)
    if (!touch) return
    const holdCancel = this.isHoldCancel(touch)
    if (holdCancel !== this.data.holdCancel) {
      this.setData({ holdCancel })
      vibrateMic()
    }
  },
  releaseHoldRecording(event) {
    const touch = this.getHoldTouch(event)
    if (touch) return this.finishHoldRecording(this.isHoldCancel(touch))
  },
  cancelHoldRecording() { return this.finishHoldRecording(true) },
  clearHoldRecording() {
    this._holdTouch = null
    if (this.data.holdRecording) this.setData({ holdRecording: false, holdCancel: false })
  },
  finishHoldRecording(cancel) {
    if (!this.data.holdRecording) return
    this.clearHoldRecording()
    if (this.data.phase === 'recording') return cancel ? this.cancelRecording() : this.action()
    if (this.data.phase !== 'preparing') return
    this._operation += 1
    this._discard = true
    this._cancelled = true
    this.setData(this._recordStartPending ? { statusText: '正在取消录音' } : { phase: 'idle', statusText: '录音尚未开始，请再按住片刻' })
  },
  cancelRecording() {
    if (!this._visible || this.data.phase !== 'recording' || this.data.cancelling) return
    this._discard = true
    this._cancelled = true
    this._operation += 1
    this.clearTimer()
    this.setData({ cancelling: true, statusText: '正在取消录音' })
    if (!this.requestRecordingStop()) this.setData({ cancelling: false })
  },
  async action(hold = false) {
    if (!this._visible || this.data.holdRecording || this.data.pendingUpload || this.data.managing || this.data.locating || this.data.cancelling) return
    if (this.data.phase === 'recording') {
      if (this._cancelled) return this.cancelRecording()
      this._submittedAt = Date.now()
      this.clearTimer()
      this.setData({ phase: 'submitting', statusText: '正在核验位置与口令' })
      this._positionAtStop = api.location().then(position => ({ position }), error => ({ error }))
      this.requestRecordingStop()
      return
    }
    if (this.data.phase !== 'idle' || this.data.loading || !this.data.task) return
    const task = presentation.taskView(this.data.task)
    if (!task.canChallenge) { this.setData({ task, phase: 'completed' }); return }
    if (this.data.isDevtools) { this.setData({ error: '语音核验请在手机端体验' }); return }
    const operation = ++this._operation
    const current = () => this._visible && !this._destroyed && operation === this._operation
    this.setData({ phase: 'preparing', holdRecording: hold === true, error: '', permissionScope: '', statusText: this.data.withinRadius ? '正在准备录音' : '正在定位', errorArea: 'voice' })
    let errorArea = 'voice'
    try {
      await api.ensurePlayer()
      if (!current()) return
      if (!this.data.withinRadius) {
        errorArea = 'location'
        const position = await api.location()
        if (!current()) return
        this.checkPosition(position)
      }
      errorArea = 'voice'
      await api.authorize('scope.record')
      if (!current()) return
      this._discard = false
      this._cancelled = false
      this._recordingVersion = this.data.task.version
      this._requestId = api.newRequestId()
      this._positionAtStop = null
      this._submittedAt = null
      const maxSeconds = recordingLimitSeconds(this.data.task.spell)
      this.setData({ elapsedText: '', maxSeconds, maxRecordingTime: formatClock(maxSeconds) })
      this._recordStartPending = true
      startRecorder(this, { duration: maxSeconds * 1000, sampleRate: 16000, numberOfChannels: 1, encodeBitRate: 24000, format: 'mp3' },
        this._recorderHandlers, () => !this._destroyed)
    } catch (error) {
      if (!current()) return
      this._recordStartPending = false
      this._discard = true
      this.clearHoldRecording()
      this.setData({ phase: 'idle', statusText: '', errorArea, error: api.errorText(error), permissionScope: error.permissionScope || '' })
    }
  },
  onRecordStart() {
    this._recordStartPending = false
    this._started = Date.now()
    if (!this._visible || this._discard) { this.requestRecordingStop(); return }
    this.setData({ phase: 'recording', seconds: 0, recordingTime: '00:00', statusText: '正在录音' })
    this.startTimer()
  },
  startTimer() {
    this.clearTimer()
    this._timer = setInterval(() => {
      if (!this._visible) return
      const seconds = Math.floor((Date.now() - this._started) / 1000)
      if (seconds === this.data.seconds) return
      this.setData({ seconds, recordingTime: formatClock(seconds) })
    }, 100)
  },
  onRecordStop(result) {
    this._recordStartPending = false
    this._stopError = ''
    this.clearTimer()
    if (this._discard || !this._visible) {
      if (this._visible) this.setData({ phase: this.data.task.canChallenge ? 'idle' : 'completed', seconds: 0, recordingTime: '00:00',
        cancelling: false, statusText: this._cancelled ? '录音已取消' : '录音已中断' })
      this._cancelled = false
      return
    }
    if (this.data.holdRecording) {
      this._heldAudio = result
      this.setData({ statusText: '已达时长上限，松手完成或左滑取消' })
      return
    }
    if (this._submittedAt === null) this._submittedAt = Date.now()
    this._submission = this.submitRecording(result)
  },
  onRecordError(error) {
    this._recordStartPending = false
    this.clearHoldRecording()
    this._stopError = ''
    this.clearTimer()
    if (this._visible) this.setData({ phase: 'idle', cancelling: false, statusText: '', errorArea: 'voice', error: api.errorText(error), permissionScope: error.permissionScope || '' })
  },
  onRecordInterruptionBegin() { this.interruptRecording() },
  onRecordPause() { this.interruptRecording() },
  interruptRecording() {
    this.clearHoldRecording()
    this._discard = true
    this.clearTimer()
    if (this.requestRecordingStop() && this._visible) this.setData({ phase: 'idle', statusText: '录音已中断，请重新开始' })
  },
  requestRecordingStop() {
    if (this._heldAudio) {
      const result = this._heldAudio
      this._heldAudio = null
      this.onRecordStop(result)
      return true
    }
    if (this._stopError) this.setData({ error: '' })
    try {
      stopRecorder(this)
      this._stopError = ''
      return true
    } catch (error) {
      this._stopError = api.errorText(error)
      this.setData({ phase: 'recording', statusText: '停止录音失败，请再次停止', errorArea: 'voice', error: this._stopError })
      if (this._visible) this.startTimer()
      return false
    }
  },
  clearTimer() { clearInterval(this._timer); this._timer = null },
  async submitRecording(result) {
    const operation = this._operation
    const current = () => this._visible && !this._destroyed && operation === this._operation
    this.setData({ phase: 'submitting', error: '', statusText: '正在检查位置与口令' })
    let errorArea = 'voice'
    try {
      if (!result.tempFilePath || !Number.isFinite(result.duration) || result.duration <= 0) throw new Error('未检测到有效录音，请重新录制')
      const [location] = await Promise.all([
        this._positionAtStop || api.location().then(position => ({ position }), error => ({ error })),
        statRecording(result.tempFilePath)
      ])
      if (!current()) return
      errorArea = 'location'
      if (location.error) throw location.error
      const position = location.position
      this.checkPosition(position)
      errorArea = 'voice'
      this.setData({ statusText: '正在核验口令' })
      const pending = { taskId: this._taskId, filePath: result.tempFilePath, position, version: this._recordingVersion, requestId: this._requestId }
      api.saveCheckin(pending)
      this.setData({ pendingUpload: true, pendingState: '' })
      const response = await api.upload(this._taskId, result.tempFilePath, position, this._recordingVersion, this._requestId)
      api.clearCheckin(pending.requestId)
      if (!current()) return
      this.applyResult(response)
      this.setData({ pendingUpload: false, statusText: '打卡成功', elapsedText: ((Date.now() - this._submittedAt) / 1000).toFixed(1) + ' 秒' })
      wx.showToast({ title: '打卡成功', icon: 'success' })
    } catch (error) {
      if ([400, 409, 413, 422].includes(error.statusCode)) api.clearCheckin(this._requestId)
      if (!current()) return
      if (error.statusCode === 409) await this.loadTask(true)
      if (current()) {
        const pendingUpload = !!api.pendingCheckin(this._taskId)
        this.setData({ phase: this.data.task && this.data.task.canChallenge ? 'idle' : 'completed', pendingUpload, statusText: '',
          errorArea: pendingUpload ? 'recovery' : errorArea, error: api.errorText(error), permissionScope: error.permissionScope || '' })
      }
    }
  },
  async retryPending(resubmit = false) {
    if (!this._visible || this.data.phase === 'submitting') return
    resubmit = resubmit === true
    const pending = api.pendingCheckin(this._taskId)
    if (!pending) { this.setData({ pendingUpload: false, pendingState: '', error: '', statusText: '' }); return }
    const operation = ++this._operation
    const current = () => this._visible && !this._destroyed && operation === this._operation
    const idlePhase = this.data.task && this.data.task.canChallenge ? 'idle' : 'completed'
    this.setData({ phase: 'submitting', error: '', errorArea: 'recovery', statusText: '正在确认核验结果' })
    try {
      await api.ensurePlayer()
      if (!current()) return
      let result
      try { result = await api.request('/checkins/by-request/' + pending.requestId) } catch (error) {
        if (error.statusCode !== 404) throw error
        if (!current()) return
        let pendingState = 'ready'
        try { await statRecording(pending.filePath) } catch { pendingState = 'expired' }
        if (!current()) return
        if (!resubmit || pendingState === 'expired') {
          this.setData({ phase: idlePhase, pendingState, statusText: '' })
          return
        }
        result = await api.upload(pending.taskId, pending.filePath, pending.position, pending.version, pending.requestId)
      }
      api.clearCheckin(pending.requestId)
      if (!current()) return
      this.applyResult(result)
      this.setData({ pendingUpload: false, pendingState: '', statusText: '打卡成功' })
    } catch (error) {
      if ([400, 409, 413, 422].includes(error.statusCode)) api.clearCheckin(pending.requestId)
      if (current()) {
        const pendingUpload = !!api.pendingCheckin(this._taskId)
        this.setData({ error: api.errorText(error), errorArea: pendingUpload ? 'recovery' : 'voice', statusText: '',
          phase: idlePhase, pendingUpload })
      }
    }
  },
  resubmitPending() { return this.retryPending(true) },
  async discardPending() {
    if (this.data.phase === 'submitting') return
    const pending = api.pendingCheckin(this._taskId)
    const { confirm } = await api.invoke('showModal', { title: '放弃重试', content: '确认放弃本次核验重试？' })
    if (confirm && pending && this._visible && !this._destroyed) {
      api.clearCheckin(pending.requestId)
      this.setData({ pendingUpload: false, pendingState: '', statusText: '' })
      await this.loadTask()
    }
  },
  editTask() {
    if (this.data.canEdit && this.data.phase === 'idle' && !this.data.loading && !this.data.managing) {
      wx.navigateTo({ url: '/pages/create/index?id=' + this._taskId })
    }
  },
  openLocation() {
    const task = this.data.task
    if (task) wx.openLocation({ latitude: task.latitude, longitude: task.longitude, name: task.place_name, address: task.address,
      fail: error => { if (!this._destroyed) this.setData({ error: api.errorText(error), errorArea: 'map', permissionScope: '' }) } })
  }
})
