// AI-created: company=OpenAI; model=unknown; agent=Codex; date=2026-10-14
/**
 * 任务详情与声控打卡状态机：idle → preparing → recording → submitting → completed。
 * 开始前确认玩家与位置；停止录音时获取新位置；服务器核对音频并分配成功名额。
 * completed 表示当前玩家操作结束，任务仍可向其他玩家开放。
 * _operation 使离开页面前发起的授权、定位和上传结果失效，防止延迟回调继续操作。
 */
const api = require('../../utils/api')
const theme = require('../../utils/theme')
const presentation = require('../../utils/presentation')
const { startRecorder, stopRecorder, statRecording } = require('../../utils/recorder')
const { assessLocation } = require('../../utils/location')
Page({
  data: { task: null, markers: [], records: [], visibleRecords: [], recordScope: 'task', loading: false, error: '', permissionScope: '', phase: 'idle',
    statusText: '', seconds: 0, distanceText: '', success: false, completedAt: '', elapsedText: '', isDevtools: false, canEdit: false },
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
    // 监听入口由公共录音单例分发，当前页面提供自己的业务回调。
    this._recorderHandlers = {
      Start: () => this.onRecordStart(), Stop: result => this.onRecordStop(result),
      Error: error => this.onRecordError(error),
      InterruptionBegin: () => this.onRecordInterruptionBegin(), Pause: () => this.onRecordPause()
    }
    this.setData({ isDevtools: wx.getDeviceInfo().platform === 'devtools' })
  },
  onShow() {
    theme.applyTheme(this)
    this._visible = true
    if (this._stopError) this.startTimer()
    this.loadTask()
  },
  onHide() {
    // 离开页面终止本次操作，录音停止回调可以到达，但该段录音会被丢弃。
    this._visible = false
    this._load += 1
    this._operation += 1
    this.clearTimer()
    this._discard = true
    if (this.requestRecordingStop()) {
      this.setData({ phase: this.data.task && !this.data.task.canChallenge ? 'completed' : 'idle', seconds: 0 })
    }
  },
  onUnload() { this.onHide(); this._destroyed = true },
  async loadTask() {
    // 详情刷新也使用请求代次，返回编辑页后可以安全读取新版本任务。
    const request = ++this._load
    this.setData({ loading: true, error: this._stopError || (this.data.permissionScope ? this.data.error : '') })
    try {
      await api.ensurePlayer()
      if (!this._visible || request !== this._load) return
      const result = await api.request('/tasks/' + this._taskId)
      if (!this._visible || request !== this._load) return
      this.applyResult(result)
      this.setData({ distanceText: '' })
    } catch (error) {
      if (this._visible && request === this._load) this.setData({ error: api.errorText(error) })
    } finally {
      if (this._visible && request === this._load) this.setData({ loading: false })
    }
  },
  applyResult(result) {
    const task = presentation.taskView(result.task)
    const player = api.player()
    const records = result.records.map(presentation.recordView)
    this.setData({ task, records, phase: this._stopError ? 'recording' : task.canChallenge ? 'idle' : 'completed', success: task.myCompleted,
      completedAt: task.myCompletedAt,
      canEdit: !!(player && player.id === task.creator_id && task.status === 'open' && task.success_count === 0),
      visibleRecords: this.data.recordScope === 'place' ? records : records.filter(record => record.task_id === task.id),
      markers: [{ id: task.id, latitude: task.latitude, longitude: task.longitude, width: 30, height: 45 }] })
  },
  setRecordScope(event) {
    const recordScope = event.currentTarget.dataset.scope
    this.setData({ recordScope, visibleRecords: recordScope === 'place' ? this.data.records
      : this.data.records.filter(record => record.task_id === this.data.task.id) })
  },
  checkPosition(position) {
    // 客户端先给出到达提示，服务器还会基于上传坐标与精度再次判定。
    const check = assessLocation(position, this.data.task)
    this.setData({ distanceText: '距任务地点 ' + Math.round(check.distance) + ' 米' })
    if (!check.withinRadius) throw new Error(check.accuracy === null
      ? '未提供有效定位精度，请重新定位' : '尚未到达任务地点，请靠近后再打卡')
    return check
  },
  async action() {
    if (this.data.phase === 'recording') {
      this._submittedAt = Date.now()
      this.clearTimer()
      this.setData({ phase: 'submitting', statusText: '正在生成录音' })
      // 最终定位与录音编码同时开始，减少端到端等待。
      // 将失败包装成普通结果，避免录音 stop 回调到达前出现未处理的 Promise 拒绝。
      this._positionAtStop = api.location().then(position => ({ position }), error => ({ error }))
      this.requestRecordingStop()
      return
    }
    if (this.data.phase !== 'idle' || this.data.loading || !this.data.task) return
    const task = presentation.taskView(this.data.task)
    if (!task.canChallenge) { this.setData({ task, phase: 'completed' }); return }
    if (this.data.isDevtools) { this.setData({ error: '语音打卡请在手机上测试，开发者工具可浏览和发布任务' }); return }
    // 每次开始念咒分配一个操作代次，后续 await 均验证它仍属于可见页面。
    const operation = ++this._operation
    const current = () => this._visible && !this._destroyed && operation === this._operation
    this.setData({ phase: 'preparing', error: '', permissionScope: '', statusText: '正在定位' })
    try {
      await api.ensurePlayer()
      if (!current()) return
      const position = await api.location()
      if (!current()) return
      this.checkPosition(position)
      await api.authorize('scope.record')
      if (!current()) return
      this._discard = false
      // 录音内容对应此版本咒语；上传途中任务被编辑时，服务器拒绝旧版本录音。
      this._recordingVersion = this.data.task.version
      this._positionAtStop = null
      this._submittedAt = null
      this.setData({ elapsedText: '' })
      // 16 kHz 单声道匹配转写输入，24 kbps MP3 降低上传体积，单段上限为 60 秒。
      startRecorder(this, { duration: 60000, sampleRate: 16000, numberOfChannels: 1, encodeBitRate: 24000, format: 'mp3' },
        this._recorderHandlers, () => !this._destroyed)
    } catch (error) {
      this._discard = true
      if (current()) this.setData({ phase: 'idle', statusText: '', error: api.errorText(error), permissionScope: error.permissionScope || '' })
    }
  },
  onRecordStart() {
    // 以原生 onStart 为真正录音起点，按钮点击和系统开始采集之间可能存在延迟。
    this._started = Date.now()
    if (!this._visible || this._discard) { this.requestRecordingStop(); return }
    this.setData({ phase: 'recording', seconds: 0, statusText: '正在录音，请念出上方咒语' })
    this.startTimer()
  },
  startTimer() {
    this.clearTimer()
    this._timer = setInterval(() => {
      if (this._visible) this.setData({ seconds: Math.floor((Date.now() - this._started) / 1000) })
    }, 1000)
  },
  onRecordStop(result) {
    this._stopError = ''
    this.clearTimer()
    if (this._discard || !this._visible) {
      if (this._visible) this.setData({ phase: this.data.task.canChallenge ? 'idle' : 'completed', statusText: '录音已中断，请重新开始' })
      return
    }
    // 达到录音时长上限自动停止时，从 stop 回调起计时；手动停止使用点击时间。
    if (this._submittedAt === null) this._submittedAt = Date.now()
    this._submission = this.submitRecording(result)
  },
  onRecordError(error) {
    this._stopError = ''
    this.clearTimer()
    if (this._visible) this.setData({ phase: 'idle', statusText: '', error: api.errorText(error), permissionScope: error.permissionScope || '' })
  },
  onRecordInterruptionBegin() { this.interruptRecording() },
  onRecordPause() { this.interruptRecording() },
  interruptRecording() {
    // 来电、系统打断或暂停使当前录音无效，不能把不完整录音自动用于打卡。
    this._discard = true
    this.clearTimer()
    if (this.requestRecordingStop() && this._visible) this.setData({ phase: 'idle', statusText: '录音已中断，请重新开始' })
  },
  requestRecordingStop() {
    if (this._stopError) this.setData({ error: '' })
    try {
      stopRecorder(this)
      this._stopError = ''
      return true
    } catch (error) {
      this._stopError = api.errorText(error)
      this.setData({ phase: 'recording', statusText: '停止录音失败，请再次停止', error: this._stopError })
      if (this._visible) this.startTimer()
      return false
    }
  },
  clearTimer() { clearInterval(this._timer); this._timer = null },
  async submitRecording(result) {
    const operation = this._operation
    const current = () => this._visible && !this._destroyed && operation === this._operation
    this.setData({ phase: 'submitting', error: '', statusText: '正在检查录音和位置' })
    try {
      if (!result.tempFilePath || !Number.isFinite(result.duration) || result.duration <= 0) throw new Error('录音为空，请重新念咒')
      // 文件存在性检查与最终定位并行；校验通过后才发起上传。
      const [location] = await Promise.all([
        this._positionAtStop || api.location().then(position => ({ position }), error => ({ error })),
        statRecording(result.tempFilePath)
      ])
      if (!current()) return
      if (location.error) throw location.error
      const position = location.position
      this.checkPosition(position)
      this.setData({ statusText: '正在识别咒语' })
      // 上传音频和位置证据，成功名额与个人重复校验由服务器事务决定。
      const response = await api.upload(this._taskId, result.tempFilePath, position, this._recordingVersion)
      if (!current()) return
      // 成功响应已含任务与地点记录，直接更新界面，避免再等待一次详情网络请求。
      this.applyResult(response)
      this.setData({ statusText: '打卡成功', elapsedText: ((Date.now() - this._submittedAt) / 1000).toFixed(1) + ' 秒' })
      wx.showToast({ title: '打卡成功', icon: 'success' })
    } catch (error) {
      if (!current()) return
      // 名额用完、重复完成或任务变化时，刷新服务器状态后恢复对应界面。
      if (error.statusCode === 409) await this.loadTask()
      if (current()) this.setData({ phase: this.data.task.canChallenge ? 'idle' : 'completed',
        statusText: '', error: api.errorText(error), permissionScope: error.permissionScope || '' })
    }
  },
  editTask() {
    if (this.data.canEdit && this.data.phase === 'idle' && !this.data.loading) {
      wx.navigateTo({ url: '/pages/create/index?id=' + this._taskId })
    }
  },
  openLocation() {
    // 查看任务地点使用微信内置地图，复用发布者选定的 GCJ-02 坐标。
    const task = this.data.task
    if (task) wx.openLocation({ latitude: task.latitude, longitude: task.longitude, name: task.place_name, address: task.address })
  }
})
