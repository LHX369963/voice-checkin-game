// AI-created: company=OpenAI; model=unknown; agent=Codex; date=2026-10-14
// 在 Node VM 中执行真实页面代码，以 wx 测试替身验证状态、参数和异步生命周期。
// 测试不会访问真实微信账户、定位或麦克风；手机权限与原生听感需通过真机验证。
const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const vm = require('node:vm')

test('参与提示区分邀请、满额、本人完成和重复打卡', t => {
  const { presentation } = fixture(t)
  const base = { status: 'open', created_at: '2026-01-01T00:00:00Z', participant_count: 0, participant_limit: 1, my_checkin_count: 0 }
  const cases = [
    [{}, true, '到达地点后可以打卡'],
    [{ participant_count: 1 }, false, '首次打卡名额已满'],
    [{ participant_count: 1, my_checkin_count: 1 }, false, '你已完成这项任务'],
    [{ participant_count: 1, my_checkin_count: 1, allow_repeat: true }, true, '你可以再次打卡'],
    [{ visibility: 'directed', assignment_state: 'pending' }, false, '等待你接受任务'],
    [{ visibility: 'directed', assignment_state: 'rejected' }, false, '你已拒绝这项任务'],
    [{ visibility: 'directed', assignment_state: 'accepted' }, true, '到达地点后可以打卡'],
    [{ status: 'closed', allow_repeat: true, my_checkin_count: 1 }, false, '']
  ]
  for (const [change, canChallenge, participationText] of cases) {
    const task = presentation.taskView({ ...base, ...change })
    assert.equal(task.canChallenge, canChallenge)
    assert.equal(task.participationText, participationText)
  }
  assert.equal(presentation.taskView({ ...base, can_checkin: false }).canChallenge, false)
  assert.equal(presentation.taskView({ ...base, visibility: 'public', assignment_state: 'accepted' }).assignmentText, '')
  assert.equal(presentation.taskView({ ...base, visibility: 'directed', assignment_state: 'accepted' }).assignmentText, '')
  assert.equal(presentation.taskView({ ...base, visibility: 'directed', assignment_state: 'pending' }).assignmentText, '待接受')
  const directed = { ...base, visibility: 'directed' }
  assert.equal(presentation.taskView(directed).participationStatus, 'open')
  assert.equal(presentation.taskView({ ...directed, assignment_state: 'pending' }).participationStatus, 'open')
  for (const assignment_state of ['rejected', 'cancelled']) {
    assert.equal(presentation.taskView({ ...directed, assignment_state }).participationStatus, 'ended')
  }
  const completed = { ...directed, assignment_state: 'accepted', participant_count: 1, my_checkin_count: 1 }
  assert.equal(presentation.taskView(completed).participationStatus, 'ended')
  assert.equal(presentation.taskView({ ...completed, allow_repeat: true }).participationStatus, 'open')
  assert.equal(presentation.taskView({ ...directed, status: 'expired', assignment_state: 'pending' }).participationStatus, 'ended')
})

test('任务详情可在录音前重新定位，区分到达、距离过远和精度不足', async t => {
  let position = { latitude: 0.1, longitude: 0, accuracy: 5 }
  let locationCalls = 0
  const { loadPage, calls } = fixture(t, { wx: { getLocation: options => { locationCalls += 1; options.success(position) } } })
  const page = loadPage('task', { id: '1' })
  await page.loadTask()
  await page.locate()
  assert.equal(page.data.locationState, 'outside')
  assert.match(page.data.locationHint, /靠近/)
  assert.equal(page.data.locating, false)
  position = { latitude: 0, longitude: 0 }
  await page.locate()
  assert.equal(page.data.locationState, 'uncertain')
  assert.match(page.data.locationHint, /精度不足/)
  position = { latitude: 0, longitude: 0, accuracy: 5 }
  await page.locate()
  assert.equal(page.data.locationState, 'inside')
  assert.equal(page.data.withinRadius, true)
  assert.equal(page.data.locationAccuracyText, '定位误差约 5 米')
  assert.equal(calls.some(call => call.name === 'record.start'), false)
  await page.action()
  assert.equal(page.data.phase, 'recording')
  const count = locationCalls
  await page.locate()
  assert.equal(locationCalls, count)
})

test('离开任务页后丢弃延迟定位结果，定位失败可重试', async t => {
  const { loadPage, wx } = fixture(t)
  const page = loadPage('task', { id: '1' })
  await page.loadTask()
  wx.getLocation = options => options.fail({ errMsg: '定位超时' })
  await page.locate()
  assert.equal(page.data.locationState, 'unknown')
  assert.equal(page.data.locating, false)
  assert.equal(page.data.error, '定位超时')
  let pending
  wx.getLocation = options => { pending = options }
  const locating = page.locate()
  await new Promise(resolve => setImmediate(resolve))
  page.onHide()
  pending.success({ latitude: 0, longitude: 0, accuracy: 5 })
  await locating
  assert.equal(page.data.withinRadius, false)
  assert.equal(page.data.locating, false)
})

test('取消录音等待原生停止后恢复，丢弃录音并允许重新录制', async t => {
  const { loadPage, calls, recorder, emit } = fixture(t)
  const page = loadPage('task', { id: '1' })
  await page.loadTask()
  await page.action()
  recorder.stop = () => calls.push({ name: 'delayed-stop' })
  page.cancelRecording()
  assert.equal(page.data.cancelling, true)
  await page.action()
  assert.equal(calls.filter(call => call.name === 'record.start').length, 1)
  emit('Stop', { tempFilePath: 'wxfile://cancelled.mp3', duration: 2000 })
  assert.equal(page.data.phase, 'idle')
  assert.equal(page.data.cancelling, false)
  assert.match(page.data.statusText, /已取消/)
  assert.equal(calls.some(call => call.name === 'uploadFile'), false)
  assert.equal(calls.some(call => call.name === 'stat'), false)
  await page.action()
  assert.equal(page.data.phase, 'recording')
  assert.equal(calls.filter(call => call.name === 'record.start').length, 2)
})

test('取消录音停止失败后可重试，离开页面清理取消状态', async t => {
  const { loadPage, recorder, emit, calls } = fixture(t)
  const page = loadPage('task', { id: '1' })
  await page.loadTask()
  await page.action()
  recorder.stop = () => { throw new Error('停止失败') }
  page.cancelRecording()
  assert.equal(page.data.phase, 'recording')
  assert.equal(page.data.cancelling, false)
  assert.match(page.data.error, /停止失败/)
  recorder.stop = () => {}
  page.cancelRecording()
  page.onHide()
  emit('Stop', { tempFilePath: 'wxfile://cancelled.mp3', duration: 2000 })
  assert.equal(page.data.cancelling, false)
  assert.equal(calls.some(call => call.name === 'uploadFile'), false)
})

function micSelector(callback) {
  return { select: () => ({ boundingClientRect: onRect => ({ exec: () => callback(onRect) }) }) }
}

test('长按麦克风后可来回切换，松手按最终位置取消或提交', async t => {
  const { loadPage, calls } = fixture(t, { wx: { createSelectorQuery: () => micSelector(onRect => onRect({ left: 120 })) } })
  const page = loadPage('task', { id: '1' })
  await page.loadTask()
  const touch = clientX => ({ identifier: 1, clientX })
  await page.startHoldRecording({ touches: [touch(150)] })
  assert.equal(page.data.phase, 'recording')
  page.moveHoldRecording({ changedTouches: [touch(100)] })
  assert.equal(page.data.holdCancel, true)
  page.moveHoldRecording({ changedTouches: [touch(240)] })
  assert.equal(page.data.holdCancel, false)
  page.releaseHoldRecording({ changedTouches: [touch(100)] })
  assert.equal(page.data.phase, 'idle')
  assert.equal(calls.some(call => call.name === 'uploadFile'), false)

  await page.startHoldRecording({ touches: [touch(150)] })
  page.releaseHoldRecording({ changedTouches: [touch(240)] })
  await page._submission
  assert.equal(calls.filter(call => call.name === 'uploadFile').length, 1)
  assert.equal(page.data.success, true)
})

test('录音尚未开始时松手，等待中的录音会被丢弃', async t => {
  const { loadPage, calls, recorder, emit } = fixture(t, { wx: { createSelectorQuery: () => micSelector(onRect => onRect({ left: 120 })) } })
  const page = loadPage('task', { id: '1' })
  await page.loadTask()
  const touch = { identifier: 1, clientX: 150 }
  const preparing = page.startHoldRecording({ touches: [touch] })
  page.releaseHoldRecording({ changedTouches: [touch] })
  await preparing
  assert.equal(page.data.phase, 'idle')
  assert.equal(calls.some(call => call.name === 'record.start'), false)

  recorder.start = () => {}
  await page.startHoldRecording({ touches: [touch] })
  page.releaseHoldRecording({ changedTouches: [touch] })
  assert.equal(page.data.phase, 'preparing')
  emit('Start')
  assert.equal(page.data.phase, 'idle')
  assert.equal(calls.some(call => call.name === 'uploadFile'), false)
})

test('长按录音达到时限后仍等待手势结束', async t => {
  const { loadPage, calls, emit } = fixture(t, { wx: { createSelectorQuery: () => micSelector(onRect => onRect({ left: 120 })) } })
  const page = loadPage('task', { id: '1' })
  await page.loadTask()
  const touch = { identifier: 1, clientX: 150 }
  await page.startHoldRecording({ touches: [touch] })
  emit('Stop', { tempFilePath: 'wxfile://recording.mp3', duration: 60000 })
  assert.equal(calls.some(call => call.name === 'uploadFile'), false)
  page.releaseHoldRecording({ changedTouches: [touch] })
  await page._submission
  assert.equal(calls.filter(call => call.name === 'record.stop').length, 0)
  assert.equal(calls.filter(call => call.name === 'uploadFile').length, 1)
})

test('发布校验在字段旁提示并展开定位错误项，修改对应值后清除提示', async t => {
  const { loadPage, calls } = fixture(t)
  const page = loadPage('create')
  await page.choosePlace()
  page.onSpellInput({ detail: { value: '芝麻开门' } })
  page.onRadiusInput({ detail: { value: '0' } })
  await page.publish()
  assert.equal(page.data.invalidField, 'radius')
  assert.match(page.data.fieldErrors.radius, /正整数/)
  assert.equal(calls.at(-1).options.selector, '#field-radius')
  page.onTitleInput({ detail: { value: '任务标题' } })
  assert.ok(page.data.fieldErrors.radius)
  page.onRadiusInput({ detail: { value: '10' } })
  assert.equal(page.data.invalidField, '')
  assert.equal(page.data.fieldErrors.radius, undefined)
  page.onDeadlineSwitch({ detail: { value: true } })
  await page.publish()
  assert.equal(page.data.invalidField, 'deadline')
  assert.equal(page.data.showDeadline, true)
  assert.equal(calls.at(-1).options.selector, '#field-deadline')
  assert.equal(calls.some(call => call.name === 'request' && call.options.method === 'POST' && call.options.url.endsWith('/tasks')), false)
})

test('服务端字段校验错误对应到发布表单字段', async t => {
  const { loadPage, wx } = fixture(t)
  const page = loadPage('create')
  await page.choosePlace()
  page.onSpellInput({ detail: { value: '！！！' } })
  const request = wx.request
  wx.request = options => options.method === 'POST' && options.url.endsWith('/tasks')
    ? options.success({ statusCode: 422, data: { detail: [{ loc: ['body', 'spell'], type: 'value_error', msg: '咒语需要包含可朗读的文字' }] } })
    : request(options)
  await page.publish()
  assert.equal(page.data.invalidField, 'spell')
  assert.equal(page.data.fieldErrors.spell, '咒语需要包含可朗读的文字')
  assert.equal(page.data.spell, '！！！')
})

test('任务表单发生实际修改时开启原生离开确认，恢复原值或保存后关闭', async t => {
  const { loadPage, calls } = fixture(t)
  const page = loadPage('create')
  page.toggleDeadline()
  assert.equal(calls.some(call => call.name === 'enableAlertBeforeUnload'), false)
  page.onTitleInput({ detail: { value: '新任务' } })
  assert.equal(calls.at(-1).name, 'enableAlertBeforeUnload')
  page.onTitleInput({ detail: { value: '' } })
  assert.equal(calls.at(-1).name, 'disableAlertBeforeUnload')
  await page.choosePlace()
  page.onSpellInput({ detail: { value: '芝麻开门' } })
  await page.publish()
  const disabled = calls.findLastIndex(call => call.name === 'disableAlertBeforeUnload')
  const redirected = calls.findIndex(call => call.name === 'redirectTo')
  assert.ok(disabled < redirected)
})

test('接收者选择页回传修改后，回到发布页再更新原生离开提醒', async t => {
  const { loadPage, calls } = fixture(t)
  const page = loadPage('create')
  page.onHide()
  page.updateForm({ recipients: [{ id: 2 }] })
  assert.equal(calls.some(call => call.name === 'enableAlertBeforeUnload'), false)
  await page.onShow()
  assert.equal(calls.filter(call => call.name === 'enableAlertBeforeUnload').length, 1)
})

test('资料页昵称修改启用原生离开提醒，保存或恢复原值后清除提醒', async t => {
  const { loadPage, calls } = fixture(t)
  const page = loadPage('profile-edit')
  await page.loadProfile()
  page.onNicknameInput({ detail: { value: '编辑中的昵称' } })
  assert.equal(page.hasNicknameChanges(), true)
  assert.equal(calls.at(-1).name, 'enableAlertBeforeUnload')
  page.onNicknameInput({ detail: { value: '甲' } })
  assert.equal(page.hasNicknameChanges(), false)
  assert.equal(calls.at(-1).name, 'disableAlertBeforeUnload')
  page.onNicknameInput({ detail: { value: '新昵称' } })
  await page.saveNickname()
  assert.equal(page.hasNicknameChanges(), false)
  assert.ok(calls.some(call => call.name === 'disableAlertBeforeUnload'))
})

test('编辑任务回填维持无修改状态，保存失败继续保留离开提醒', async t => {
  const { loadPage, wx, calls } = fixture(t)
  const page = loadPage('create', { id: '1' })
  await page._initialLoad
  assert.equal(calls.some(call => call.name === 'enableAlertBeforeUnload'), false)
  page.onSpellInput({ detail: { value: '一路顺风' } })
  const request = wx.request
  wx.request = options => options.method === 'PATCH'
    ? options.fail({ errMsg: '网络中断' }) : request(options)
  await page.publish()
  assert.equal(page.data.spell, '一路顺风')
  assert.equal(page._hasChanges, true)
  assert.equal(calls.some(call => call.name === 'disableAlertBeforeUnload'), false)
  page.onSpellInput({ detail: { value: '芝麻开门' } })
  assert.equal(page._hasChanges, false)
  assert.equal(calls.at(-1).name, 'disableAlertBeforeUnload')
})

test('切换参与方式时清除已不适用的字段错误', async t => {
  const { loadPage } = fixture(t)
  const page = loadPage('create')
  await page.choosePlace()
  page.onSpellInput({ detail: { value: '芝麻开门' } })
  page.onVisibility({ detail: { value: 'directed' } })
  await page.publish()
  assert.equal(page.data.invalidField, 'recipients')
  page.onVisibility({ detail: { value: 'public' } })
  assert.equal(page.data.invalidField, '')
  assert.equal(page.data.fieldErrors.recipients, undefined)
})

test('旧版422字段错误转成单条中文提示并保留HTTP状态', async t => {
  const detail = ['title', 'participant_limit', 'visibility', 'recipient_ids', 'allow_repeat'].map(field => ({
    type: 'extra_forbidden', loc: ['body', field], msg: 'Extra inputs are not permitted' }))
  const { api } = fixture(t, { wx: { request: options => options.success({ statusCode: 422, data: { detail } }) } })
  await assert.rejects(api.request('/me'), error => error.statusCode === 422 && error.code === 'UPGRADE_REQUIRED'
    && /服务器版本较旧/.test(error.message) && !/Extra inputs/.test(error.message))
})

test('旧服务拒绝任务标题时提示升级并保留合法的中英文输入', async t => {
  const { loadPage, wx, calls } = fixture(t)
  const request = wx.request
  wx.request = options => options.method === 'POST' && options.url.endsWith('/api/tasks')
    ? options.success({ statusCode: 422, data: { detail: [
      { type: 'extra_forbidden', loc: ['body', 'title'], msg: 'Extra inputs are not permitted' }
    ] } }) : request(options)
  const page = loadPage('create')
  await page.choosePlace()
  page.onTitleInput({ detail: { value: '点击输入文本' } })
  page.onSpellInput({ detail: { value: '试试英文hello' } })
  await page.publish()
  assert.match(page.data.error, /服务器版本较旧/)
  assert.doesNotMatch(page.data.error, /输入参数有误/)
  assert.equal(page.data.title, '点击输入文本')
  assert.equal(page.data.spell, '试试英文hello')
  assert.equal(page.data.publishing, false)
  assert.equal(calls.some(call => call.name === 'redirectTo'), false)
})

test('打卡半径直接显示输入与滑块，截止时间支持展开', t => {
  const { loadPage } = fixture(t)
  const page = loadPage('create')
  const markup = fs.readFileSync(path.join(__dirname, '../pages/create/index.wxml'), 'utf8')
  const style = fs.readFileSync(path.join(__dirname, '../pages/create/index.wxss'), 'utf8')
  for (const [handler, state] of [['toggleDeadline', 'showDeadline']]) {
    assert.equal(page.data[state], false)
    page[handler]()
    assert.equal(page.data[state], true)
    page[handler]()
    assert.equal(page.data[state], false)
    assert.ok(markup.includes('class="chevron {{' + state + " ? 'chevron-expanded' : ''}}\""))
  }
  assert.doesNotMatch(markup, /showRadius|toggleRadius/)
  assert.equal((markup.match(/>打卡半径</g) || []).length, 1)
  assert.match(markup, /<view id="field-radius">/)
  assert.match(markup, /<slider[^>]*bindchange="onRadiusSlide"/)
  assert.match(style, /\.disclosure-value \.chevron\s*\{[^}]*display: inline-block;/)
  assert.match(style, /\.disclosure-value \.chevron-expanded\s*\{[^}]*transform: rotate\(90deg\);/)
})

test('服务升级后可重试，缺少定向能力仍不得向后端提交', async t => {
  const { api, wx, loadPage, calls } = fixture(t)
  let capabilities = []
  const original = wx.request
  wx.request = options => options.url.endsWith('/api/health') ? options.success({ statusCode: 200,
    data: { ok: true, protocols: [1, 2], capabilities } }) : original(options)
  const page = loadPage('create')
  await page.onShow()
  assert.equal(page.data.serviceReady, false)
  capabilities = ['task_management']
  await page.checkService()
  assert.equal(page.data.serviceReady, true)
  assert.equal(page.data.error, '')
  await assert.rejects(api.request('/tasks', { method: 'POST', data: { visibility: 'directed' } }), /服务器版本较旧/)
  assert.equal(calls.some(call => call.name === 'request' && call.options.method === 'POST'), false)
})

test('排行榜拒绝旧口径和错误score，不将失败转换为空榜', async t => {
  for (const change of [{ metric: undefined }, { metric: 'checkins' }, { score: 3 }]) {
    const { wx, loadPage } = fixture(t)
    const original = wx.request
    const row = { id: 1, rank: 1, completed_task_count: 1, checkin_count: 3, score: 1, ...('score' in change ? change : {}) }
    const result = { players: [row], my_rank: row, total_count: 1, limit: 10, metric: 'completed_tasks', ...('metric' in change ? change : {}) }
    wx.request = options => options.url.includes('/api/rankings') ? options.success({ statusCode: 200, data: result }) : original(options)
    const page = loadPage('rankings')
    await page.onShow()
    assert.match(page.data.error, /统计口径/)
    assert.equal(page.data.players.length, 0)
  }
})

test('集成地址限开发版本并隔离玩家与待确认记录存储', t => {
  const local = 'http://127.0.0.1:18183'
  for (const envVersion of ['develop', 'trial', 'release']) {
    const { api, storage } = fixture(t, { wx: {
      getAccountInfoSync: () => ({ miniProgram: { envVersion } }),
      getStorageSync: key => key === 'game.integrationServiceUrl' ? local : undefined
    } })
    assert.equal(api.SERVICE_URL, envVersion === 'develop' ? local : 'https://direct-v2.haarry.top:28443')
    api.savePlayer({ id: 1, token: 'local-test' })
    assert.equal(storage.has('game.player@' + api.SERVICE_URL), true)
  }
  const { api } = fixture(t, { wx: { getAccountInfoSync: () => ({ miniProgram: { envVersion: 'develop' } }),
    getStorageSync: () => 'http://untrusted.example' } })
  assert.equal(api.SERVICE_URL, 'https://direct-v2.haarry.top:28443')
})

test('旧服务阻止V2任务提交，公开与定向均保留完整配置', async t => {
  for (const visibility of ['public', 'directed']) {
    const { wx, loadPage, calls } = fixture(t)
    const original = wx.request
    wx.request = options => options.url.endsWith('/api/health')
      ? options.success({ statusCode: 200, data: { ok: true, completion_rule: 'success_limit' } }) : original(options)
    const page = loadPage('create')
    page.setData({ place: { name: '地点', address: '', latitude: 0, longitude: 0 }, spell: '芝麻开门', visibility,
      recipients: visibility === 'directed' ? [{ id: 2, nickname: '好友' }] : [] })
    await page.onShow()
    await page.publish()
    assert.equal(calls.filter(call => call.name === 'request' && call.options.method === 'POST' && call.options.url.endsWith('/tasks')).length, 0)
    assert.match(page.data.error, /服务器版本较旧/)
    assert.equal(page.data.serviceReady, false)
    assert.equal(page.data.visibility, visibility)
  }
})

test('能力探测匿名合并并发请求并复用本机缓存，失败或新能力重新读取', async t => {
  const { api, wx } = fixture(t)
  let pending
  let count = 0
  wx.request = options => { count += 1; pending = options }
  const first = api.requireCapabilities(['task_management'])
  const second = api.requireCapabilities(['rankings'])
  assert.equal(count, 1)
  assert.equal(pending.header.Authorization, undefined)
  pending.fail({ errMsg: 'request:fail timeout' })
  await assert.rejects(Promise.all([first, second]), /无法确认服务器版本/)
  const retry = api.requireCapabilities(['task_management', 'rankings'])
  assert.equal(count, 2)
  pending.success({ statusCode: 200, data: { ok: true, protocols: [1, 2], capabilities: ['task_management', 'rankings'] } })
  await retry
  await api.requireCapabilities(['rankings'])
  assert.equal(count, 2)
})

function fixture(t, overrides = {}) {
  // overrides 注入任务数据或延迟的微信回调，便于复现乱序响应、退出和中断场景。
  const calls = []
  const storage = new Map()
  const timers = new Set()
  const listeners = new Map(['Start', 'Stop', 'Error', 'InterruptionBegin', 'Pause'].map(name => [name, new Set()]))
  const emit = (name, value) => { for (const callback of listeners.get(name)) callback(value) }
  const recorder = {
    start(options) { calls.push({ name: 'record.start', options }); emit('Start') },
    stop() { calls.push({ name: 'record.stop' }); emit('Stop', { tempFilePath: 'wxfile://recording.mp3', duration: 2000 }) }
  }
  for (const name of listeners.keys()) recorder['on' + name] = callback => listeners.get(name).add(callback)
  let task = { id: 1, creator_id: 1, creator_name: '甲', place_name: '测试地点', address: '测试地址',
    latitude: 0, longitude: 0, spell: '芝麻开门', status: 'open', version: 1,
    radius: 10, max_success_count: 1, success_count: 0, my_checkin_at: null, deadline: null,
    created_at: '2026-01-01T00:00:00Z', ...overrides.task }
  const player = { id: 1, nickname: '甲', token: 'test-player-token', identity_mode: 'wechat' }
  const invoke = (name, data) => options => { calls.push({ name, options }); options.success(data) }
  const wx = {
    getDeviceInfo: () => ({ platform: 'ios' }),
    getRecorderManager: () => recorder,
    getStorageSync: key => storage.get(key),
    setStorageSync: (key, value) => storage.set(key, value),
    removeStorageSync: key => storage.delete(key),
    requirePrivacyAuthorize: invoke('privacy', {}),
    getSetting: invoke('getSetting', { authSetting: { 'scope.userLocation': true, 'scope.record': true } }),
    authorize: invoke('authorize', {}),
    login: invoke('login', { code: 'wechat-test-code' }),
    getLocation: invoke('getLocation', { latitude: 0, longitude: 0, accuracy: 5 }),
    createMapContext: (id, page) => ({ moveToLocation: options => calls.push({ name: 'moveToLocation', id, page, options }) }),
    chooseLocation: invoke('chooseLocation', { latitude: 0, longitude: 0, name: '测试地点', address: '测试地址' }),
    getFileSystemManager: () => ({ stat: invoke('stat', { stats: { isFile: () => true, size: 1000 } }) }),
    request(options) {
      calls.push({ name: 'request', options })
      const route = options.url.split('/api')[1].split('?')[0]
      if (route === '/health') {
        options.success({ statusCode: 200, data: { ok: true, protocols: [1, 2],
          capabilities: ['task_management', 'directed_tasks', 'repeat_checkins', 'idempotency', 'rankings'] } })
        return
      }
      if (route === '/tasks/' + task.id && options.method === 'PATCH') {
        task = { ...task, ...options.data, version: task.version + 1 }
        options.success({ statusCode: 200, data: task })
        return
      }
      const data = route === '/login' ? player : route === '/me'
        ? (options.method === 'PATCH' ? { id: player.id, nickname: options.data.nickname }
          : { ...player, published_count: 1, completed_count: 0, records: [] })
        : route === '/tasks' ? (options.method === 'POST' ? task : { tasks: overrides.tasks
          ? overrides.tasks.map(value => ({ ...task, ...value })) : [task] })
          : { task, records: [] }
      options.success({ statusCode: 200, data })
    },
    uploadFile(options) {
      calls.push({ name: 'uploadFile', options })
      if (options.url.endsWith('/me/avatar')) {
        const result = { id: player.id, avatar_url: '/api/players/' + player.id + '/avatar?version=1' }
        player.avatar_url = result.avatar_url
        options.success({ statusCode: 200, data: JSON.stringify(result) })
        return
      }
      task = { ...task, success_count: task.success_count + 1, my_checkin_at: '2026-01-01T00:00:00Z' }
      task.status = task.success_count >= task.max_success_count ? 'completed' : 'open'
      options.success({ statusCode: 200, data: JSON.stringify({ task, record: { id: 1, created_at: '2026-01-01T00:00:00Z' },
        records: [{ id: 1, task_id: task.id, nickname: '甲', spell: task.spell, created_at: '2026-01-01T00:00:00Z' }] }) })
    },
    navigateTo: options => calls.push({ name: 'navigateTo', options }),
    navigateBack: () => calls.push({ name: 'navigateBack' }),
    setNavigationBarTitle: options => calls.push({ name: 'setNavigationBarTitle', options }),
    setNavigationBarColor: options => calls.push({ name: 'setNavigationBarColor', options }),
    setTabBarStyle: options => calls.push({ name: 'setTabBarStyle', options }),
    redirectTo: options => calls.push({ name: 'redirectTo', options }),
    switchTab: options => calls.push({ name: 'switchTab', options }),
    openLocation: options => calls.push({ name: 'openLocation', options }),
    enableAlertBeforeUnload: options => calls.push({ name: 'enableAlertBeforeUnload', options }),
    disableAlertBeforeUnload: () => calls.push({ name: 'disableAlertBeforeUnload' }),
    pageScrollTo: options => calls.push({ name: 'pageScrollTo', options }),
    showModal: invoke('showModal', { confirm: true }),
    showToast: options => calls.push({ name: 'showToast', options }),
    stopPullDownRefresh() { calls.push({ name: 'stopPullDownRefresh' }) },
    ...overrides.wx
  }
  const cache = new Map()
  function loadModule(filename) {
    // 同一 fixture 共享模块缓存，模拟小程序中 api.js 与录音管理器的单例行为。
    filename = path.resolve(__dirname, filename)
    if (cache.has(filename)) return cache.get(filename)
    const module = { exports: {} }
    cache.set(filename, module.exports)
    vm.runInNewContext(fs.readFileSync(filename, 'utf8'), { module, exports: module.exports, wx, Date: overrides.Date || Date,
      require: name => name === 'pinyin-pro' ? { pinyin: nickname => nickname }
        : loadModule(path.resolve(path.dirname(filename), name + '.js')) }, { filename })
    cache.set(filename, module.exports)
    return module.exports
  }
  const api = loadModule('../utils/api.js')
  const recording = loadModule('../utils/recorder.js')
  const presentation = loadModule('../utils/presentation.js')
  const theme = loadModule('../utils/theme.js')
  const pages = []
  function loadPage(name, options = {}) {
    // 接收 Page 定义并提供最小 setData，实现页面代码与微信运行时的隔离。
    const filename = path.resolve(__dirname, '../pages/' + name + '/index.js')
    let definition = cache.get(filename)
    if (!definition) {
      vm.runInNewContext(fs.readFileSync(filename, 'utf8'), { wx, Date: overrides.Date || Date,
        Page: value => { definition = value },
        require: name => loadModule(path.resolve(path.dirname(filename), name + '.js')),
        setInterval: (callback, interval) => {
          callback.interval = interval
          timers.add(callback)
          return callback
        },
        clearInterval: callback => timers.delete(callback)
      }, { filename })
      cache.set(filename, definition)
    }
    const page = { ...definition, data: JSON.parse(JSON.stringify(definition.data || {})),
      getOpenerEventChannel: () => overrides.channel,
      setData(value, callback) {
        assert.ok(!this._destroyed, '卸载后不应更新页面')
        Object.assign(this.data, value)
        if (callback) callback()
      } }
    if (page.onLoad) page.onLoad(options)
    pages.push(page)
    return page
  }
  // 每项测试结束调用页面卸载，及时释放计时器，避免影响后续测试。
  t.after(() => { for (const page of pages) if (page.onUnload && !page._destroyed) page.onUnload() })
  return { wx, calls, storage, api, recording, presentation, theme, loadPage, recorder, emit, timers, listeners }
}

test('原生页面路由与tabBar完整', t => {
  const app = JSON.parse(fs.readFileSync(path.join(__dirname, '../app.json'), 'utf8'))
  assert.equal(app.tabBar.list.length, 3)
  for (const route of app.pages) {
    assert.ok(fs.existsSync(path.join(__dirname, '..', route + '.js')))
    const markup = fs.readFileSync(path.join(__dirname, '..', route + '.wxml'), 'utf8')
    assert.doesNotMatch(markup, /<(web-view|canvas)\b/)
    if (!['pages/recipients/index', 'pages/index/index', 'pages/tasks/index'].includes(route)) assert.doesNotMatch(markup, /<checkbox\b/)
  }
})

test('任务发布时间与排行榜失败展示有明确语义', async t => {
  const tasks = fs.readFileSync(path.join(__dirname, '../pages/tasks/index.wxml'), 'utf8')
  assert.match(tasks, /发布于 \{\{item.timeText\}\}/)
  const ranking = fs.readFileSync(path.join(__dirname, '../pages/rankings/index.wxml'), 'utf8')
  assert.doesNotMatch(ranking, /ranking-header/)
  assert.equal(ranking.includes('{{totalCount}} 人上榜'), false)
  const { wx, loadPage } = fixture(t)
  const request = wx.request
  wx.request = options => options.url.includes('/api/rankings')
    ? options.success({ statusCode: 404, data: { detail: 'Not Found' } }) : request(options)
  const page = loadPage('rankings')
  await page.onShow()
  assert.match(page.data.error, /排行服务尚未更新/)
})

test('排行入口、当前玩家排名和头像使用服务端统计', async t => {
  const { loadPage, wx, calls } = fixture(t)
  loadPage('profile').openRankings()
  assert.equal(calls.at(-1).options.url, '/pages/rankings/index')
  const request = wx.request
  wx.request = options => options.url.includes('/api/rankings') ? options.success({ statusCode: 200, data: {
    players: [{ id: 2, nickname: '朋友', rank: 1, completed_count: 5, completed_task_count: 4, checkin_count: 5, score: 4, avatar_url: '/api/players/2/avatar?version=2' }],
    my_rank: { id: 1, nickname: '甲', rank: 55, completed_count: 1, completed_task_count: 1, checkin_count: 1, score: 1, avatar_url: '' }, total_count: 55, limit: 10, metric: 'completed_tasks'
  } }) : request(options)
  const page = loadPage('rankings')
  await page.onShow()
  assert.equal(page.data.players[0].completed_count, 5)
  assert.ok(page.data.players[0].avatarSrc.endsWith('/api/players/2/avatar?version=2'))
  assert.equal(page.data.myRank.rank, 55)
  assert.equal(page.data.totalCount, 55)
  assert.equal(page.data.playerId, 1)
})

test('排行离开页面后失效旧响应，重返页面读取新结果', async t => {
  let pending
  const { loadPage, wx } = fixture(t)
  const request = wx.request
  wx.request = options => options.url.includes('/api/rankings') ? (pending = options) : request(options)
  const page = loadPage('rankings')
  const first = page.onShow()
  await new Promise(done => setImmediate(done))
  page.onHide()
  pending.success({ statusCode: 200, data: { players: [{ id: 2 }], my_rank: { rank: 1 }, total_count: 1, limit: 10 } })
  await first
  assert.equal(page.data.players.length, 0)
  assert.equal(page.data.myRank, null)
  const second = page.onShow()
  await new Promise(done => setImmediate(done))
  pending.success({ statusCode: 200, data: { players: [], my_rank: null, total_count: 0, limit: 10, metric: 'completed_tasks' } })
  await second
  assert.equal(page.data.totalCount, 0)
  assert.equal(page.data.loading, false)
})

test('排行失败可重试，旧刷新不能覆盖新统计', async t => {
  const pending = []
  const { loadPage, wx } = fixture(t)
  const request = wx.request
  wx.request = options => options.url.includes('/api/rankings') ? pending.push(options) : request(options)
  const page = loadPage('rankings')
  const failed = page.onShow()
  await new Promise(done => setImmediate(done))
  pending[0].fail({ errMsg: 'request:fail network' })
  await failed
  assert.ok(page.data.error)
  assert.equal(page.data.loading, false)
  const old = page.loadRankings()
  await new Promise(done => setImmediate(done))
  const current = page.onPullDownRefresh()
  await new Promise(done => setImmediate(done))
  pending[2].success({ statusCode: 200, data: { players: [], my_rank: null, total_count: 3, limit: 10, metric: 'completed_tasks' } })
  await current
  pending[1].success({ statusCode: 200, data: { players: [], my_rank: null, total_count: 1, limit: 10 } })
  await old
  assert.equal(page.data.totalCount, 3)
  assert.equal(page.data.error, '')
})

test('使用微信原生登录，同一运行周期并行请求复用登录结果', async t => {
  const { api, calls } = fixture(t)
  const [first, second] = await Promise.all([api.ensurePlayer(), api.ensurePlayer()])
  assert.equal(first.id, second.id)
  await api.ensurePlayer()
  assert.equal(calls.filter(call => call.name === 'login').length, 1)
  const logins = calls.filter(call => call.name === 'request' && call.options.url.endsWith('/login'))
  assert.equal(logins.length, 1)
  assert.equal(logins[0].options.data.code, 'wechat-test-code')
  assert.equal(first.identity_mode, 'wechat')
})

test('会话失效保留具体错误并清除本机身份', async t => {
  const { api, storage } = fixture(t, { wx: { request: options => options.success({ statusCode: 401, data: { detail: '身份失效' } }) } })
  storage.set('game.player@' + api.SERVICE_URL, { id: 1, token: 'expired' })
  await assert.rejects(api.request('/me'), /身份失效/)
  assert.equal(api.player(), null)
})

for (const operation of ['request', 'upload', 'uploadAvatar']) {
  test(operation + ' 的旧会话响应保留新登录身份，当前会话失效时清除身份', async t => {
    const pending = []
    let logins = 0
    const { api } = fixture(t, { wx: {
      request(options) {
        if (options.url.endsWith('/login')) options.success({ statusCode: 200,
          data: { id: 1, token: 'token-' + ++logins, nickname: '当前昵称', identity_mode: 'wechat' } })
        else if (options.url.endsWith('/health')) options.success({ statusCode: 200, data: { ok: true, protocols: [2], capabilities: ['idempotency'] } })
        else pending.push(options)
      },
      uploadFile: options => pending.push(options)
    } })
    const run = () => operation === 'request' ? api.request('/me')
      : operation === 'upload' ? api.upload(1, 'wxfile://audio', { latitude: 0, longitude: 0, accuracy: 5 }, 1)
        : api.uploadAvatar('wxfile://avatar')
    const reject = options => options.success({ statusCode: 401, data: { detail: '身份失效' } })
    await api.ensurePlayer()
    const first = api.request('/me')
    const delayed = run()
    await new Promise(setImmediate)
    assert.equal(pending[1].header.Authorization, 'Bearer token-1')
    reject(pending[0])
    await assert.rejects(first, /身份失效/)
    await api.ensurePlayer()
    assert.equal(api.player().token, 'token-2')
    reject(pending[1])
    await assert.rejects(delayed, /身份失效/)
    assert.equal(api.player().token, 'token-2')
    const current = run()
    await new Promise(setImmediate)
    assert.equal(pending[2].header.Authorization, 'Bearer token-2')
    reject(pending[2])
    await assert.rejects(current, /身份失效/)
    assert.equal(api.player(), null)
  })
}

for (const operation of ['uploadAvatar', 'updatePlayerProfile']) {
  for (const renew of [false, true]) {
    test(operation + ' 延迟成功保留' + (renew ? '新登录资料' : '会话清空状态并允许重新登录'), async t => {
      const pending = []
      let logins = 0
      const { api } = fixture(t, { wx: {
        request(options) {
          if (options.url.endsWith('/login')) options.success({ statusCode: 200,
            data: { id: 1, token: 'token-' + ++logins, nickname: '当前昵称', identity_mode: 'wechat', avatar_url: '/current' } })
          else pending.push(options)
        },
        uploadFile: options => pending.push(options)
      } })
      await api.ensurePlayer()
      const delayed = operation === 'uploadAvatar' ? api.uploadAvatar('wxfile://avatar')
        : api.updatePlayerProfile({ nickname: '旧昵称' })
      const expired = api.request('/me')
      pending[1].success({ statusCode: 401, data: { detail: '身份失效' } })
      await assert.rejects(expired, /身份失效/)
      assert.equal(api.player(), null)
      if (renew) await api.ensurePlayer()
      pending[0].success({ statusCode: 200, data: { nickname: '旧昵称', avatar_url: '/old' } })
      await delayed
      if (renew) {
        assert.equal(api.player().token, 'token-2')
        assert.equal(api.player().nickname, '当前昵称')
        assert.equal(api.player().avatar_url, '/current')
      } else {
        assert.equal(api.player(), null)
        const current = await api.ensurePlayer()
        assert.equal(current.id, 1)
        assert.equal(current.token, 'token-2')
      }
      assert.equal(logins, 2)
    })
  }
}

test('微信登录失败保留已有会话缓存', async t => {
  const { api, storage } = fixture(t, { wx: {
    request: options => options.success({ statusCode: 401, data: { detail: '登录凭证失效' } })
  } })
  storage.set('game.player@' + api.SERVICE_URL, { id: 1, token: 'existing-token' })
  await assert.rejects(api.ensurePlayer(), /登录凭证失效/)
  assert.equal(api.player().token, 'existing-token')
})

test('旧请求的401不会清除重新登录后保存的新会话', async t => {
  let pending
  const { api } = fixture(t, { wx: { request: options => { pending = options } } })
  api.savePlayer({ id: 1, token: 'expired' })
  const request = api.request('/me')
  api.savePlayer({ id: 1, token: 'renewed' })
  pending.success({ statusCode: 401, data: { detail: '旧会话失效' } })
  await assert.rejects(request, /旧会话失效/)
  assert.equal(api.player().token, 'renewed')
})

test('401返回非JSON时仍清除对应会话，重新登录可以恢复', async t => {
  const { api, wx } = fixture(t)
  await api.ensurePlayer()
  const request = wx.request
  wx.request = options => options.success({ statusCode: 401, data: '<html>unauthorized</html>' })
  await assert.rejects(api.request('/me'))
  assert.equal(api.player(), null)
  wx.request = request
  assert.equal((await api.ensurePlayer()).id, 1)
})

test('登录的异常成功响应不得写入本机会话', async t => {
  for (const data of [null, [], {}, { id: 1, token: '', nickname: '甲', identity_mode: 'wechat' },
    { id: '1', token: 'token', nickname: '甲', identity_mode: 'wechat' }]) {
    const { api } = fixture(t, { wx: { request: options => options.success({ statusCode: 200, data }) } })
    await assert.rejects(api.ensurePlayer(), /服务|登录/)
    assert.equal(api.player(), null)
  }
})

test('异常HTTP响应体仍保留状态码供页面恢复和清理资料', async t => {
  for (const statusCode of [401, 409, 503]) {
    for (const data of ['<html>gateway error</html>', null, [], { detail: [null, {}, 42] }]) {
      const { api } = fixture(t, { wx: { request: options => options.success({ statusCode, data }) } })
      api.savePlayer({ id: 1, token: 'test-session' })
      await assert.rejects(api.request('/me'), error => error.statusCode === statusCode)
      if (statusCode === 401) assert.equal(api.player(), null)
    }
  }
})

test('地图读取公开任务，保留地图预览与默认图钉', async t => {
  const { loadPage, calls } = fixture(t)
  const page = loadPage('index')
  await page.loadTasks()
  assert.equal(page.data.hasCenter, true)
  assert.equal(page.data.markers[0].id, 1)
  assert.equal(page.data.markers[0].iconPath, undefined)
  assert.equal(calls.some(call => call.name === 'getLocation' || call.name === 'record.start'), false)
  page.openTask()
  assert.equal(calls.at(-1).options.url, '/pages/task/index?id=1')
})

test('发布使用原生选点，仅提交地点和咒语', async t => {
  const { loadPage, calls } = fixture(t)
  const page = loadPage('create')
  await page.choosePlace()
  page.onSpellInput({ detail: { value: ' 芝麻开门 ' } })
  await page.publish()
  const publish = calls.find(call => call.name === 'request' && call.options.method === 'POST' && call.options.url.endsWith('/tasks'))
  assert.equal(publish.options.data.spell, '芝麻开门')
  assert.equal(publish.options.data.latitude, 0)
  assert.equal(publish.options.data.assignee_id, undefined)
  assert.equal(calls.at(-1).name, 'redirectTo')
})

for (const editing of [false, true]) {
  test((editing ? '编辑' : '发布') + '在后台完成后返回页面处理成功结果并阻止重复提交', async t => {
    const { loadPage, api, calls, wx } = fixture(t)
    await api.ensurePlayer()
    const page = loadPage('create', editing ? { id: '1' } : {})
    if (editing) await page._initialLoad
    else {
      await page.choosePlace()
      page.onSpellInput({ detail: { value: '芝麻开门' } })
    }
    const request = wx.request
    let pending
    let writes = 0
    wx.request = options => {
      if (options.method === (editing ? 'PATCH' : 'POST')) { pending = options; writes += 1 }
      else request(options)
    }
    const publishing = page.publish()
    await new Promise(resolve => setImmediate(resolve))
    page.onHide()
    pending.success({ statusCode: 200, data: { id: 1 } })
    await publishing
    const navigation = editing ? 'navigateBack' : 'redirectTo'
    assert.equal(calls.filter(call => call.name === navigation).length, 0)
    await page.publish()
    assert.equal(writes, 1)
    page.onShow()
    assert.equal(calls.filter(call => call.name === navigation).length, 1)
    if (editing) assert.equal(calls.find(call => call.name === 'showToast').options.title, '已保存')
    else assert.equal(calls.find(call => call.name === navigation).options.url, '/pages/task/index?id=1')
    page.onShow()
    await page.publish()
    assert.equal(calls.filter(call => call.name === navigation).length, 1)
    assert.equal(writes, 1)
  })
}

for (const editing of [false, true]) {
  test((editing ? '编辑' : '发布') + '在后台收到失败响应后返回页面展示错误并执行对应重试', async t => {
    const { loadPage, api, calls, wx } = fixture(t)
    await api.ensurePlayer()
    const page = loadPage('create', editing ? { id: '1' } : {})
    if (editing) await page._initialLoad
    else {
      await page.choosePlace()
      page.onSpellInput({ detail: { value: '芝麻开门' } })
    }
    const request = wx.request
    let pending
    let writes = 0
    wx.request = options => {
      if (options.method === (editing ? 'PATCH' : 'POST')) { pending = options; writes += 1 }
      else request(options)
    }
    const publishing = page.publish()
    await new Promise(resolve => setImmediate(resolve))
    page.onHide()
    const detail = editing ? '任务已更新或结束' : '发布失败，请重试'
    pending.success({ statusCode: editing ? 409 : 500, data: { detail } })
    await publishing
    page.onShow()
    assert.equal(page.data.error, detail)
    assert.equal(page.data.publishing, false)
    assert.equal(page.data.loaded, !editing)
    assert.equal(calls.some(call => ['navigateBack', 'redirectTo'].includes(call.name)), false)
    if (editing) {
      await page.publish()
      assert.equal(writes, 1)
      await page.loadTask()
      assert.equal(page.data.loaded, true)
      assert.equal(page.data.error, '')
    }
    wx.request = request
    await page.publish()
    assert.equal(calls.some(call => call.name === (editing ? 'navigateBack' : 'redirectTo')), true)
  })
}

test('发布请求发出后卸载页面，失败响应结束处理', async t => {
  const { loadPage, calls, wx } = fixture(t)
  const page = loadPage('create')
  await page.choosePlace()
  page.onSpellInput({ detail: { value: '芝麻开门' } })
  const request = wx.request
  let pending
  wx.request = options => options.method === 'POST' && options.url.endsWith('/tasks')
    ? (pending = options) : request(options)
  const publishing = page.publish()
  await new Promise(resolve => setImmediate(resolve))
  page.onUnload()
  pending.success({ statusCode: 500, data: { detail: '发布失败，请重试' } })
  await publishing
  assert.equal(calls.some(call => call.name === 'redirectTo'), false)
})

test('发布请求发出后卸载页面，成功响应结束处理', async t => {
  const { loadPage, calls, wx } = fixture(t)
  const page = loadPage('create')
  await page.choosePlace()
  page.onSpellInput({ detail: { value: '芝麻开门' } })
  const request = wx.request
  let pending
  wx.request = options => options.method === 'POST' && options.url.endsWith('/tasks')
    ? (pending = options) : request(options)
  const publishing = page.publish()
  await new Promise(resolve => setImmediate(resolve))
  page.onUnload()
  pending.success({ statusCode: 200, data: { id: 1 } })
  await publishing
  assert.equal(calls.some(call => call.name === 'redirectTo'), false)
})

test('首页定位与任务刷新并行，完成后地图正常且解除加载', async t => {
  let pending
  const { loadPage } = fixture(t, { wx: { getLocation: options => { pending = options } } })
  const page = loadPage('index')
  const locating = page.locate()
  await new Promise(resolve => setImmediate(resolve))
  await page.loadTasks()
  pending.success({ latitude: 0, longitude: 0, accuracy: 5 })
  await locating
  assert.equal(page.data.locating, false)
  assert.equal(page.data.hasLocation, true)
  assert.equal(page.data.hasCenter, true)
})

for (const lifecycle of ['onHide', 'onUnload']) {
  test('选点授权期间' + (lifecycle === 'onHide' ? '隐藏' : '卸载') + '页面，授权完成后结束选点', async t => {
    let pending
    const { loadPage, calls } = fixture(t, { wx: { getSetting: options => { pending = options } } })
    const page = loadPage('create')
    const choosing = page.choosePlace()
    await new Promise(resolve => setImmediate(resolve))
    page[lifecycle]()
    pending.success({ authSetting: { 'scope.userLocation': true } })
    await choosing
    assert.equal(calls.some(call => call.name === 'chooseLocation'), false)
    assert.equal(page.data.place, null)
    if (lifecycle === 'onHide') assert.equal(page.data.choosing, false)
  })
}

test('原生选点打开后隐藏创建页，返回时保存选中地点', async t => {
  let pending
  const { loadPage } = fixture(t, { wx: { chooseLocation: options => { pending = options } } })
  const page = loadPage('create')
  const choosing = page.choosePlace()
  await new Promise(resolve => setImmediate(resolve))
  page.onHide()
  pending.success({ latitude: 0, longitude: 0, name: '返回地点', address: '返回地址' })
  await choosing
  page.onShow()
  assert.equal(page.data.place.name, '返回地点')
  assert.equal(page.data.choosing, false)
})

test('取消原生选点保留选定地点且无错误提示', async t => {
  const { loadPage, wx } = fixture(t)
  const page = loadPage('create')
  await page.choosePlace()
  wx.chooseLocation = options => options.fail({ errMsg: 'chooseLocation:fail cancel' })
  await page.choosePlace()
  assert.equal(page.data.place.name, '测试地点')
  assert.equal(page.data.error, '')
})

test('公开任务与我发布的使用同一真实任务列表', async t => {
  const { loadPage, api } = fixture(t, { task: { creator_id: 2 } })
  const page = loadPage('tasks')
  await page.loadTasks()
  assert.equal(page.data.tasks.length, 1)
  await api.ensurePlayer()
  await page.setMode({ currentTarget: { dataset: { mode: 'mine' } } })
  assert.equal(page.data.tasks.length, 0)
})

test('已结束的任务无法再次开始录音', async t => {
  const { loadPage, calls } = fixture(t, { task: { status: 'completed', success_count: 1 } })
  const page = loadPage('task', { id: '1' })
  await page.loadTask()
  await page.action()
  assert.equal(page.data.phase, 'completed')
  assert.equal(calls.some(call => call.name === 'record.start'), false)
})

test('未到达地点不启动录音或上传', async t => {
  const { loadPage, calls } = fixture(t, { wx: { getLocation: options => options.success({ latitude: 1, longitude: 0, accuracy: 5 }) } })
  const page = loadPage('task', { id: '1' })
  await page.loadTask()
  await page.action()
  assert.match(page.data.error, /尚未到达/)
  assert.equal(calls.some(call => call.name === 'record.start' || call.name === 'uploadFile'), false)
})

test('停止录音同步失败后保留归属并可再次停止提交', async t => {
  const { loadPage, recorder, timers } = fixture(t)
  const page = loadPage('task', { id: '1' })
  await page.loadTask()
  await page.action()
  const stop = recorder.stop
  recorder.stop = () => { throw new Error('stop failed') }
  await page.action()
  assert.equal(page.data.phase, 'recording')
  assert.match(page.data.error, /停止录音失败/)
  assert.equal(timers.size, 1)
  const next = loadPage('task', { id: '1' })
  await next.loadTask()
  await next.action()
  assert.match(next.data.error, /正在停止/)
  recorder.stop = stop
  await page.action()
  await page._submission
  assert.equal(page.data.phase, 'completed')
  assert.equal(timers.size, 0)
})

test('离页停止录音同步失败后完成卸载，返回页面可重试停止', async t => {
  const { loadPage, recorder, timers, calls } = fixture(t)
  const page = loadPage('task', { id: '1' })
  await page.loadTask()
  await page.action()
  const stop = recorder.stop
  recorder.stop = () => { throw new Error('stop failed') }
  page.onHide()
  assert.equal(timers.size, 0)
  page.onShow()
  await page.loadTask()
  assert.equal(page.data.phase, 'recording')
  assert.match(page.data.error, /停止录音失败/)
  recorder.stop = stop
  await page.action()
  assert.equal(page.data.phase, 'idle')
  assert.equal(calls.some(call => call.name === 'uploadFile'), false)
  await page.action()
  recorder.stop = () => { throw new Error('stop failed') }
  page.onUnload()
  assert.equal(page._destroyed, true)
  assert.equal(timers.size, 0)
  recorder.stop = stop
  recorder.stop()
})

test('完成位置与录音流程，上传音频并显示服务器成功结果', async t => {
  const { loadPage, calls } = fixture(t)
  const page = loadPage('task', { id: '1' })
  await page.loadTask()
  await page.action()
  assert.equal(page.data.phase, 'recording')
  await page.action()
  await page._submission
  const upload = calls.find(call => call.name === 'uploadFile')
  assert.equal(upload.options.name, 'file')
  assert.equal(upload.options.formData.accuracy, '5')
  assert.equal(upload.options.formData.version, '1')
  assert.equal(upload.options.formData.transcript, undefined)
  assert.equal(page.data.phase, 'completed')
  assert.equal(page.data.success, true)
  assert.equal(page.data.records[0].nickname, '甲')
  assert.equal(page.data.canEdit, false)
  assert.equal(calls.filter(call => call.name === 'request' && call.options.url.endsWith('/tasks/1')).length, 1)
  assert.equal(calls.filter(call => call.name === 'getLocation').length, 2)
})

test('录音中断后不提交打卡', async t => {
  const { loadPage, calls, emit, timers } = fixture(t)
  const page = loadPage('task', { id: '1' })
  await page.loadTask()
  await page.action()
  emit('InterruptionBegin')
  assert.equal(calls.some(call => call.name === 'uploadFile'), false)
  assert.equal(timers.size, 0)
})

test('定位判定与音频上传使用相同的有效精度', async t => {
  for (const [horizontalAccuracy, accuracy, expected] of [[30, 5, '30'], [Infinity, 5, '5'], [NaN, 5, '5'], [0, 5, '5']]) {
    await t.test(String(horizontalAccuracy), async t => {
      const { loadPage, calls } = fixture(t, { wx: {
        getLocation: options => options.success({ latitude: 0, longitude: 0, horizontalAccuracy, accuracy })
      } })
      const page = loadPage('task', { id: '1' })
      await page.loadTask()
      await page.action()
      assert.equal(page.data.phase, 'recording')
      await page.action()
      await page._submission
      assert.equal(calls.find(call => call.name === 'uploadFile').options.formData.accuracy, expected)
    })
  }
})

test('录音文件无效时无法提交', async t => {
  const { loadPage, calls, wx } = fixture(t)
  const page = loadPage('task', { id: '1' })
  await page.loadTask()
  await page.action()
  wx.getFileSystemManager = () => ({ stat: options => options.success({ stats: { isFile: () => true, size: 0 } }) })
  await page.action()
  await page._submission
  assert.match(page.data.error, /录音文件为空/)
  assert.equal(calls.some(call => call.name === 'uploadFile'), false)
})

test('返回详情等待刷新期间点击开始，加载完成后可以录音和结束打卡', async t => {
  const { loadPage, calls, wx } = fixture(t)
  const page = loadPage('task', { id: '1' })
  await page.loadTask()
  page.onHide()
  const request = wx.request
  let pending
  wx.request = options => { pending = options }
  page.onShow()
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(page.data.loading, true)
  await page.action()
  assert.equal(page.data.phase, 'idle')
  assert.equal(calls.some(call => call.name === 'record.start' || call.name === 'getLocation'), false)
  wx.request = request
  request(pending)
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(page.data.loading, false)
  await page.action()
  assert.equal(page.data.phase, 'recording')
  await page.action()
  await page._submission
  assert.equal(page.data.phase, 'completed')
  assert.equal(calls.filter(call => call.name === 'record.start').length, 1)
})

test('准备定位时退出，延迟回调不会开启麦克风', async t => {
  let pending
  const { loadPage, calls } = fixture(t, { wx: { getLocation: options => { pending = options } } })
  const page = loadPage('task', { id: '1' })
  await page.loadTask()
  const action = page.action()
  await new Promise(resolve => setImmediate(resolve))
  page.onHide()
  pending.success({ latitude: 0, longitude: 0, accuracy: 5 })
  await action
  assert.equal(calls.some(call => call.name === 'record.start'), false)
})

test('上传期间卸载，延迟响应不会更新已卸载页面', async t => {
  let pending
  const { loadPage } = fixture(t, { wx: { uploadFile: options => { pending = options } } })
  const page = loadPage('task', { id: '1' })
  await page.loadTask()
  await page.action()
  await page.action()
  await new Promise(resolve => setImmediate(resolve))
  page.onUnload()
  pending.success({ statusCode: 200, data: JSON.stringify({ task: { status: 'completed' }, record: { created_at: '2026-01-01T00:00:00Z' } }) })
  await page._submission
})

test('重复打开详情页不会重复注册录音监听', async t => {
  const { loadPage, listeners } = fixture(t)
  const first = loadPage('task', { id: '1' })
  await first.loadTask()
  await first.action()
  first.onUnload()
  const second = loadPage('task', { id: '1' })
  await second.loadTask()
  assert.equal([...listeners.values()].reduce((count, value) => count + value.size, 0), 5)
})

test('其他页面的录音停止回调到达前，游戏不能抢占或串用录音', async t => {
  const { loadPage, api, recorder, emit, calls, listeners, recording } = fixture(t)
  let stopped = 0
  const previous = {}
  recording.startRecorder(previous, {}, { Start() {}, Stop() { stopped += 1 } }, () => true)
  const stop = recorder.stop
  recorder.stop = () => {}
  recorder.stop()
  const page = loadPage('task', { id: '1' })
  await page.loadTask()
  await page.action()
  assert.match(page.data.error, /上一段录音正在停止/)
  assert.throws(() => recording.startRecorder({}, {}, {}, () => true), /上一段录音正在停止/)
  emit('Stop', { tempFilePath: 'wxfile://previous.mp3', duration: 2000 })
  assert.equal(stopped, 1)
  assert.equal(calls.some(call => call.name === 'uploadFile'), false)
  recorder.stop = stop
  await page.action()
  assert.equal(page.data.phase, 'recording')
  assert.equal([...listeners.values()].reduce((count, value) => count + value.size, 0), 5)
})

test('我的页面修改昵称并更新本机玩家信息', async t => {
  const { loadPage, api } = fixture(t)
  const page = loadPage('profile-edit')
  await page.loadProfile()
  page.onNicknameInput({ detail: { value: '新昵称' } })
  await page.saveNickname()
  assert.equal(api.player().nickname, '新昵称')
})

test('昵称重复时展示服务端提示并保留编辑内容，改名后可重新保存', async t => {
  const { loadPage, api, wx } = fixture(t)
  const page = loadPage('profile-edit')
  await page.loadProfile()
  page.onNicknameInput({ detail: { value: '已占用昵称' } })
  const request = wx.request
  wx.request = options => options.url.endsWith('/me') && options.method === 'PATCH' && options.data.nickname === '已占用昵称'
    ? options.success({ statusCode: 409, data: { code: 'NICKNAME_TAKEN', detail: '昵称已被使用，请换一个昵称' } })
    : request(options)
  await page.saveNickname()
  assert.equal(page.data.error, '昵称已被使用，请换一个昵称')
  assert.equal(page.data.nickname, '已占用昵称')
  assert.equal(page.data.player.nickname, '甲')
  assert.equal(api.player().nickname, '甲')
  assert.equal(page.hasNicknameChanges(), true)
  assert.equal(page.data.saving, false)
  page.onNicknameInput({ detail: { value: '新昵称' } })
  await page.saveNickname()
  assert.equal(page.data.error, '')
  assert.equal(page.data.player.nickname, '新昵称')
  assert.equal(page.hasNicknameChanges(), false)
})

test('昵称保存遇到身份失效后，再次保存重新登录并保留输入', async t => {
  const { loadPage, api, calls, wx } = fixture(t)
  const page = loadPage('profile-edit')
  await page.loadProfile()
  page.onNicknameInput({ detail: { value: '新昵称' } })
  const request = wx.request
  let expired = true
  wx.request = options => {
    if (expired && options.url.endsWith('/me') && options.method === 'PATCH') {
      expired = false
      options.success({ statusCode: 401, data: { detail: '身份失效' } })
    } else request(options)
  }
  await page.saveNickname()
  assert.equal(api.player(), null)
  assert.equal(page.data.error, '身份失效')
  assert.equal(page.data.saving, false)
  assert.equal(page.data.nickname, '新昵称')
  await page.saveNickname()
  assert.equal(calls.filter(call => call.name === 'login').length, 2)
  const saved = calls.find(call => call.name === 'request' && call.options.method === 'PATCH')
  assert.equal(saved.options.header.Authorization, 'Bearer test-player-token')
  assert.equal(saved.options.data.nickname, '新昵称')
  assert.equal(api.player().nickname, '新昵称')
  assert.equal(page.data.error, '')
})

test('保存昵称等待登录时卸载页面，登录完成后结束保存', async t => {
  let login
  const { loadPage, calls } = fixture(t, { wx: { login: options => { login = options } } })
  const page = loadPage('profile-edit')
  page.onNicknameInput({ detail: { value: '新昵称' } })
  const saving = page.saveNickname()
  assert.equal(page.data.saving, true)
  page.onUnload()
  login.success({ code: 'fresh-native-code' })
  await saving
  assert.equal(calls.some(call => call.name === 'request' && call.options.method === 'PATCH'), false)
})

test('个人资料页使用微信原生头像选择组件', () => {
  const markup = fs.readFileSync(path.join(__dirname, '../pages/profile-edit/index.wxml'), 'utf8')
  assert.match(markup, /open-type="chooseAvatar"/)
  assert.match(markup, /bindchooseavatar="onChooseAvatar"/)
  assert.match(markup, /mode="aspectFill"/)
})

test('首页、公开及个人任务列表、详情展示发布者头像', async t => {
  const avatar = '/api/players/1/avatar?version=2'
  const { loadPage, api } = fixture(t, { task: { creator_avatar_url: avatar } })
  const home = loadPage('index')
  await home.loadTasks()
  const tasks = loadPage('tasks')
  await tasks.loadTasks()
  const detail = loadPage('task', { id: '1' })
  await detail.loadTask()
  for (const task of [home.data.selected, tasks.data.tasks[0], detail.data.task]) {
    assert.equal(task.creatorAvatarSrc, api.SERVICE_URL + avatar)
    assert.equal(task.creator_name, '甲')
  }
  await tasks.setMode({ currentTarget: { dataset: { mode: 'mine' } } })
  assert.equal(tasks.data.tasks[0].creatorAvatarSrc, api.SERVICE_URL + avatar)
  for (const name of ['index', 'tasks', 'task']) {
    const markup = fs.readFileSync(path.join(__dirname, '../pages/' + name + '/index.wxml'), 'utf8')
    assert.match(markup, /<image[^>]+class="publisher-avatar"[^>]+mode="aspectFill"/)
    assert.match(markup, /wx:else class="publisher-avatar publisher-placeholder"/)
  }
})

test('发布者未设置头像时保留任务资料并使用空图片地址', async t => {
  const { loadPage, api, presentation } = fixture(t, { task: { creator_avatar_url: '' } })
  const home = loadPage('index')
  await home.loadTasks()
  assert.equal(home.data.selected.creatorAvatarSrc, '')
  assert.equal(home.data.selected.creator_name, '甲')
  const source = { id: 1, creator_avatar_url: '/api/players/1/avatar?version=1' }
  const formatted = presentation.taskView(source)
  assert.notEqual(formatted, source)
  assert.equal(source.creatorAvatarSrc, undefined)
})

test('打卡成功更新任务后保留发布者头像，不增加任务请求', async t => {
  const avatar = '/api/players/1/avatar?version=2'
  const { loadPage, api, calls } = fixture(t, { task: { creator_avatar_url: avatar } })
  const page = loadPage('task', { id: '1' })
  await page.loadTask()
  await page.action()
  await page.action()
  await page._submission
  assert.equal(page.data.task.creatorAvatarSrc, api.SERVICE_URL + avatar)
  assert.equal(page.data.phase, 'completed')
  assert.equal(calls.filter(call => call.name === 'request' && call.options.url.endsWith('/tasks/1')).length, 1)
})

test('原生选头像后上传并保存，更新头像地址且保留昵称和登录凭证', async t => {
  const { loadPage, calls, api } = fixture(t)
  const page = loadPage('profile-edit')
  await page.loadProfile()
  await page.onChooseAvatar({ detail: { avatarUrl: 'wxfile://avatar.jpg' } })
  const upload = calls.find(call => call.name === 'uploadFile')
  assert.equal(upload.options.url, api.SERVICE_URL + '/api/me/avatar')
  assert.equal(upload.options.name, 'file')
  assert.equal(upload.options.filePath, 'wxfile://avatar.jpg')
  assert.equal(upload.options.header.Authorization, 'Bearer test-player-token')
  assert.equal(page.data.avatarSrc, api.SERVICE_URL + '/api/players/1/avatar?version=1')
  assert.equal(api.player().nickname, '甲')
  assert.equal(api.player().token, 'test-player-token')
  assert.equal(api.player().avatar_url, page.data.player.avatar_url)
  assert.equal(page.data.avatarSaving, false)
  page.onNicknameInput({ detail: { value: '新昵称' } })
  await page.saveNickname()
  assert.equal(api.player().avatar_url, '/api/players/1/avatar?version=1')
})

test('个人资料重新读取服务端保存的头像', async t => {
  const { loadPage } = fixture(t)
  const page = loadPage('profile-edit')
  await page.loadProfile()
  await page.onChooseAvatar({ detail: { avatarUrl: 'wxfile://avatar.jpg' } })
  const avatar = page.data.avatarSrc
  const reopened = loadPage('profile-edit')
  await reopened.loadProfile()
  assert.equal(reopened.data.avatarSrc, avatar)
})

test('取消头像选择不上传、不修改已有资料', async t => {
  const { loadPage, calls } = fixture(t)
  const page = loadPage('profile-edit')
  await page.loadProfile()
  await page.onChooseAvatar({ detail: {} })
  assert.equal(calls.some(call => call.name === 'uploadFile'), false)
  assert.equal(page.data.error, '')
})

test('头像上传失败保留已有头像并提示服务端错误', async t => {
  const { loadPage, wx } = fixture(t)
  const page = loadPage('profile-edit')
  await page.loadProfile()
  await page.onChooseAvatar({ detail: { avatarUrl: 'wxfile://avatar.jpg' } })
  const original = page.data.avatarSrc
  wx.uploadFile = options => options.success({ statusCode: 400, data: JSON.stringify({ detail: '头像图片无效' }) })
  await page.onChooseAvatar({ detail: { avatarUrl: 'wxfile://invalid.jpg' } })
  assert.equal(page.data.avatarSrc, original)
  assert.equal(page.data.error, '头像图片无效')
  assert.equal(page.data.avatarSaving, false)
})

test('头像上传期间禁止重复上传、昵称保存和资料刷新，原生选择返回时不丢失结果', async t => {
  let pending
  const { loadPage, calls, wx } = fixture(t)
  const page = loadPage('profile-edit')
  await page.loadProfile()
  const upload = wx.uploadFile
  wx.uploadFile = options => { pending = options }
  const saving = page.onChooseAvatar({ detail: { avatarUrl: 'wxfile://avatar.jpg' } })
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(page.data.avatarSaving, true)
  await page.onChooseAvatar({ detail: { avatarUrl: 'wxfile://other.jpg' } })
  await page.saveNickname()
  page.onHide()
  page.onShow()
  assert.equal(page.data.avatarSaving, true)
  upload(pending)
  await saving
  assert.equal(page.data.avatarSaving, false)
  assert.match(page.data.avatarSrc, /avatar\?version=1$/)
  assert.equal(calls.filter(call => call.name === 'uploadFile').length, 1)
  assert.equal(calls.some(call => call.name === 'request' && call.options.method === 'PATCH'), false)
})

test('头像上传完成后，较早的资料响应不会覆盖头像', async t => {
  let pending
  const { loadPage, wx } = fixture(t)
  const page = loadPage('profile-edit')
  await page.loadProfile()
  const request = wx.request
  wx.request = options => { if (options.url.endsWith('/me')) pending = options; else request(options) }
  const loading = page.loadProfile()
  await new Promise(resolve => setImmediate(resolve))
  await page.onChooseAvatar({ detail: { avatarUrl: 'wxfile://avatar.jpg' } })
  pending.success({ statusCode: 200, data: { id: 1, nickname: '甲', avatar_url: '', records: [] } })
  await loading
  assert.match(page.data.avatarSrc, /avatar\?version=1$/)
  assert.equal(page.data.loading, false)
})

test('头像上传期间卸载页面，延迟响应不会更新已卸载页面', async t => {
  let pending
  const { loadPage, wx } = fixture(t)
  const page = loadPage('profile-edit')
  await page.loadProfile()
  const upload = wx.uploadFile
  wx.uploadFile = options => { pending = options }
  const saving = page.onChooseAvatar({ detail: { avatarUrl: 'wxfile://avatar.jpg' } })
  await new Promise(resolve => setImmediate(resolve))
  page.onUnload()
  upload(pending)
  await saving
})

test('首页推荐最近的待打卡任务，距离更近的已结束任务不占推荐', async t => {
  const tasks = [
    { id: 3, latitude: 0.02, longitude: 0, status: 'open', place_name: '较远' },
    { id: 2, latitude: 0.001, longitude: 0, status: 'open', place_name: '最近' },
    { id: 1, latitude: 0, longitude: 0, status: 'completed', place_name: '已结束' }
  ]
  const { loadPage } = fixture(t, { tasks })
  const page = loadPage('index')
  await page.onShow()
  assert.equal(page.data.selected.id, 2)
  assert.equal(page.data.recommended, true)
  assert.match(page.data.selected.distanceText, /111 米/)
  assert.deepEqual(Array.from(page.data.tasks, task => task.id), [2, 3])
  page.changeFilters({ currentTarget: { dataset: { group: 'participation' } }, detail: { value: ['open', 'ended'] } })
  assert.deepEqual(Array.from(page.data.tasks, task => task.id), [1, 2, 3])
  page.selectTask({ detail: { markerId: 3 } })
  await page.loadTasks()
  assert.equal(page.data.selected.id, 3)
  assert.equal(page.data.recommended, false)
})

test('首页手动刷新更新任务并保留地图中心，重新定位恢复就近推荐', async t => {
  let latitude = 0
  const tasks = [
    { id: 2, latitude: 1, longitude: 0, status: 'open', place_name: '北侧' },
    { id: 1, latitude: 0, longitude: 0, status: 'open', place_name: '南侧' }
  ]
  const { loadPage, calls } = fixture(t, { tasks, wx: {
    getLocation: options => { calls.push({ name: 'getLocation' }); options.success({ latitude, longitude: 0, accuracy: 5 }) }
  } })
  const page = loadPage('index')
  await page.onShow()
  assert.equal(page.data.selected.id, 1)
  latitude = 1
  const previousTaskRequests = calls.filter(call => call.name === 'request' && call.options.url.endsWith('/tasks')).length
  await page.loadTasks()
  assert.equal(calls.filter(call => call.name === 'request' && call.options.url.endsWith('/tasks')).length, previousTaskRequests + 1)
  assert.equal(calls.filter(call => call.name === 'getLocation').length, 1)
  assert.equal(calls.filter(call => call.name === 'moveToLocation').length, 1)
  assert.equal(page.data.selected.id, 1)
  assert.equal(page.data.latitude, 0)
  await page.locate()
  assert.equal(page.data.selected.id, 2)
  assert.equal(page.data.latitude, 1)
  assert.equal(page.data.selected.distanceText, '0 米')
  page.onHide()
  latitude = 0
  await page.onShow()
  assert.equal(page.data.selected.id, 1)
  assert.equal(calls.filter(call => call.name === 'getLocation').length, 3)
})

test('定位未返回时重新显示首页或下拉任务页，采用最新定位结果', async t => {
  for (const name of ['index', 'tasks']) {
    const pending = []
    const { loadPage, calls } = fixture(t, { wx: { getLocation: options => pending.push(options) } })
    const page = loadPage(name)
    const first = page.locate()
    await new Promise(resolve => setImmediate(resolve))
    const refresh = name === 'index' ? page.onShow() : page.onPullDownRefresh()
    await new Promise(resolve => setImmediate(resolve))
    assert.equal(pending.length, 2)
    pending[0].success({ latitude: 1, longitude: 0, accuracy: 5 })
    await first
    assert.equal(page.data.locating, true)
    assert.equal(calls.some(call => call.name === 'stopPullDownRefresh'), false)
    pending[1].success({ latitude: 0, longitude: 0, accuracy: 5 })
    await refresh
    assert.equal(page.data.locating, false)
    assert.equal(page.data.tasks[0].distanceText, '0 米')
    assert.equal(calls.some(call => call.name === 'stopPullDownRefresh'), name === 'tasks')
  }
})

test('首页在坐标未变化时仍通过原生地图接口重新居中', async t => {
  const { loadPage, calls } = fixture(t)
  const page = loadPage('index')
  await page.locate()
  await page.locate()
  const moves = calls.filter(call => call.name === 'moveToLocation')
  assert.equal(moves.length, 2)
  assert.equal(moves[1].id, 'game-map')
  assert.equal(moves[1].page, page)
  assert.equal(moves[1].options, undefined)
})

test('定位失败后公开任务仍可浏览，错误不会被任务加载覆盖', async t => {
  const { loadPage } = fixture(t, { wx: {
    getLocation: options => options.fail({ errMsg: '定位失败' })
  } })
  for (const name of ['index', 'tasks']) {
    const page = loadPage(name)
    await page.onShow()
    assert.equal(page.data.tasks.length, 1)
    assert.equal(page.data.locationError, '定位失败')
    assert.equal(page.data.locating, false)
    assert.equal(page.data.hasLocation, false)
    assert.equal(page.data.tasks[0].distanceText, '')
  }
})

test('任务列表和我发布的按未取整直线距离排序，更新定位会重排', async t => {
  let latitude = 0
  const tasks = [
    { id: 4, creator_id: 2, latitude: 0, longitude: 0 },
    { id: 3, creator_id: 1, latitude: 0.000002, longitude: 0 },
    { id: 2, creator_id: 1, latitude: 0.000001, longitude: 0 },
    { id: 1, creator_id: 1, latitude: 1, longitude: 0 }
  ]
  const { loadPage, api } = fixture(t, { tasks, wx: {
    getLocation: options => options.success({ latitude, longitude: 0, accuracy: 5 })
  } })
  await api.ensurePlayer()
  const page = loadPage('tasks')
  await page.onShow()
  assert.deepEqual(Array.from(page.data.tasks, task => task.id), [4, 2, 3, 1])
  await page.setMode({ currentTarget: { dataset: { mode: 'mine' } } })
  assert.deepEqual(Array.from(page.data.tasks, task => task.id), [2, 3, 1])
  latitude = 1
  await page.onPullDownRefresh()
  assert.equal(page.data.tasks[0].id, 1)
  assert.equal(page.data.tasks[0].distanceText, '0 米')
})

test('未结束任务向发布者显示编辑入口，录音中不能编辑', async t => {
  const { loadPage, api, calls } = fixture(t)
  await api.ensurePlayer()
  const page = loadPage('task', { id: '1' })
  await page.loadTask()
  assert.equal(page.data.canEdit, true)
  page.editTask()
  assert.equal(calls.at(-1).options.url, '/pages/create/index?id=1')
  await page.action()
  const count = calls.filter(call => call.name === 'navigateTo').length
  page.editTask()
  assert.equal(calls.filter(call => call.name === 'navigateTo').length, count)
})

test('其他玩家和已结束任务无法打开编辑入口或保存', async t => {
  for (const task of [{ creator_id: 2 }, { status: 'completed' }]) {
    const { loadPage, api, calls } = fixture(t, { task })
    await api.ensurePlayer()
    const detail = loadPage('task', { id: '1' })
    await detail.loadTask()
    assert.equal(detail.data.canEdit, false)
    detail.editTask()
    assert.equal(calls.some(call => call.name === 'navigateTo'), false)
    const edit = loadPage('create', { id: '1' })
    await edit._initialLoad
    assert.equal(edit.data.loaded, false)
    await edit.publish()
    assert.equal(calls.some(call => call.options && call.options.method === 'PATCH'), false)
  }
})

test('编辑复用发布表单并回填地点咒语，携带原版本保存后返回详情', async t => {
  const { loadPage, api, calls } = fixture(t)
  await api.ensurePlayer()
  const page = loadPage('create', { id: '1' })
  await page._initialLoad
  assert.equal(page.data.place.name, '测试地点')
  assert.equal(page.data.spell, '芝麻开门')
  assert.equal(page.data.markers[0].iconPath, undefined)
  await page.choosePlace()
  page.onSpellInput({ detail: { value: ' 一路顺风 ' } })
  await page.publish()
  const edit = calls.find(call => call.name === 'request' && call.options.method === 'PATCH')
  assert.equal(edit.options.url.endsWith('/tasks/1'), true)
  assert.equal(edit.options.data.version, 1)
  assert.equal(edit.options.data.spell, '一路顺风')
  assert.equal(calls.some(call => call.name === 'navigateBack'), true)
  assert.equal(calls.some(call => call.options && call.options.method === 'POST' && call.options.url.endsWith('/tasks')), false)
})

test('编辑冲突后暂停保存，重新加载任务后可继续编辑', async t => {
  const { loadPage, api, calls, wx } = fixture(t)
  await api.ensurePlayer()
  const page = loadPage('create', { id: '1' })
  await page._initialLoad
  const request = wx.request
  wx.request = options => options.method === 'PATCH'
    ? options.success({ statusCode: 409, data: { detail: '任务已更新或结束' } }) : request(options)
  await page.publish()
  assert.equal(page.data.loaded, false)
  assert.match(page.data.error, /任务已更新/)
  assert.equal(calls.some(call => call.name === 'navigateBack'), false)
  await page.loadTask()
  assert.equal(page.data.loaded, true)
  assert.equal(page.data.error, '')
})

test('打卡遇到任务版本变化时重新加载，保留错误且可按新任务重录', async t => {
  const { loadPage, wx } = fixture(t, { wx: {
    uploadFile: options => options.success({ statusCode: 409, data: JSON.stringify({ detail: '任务已更新' }) })
  } })
  const page = loadPage('task', { id: '1' })
  await page.loadTask()
  await page.action()
  const request = wx.request
  wx.request = options => options.url.endsWith('/tasks/1')
    ? options.success({ statusCode: 200, data: { task: { ...page.data.task, version: 2, spell: '一路顺风' }, records: [] } })
    : request(options)
  await page.action()
  await page._submission
  assert.equal(page.data.task.version, 2)
  assert.equal(page.data.task.spell, '一路顺风')
  assert.equal(page.data.phase, 'idle')
  assert.equal(page.data.success, false)
  assert.equal(page.data.error, '任务已更新')
})

test('详情刷新期间阻止开始录音，完成刷新后恢复操作', async t => {
  const { loadPage, wx, calls } = fixture(t)
  const page = loadPage('task', { id: '1' })
  await page.loadTask()
  let pending
  const request = wx.request
  wx.request = options => options.url.endsWith('/tasks/1') ? (pending = options) : request(options)
  const refresh = page.loadTask()
  await new Promise(done => setImmediate(done))
  await page.action()
  const startedWhileLoading = calls.filter(call => call.name === 'record.start').length
  pending.success({ statusCode: 200, data: { task: { ...page.data.task, version: 2 }, records: [] } })
  await refresh
  assert.equal(startedWhileLoading, 0)
  await page.action()
  assert.equal(page.data.phase, 'recording')
})

test('录音期间刷新详情保留录音状态与版本', async t => {
  const { loadPage, calls } = fixture(t)
  const page = loadPage('task', { id: '1' })
  await page.loadTask()
  await page.action()
  const requests = calls.filter(call => call.name === 'request').length
  await page.loadTask()
  assert.equal(page.data.phase, 'recording')
  assert.equal(calls.filter(call => call.name === 'request').length, requests)
  assert.equal(page._recordingVersion, page.data.task.version)
})

test('提交期间刷新详情不能重新开启打卡入口', async t => {
  let upload
  const { loadPage } = fixture(t, { wx: { uploadFile: options => { upload = options } } })
  const page = loadPage('task', { id: '1' })
  await page.loadTask()
  await page.action()
  await page.action()
  await new Promise(done => setImmediate(done))
  await page.loadTask()
  const phaseDuringUpload = page.data.phase
  upload.success({ statusCode: 503, data: JSON.stringify({ detail: '请稍后重试' }) })
  await page._submission
  assert.equal(phaseDuringUpload, 'submitting')
  assert.equal(page.data.phase, 'idle')
  assert.equal(page.data.error, '请稍后重试')
})

test('首页关闭下拉刷新，地图右下角的刷新按钮在定位按钮上方', () => {
  const markup = fs.readFileSync(path.join(__dirname, '../pages/index/index.wxml'), 'utf8')
  const style = fs.readFileSync(path.join(__dirname, '../pages/index/index.wxss'), 'utf8')
  const config = JSON.parse(fs.readFileSync(path.join(__dirname, '../pages/index/index.json'), 'utf8'))
  const app = JSON.parse(fs.readFileSync(path.join(__dirname, '../app.json'), 'utf8'))
  assert.equal(config.enablePullDownRefresh ?? app.window.enablePullDownRefresh ?? false, false)
  assert.match(markup, /<view class="map-controls">\s*<button[^>]*bindtap="loadTasks"[^>]*>[\s\S]*?<\/button>\s*<button[^>]*bindtap="locate"/)
  assert.match(markup, /aria-label="\{\{locating \? '正在定位' : '回到当前位置'\}\}"/)
  assert.equal((markup.match(/bindtap="locate"/g) || []).length, 2)
  assert.ok(markup.indexOf('class="map-controls"') > markup.indexOf('class="map-container"'))
  assert.ok(markup.indexOf('class="map-controls"') < markup.indexOf('class="map-sheet"'))
  assert.match(style, /\.map-tool-button\[size="mini"\]\s*\{[^}]*width: 44px;[^}]*height: 44px;/)
  assert.match(style, /\.map-controls\s*\{[^}]*position: absolute;[^}]*right:[^;]+;[^}]*bottom:/)
  assert.match(markup, /locate-crosshair-horizontal/)
  assert.match(markup, /locate-crosshair-vertical/)
})

test('地图统一筛选标点与附近任务，默认排除已结束并共同筛选完成情况', async t => {
  const { loadPage, calls } = fixture(t, { tasks: [
    { id: 1, status: 'open', can_checkin: true },
    { id: 2, status: 'open', can_checkin: false },
    { id: 3, status: 'open', can_checkin: true, my_checkin_count: 1, allow_repeat: true },
    { id: 4, status: 'expired', my_checkin_count: 1 }
  ] })
  const page = loadPage('index')
  await page.loadTasks()
  const event = (group, value) => ({ currentTarget: { dataset: { group } }, detail: { value } })
  const check = expected => {
    assert.deepEqual(Array.from(page.data.markers, marker => marker.id).sort(), expected)
    assert.deepEqual(Array.from(page.data.tasks, task => task.id).sort(), expected)
  }
  check([1, 3])
  assert.equal(page.data.filters[0].options[1].checked, false)
  page.changeFilters(event('completion', ['checked']))
  check([3])
  assert.equal(page.data.selected.id, 3)
  page.changeFilters(event('participation', ['open', 'ended']))
  check([3, 4])
  page.changeFilters(event('completion', ['unchecked']))
  check([1, 2])
  page.changeFilters(event('participation', ['ended']))
  check([2])
  assert.equal(page.data.selected.id, 2)
  page.changeFilters(event('participation', []))
  check([])
  assert.equal(page.data.selected, null)
  assert.equal(calls.some(call => call.name === 'getLocation' || call.name === 'moveToLocation'), false)
})

test('地图任务卡片标题单行省略，整卡可打开详情并使用地点副标题', () => {
  const markup = fs.readFileSync(path.join(__dirname, '../pages/index/index.wxml'), 'utf8')
  const style = fs.readFileSync(path.join(__dirname, '../pages/index/index.wxss'), 'utf8')
  assert.match(markup, />任务地图</)
  assert.match(markup, /<button class="card nearby-card[^>]*data-id="\{\{item.id\}\}"[^>]*bindtap="openTask"/)
  assert.match(markup, /class="title nearby-title">\{\{item.title\}\}/)
  assert.match(markup, /class="meta nearby-place">\{\{item.place_name\}\}/)
  assert.match(style, /\.nearby-title\s*\{[^}]*overflow: hidden;[^}]*white-space: nowrap;[^}]*text-overflow: ellipsis;/)
  assert.match(style, /\.nearby-content\s*\{[^}]*flex: 1;[^}]*min-width: 0;/)
  assert.doesNotMatch(markup, /map-number|mapNumber|查看任务|全部任务|showTasks/)
})

test('地图同距任务优先新发布，选中的标记通过标题关联卡片', async t => {
  const tasks = [
    { id: 3, title: '较早任务', latitude: 0, longitude: 0, status: 'open', created_at: '2026-01-01T00:00:00Z' },
    { id: 1, title: '最近发布任务', latitude: 0, longitude: 0, status: 'open', created_at: '2026-01-02T00:00:00Z' },
    { id: 2, title: '较远任务', latitude: 1, longitude: 0, status: 'open', created_at: '2026-01-03T00:00:00Z' }
  ]
  const { loadPage, calls } = fixture(t, { tasks })
  const page = loadPage('index')
  await page.onShow()
  assert.deepEqual(Array.from(page.data.tasks, task => task.id), [1, 3, 2])
  assert.equal(page.data.selected.title, '最近发布任务')
  assert.equal(page.data.markers[0].callout.display, 'ALWAYS')
  assert.equal(page.data.markers[0].label, undefined)
  page.selectTask({ detail: { markerId: 2 } })
  const selected = page.data.markers.find(marker => marker.id === 2)
  assert.equal(page.data.selected.title, '较远任务')
  assert.equal(selected.callout.content, '较远任务 · 进行中 · 未打卡')
  assert.equal(selected.callout.display, 'ALWAYS')
  assert.ok(selected.width > page.data.markers[0].width)
  page.openTask({ currentTarget: { dataset: { id: 2 } } })
  assert.equal(calls.at(-1).options.url, '/pages/task/index?id=2')
})

test('发布提交可选标题并保留自动命名的空值，编辑可回填和修改标题', async t => {
  for (const title of ['', ' 校园晚间打卡 ']) {
    const { loadPage, calls } = fixture(t)
    const page = loadPage('create')
    await page.choosePlace()
    page.onTitleInput({ detail: { value: title } })
    page.onSpellInput({ detail: { value: '芝麻开门' } })
    await page.publish()
    const publish = calls.find(call => call.name === 'request' && call.options.method === 'POST' && call.options.url.endsWith('/tasks'))
    assert.equal(publish.options.data.title, title.trim())
    assert.equal(publish.options.data.place_name, '测试地点')
  }
  const { loadPage, calls } = fixture(t, { task: { title: '原始任务标题' } })
  const page = loadPage('create', { id: '1' })
  await page._initialLoad
  assert.equal(page.data.title, '原始任务标题')
  page.onTitleInput({ detail: { value: ' 修改后的标题 ' } })
  await page.publish()
  const edit = calls.find(call => call.name === 'request' && call.options.method === 'PATCH')
  assert.equal(edit.options.data.title, '修改后的标题')
  assert.equal(edit.options.data.place_name, '测试地点')
})

test('已有任务缺少标题时按原发布时间生成默认名称', t => {
  const { presentation } = fixture(t)
  const task = { created_at: new Date(2026, 10, 13, 19, 16, 57).toISOString() }
  assert.equal(presentation.taskView(task).title, '打卡任务20261113191657')
  assert.equal(presentation.taskView({ ...task, title: '自定义标题' }).title, '自定义标题')
})

function manyTasks(count) {
  return Array.from({ length: count }, (_, index) => ({ id: index + 1, creator_id: index % 2 + 1,
    place_name: '地点' + (index + 1), latitude: index / 1000, longitude: 0,
    status: 'open', spell: '芝麻开门', created_at: '2026-01-01T00:00:00Z' })).reverse()
}

function personalRecords(count, start = count) {
  return Array.from({ length: count }, (_, index) => ({ id: start - index, task_id: start - index,
    place_name: '地点' + (start - index), spell: '芝麻开门', created_at: '2026-01-01T00:00:00Z' }))
}

test('个人成功记录按游标触底加载，统计总数与页面长度分别保存', async t => {
  const { loadPage, wx, calls } = fixture(t)
  const request = wx.request
  wx.request = options => {
    if (!options.url.includes('/me')) return request(options)
    const append = options.url.includes('?before=4')
    calls.push({ name: 'request', options })
    options.success({ statusCode: 200, data: { id: 1, nickname: '甲', published_count: 1, completed_count: 23,
      records: append ? personalRecords(3) : personalRecords(20, 23), next_cursor: append ? null : 4 } })
  }
  const page = loadPage('friend-profile', { owner: 'me', view: 'records' })
  await page.loadProfile()
  assert.equal(page.data.records.length, 20)
  assert.equal(page.data.profile.completed_count, 23)
  await page.onReachBottom()
  assert.equal(page.data.records.length, 23)
  assert.equal(page.data.hasMore, false)
  assert.equal(new Set(page.data.records.map(record => record.id)).size, 23)
  const count = calls.length
  await page.onReachBottom()
  assert.equal(calls.length, count)
  await page.onPullDownRefresh()
  assert.equal(page.data.records.length, 20)
})

test('个人记录旧分页不能覆盖刷新结果，追加期间禁止重复触底', async t => {
  const { loadPage, wx } = fixture(t)
  const request = wx.request
  let pending
  let appends = 0
  wx.request = options => {
    if (!options.url.includes('/me')) return request(options)
    if (options.url.includes('?')) { pending = options; appends += 1; return }
    options.success({ statusCode: 200, data: { id: 1, nickname: '甲', completed_count: 21,
      records: personalRecords(20, 21), next_cursor: 2 } })
  }
  const page = loadPage('friend-profile', { owner: 'me', view: 'records' })
  await page.loadProfile()
  const append = page.onReachBottom()
  await new Promise(resolve => setImmediate(resolve))
  await page.onReachBottom()
  assert.equal(appends, 1)
  await page.loadProfile()
  pending.success({ statusCode: 200, data: { id: 1, nickname: '旧资料', records: personalRecords(1), next_cursor: null } })
  await append
  assert.equal(page.data.records.length, 20)
  assert.equal(page.data.profile.nickname, '甲')
  assert.equal(page.data.hasMore, true)
})

test('全部记录追加失败保留已加载记录和游标，允许重试', async t => {
  const { loadPage, wx } = fixture(t)
  const request = wx.request
  let fail = true
  wx.request = options => {
    if (!options.url.includes('/me')) return request(options)
    if (options.url.includes('?') && fail) { options.fail({ errMsg: '网络失败' }); return }
    const append = options.url.includes('?')
    options.success({ statusCode: 200, data: { id: 1, nickname: '甲', completed_count: 21,
      records: append ? personalRecords(1) : personalRecords(20, 21), next_cursor: append ? null : 2 } })
  }
  const page = loadPage('friend-profile', { owner: 'me', view: 'records' })
  await page.loadProfile()
  await page.onReachBottom()
  assert.equal(page.data.records.length, 20)
  assert.equal(page.data.hasMore, true)
  assert.equal(page.data.loading, false)
  assert.equal(page.data.recordsFailed, true)
  fail = false
  await page.loadMoreRecords()
  assert.equal(page.data.records.length, 21)
})

test('任务搜索按标题地点地址咒语和发布者字面匹配，清空后恢复完整集合', async t => {
  const { loadPage, calls } = fixture(t, { tasks: [
    { id: 1, title: '校园晨练', place_name: '图书馆', address: '校园北门', creator_name: 'Alice', spell: '芝麻开门' },
    { id: 2, title: 'Night checkin', place_name: '体育馆', address: '校园南门', creator_name: 'Bob', spell: '一路顺风' },
    { id: 3, title: '特殊符号任务', place_name: 'A%_B', address: '西门', creator_name: '陈同学', spell: '出发' }
  ] })
  const page = loadPage('tasks')
  await page.onShow()
  for (const [keyword, id] of [['晨练', 1], ['NIGHT', 2], [' 图书 ', 1], ['北门', 1], ['ALICE', 1], ['顺风', 2], ['%_', 3]]) {
    page.onSearchInput({ detail: { value: keyword } })
    assert.equal(page.data.totalCount, 1)
    assert.equal(page.data.tasks[0].id, id)
  }
  page.onSearchInput({ detail: { value: '不存在' } })
  assert.equal(page.data.tasks.length, 0)
  assert.equal(page.data.hasMore, false)
  page.clearSearch()
  assert.equal(page.data.totalCount, 3)
  assert.equal(calls.filter(call => call.name === 'request').length, 1)
})

test('任务搜索与本人范围先组合再分页，条件变化从首批开始', async t => {
  const { loadPage } = fixture(t, { tasks: manyTasks(55) })
  const page = loadPage('tasks')
  await page.onShow()
  page.onReachBottom()
  assert.equal(page.data.tasks.length, 40)
  page.onSearchInput({ detail: { value: '芝麻' } })
  assert.equal(page.data.tasks.length, 20)
  await page.setMode({ currentTarget: { dataset: { mode: 'mine' } } })
  assert.equal(page.data.totalCount, 28)
  page.onReachBottom()
  assert.equal(page.data.tasks.length, 28)
  assert.equal(new Set(page.data.tasks.map(task => task.id)).size, 28)
  page.onSearchInput({ detail: { value: '地点2' } })
  assert.ok(page.data.tasks.every(task => task.creator_id === 1 && task.place_name.includes('地点2')))
})

test('任务筛选按本人参与资格与完成情况组合，截止任务归入已结束', async t => {
  const { loadPage } = fixture(t, { tasks: [
    { id: 1 },
    { id: 2, my_checkin_count: 1, max_success_count: 3, success_count: 1, allow_repeat: true },
    { id: 3, status: 'completed' },
    { id: 4, status: 'open', deadline: '2000-01-01T00:00:00Z' },
    { id: 5, my_checkin_count: 1, success_count: 1 },
    { id: 6, success_count: 1, max_success_count: 1 }
  ] })
  const page = loadPage('tasks')
  await page.onShow()
  const select = (group, value) => page.onFilterChange({ currentTarget: { dataset: { group } }, detail: { value } })
  const ids = () => Array.from(page.data.tasks, task => task.id).sort()
  assert.deepEqual(ids(), [1, 2])
  select('participation', ['open', 'ended'])
  assert.equal(page.data.tasks.length, 6)
  select('participation', ['open'])
  assert.deepEqual(ids(), [1, 2])
  select('completion', ['checked'])
  assert.deepEqual(ids(), [2])
  select('participation', ['ended'])
  assert.deepEqual(ids(), [5])
  select('completion', ['unchecked'])
  assert.deepEqual(ids(), [3, 4, 6])
  assert.equal(page.data.tasks.find(task => task.id === 4).statusText, '已结束')
  assert.doesNotMatch(page.data.tasks.find(task => task.id === 4).completedTimeText, /NaN/)
  select('participation', [])
  assert.equal(page.data.tasks.length, 0)
})

test('任务最新发布和最近结束排序稳定，默认排序可恢复', async t => {
  const { loadPage } = fixture(t, { tasks: [
    { id: 1, created_at: '2026-01-04T00:00:00Z', latitude: 0.1 },
    { id: 2, created_at: '2026-01-03T00:00:00Z', latitude: 0 },
    { id: 3, status: 'completed', closed_at: '2026-01-05T00:00:00Z' },
    { id: 4, status: 'expired', deadline: '2026-01-02T00:00:00Z', closed_at: '2026-01-02T00:00:00Z' }
  ] })
  const page = loadPage('tasks')
  page.onFilterChange({ currentTarget: { dataset: { group: 'participation' } }, detail: { value: ['open', 'ended'] } })
  await page.onShow()
  assert.equal(page.data.tasks[0].id, 2)
  page.onSortChange({ currentTarget: { dataset: { index: page.data.sortOptions.findIndex(option => option.value === 'created') } } })
  assert.equal(page.data.tasks[0].id, 1)
  page.onSortChange({ currentTarget: { dataset: { index: page.data.sortOptions.findIndex(option => option.value === 'ended') } } })
  assert.deepEqual(Array.from(page.data.tasks, task => task.id), [3, 4, 2, 1])
  page.onSortChange({ currentTarget: { dataset: { index: 0 } } })
  assert.equal(page.data.tasks[0].id, 2)
  page.onSortChange({ currentTarget: { dataset: { index: -1 } } })
  assert.equal(page.data.sortIndex, 0)
})

test('地图定位无效时保留可浏览任务并明确提示', async t => {
  const { loadPage } = fixture(t, { wx: {
    getLocation: options => options.success({ latitude: NaN, longitude: 0, accuracy: 5 })
  } })
  const page = loadPage('index')
  await page.onShow()
  assert.equal(page.data.hasLocation, false)
  assert.equal(page.data.tasks.length, 1)
  assert.match(page.data.locationError, /无效的经纬度/)
})

test('预检查和上传共用有效定位精度，非有限水平精度回退至accuracy', async t => {
  const { loadPage, calls } = fixture(t, { wx: {
    getLocation: options => options.success({ latitude: 0, longitude: 0, horizontalAccuracy: Infinity, accuracy: 5 })
  } })
  const page = loadPage('task', { id: '1' })
  await page.loadTask()
  await page.action()
  await page.action()
  await page._submission
  assert.equal(calls.find(call => call.name === 'uploadFile').options.formData.accuracy, '5')
  assert.equal(page.data.success, true)
})

test('任务列表按全量距离排序后分批展示，连续触底直到全部显示', async t => {
  const { loadPage, calls } = fixture(t, { tasks: manyTasks(55) })
  const page = loadPage('tasks')
  await page.onShow()
  assert.equal(page.data.totalCount, 55)
  assert.equal(page.data.tasks.length, 20)
  assert.equal(page.data.tasks[0].id, 1)
  assert.equal(page.data.tasks.at(-1).id, 20)
  assert.equal(page.data.hasMore, true)
  page.onReachBottom()
  assert.equal(page.data.tasks.length, 40)
  page.onReachBottom()
  assert.equal(page.data.tasks.length, 55)
  assert.equal(page.data.hasMore, false)
  page.onReachBottom()
  assert.equal(page.data.tasks.length, 55)
  assert.equal(new Set(page.data.tasks.map(task => task.id)).size, 55)
  assert.equal(calls.filter(call => call.name === 'request' && call.options.url.endsWith('/tasks')).length, 1)
})

test('我发布的先筛选再分批展示，切换列表从首批开始', async t => {
  const { loadPage, api } = fixture(t, { tasks: manyTasks(55) })
  await api.ensurePlayer()
  const page = loadPage('tasks')
  await page.onShow()
  page.onReachBottom()
  await page.setMode({ currentTarget: { dataset: { mode: 'mine' } } })
  assert.equal(page.data.tasks.length, 20)
  assert.equal(page.data.totalCount, 28)
  assert.equal(page.data.hasMore, true)
  page.onReachBottom()
  assert.equal(page.data.tasks.length, 28)
  assert.equal(page.data.tasks.every(task => task.creator_id === 1), true)
  assert.equal(page.data.hasMore, false)
  await page.setMode({ currentTarget: { dataset: { mode: 'public' } } })
  assert.equal(page.data.tasks.length, 20)
  assert.equal(page.data.totalCount, 55)
})

test('分批列表更新定位保留已展示项数，下拉刷新从首批开始', async t => {
  let latitude = 0
  const { loadPage, calls } = fixture(t, { tasks: manyTasks(55), wx: {
    getLocation: options => options.success({ latitude, longitude: 0, accuracy: 5 })
  } })
  const page = loadPage('tasks')
  await page.onShow()
  page.onReachBottom()
  latitude = 1
  await page.locate()
  assert.equal(page.data.tasks.length, 40)
  assert.equal(page.data.tasks[0].id, 55)
  await page.onPullDownRefresh()
  assert.equal(page.data.tasks.length, 20)
  assert.equal(page.data.tasks[0].id, 55)
  assert.equal(calls.at(-1).name, 'stopPullDownRefresh')
})

test('任务刷新或页面隐藏期间触底不会追加旧列表', async t => {
  const { loadPage, wx } = fixture(t, { tasks: manyTasks(55) })
  const page = loadPage('tasks')
  await page.onShow()
  const request = wx.request
  let pending
  wx.request = options => { pending = options }
  const loading = page.loadTasks()
  page.onReachBottom()
  assert.equal(page.data.tasks.length, 20)
  request(pending)
  await loading
  page.onHide()
  page.onReachBottom()
  assert.equal(page.data.tasks.length, 20)
})

test('待打卡按距离置顶，已结束按完成时间倒序，更新定位不改变结束任务顺序', async t => {
  let latitude = 0
  const tasks = [
    { id: 4, creator_id: 1, status: 'completed', latitude: 0, longitude: 0,
      closed_at: '2026-01-02T08:00:00+08:00', created_at: '2026-01-02T00:00:00Z' },
    { id: 3, creator_id: 1, status: 'open', latitude: 1, longitude: 0 },
    { id: 2, creator_id: 1, status: 'completed', latitude: 2, longitude: 0,
      closed_at: '2026-01-02T01:00:00Z', created_at: '2026-01-01T00:00:00Z' },
    { id: 1, creator_id: 1, status: 'open', latitude: 0.01, longitude: 0 }
  ]
  const { loadPage, api, presentation } = fixture(t, { tasks, wx: {
    getLocation: options => options.success({ latitude, longitude: 0, accuracy: 5 })
  } })
  await api.ensurePlayer()
  const page = loadPage('tasks')
  page.onFilterChange({ currentTarget: { dataset: { group: 'participation' } }, detail: { value: ['open', 'ended'] } })
  await page.onShow()
  assert.deepEqual(Array.from(page.data.tasks, task => task.id), [1, 3, 2, 4])
  assert.equal(page.data.tasks[2].completedTimeText, presentation.formatTime(tasks[2].closed_at))
  latitude = 1
  await page.locate()
  assert.deepEqual(Array.from(page.data.tasks, task => task.id), [3, 1, 2, 4])
  await page.setMode({ currentTarget: { dataset: { mode: 'mine' } } })
  assert.deepEqual(Array.from(page.data.tasks, task => task.id), [3, 1, 2, 4])
})

test('任务响应到达时已过截止时间，列表同步显示截止状态和结束时间', async t => {
  const deadline = '2026-01-01T08:00:00+08:00'
  const { loadPage, api, presentation } = fixture(t, { tasks: [
    { id: 1, status: 'open', deadline, closed_at: null },
    { id: 2, status: 'open', deadline: null, closed_at: null }
  ] })
  const page = loadPage('tasks')
  page.onFilterChange({ currentTarget: { dataset: { group: 'participation' } }, detail: { value: ['open', 'ended'] } })
  await page.onShow()
  const expired = page.data.tasks.find(task => task.id === 1)
  assert.equal(expired.status, 'expired')
  assert.equal(expired.statusText, '已结束')
  assert.equal(expired.closed_at, deadline)
  assert.equal(expired.completedTimeText, presentation.formatTime(deadline))
  assert.equal(page.data.tasks.find(task => task.id === 2).completedTimeText, '')
})

for (const pageName of ['index', 'tasks']) {
  test(pageName + ' 定位等待跨过截止时间后重新计算任务状态与排序', async t => {
    let now = Date.parse('2026-01-01T00:00:00Z')
    const deadline = '2026-01-01T00:00:01Z'
    let location
    const { loadPage, presentation } = fixture(t, {
      Date: class extends Date { static now() { return now } },
      tasks: [
        { id: 1, latitude: 0, deadline, closed_at: null },
        { id: 2, latitude: 1, deadline: null, closed_at: null },
        { id: 3, latitude: 2, status: 'completed', closed_at: '2025-12-31T23:59:00Z' }
      ],
      wx: { getLocation: options => { location = options } }
    })
    const page = loadPage(pageName)
    await page.loadTasks()
    assert.equal(page.data.tasks.find(task => task.id === 1).status, 'open')
    const pending = page.locate()
    await new Promise(resolve => setImmediate(resolve))
    now += 2000
    location.success({ latitude: 0, longitude: 0, accuracy: 5 })
    await pending
    assert.deepEqual(Array.from(page.data.tasks, task => task.id), [2])
    const handler = pageName === 'index' ? 'changeFilters' : 'onFilterChange'
    page[handler]({ currentTarget: { dataset: { group: 'participation' } }, detail: { value: ['open', 'ended'] } })
    const expired = page.data.tasks.find(task => task.id === 1)
    assert.equal(expired.status, 'expired')
    assert.equal(expired.canChallenge, false)
    assert.equal(expired.closed_at, deadline)
    if (pageName === 'index') {
      assert.equal(page.data.selected.id, 2)
      assert.equal(page.data.recommended, true)
      assert.equal(page.data.markers.some(marker => marker.id === 1), true)
      page.changeFilters({ currentTarget: { dataset: { group: 'participation' } }, detail: { value: ['ended'] } })
      assert.match(page.data.markers.find(marker => marker.id === 1).callout.content, /已结束/)
    } else {
      assert.deepEqual(Array.from(page.data.tasks, task => task.id), [2, 1, 3])
      assert.equal(expired.completedTimeText, presentation.formatTime(deadline))
    }
  })
}

test('定位失败时仍将待打卡放在前面，已结束按完成时间排序', async t => {
  const tasks = [
    { id: 3, status: 'completed', latitude: 0, longitude: 0, closed_at: '2026-01-01T00:00:00Z' },
    { id: 2, status: 'completed', latitude: 0, longitude: 0, closed_at: '2026-01-02T00:00:00Z' },
    { id: 1, status: 'open', latitude: 1, longitude: 0 }
  ]
  const { loadPage } = fixture(t, { tasks, wx: { getLocation: options => options.fail({ errMsg: '定位失败' }) } })
  const page = loadPage('tasks')
  page.onFilterChange({ currentTarget: { dataset: { group: 'participation' } }, detail: { value: ['open', 'ended'] } })
  await page.onShow()
  assert.deepEqual(Array.from(page.data.tasks, task => task.id), [1, 2, 3])
  assert.equal(page.data.hasLocation, false)
})

test('分批展示先排完待打卡，再显示按完成时间倒序的已结束任务', async t => {
  const tasks = manyTasks(21).concat([
    { id: 22, status: 'completed', latitude: 0, longitude: 0, closed_at: '2026-01-01T00:00:00Z' },
    { id: 23, status: 'completed', latitude: 0, longitude: 0, closed_at: '2026-01-03T00:00:00Z' },
    { id: 24, status: 'completed', latitude: 0, longitude: 0, closed_at: '2026-01-02T00:00:00Z' }
  ])
  const { loadPage } = fixture(t, { tasks })
  const page = loadPage('tasks')
  page.onFilterChange({ currentTarget: { dataset: { group: 'participation' } }, detail: { value: ['open', 'ended'] } })
  await page.onShow()
  assert.equal(page.data.tasks.length, 20)
  assert.equal(page.data.tasks.every(task => task.status === 'open'), true)
  page.onReachBottom()
  assert.equal(page.data.tasks.length, 24)
  assert.deepEqual(Array.from(page.data.tasks.slice(20), task => task.id), [21, 23, 24, 22])
  assert.equal(page.data.hasMore, false)
})

test('完整缓存身份直接复用，失效后重新登录不携带旧会话', async t => {
  const { api, calls, wx, storage } = fixture(t)
  storage.set('game.player@' + api.SERVICE_URL, { id: 2, nickname: '缓存昵称', token: 'cached-token', identity_mode: 'wechat' })
  const cached = await api.ensurePlayer()
  assert.equal(cached.id, 2)
  assert.equal(calls.some(call => call.name === 'login'), false)
  const original = wx.request
  wx.request = options => options.url.endsWith('/me')
    ? options.success({ statusCode: 401, data: { detail: '身份失效' } }) : original(options)
  await assert.rejects(api.request('/me'), /身份失效/)
  wx.request = original
  const player = await api.ensurePlayer()
  const login = calls.find(call => call.name === 'request' && call.options.url.endsWith('/login'))
  assert.equal(login.options.header.Authorization, undefined)
  assert.equal(player.identity_mode, 'wechat')
  assert.equal(api.player().id, 1)
})

test('录音时长按每字 1 秒、最少 5 秒、最多 20 秒计算，发布校验限制咒语最多 20 字', async t => {
  const short = fixture(t, { task: { spell: '芝麻开门' } })
  const shortPage = short.loadPage('task', { id: '1' })
  await shortPage.loadTask()
  assert.equal(shortPage.data.maxSeconds, 5)
  assert.equal(shortPage.data.maxRecordingTime, '00:05')
  await shortPage.action()
  assert.equal(short.calls.find(call => call.name === 'record.start').options.duration, 5000)

  const medium = fixture(t, { task: { spell: '北京理工大学良乡校区东区' } })
  const mediumPage = medium.loadPage('task', { id: '1' })
  await mediumPage.loadTask()
  assert.equal(mediumPage.data.maxSeconds, 12)
  await mediumPage.action()
  assert.equal(medium.calls.find(call => call.name === 'record.start').options.duration, 12000)

  const createFixture = fixture(t)
  const createPage = createFixture.loadPage('create')
  await createPage.onShow()
  await createPage.choosePlace()
  createPage.onSpellInput({ detail: { value: '一二三四五六七八九十一二三四五六七八九十多' } })
  await createPage.publish()
  assert.match(createPage.data.fieldErrors.spell, /20/)
})

test('微信登录失败后重试使用新的原生登录凭证', async t => {
  const { api, calls, wx, storage } = fixture(t, { wx: { login: options => options.fail({ errMsg: 'login:fail' }) } })
  storage.set('game.player@' + api.SERVICE_URL, { id: 2, token: 'cached-token', identity_mode: 'wechat' })
  await assert.rejects(api.ensurePlayer(), error => error.errMsg === 'login:fail')
  assert.equal(api.player().token, 'cached-token')
  assert.equal(calls.some(call => call.name === 'request'), false)
  wx.login = options => options.success({ code: 'new-native-code' })
  await api.ensurePlayer()
  const login = calls.find(call => call.name === 'request')
  assert.equal(login.options.data.code, 'new-native-code')
})

test('缓存微信身份在新的运行周期也重新登录，原生空凭证不能发送到服务端', async t => {
  const { api, calls, wx, storage } = fixture(t, { wx: { login: options => options.success({}) } })
  storage.set('game.player@' + api.SERVICE_URL, { id: 1, token: 'previous-token', identity_mode: 'wechat' })
  await assert.rejects(api.ensurePlayer(), /未获取到微信登录凭证/)
  assert.equal(calls.some(call => call.name === 'request'), false)
  wx.login = options => options.success({ code: 'fresh-native-code' })
  await api.ensurePlayer()
  assert.equal(calls.find(call => call.name === 'request').options.data.code, 'fresh-native-code')
})

test('我发布的通过微信登录建立身份后再展示本人任务', async t => {
  const { loadPage, calls } = fixture(t)
  const page = loadPage('tasks')
  await page.loadTasks()
  assert.equal(calls.some(call => call.name === 'login'), false)
  await page.setMode({ currentTarget: { dataset: { mode: 'mine' } } })
  assert.equal(calls.some(call => call.name === 'login'), true)
  assert.equal(page.data.tasks[0].creator_id, 1)
})

test('点击结束录音时并行定位，录音停止后复用该次新定位上传', async t => {
  const { loadPage, recorder, emit, wx, calls, recording } = fixture(t)
  const page = loadPage('task', { id: '1' })
  await page.loadTask()
  await page.action()
  recorder.stop = () => {}
  let locating
  wx.getLocation = options => { calls.push({ name: 'finalLocation' }); locating = options }
  await page.action()
  await new Promise(resolve => setImmediate(resolve))
  assert.ok(locating)
  assert.equal(calls.some(call => call.name === 'uploadFile'), false)
  locating.success({ latitude: 0, longitude: 0, accuracy: 5 })
  emit('Stop', { tempFilePath: 'wxfile://recording.mp3', duration: 2000 })
  await page._submission
  assert.equal(calls.filter(call => call.name === 'finalLocation').length, 1)
  assert.equal(page.data.success, true)
})

test('录音编码期间定位失败，停止录音后提示错误并阻止上传', async t => {
  const { loadPage, wx, calls } = fixture(t)
  const page = loadPage('task', { id: '1' })
  await page.loadTask()
  await page.action()
  wx.getLocation = options => options.fail({ errMsg: '定位失败' })
  await page.action()
  await page._submission
  assert.equal(page.data.error, '定位失败')
  assert.equal(calls.some(call => call.name === 'uploadFile'), false)
})


test('多人任务个人成功后仍开放，重新进入也不能重复录音', async t => {
  const { loadPage, calls } = fixture(t, { task: { max_success_count: 3 } })
  const page = loadPage('task', { id: '1' })
  await page.loadTask()
  await page.action()
  await page.action()
  await page._submission
  assert.equal(page.data.task.status, 'open')
  assert.equal(page.data.task.success_count, 1)
  assert.equal(page.data.task.myCompleted, true)
  assert.equal(page.data.task.canChallenge, false)
  assert.equal(page.data.success, true)
  assert.equal(page.data.canEdit, false)
  assert.equal(page.data.phase, 'completed')
  await page.loadTask()
  await page.action()
  assert.equal(calls.filter(call => call.name === 'record.start').length, 1)
  assert.equal(page.data.task.status, 'open')
})

test('其他玩家已成功仍有名额时，当前玩家可继续打卡', async t => {
  const { loadPage, calls } = fixture(t, { task: { max_success_count: 3, success_count: 1 } })
  const page = loadPage('task', { id: '1' })
  await page.loadTask()
  assert.equal(page.data.task.progressText, '1 / 3 人已打卡')
  assert.equal(page.data.canEdit, false)
  await page.action()
  assert.equal(page.data.phase, 'recording')
  assert.equal(calls.filter(call => call.name === 'record.start').length, 1)
})

test('自定义任务半径用于录音前位置预检查', async t => {
  const { loadPage } = fixture(t, { task: { radius: 50 }, wx: {
    getLocation: options => options.success({ latitude: 40 / 6371008.8 * 180 / Math.PI, longitude: 0, accuracy: 5 })
  } })
  const page = loadPage('task', { id: '1' })
  await page.loadTask()
  await page.action()
  assert.equal(page.data.phase, 'recording')
  assert.equal(page.data.error, '')
})

test('本地到达截止时间后停止挑战，保留记录入口', async t => {
  const { loadPage, calls } = fixture(t, { task: { deadline: '2000-01-01T00:00:00Z' } })
  const page = loadPage('task', { id: '1' })
  await page.loadTask()
  await page.action()
  assert.equal(page.data.task.status, 'expired')
  assert.equal(page.data.task.statusText, '已结束')
  assert.equal(page.data.phase, 'completed')
  assert.equal(page.data.canEdit, false)
  assert.equal(calls.some(call => call.name === 'record.start'), false)
})

test('发布表单提交名额半径与带时区截止时间，编辑时正确回填', async t => {
  const { loadPage, calls } = fixture(t, { task: { radius: 50, max_success_count: 5, deadline: '2099-01-01T12:00:00Z' } })
  const edit = loadPage('create', { id: '1' })
  await edit._initialLoad
  assert.equal(edit.data.maxSuccessCount, '5')
  assert.equal(edit.data.radius, '50')
  assert.equal(edit.data.hasDeadline, true)
  await edit.publish()
  const patch = calls.find(call => call.name === 'request' && call.options.method === 'PATCH')
  assert.equal(patch.options.data.participant_limit, 5)
  assert.equal(patch.options.data.radius, 50)
  assert.equal(patch.options.data.deadline, '2099-01-01T12:00:00.000Z')
  const create = loadPage('create')
  await create.choosePlace()
  create.onSpellInput({ detail: { value: '芝麻开门' } })
  create.onCountInput({ detail: { value: '10' } })
  create.onRadiusInput({ detail: { value: '30' } })
  await create.publish()
  const post = calls.find(call => call.name === 'request' && call.options.method === 'POST' && call.options.url.endsWith('/tasks'))
  assert.equal(post.options.data.participant_limit, 10)
  assert.equal(post.options.data.radius, 30)
  assert.equal(post.options.data.deadline, null)
})

test('无效名额半径和截止时间在提交前提示，不发起发布请求', async t => {
  const { loadPage, calls } = fixture(t)
  const page = loadPage('create')
  await page.choosePlace()
  page.onSpellInput({ detail: { value: '芝麻开门' } })
  for (const change of [{ maxSuccessCount: '0' }, { maxSuccessCount: '1.5' }, { radius: '0' },
    { hasDeadline: true, deadlineDate: '2000-01-01', deadlineTime: '12:00' },
    { hasDeadline: true, deadlineDate: '2099-01-01', deadlineTime: '' }]) {
    page.setData({ maxSuccessCount: '1', radius: '10', hasDeadline: false, ...change })
    await page.publish()
    assert.ok(page.data.error)
  }
  assert.equal(calls.some(call => call.name === 'request' && call.options.url.endsWith('/tasks')), false)
})

test('详情在全部和本人记录之间切换，展示当前任务玩家头像', async t => {
  const { loadPage, api } = fixture(t)
  const page = loadPage('task', { id: '1' })
  await page.loadTask()
  const records = [
    { id: 3, task_id: 2, player_id: 1, nickname: '丙', created_at: '2026-01-01T00:00:00Z', spell: '一路顺风' },
    { id: 2, task_id: 1, player_id: 2, nickname: '乙', created_at: '2026-01-01T00:00:00Z', spell: '芝麻开门', avatar_url: '/api/players/2/avatar?version=1' },
    { id: 1, task_id: 1, player_id: 1, nickname: '甲', created_at: '2026-01-01T00:00:00Z', spell: '芝麻开门' }
  ]
  page.applyResult({ task: page.data.task, records })
  assert.deepEqual(Array.from(page.data.visibleRecords, record => record.id), [2, 1])
  assert.equal(page.data.visibleRecords[0].avatarSrc, api.SERVICE_URL + records[1].avatar_url)
  page.setRecordScope({ currentTarget: { dataset: { scope: 'mine' } } })
  assert.deepEqual(Array.from(page.data.visibleRecords, record => record.id), [1])
  assert.equal(page.data.recordCount, 1)
  page.setRecordScope({ currentTarget: { dataset: { scope: 'task' } } })
  assert.deepEqual(Array.from(page.data.visibleRecords, record => record.id), [2, 1])
})

test('地图推荐跳过本人已完成的开放任务', async t => {
  const { loadPage } = fixture(t, { tasks: [
    { id: 1, latitude: 0, longitude: 0, max_success_count: 3, success_count: 1, my_checkin_at: '2026-01-01T00:00:00Z' },
    { id: 2, latitude: 0.001, longitude: 0, max_success_count: 3, success_count: 1 }
  ] })
  const page = loadPage('index')
  await page.onShow()
  assert.equal(page.data.selected.id, 2)
  assert.equal(page.data.recommended, true)
})


test('设置页使用统一原生导航，不发起登录或网络请求', t => {
  const { loadPage, calls } = fixture(t)
  const page = loadPage('settings')
  page.onShow()
  assert.equal(calls.find(call => call.name === 'setNavigationBarColor').options.backgroundColor,
    require('../app.json').window.navigationBarBackgroundColor)
  assert.equal(calls.some(call => call.name === 'request' || call.name === 'login'), false)
})

test('不同页面同步统一导航外观，设置使用原生权限入口', async t => {
  const { loadPage, api, calls } = fixture(t)
  const settings = loadPage('settings')
  settings.onShow()
  const home = loadPage('index')
  await home.onShow()
  const again = loadPage('settings')
  again.onShow()
  assert.equal(api.isGlassTheme, undefined)
  assert.equal(settings.onThemeChange, undefined)
  await home.onShow()
  assert.equal(calls.filter(call => call.name === 'setTabBarStyle').at(-1).options.backgroundColor, '#ffffff')
  assert.equal(settings.data.error, '')
  assert.equal(again.data.error, '')
})


const v2Task = changes => ({ id: 1, creator_id: 1, creator_name: '甲', place_name: '地点', address: '', latitude: 0, longitude: 0,
  spell: '芝麻开门', created_at: '2026-01-01T00:00:00Z', status: 'active', lifecycle: 'active', version: 1, visibility: 'public',
  radius: 10, participant_limit: 1, participant_count: 0, checkin_count: 0, my_checkin_count: 0, can_checkin: true,
  allow_repeat: false, can_edit: true, ...changes })

test('V2请求声明协议并上传固定提交标识，任务视图区分满额与重复资格', async t => {
  const { api, calls, presentation } = fixture(t)
  await api.ensurePlayer()
  await api.request('/tasks')
  await api.upload(1, 'wxfile://recording.mp3', { latitude: 0, longitude: 0, accuracy: 5 }, 1, 'same-recording')
  const upload = calls.find(call => call.name === 'uploadFile').options
  assert.equal(upload.header['X-Client-Protocol'], '2')
  assert.equal(upload.formData.request_id, 'same-recording')
  assert.equal(calls.find(call => call.name === 'request').options.header['X-Client-Protocol'], '2')
  const task = presentation.taskView(v2Task({ participant_count: 1, checkin_count: 3, my_checkin_count: 3, allow_repeat: true }))
  assert.equal(task.canChallenge, true)
  assert.equal(task.myCompleted, true)
  assert.equal(task.progressText, '1 / 1 人已打卡')
  assert.equal(task.my_checkin_count, 3)
  assert.equal(presentation.taskView(v2Task({ status: 'deleted', can_checkin: false })).canChallenge, false)
})

test('半径滑块与输入同步，超区间保留原数值，非十进制整数阻止提交', async t => {
  const { loadPage, calls } = fixture(t)
  const page = loadPage('create')
  page.onRadiusSlide({ detail: { value: 55 } })
  assert.equal(page.data.radius, '55')
  page.onRadiusInput({ detail: { value: '500' } })
  assert.equal(page.data.radius, '500')
  assert.equal(page.data.radiusSlider, 100)
  await page.choosePlace()
  page.onSpellInput({ detail: { value: '芝麻开门' } })
  for (const value of ['', '1.5', '1e2', ' 10 ', 'abc', '9007199254740992']) {
    page.onRadiusInput({ detail: { value } })
    await page.publish()
    assert.ok(page.data.error)
  }
  assert.equal(calls.some(call => call.name === 'request' && call.options.method === 'POST' && call.options.url.endsWith('/tasks')), false)
})

test('定向发布按好友人数提交名额及重复开关，未选择接收者阻止发布', async t => {
  const { loadPage, calls } = fixture(t)
  const page = loadPage('create')
  await page.choosePlace()
  page.onSpellInput({ detail: { value: '芝麻开门' } })
  page.onVisibility({ detail: { value: 'directed' } })
  await page.publish()
  assert.match(page.data.error, /接收好友/)
  page.setData({ recipients: [{ id: 2, nickname: '乙' }, { id: 3, nickname: '丙' }] })
  page.onRepeatSwitch({ detail: { value: true } })
  await page.publish()
  const post = calls.find(call => call.name === 'request' && call.options.method === 'POST' && call.options.url.endsWith('/tasks')).options
  assert.deepEqual(JSON.parse(JSON.stringify(post.data.recipient_ids)), [2, 3])
  assert.equal(post.data.participant_limit, 2)
  assert.equal(post.data.allow_repeat, true)
  assert.equal(post.data.visibility, 'directed')
})

test('原生好友多选通过事件通道返回现存好友，延迟响应不更新卸载页面', async t => {
  const events = new Map()
  const emitted = []
  const channel = { on: (name, callback) => events.set(name, callback), emit: (...args) => emitted.push(args) }
  const { loadPage, api } = fixture(t, { channel })
  const friends = [{ id: 2, nickname: 'Alice' }, { id: 3, nickname: 'Bob' }]
  api.request = async () => { throw new Error('好友请求失败') }
  const page = loadPage('recipients')
  events.get('initial')([{ id: 2 }])
  await page.onShow()
  assert.equal(page.data.error, '好友请求失败')
  page.confirm()
  assert.equal(emitted.length, 0)
  api.request = async () => ({ friends })
  await page.loadFriends()
  assert.equal(page.data.error, '')
  assert.equal(page.data.friends[0].checked, true)
  page.onFriendSearchInput({ detail: { value: 'Bob' } })
  page.onToggleAll()
  assert.equal(page.data.selectedCount, 2)
  page.onSelection({ detail: { value: ['3', '999'] } })
  assert.equal(page.data.selectedCount, 2)
  page.confirm()
  assert.deepEqual(JSON.parse(JSON.stringify(emitted[0])), ['recipientsSelected', friends])
  let resolve
  api.request = () => new Promise(done => { resolve = done })
  const pending = page.loadFriends()
  await new Promise(done => setImmediate(done))
  page.onUnload()
  resolve({ friends: [] })
  await pending
  assert.equal(page.data.friends.length, 2)
})

test('收到任务与本人范围传给服务器，切换使旧响应失效', async t => {
  const { loadPage, api } = fixture(t)
  await api.ensurePlayer()
  const pending = []
  api.request = path => new Promise(resolve => pending.push({ path, resolve }))
  const page = loadPage('tasks')
  const received = page.setMode({ currentTarget: { dataset: { mode: 'received' } } })
  await new Promise(done => setImmediate(done))
  assert.equal(pending[0].path, '/tasks?scope=received')
  const mine = page.setMode({ currentTarget: { dataset: { mode: 'mine' } } })
  await new Promise(done => setImmediate(done))
  pending[1].resolve({ tasks: [], pending_count: 0 })
  await mine
  pending[0].resolve({ tasks: [v2Task({ visibility: 'directed' })], pending_count: 5 })
  await received
  assert.equal(page.data.tasks.length, 0)
  assert.equal(pending.length, 2)

})

test('接收者接受邀请后恢复挑战资格，重复点击不会提交两次决定', async t => {
  const { loadPage, api, calls } = fixture(t)
  await api.ensurePlayer()
  let accepted = false
  api.request = async (path, options) => {
    if (options) { accepted = true; calls.push({ name: 'decision', options }); return {} }
    return { task: v2Task({ creator_id: 2, visibility: 'directed', can_edit: false, assignment_state: accepted ? 'accepted' : 'pending', can_checkin: accepted }), records: [], next_cursor: null }
  }
  const page = loadPage('task', { id: '1' })
  await page.loadTask()
  assert.equal(page.data.task.canChallenge, false)
  const event = { currentTarget: { dataset: { decision: 'accepted' } } }
  await Promise.all([page.decideAssignment(event), page.decideAssignment(event)])
  assert.equal(calls.filter(call => call.name === 'decision').length, 1)
  assert.equal(page.data.task.canChallenge, true)
  assert.equal(page.data.task.assignment_state, 'accepted')
})

test('结束与删除二次确认、携带版本，隐藏后不发管理请求', async t => {
  const { loadPage, api } = fixture(t)
  await api.ensurePlayer()
  let confirm
  api.invoke = () => new Promise(resolve => { confirm = resolve })
  const mutations = []
  api.request = async (path, options) => {
    if (options) mutations.push({ path, options })
    return path.endsWith('/assignments') ? { assignments: [] } : { task: v2Task({ version: 4 }), records: [], next_cursor: null }
  }
  const page = loadPage('task', { id: '1' })
  await page.loadTask()
  const close = page.manageTask({ currentTarget: { dataset: { action: 'close' } } })
  confirm({ confirm: true })
  await close
  assert.equal(mutations[0].path, '/tasks/1/close')
  assert.equal(mutations[0].options.data.version, 4)
  const removal = page.manageTask({ currentTarget: { dataset: { action: 'delete' } } })
  page.onHide()
  confirm({ confirm: true })
  await removal
  assert.equal(mutations.length, 1)
})

test('录音断网后保留幂等键，重试恢复原结果并避免再次上传', async t => {
  const { loadPage, api, wx, storage } = fixture(t, { task: { creator_id: 2 } })
  const page = loadPage('task', { id: '1' })
  await page.loadTask()
  let key
  api.upload = async (taskId, file, position, version, requestId) => { key = requestId; throw new Error('network') }
  await page.action()
  await page.action()
  await page._submission
  assert.equal(page.data.pendingUpload, true)
  assert.equal(api.pendingCheckin(1).requestId, key)
  assert.ok(storage.get('game.pendingCheckin@' + api.SERVICE_URL))
  let uploaded = 0
  api.upload = async () => { uploaded++; throw new Error('unexpected upload') }
  api.request = async path => {
    assert.equal(path, '/checkins/by-request/' + key)
    return { task: v2Task({ creator_id: 2, allow_repeat: true, my_checkin_count: 1, participant_count: 1, checkin_count: 1 }), records: [], next_cursor: null }
  }
  await page.retryPending()
  assert.equal(uploaded, 0)
  assert.equal(page.data.pendingUpload, false)
  assert.equal(api.pendingCheckin(1), null)
  assert.equal(page.data.task.canChallenge, true)
})

test('查询无结果时等待用户确认，重传使用原音频与幂等键', async t => {
  const { loadPage, api } = fixture(t, { task: { creator_id: 2 } })
  await api.ensurePlayer()
  api.saveCheckin({ taskId: 1, requestId: 'saved', filePath: 'wxfile://saved', version: 3, position: { latitude: 0, longitude: 0, accuracy: 5 } })
  const page = loadPage('task', { id: '1' })
  await page.loadTask()
  api.request = async () => { const error = new Error('not yet'); error.statusCode = 404; throw error }
  const uploads = []
  api.upload = async (...args) => { uploads.push(args); return { task: v2Task(), records: [], next_cursor: null } }
  await page.retryPending()
  assert.equal(page.data.pendingState, 'ready')
  assert.equal(uploads.length, 0)
  await page.resubmitPending()
  assert.equal(uploads.length, 1)
  assert.equal(uploads[0][1], 'wxfile://saved')
  assert.equal(uploads[0][3], 3)
  assert.equal(uploads[0][4], 'saved')
})

test('查询不到打卡记录且原录音失效时提示状态，不发起上传', async t => {
  const { loadPage, api, wx } = fixture(t)
  await api.ensurePlayer()
  api.saveCheckin({ taskId: 1, requestId: 'expired', filePath: 'wxfile://expired', version: 1, position: { latitude: 0, longitude: 0, accuracy: 5 } })
  const page = loadPage('task', { id: '1' })
  await page.loadTask()
  wx.getFileSystemManager = () => ({ stat: options => options.fail({ errMsg: 'stat:fail file not found' }) })
  api.request = async () => { throw Object.assign(new Error('not yet'), { statusCode: 404 }) }
  let uploads = 0
  api.upload = async () => { uploads += 1 }
  await page.retryPending()
  assert.equal(uploads, 0)
  assert.equal(page.data.pendingState, 'expired')
  assert.equal(page.data.pendingUpload, true)
  assert.equal(page.data.phase, 'idle')
  assert.equal(api.pendingCheckin(1).requestId, 'expired')
})

test('打卡位置授权与常见微信接口错误给出面向用户的提示', async t => {
  const { loadPage, api } = fixture(t, { wx: {
    getSetting: options => options.success({ authSetting: { 'scope.userLocation': false } })
  } })
  const page = loadPage('task', { id: '1' })
  await page.loadTask()
  await page.locate()
  assert.equal(page.data.errorArea, 'location')
  assert.equal(page.data.permissionScope, 'scope.userLocation')
  assert.match(page.data.error, /位置权限/)
  assert.match(api.errorText({ errMsg: 'request:fail timeout' }), /请求超时/)
  assert.match(api.errorText({ errMsg: 'requirePrivacyAuthorize:fail privacy permission is not authorized' }), /隐私保护指引/)
  assert.match(api.errorText(Object.assign(new Error('请求失败（HTTP 502）'), { statusCode: 502 })), /服务暂时不可用/)
})

test('任务记录分页切换范围使旧页失效，本人历次在服务器分页', async t => {
  const { loadPage, api } = fixture(t)
  await api.ensurePlayer()
  const pending = []
  api.request = async path => path.includes('/records?') ? new Promise(resolve => pending.push({ path, resolve }))
    : path.endsWith('/assignments') ? { assignments: [] } : { task: v2Task(), records: [], next_cursor: null }
  const page = loadPage('task', { id: '1' })
  await page.loadTask()
  const old = page.setRecordScope({ currentTarget: { dataset: { scope: 'task' } } })
  const current = page.setRecordScope({ currentTarget: { dataset: { scope: 'mine' } } })
  assert.equal(pending[1].path, '/tasks/1/records?scope=mine')
  pending[1].resolve({ records: [{ id: 8, ordinal: 3, created_at: '2026-01-01T00:00:00Z' }], next_cursor: 8, visible_record_count: 22 })
  await current
  pending[0].resolve({ records: [], next_cursor: null, visible_record_count: 0 })
  await old
  assert.equal(page.data.visibleRecords[0].ordinal, 3)
  assert.equal(page.data.recordCount, 22)
  const more = page.loadMoreRecords()
  assert.equal(pending[2].path, '/tasks/1/records?scope=mine&before=8')
  pending[2].resolve({ records: [{ id: 7, ordinal: 2, created_at: '2026-01-01T00:00:00Z' }], next_cursor: null, visible_record_count: 22 })
  await more
  assert.equal(page.data.visibleRecords.length, 2)
})

test('排行切换双指标使旧请求失效，错误不展示过期榜单', async t => {
  const { loadPage, api } = fixture(t)
  await api.ensurePlayer()
  const pending = []
  api.request = path => new Promise(resolve => pending.push({ path, resolve }))
  const page = loadPage('rankings')
  const old = page.onShow()
  await new Promise(done => setImmediate(done))
  const current = page.setMetric({ currentTarget: { dataset: { metric: 'checkins' } } })
  await new Promise(done => setImmediate(done))
  assert.equal(pending[1].path, '/rankings?metric=checkins')
  pending[1].resolve({ players: [{ id: 1, rank: 1, score: 3, completed_task_count: 1, checkin_count: 3 }],
    my_rank: { id: 1, rank: 1, score: 3, completed_task_count: 1, checkin_count: 3 }, total_count: 1, limit: 10, metric: 'checkins' })
  await current
  pending[0].resolve({ players: [], my_rank: null, total_count: 0, limit: 10 })
  await old
  assert.equal(page.data.myRank.score, 3)
  assert.equal(page.data.metricText, '累计打卡次数')
})


test('打卡冲突后任务已不可见，刷新清空详情且不产生空对象异常', async t => {
  const { loadPage, api } = fixture(t, { task: { creator_id: 2 } })
  const page = loadPage('task', { id: '1' })
  await page.loadTask()
  api.upload = async () => { const error = new Error('任务已变化'); error.statusCode = 409; throw error }
  api.request = async () => { const error = new Error('任务无权查看'); error.statusCode = 404; throw error }
  await page.action()
  await page.action()
  await page._submission
  assert.equal(page.data.task, null)
  assert.equal(page.data.phase, 'completed')
  assert.match(page.data.error, /任务已变化/)
})


test('同页中断后连续重试等待原Stop，旧音频丢弃后再开启新录音', async t => {
  const { loadPage, recorder, emit, calls } = fixture(t)
  const page = loadPage('task', { id: '1' })
  await page.loadTask()
  await page.action()
  const stop = recorder.stop
  recorder.stop = () => calls.push({ name: 'delayed.stop' })
  emit('InterruptionBegin')
  for (let attempt = 0; attempt < 2; attempt += 1) {
    await page.action()
    assert.match(page.data.error, /上一段录音正在停止/)
    assert.equal(calls.filter(call => call.name === 'record.start').length, 1)
  }
  page.interruptRecording()
  assert.equal(calls.filter(call => call.name === 'delayed.stop').length, 1)
  emit('Stop', { tempFilePath: 'wxfile://discarded.mp3', duration: 2000 })
  assert.equal(calls.some(call => call.name === 'uploadFile'), false)
  recorder.stop = stop
  await page.action()
  assert.equal(page.data.phase, 'recording')
  assert.equal(calls.filter(call => call.name === 'record.start').length, 2)
})

test('录音停止按发起者执行，开始失败释放占用，停止事件可启动下一段', t => {
  const { recording, recorder, emit, calls } = fixture(t)
  const first = {}, next = {}
  const start = recorder.start
  recorder.start = () => { throw new Error('启动失败') }
  assert.throws(() => recording.startRecorder(first, {}, {}, () => true), /启动失败/)
  recorder.start = start
  let stopped = 0
  const handlers = { Start() {}, Stop() {
    stopped += 1
    recording.startRecorder(next, {}, { Start() {}, Stop() {} }, () => true)
  } }
  recording.startRecorder(first, {}, handlers, () => true)
  recording.stopRecorder(next)
  assert.equal(calls.filter(call => call.name === 'record.stop').length, 0)
  recording.stopRecorder(first)
  assert.equal(stopped, 1)
  assert.equal(calls.filter(call => call.name === 'record.start').length, 2)
  emit('Stop', {})
})

test('昵称和头像更新各自保存资料字段并保留完整登录会话', async t => {
  const { api, wx, storage } = fixture(t)
  await api.ensurePlayer()
  storage.set('game.player@' + api.SERVICE_URL, { ...api.player(), avatar_url: '/before', extra: '保留资料' })
  wx.request = options => {
    assert.deepEqual(Object.keys(options.data), ['nickname'])
    options.success({ statusCode: 200, data: { nickname: options.data.nickname, token: 'other', avatar_url: '/other' } })
  }
  await api.updatePlayerProfile({ nickname: '修改昵称', token: 'input-token' })
  assert.equal(api.player().nickname, '修改昵称')
  assert.equal(api.player().avatar_url, '/before')
  assert.equal(api.player().token, 'test-player-token')
  wx.uploadFile = options => options.success({ statusCode: 200,
    data: JSON.stringify({ avatar_url: '/new', token: 'other', nickname: '其他昵称' }) })
  await api.uploadAvatar('wxfile://avatar.jpg')
  assert.equal(api.player().avatar_url, '/new')
  assert.equal(api.player().nickname, '修改昵称')
  assert.equal(api.player().token, 'test-player-token')
  assert.equal(api.player().extra, '保留资料')
})


test('资料页刷新与头像选择返回保留未保存的昵称草稿', async t => {
  const { loadPage } = fixture(t)
  const page = loadPage('profile-edit')
  await page.loadProfile()
  page.onNicknameInput({ detail: { value: '编辑中的昵称' } })
  await page.onPullDownRefresh()
  assert.equal(page.data.nickname, '编辑中的昵称')
  page.onHide()
  await page.onShow()
  assert.equal(page.data.nickname, '编辑中的昵称')
  assert.equal(page.data.player.nickname, '甲')
  await page.saveNickname()
  assert.equal(page.data.player.nickname, '编辑中的昵称')
})

test('保存空白昵称显示填写提示并保留编辑状态', async t => {
  const { loadPage, calls } = fixture(t)
  const page = loadPage('profile-edit')
  await page.loadProfile()
  page.onNicknameInput({ detail: { value: '   ' } })
  await page.saveNickname()
  assert.equal(page.data.error, '请输入昵称')
  assert.equal(page.hasNicknameChanges(), true)
  assert.equal(page.data.saving, false)
  assert.equal(calls.some(call => call.name === 'request' && call.options.method === 'PATCH'), false)
})

for (const initialDenied of [true, false]) {
  for (const name of ['index', 'tasks', 'create', 'task']) {
    test(name + (initialDenied ? '已拒绝权限' : '首次拒绝权限') + '后提供设置入口并可重试', async t => {
      const scope = name === 'task' ? 'scope.record' : 'scope.userLocation'
      const authSetting = { 'scope.record': true, 'scope.userLocation': true }
      if (initialDenied) authSetting[scope] = false
      else delete authSetting[scope]
      const { loadPage, calls } = fixture(t, { wx: {
        getSetting: options => options.success({ authSetting }),
        authorize: options => { authSetting[options.scope] = false; options.fail({ errMsg: 'authorize:fail auth deny' }) }
      } })
      const page = loadPage(name, name === 'task' ? { id: '1' } : {})
      if (name === 'task') await page.loadTask()
      const run = () => name === 'task' ? page.action() : name === 'create' ? page.choosePlace() : page.locate()
      await run()
      assert.equal(page.data.permissionScope, scope)
      const field = ['index', 'tasks'].includes(name) ? 'locationError' : 'error'
      assert.match(page.data[field], /权限.*权限设置/)
      const markup = fs.readFileSync(path.join(__dirname, '../pages/' + name + '/index.wxml'), 'utf8')
      assert.match(markup, /wx:if="{{permissionScope}}"[^>]*open-type="openSetting"[^>]*bindopensetting="onPermissionSettings"/)
      if (name === 'task') { page.onHide(); page.onShow(); await page.loadTask() }
      page.onPermissionSettings({ detail: { authSetting } })
      assert.equal(page.data.permissionScope, scope)
      assert.match(page.data[field], /权限设置/)
      authSetting[scope] = true
      page.onPermissionSettings({ detail: { authSetting } })
      assert.equal(page.data.permissionScope, '')
      assert.equal(page.data[field], '')
      await run()
      if (name === 'task') assert.equal(page.data.phase, 'recording')
      else if (name === 'create') assert.ok(page.data.place)
      else assert.equal(page.data.hasLocation, true)
      assert.equal(calls.some(call => call.name === 'record.start'), name === 'task')
    })
  }
}


test('定向任务的接收者响应在隐藏、卸载或新详情加载后失效', async t => {
  for (const action of ['hide', 'unload', 'refresh']) {
    const { loadPage, api } = fixture(t)
    await api.ensurePlayer()
    const pending = []
    api.request = async path => path.endsWith('/assignments')
      ? new Promise(resolve => pending.push(resolve))
      : { task: v2Task({ visibility: 'directed' }), records: [], next_cursor: null }
    const page = loadPage('task', { id: '1' })
    const first = page.loadTask()
    await new Promise(resolve => setImmediate(resolve))
    assert.equal(pending.length, 1)
    if (action === 'refresh') {
      const second = page.loadTask()
      await new Promise(resolve => setImmediate(resolve))
      pending[1]({ assignments: [{ player_id: 3, state: 'accepted' }] })
      await second
    } else if (action === 'hide') page.onHide()
    else page.onUnload()
    pending[0]({ assignments: [{ player_id: 2, state: 'pending' }] })
    await first
    assert.equal(page.data.assignments.length, action === 'refresh' ? 1 : 0)
    if (action === 'refresh') assert.equal(page.data.assignments[0].player_id, 3)
  }
})

test('个人主页展示最近两条记录，三个统计项进入对应详情并可进入资料编辑', async t => {
  const { loadPage, api, calls, wx } = fixture(t)
  api.request = async () => ({ id: 1, nickname: '甲', checkin_count: 5, records: personalRecords(5), next_cursor: null })
  const page = loadPage('profile')
  await page.loadProfile()
  assert.deepEqual(Array.from(page.data.records, record => record.id), [5, 4])
  assert.equal(page.data.player.checkin_count, 5)
  page.openProfileEditor()
  assert.equal(calls.at(-1).options.url, '/pages/profile-edit/index')
  await page.openPublishedTasks()
  assert.equal(calls.at(-1).options.url, '/pages/friend-profile/index?owner=me&view=published')
  await page.openCompletedTasks()
  assert.equal(calls.at(-1).options.url, '/pages/friend-profile/index?owner=me&view=completed')
  await page.openAllRecords()
  assert.equal(calls.at(-1).options.url, '/pages/friend-profile/index?owner=me&view=records')
})

test('发布任务详情使用本人范围，任务可进入详情', async t => {
  const { loadPage, calls } = fixture(t, { tasks: [{ id: 5, title: '发布任务详情' }] })
  const page = loadPage('friend-profile', { owner: 'me', view: 'published' })
  await page.onShow()
  assert.equal(page.data.tasks.length, 1)
  assert.equal(page.data.tasks[0].title, '发布任务详情')
  assert.ok(calls.some(call => call.name === 'setNavigationBarTitle' && call.options.title === '发布任务'))
  page.openTask({ currentTarget: { dataset: { id: 5 } } })
  assert.equal(calls.at(-1).options.url, '/pages/task/index?id=5')
  await page.removeFriend()
  assert.equal(calls.some(call => call.name === 'showModal'), false)
})

test('完成任务详情跨页去重并保留最近打卡信息，打卡次数详情保留每次记录', async t => {
  const { loadPage, api } = fixture(t)
  api.request = async url => ({ id: 1, nickname: '甲', checkin_count: 5, completed_task_count: 3,
    records: url.includes('?')
      ? [{ id: 2, task_id: 2, created_at: '2026-01-01' }, { id: 1, task_id: 1, created_at: '2026-01-01' }]
      : [{ id: 5, task_id: 3, created_at: '2026-01-03' }, { id: 4, task_id: 3, created_at: '2026-01-02' }, { id: 3, task_id: 2, created_at: '2026-01-02' }],
    next_cursor: url.includes('?') ? null : 3 })
  const completed = loadPage('friend-profile', { owner: 'me', view: 'completed' })
  await completed.onShow()
  assert.deepEqual(Array.from(completed.data.records, record => record.id), [5, 3])
  await completed.onReachBottom()
  assert.deepEqual(Array.from(completed.data.records, record => record.id), [5, 3, 1])
  assert.equal(completed.data.hasMore, false)
  const records = loadPage('friend-profile', { owner: 'me', view: 'records' })
  await records.onShow()
  await records.onReachBottom()
  assert.deepEqual(Array.from(records.data.records, record => record.id), [5, 4, 3, 2, 1])
})

test('发布任务详情按最新发布排序并展示两组标签', async t => {
  const { loadPage, api } = fixture(t)
  const tasks = Array.from({ length: 9 }, (_, index) => ({ id: index + 3, title: '任务' + (index + 3), created_at: '2026-01-01', status: 'open', can_checkin: true }))
  const paths = []
  api.request = async url => { paths.push(url); return { tasks } }
  const page = loadPage('friend-profile', { owner: 'me', view: 'published' })
  await page.loadProfile()
  assert.deepEqual(paths, ['/tasks?scope=mine'])
  assert.equal(page.data.tasks.length, 9)
  assert.deepEqual(Array.from(page.data.tasks, task => task.id), [11, 10, 9, 8, 7, 6, 5, 4, 3])
  assert.equal(page.data.tasks[0].statusText, '进行中')
  assert.equal(page.data.tasks[0].completionText, '未打卡')
  assert.equal(page.data.tasks[0].completionClass, 'unchecked')
})

test('设置资料入口、隐私指引和关于信息使用对应原生能力', async t => {
  const { loadPage, wx, calls } = fixture(t)
  wx.navigateTo = options => { calls.push({ name: 'navigateTo', options }); options.success({}) }
  wx.openPrivacyContract = options => { calls.push({ name: 'openPrivacyContract', options }); options.success({}) }
  wx.getAccountInfoSync = () => ({ miniProgram: { version: '1.2.3' } })
  const page = loadPage('settings')
  page.onShow()
  await page.openProfileEditor()
  assert.equal(calls.at(-1).options.url, '/pages/profile-edit/index')
  await page.openPrivacyContract()
  assert.equal(calls.at(-1).name, 'openPrivacyContract')
  await page.openAbout()
  const modal = calls.findLast(call => call.name === 'showModal')
  assert.equal(modal.options.title, '关于小程序')
  assert.ok(modal.options.content.includes('1.2.3'))
  assert.equal(modal.options.showCancel, false)
})

test('设置原生操作失败显示错误，重试成功清除错误，卸载后忽略结果', async t => {
  const { loadPage, wx } = fixture(t)
  const page = loadPage('settings')
  wx.openPrivacyContract = options => options.fail({ errMsg: 'openPrivacyContract:fail' })
  await page.openPrivacyContract()
  assert.ok(page.data.error)
  wx.openPrivacyContract = options => options.success({})
  await page.openPrivacyContract()
  assert.equal(page.data.error, '')
  page.onActionError({ detail: { errMsg: 'openSetting:fail' } })
  assert.ok(page.data.error)
  let pending
  wx.openPrivacyContract = options => { pending = options }
  const opening = page.openPrivacyContract()
  page.onUnload()
  pending.fail({ errMsg: 'openPrivacyContract:fail' })
  await opening
})

test('永久删除确认说明成绩撤销，成功后清空详情并返回', async t => {
  const { loadPage, api, calls } = fixture(t)
  await api.ensurePlayer()
  let confirmation
  api.invoke = async (name, options) => { confirmation = options.content; return { confirm: true } }
  api.request = async (path, options) => options ? { deleted: true } : { task: v2Task(), records: [], next_cursor: null }
  const page = loadPage('task', { id: '1' })
  await page.loadTask()
  await page.manageTask({ currentTarget: { dataset: { action: 'delete' } } })
  assert.match(confirmation, /无法恢复/)
  assert.match(confirmation, /成绩.*撤销/)
  assert.equal(page.data.task, null)
  assert.equal(page.data.visibleRecords.length, 0)
  assert.equal(page.data.canManage, false)
  assert.ok(calls.some(call => call.name === 'navigateBack'))
})

test('任务失效后清除待提交缓存，较早的记录响应无法回填页面', async t => {
  const { loadPage, api } = fixture(t)
  await api.ensurePlayer()
  api.saveCheckin({ taskId: 1, requestId: 'deleted-task-recording' })
  api.request = async () => ({ task: v2Task(), records: [], next_cursor: null })
  const page = loadPage('task', { id: '1' })
  await page.loadTask()
  let resolveRecords
  api.request = () => new Promise(resolve => { resolveRecords = resolve })
  const pending = page.loadRecords()
  api.request = async () => { const error = new Error('任务不存在'); error.statusCode = 404; throw error }
  await page.loadTask()
  resolveRecords({ records: [{ id: 1, created_at: '2026-01-01' }], visible_record_count: 1, next_cursor: null })
  await pending
  assert.equal(page.data.task, null)
  assert.equal(page.data.visibleRecords.length, 0)
  assert.equal(page.data.recordCount, 0)
  assert.equal(page.data.recordsLoading, false)
  assert.equal(api.pendingCheckin(1), null)
})

test('任务页两个多选框互斥展开，筛选后保留选择并可关闭', async t => {
  const { loadPage } = fixture(t)
  const page = loadPage('tasks')
  await page.onShow()
  const event = group => ({ currentTarget: { dataset: { group } } })
  assert.equal(page.data.filters[0].options[1].checked, false)
  page.toggleFilter(event('participation'))
  assert.equal(page.data.activeFilter, 'participation')
  page.onFilterChange({ ...event('participation'), detail: { value: ['open', 'ended'] } })
  assert.equal(page.data.filters[0].options[1].checked, true)
  assert.equal(page.data.activeFilter, 'participation')
  page.toggleFilter(event('completion'))
  assert.equal(page.data.activeFilter, 'completion')
  page.closeFilters()
  assert.equal(page.data.activeFilter, '')
  page.toggleFilter(event('participation'))
  page.toggleFilter(event('participation'))
  assert.equal(page.data.activeFilter, '')
  page.toggleFilter(event('completion'))
  page.onHide()
  assert.equal(page.data.activeFilter, '')
})

test('自定义排序覆盖距离、发布时间、结束时间、截止时间、人数和本人次数的双向顺序', async t => {
  const { loadPage } = fixture(t, { tasks: [
    { id: 1, latitude: 0, created_at: '2026-01-01', status: 'completed', closed_at: '2026-01-04', deadline: '2026-01-07', success_count: 1, my_checkin_count: 3 },
    { id: 2, latitude: 1, created_at: '2026-01-03', status: 'completed', closed_at: '2026-01-05', deadline: '2026-01-06', success_count: 3, my_checkin_count: 1 },
    { id: 3, latitude: 2, created_at: '2026-01-02', status: 'completed', closed_at: '2026-01-06', deadline: '2026-01-08', success_count: 2, my_checkin_count: 2 },
    { id: 4, latitude: 3, created_at: '2026-01-04', status: 'open', deadline: null, success_count: 0, my_checkin_count: 0 }
  ] })
  const page = loadPage('tasks')
  page.onFilterChange({ currentTarget: { dataset: { group: 'participation' } }, detail: { value: ['open', 'ended'] } })
  await page.onShow()
  const expected = {
    distance_asc: [1, 2, 3, 4], distance_desc: [4, 3, 2, 1],
    created: [4, 2, 3, 1], created_asc: [1, 3, 2, 4],
    ended: [3, 2, 1, 4], ended_asc: [1, 2, 3, 4],
    deadline_asc: [2, 1, 3, 4], deadline_desc: [3, 1, 2, 4],
    participants_asc: [4, 1, 3, 2], participants_desc: [2, 3, 1, 4],
    checkins_asc: [4, 2, 3, 1], checkins_desc: [1, 3, 2, 4]
  }
  assert.equal(page.data.sortOptions.length, 13)
  for (const [value, ids] of Object.entries(expected)) {
    const index = page.data.sortOptions.findIndex(option => option.value === value)
    page.toggleFilter({ currentTarget: { dataset: { group: 'sort' } } })
    assert.equal(page.data.activeFilter, 'sort')
    page.onSortChange({ currentTarget: { dataset: { index } } })
    assert.deepEqual(Array.from(page.data.tasks, task => task.id), ids, value)
    assert.equal(page.data.activeFilter, '')
  }
})

test('距离排序未定位时保持稳定，同值任务按编号倒序，排序变化重置展示批次', async t => {
  const { loadPage } = fixture(t, { tasks: manyTasks(25), wx: { getLocation: options => options.fail({ errMsg: '定位失败' }) } })
  const page = loadPage('tasks')
  await page.onShow()
  page.onReachBottom()
  assert.equal(page.data.tasks.length, 25)
  const index = page.data.sortOptions.findIndex(option => option.value === 'distance_desc')
  page.onSortChange({ currentTarget: { dataset: { index } } })
  assert.equal(page.data.hasLocation, false)
  assert.equal(page.data.tasks.length, 20)
  assert.deepEqual(Array.from(page.data.tasks.slice(0, 3), task => task.id), [25, 24, 23])
  assert.equal(page.data.hasMore, true)
})

test('两个榜单接收服务端有效人数上限，页面统一显示前十名并保留本人全局排名', async t => {
  for (const metric of ['completed_tasks', 'checkins']) {
    for (const limit of [10, 50]) {
      const { loadPage, wx } = fixture(t)
      const players = Array.from({ length: Math.min(limit, 20) }, (_, index) => ({
        id: index + 2, nickname: '玩家' + index, rank: index + 1,
        completed_task_count: 25 - index, checkin_count: (25 - index) * 2,
        score: (25 - index) * (metric === 'checkins' ? 2 : 1)
      }))
      const request = wx.request
      wx.request = options => options.url.includes('/api/rankings') ? options.success({ statusCode: 200, data: {
        players, metric, limit, total_count: 25,
        my_rank: { id: 1, rank: 25, completed_task_count: 1, checkin_count: 2, score: metric === 'checkins' ? 2 : 1 }
      } }) : request(options)
      const page = loadPage('rankings')
      page.setData({ metric })
      await page.onShow()
      assert.equal(page.data.error, '')
      assert.equal(page.data.players.length, 10)
      assert.deepEqual(Array.from(page.data.players, player => player.rank), [1, 2, 3, 4, 5, 6, 7, 8, 9, 10])
      assert.equal(page.data.limit, 10)
      assert.equal(page.data.myRank.rank, 25)
      assert.equal(page.data.totalCount, 25)
    }
  }
})

test('进入可打卡任务自动定位一次，成功折叠定位区且可手动展开', async t => {
  const { loadPage, calls } = fixture(t)
  const page = loadPage('task', { id: '1' })
  await page.onShow()
  assert.equal(calls.filter(call => call.name === 'getLocation').length, 1)
  assert.equal(page.data.withinRadius, true)
  assert.equal(page.data.locationExpanded, false)
  page.toggleLocation()
  assert.equal(page.data.locationExpanded, true)
  page.toggleLocation()
  assert.equal(page.data.locationExpanded, false)
})

test('自动定位失败或范围不符时展开定位区，重新定位成功后折叠', async t => {
  const { loadPage, wx } = fixture(t, { wx: { getLocation: options => options.fail({ errMsg: '定位失败' }) } })
  const page = loadPage('task', { id: '1' })
  await page.onShow()
  assert.equal(page.data.errorArea, 'location')
  assert.equal(page.data.error, '定位失败')
  assert.equal(page.data.locationExpanded, true)
  wx.getLocation = options => options.success({ latitude: 1, longitude: 0, accuracy: 5 })
  await page.locate()
  assert.equal(page.data.locationState, 'outside')
  assert.equal(page.data.locationExpanded, true)
  page.toggleLocation()
  assert.equal(page.data.locationExpanded, true)
  wx.getLocation = options => options.success({ latitude: 0, longitude: 0, accuracy: 5 })
  await page.locate()
  assert.equal(page.data.error, '')
  assert.equal(page.data.withinRadius, true)
  assert.equal(page.data.locationExpanded, false)
})

test('自动定位返回时页面已退出，位置结果不会更新或启动录音', async t => {
  let callback
  const { loadPage, calls } = fixture(t, { wx: { getLocation: options => { callback = options } } })
  const page = loadPage('task', { id: '1' })
  const showing = page.onShow()
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(page.data.locating, true)
  page.onHide()
  callback.success({ latitude: 0, longitude: 0, accuracy: 5 })
  await showing
  assert.equal(page.data.withinRadius, false)
  assert.equal(page.data.locationExpanded, true)
  assert.equal(page.data.locating, false)
  assert.equal(calls.some(call => call.name === 'record.start'), false)
})

test('第一步校验成功后，点按和长按直接开始录音且不再请求启动定位', async t => {
  for (const hold of [false, true]) {
    const { loadPage, wx, calls } = fixture(t)
    const page = loadPage('task', { id: '1' })
    await page.onShow()
    assert.equal(page.data.withinRadius, true)
    const locationCount = calls.filter(call => call.name === 'getLocation').length
    wx.getLocation = () => { throw new Error('录音启动重复请求定位') }
    wx.createSelectorQuery = () => ({
      select: () => ({
        boundingClientRect: callback => ({ exec: () => callback({ left: 100 }) })
      })
    })
    if (hold) await page.startHoldRecording({ touches: [{ identifier: 1, clientX: 120 }] })
    else await page.action()
    assert.equal(page.data.error, '')
    assert.equal(page.data.phase, 'recording')
    assert.equal(page.data.holdRecording, hold)
    assert.equal(calls.filter(call => call.name === 'getLocation').length, locationCount)
    assert.equal(calls.filter(call => call.name === 'record.start').length, 1)
  }
})

test('录音计时以本地时间差跨秒刷新，同一秒内不重复更新界面', async t => {
  let now = 10000
  const { loadPage, timers } = fixture(t, { Date: class extends Date { static now() { return now } } })
  const page = loadPage('task', { id: '1' })
  await page.loadTask()
  await page.action()
  const timer = Array.from(timers)[0]
  assert.equal(timer.interval, 100)
  const updates = []
  const setData = page.setData.bind(page)
  page.setData = value => { updates.push(value); setData(value) }
  const start = now
  for (const offset of [0, 995, 1005, 1100, 1990, 2005, 2100, 2990, 3005]) {
    now = start + offset
    timer()
  }
  assert.deepEqual(updates.map(value => value.recordingTime), ['00:01', '00:02', '00:03'])
  assert.equal(page.data.seconds, 3)
  now = start + 5200
  timer()
  assert.equal(page.data.seconds, 5)
  assert.equal(page.data.recordingTime, '00:05')
  page.onHide()
  assert.equal(timers.size, 0)
})


test('开放地点：地图和列表查询可见任务并展示其他创建者的打卡点', async t => {
  const { loadPage, api } = fixture(t)
  const paths = []
  api.request = async path => {
    paths.push(path)
    return { tasks: [v2Task({ creator_id: 2 })] }
  }
  for (const name of ['index', 'tasks']) {
    const page = loadPage(name)
    await page.loadTasks()
    assert.equal(page.data.tasks[0].creator_id, 2)
    assert.equal(page.data.tasks[0].canChallenge, true)
  }
  assert.deepEqual(paths, ['/tasks?scope=available', '/tasks?scope=available'])
})

test('开放地点：发布和编辑保留名额及固定口令，拒绝无效人数', async t => {
  const { loadPage, api, calls } = fixture(t, { task: v2Task({ spell: '今日打卡完成', participant_limit: 4 }) })
  const page = loadPage('create')
  await page.choosePlace()
  page.onParticipantLimitChange({ detail: { value: '2' } })
  await page.publish()
  const post = calls.find(call => call.name === 'request' && call.options.method === 'POST' && call.options.url.endsWith('/tasks')).options
  assert.equal(post.data.participant_limit, 2)
  assert.equal(post.data.visibility, 'public')
  assert.equal(post.data.spell, '今日打卡完成')
  assert.equal(post.data.title, post.data.place_name)
  const editing = loadPage('create', { id: '1' })
  await editing._initialLoad
  assert.equal(editing.data.participantLimit, 4)
  editing.onParticipantLimitChange({ detail: { value: '0' } })
  await editing.publish()
  assert.ok(editing.data.fieldErrors.participantLimit)
  editing.onParticipantLimitChange({ detail: { value: '3' } })
  await editing.publish()
  const patch = calls.find(call => call.name === 'request' && call.options.method === 'PATCH').options
  assert.equal(patch.data.participant_limit, 3)
})

test('开放地点：他人任务允许录音打卡并隐藏管理入口', async t => {
  const { loadPage, calls } = fixture(t, { task: v2Task({ creator_id: 2 }) })
  const page = loadPage('task', { id: '1' })
  await page.loadTask()
  assert.equal(page.data.canManage, false)
  assert.equal(page.data.canEdit, false)
  await page.action()
  assert.equal(page.data.phase, 'recording')
  await page.action()
  await page._submission
  assert.ok(calls.some(call => call.name === 'uploadFile'))
})
