// AI-created: company=OpenAI; model=unknown; agent=Codex; date=2026-10-12
// 基础验证自动化：位置边界、原生接口参数、录音归属、回放及服务响应检查。
// 微信 API 由测试替身提供，测试结果不代表手机上的实际精度或扬声器听感。
// 运行：node --test code/tests/infrastructure.test.js

const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const vm = require('node:vm')
const path = require('node:path')
const { isCoordinate, distanceMeters, assessLocation } = require('../utils/location')

const pageFile = path.join(__dirname, '../pages/infrastructure/index.js')
const pageSource = fs.readFileSync(pageFile, 'utf8')
const origin = { latitude: 0, longitude: 0 }
const north = meters => ({ latitude: meters / 6371008.8 * 180 / Math.PI, longitude: 0 })

function events(names) {
  const listeners = new Map(names.map(name => [name, new Set()]))
  const object = {
    emit(name, value) { for (const listener of [...listeners.get(name)]) listener(value) },
    listenerCount() { return [...listeners.values()].reduce((count, set) => count + set.size, 0) }
  }
  names.forEach(name => {
    object[`on${name}`] = listener => listeners.get(name).add(listener)
  })
  return object
}

function fixture(t, overrides = {}) {
  const calls = []
  const timers = new Set()
  const storage = new Map()
  if (overrides.target) storage.set('infrastructure.target', overrides.target)
  const authSetting = { ...overrides.authSetting }
  const recorder = events(['Start', 'Stop', 'Error', 'InterruptionBegin', 'Pause'])
  const audio = events(['Canplay', 'Play', 'Ended', 'Stop', 'Pause', 'TimeUpdate', 'Error'])
  recorder.start = options => {
    calls.push({ name: 'recorder.start', options })
    recorder.emit('Start')
  }
  recorder.stop = () => {
    calls.push({ name: 'recorder.stop' })
    recorder.emit('Stop', { tempFilePath: 'wxfile://test-recording.mp3', duration: 2500, fileSize: 15000 })
  }
  audio.currentTime = 0
  audio.play = () => { calls.push({ name: 'audio.play' }); audio.emit('Play') }
  audio.stop = () => { calls.push({ name: 'audio.stop' }); audio.emit('Stop') }
  audio.destroy = () => calls.push({ name: 'audio.destroy' })
  const api = (name, result) => options => {
    calls.push({ name, options })
    options.success(result)
  }
  const network = (name, response) => options => {
    calls.push({ name, options })
    options.success({ statusCode: 200, data: response(options) })
    return { abort: () => calls.push({ name: `${name}.abort` }) }
  }
  const wx = {
    getDeviceInfo: () => ({ platform: 'devtools' }),
    getAppBaseInfo: () => ({ SDKVersion: '3.17.4' }),
    getRecorderManager: () => recorder,
    createInnerAudioContext: () => audio,
    getFileSystemManager: () => ({
      stat: options => {
        calls.push({ name: 'file.stat', options })
        options.success({ stats: { size: 15000, isFile: () => true } })
      }
    }),
    setInnerAudioOption: api('setInnerAudioOption', {}),
    request: network('request', options => options.url.endsWith('/health')
      ? { ok: true, stt_model: 'openai/whisper-small', judge_model: 'Qwen/Qwen2.5-3B-Instruct', device: 'cuda' }
      : { match: true, score: 0.9, reason: '读音相近', source: 'model',
        phonetic_spell: 'zhi ma kai men', phonetic_transcript: 'zhi ma kai men' }),
    uploadFile: network('uploadFile', () => JSON.stringify({ text: '芝麻开门' })),
    getStorageSync: key => storage.get(key),
    setStorageSync: (key, value) => storage.set(key, value),
    setNavigationBarColor: options => calls.push({ name: 'setNavigationBarColor', options }),
    setTabBarStyle: options => calls.push({ name: 'setTabBarStyle', options }),
    requirePrivacyAuthorize: api('privacy', {}),
    getSetting: api('getSetting', { authSetting }),
    authorize: options => {
      calls.push({ name: 'authorize', options })
      authSetting[options.scope] = true
      options.success({})
    },
    getLocation: api('getLocation', { ...origin, accuracy: 5 }),
    chooseLocation: api('chooseLocation', { ...origin, name: '测试地点', address: '测试地址' }),
    openSetting: api('openSetting', { authSetting }),
    showToast: options => calls.push({ name: 'showToast', options }),
    ...overrides.wx
  }
  let definition
  const modules = new Map()
  function loadModule(filename) {
    if (modules.has(filename)) return modules.get(filename)
    const module = { exports: {} }
    vm.runInNewContext(fs.readFileSync(filename, 'utf8'), {
      wx, module, exports: module.exports,
      require: name => loadModule(path.resolve(path.dirname(filename), name + '.js'))
    }, { filename })
    modules.set(filename, module.exports)
    return module.exports
  }
  vm.runInNewContext(pageSource, {
    wx,
    require: name => loadModule(path.resolve(path.dirname(pageFile), name + '.js')),
    Page: value => { definition = value },
    setInterval: callback => { timers.add(callback); return callback },
    clearInterval: timer => timers.delete(timer)
  }, { filename: pageFile })
  function loadPage() {
    const page = {
      ...definition,
      data: JSON.parse(JSON.stringify(definition.data)),
      setData(update) {
        assert.ok(!this._destroyed, '卸载后应停止更新页面')
        Object.assign(this.data, update)
      }
    }
    page.onLoad()
    page.onShow()
    t.after(() => { if (!page._destroyed) page.onUnload() })
    return page
  }
  return { page: loadPage(), loadPage, calls, timers, storage, recorder, audio, authSetting, wx }
}

test('坐标校验包含零坐标，拒绝越界、字符串及非有限数值', () => {
  assert.equal(isCoordinate(origin), true)
  for (const point of [null, {}, { latitude: 91, longitude: 0 },
    { latitude: 0, longitude: 181 }, { latitude: '0', longitude: 0 },
    { latitude: NaN, longitude: 0 }, { latitude: 0, longitude: Infinity }]) {
    assert.equal(isCoordinate(point), false)
  }
  assert.throws(() => distanceMeters(origin, {}), TypeError)
})

test('球面距离覆盖同点、已知距离、跨日期变更线及对跖点', () => {
  assert.equal(distanceMeters(origin, origin), 0)
  assert.ok(Math.abs(distanceMeters(origin, { latitude: 1, longitude: 0 }) - 111195.08) < 0.01)
  assert.ok(distanceMeters({ latitude: 0, longitude: 179.999 }, { latitude: 0, longitude: -179.999 }) < 223)
  assert.ok(Number.isFinite(distanceMeters(origin, { latitude: 0, longitude: 180 })))
})

test('判定边界为报告精度加 10 米，未知精度不能通过', () => {
  assert.equal(assessLocation({ ...north(12.99), accuracy: 3 }, origin).status, 'inside')
  assert.equal(assessLocation({ ...north(13.01), accuracy: 3 }, origin).status, 'outside')
  for (const accuracy of [undefined, 0, -1, NaN, Infinity]) {
    assert.equal(assessLocation({ ...origin, accuracy }, origin).status, 'uncertain')
  }
  const horizontal = assessLocation({ ...origin, accuracy: 3, horizontalAccuracy: 30 }, origin)
  assert.equal(horizontal.accuracy, 30)
  assert.equal(horizontal.allowedDistance, 40)
  assert.equal(assessLocation({ ...north(109), accuracy: 100 }, origin).status, 'inside')
  assert.equal(assessLocation({ ...north(111), accuracy: 100 }, origin).status, 'outside')
  for (const horizontalAccuracy of [undefined, 0, -1, NaN, Infinity]) {
    assert.equal(assessLocation({ ...origin, accuracy: 3, horizontalAccuracy }, origin).accuracy, 3)
    assert.equal(assessLocation({ ...origin, horizontalAccuracy }, origin).accuracy, null)
  }
})

test('打开页面不会自动定位、录音、登录或访问语音服务', t => {
  const { page, calls } = fixture(t)
  assert.equal(page.data.hasLocation, false)
  assert.equal(page.data.isDevtools, true)
  assert.equal(calls.some(call => ['getLocation', 'recorder.start', 'login', 'request', 'uploadFile'].includes(call.name)), false)
})

test('通过微信原生选点保存地点名称、地址及 GCJ-02 坐标', async t => {
  const { page, storage, calls } = fixture(t)
  await page.chooseTarget()
  assert.equal(calls.filter(call => call.name === 'chooseLocation').length, 1)
  assert.equal(page.data.target.name, '测试地点')
  assert.equal(page.data.target.address, '测试地址')
  assert.equal(page.data.targetCoordinates, '0.000000, 0.000000')
  assert.equal(page.data.latitude, 0)
  assert.equal(page.data.longitude, 0)
  assert.equal(page.data.markers[0].latitude, 0)
  assert.ok(page.data.markers[0].height > page.data.markers[0].width)
  assert.equal(page.data.circles[0].radius, 10)
  assert.equal(storage.get('infrastructure.target').latitude, 0)
  assert.equal(storage.get('infrastructure.target').address, '测试地址')
})

test('地点可恢复，无效存储得到明确提示', t => {
  const target = { ...origin, name: '测试地点' }
  assert.equal(fixture(t, { target }).page.data.target.name, '测试地点')
  const { page } = fixture(t, { target: { latitude: 'bad', name: '无效地点' } })
  assert.equal(page.data.target, null)
  assert.match(page.data.storageStatus, /无效/)
})

test('存储失败时显示错误，当前选点仍可用于验证', async t => {
  const { page } = fixture(t, { wx: { setStorageSync() { throw new Error('空间不足') } } })
  await page.chooseTarget()
  assert.match(page.data.storageStatus, /保存失败.*空间不足/)
  assert.equal(page.data.target.latitude, 0)
})

test('定位按隐私、权限、GCJ-02 高精度接口顺序执行', async t => {
  const { page, calls } = fixture(t, { target: { ...origin, name: '测试地点' } })
  await page.locate()
  const locationCall = calls.find(call => call.name === 'getLocation')
  assert.equal(locationCall.options.type, 'gcj02')
  assert.equal(locationCall.options.isHighAccuracy, true)
  assert.ok(calls.findIndex(call => call.name === 'privacy') < calls.indexOf(locationCall))
  assert.ok(calls.findIndex(call => call.name === 'authorize') < calls.indexOf(locationCall))
  assert.equal(page.data.distanceText, '0.0 米')
  assert.equal(page.data.toleranceText, '5.0 + 10 = 15.0 米')
  assert.equal(page.data.circles[0].radius, 15)
  assert.match(page.data.locationStatus, /语音尚未验证/)
  assert.equal(page.data.locating, false)
})

test('没有目标地点时不会产生范围通过提示', async t => {
  const { page } = fixture(t)
  await page.locate()
  assert.equal(page.data.distanceText, '')
  assert.match(page.data.locationStatus, /先选择/)
})

test('更换目标地点清除旧的距离结果', async t => {
  const { page } = fixture(t, { target: { ...origin, name: '测试地点' }, wx: {
    chooseLocation: options => options.success({ ...north(100), name: '更换地点', address: '新地址' })
  } })
  await page.locate()
  await page.chooseTarget()
  assert.equal(page.data.distanceText, '')
  assert.equal(page.data.toleranceText, '')
  assert.equal(page.data.target.name, '更换地点')
  assert.equal(page.data.latitude, north(100).latitude)
  assert.equal(page.data.circles[0].radius, 10)
  assert.match(page.data.locationStatus, /重新获取/)
})

test('位置权限被拒绝时提示设置入口，不调用定位', async t => {
  const { page, calls } = fixture(t, { authSetting: { 'scope.userLocation': false } })
  await page.locate()
  assert.match(page.data.locationError, /权限设置/)
  assert.equal(calls.some(call => call.name === 'getLocation'), false)
  assert.equal(page.data.locating, false)
})

test('隐私授权被拒绝时阻止定位和录音', async t => {
  const { page, calls } = fixture(t, { wx: {
    requirePrivacyAuthorize: options => options.fail({ errMsg: 'privacy:fail deny' })
  } })
  await page.locate()
  await page.startRecording()
  assert.equal(calls.some(call => ['getLocation', 'recorder.start'].includes(call.name)), false)
  assert.match(page.data.recordError, /privacy/)
  assert.equal(page.data.recordState, 'idle')
})

test('定位失败及非法返回不会伪装为当前位置', async t => {
  for (const getLocation of [options => options.fail({ errMsg: 'getLocation:fail timeout' }),
    options => options.success({ latitude: 91, longitude: 0 })]) {
    const { page } = fixture(t, { wx: { getLocation } })
    await page.locate()
    assert.equal(page.data.hasLocation, false)
    assert.equal(page.data.locationCoordinates, '')
    assert.equal(page.data.locating, false)
    assert.ok(page.data.locationError)
  }
})

test('低精度定位扩大判定半径并提醒重新定位', async t => {
  const { page } = fixture(t, { target: { ...origin, name: '测试地点' }, wx: {
    getLocation: options => options.success({ ...origin, accuracy: 100 })
  } })
  await page.locate()
  assert.equal(page.data.toleranceText, '100.0 + 10 = 110.0 米')
  assert.equal(page.data.circles[0].radius, 110)
  assert.match(page.data.locationStatus, /精度较低.*范围随之扩大/)
})

test('定位未提供有效精度时提示无法计算判定半径', async t => {
  const { page } = fixture(t, { target: { ...origin, name: '测试地点' }, wx: {
    getLocation: options => options.success(origin)
  } })
  await page.locate()
  assert.equal(page.data.toleranceText, '')
  assert.equal(page.data.circles[0].radius, 10)
  assert.match(page.data.locationStatus, /未提供有效定位精度/)
})

test('微信原生选点成功后保存，取消保留原地点', async t => {
  const { page, wx } = fixture(t)
  await page.chooseTarget()
  assert.equal(page.data.target.name, '测试地点')
  wx.chooseLocation = options => options.fail({ errMsg: 'chooseLocation:fail cancel' })
  await page.chooseTarget()
  assert.equal(page.data.target.name, '测试地点')
  assert.equal(page.data.locationError, '')
  assert.equal(page.data.choosing, false)
})

test('录音使用单声道 16 kHz MP3，重复点击不会重复启动', async t => {
  const { page, calls, timers } = fixture(t)
  await Promise.all([page.startRecording(), page.startRecording()])
  const starts = calls.filter(call => call.name === 'recorder.start')
  assert.equal(starts.length, 1)
  assert.equal(starts[0].options.sampleRate, 16000)
  assert.equal(starts[0].options.numberOfChannels, 1)
  assert.equal(starts[0].options.format, 'mp3')
  assert.equal(starts[0].options.duration, 60000)
  assert.equal(page.data.recordState, 'recording')
  assert.equal(timers.size, 1)
})

test('结束录音后生成可回放文件，结束回放恢复按钮状态', async t => {
  const { page, audio, timers, storage } = fixture(t)
  await page.startRecording()
  page.stopRecording()
  await page._recordingCheck
  assert.equal(page.data.hasRecording, true)
  assert.equal(timers.size, 0)
  assert.match(page.data.recordingInfo, /2.5 秒/)
  await page.playRecording()
  assert.equal(audio.src, 'wxfile://test-recording.mp3')
  assert.equal(page.data.playState, 'playing')
  audio.emit('Ended')
  assert.equal(page.data.playState, 'idle')
  assert.equal(storage.size, 0, '录音文件不得持久保存到本地存储')
})

test('录音自动结束同样生成回放结果', async t => {
  const { page, recorder } = fixture(t)
  await page.startRecording()
  recorder.emit('Stop', { tempFilePath: 'wxfile://auto.mp3', duration: 60000, fileSize: 300000 })
  await page._recordingCheck
  assert.equal(page.data.hasRecording, true)
  assert.equal(page.data.recordState, 'idle')
})

test('空文件或零时长不能进入回放', async t => {
  const { page, recorder, calls } = fixture(t)
  await page.startRecording()
  recorder.emit('Stop', { tempFilePath: 'wxfile://empty.mp3', duration: 0, fileSize: 0 })
  await page._recordingCheck
  await page.playRecording()
  assert.equal(page.data.hasRecording, false)
  assert.equal(calls.some(call => call.name === 'audio.play'), false)
})

test('以文件元数据确认录制结果，并在回放前设置扬声器与静音选项', async t => {
  const { page, recorder, audio, calls } = fixture(t, { wx: {
    getDeviceInfo: () => ({ platform: 'ios' })
  } })
  await page.startRecording()
  recorder.emit('Stop', { tempFilePath: 'wxfile://test.mp3', duration: 2000, fileSize: 0 })
  await page._recordingCheck
  assert.equal(page.data.hasRecording, true)
  assert.match(page.data.recordingInfo, /14.6 KB/)
  await page.playRecording()
  const setting = calls.find(call => call.name === 'setInnerAudioOption')
  assert.equal(setting.options.obeyMuteSwitch, false)
  assert.equal(setting.options.speakerOn, true)
  assert.ok(calls.indexOf(setting) < calls.findIndex(call => call.name === 'audio.play'))
  assert.equal(calls.filter(call => call.name === 'file.stat').length, 2)
  audio.emit('Canplay')
  assert.match(page.data.audioStatus, /已加载.*需回放确认/)
  audio.currentTime = 1.2
  audio.emit('TimeUpdate')
  assert.equal(page.data.playSeconds, '1.2')
  assert.match(page.data.audioStatus, /进度已推进/)
})

test('开发者工具跳过不支持的扬声器设置，仍可调试文件回放', async t => {
  const { page, calls } = fixture(t)
  await page.startRecording()
  page.stopRecording()
  await page._recordingCheck
  await page.playRecording()
  assert.equal(page.data.playState, 'playing')
  assert.equal(calls.some(call => call.name === 'setInnerAudioOption'), false)
  assert.match(page.data.recordingInfo, /工具调试格式/)
})

test('录音文件为空或路径指向目录时拒绝回放', async t => {
  for (const stats of [{ size: 0, isFile: () => true }, { size: 100, isFile: () => false }]) {
    const { page, calls } = fixture(t, { wx: {
      getFileSystemManager: () => ({ stat: options => options.success({ stats }) })
    } })
    await page.startRecording()
    page.stopRecording()
    await page._recordingCheck
    await page.playRecording()
    assert.equal(page.data.hasRecording, false)
    assert.equal(page.data.recordState, 'idle')
    assert.match(page.data.recordError, /为空或不是音频文件路径/)
    assert.equal(calls.some(call => call.name === 'audio.play'), false)
  }
})

test('回放前文件已失效时显示文件检查错误', async t => {
  const { page, wx, calls } = fixture(t)
  await page.startRecording()
  page.stopRecording()
  await page._recordingCheck
  wx.getFileSystemManager = () => ({ stat: options => options.fail({ errMsg: 'stat:fail no such file' }) })
  await page.playRecording()
  assert.equal(page.data.playState, 'idle')
  assert.equal(page.data.audioStatus, '回放文件检查失败')
  assert.match(page.data.playError, /no such file/)
  assert.equal(calls.some(call => call.name === 'audio.play'), false)
})

test('扬声器设置失败时显示失败阶段并允许重试', async t => {
  const { page, calls } = fixture(t, { wx: {
    getDeviceInfo: () => ({ platform: 'ios' }),
    setInnerAudioOption: options => options.fail({ errMsg: 'setInnerAudioOption:fail system error' })
  } })
  await page.startRecording()
  page.stopRecording()
  await page._recordingCheck
  await page.playRecording()
  assert.equal(page.data.playState, 'idle')
  assert.equal(page.data.audioStatus, '扬声器设置失败')
  assert.match(page.data.playError, /system error/)
  assert.equal(calls.some(call => call.name === 'audio.play'), false)
})

test('回放准备期间离开页面，延迟的扬声器设置回调不会启动播放', async t => {
  let setting
  let settingStarted
  const settingReady = new Promise(resolve => { settingStarted = resolve })
  const { page, calls } = fixture(t, { wx: {
    getDeviceInfo: () => ({ platform: 'ios' }),
    setInnerAudioOption: options => { setting = options; settingStarted() }
  } })
  await page.startRecording()
  page.stopRecording()
  await page._recordingCheck
  const pending = page.playRecording()
  await settingReady
  assert.ok(setting)
  page.onHide()
  setting.success({})
  await pending
  assert.equal(page.data.playState, 'idle')
  assert.equal(calls.some(call => call.name === 'audio.play'), false)
})

test('录音文件检查期间卸载页面，延迟返回不会更新已卸载页面', async t => {
  let stat
  const { page } = fixture(t, { wx: {
    getFileSystemManager: () => ({ stat: options => { stat = options } })
  } })
  await page.startRecording()
  page.stopRecording()
  assert.equal(page.data.recordState, 'checking')
  page.onUnload()
  stat.success({ stats: { size: 15000, isFile: () => true } })
  await page._recordingCheck
  assert.equal(page.data.hasRecording, false)
})

test('录音异常和音频播放失败会恢复可重试状态', async t => {
  const { page, recorder, audio, timers } = fixture(t)
  await page.startRecording()
  recorder.emit('Error', { errMsg: 'recorder:fail interrupted' })
  assert.equal(page.data.recordState, 'idle')
  assert.equal(timers.size, 0)
  assert.match(page.data.recordError, /interrupted/)
  await page.startRecording()
  page.stopRecording()
  await page._recordingCheck
  await page.playRecording()
  audio.emit('Error', { errCode: 10004, errMsg: 'audio:fail decode' })
  assert.equal(page.data.playState, 'idle')
  assert.match(page.data.playError, /decode/)
  assert.match(page.data.playError, /音频格式错误.*10004/)
})

test('通话中断与切后台会停止录音并丢弃未完成文件', async t => {
  for (const interrupt of [page => page.onHide(), (page, recorder) => recorder.emit('InterruptionBegin')]) {
    const { page, recorder, timers } = fixture(t)
    await page.startRecording()
    interrupt(page, recorder)
    assert.equal(page.data.hasRecording, false)
    assert.equal(page.data.recordState, 'idle')
    assert.equal(timers.size, 0)
  }
})

test('授权等待期间切后台，授权返回后也不会开启麦克风', async t => {
  let authorize
  const { page, calls } = fixture(t, { wx: { requirePrivacyAuthorize: options => { authorize = options } } })
  const pending = page.startRecording()
  page.onHide()
  authorize.success({})
  await pending
  assert.equal(calls.some(call => call.name === 'recorder.start'), false)
  assert.equal(page.data.recordState, 'idle')
})

test('切后台停止回放，卸载销毁播放器且后续录音事件不更新已卸载页面', async t => {
  const { page, recorder, calls, timers } = fixture(t)
  await page.startRecording()
  page.stopRecording()
  await page._recordingCheck
  await page.playRecording()
  page.onHide()
  assert.equal(page.data.playState, 'idle')
  assert.equal(page.data.audioStatus, '播放器已停止')
  page.onUnload()
  recorder.emit('Stop', { tempFilePath: 'wxfile://late.mp3', duration: 1000, fileSize: 1000 })
  assert.equal(recorder.listenerCount(), 5)
  assert.equal(timers.size, 0)
  assert.ok(calls.some(call => call.name === 'audio.destroy'))
})

test('过期授权请求的失败回调不会覆盖新录音状态', async t => {
  const pending = []
  const { page } = fixture(t, { wx: { requirePrivacyAuthorize: options => pending.push(options) } })
  const first = page.startRecording()
  page.onHide()
  page.onShow()
  const second = page.startRecording()
  pending[1].success({})
  await second
  pending[0].fail({ errMsg: 'privacy:fail cancel' })
  await first
  assert.equal(page._captureActive, true)
  assert.equal(page.data.recordState, 'recording')
})

test('切后台后延迟到达的播放事件会再次停止音频', t => {
  const { page, audio, calls } = fixture(t)
  page.onHide()
  audio.emit('Play')
  assert.equal(page.data.playState, 'idle')
  assert.ok(calls.some(call => call.name === 'audio.stop'))
})

test('停止录音同步失败后保留归属，再次停止可生成录音文件', async t => {
  const { page, recorder, loadPage, timers } = fixture(t)
  await page.startRecording()
  const stop = recorder.stop
  recorder.stop = () => { throw new Error('stop failed') }
  page.stopRecording()
  assert.equal(page.data.recordState, 'recording')
  assert.equal(page._captureActive, true)
  assert.match(page.data.recordError, /stop failed/)
  assert.equal(timers.size, 1)
  const next = loadPage()
  await next.startRecording()
  assert.match(next.data.recordError, /正在停止/)
  recorder.stop = stop
  page.stopRecording()
  await page._recordingCheck
  assert.equal(page.data.hasRecording, true)
  assert.equal(timers.size, 0)
})

test('离页停止录音同步失败后继续停止播放、取消请求及销毁播放器', async t => {
  const { page, recorder, calls, timers } = fixture(t)
  await page.startRecording()
  const stop = recorder.stop
  recorder.stop = () => { throw new Error('stop failed') }
  let aborted = false
  page._aiTask = { abort() { aborted = true } }
  page.setData({ playState: 'playing' })
  page.onHide()
  assert.equal(page.data.recordState, 'recording')
  assert.equal(aborted, true)
  assert.equal(calls.some(call => call.name === 'audio.stop'), true)
  assert.equal(timers.size, 0)
  page.onShow()
  recorder.stop = stop
  page.stopRecording()
  await page._recordingCheck
  assert.equal(page.data.recordState, 'idle')
  assert.equal(page.data.hasRecording, false)
  await page.startRecording()
  recorder.stop = () => { throw new Error('stop failed') }
  page.onUnload()
  assert.equal(page._destroyed, true)
  assert.equal(calls.some(call => call.name === 'audio.destroy'), true)
  assert.equal(timers.size, 0)
  recorder.stop = stop
  recorder.stop()
})

test('重复打开页面不重复注册录音监听，新页面可以录音', async t => {
  const { page, loadPage, recorder } = fixture(t)
  await page.startRecording()
  page.onUnload()
  const next = loadPage()
  assert.equal(recorder.listenerCount(), 5)
  await next.startRecording()
  next.stopRecording()
  await next._recordingCheck
  assert.equal(next.data.hasRecording, true)
})

test('页面卸载时等待停止回调，新页面暂缓开启下一段录音', async t => {
  const { page, loadPage, recorder } = fixture(t)
  await page.startRecording()
  recorder.stop = () => {}
  page.onUnload()
  const next = loadPage()
  await next.startRecording()
  assert.match(next.data.recordError, /正在停止/)
  recorder.emit('Stop', { tempFilePath: 'wxfile://old.mp3', duration: 1000, fileSize: 1000 })
  assert.equal(next.data.hasRecording, false)
  await next.startRecording()
  assert.equal(next.data.recordState, 'recording')
})

test('等待授权时离开页面会取消定位并解除加载状态', async t => {
  let privacy
  const { page, calls } = fixture(t, { wx: { requirePrivacyAuthorize: options => { privacy = options } } })
  const pending = page.locate()
  page.onHide()
  privacy.success({})
  await pending
  assert.equal(page.data.locating, false)
  assert.match(page.data.locationStatus, /已取消/)
  assert.equal(calls.some(call => call.name === 'getLocation'), false)
})

async function aiFixture(t, overrides = {}) {
  const result = fixture(t, { ...overrides, wx: {
    getDeviceInfo: () => ({ platform: 'ios' }), ...overrides.wx
  } })
  result.page.onPhraseInput({ detail: { value: '芝麻开门' } })
  await result.page.startRecording()
  result.page.stopRecording()
  await result.page._recordingCheck
  return result
}

test('健康检查使用 HTTPS，显示实际模型且不保存测试数据', async t => {
  const { page, calls, storage } = fixture(t)
  await page.checkAiService()
  const call = calls.find(call => call.name === 'request')
  assert.equal(call.options.url, 'https://spell.haarry.top/health')
  assert.match(page.data.aiModels, /whisper-small.*Qwen2.5-3B/)
  assert.match(page.data.aiStatus, /已就绪/)
  assert.equal(page.data.aiBusy, false)
  assert.equal(storage.size, 0)
})

test('非 HTTPS 地址、带账号及带路径的地址不能发起请求', async t => {
  for (const value of ['http://spell.haarry.top', 'https://name:secret@spell.haarry.top', 'https://spell.haarry.top/path']) {
    const { page, calls } = fixture(t)
    page.onServiceUrlInput({ detail: { value } })
    await page.checkAiService()
    assert.equal(calls.some(call => call.name === 'request'), false)
    assert.match(page.data.aiError, /HTTPS 服务根地址/)
  }
})

test('点击上传后按真实接口先转写再核对', async t => {
  const { page, calls } = await aiFixture(t)
  await page.transcribeRecording()
  const upload = calls.find(call => call.name === 'uploadFile')
  const judge = calls.find(call => call.name === 'request' && call.options.url.endsWith('/judge'))
  assert.equal(upload.options.url, 'https://spell.haarry.top/v1/audio/transcriptions')
  assert.equal(upload.options.name, 'file')
  assert.equal(upload.options.filePath, 'wxfile://test-recording.mp3')
  assert.ok(calls.indexOf(upload) < calls.indexOf(judge))
  assert.equal(judge.options.method, 'POST')
  assert.equal(judge.options.header['content-type'], 'application/x-www-form-urlencoded')
  assert.equal(judge.options.data.spell, '芝麻开门')
  assert.equal(judge.options.data.transcript, '芝麻开门')
  assert.equal(page.data.rawTranscript, '芝麻开门')
  assert.equal(page.data.judgeResult.match, true)
  assert.equal(page.data.judgeResult.sourceLabel, '小模型')
  assert.equal(page.data.judgeResult.phoneticSpell, 'zhi ma kai men')
  assert.equal(page.data.judgeResult.phoneticTranscript, 'zhi ma kai men')
})

test('开发者工具录音不能上传，手动文本可独立核对', async t => {
  const { page, calls } = await aiFixture(t, { wx: { getDeviceInfo: () => ({ platform: 'devtools' }) } })
  await page.transcribeRecording()
  assert.match(page.data.aiError, /用手机/)
  assert.equal(calls.some(call => call.name === 'uploadFile'), false)
  page.onTranscriptInput({ detail: { value: '纸马开门' } })
  await page.judgeTranscript()
  const judge = calls.find(call => call.name === 'request')
  assert.equal(judge.options.data.transcript, '纸马开门')
  assert.equal(page.data.rawTranscript, '')
})

test('编辑待核对文本保留原始 STT 输出并清除旧判定', async t => {
  const { page } = await aiFixture(t)
  await page.transcribeRecording()
  page.onTranscriptInput({ detail: { value: '芝麻关门' } })
  assert.equal(page.data.rawTranscript, '芝麻开门')
  assert.equal(page.data.judgeResult, null)
  assert.equal(page.data.transcriptText, '芝麻关门')
})

test('更改服务地址清除旧服务结果', async t => {
  const { page } = await aiFixture(t)
  await page.transcribeRecording()
  page.onServiceUrlInput({ detail: { value: 'https://example.com' } })
  assert.equal(page.data.rawTranscript, '')
  assert.equal(page.data.judgeResult, null)
})

test('重新录音会清除原始转写和旧判定', async t => {
  const { page } = await aiFixture(t)
  await page.transcribeRecording()
  await page.startRecording()
  assert.equal(page.data.rawTranscript, '')
  assert.equal(page.data.transcriptText, '')
  assert.equal(page.data.judgeResult, null)
})

test('空转写或错误响应不会继续执行咒语核对', async t => {
  for (const response of [{ statusCode: 200, data: '{"text":" "}' },
    { statusCode: 200, data: '<html>gateway error</html>' }, { statusCode: 503, data: 'unavailable' }]) {
    const { page, calls } = await aiFixture(t, { wx: {
      uploadFile: options => { options.success(response); return { abort() {} } }
    } })
    await page.transcribeRecording()
    assert.ok(page.data.aiError)
    assert.equal(page.data.aiBusy, false)
    assert.equal(page.data.judgeResult, null)
    assert.equal(calls.some(call => call.name === 'request'), false)
  }
})

test('HTTP 与网络错误保留诊断并恢复按钮状态', async t => {
  for (const request of [options => options.success({ statusCode: 503, data: {} }),
    options => options.fail({ errMsg: 'request:fail timeout' })]) {
    const { page } = fixture(t, { wx: { request } })
    await page.checkAiService()
    assert.match(page.data.aiError, /HTTP 503|timeout/)
    assert.equal(page.data.aiStatus, '')
    assert.equal(page.data.aiBusy, false)
  }
})

test('微信域名校验失败时给出后台配置提示并保留原始错误', async t => {
  const { page } = fixture(t, { wx: {
    request: options => options.fail({ errMsg: 'request:fail url not in domain list' })
  } })
  await page.checkAiService()
  assert.match(page.data.aiError, /request 和 uploadFile 合法域名/)
  assert.match(page.data.aiError, /url not in domain list/)
  assert.equal(page.data.aiStatus, '')
})

test('规则回退、文本一致与音节一致结果分别标明来源', async t => {
  for (const source of ['fallback', 'exact', 'phonetic']) {
    const { page } = fixture(t, { wx: { request: options => {
      options.success({ statusCode: 200, data: { match: true, score: 1, reason: '测试原因', source } })
      return { abort() {} }
    } } })
    page.onPhraseInput({ detail: { value: '芝麻开门' } })
    page.onTranscriptInput({ detail: { value: '芝麻开门' } })
    await page.judgeTranscript()
    assert.match(page.data.judgeResult.sourceLabel, { fallback: /规则回退/, exact: /文本一致/, phonetic: /音节一致/ }[source])
    if (source === 'fallback') assert.match(page.data.aiStatus, /未完成小模型验证/)
  }
})

test('无效判定格式不会产生匹配结果', async t => {
  const { page } = fixture(t, { wx: { request: options => {
    options.success({ statusCode: 200, data: { match: 'true', score: 10, source: 'model' } })
    return { abort() {} }
  } } })
  page.onPhraseInput({ detail: { value: '芝麻开门' } })
  page.onTranscriptInput({ detail: { value: '芝麻开门' } })
  await page.judgeTranscript()
  assert.equal(page.data.judgeResult, null)
  assert.match(page.data.aiError, /返回格式无效/)
})

test('等待语音服务时不会重复请求或开始新录音，离开页面中止等待', async t => {
  let response
  let aborted = false
  const { page, calls } = fixture(t, { wx: { request: options => {
    response = options
    return { abort: () => { aborted = true; options.fail({ errMsg: 'request:fail abort' }) } }
  } } })
  const pending = page.checkAiService()
  await page.checkAiService()
  await page.startRecording()
  assert.equal(calls.some(call => call.name === 'recorder.start'), false)
  page.onHide()
  assert.equal(aborted, true)
  await pending
  response.success({ statusCode: 200, data: { ok: true, stt_model: 'late', judge_model: 'late' } })
  assert.equal(page.data.aiBusy, false)
  assert.equal(page.data.aiModels, '')
  assert.equal(page.data.aiError, '')
})

test('文件检查期间取消上传，延迟返回不会发送音频', async t => {
  const { page, wx, calls } = await aiFixture(t)
  let stat
  wx.getFileSystemManager = () => ({ stat: options => { stat = options } })
  const pending = page.transcribeRecording()
  page.onUnload()
  stat.success({ stats: { size: 15000, isFile: () => true } })
  await pending
  assert.equal(calls.some(call => call.name === 'uploadFile'), false)
})

test('上传期间取消等待，迟到转写结果保持取消状态', async t => {
  let upload
  let uploaded
  let aborted = false
  const started = new Promise(resolve => { uploaded = resolve })
  const { page, calls } = await aiFixture(t, { wx: {
    uploadFile: options => {
      upload = options
      uploaded()
      return { abort: () => { aborted = true } }
    }
  } })
  const pending = page.transcribeRecording()
  await started
  page.onHide()
  assert.equal(aborted, true)
  upload.success({ statusCode: 200, data: '{"text":"芝麻开门"}' })
  await pending
  assert.equal(calls.some(call => call.name === 'request'), false)
  assert.equal(page.data.rawTranscript, '')
  assert.equal(page.data.judgeResult, null)
  assert.equal(page.data.aiBusy, false)
  assert.match(page.data.aiStatus, /已取消等待/)
})

test('小程序声明位置能力，Node 测试目录排除在打包范围外', () => {
  const app = JSON.parse(fs.readFileSync(path.join(__dirname, '../app.json'), 'utf8'))
  const project = JSON.parse(fs.readFileSync(path.join(__dirname, '../project.config.json'), 'utf8'))
  assert.deepEqual(app.requiredPrivateInfos, ['getLocation', 'chooseLocation'])
  assert.ok(app.permission['scope.userLocation'].desc)
  assert.ok(project.packOptions.ignore.some(rule => rule.type === 'folder' && rule.value === 'tests'))
})
