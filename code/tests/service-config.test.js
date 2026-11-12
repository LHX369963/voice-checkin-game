// AI-created: company=OpenAI; model=unknown; agent=Codex; date=2026-10-27
const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const vm = require('node:vm')
const config = require('../utils/service-config')

test('V2 构建在开发、体验和正式环境均默认使用独立 HTTPS 地址', () => {
  assert.equal(config.BUILD_TARGET, 'v2')
  for (const envVersion of ['develop', 'trial', 'release']) {
    assert.equal(config.resolveService({ getAccountInfoSync: () => ({ miniProgram: { envVersion } }), getStorageSync: () => '' }), config.V2_URL)
  }
  assert.equal(config.resolveService({}), config.V2_URL)
  assert.equal(config.resolveService({}, 'v1'), config.V1_URL)
  assert.throws(() => config.resolveService({}, 'unknown'), /未知服务版本/)
})

test('集成覆盖限开发环境及允许的回环端口，不把 V2 请求降回 V1', () => {
  for (const value of ['http://127.0.0.1:0', 'http://127.0.0.1:65536', config.V1_URL, 'https://untrusted.example']) {
    assert.equal(config.resolveService({ getAccountInfoSync: () => ({ miniProgram: { envVersion: 'develop' } }), getStorageSync: () => value }), config.V2_URL)
  }
  const platform = envVersion => ({ getAccountInfoSync: () => ({ miniProgram: { envVersion } }), getStorageSync: () => 'http://127.0.0.1:18183' })
  assert.equal(config.resolveService(platform('develop')), 'http://127.0.0.1:18183')
  for (const version of ['trial', 'release']) assert.equal(config.resolveService(platform(version)), config.V2_URL)
})

test('真实 App 入口与 API 使用相同 V2 目标，V1 缓存凭证不会随请求发送', async () => {
  const storage = new Map([['game.player', { id: 1, token: 'v1-only-synthetic-token' }]])
  const requests = []
  const wx = { getAccountInfoSync: () => ({ miniProgram: { envVersion: 'trial' } }),
    getStorageSync: key => storage.get(key), setStorageSync: (key, value) => storage.set(key, value),
    request: options => { requests.push(options); options.success({ statusCode: 200, data: { ok: true } }) } }
  const cache = new Map()
  function load(filename) {
    if (cache.has(filename)) return cache.get(filename)
    const module = { exports: {} }
    vm.runInNewContext(fs.readFileSync(filename, 'utf8'), { module, wx,
      require: name => load(path.resolve(path.dirname(filename), name + '.js')) }, { filename })
    cache.set(filename, module.exports)
    return module.exports
  }
  const api = load(path.resolve(__dirname, '../utils/api.js'))
  let app
  vm.runInNewContext(fs.readFileSync(path.resolve(__dirname, '../app.js'), 'utf8'), { App: value => { app = value }, require: () => api })
  assert.equal(app.globalData.serviceUrl, config.V2_URL)
  assert.equal(app.globalData.serviceTarget, 'v2')
  assert.equal(api.player(), null)
  await api.request('/health')
  assert.equal(requests[0].url, config.V2_URL + '/api/health')
  assert.equal(requests[0].header.Authorization, undefined)
  assert.equal(requests[0].header['X-Client-Protocol'], '2')
  api.savePlayer({ id: 2, token: 'v2-only-synthetic-token' })
  assert.equal(storage.get('game.player').token, 'v1-only-synthetic-token')
  assert.equal(storage.get('game.player@' + config.V2_URL).id, 2)
})
