// AI-created: company=OpenAI; model=unknown; agent=Codex; date=2026-10-14
// 在 Node VM 中执行真实页面代码，以 wx 测试替身验证状态、参数和异步生命周期。
// 测试不会访问真实微信账户、定位或麦克风；手机权限与原生听感需通过真机验证。
const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const vm = require('node:vm')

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
      const route = options.url.split('/api')[1]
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
      require: name => loadModule(path.resolve(path.dirname(filename), name + '.js')) }, { filename })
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
        setInterval: callback => { timers.add(callback); return callback },
        clearInterval: callback => timers.delete(callback)
      }, { filename })
      cache.set(filename, definition)
    }
    const page = { ...definition, data: JSON.parse(JSON.stringify(definition.data || {})),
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
  storage.set('game.player', { id: 1, token: 'expired' })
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
          data: { id: 1, token: 'token-' + ++logins } })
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
    assert.equal(pending[1].header.Authorization, 'Bearer token-1')
    reject(pending[0])
    await assert.rejects(first, /身份失效/)
    await api.ensurePlayer()
    assert.equal(api.player().token, 'token-2')
    reject(pending[1])
    await assert.rejects(delayed, /身份失效/)
    assert.equal(api.player().token, 'token-2')
    const current = run()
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
            data: { id: 1, token: 'token-' + ++logins, nickname: '当前昵称', avatar_url: '/current' } })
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
  storage.set('game.player', { id: 1, token: 'existing-token' })
  await assert.rejects(api.ensurePlayer(), /登录凭证失效/)
  assert.equal(api.player().token, 'existing-token')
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
  assert.match(page.data.error, /stop failed/)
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
  assert.match(page.data.error, /stop failed/)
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
  const page = loadPage('profile')
  await page.loadProfile()
  page.onNicknameInput({ detail: { value: '新昵称' } })
  await page.saveNickname()
  assert.equal(api.player().nickname, '新昵称')
})

test('昵称保存遇到身份失效后，再次保存重新登录并保留输入', async t => {
  const { loadPage, api, calls, wx } = fixture(t)
  const page = loadPage('profile')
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
  const page = loadPage('profile')
  page.onNicknameInput({ detail: { value: '新昵称' } })
  const saving = page.saveNickname()
  assert.equal(page.data.saving, true)
  page.onUnload()
  login.success({ code: 'fresh-native-code' })
  await saving
  assert.equal(calls.some(call => call.name === 'request' && call.options.method === 'PATCH'), false)
})

test('我的页面使用微信原生头像选择组件', () => {
  const markup = fs.readFileSync(path.join(__dirname, '../pages/profile/index.wxml'), 'utf8')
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
  const page = loadPage('profile')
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
  const page = loadPage('profile')
  await page.loadProfile()
  await page.onChooseAvatar({ detail: { avatarUrl: 'wxfile://avatar.jpg' } })
  const avatar = page.data.avatarSrc
  const reopened = loadPage('profile')
  await reopened.loadProfile()
  assert.equal(reopened.data.avatarSrc, avatar)
})

test('取消头像选择不上传、不修改已有资料', async t => {
  const { loadPage, calls } = fixture(t)
  const page = loadPage('profile')
  await page.loadProfile()
  await page.onChooseAvatar({ detail: {} })
  assert.equal(calls.some(call => call.name === 'uploadFile'), false)
  assert.equal(page.data.error, '')
})

test('头像上传失败保留已有头像并提示服务端错误', async t => {
  const { loadPage, wx } = fixture(t)
  const page = loadPage('profile')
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
  const page = loadPage('profile')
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
  const page = loadPage('profile')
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
  const page = loadPage('profile')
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
  assert.deepEqual(Array.from(page.data.tasks, task => task.id), [1, 2, 3])
  page.selectTask({ detail: { markerId: 3 } })
  await page.loadTasks()
  assert.equal(page.data.selected.id, 3)
  assert.equal(page.data.recommended, false)
})

test('首页下拉同步更新定位、推荐任务与距离，返回首页重新定位', async t => {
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
  await page.onPullDownRefresh()
  assert.equal(page.data.selected.id, 2)
  assert.equal(page.data.latitude, 1)
  assert.equal(page.data.selected.distanceText, '0 米')
  assert.equal(calls.at(-1).name, 'stopPullDownRefresh')
  page.onHide()
  latitude = 0
  await page.onShow()
  assert.equal(page.data.selected.id, 1)
  assert.equal(calls.filter(call => call.name === 'getLocation').length, 3)
})

test('定位未返回时再次下拉，以新请求结果更新并等待新定位结束', async t => {
  for (const name of ['index', 'tasks']) {
    const pending = []
    const { loadPage, calls } = fixture(t, { wx: { getLocation: options => pending.push(options) } })
    const page = loadPage(name)
    const first = page.locate()
    await new Promise(resolve => setImmediate(resolve))
    const refresh = page.onPullDownRefresh()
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
    assert.equal(calls.at(-1).name, 'stopPullDownRefresh')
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

test('首页使用 Aqua 圆形定位按钮，保留无地图时的定位入口', () => {
  const markup = fs.readFileSync(path.join(__dirname, '../pages/index/index.wxml'), 'utf8')
  const style = fs.readFileSync(path.join(__dirname, '../pages/index/index.wxss'), 'utf8')
  assert.match(markup, /<view class="map-container">/)
  assert.match(markup, /<bd-button class="locate-button"[^>]*shape="circle"[^>]*bind:tap="locate"/)
  assert.match(markup, /aria-label="\{\{locating \? '正在定位' : '定位到我'\}\}"/)
  assert.equal((markup.match(/bind:tap="locate"/g) || []).length, 1)
  assert.match(style, /\.locate-button\s*\{[^}]*position: absolute;[^}]*right: 24rpx;/)
})

function manyTasks(count) {
  return Array.from({ length: count }, (_, index) => ({ id: index + 1, creator_id: index % 2 + 1,
    place_name: '地点' + (index + 1), latitude: index / 1000, longitude: 0,
    status: 'open', spell: '芝麻开门', created_at: '2026-01-01T00:00:00Z' })).reverse()
}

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
  page.setMode({ currentTarget: { dataset: { mode: 'public' } } })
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
  await page.onShow()
  const expired = page.data.tasks.find(task => task.id === 1)
  assert.equal(expired.status, 'expired')
  assert.equal(expired.statusText, '已截止')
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
    const expired = page.data.tasks.find(task => task.id === 1)
    assert.equal(expired.status, 'expired')
    assert.equal(expired.canChallenge, false)
    assert.equal(expired.closed_at, deadline)
    if (pageName === 'index') {
      assert.equal(page.data.selected.id, 2)
      assert.equal(page.data.recommended, true)
      assert.match(page.data.markers.find(marker => marker.id === 1).callout.content, /已截止/)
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
  await page.onShow()
  assert.equal(page.data.tasks.length, 20)
  assert.equal(page.data.tasks.every(task => task.status === 'open'), true)
  page.onReachBottom()
  assert.equal(page.data.tasks.length, 24)
  assert.deepEqual(Array.from(page.data.tasks.slice(20), task => task.id), [21, 23, 24, 22])
  assert.equal(page.data.hasMore, false)
})

test('微信登录请求提交临时凭证，不携带本机缓存会话', async t => {
  const { api, calls, storage } = fixture(t)
  storage.set('game.player', { id: 2, nickname: '缓存昵称', token: 'cached-token', identity_mode: 'wechat' })
  const player = await api.ensurePlayer()
  const login = calls.find(call => call.name === 'request' && call.options.url.endsWith('/login'))
  assert.equal(login.options.header.Authorization, undefined)
  assert.equal(player.identity_mode, 'wechat')
  assert.equal(api.player().id, 1)
})

test('微信登录失败后重试使用新的原生登录凭证', async t => {
  const { api, calls, wx, storage } = fixture(t, { wx: { login: options => options.fail({ errMsg: 'login:fail' }) } })
  storage.set('game.player', { id: 2, token: 'cached-token', identity_mode: 'wechat' })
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
  storage.set('game.player', { id: 1, token: 'previous-token', identity_mode: 'wechat' })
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
  assert.equal(page.data.task.statusText, '已截止')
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
  assert.equal(patch.options.data.max_success_count, 5)
  assert.equal(patch.options.data.radius, 50)
  assert.equal(patch.options.data.deadline, '2099-01-01T12:00:00.000Z')
  const create = loadPage('create')
  await create.choosePlace()
  create.onSpellInput({ detail: { value: '芝麻开门' } })
  create.onCountInput({ detail: { value: '10' } })
  create.onRadiusInput({ detail: { value: '30' } })
  await create.publish()
  const post = calls.find(call => call.name === 'request' && call.options.method === 'POST' && call.options.url.endsWith('/tasks'))
  assert.equal(post.options.data.max_success_count, 10)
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

test('详情按本任务和同地点切换多人记录，展示玩家当前头像', async t => {
  const { loadPage, api } = fixture(t)
  const page = loadPage('task', { id: '1' })
  await page.loadTask()
  const records = [
    { id: 3, task_id: 2, nickname: '丙', created_at: '2026-01-01T00:00:00Z', spell: '一路顺风' },
    { id: 2, task_id: 1, nickname: '乙', created_at: '2026-01-01T00:00:00Z', spell: '芝麻开门', avatar_url: '/api/players/2/avatar?version=1' },
    { id: 1, task_id: 1, nickname: '甲', created_at: '2026-01-01T00:00:00Z', spell: '芝麻开门' }
  ]
  page.applyResult({ task: page.data.task, records })
  assert.deepEqual(Array.from(page.data.visibleRecords, record => record.id), [2, 1])
  assert.equal(page.data.visibleRecords[0].avatarSrc, api.SERVICE_URL + records[1].avatar_url)
  page.setRecordScope({ currentTarget: { dataset: { scope: 'place' } } })
  assert.equal(page.data.visibleRecords.length, 3)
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


test('首次使用默认简洁主题，设置页不发起登录或网络请求', t => {
  const { loadPage, calls } = fixture(t)
  const page = loadPage('settings')
  page.onShow()
  assert.equal(page.data.glassTheme, false)
  assert.equal(calls.find(call => call.name === 'setNavigationBarColor').options.backgroundColor, '#ffffff')
  assert.equal(calls.some(call => call.name === 'request' || call.name === 'login'), false)
})

test('玻璃开关保存在本机，跨页及重新进入后同步，并可恢复简洁样式', async t => {
  const { loadPage, api, calls, theme } = fixture(t)
  const settings = loadPage('settings')
  settings.onShow()
  settings.onThemeChange({ detail: { value: true } })
  assert.equal(settings.data.glassTheme, true)
  assert.equal(theme.isGlassTheme(), true)
  const home = loadPage('index')
  await home.onShow()
  assert.equal(home.data.glassTheme, true)
  const again = loadPage('settings')
  again.onShow()
  assert.equal(again.data.glassTheme, true)
  again.onThemeChange({ detail: { value: false } })
  await home.onShow()
  assert.equal(home.data.glassTheme, false)
  assert.equal(theme.isGlassTheme(), false)
  assert.equal(calls.filter(call => call.name === 'setTabBarStyle').at(-1).options.backgroundColor, '#ffffff')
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
  storage.set('game.player', { ...api.player(), avatar_url: '/before', extra: '保留资料' })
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


test('编辑昵称时刷新与设置返回保留草稿，取消后恢复资料值', async t => {
  const { loadPage } = fixture(t)
  const page = loadPage('profile')
  await page.loadProfile()
  page.editNickname()
  page.onNicknameInput({ detail: { value: '编辑中的昵称' } })
  await page.onPullDownRefresh()
  assert.equal(page.data.nickname, '编辑中的昵称')
  page.onHide()
  page.onShow()
  await page.loadProfile()
  assert.equal(page.data.nickname, '编辑中的昵称')
  assert.equal(page.data.editingNickname, true)
  assert.equal(page.data.player.nickname, '甲')
  page.editNickname()
  assert.equal(page.data.nickname, '甲')
})

test('保存空白昵称显示填写提示并保留编辑状态', async t => {
  const { loadPage, calls } = fixture(t)
  const page = loadPage('profile')
  await page.loadProfile()
  page.editNickname()
  page.onNicknameInput({ detail: { value: '   ' } })
  await page.saveNickname()
  assert.equal(page.data.error, '请输入昵称')
  assert.equal(page.data.editingNickname, true)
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
