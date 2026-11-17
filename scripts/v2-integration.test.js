// AI-created: company=OpenAI; model=unknown; agent=Codex; date=2026-10-27
// Real page JS -> wx transport adapter -> loopback HTTP -> file SQLite.
const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const vm = require('node:vm')
const { createRequire } = require('node:module')
const { execFileSync } = require('node:child_process')

const root = path.resolve(__dirname, '..')
const base = process.env.VOICE_CHECKIN_INTEGRATION_URL || 'http://127.0.0.1:18183'
assert.match(base, /^http:\/\/127\.0\.0\.1:\d{1,5}$/)
assert.ok(new URL(base).port > 0 && new URL(base).port <= 65535)
const python = process.env.VOICE_CHECKIN_PYTHON || 'python'
const shell = process.env.VOICE_CHECKIN_POWERSHELL || (process.platform === 'win32' ? 'pwsh.exe' : 'pwsh')
const pythonOptions = { cwd: path.join(root, 'server'), encoding: 'utf8', timeout: 20000,
  env: { ...process.env, PYTHONIOENCODING: 'utf-8',
    GAME_DATABASE: 'file:integration-contract?mode=memory&cache=shared', WECHAT_APP_ID: '', WECHAT_APP_SECRET: '', SPEECH_URL: 'http://127.0.0.1:1' } }

async function waitFor(check, label, timeout = 8000) {
  const start = Date.now()
  while (Date.now() - start < timeout) {
    const value = await check()
    if (value) return value
    await new Promise(resolve => setTimeout(resolve, 25))
  }
  throw new Error('Timed out waiting for ' + label)
}

async function status() { return (await fetch(base + '/integration/status')).json() }

function client(role) {
  const storage = new Map([['game.integrationServiceUrl', base]])
  const calls = [], pages = []
  const state = { fixture: 'integration:success', timeoutNextUpload: false }
  const events = new Map()
  const recorder = { start() { events.get('Start')() }, stop() {
    events.get('Stop')({ tempFilePath: state.fixture, duration: 1000 })
  } }
  for (const name of ['Start', 'Stop', 'Error', 'InterruptionBegin', 'Pause']) recorder['on' + name] = fn => events.set(name, fn)
  async function transport(options, upload = false) {
    assert.ok(options.url.startsWith(base + '/api/'), 'All game traffic must stay in the local sandbox')
    const controller = new AbortController()
    const entry = { route: options.url.slice(base.length), method: options.method || (upload ? 'POST' : 'GET'), body: options.data }
    calls.push(entry)
    try {
      let body
      if (upload) {
        body = new FormData()
        for (const [key, value] of Object.entries(options.formData)) body.append(key, String(value))
        body.append('file', new Blob([options.filePath], { type: 'audio/mpeg' }), 'fixture.mp3')
      } else if (options.data) body = JSON.stringify(options.data)
      const pending = fetch(options.url, { method: entry.method, headers: options.header, body, signal: controller.signal })
      if (upload && state.timeoutNextUpload) {
        state.timeoutNextUpload = false
        // Abort only after the real server entered simulated speech processing.
        waitFor(async () => (await status()).audio_inflight > 0, 'speech processing').then(() => controller.abort()).catch(() => controller.abort())
      }
      const response = await pending
      entry.status = response.status
      entry.result = await response.json()
      options.success({ statusCode: response.status, data: upload ? JSON.stringify(entry.result) : entry.result })
    } catch (error) { options.fail({ errMsg: error.name === 'AbortError' ? 'request:fail timeout' : error.message }) }
  }
  const wx = {
    getAccountInfoSync: () => ({ miniProgram: { envVersion: 'develop' } }),
    getStorageSync: key => storage.get(key), setStorageSync: (key, value) => storage.set(key, value), removeStorageSync: key => storage.delete(key),
    login: options => options.success({ code: 'integration-' + role }),
    request: options => { void transport(options) }, uploadFile: options => { void transport(options, true) },
    getDeviceInfo: () => ({ platform: 'ios' }), getRecorderManager: () => recorder,
    requirePrivacyAuthorize: options => options.success({}), authorize: options => options.success({}),
    getSetting: options => options.success({ authSetting: { 'scope.userLocation': true, 'scope.record': true } }),
    getLocation: options => options.success({ latitude: 0, longitude: 0, accuracy: 5 }),
    chooseLocation: options => options.success({ latitude: 0, longitude: 0, name: 'Integration field', address: 'Synthetic location' }),
    getFileSystemManager: () => ({ stat: options => options.success({ stats: { isFile: () => true, size: 64 } }) }),
    showModal: options => options.success({ confirm: true }),
    enableAlertBeforeUnload() {}, disableAlertBeforeUnload() {}, pageScrollTo() {},
    setNavigationBarColor() {}, setTabBarStyle() {}, setNavigationBarTitle() {}, showToast() {},
    redirectTo() {}, navigateBack() {}, stopPullDownRefresh() {}
  }
  const filename = path.join(root, 'code/utils/api.js')
  const module = { exports: {} }
  vm.runInNewContext(fs.readFileSync(filename, 'utf8'), { wx, module, require: createRequire(filename), Date, console }, { filename })
  const api = module.exports
  assert.equal(api.SERVICE_URL, base)
  function page(name, options = {}) {
    const filename = path.join(root, 'code/pages', name, 'index.js')
    let definition
    vm.runInNewContext(fs.readFileSync(filename, 'utf8'), { wx, Page: value => { definition = value },
      require: name => name === '../../utils/api' ? api : createRequire(filename)(name), Date, console, setInterval, clearInterval }, { filename })
    const result = { ...definition, data: JSON.parse(JSON.stringify(definition.data)), setData(value) { Object.assign(this.data, value) } }
    pages.push(result)
    result.onLoad(options)
    return result
  }
  async function openTask(task) {
    const result = page('task', { id: String(task.id) })
    result.onShow()
    await waitFor(() => !result.data.loading, 'task page')
    assert.equal(result.data.error, '')
    return result
  }
  async function publish(changes = {}) {
    const result = page('create')
    await result.onShow()
    assert.equal(result.data.serviceReady, true)
    await result.choosePlace()
    result.onSpellInput({ detail: { value: 'integration' } })
    result.setData(changes)
    const start = calls.length
    await result.publish()
    assert.equal(result.data.error, '')
    const request = calls.slice(start).find(call => call.method === 'POST' && call.route === '/api/tasks')
    assert.equal(request.status, 201)
    return { task: request.result, payload: request.body }
  }
  async function record(taskPage, fixture = 'integration:success') {
    state.fixture = fixture
    await taskPage.action()
    assert.equal(taskPage.data.phase, 'recording')
    await taskPage.action()
    await taskPage._submission
  }
  return { api, calls, state, page, publish, openTask, record,
    close() { for (const result of pages) if (result.onUnload && !result._destroyed) result.onUnload() } }
}

const event = (key, value) => ({ currentTarget: { dataset: { [key]: value } } })
const position = { latitude: 0, longitude: 0, accuracy: 5 }
const payload = changes => ({ place_name: 'Integration field', address: 'Synthetic location', latitude: 0, longitude: 0,
  spell: 'integration', participant_limit: 1, visibility: 'public', recipient_ids: [], allow_repeat: false, radius: 10, deadline: null, ...changes })

async function befriend(first, second) {
  const a = await first.api.ensurePlayer(), b = await second.api.ensurePlayer()
  const relations = await first.api.request('/friends')
  if (relations.friends.some(player => player.id === b.id)) return
  if (relations.incoming.some(player => player.id === b.id)) {
    await first.api.request('/friends/' + b.id, { method: 'PATCH', data: { accept: true } }); return
  }
  if (!relations.outgoing.some(player => player.id === b.id)) await first.api.request('/friends', { method: 'POST', data: { player_id: b.id } })
  await second.api.request('/friends/' + a.id, { method: 'PATCH', data: { accept: true } })
}

test('V2 real HTTP integration with native API fixtures', { timeout: 90000 }, async t => {
  const ready = await status()
  assert.equal(ready.service, 'voice-checkin-v2-local')
  assert.equal(ready.mocks_enabled, true)
  assert.equal(ready.schema_version, 2)
  assert.equal(path.resolve(ready.database).toLowerCase(), path.join(root, 'work/v2-integration/game.sqlite').toLowerCase())
  const alice = client('alice'), bob = client('bob'), carol = client('carol'), outsider = client('outsider')
  const clients = [alice, bob, carol, outsider]
  t.after(() => clients.forEach(value => value.close()))
  await Promise.all(clients.map(value => value.api.ensurePlayer()))
  const aliceId = alice.api.player().id, bobId = bob.api.player().id, carolId = carol.api.player().id
  let publicTask, directed, editable, repeated

  await t.test('A: real create/detail/recording page publishes and completes a public task', async () => {
    publicTask = await alice.publish()
    const page = await bob.openTask(publicTask.task)
    await bob.record(page)
    assert.equal(page.data.error, '')
    assert.equal(page.data.task.my_checkin_count, 1)
    assert.equal(page.data.visibleRecords[0].ordinal, 1)
    assert.equal(page.data.phase, 'completed')
  })

  await t.test('B: one-to-one, one-to-many and multiple publishers keep directed payloads', async () => {
    await befriend(alice, bob); await befriend(alice, carol); await befriend(bob, carol)
    const one = await alice.publish({ visibility: 'directed', recipients: [{ id: bobId, nickname: 'Bob' }] })
    assert.equal(one.task.visibility, 'directed'); assert.equal(one.task.participant_limit, 1)
    directed = await alice.publish({ visibility: 'directed', recipients: [{ id: bobId, nickname: 'Bob' }, { id: carolId, nickname: 'Carol' }] })
    assert.equal(directed.task.participant_limit, 2)
    const multiple = await bob.publish({ visibility: 'directed', recipients: [{ id: aliceId, nickname: 'Alice' }, { id: carolId, nickname: 'Carol' }] })
    assert.equal(multiple.task.participant_limit, 2)
    assert.equal((await carol.api.request('/tasks/' + multiple.task.id)).task.assignment_state, 'pending')
    const list = await alice.api.request('/tasks/' + directed.task.id + '/assignments')
    assert.deepEqual(list.assignments.map(value => value.state), ['pending', 'pending'])
  })

  await t.test('contract: historical backend rejects the exact four V2 fields; complete V2 accepts unchanged JSON', async () => {
    const code = `
import json, os, sqlite3, subprocess, sys, types
from unittest.mock import patch
from fastapi.testclient import TestClient
source=subprocess.check_output(['git','show','a7a85d4:server/game.py'],encoding='utf8')
old=types.ModuleType('integration_legacy_contract'); old.__file__='<git:a7a85d4:server/game.py>'; sys.modules[old.__name__]=old
exec(compile(source,old.__file__,'exec'),old.__dict__)
old.DATABASE='file:integration-legacy-contract?mode=memory&cache=shared'
anchor=sqlite3.connect(old.DATABASE,uri=True)
results=[]
with patch.object(old,'exchange_wechat_code',return_value='synthetic-old-contract'), patch.object(old,'check_spell'), TestClient(old.app) as api:
    player=api.post('/api/login',json={'code':'synthetic'}).json()
    for payload in json.load(sys.stdin):
        response=api.post('/api/tasks',headers={'Authorization':'Bearer '+player['token'],'X-Client-Protocol':'2'},json=payload)
        results.append({'status':response.status_code,'errors':[{'field':x['loc'][-1],'type':x['type'],'message':x['msg']} for x in response.json()['detail']]})
anchor.close()
print(json.dumps(results))
`
    const values = [publicTask.payload, directed.payload]
    const legacy = JSON.parse(execFileSync(python, ['-B', '-c', code], { ...pythonOptions, input: JSON.stringify(values) }))
    for (let index = 0; index < values.length; index++) {
      assert.equal(legacy[index].status, 422)
      assert.deepEqual(legacy[index].errors.map(value => value.field).sort(), ['allow_repeat', 'participant_limit', 'recipient_ids', 'visibility'])
      assert.ok(legacy[index].errors.every(value => value.type === 'extra_forbidden' && value.message === 'Extra inputs are not permitted'))
      const accepted = await alice.api.request('/tasks', { method: 'POST', data: values[index] })
      assert.equal(accepted.visibility, values[index].visibility)
      assert.equal(accepted.participant_limit, values[index].participant_limit)
    }
  })

  await t.test('C: actual decision pages accept/reject; outsiders cannot discover content or records', async () => {
    for (const suffix of ['', '/records', '/assignments']) await assert.rejects(outsider.api.request('/tasks/' + directed.task.id + suffix), error => error.statusCode === 404)
    const available = await outsider.api.request('/tasks?scope=available')
    assert.ok(!available.tasks.some(value => value.id === directed.task.id))
    await assert.rejects(bob.api.upload(directed.task.id, 'integration:success', position, 1, 'pending-' + directed.task.id), error => error.statusCode === 409)
    const accept = await bob.openTask(directed.task), reject = await carol.openTask(directed.task)
    await accept.decideAssignment(event('decision', 'accepted'))
    await reject.decideAssignment(event('decision', 'rejected'))
    assert.equal(accept.data.task.assignment_state, 'accepted'); assert.equal(reject.data.task.assignment_state, 'rejected')
    await accept.decideAssignment(event('decision', 'accepted'))
    assert.equal(accept.data.error, '')
    await assert.rejects(carol.api.request('/tasks/' + directed.task.id + '/assignment', { method: 'PATCH', data: { decision: 'accepted', version: 1 } }), error => error.statusCode === 409)
    await bob.record(accept)
    assert.equal(accept.data.task.my_checkin_count, 1)
    const assignments = (await alice.api.request('/tasks/' + directed.task.id + '/assignments')).assignments
    assert.deepEqual(assignments.map(value => [value.state, value.checkin_count]), [['accepted', 1], ['rejected', 0]])
  })

  await t.test('D: native radius controls and deadline picker survive publication, read and edit', async () => {
    const created = await alice.publish({ maxSuccessCount: '2' })
    const page = alice.page('create', { id: String(created.task.id) })
    await page._initialLoad; await page.onShow()
    page.onRadiusInput({ detail: { value: '125' } })
    assert.equal(page.data.radiusSlider, 100)
    page.onRadiusSlide({ detail: { value: 37 } })
    assert.equal(page.data.radius, '37')
    page.onRadiusInput({ detail: { value: '125' } })
    const future = new Date(Date.now() + 3600000)
    const pad = value => String(value).padStart(2, '0')
    page.onDeadlineSwitch({ detail: { value: true } })
    page.onDeadlineDate({ detail: { value: future.getFullYear() + '-' + pad(future.getMonth() + 1) + '-' + pad(future.getDate()) } })
    page.onDeadlineTime({ detail: { value: pad(future.getHours()) + ':' + pad(future.getMinutes()) } })
    await page.publish()
    assert.equal(page.data.error, '')
    editable = (await alice.api.request('/tasks/' + created.task.id)).task
    assert.equal(editable.radius, 125); assert.equal(editable.version, 2)
    future.setSeconds(0, 0)
    assert.equal(new Date(editable.deadline).getTime(), future.getTime())
  })

  await t.test('E: server expiry denies new successes and preserves zero records', async () => {
    const task = await alice.api.request('/tasks', { method: 'POST', data: payload({ deadline: new Date(Date.now() + 800).toISOString() }) })
    await waitFor(async () => (await bob.api.request('/tasks/' + task.id)).task.status === 'expired', 'task expiry')
    await assert.rejects(bob.api.upload(task.id, 'integration:success', position, 1, 'expired-' + task.id), error => error.statusCode === 409)
    assert.equal((await bob.api.request('/tasks/' + task.id)).task.checkin_count, 0)
  })

  await t.test('F: edit freeze and close preserve history, permanent deletion revokes scores', async () => {
    const challenge = await bob.openTask(editable)
    await bob.record(challenge)
    assert.equal(challenge.data.error, '')
    await assert.rejects(alice.api.request('/tasks/' + editable.id, { method: 'PATCH', data: { ...payload(), version: 2 } }), error => error.statusCode === 409)
    const before = await bob.api.request('/me')
    const manager = await alice.openTask(editable)
    await manager.manageTask(event('action', 'close'))
    assert.equal(manager.data.error, '')
    assert.equal(manager.data.task.lifecycle, 'closed')
    assert.equal(manager.data.task.status, 'completed')
    await manager.manageTask(event('action', 'delete'))
    assert.equal(manager.data.task, null); assert.equal(manager.data.error, '')
    const after = await bob.api.request('/me')
    assert.equal(after.checkin_count, before.checkin_count - 1)
    assert.equal(after.completed_task_count, before.completed_task_count - 1)
    assert.ok(!after.records.some(record => record.task_id === editable.id))
    await assert.rejects(bob.api.request('/tasks/' + editable.id), error => error.statusCode === 404)
    const visible = await alice.api.request('/tasks?scope=public')
    assert.ok(!visible.tasks.some(task => task.id === editable.id))
  })

  await t.test('G: three native recording flows save independent ordinal 1/2/3 records without using new slots', async () => {
    repeated = (await alice.publish({ allowRepeat: true })).task
    const before = await bob.api.request('/me')
    const page = await bob.openTask(repeated)
    for (let ordinal = 1; ordinal <= 3; ordinal++) {
      await bob.record(page)
      assert.equal(page.data.error, '')
      assert.equal(page.data.task.my_checkin_count, ordinal)
      assert.equal(page.data.task.participant_count, 1)
      assert.equal(page.data.phase, 'idle')
    }
    assert.deepEqual(Array.from(page.data.visibleRecords, value => value.ordinal), [3, 2, 1])
    assert.equal(new Set(page.data.visibleRecords.map(value => value.id)).size, 3)
    const after = await bob.api.request('/me')
    assert.equal(after.completed_task_count - before.completed_task_count, 1)
    assert.equal(after.checkin_count - before.checkin_count, 3)
    await assert.rejects(carol.api.upload(repeated.id, 'integration:success', position, 1, 'full-' + repeated.id), error => error.statusCode === 409)
  })

  await t.test('H: real ranking page switches metrics and agrees with full personal history', async () => {
    const me = await bob.api.request('/me')
    const page = bob.page('rankings')
    await page.onShow()
    assert.equal(page.data.error, '')
    assert.equal(page.data.myRank.score, me.completed_task_count)
    await page.setMetric(event('metric', 'checkins'))
    assert.equal(page.data.error, '')
    assert.equal(page.data.myRank.score, me.checkin_count)
    assert.ok(page.data.myRank.checkin_count > page.data.myRank.completed_task_count)
  })

  await t.test('I: isolated real-file migrations retain IDs/history across restart and completely roll back DDL failure', () => {
    execFileSync(python, ['-B', '-m', 'unittest', '-q', 'test_local_integration'], pythonOptions)
  })

  await t.test('J: concurrent duplicate/distinct keys preserve IDs and contiguous ordinals', async () => {
    const task = (await alice.publish({ allowRepeat: true })).task
    const key = 'same-' + task.id
    const same = await Promise.all(Array.from({ length: 8 }, () => bob.api.upload(task.id, 'integration:slow', position, 1, key)))
    assert.equal(new Set(same.map(value => value.record.id)).size, 1)
    assert.ok(same.every(value => value.record.ordinal === 1))
    const distinct = await Promise.all(Array.from({ length: 4 }, (_, index) => bob.api.upload(task.id, 'integration:success', position, 1, 'distinct-' + task.id + '-' + index)))
    assert.deepEqual(distinct.map(value => value.record.ordinal).sort((a, b) => a - b), [2, 3, 4, 5])
    assert.equal((await bob.api.request('/tasks/' + task.id)).task.checkin_count, 5)
  })

  await t.test('J: client timeout keeps pending recording; actual recovery page resolves the original result', async () => {
    const task = (await alice.publish({ allowRepeat: true })).task
    const page = await bob.openTask(task)
    bob.state.timeoutNextUpload = true
    await bob.record(page, 'integration:slow')
    assert.match(page.data.error, /timeout/)
    assert.equal(page.data.pendingUpload, true)
    const pending = bob.api.pendingCheckin(task.id)
    const original = await waitFor(async () => {
      try { return await bob.api.request('/checkins/by-request/' + pending.requestId) }
      catch (error) { if (error.statusCode !== 404) throw error }
    }, 'persisted result after disconnect')
    await page.retryPending()
    assert.equal(page.data.error, '')
    assert.equal(page.data.pendingUpload, false)
    const replay = await bob.api.upload(task.id, pending.filePath, pending.position, pending.version, pending.requestId)
    assert.equal(replay.record.id, original.record.id)
    assert.equal(replay.task.checkin_count, 1)
    await assert.rejects(bob.api.upload(task.id, 'integration:success', position, 2, pending.requestId), error => error.code === 'IDEMPOTENCY_CONFLICT')
  })

  await t.test('J: close/delete during real HTTP speech processing prevents later success', async () => {
    for (const action of ['close', 'delete']) {
      const task = (await alice.publish({ allowRepeat: true })).task
      const upload = bob.api.upload(task.id, 'integration:slow', position, 1, 'race-' + task.id)
      // Attach the rejection handler before the competing management request.
      const verdict = assert.rejects(upload, error => error.statusCode === 409)
      await waitFor(async () => (await status()).audio_inflight > 0, 'management race')
      const manager = await alice.openTask(task)
      await manager.manageTask(event('action', action))
      assert.equal(manager.data.error, '')
      await verdict
      assert.equal((await alice.api.request('/tasks/' + task.id)).task.checkin_count, 0)
    }
  })

  await t.test('speech mismatches and unavailable dependency never create successful records', async () => {
    const task = (await alice.publish({ allowRepeat: true })).task
    for (const [fixture, code] of [['integration:reject', 400], ['integration:unavailable', 503]]) {
      await assert.rejects(bob.api.upload(task.id, fixture, position, 1, 'rejected-' + task.id + '-' + code), error => error.statusCode === code)
    }
    assert.equal((await bob.api.request('/tasks/' + task.id)).task.checkin_count, 0)
    const control = await fetch(base + '/integration/stop', { method: 'POST' })
    assert.equal(control.status, 403)
  })

  await t.test('J: full service process restart retains the original result and idempotency key', async () => {
    const task = (await alice.publish({ allowRepeat: true })).task
    const key = 'restart-' + task.id
    const original = await bob.api.upload(task.id, 'integration:success', position, 1, key)
    const previous = await status()
    for (const action of ['stop', 'start']) execFileSync(shell, ['-NoProfile', '-File', path.join(__dirname, 'v2-integration.ps1'),
      '-Action', action, '-Port', new URL(base).port, '-Python', python], { encoding: 'utf8', timeout: 25000 })
    const current = await status()
    assert.notEqual(current.pid, previous.pid)
    assert.equal(current.database, previous.database)
    const recovered = await bob.api.request('/checkins/by-request/' + key)
    const replay = await bob.api.upload(task.id, 'integration:success', position, 1, key)
    assert.equal(recovered.record.id, original.record.id)
    assert.equal(replay.record.id, original.record.id)
    assert.equal(replay.record.ordinal, 1)
    assert.equal(replay.record.created_at, original.record.created_at)
    assert.equal(replay.task.checkin_count, 1)
  })
})
