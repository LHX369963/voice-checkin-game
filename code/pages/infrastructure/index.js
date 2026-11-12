// AI-created: company=OpenAI; model=unknown; agent=Codex; date=2026-10-14
// index.js
/**
 * “我的 → 设置 → 基础验证”：分别观察原生选点、定位、录音、回放和语音服务。
 * 此页不创建任务、不生成游戏打卡记录；核对文本可手工修改，供定位识别问题。
 * 录音与游戏共用 RecorderManager，播放器属于本页，卸载时必须销毁。
 */
const { CHECKIN_RADIUS_METERS, isCoordinate, assessLocation } = require('../../utils/location')
const { startRecorder, stopRecorder, statRecording } = require('../../utils/recorder')
const { applyTheme } = require('../../utils/theme')

const TARGET_STORAGE_KEY = 'infrastructure.target'
// 基础验证保留较高码率用于听感检查；游戏打卡页面采用更小的上传码率。
const RECORD_OPTIONS = {
  duration: 60000,
  sampleRate: 16000,
  numberOfChannels: 1,
  encodeBitRate: 48000,
  format: 'mp3'
}

function invoke(api, options = {}) {
  return new Promise((resolve, reject) => {
    wx[api]({ ...options, success: resolve, fail: reject })
  })
}

function errorText(error) {
  return error.errMsg || error.message || '操作失败，请重试'
}

function aiResponse(result) {
  // 公共基础服务与游戏 API 的响应协议分开，避免将 HTTP 成功误当作识别完成。
  if (result.statusCode < 200 || result.statusCode >= 300) {
    throw new Error(`服务返回 HTTP ${result.statusCode}`)
  }
  let body
  try {
    body = typeof result.data === 'string' ? JSON.parse(result.data) : result.data
  } catch (error) {
    throw new Error('服务返回的内容不是有效 JSON，请检查服务地址和网关')
  }
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw new Error('服务返回格式无效')
  return body
}

Page({
  // data 分开保存各阶段状态，便于区分定位、录制、播放器和服务端故障。
  data: {
    latitude: 0,
    longitude: 0,
    markers: [],
    circles: [],
    target: null,
    targetCoordinates: '',
    storageStatus: '尚未保存验证地点',
    locationPermission: '未读取',
    recordPermission: '未读取',
    hasLocation: false,
    locating: false,
    choosing: false,
    locationCoordinates: '',
    accuracyText: '',
    distanceText: '',
    toleranceText: '',
    locationStatus: '尚未获取当前位置',
    locationError: '',
    recordState: 'idle',
    recordStatus: '尚未录音',
    recordError: '',
    recordSeconds: 0,
    recordingInfo: '',
    fileStatus: '尚未检查录音文件',
    hasRecording: false,
    playState: 'idle',
    playStatus: '尚未回放',
    playError: '',
    playSeconds: '0.0',
    audioStatus: '尚未加载音频',
    isDevtools: false,
    environment: '',
    phrase: '',
    serviceUrl: 'https://spell.haarry.top',
    aiBusy: false,
    aiStatus: '尚未检查语音服务',
    aiError: '',
    aiModels: '',
    rawTranscript: '',
    transcriptText: '',
    judgeResult: null
  },

  onLoad() {
    this._visible = true
    this._destroyed = false
    // 三类异步操作各自编号，离开页面后迟到的回调不能重启录音、播放或刷新结果。
    this._recordRequest = 0
    this._playRequest = 0
    this._aiRequest = 0
    const device = wx.getDeviceInfo()
    const base = wx.getAppBaseInfo()
    this.setData({
      isDevtools: device.platform === 'devtools',
      environment: `${device.platform} · 基础库 ${base.SDKVersion}`
    })
    this._audio = wx.createInnerAudioContext()
    // 录音事件由 utils/recorder.js 按所属页面分发，避免重复注册全局监听。
    this._recorderHandlers = {
      Start: () => {
        if (this._destroyed) return
        this._recordStartedAt = Date.now()
        if (!this._visible || this._discardRecording) {
          this.requestRecordingStop()
          return
        }
        this.setData({ recordState: 'recording', recordStatus: '正在录音，请说出测试咒语' })
        this.clearRecordTimer()
        this._recordTimer = setInterval(() => {
          this.setData({ recordSeconds: Math.floor((Date.now() - this._recordStartedAt) / 1000) })
        }, 1000)
      },
      Stop: result => {
        this.clearRecordTimer()
        this._captureActive = false
        this._recordingCheck = this.acceptRecording(result)
      },
      Error: error => {
        this.clearRecordTimer()
        this._captureActive = false
        if (!this._destroyed) {
          this.setData({ recordState: 'idle', recordStatus: '录音失败', recordError: errorText(error) })
        }
      },
      InterruptionBegin: () => this.interruptRecording(),
      Pause: () => this.interruptRecording()
    }
    // “加载成功”和“实际播放”分别呈现；能播放文件仍需用户确认扬声器有声音。
    this._audio.onCanplay(() => {
      if (!this._destroyed) this.setData({ audioStatus: '播放器已加载音频，声音内容需回放确认' })
    })
    this._audio.onPlay(() => {
      if (this._destroyed) return
      if (!this._visible) {
        this._audio.stop()
        return
      }
      this.setData({ playState: 'playing', playStatus: '正在回放，请确认声音清晰' })
    })
    this._audio.onEnded(() => {
      if (!this._destroyed) this.setData({ playState: 'idle', playStatus: '回放已结束，请确认是否听到自己的声音' })
    })
    this._audio.onStop(() => {
      if (!this._destroyed) this.setData({ playState: 'idle', playStatus: '回放已停止',
        audioStatus: '播放器已停止', playSeconds: '0.0' })
    })
    this._audio.onPause(() => {
      if (!this._destroyed) this.setData({ playState: 'idle', playStatus: '回放已暂停，可重新播放',
        audioStatus: '播放器已暂停' })
    })
    this._audio.onTimeUpdate(() => {
      if (!this._destroyed) this.setData({
        playSeconds: this._audio.currentTime.toFixed(1),
        audioStatus: this._audio.currentTime > 0 ? '播放进度已推进' : '等待播放进度'
      })
    })
    this._audio.onError(error => {
      const reason = { 10001: '系统音频错误', 10002: '网络错误', 10003: '文件错误', 10004: '音频格式错误' }
      if (!this._destroyed) this.setData({
        playState: 'idle', playStatus: '回放失败', audioStatus: '播放器报错',
        playError: `${reason[error.errCode] || '未知播放错误'}（${error.errCode === undefined ? '无错误码' : error.errCode}）：${errorText(error)}`
      })
    })
    // 验证地点属于本机设置，恢复前确认缓存坐标和名称格式有效。
    try {
      const target = wx.getStorageSync(TARGET_STORAGE_KEY)
      if (target) {
        if (!isCoordinate(target) || typeof target.name !== 'string') {
          throw new Error('已保存的地点无效，请重新选点')
        }
        this.showTarget(target)
        this.setData({ storageStatus: '已从本机恢复验证地点' })
      }
    } catch (error) {
      this.setData({ storageStatus: errorText(error) })
    }
  },

  onShow() {
    applyTheme(this)
    this._visible = true
    this.refreshPermissions()
  },

  onHide() {
    // 页面不可见时结束采集、播放与等待，不在后台继续验证硬件。
    this._visible = false
    this._recordRequest += 1
    this.interruptRecording()
    this.stopPlayback()
    this.cancelAiTest()
  },

  onUnload() {
    this.onHide()
    this._destroyed = true
    this.clearRecordTimer()
    // InnerAudioContext 与页面同生命周期，释放原生播放器并清空本次临时录音引用。
    this._audio.destroy()
    this._recordingPath = ''
  },

  async refreshPermissions() {
    // 查询授权状态不发起授权弹窗，用于帮助用户检查拒绝权限后的设置。
    try {
      const { authSetting } = await invoke('getSetting')
      const label = value => value === true ? '已授权' : value === false ? '已拒绝，可前往设置' : '尚未授权'
      if (!this._destroyed) this.setData({
        locationPermission: label(authSetting['scope.userLocation']),
        recordPermission: label(authSetting['scope.record'])
      })
    } catch (error) {
      if (!this._destroyed) this.setData({ locationPermission: '授权状态读取失败', recordPermission: '授权状态读取失败' })
    }
  },

  async authorize(scope) {
    // 微信隐私指引同意在 scope 弹窗之前完成，使用平台官方隐私交互。
    await invoke('requirePrivacyAuthorize')
    const { authSetting } = await invoke('getSetting')
    if (authSetting[scope] === false) {
      throw new Error('权限已被拒绝，请点击“权限设置”手动开启后重试')
    }
    if (!authSetting[scope]) await invoke('authorize', { scope })
  },

  async openSettings() {
    try {
      await invoke('openSetting')
      this.refreshPermissions()
    } catch (error) {
      wx.showToast({ title: '未能打开权限设置', icon: 'none' })
    }
  },

  showTarget(target) {
    // 绿圈初始表示基础半径；定位后由报告精度加基础半径重新计算。
    this.setData({
      target,
      latitude: target.latitude,
      longitude: target.longitude,
      targetCoordinates: `${target.latitude.toFixed(6)}, ${target.longitude.toFixed(6)}`,
      markers: [{ id: 1, latitude: target.latitude, longitude: target.longitude,
        width: 30, height: 45, callout: { content: target.name, display: 'ALWAYS' } }],
      circles: [{ latitude: target.latitude, longitude: target.longitude,
        radius: CHECKIN_RADIUS_METERS, color: '#07c160', fillColor: '#07c16022', strokeWidth: 2 }],
      distanceText: '',
      toleranceText: '',
      locationStatus: '验证地点已更新，请重新获取位置以检查距离'
    })
  },

  saveTarget(target) {
    // 此缓存用于基础验证选点，与服务器任务地点相互独立。
    this.showTarget(target)
    try {
      wx.setStorageSync(TARGET_STORAGE_KEY, target)
      this.setData({ storageStatus: '验证地点已保存在本机，重新打开可恢复' })
    } catch (error) {
      this.setData({ storageStatus: `地点保存失败：${errorText(error)}` })
    }
  },

  async chooseTarget() {
    // 原生地图选择器返回 GCJ-02 地点坐标；取消选择保持原来的验证地点。
    if (this.data.choosing || this.data.locating) return
    this.setData({ choosing: true, locationError: '' })
    try {
      await this.authorize('scope.userLocation')
      if (this._destroyed) return
      if (!this._visible) {
        this.setData({ locationStatus: '选点请求已取消，请重新选择地点' })
        return
      }
      const result = await invoke('chooseLocation')
      if (this._destroyed) return
      if (!isCoordinate(result)) throw new Error('选点返回了无效的经纬度')
      this.saveTarget({ latitude: result.latitude, longitude: result.longitude,
        name: result.name || '选定地点', address: result.address })
    } catch (error) {
      if (!this._destroyed && error.errMsg !== 'chooseLocation:fail cancel') {
        this.setData({ locationError: errorText(error) })
      }
    } finally {
      if (!this._destroyed) {
        this.setData({ choosing: false })
        this.refreshPermissions()
      }
    }
  },

  async locate() {
    if (this.data.locating || this.data.choosing) return
    this.setData({ locating: true, locationError: '', distanceText: '', toleranceText: '',
      circles: this.data.circles.map(circle => ({ ...circle, radius: CHECKIN_RADIUS_METERS })),
      locationStatus: '正在请求当前位置' })
    try {
      await this.authorize('scope.userLocation')
      if (this._destroyed) return
      if (!this._visible) {
        this.setData({ locationStatus: '定位请求已取消，请重新获取位置' })
        return
      }
      const result = await invoke('getLocation', { type: 'gcj02', isHighAccuracy: true })
      if (this._destroyed) return
      if (!isCoordinate(result)) throw new Error('定位返回了无效的经纬度')
      // 未选目标时先展示当前位置；已选目标时计算精度容差和直线距离。
      const check = assessLocation(result, this.data.target || result)
      let locationStatus = '定位已返回，请先选择验证地点'
      if (this.data.target) {
        locationStatus = {
          uncertain: '未提供有效定位精度，无法计算判定半径，请重新定位',
          inside: '坐标距离在“报告精度 + 10 米”范围内；这是宽松的位置估计，语音尚未验证',
          outside: '坐标距离超出“报告精度 + 10 米”范围，请接近验证地点后重新定位'
        }[check.status]
        if (check.accuracy > CHECKIN_RADIUS_METERS) {
          locationStatus += '。当前精度较低，允许范围随之扩大，建议到室外重试'
        }
      }
      const center = this.data.target || result
      this.setData({
        latitude: center.latitude,
        longitude: center.longitude,
        hasLocation: true,
        locationCoordinates: `${result.latitude.toFixed(6)}, ${result.longitude.toFixed(6)}`,
        accuracyText: check.accuracy === null ? '未提供有效精度' : `约 ${check.accuracy.toFixed(1)} 米`,
        distanceText: this.data.target ? `${check.distance.toFixed(1)} 米` : '',
        toleranceText: check.allowedDistance === null ? ''
          : `${check.accuracy.toFixed(1)} + ${CHECKIN_RADIUS_METERS} = ${check.allowedDistance.toFixed(1)} 米`,
        circles: this.data.circles.map(circle => ({ ...circle,
          radius: check.allowedDistance === null ? CHECKIN_RADIUS_METERS : check.allowedDistance })),
        locationStatus
      })
    } catch (error) {
      if (!this._destroyed) this.setData({ hasLocation: false, locationCoordinates: '', accuracyText: '',
        locationStatus: '本次定位失败', locationError: errorText(error) })
    } finally {
      if (!this._destroyed) {
        this.setData({ locating: false })
        this.refreshPermissions()
      }
    }
  },

  onPhraseInput(event) {
    this.setData({ phrase: event.detail.value, judgeResult: null, aiError: '',
      aiStatus: '目标咒语已更改，请重新核对' })
  },

  async startRecording() {
    // 录音开始前授权麦克风，并确认其他页面的录音已经完全停止。
    if (this.data.recordState !== 'idle' || this.data.aiBusy) return
    const request = ++this._recordRequest
    this.setData({ recordState: 'authorizing', recordError: '', recordStatus: '正在确认隐私与麦克风授权' })
    try {
      await this.authorize('scope.record')
      if (this._destroyed || !this._visible || request !== this._recordRequest) return
      this.stopPlayback()
      this._recordingPath = ''
      this._discardRecording = false
      this._captureActive = true
      this.setData({ recordState: 'starting', hasRecording: false, recordSeconds: 0,
        recordingInfo: '', fileStatus: '等待录音文件', audioStatus: '尚未加载新录音',
        playStatus: '等待新录音', playError: '', playSeconds: '0.0',
        rawTranscript: '', transcriptText: '', judgeResult: null, aiError: '', aiStatus: '新录音尚未上传' })
      startRecorder(this, RECORD_OPTIONS, this._recorderHandlers, () => !this._destroyed)
    } catch (error) {
      if (!this._destroyed && request === this._recordRequest) {
        this._captureActive = false
        this._discardRecording = true
        this.setData({ recordState: 'idle', recordStatus: '未能开始录音', recordError: errorText(error) })
      }
    } finally {
      if (!this._destroyed) this.refreshPermissions()
    }
  },

  stopRecording() {
    // stop 是异步操作，等原生 Stop 回调提供路径后再检查文件。
    if (!this._captureActive || this.data.recordState === 'stopping') return
    this.clearRecordTimer()
    this.setData({ recordState: 'stopping', recordStatus: '正在生成录音文件', recordError: '' })
    this.requestRecordingStop()
  },

  interruptRecording() {
    // 中断标记由 acceptRecording 读取；中断音频不会变成可回放的新录音。
    this.clearRecordTimer()
    if (this._captureActive) {
      this._discardRecording = true
      if (this.data.recordState === 'stopping') return
      this.setData({ recordState: 'stopping', hasRecording: false, recordStatus: '录音已中断，正在停止', recordError: '' })
      this.requestRecordingStop()
    } else if (this.data.recordState === 'authorizing') {
      this.setData({ recordState: 'idle', recordStatus: '录音请求已取消，请重新开始' })
    }
  },

  requestRecordingStop() {
    try {
      stopRecorder(this)
    } catch (error) {
      this.clearRecordTimer()
      this.setData({ recordState: 'recording', recordStatus: '停止录音失败，请再次停止', recordError: errorText(error) })
      if (this._visible) {
        this._recordTimer = setInterval(() => {
          this.setData({ recordSeconds: Math.floor((Date.now() - this._recordStartedAt) / 1000) })
        }, 1000)
      }
    }
  },

  clearRecordTimer() {
    clearInterval(this._recordTimer)
    this._recordTimer = null
  },

  async acceptRecording(result) {
    // 分别确认回调路径、时长及实际文件，帮助区分录制故障和播放器故障。
    if (this._destroyed) return
    this._recordingPath = ''
    this.setData({ hasRecording: false, recordingInfo: '', recordSeconds: 0 })
    if (this._discardRecording) {
      this.setData({ recordState: 'idle', recordStatus: '录音未保留，请重新录制', fileStatus: '中断录音未用于回放' })
      return
    }
    this.setData({ recordState: 'checking', recordStatus: '正在检查录音文件', fileStatus: '正在检查文件是否存在且非空' })
    try {
      if (!result.tempFilePath || !Number.isFinite(result.duration) || result.duration <= 0) {
        throw new Error('没有有效的录音路径或时长，请重新录制')
      }
      const size = await statRecording(result.tempFilePath)
      if (this._destroyed) return
      this._recordingPath = result.tempFilePath
      this.setData({
        recordState: 'idle', hasRecording: true, recordStatus: '录音文件已生成，请回放确认声音',
        recordSeconds: Math.ceil(result.duration / 1000), fileStatus: '文件存在且非空',
        recordingInfo: `${(result.duration / 1000).toFixed(1)} 秒 · ${(size / 1024).toFixed(1)} KB · ${this.data.isDevtools ? '工具调试格式' : 'MP3'}`
      })
    } catch (error) {
      if (!this._destroyed) this.setData({ recordState: 'idle', recordStatus: '录音文件检查失败',
        fileStatus: '未获得有效的录音文件', recordError: errorText(error) })
    }
  },

  async playRecording() {
    if (!this.data.hasRecording || !this._recordingPath || this.data.recordState !== 'idle'
      || this.data.playState !== 'idle') return
    const request = ++this._playRequest
    this.setData({ playState: 'starting', playError: '', playSeconds: '0.0',
      playStatus: '正在准备回放', audioStatus: '正在检查录音文件' })
    let stage = '回放文件检查'
    try {
      await statRecording(this._recordingPath)
      if (this._destroyed || !this._visible || request !== this._playRequest) return
      if (!this.data.isDevtools) {
        // 手机回放走扬声器，并允许在 iPhone 静音开关开启时播放测试录音。
        stage = '扬声器设置'
        await invoke('setInnerAudioOption', { obeyMuteSwitch: false, speakerOn: true })
      }
      if (this._destroyed || !this._visible || request !== this._playRequest) return
      stage = '播放启动'
      this.setData({ audioStatus: '等待播放器加载音频' })
      this._audio.src = this._recordingPath
      this._audio.play()
    } catch (error) {
      if (!this._destroyed && request === this._playRequest) {
        this.setData({ playState: 'idle', playStatus: '回放失败', audioStatus: `${stage}失败`,
          playError: errorText(error) })
      }
    }
  },

  stopPlayback() {
    // 使尚在准备音频的异步操作失效，避免停止后又被迟到结果重新播放。
    this._playRequest += 1
    if (this.data.playState !== 'idle') {
      this._audio.stop()
      this.setData({ playState: 'idle', playStatus: '回放已停止', audioStatus: '播放器已停止', playSeconds: '0.0' })
    }
  },

  onServiceUrlInput(event) {
    this.setData({ serviceUrl: event.detail.value,
      aiModels: '', aiStatus: '服务地址已更改，请重新检查', aiError: '',
      rawTranscript: '', transcriptText: '', judgeResult: null })
  },

  onTranscriptInput(event) {
    this.setData({ transcriptText: event.detail.value, judgeResult: null, aiError: '',
      aiStatus: '待核对文本已更改，请重新核对' })
  },

  checkAiService() {
    return this.withAiTest(async (base, current) => {
      this.setData({ aiStatus: '正在检查语音服务', aiModels: '' })
      const health = await this.callAi('request', { url: `${base}/health` })
      if (!current()) return
      if (health.ok !== true || typeof health.stt_model !== 'string') throw new Error('健康检查返回格式无效')
      this.setData({ aiStatus: health.judge_model ? '语音服务与核对模型已就绪' : '转写服务在线，核对模型尚未加载',
        aiModels: `STT：${health.stt_model}；核对：${health.judge_model || '未加载'}；设备：${health.device || '未提供'}` })
    })
  },

  transcribeRecording() {
    return this.withAiTest(async (base, current) => {
      const spell = this.targetSpell()
      if (this.data.isDevtools) throw new Error('开发者工具录音格式与手机不同，请用手机录音后上传验证')
      if (!this.data.hasRecording || !this._recordingPath) throw new Error('请先完成一段录音')
      this.setData({ rawTranscript: '', transcriptText: '', aiStatus: '正在检查待上传录音' })
      await statRecording(this._recordingPath)
      if (!current()) return
      this.stopPlayback()
      this.setData({ aiStatus: '正在上传录音并等待转写' })
      const result = await this.callAi('uploadFile', {
        url: `${base}/v1/audio/transcriptions`, filePath: this._recordingPath, name: 'file'
      })
      if (!current()) return
      if (typeof result.text !== 'string') throw new Error('转写接口未返回有效的 text 字段')
      const transcript = result.text.trim()
      this.setData({ rawTranscript: result.text, transcriptText: result.text })
      if (!transcript) throw new Error('转写结果为空，请确认录音中有清晰人声后重录')
      await this.judgeAiTranscript(base, spell, transcript, current)
    })
  },

  judgeTranscript() {
    return this.withAiTest(async (base, current) => {
      const spell = this.targetSpell()
      const transcript = this.data.transcriptText.trim()
      if (!transcript) throw new Error('请输入待核对文本，或先上传录音转写')
      await this.judgeAiTranscript(base, spell, transcript, current)
    })
  },

  targetSpell() {
    const spell = this.data.phrase.trim()
    if (!spell) throw new Error('请先在录音区输入目标咒语')
    return spell
  },

  async judgeAiTranscript(base, spell, transcript, current) {
    this.setData({ aiStatus: '正在等待咒语核对结果' })
    const result = await this.callAi('request', {
      url: `${base}/judge`, method: 'POST',
      header: { 'content-type': 'application/x-www-form-urlencoded' },
      data: { spell, transcript }
    })
    if (!current()) return
    if (typeof result.match !== 'boolean' || !Number.isFinite(result.score)
      || result.score < 0 || result.score > 1 || typeof result.reason !== 'string'
      || !['model', 'fallback', 'exact', 'phonetic'].includes(result.source)) {
      throw new Error('核对接口返回格式无效，无法作为模型验证结果')
    }
    // 展示结果来源，区分模型核对与规则计算。
    const sourceLabel = { model: '小模型', fallback: '编辑距离规则回退', exact: '规范化文本一致', phonetic: '普通话音节一致' }[result.source]
    this.setData({ aiStatus: result.source === 'fallback' ? '服务使用了规则回退，本次未完成小模型验证' : '咒语核对测试已完成',
      judgeResult: { match: result.match, sourceLabel, scoreText: result.score.toFixed(2), reason: result.reason,
        phoneticSpell: typeof result.phonetic_spell === 'string' ? result.phonetic_spell : '',
        phoneticTranscript: typeof result.phonetic_transcript === 'string' ? result.phonetic_transcript : '' } })
  },

  callAi(api, options) {
    // 保留原生 RequestTask / UploadTask，离开页面时可取消客户端等待。
    return new Promise((resolve, reject) => {
      this._aiTask = wx[api]({
        ...options,
        success: result => {
          try { resolve(aiResponse(result)) } catch (error) { reject(error) }
        },
        fail: reject
      })
    })
  },

  async withAiTest(operation) {
    if (this.data.aiBusy || this.data.recordState !== 'idle' || !this._visible || this._destroyed) return
    const request = ++this._aiRequest
    const current = () => !this._destroyed && this._visible && request === this._aiRequest
    this.setData({ aiBusy: true, aiError: '', aiStatus: '正在准备语音服务测试', judgeResult: null })
    try {
      // 验证入口接受 HTTPS 根域名，业务路径由下方固定路由追加。
      const base = this.data.serviceUrl.trim().replace(/\/+$/, '')
      if (!/^https:\/\/[a-zA-Z0-9.-]+(?::\d+)?$/.test(base)) {
        throw new Error('请填写 HTTPS 服务根地址，地址中不含账号、路径或查询参数')
      }
      await operation(base, current)
    } catch (error) {
      const message = errorText(error)
      if (current()) this.setData({ aiStatus: '',
        aiError: message.includes('url not in domain list')
          ? `请在小程序后台将当前服务域名加入 request 和 uploadFile 合法域名，并重新编译。原始错误：${message}`
          : message })
    } finally {
      if (!this._destroyed && request === this._aiRequest) {
        this._aiTask = null
        this.setData({ aiBusy: false })
      }
    }
  },

  cancelAiTest() {
    // abort 取消的是客户端等待，服务器已经接收的推理可能仍在完成。
    this._aiRequest += 1
    const task = this._aiTask
    this._aiTask = null
    if (task) task.abort()
    if (this.data.aiBusy) this.setData({ aiBusy: false,
      aiStatus: '已取消等待；服务器可能仍在处理，请稍后重试' })
  },

  openPrivacyContract() {
    wx.openPrivacyContract({ fail: () => {
      wx.showToast({ title: '隐私指引打开失败，请核对小程序后台配置', icon: 'none' })
    } })
  }
})
