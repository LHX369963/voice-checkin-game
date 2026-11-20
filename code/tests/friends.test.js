// AI-created: company=OpenAI; model=GPT-6; agent=Codex; date=2026-10-23
const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const vm = require('node:vm')

function fixture(request, pageFile = '../pages/friends/index.js', options = { id: '2' }) {
  let definition
  const calls = []
  const titles = []
  const api = { applyTheme() {}, ensurePlayer: async () => ({ id: 1 }),
    errorText: error => error.message, avatarUrl: value => value ? 'https://test' + value : '', formatTime: value => '时间:' + value,
    SERVICE_URL: 'https://test',
    recordView: record => ({ ...record, ordinal: record.ordinal || 1, timeText: '时间:' + record.created_at }),
    invoke: async () => ({ confirm: true }),
    request: async (url, options) => {
      calls.push({ url, options })
      return request ? request(url, options) : { friends: [], incoming: [], outgoing: [] }
    } }
  const wx = { vibrateShort: options => calls.push(options), pageScrollTo: options => calls.push(options),
    setNavigationBarTitle: options => titles.push(options.title), showToast() {}, stopPullDownRefresh() {},
    navigateTo: options => calls.push(options), navigateBack: () => calls.push({ navigateBack: true }) }
  const friendUtils = { exports: {} }
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../utils/util.js'), 'utf8'), {
    module: friendUtils, wx,
    require: () => ({ pinyin: name => ({ 张三: 'zhang san', 李四: 'li si' })[name] || name })
  })
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, pageFile), 'utf8'), {
    require: name => name === '../../utils/util' ? friendUtils.exports : api,
    Page: value => { definition = value }, wx
  })
  const page = { ...definition, data: { ...definition.data }, setData(value) { Object.assign(this.data, value) } }
  page.onLoad(options)
  return { page, calls, api, titles, wx }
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

test('好友按拼音首字母分组，数字和表情昵称集中在末尾并可定位', async () => {
  const { page, calls } = fixture(async () => ({
    friends: ['张三', '9号', 'Alice', '🙂', '李四'].map((nickname, id) => ({ id, nickname })),
    incoming: [], outgoing: []
  }))
  await page.onShow()
  assert.equal(page.data.friends.map(friend => friend.initial).join(','), 'A,L,Z,#,#')
  assert.equal(page.data.letterList.join(','), 'A,L,Z,#')
  page.onLetterTap({ currentTarget: { dataset: { anchor: 'anchor-other' } } })
  assert.equal(calls.at(-2).type, 'light')
  assert.equal(calls.at(-1).selector, '#anchor-other')
})

test('沿字母条滑动逐组跳转并轻震，松手清除高亮和未完成的定位', () => {
  const { page, calls, wx } = fixture()
  let onRects
  wx.createSelectorQuery = () => ({ selectAll: () => ({ fields() {} }), exec: callback => { onRects = callback } })
  const rects = ['A', 'B', 'other'].map((letter, index) => ({
    bottom: 120 + index * 20, dataset: { anchor: 'anchor-' + letter }
  }))
  const touch = clientY => ({ touches: [{ clientY }] })

  page.onLetterTouchStart(touch(110))
  page.onLetterTouchMove(touch(130))
  onRects([rects])
  assert.equal(page.data.activeLetterAnchor, 'anchor-B')
  page.onLetterTouchMove(touch(135))
  assert.equal(calls.length, 2)
  page.onLetterTouchMove(touch(152))
  assert.equal(page.data.activeLetterAnchor, 'anchor-other')
  assert.equal(calls.map(call => call.type || call.selector).join(','), 'light,#anchor-B,light,#anchor-other')
  page.onLetterTouchEnd()
  assert.equal(page.data.activeLetterAnchor, '')

  page.onLetterTouchStart(touch(110))
  page.onLetterTouchMove(touch(130))
  page.onLetterTouchEnd()
  onRects([rects])
  assert.equal(calls.length, 4)
})

test('未选择搜索结果及已有好友无法申请，接受拒绝及撤回使用对应接口', async () => {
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
  assert.equal(page.data.results[1].actionText, '已申请')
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

test('添加好友搜索暂不可用时提示稍后重试', async () => {
  const { page } = fixture(async () => { throw Object.assign(new Error('Not Found'), { statusCode: 404 }) })
  page.setData({ keyword: '小明' })
  await page.searchPlayers()
  assert.equal(page.data.searchError, '添加好友暂不可用，请稍后重试。')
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
  }, '../pages/friend-profile/index.js', { id: '2', view: 'records' })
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

test('撤回申请确认框互斥，取消后可再次打开', async () => {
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

test('好友主页解除好友确认互斥，取消后可重试并返回列表', async () => {
  const { page, api, calls } = fixture(async () => ({ nickname: '朋友', records: [], next_cursor: null }), '../pages/friend-profile/index.js')
  await page.onShow()
  let resolveModal
  let confirmations = 0
  api.invoke = async (method, options) => {
    assert.equal(method, 'showModal')
    assert.equal(options.title, '解除好友')
    assert.ok(options.content.includes('朋友'))
    confirmations += 1
    return new Promise(resolve => { resolveModal = resolve })
  }
  const first = page.removeFriend()
  await page.removeFriend()
  assert.equal(confirmations, 1)
  resolveModal({ confirm: false })
  await first
  assert.equal(calls.length, 1)
  assert.ok(page.data.profile)
  const second = page.removeFriend()
  resolveModal({ confirm: true })
  await second
  assert.equal(calls[1].url, '/friends/2')
  assert.equal(calls[1].options.method, 'DELETE')
  assert.equal(calls[2].navigateBack, true)
  assert.equal(page.data.profile, null)
  assert.equal(page.data.records.length, 0)
  assert.equal(page.data.busy, false)
})

test('好友主页解除失败可重试，提交期间阻止重复操作和分页', async () => {
  let rejectRemoval
  const { page, api, calls } = fixture(async (url, options) => options
    ? new Promise((resolve, reject) => { rejectRemoval = reject })
    : { nickname: '朋友', records: [{ task_id: 10 }], next_cursor: 2 }, '../pages/friend-profile/index.js')
  await page.onShow()
  const removal = page.removeFriend()
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(page.data.busy, true)
  await page.removeFriend()
  await page.loadProfile()
  await page.onReachBottom()
  page.openTask({ currentTarget: { dataset: { id: 10 } } })
  assert.equal(calls.length, 2)
  rejectRemoval(new Error('网络失败'))
  await removal
  assert.equal(page.data.error, '网络失败')
  assert.equal(page.data.busy, false)
  assert.equal(page.data.profile.nickname, '朋友')
  api.request = async () => ({})
  await page.removeFriend()
  assert.equal(page.data.profile, null)
  assert.equal(calls.at(-1).navigateBack, true)
})

test('好友主页离开后确认结果失效，解除期间返回主页会重新加载', async () => {
  const { page, api, calls } = fixture(async () => ({ nickname: '朋友', records: [], next_cursor: null }), '../pages/friend-profile/index.js')
  await page.onShow()
  let resolveModal
  api.invoke = () => new Promise(resolve => { resolveModal = resolve })
  const confirming = page.removeFriend()
  page.onHide()
  resolveModal({ confirm: true })
  await confirming
  assert.equal(calls.length, 1)
  await page.onShow()
  let resolveRemoval
  api.invoke = async () => ({ confirm: true })
  api.request = async (url, options) => options
    ? new Promise(resolve => { resolveRemoval = resolve })
    : { nickname: '朋友', records: [], next_cursor: null }
  const removal = page.removeFriend()
  await new Promise(resolve => setImmediate(resolve))
  page.onHide()
  await page.onShow()
  resolveRemoval({})
  await removal
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(page.data.busy, false)
  assert.equal(page.data.profile.nickname, '朋友')
  assert.equal(calls.some(call => call.navigateBack), false)
})

test('好友页面入口使用独立原生导航，返回后恢复主页面标题', async () => {
  const { page, calls, titles } = fixture()
  await page.onShow()
  assert.equal(page.data.view, 'friends')
  assert.equal(titles.at(-1), '我的好友')
  page.openAddFriend()
  page.openRequests()
  assert.equal(calls[1].url, '/pages/friends/index?view=add')
  assert.equal(calls[2].url, '/pages/friends/index?view=requests')
  for (const [view, title] of [['add', '添加好友'], ['requests', '好友申请'], ['invalid', '我的好友']]) {
    const child = fixture(undefined, '../pages/friends/index.js', { view })
    await child.page.onShow()
    assert.equal(child.titles.at(-1), title)
    assert.equal(child.page.data.friendTab, 'incoming')
  }
  await page.onShow()
  assert.equal(titles.at(-1), '我的好友')
})

test('搜索好友在本地筛选昵称，保留完整好友关系及刷新后的筛选', async () => {
  let friends = [{ id: 2, nickname: '朋友 Alice', avatar_url: '/avatar' }, { id: 3, nickname: '朋友 小明' }]
  const { page, calls } = fixture(async () => ({ friends, incoming: [], outgoing: [] }))
  await page.onShow()
  page.onFriendSearchInput({ detail: { value: ' ALICE ' } })
  assert.equal(calls.length, 1)
  assert.equal(page.data.visibleFriends.length, 1)
  assert.equal(page.data.visibleFriends[0].id, 2)
  assert.equal(page.data.visibleFriends[0].avatarSrc, 'https://test/avatar')
  assert.equal(page.data.friends.length, 2)
  friends = [{ id: 4, nickname: 'Alice 新朋友' }, { id: 3, nickname: '朋友 小明' }]
  await page.refresh()
  assert.equal(page.data.visibleFriends.length, 1)
  assert.equal(page.data.visibleFriends[0].id, 4)
  page.onFriendSearchInput({ detail: { value: '不存在' } })
  assert.equal(page.data.visibleFriends.length, 0)
  page.onFriendSearchInput({ detail: { value: '' } })
  assert.equal(page.data.visibleFriends.length, 2)
})

test('添加好友后搜索结果更新为已申请，返回添加页面时重新读取关系', async () => {
  let relationship = 'none'
  const { page, calls } = fixture(async (url, options) => {
    if (options) { relationship = 'outgoing'; return {} }
    if (url.startsWith('/players/search')) return { players: [{ id: 2, nickname: '朋友', relationship }], has_more: false }
    return { friends: [], incoming: [], outgoing: relationship === 'outgoing' ? [{ id: 2, nickname: '朋友' }] : [] }
  }, '../pages/friends/index.js', { view: 'add' })
  await page.onShow()
  page.onSearchInput({ detail: { value: '朋友' } })
  await page.searchPlayers()
  await page.addFriend({ currentTarget: { dataset: { id: 2 } } })
  assert.equal(page.data.results[0].relationship, 'outgoing')
  assert.equal(page.data.results[0].actionText, '已申请')
  assert.equal(page.data.outgoing.length, 1)
  relationship = 'incoming'
  await page.onShow()
  assert.equal(page.data.results[0].relationship, 'incoming')
  page.openRequests()
  assert.equal(calls.at(-1).url, '/pages/friends/index?view=requests')
})

test('会话失效同时清空筛选好友列表', async () => {
  const { page } = fixture(async () => { throw Object.assign(new Error('请重新登录'), { statusCode: 401 }) })
  page.setData({ friends: [{ id: 2, nickname: '朋友' }], visibleFriends: [{ id: 2, nickname: '朋友' }] })
  await page.refresh()
  assert.equal(page.data.visibleFriends.length, 0)
  assert.equal(page.data.friends.length, 0)
})

test('打开和反复进入申请页保留收到的申请，接受或拒绝后同步数量', async () => {
  let incoming = [{ id: 2, nickname: '朋友甲' }, { id: 3, nickname: '朋友乙' }]
  const request = async (url, options) => {
    if (options) { incoming = incoming.filter(item => url !== '/friends/' + item.id); return {} }
    return { friends: [], incoming, outgoing: [{ id: 4, nickname: '朋友丙' }] }
  }
  const main = fixture(request).page
  await main.onShow()
  assert.equal(main.data.incoming.length, 2)
  main.openRequests()
  assert.equal(main.data.incoming.length, 2)
  const requests = fixture(request, '../pages/friends/index.js', { view: 'requests' }).page
  await requests.onShow()
  requests.setFriendTab({ currentTarget: { dataset: { tab: 'outgoing' } } })
  await requests.onShow()
  await main.onShow()
  assert.equal(main.data.incoming.length, 2)
  await requests.decide({ currentTarget: { dataset: { id: 2, accept: 'yes' } } })
  await main.onShow()
  assert.equal(main.data.incoming.length, 1)
  await requests.decide({ currentTarget: { dataset: { id: 3, accept: 'no' } } })
  await main.onShow()
  assert.equal(main.data.incoming.length, 0)
  assert.equal(main.data.outgoing.length, 1)
})

test('好友主页展示 ID 与最近两条记录，全部记录使用独立入口和关系校验', async () => {
  const { page, calls } = fixture(async () => ({ id: 2, nickname: '朋友', checkin_count: 4, visible_record_count: 4,
    records: [4, 3, 2, 1].map(id => ({ id, task_id: id, created_at: 'today' })), next_cursor: 1 }), '../pages/friend-profile/index.js')
  await page.onShow()
  assert.equal(page.data.profile.id, 2)
  assert.equal(page.data.records.length, 2)
  assert.equal(page.data.records[0].id, 4)
  await page.onReachBottom()
  assert.equal(calls.length, 1)
  page.openAllRecords()
  assert.equal(calls[1].url, '/pages/friend-profile/index?id=2&view=records')
})
