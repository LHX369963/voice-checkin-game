// AI-created: company=OpenAI; model=GPT-6; agent=Codex; date=2026-10-23
const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const vm = require('node:vm')

function fixture(request, pageFile = '../pages/friends/index.js') {
  let definition
  const calls = []
  const api = { applyTheme() {}, ensurePlayer: async () => ({ id: 1 }),
    errorText: error => error.message, avatarUrl: value => value ? 'https://test' + value : '', formatTime: value => '时间:' + value,
    SERVICE_URL: 'https://test',
    recordView: record => ({ ...record, ordinal: record.ordinal || 1, timeText: '时间:' + record.created_at }),
    invoke: async () => ({ confirm: true }),
    request: async (url, options) => {
      calls.push({ url, options })
      return request ? request(url, options) : { friends: [], incoming: [], outgoing: [] }
    } }
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, pageFile), 'utf8'), {
    require: () => api, Page: value => { definition = value }, wx: { showToast() {}, stopPullDownRefresh() {}, navigateTo: options => calls.push(options) }
  })
  const page = { ...definition, data: { ...definition.data }, setData(value) { Object.assign(this.data, value) } }
  page.onLoad({ id: '2' })
  return { page, calls, api }
}

test('好友列表展示最新资料和头像，申请由本人身份发送', async () => {
  const { page, calls } = fixture(async (url, options) => options ? {} : {
    friends: [{ id: 2, nickname: '朋友', avatar_url: '/avatar' }], incoming: [], outgoing: []
  })
  await page.onShow()
  assert.equal(page.data.friends[0].avatarSrc, 'https://test/avatar')
  page.setData({ results: [{ id: 2, relationship: 'none' }] })
  await page.addFriend({ currentTarget: { dataset: { id: 2 } } })
  assert.equal(calls[1].url, '/friends')
  assert.equal(calls[1].options.data.player_id, 2)
  assert.equal(page.data.results.length, 0)
})

test('未选择搜索结果及已有好友无法申请，接受拒绝及解除使用对应接口', async () => {
  const { page, calls } = fixture()
  await page.onShow()
  await page.addFriend({ currentTarget: { dataset: { id: 99 } } })
  page.setData({ results: [{ id: 2, relationship: 'friends' }] })
  await page.addFriend({ currentTarget: { dataset: { id: 2 } } })
  assert.equal(calls.length, 1)
  await page.decide({ currentTarget: { dataset: { id: 2, accept: 'yes' } } })
  assert.equal(calls[1].options.data.accept, true)
  await page.decide({ currentTarget: { dataset: { id: 3, accept: 'no' } } })
  assert.equal(calls[3].options.data.accept, false)
  await page.remove({ currentTarget: { dataset: { id: 2 } } })
  assert.equal(calls[5].options.method, 'DELETE')
})

test('提交互斥，卸载后延迟结果不更新页面', async () => {
  let resolve
  const { page, calls } = fixture(() => new Promise(done => { resolve = done }))
  page.setData({ results: [{ id: 2, relationship: 'none' }] })
  const first = page.addFriend({ currentTarget: { dataset: { id: 2 } } })
  await Promise.resolve()
  await page.addFriend({ currentTarget: { dataset: { id: 2 } } })
  assert.equal(calls.length, 1)
  page.onUnload()
  resolve({})
  await first
  assert.equal(page.data.results.length, 1)
})

test('请求失败展示原因并允许重新提交', async () => {
  const { page } = fixture(async () => { throw new Error('玩家不存在') })
  page.setData({ results: [{ id: 2, relationship: 'none' }] })
  await page.addFriend({ currentTarget: { dataset: { id: 2 } } })
  assert.equal(page.data.error, '玩家不存在')
  assert.equal(page.data.busy, false)
})

test('昵称搜索支持中文、同名玩家和请求编码，修改关键词使旧结果失效', async () => {
  let resolve
  const { page, calls } = fixture(() => new Promise(done => { resolve = done }))
  page.onSearchInput({ detail: { value: '小明 & 好友' } })
  const pending = page.searchPlayers()
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(calls[0].url, '/players/search?q=' + encodeURIComponent('小明 & 好友'))
  page.onSearchInput({ detail: { value: '新昵称' } })
  resolve({ players: [{ id: 2, nickname: '小明', relationship: 'none' }], has_more: false })
  await pending
  assert.equal(page.data.results.length, 0)
  assert.equal(page.data.searching, false)
})

test('搜索列出同名玩家并区分关系，空输入不请求', async () => {
  const { page, calls } = fixture(async () => ({ players: [
    { id: 2, nickname: '小明', relationship: 'none', avatar_url: '/avatar' },
    { id: 3, nickname: '小明', relationship: 'outgoing' }
  ], has_more: true }))
  page.setData({ keyword: '  ' })
  await page.searchPlayers()
  assert.equal(calls.length, 0)
  page.setData({ keyword: '小明' })
  await page.searchPlayers()
  assert.equal(page.data.results.length, 2)
  assert.equal(page.data.results[0].avatarSrc, 'https://test/avatar')
  assert.equal(page.data.results[1].actionText, '已发送申请')
  assert.equal(page.data.hasMore, true)
})

test('刷新好友清除先前搜索关系和提示，保留搜索昵称', async () => {
  const { page } = fixture(async url => url === '/friends'
    ? { friends: [{ id: 2 }], incoming: [], outgoing: [] }
    : { players: [{ id: 2, relationship: 'outgoing' }], has_more: true })
  page.setData({ keyword: '小明' })
  await page.searchPlayers()
  assert.equal(page.data.results[0].relationship, 'outgoing')
  await page.refresh()
  assert.equal(page.data.friends[0].id, 2)
  assert.equal(page.data.results.length, 0)
  assert.equal(page.data.searched, false)
  assert.equal(page.data.searching, false)
  assert.equal(page.data.hasMore, false)
  assert.equal(page.data.keyword, '小明')
})

test('刷新好友后先前搜索的延迟结果失效', async () => {
  let resolveSearch
  const { page } = fixture(url => url === '/friends'
    ? { friends: [{ id: 2 }], incoming: [], outgoing: [] }
    : new Promise(resolve => { resolveSearch = resolve }))
  page.setData({ keyword: '小明' })
  const pending = page.searchPlayers()
  await new Promise(resolve => setImmediate(resolve))
  await page.refresh()
  resolveSearch({ players: [{ id: 2, relationship: 'none' }], has_more: true })
  await pending
  assert.equal(page.data.results.length, 0)
  assert.equal(page.data.searched, false)
  assert.equal(page.data.searching, false)
  assert.equal(page.data.hasMore, false)
})

test('搜索不可用时提示其他可用操作，避免误认为没有玩家', async () => {
  const { page } = fixture(async () => { throw Object.assign(new Error('Not Found'), { statusCode: 404 }) })
  page.setData({ keyword: '小明' })
  await page.searchPlayers()
  assert.equal(page.data.searchError, '玩家搜索暂不可用。你仍可以查看已有好友和收到的申请。')
  assert.equal(page.data.searched, false)
  assert.equal(page.data.searching, false)
})

test('好友主页加载资料、分页记录并进入任务，返回时重新验证关系', async () => {
  let removed = false
  const { page, calls } = fixture(async url => {
    if (removed) throw Object.assign(new Error('好友关系已解除'), { statusCode: 403 })
    return { nickname: '朋友', avatar_url: '/avatar', completed_count: 2,
      records: [{ id: url.includes('?') ? 1 : 2, task_id: 10, place_name: '地点', spell: '咒语', created_at: 'today' }],
      next_cursor: url.includes('?') ? null : 2 }
  }, '../pages/friend-profile/index.js')
  await page.onShow()
  assert.equal(page.data.profile.avatarSrc, 'https://test/avatar')
  assert.equal(page.data.records[0].timeText, '时间:today')
  await page.onReachBottom()
  assert.equal(calls[1].url, '/friends/2/profile?before=2')
  assert.equal(page.data.records.length, 2)
  page.openTask({ currentTarget: { dataset: { id: 10 } } })
  assert.equal(calls[2].url, '/pages/task/index?id=10')
  page.onHide()
  assert.equal(page.data.profile, null)
  removed = true
  await page.onShow()
  assert.equal(page.data.profile, null)
  assert.equal(page.data.records.length, 0)
  assert.equal(page.data.error, '好友关系已解除')
})

test('好友主页离开后延迟响应失效，网络失败允许重新加载', async () => {
  let resolve
  const { page } = fixture(() => new Promise(done => { resolve = done }), '../pages/friend-profile/index.js')
  const pending = page.onShow()
  await new Promise(done => setImmediate(done))
  page.onHide()
  resolve({ nickname: '朋友', records: [], next_cursor: null })
  await pending
  assert.equal(page.data.profile, null)
  assert.equal(page.data.loading, false)
  const failed = fixture(async () => { throw new Error('网络失败') }, '../pages/friend-profile/index.js').page
  await failed.onShow()
  assert.equal(failed.data.error, '网络失败')
  assert.equal(failed.data.loading, false)
})

test('好友列表主页入口限制为已接受的好友', () => {
  const { page, calls } = fixture()
  page.setData({ friends: [{ id: 2 }] })
  page.openFriend({ currentTarget: { dataset: { id: 3 } } })
  assert.equal(calls.length, 0)
  page.openFriend({ currentTarget: { dataset: { id: 2 } } })
  assert.equal(calls[0].url, '/pages/friend-profile/index?id=2')
})

test('关系冲突重新同步列表并使变更期间的旧搜索失效', async () => {
  let resolveSearch, rejectMutation
  const { page } = fixture((url, options) => {
    if (url.startsWith('/players/search')) return new Promise(done => { resolveSearch = done })
    if (options) return new Promise((done, fail) => { rejectMutation = fail })
    return { friends: [], incoming: [{ id: 2, nickname: '新申请' }], outgoing: [] }
  })
  page.setData({ keyword: '朋友' })
  const search = page.searchPlayers()
  await new Promise(done => setImmediate(done))
  const mutation = page.decide({ currentTarget: { dataset: { id: 2, accept: 'yes' } } })
  await new Promise(done => setImmediate(done))
  resolveSearch({ players: [{ id: 2, relationship: 'none' }], has_more: true })
  await search
  assert.equal(page.data.results.length, 0)
  rejectMutation(Object.assign(new Error('好友申请已变化，请刷新'), { statusCode: 409 }))
  await mutation
  assert.equal(page.data.incoming[0].nickname, '新申请')
  assert.equal(page.data.results.length, 0)
  assert.equal(page.data.hasMore, false)
  assert.equal(page.data.error, '好友申请已变化，请刷新')
})

test('会话失效清空好友资料并阻止并行旧搜索恢复数据', async () => {
  let resolveSearch
  const { page } = fixture(url => {
    if (url.startsWith('/players/search')) return new Promise(done => { resolveSearch = done })
    throw Object.assign(new Error('请重新登录'), { statusCode: 401 })
  })
  page.setData({ friends: [{ id: 2 }], incoming: [{ id: 3 }], outgoing: [{ id: 4 }], keyword: '朋友' })
  const search = page.searchPlayers()
  await new Promise(done => setImmediate(done))
  await page.refresh()
  resolveSearch({ players: [{ id: 2, relationship: 'friends' }], has_more: false })
  await search
  assert.equal(page.data.friends.length + page.data.incoming.length + page.data.outgoing.length, 0)
  assert.equal(page.data.results.length, 0)
  assert.equal(page.data.error, '请重新登录')
  assert.equal(page.data.loading || page.data.searching, false)
})

test('解除好友确认框互斥，取消后可再次打开', async () => {
  const pending = []
  let confirmations = 0
  const { page, api, calls } = fixture()
  api.invoke = () => { confirmations += 1; return new Promise(done => { pending.push(done) }) }
  const event = { currentTarget: { dataset: { id: 2 } } }
  const first = page.remove(event)
  const duplicate = page.remove(event)
  const concurrentCount = confirmations
  pending.splice(0).forEach(done => done({ confirm: false }))
  await Promise.all([first, duplicate])
  assert.equal(concurrentCount, 1)
  assert.equal(calls.length, 0)
  const second = page.remove(event)
  assert.equal(confirmations, 2)
  pending.splice(0).forEach(done => done({ confirm: false }))
  await second
})
