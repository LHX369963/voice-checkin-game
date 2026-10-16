// AI-created: company=OpenAI; model=unknown; agent=Codex; date=2026-10-14
const api = require('../../utils/api')
const { assessLocation } = require('../../utils/location')
Page({
  data: { task: null, markers: [], records: [], loading: false, error: '', phase: 'idle',
    statusText: '', seconds: 0, distanceText: '', success: false, completedAt: '', elapsedText: '', isDevtools: false, canEdit: false },
  onLoad(options) {
    this._taskId = Number(options.id)
    this._visible = true
    this._destroyed = false
    this._load = 0
    this._operation = 0
    this._recorder = api.getRecorder()
    this._recorderHandlers = {
      Start: () => this.onRecordStart(), Stop: result => this.onRecordStop(result),
      Error: error => this.onRecordError(error),
      InterruptionBegin: () => this.onRecordInterruptionBegin(), Pause: () => this.onRecordPause()
    }
    this.setData({ isDevtools: wx.getDeviceInfo().platform === 'devtools' })
  },
  onShow() { this._visible = true; this.loadTask() },
  onHide() {
    this._visible = false
    this._load += 1
    this._operation += 1
    this.clearTimer()
    this._discard = true
    if (api.getRecorderOwner() === this && !this._stopping) {
      this._stopping = true
      this._recorder.stop()
    }
    this.setData({ phase: this.data.task && this.data.task.status === 'completed' ? 'completed' : 'idle', seconds: 0 })
  },
  onUnload() { this.onHide(); this._destroyed = true },
  async loadTask() {
    const request = ++this._load
    this.setData({ loading: true, error: '' })
    try {
      await api.ensurePlayer()
      if (!this._visible || request !== this._load) return
      const result = await api.request('/tasks/' + this._taskId)
      if (!this._visible || request !== this._load) return
      const player = api.player()
      this.setData({ task: api.taskView(result.task), distanceText: '',
        canEdit: !!(player && player.id === result.task.creator_id && result.task.status === 'open'),
        records: result.records.map(record => ({ ...record, timeText: api.formatTime(record.created_at) })),
        markers: [{ id: result.task.id, latitude: result.task.latitude, longitude: result.task.longitude, width: 30, height: 45 }] })
      if (result.task.status === 'completed') this.setData({ phase: 'completed' })
    } catch (error) {
      if (this._visible && request === this._load) this.setData({ error: api.errorText(error) })
    } finally {
      if (this._visible && request === this._load) this.setData({ loading: false })
    }
  },
  checkPosition(position) {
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
      this._stopping = true
      this.setData({ phase: 'submitting', statusText: '正在生成录音' })
      this._positionAtStop = api.location().then(position => ({ position }), error => ({ error }))
      this._recorder.stop()
      return
    }
    if (this.data.phase !== 'idle' || !this.data.task || this.data.task.status !== 'open') return
    if (this.data.isDevtools) { this.setData({ error: '语音打卡请在手机上测试，开发者工具可浏览和发布任务' }); return }
    const operation = ++this._operation
    const current = () => this._visible && !this._destroyed && operation === this._operation
    this.setData({ phase: 'preparing', error: '', statusText: '正在定位' })
    try {
      await api.ensurePlayer()
      if (!current()) return
      const position = await api.location()
      if (!current()) return
      this.checkPosition(position)
      await api.authorize('scope.record')
      if (!current()) return
      if (api.getRecorderOwner()) throw new Error('上一段录音正在停止，请稍后重试')
      this._discard = false
      this._stopping = false
      this._recordingVersion = this.data.task.version
      this._positionAtStop = null
      this._submittedAt = null
      this.setData({ elapsedText: '' })
      api.startRecorder(this, { duration: 60000, sampleRate: 16000, numberOfChannels: 1, encodeBitRate: 24000, format: 'mp3' })
    } catch (error) {
      api.releaseRecorder(this)
      if (current()) this.setData({ phase: 'idle', statusText: '', error: api.errorText(error) })
    }
  },
  onRecordStart() {
    if (!this._visible || this._discard) { this._recorder.stop(); return }
    this.setData({ phase: 'recording', seconds: 0, statusText: '正在录音，请念出上方咒语' })
    this._started = Date.now()
    this.clearTimer()
    this._timer = setInterval(() => {
      if (this._visible) this.setData({ seconds: Math.floor((Date.now() - this._started) / 1000) })
    }, 1000)
  },
  onRecordStop(result) {
    this.clearTimer()
    this._stopping = false
    if (this._discard || !this._visible) return
    if (this._submittedAt === null) this._submittedAt = Date.now()
    this._submission = this.submitRecording(result)
  },
  onRecordError(error) {
    this.clearTimer()
    this._stopping = false
    if (this._visible) this.setData({ phase: 'idle', statusText: '', error: api.errorText(error) })
  },
  onRecordInterruptionBegin() { this.interruptRecording() },
  onRecordPause() { this.interruptRecording() },
  interruptRecording() {
    this._discard = true
    this.clearTimer()
    if (api.getRecorderOwner() === this && !this._stopping) {
      this._stopping = true
      this._recorder.stop()
    }
    if (this._visible) this.setData({ phase: 'idle', statusText: '录音已中断，请重新开始' })
  },
  clearTimer() { clearInterval(this._timer); this._timer = null },
  async submitRecording(result) {
    const operation = this._operation
    const current = () => this._visible && !this._destroyed && operation === this._operation
    this.setData({ phase: 'submitting', error: '', statusText: '正在检查录音和位置' })
    try {
      if (!result.tempFilePath || !Number.isFinite(result.duration) || result.duration <= 0) throw new Error('录音为空，请重新念咒')
      const [location] = await Promise.all([
        this._positionAtStop || api.location().then(position => ({ position }), error => ({ error })),
        new Promise((resolve, reject) => wx.getFileSystemManager().stat({ path: result.tempFilePath,
          success: ({ stats }) => stats.isFile() && stats.size > 0 ? resolve() : reject(new Error('录音文件为空，请重录')), fail: reject }))
      ])
      if (!current()) return
      if (location.error) throw location.error
      const position = location.position
      this.checkPosition(position)
      this.setData({ statusText: '正在识别咒语' })
      const response = await api.upload(this._taskId, result.tempFilePath, position, this._recordingVersion)
      if (!current()) return
      this.setData({ task: api.taskView(response.task), phase: 'completed', success: true, statusText: '打卡成功', canEdit: false,
        completedAt: api.formatTime(response.record.created_at),
        elapsedText: ((Date.now() - this._submittedAt) / 1000).toFixed(1) + ' 秒',
        records: response.records.map(record => ({ ...record, timeText: api.formatTime(record.created_at) })) })
      wx.showToast({ title: '打卡成功', icon: 'success' })
    } catch (error) {
      if (!current()) return
      if (error.statusCode === 409) await this.loadTask()
      if (current()) this.setData({ phase: this.data.task.status === 'completed' ? 'completed' : 'idle',
        statusText: '', error: api.errorText(error) })
    }
  },
  editTask() {
    if (this.data.canEdit && this.data.phase === 'idle' && !this.data.loading) {
      wx.navigateTo({ url: '/pages/create/index?id=' + this._taskId })
    }
  },
  openLocation() {
    const task = this.data.task
    if (task) wx.openLocation({ latitude: task.latitude, longitude: task.longitude, name: task.place_name, address: task.address })
  }
})
