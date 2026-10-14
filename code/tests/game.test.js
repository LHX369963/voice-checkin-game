// AI-created: company=OpenAI; model=unknown; agent=Codex; date=2026-10-14
const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const vm = require('node:vm')

function fixture(t, overrides = {}) {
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
    latitude: 0, longitude: 0, spell: '芝麻开门', status: 'open', winner_name: null, created_at: '2026-01-01T00:00:00Z', ...overrides.task }
  const player = { id: 1, nickname: '甲', token: 'development-test-token' }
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
    getLocation: invoke('getLocation', { latitude: 0, longitude: 0, accuracy: 5 }),
    chooseLocation: invoke('chooseLocation', { latitude: 0, longitude: 0, name: '测试地点', address: '测试地址' }),
    getFileSystemManager: () => ({ stat: invoke('stat', { stats: { isFile: () => true, size: 1000 } }) }),
    request(options) {
      calls.push({ name: 'request', options })
      const route = options.url.split('/api')[1]
      const data = route === '/players' ? player : route === '/me'
        ? (options.method === 'PATCH' ? { id: player.id, nickname: options.data.nickname }
          : { ...player, published_count: 1, completed_count: 0, records: [] })
        : route === '/tasks' ? (options.method === 'POST' ? task : { tasks: [task] })
          : { task, records: [] }
      options.success({ statusCode: 200, data })
    },
    uploadFile(options) {
      calls.push({ name: 'uploadFile', options })
      task = { ...task, status: 'completed', winner_name: '甲', winner_id: 1 }
      options.success({ statusCode: 200, data: JSON.stringify({ task, record: { id: 1, created_at: '2026-01-01T00:00:00Z' } }) })
    },
    navigateTo: options => calls.push({ name: 'navigateTo', options }),
    redirectTo: options => calls.push({ name: 'redirectTo', options }),
    switchTab: options => calls.push({ name: 'switchTab', options }),
    openLocation: options => calls.push({ name: 'openLocation', options }),
    showToast: options => calls.push({ name: 'showToast', options }),
    stopPullDownRefresh() {},
    ...overrides.wx
  }
  const cache = new Map()
  function loadModule(filename) {
    filename = path.resolve(__dirname, filename)
    if (cache.has(filename)) return cache.get(filename)
    const module = { exports: {} }
    cache.set(filename, module.exports)
    vm.runInNewContext(fs.readFileSync(filename, 'utf8'), { module, exports: module.exports, wx,
      require: name => loadModule(path.resolve(path.dirname(filename), name + '.js')) }, { filename })
    cache.set(filename, module.exports)
    return module.exports
  }
  const api = loadModule('../utils/api.js')
  const pages = []
  function loadPage(name, options = {}) {
    const filename = path.resolve(__dirname, '../pages/' + name + '/index.js')
    let definition = cache.get(filename)
    if (!definition) {
      vm.runInNewContext(fs.readFileSync(filename, 'utf8'), { wx,
        Page: value => { definition = value },
        require: name => loadModule(path.resolve(path.dirname(filename), name + '.js')),
        setInterval: callback => { timers.add(callback); return callback },
        clearInterval: callback => timers.delete(callback)
      }, { filename })
      cache.set(filename, definition)
    }
    const page = { ...definition, data: JSON.parse(JSON.stringify(definition.data || {})),
      setData(value) { assert.ok(!this._destroyed, '卸载后不应更新页面'); Object.assign(this.data, value) } }
    if (page.onLoad) page.onLoad(options)
    pages.push(page)
    return page
  }
  t.after(() => { for (const page of pages) if (page.onUnload && !page._destroyed) page.onUnload() })
  return { wx, calls, storage, api, loadPage, recorder, emit, timers, listeners }
}

test('原生页面路由、tabBar与基础验证设置入口完整', t => {
  const app = JSON.parse(fs.readFileSync(path.join(__dirname, '../app.json'), 'utf8'))
  assert.equal(app.tabBar.list.length, 3)
  for (const route of app.pages) {
    assert.ok(fs.existsSync(path.join(__dirname, '..', route + '.js')))
    const markup = fs.readFileSync(path.join(__dirname, '..', route + '.wxml'), 'utf8')
    assert.doesNotMatch(markup, /<(web-view|canvas|checkbox)\b/)
  }
  const { loadPage, calls } = fixture(t)
  loadPage('settings').openInfrastructure()
  assert.equal(calls.at(-1).options.url, '/pages/infrastructure/index')
})

test('开发身份首次创建并复用，无微信登录或重复创建', async t => {
  const { api, calls } = fixture(t)
  const [first, second] = await Promise.all([api.ensurePlayer(), api.ensurePlayer()])
  assert.equal(first.id, second.id)
  await api.ensurePlayer()
  assert.equal(calls.filter(call => call.name === 'request' && call.options.url.endsWith('/players')).length, 1)
})

test('会话失效保留具体错误并清除本机身份', async t => {
  const { api } = fixture(t, { wx: { request: options => options.success({ statusCode: 401, data: { detail: '身份失效' } }) } })
  api.savePlayer({ id: 1, token: 'expired' })
  await assert.rejects(api.request('/me'), /身份失效/)
  assert.equal(api.player(), null)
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
  page.setMode({ currentTarget: { dataset: { mode: 'mine' } } })
  assert.equal(page.data.tasks.length, 0)
})

test('已结束的任务无法再次开始录音', async t => {
  const { loadPage, calls } = fixture(t, { task: { status: 'completed', winner_name: '乙' } })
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
  assert.equal(upload.options.formData.transcript, undefined)
  assert.equal(page.data.phase, 'completed')
  assert.equal(page.data.success, true)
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
  first.onUnload()
  const second = loadPage('task', { id: '1' })
  await second.loadTask()
  assert.equal([...listeners.values()].reduce((count, value) => count + value.size, 0), 5)
})

test('其他页面的录音停止回调到达前，游戏不能抢占或串用录音', async t => {
  const { loadPage, api, recorder, emit, calls, listeners } = fixture(t)
  let stopped = 0
  const previous = { _recorderHandlers: { Start() {}, Stop() { stopped += 1 } } }
  api.startRecorder(previous, {})
  const stop = recorder.stop
  recorder.stop = () => {}
  recorder.stop()
  const page = loadPage('task', { id: '1' })
  await page.loadTask()
  await page.action()
  assert.match(page.data.error, /上一段录音正在停止/)
  assert.equal(api.getRecorderOwner(), previous)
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
  const page = loadPage('profile')
  await page.loadProfile()
  page.onNicknameInput({ detail: { value: '新昵称' } })
  await page.saveNickname()
  assert.equal(api.player().nickname, '新昵称')
})
