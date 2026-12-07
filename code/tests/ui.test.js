// AI-created: company=OpenAI; model=unknown; agent=Codex; date=2026-10-27
const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const vm = require('node:vm')

const root = path.resolve(__dirname, '..')
const pages = JSON.parse(fs.readFileSync(path.join(root, 'app.json'), 'utf8')).pages
const required = {
  index: ['locate', 'createTask', 'selectTask', 'openTask', 'toggleFilters', 'changeFilters'],
  tasks: ['toggleFilter', 'closeFilters', 'setMode', 'onSearchInput', 'clearSearch', 'onFilterChange', 'onSortChange', 'openTask', 'createTask'],
  create: ['choosePlace', 'onTitleInput', 'onSpellInput', 'onVisibility', 'chooseRecipients', 'onCountInput', 'onRepeatSwitch', 'onRadiusInput', 'onRadiusSlide', 'onDeadlineSwitch', 'onDeadlineDate', 'onDeadlineTime', 'publish', 'checkService', 'loadTask'],
  task: ['action', 'locate', 'toggleLocation', 'cancelRecording', 'openLocation', 'editTask', 'manageTask', 'decideAssignment', 'retryPending', 'discardPending', 'setRecordScope', 'loadMoreRecords', 'loadTask'],
  friends: ['onFriendSearchInput', 'openAddFriend', 'openRequests', 'searchPlayers', 'addFriend', 'decide', 'remove', 'openFriend', 'refresh'],
  'friend-profile': ['loadProfile', 'openTask', 'removeFriend', 'openAllRecords'],
  recipients: ['onSelection', 'confirm', 'loadFriends'],
  rankings: ['setMetric', 'loadRankings', 'openTasks'],
  profile: ['openProfileEditor', 'openAllRecords', 'openPublishedTasks', 'openCompletedTasks', 'openSettings', 'openFriends', 'openRankings', 'openTask', 'loadProfile'],
  'profile-edit': ['onChooseAvatar', 'onNicknameInput', 'saveNickname', 'loadProfile'],
  settings: ['openProfileEditor', 'openPrivacyContract', 'openAbout', 'onActionError']
}

for (const page of pages) test('模板事件与功能入口完整：' + page, () => {
  const source = fs.readFileSync(path.join(root, page + '.js'), 'utf8')
  const markup = fs.readFileSync(path.join(root, page + '.wxml'), 'utf8')
  let definition
  vm.runInNewContext(source, { Page: value => { definition = value }, require: name => {
    if (name.endsWith('/task-query')) return require('../utils/task-query')
    if (name.endsWith('/utils/util')) return require('../utils/util')
    return {}
  }, wx: {} }, { filename: page })
  const events = [...markup.matchAll(/(?:bind|catch):?[a-zA-Z]+="([a-zA-Z_$][\w$]*)"/g)].map(value => value[1])
  for (const handler of events) assert.equal(typeof definition[handler], 'function', page + ': ' + handler)
  for (const handler of required[page.split('/')[1]]) assert.ok(events.includes(handler), 'Missing entry: ' + handler)
})

test('地图和任务主页共用顶部栏尺寸与顶部间距', () => {
  const shared = fs.readFileSync(path.join(root, 'app.wxss'), 'utf8')
  for (const page of ['index', 'tasks']) {
    const markup = fs.readFileSync(path.join(root, 'pages', page, 'index.wxml'), 'utf8')
    assert.match(markup, /<view class="home-toolbar(?: map-toolbar)?">/)
    assert.match(markup, /<view class="home-toolbar-title">/)
  }
  const map = fs.readFileSync(path.join(root, 'pages/index/index.wxss'), 'utf8')
  assert.match(shared, /\.page\s*\{[^}]*padding: 12px var\(--gutter\) 24px;/)
  assert.match(map, /\.map-page\s*\{[^}]*padding: 12px 0 0;/)
  assert.match(map, /\.map-toolbar\s*\{[^}]*padding: 0 var\(--gutter\);/)
  assert.match(shared, /\.home-toolbar\s*\{[^}]*align-items: center;[^}]*min-height: 44px;[^}]*margin-bottom: 12px;/)
})

test('个人页设置入口排列在打卡排行之后，编号使用 ID 格式', () => {
  const markup = fs.readFileSync(path.join(root, 'pages/profile/index.wxml'), 'utf8')
  const style = fs.readFileSync(path.join(root, 'pages/profile/index.wxss'), 'utf8')
  assert.equal((markup.match(/bindtap="openSettings"/g) || []).length, 1)
  assert.match(markup, /class="navigation-row" bindtap="openSettings"/)
  assert.ok(markup.indexOf('bindtap="openSettings"') > markup.indexOf('bindtap="openRankings"'))
  assert.match(markup, /ID：\{\{player.id\}\}/)
  assert.ok(markup.includes('bindtap="openProfileEditor"'))
  assert.doesNotMatch(markup + style, /profile-toolbar|玩家 #/)
})

test('任务列表和详情使用单行主标题，并展示地点副标题', () => {
  for (const [page, value, selector] of [['tasks', 'item', 'title'], ['task', 'task', 'page-title']]) {
    const markup = fs.readFileSync(path.join(root, 'pages', page, 'index.wxml'), 'utf8')
    const style = fs.readFileSync(path.join(root, 'pages', page, 'index.wxss'), 'utf8')
    assert.ok(markup.includes('class="' + selector + '">{{' + value + '.title}}</view>'))
    assert.ok(markup.includes('class="meta task-place">{{' + value + '.place_name}}</view>'))
    assert.match(style, new RegExp('\\.' + selector + '\\s*\\{[^}]*overflow: hidden;[^}]*white-space: nowrap;[^}]*text-overflow: ellipsis;'))
  }
})

test('本人和好友打卡记录分别显示单行任务标题与地点', () => {
  for (const page of ['profile', 'friend-profile']) {
    const markup = fs.readFileSync(path.join(root, 'pages', page, 'index.wxml'), 'utf8')
    const style = fs.readFileSync(path.join(root, 'pages', page, 'index.wxss'), 'utf8')
    assert.match(markup, /class="history-title">\{\{item.title\}\}/)
    assert.match(markup, /class="meta history-place">\{\{item.place_name\}\}/)
    const recordStart = markup.indexOf('wx:for="{{records}}"')
    const recordEnd = markup.indexOf('\n', recordStart)
    const record = markup.slice(recordStart, recordEnd)
    assert.match(record, /class="badge info" wx:if="[^"\n]*item.ordinal > 1/)
    assert.match(record, /本任务第 \{\{item.ordinal\}\} 次/)
    assert.doesNotMatch(record, /item.spell|badge active/)
    assert.match(markup, /共 \{\{[^}]*checkin_count[^}]*\}\} 次打卡/)

    assert.match(style, /\.history-title\s*\{[^}]*min-width: 0;[^}]*overflow: hidden;[^}]*white-space: nowrap;[^}]*text-overflow: ellipsis;/)
  }
})

test('地图和定位按钮位于第1步，录音和取消入口位于第2步', () => {
  const markup = fs.readFileSync(path.join(root, 'pages/task/index.wxml'), 'utf8')
  const stepOne = markup.indexOf('第 1 步</text><text>校验定位')
  const preview = markup.indexOf('class="map map-preview task-map"')
  const stepTwo = markup.indexOf('第 2 步</text><text>语音打卡')
  assert.ok(stepOne >= 0 && stepOne < preview && preview < stepTwo)
  assert.match(markup.slice(preview, stepTwo), /<button class="checkin-action" bindtap="locate"/)
  assert.ok(markup.indexOf('class="spell"') > stepTwo)
  assert.match(markup, /bindtap="cancelRecording"/)
  assert.equal([...markup.matchAll(/bindtap="action"/g)].length, 2)
  assert.match(markup, /<button id="record-mic"[^>]+bindtap="action"/)
  assert.match(markup, /phase === 'recording' && !holdRecording}}" class="mic-stop-icon"/)
  assert.match(markup, /locationState === 'outside' \|\| locationState === 'uncertain'/)
  assert.match(markup, /查询打卡结果/)
  assert.doesNotMatch(markup, /查询结果并重试|首次成功名额已满或本人已完成/)
})

test('发布字段错误具有就地提示和可滚动的对应目标', () => {
  const markup = fs.readFileSync(path.join(root, 'pages/create/index.wxml'), 'utf8')
  for (const field of ['title', 'place', 'spell', 'recipients', 'maxSuccessCount', 'radius', 'deadline']) {
    assert.ok(markup.includes('id="field-' + field + '"'))
    assert.ok(markup.includes('{{fieldErrors.' + field + '}}'))
  }
  assert.match(markup, /class="meta submit-hint"/)
  assert.match(markup, /谁可以参与/)
  assert.match(markup, /首次打卡人数上限/)
  assert.match(markup, /mode="date" value="{{deadlineDate}}" start="{{today}}"[^>]*><view class="picker-value">{{deadlineDate \|\| '选择日期'}}/)
  assert.match(markup, /mode="time" value="{{deadlineTime}}"[^>]*><view class="picker-value">{{deadlineTime \|\| '选择时间'}}/)
  assert.doesNotMatch(markup, /\{\{[^}]*\.\w+\(/)
})

test('主题文字和语义色在实际背景上具有可读对比度', () => {
  const css = fs.readFileSync(path.join(root, 'app.wxss'), 'utf8')
  const colors = Object.fromEntries([...css.matchAll(/--([\w-]+):\s*(#[\da-f]{6})/gi)].map(value => [value[1], value[2]]))
  const luminance = color => color.slice(1).match(/../g).map(value => parseInt(value, 16) / 255)
    .map(value => value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4)
    .reduce((sum, value, index) => sum + value * [0.2126, 0.7152, 0.0722][index], 0)
  for (const [foreground, background] of [[colors.ink, colors.surface], [colors.muted, colors.surface],
    [colors.muted, colors.canvas], [colors.surface, colors.brand], ['#076747', colors['brand-soft']],
    [colors.danger, '#fff1f0'], [colors.warning, '#fff3d6'], [colors.info, '#eaf3fb']]) {
    const values = [luminance(foreground), luminance(background)].sort((a, b) => a - b)
    assert.ok((values[1] + 0.05) / (values[0] + 0.05) >= 4.5, foreground + ' on ' + background)
  }
})

test('基础样式禁用装饰主题，主表单保留原生控件和提交互斥', () => {
  const css = fs.readFileSync(path.join(root, 'app.wxss'), 'utf8')
  assert.doesNotMatch(css, /gradient|backdrop-filter|glass-theme|letter-spacing:\s*-/)
  const markup = fs.readFileSync(path.join(root, 'pages/create/index.wxml'), 'utf8')
  for (const control of ['radio-group', 'radio', 'switch', 'slider', 'picker', 'input']) assert.ok(markup.includes('<' + control))
  assert.match(markup, /bindtap="publish"[^>]*disabled="\{\{[^}]*!serviceReady[^}]*!place[^}]*!spell/)
})

test('全部注册页面使用同一主题与固定字号，清除已移除主题调用', () => {
  for (const page of pages) {
    const markup = fs.readFileSync(path.join(root, page + '.wxml'), 'utf8')
    const styles = fs.readFileSync(path.join(root, page + '.wxss'), 'utf8')
    assert.doesNotMatch(markup + styles, /glassTheme|glass-theme|glass-button|bd-card|bd-button|backdrop-filter|gradient/)
    assert.doesNotMatch(styles, /font-size:\s*[^;}]*(?:rpx|vw)|letter-spacing:\s*-/)
  }
  const api = fs.readFileSync(path.join(root, 'utils/api.js'), 'utf8')
  assert.doesNotMatch(api, /isGlassTheme|setGlassTheme|THEME_KEY/)
})

test('原生导航和页面引用的本地图标存在且可解码为有尺寸的 PNG', () => {
  const app = JSON.parse(fs.readFileSync(path.join(root, 'app.json'), 'utf8'))
  const assets = new Set(app.tabBar.list.flatMap(item => [item.iconPath, item.selectedIconPath]))
  for (const page of pages) {
    const markup = fs.readFileSync(path.join(root, page + '.wxml'), 'utf8')
    for (const match of markup.matchAll(/src="(\/assets\/[^"{}]+)"/g)) assets.add(match[1].slice(1))
  }
  for (const asset of assets) {
    const image = fs.readFileSync(path.join(root, asset))
    assert.equal(image.subarray(1, 4).toString(), 'PNG', asset)
    assert.ok(image.readUInt32BE(16) > 0 && image.readUInt32BE(20) > 0, asset)
  }
})

test('好友整行进入主页，解除好友位于主页底部', () => {
  const list = fs.readFileSync(path.join(root, 'pages/friends/index.wxml'), 'utf8')
  const profile = fs.readFileSync(path.join(root, 'pages/friend-profile/index.wxml'), 'utf8')
  assert.match(list, /<block wx:for="{{visibleFriends}}"[^>]*>[\s\S]*?<view class="friend-row"[^>]*bindtap="openFriend"/)
  assert.doesNotMatch(list, /remove-friend|friend-link|>解除</)
  assert.ok(profile.indexOf('bindtap="removeFriend"') > profile.indexOf('成功打卡记录'))
  assert.match(profile, /class="button-danger remove-friend" bindtap="removeFriend"[^>]*>解除好友<\/button>/)
})

test('好友筛选、添加好友和申请标签分别展示在对应页面', () => {
  const markup = fs.readFileSync(path.join(root, 'pages/friends/index.wxml'), 'utf8')
  const main = markup.slice(markup.indexOf('<block'), markup.indexOf('</block>'))
  assert.ok(main.includes('wx:if="{{view === \'friends\'}}"'))
  assert.ok(main.includes('placeholder="搜索好友昵称"'))
  assert.ok(main.includes('bindtap="openAddFriend"'))
  assert.ok(main.includes('bindtap="openRequests"'))
  const toolbar = main.slice(main.indexOf('<view class="friends-toolbar">'), main.indexOf('<view class="friend-search'))
  assert.ok(toolbar.includes('bindtap="openRequests"'))
  assert.ok(toolbar.includes('bindtap="openAddFriend"'))
  assert.ok(toolbar.includes('class="badge pending"'))
  assert.doesNotMatch(markup, /request-entry/)
  assert.doesNotMatch(main, /bindtap="searchPlayers"|class="tabs"/)
  assert.ok(markup.includes('<view class="friend-search" wx:if="{{view === \'add\'}}">'))
  assert.ok(markup.includes('placeholder="输入玩家昵称"'))
  assert.ok(markup.includes('<view class="tabs" wx:if="{{view === \'requests\'}}">'))
  assert.doesNotMatch(markup, /data-tab="friends"|搜索玩家昵称|>我的好友</)
  assert.ok(markup.includes('>处理申请</button>'))
})

test('好友申请红点固定在按钮右上角并由收到的待处理申请控制', () => {
  const markup = fs.readFileSync(path.join(root, 'pages/friends/index.wxml'), 'utf8')
  const style = fs.readFileSync(path.join(root, 'pages/friends/index.wxss'), 'utf8')
  assert.ok(markup.includes('class="button-outline friends-request-button"'))
  assert.ok(markup.includes('<view class="friend-request-dot" wx:if="{{incoming.length}}" aria-hidden="true"></view></button>'))
  assert.ok(style.includes('.friends-request-button { position: relative; }'))
  assert.ok(style.includes('.friend-request-dot { position: absolute; top: 6px; right: 6px;'))
  assert.ok(style.includes('background: var(--danger);'))
})

test('个人和好友主页提供全部记录入口，次数紧邻标题且解除按钮铺满宽度', () => {
  for (const name of ['profile', 'friend-profile']) {
    const markup = fs.readFileSync(path.join(root, 'pages', name, 'index.wxml'), 'utf8')
    const style = fs.readFileSync(path.join(root, 'pages', name, 'index.wxss'), 'utf8')
    assert.ok(markup.includes('class="section-heading history-section-heading"'))
    assert.ok(markup.includes('bindtap="openAllRecords"'))
    assert.ok(markup.includes('查看全部记录'))
    assert.ok(style.includes('.history-section-heading { justify-content: flex-start; gap: 8px; }'))
  }
  const friend = fs.readFileSync(path.join(root, 'pages/friend-profile/index.wxml'), 'utf8')
  const style = fs.readFileSync(path.join(root, 'pages/friend-profile/index.wxss'), 'utf8')
  assert.ok(friend.includes('ID：{{profile.id}}'))
  assert.doesNotMatch(friend, /page-title|完成任务数|累计打卡次数/)
  assert.ok(style.includes('.page .remove-friend { display: block; width: 100%; }'))
  assert.ok(style.includes('.page .remove-friend:not([disabled]) { color: #ffffff; background: var(--danger); }'))
  const profile = fs.readFileSync(path.join(root, 'pages/profile/index.wxml'), 'utf8')
  assert.ok(profile.includes('bindtap="openPublishedTasks"'))
  assert.ok(profile.includes('bindtap="openCompletedTasks"'))
  const task = fs.readFileSync(path.join(root, 'pages/task/index.wxml'), 'utf8')
  assert.ok(task.includes('第 {{item.ordinal}} 次'))
})

test('地图和任务页面统一两组标签，未打卡使用淡红背景', () => {
  for (const page of ['index', 'tasks', 'task', 'friend-profile']) {
    const markup = fs.readFileSync(path.join(root, 'pages', page, 'index.wxml'), 'utf8')
    assert.match(markup, /class="badge \{\{(?:item|task)\.statusClass\}\}"/)
    assert.match(markup, /class="badge \{\{(?:item|task)\.completionClass\}\}"/)
    assert.doesNotMatch(markup, /显示已删除任务|任务已删除|已截止/)
  }
  const shared = fs.readFileSync(path.join(root, 'app.wxss'), 'utf8')
  assert.match(shared, /\.unchecked \{ color: var\(--danger\); background: #fff1f0; \}/)
})

test('设置一级界面按顺序展示五项入口，权限与反馈使用微信原生按钮', () => {
  const markup = fs.readFileSync(path.join(root, 'pages/settings/index.wxml'), 'utf8')
  const labels = ['个人资料', '系统权限', '隐私保护指引', '意见反馈', '关于小程序']
  const positions = labels.map(label => markup.indexOf('>' + label + '<'))
  assert.ok(positions.every(position => position >= 0))
  assert.deepEqual(positions, positions.slice().sort((a, b) => a - b))
  assert.ok(markup.includes('open-type="openSetting"'))
  assert.ok(markup.includes('open-type="feedback"'))
  assert.doesNotMatch(markup, /page-title|<switch/)
})

test('资料页展示只读 ID，头像与昵称分别使用原生编辑能力', () => {
  const markup = fs.readFileSync(path.join(root, 'pages/profile-edit/index.wxml'), 'utf8')
  assert.ok(markup.includes('open-type="chooseAvatar"'))
  assert.ok(markup.includes('type="nickname"'))
  assert.ok(markup.includes('<text class="meta">{{player.id}}</text>'))
  assert.equal((markup.match(/<input /g) || []).length, 1)
  assert.doesNotMatch(markup, /textarea|signature/)
})

test('地图共用右上角筛选，任务页筛选位于排序和定位之间', () => {
  const map = fs.readFileSync(path.join(root, 'pages/index/index.wxml'), 'utf8')
  assert.equal((map.match(/<checkbox-group/g) || []).length, 1)
  assert.ok(map.indexOf('bindchange="changeFilters"') < map.indexOf('class="map-sheet"'))
  assert.doesNotMatch(map, /nearbyFilters|changeNearbyFilters/)
  const tasks = fs.readFileSync(path.join(root, 'pages/tasks/index.wxml'), 'utf8')
  const sort = tasks.indexOf('aria-label="任务排序"')
  const filters = tasks.indexOf('class="query-filter"')
  const locate = tasks.indexOf('aria-label="更新定位"')
  assert.ok(sort < filters && filters < locate)
  assert.match(tasks, /bindtap="toggleFilter"/)
  assert.match(tasks, /class="query-filter-menu query-filter-menu-{{group.value}}" wx:if="\{\{activeFilter === group.value\}\}"/)
  assert.doesNotMatch(tasks, /可重复打卡|class="meta" wx:if="\{\{item.myCompleted\}\}"/)
  const count = tasks.indexOf('成功 {{item.my_checkin_count}} 次')
  const hint = tasks.indexOf('{{item.participationText}}')
  assert.ok(count < hint)
  assert.ok(tasks.includes('class="badge info" wx:if="{{item.myCompleted}}"'))
})

test('排序与两组筛选共用入口样式，弹层分别锚定按钮，排序使用自定义菜单', () => {
  const markup = fs.readFileSync(path.join(root, 'pages/tasks/index.wxml'), 'utf8')
  const css = fs.readFileSync(path.join(root, 'pages/tasks/index.wxss'), 'utf8')
  assert.doesNotMatch(markup, /<picker\b/)
  assert.equal((markup.match(/class="query-filter-button"/g) || []).length, 2)
  assert.match(markup, /class="query-filter-menu query-sort-menu"/)
  assert.match(markup, /data-index="\{\{index\}\}" bindtap="onSortChange"/)
  assert.match(css, /\.query-filter \{ position: relative;/)
  assert.match(css, /\.query-filter-menu-completion \{ left: auto; right: 0;/)
  assert.match(css, /\.query-filter-menu \{[^}]*left: 0;/)
  assert.doesNotMatch(css, /query-picker/)
  assert.match(css, /\.query-options \{[^}]*gap: 8px;/)
  assert.match(css, /\.query-filter \{[^}]*flex: 1; min-width: 0;/)
  assert.match(css, /\.query-filter-menu \.task-filter-options \{ flex-direction: column;/)
  assert.match(css, /\.query-filter-menu-participation, \.query-filter-menu-completion \{ width: calc\(100% - 4px\);/)
})

test('两个榜单共用前三名奖牌底图，列表移除人数和指标表头', () => {
  const markup = fs.readFileSync(path.join(root, 'pages/rankings/index.wxml'), 'utf8')
  const css = fs.readFileSync(path.join(root, 'pages/rankings/index.wxss'), 'utf8')
  assert.match(markup, /item.rank <= 3 \? 'rank-medal rank-medal-'/)
  assert.ok(markup.includes('class="rank-digit">{{item.rank}}</text>'))
  assert.doesNotMatch(markup + css, /ranking-header|leading-rank/)
  assert.equal(markup.includes('{{totalCount}} 人上榜'), false)
  for (const rank of [1, 2, 3]) assert.ok(css.includes('.rank-medal-' + rank + ' {'))
  assert.ok(css.includes('.rank-medal::before'))
  assert.ok(css.includes('.rank-medal::after'))
})

test('打卡页精简提示、使用两类记录，并统一参与类型和次数标签配色', () => {
  const markup = fs.readFileSync(path.join(root, 'pages/task/index.wxml'), 'utf8')
  const css = fs.readFileSync(path.join(root, 'pages/task/index.wxss'), 'utf8')
  assert.ok(markup.includes("task.visibility === 'directed' ? 'pending' : 'public-task'"))
  assert.ok(css.includes('.public-task { color: #7042a0; background: #f2eafa; }'))
  assert.doesNotMatch(markup, /√定位成功/)
  assert.ok(markup.includes('<icon type="success" size="14" color="#096448" /><text>定位成功</text>'))
  assert.ok(markup.includes('aria-expanded="{{locationExpanded}}"'))
  assert.ok(markup.includes('wx:if="{{!task.canChallenge || locationExpanded}}"'))
  assert.ok(markup.includes('<view>可点按 · 可长按</view><view>本任务最长录音 {{maxSeconds}} 秒</view>'))
  assert.doesNotMatch(markup + css, /challenge-caption|device-hint|可重复成功|每次独立记录/)
  assert.ok(markup.includes('<view class="section rules-summary">'))
  assert.match(css, /\.rules-summary \{ display: grid; grid-template-columns: repeat\(2,/)
  assert.ok(markup.includes('<view class="title">打卡记录</view>'))
  assert.ok(markup.includes('>全部记录</button>'))
  assert.ok(markup.includes('>我的记录</button>'))
  assert.doesNotMatch(markup, /data-scope="place"|同地点|我的历次/)
  assert.ok(markup.includes('<text class="badge info">第 {{item.ordinal}} 次</text>'))
})


// 使用轻量节点替身验证网页审查操作，资料存储与并发由服务端接口测试覆盖。
function reviewPageHarness(responder) {
  class Node {
    constructor(tag = 'div', attrs = {}) {
      this.tag = tag; this.attrs = attrs; this.children = []; this.dataset = {}
      this.value = attrs.value || ''; this.hidden = 'hidden' in attrs; this.disabled = 'disabled' in attrs
      this.isConnected = true
      for (const [key, value] of Object.entries(attrs)) if (key.startsWith('data-')) this.dataset[key.slice(5).replace(/-([a-z])/g, (_, c) => c.toUpperCase())] = value
      this.classList = { toggle() {} }
    }
    set innerHTML(value) {
      this.markup = value; this.children = []
      for (const match of value.matchAll(/<([a-z][\w-]*)\b([^>]*)>/gi)) {
        const attrs = {}
        for (const attr of match[2].matchAll(/([\w-]+)(?:="([^"]*)")?/g)) attrs[attr[1]] = attr[2] || ''
        this.children.push(new Node(match[1], attrs))
      }
    }
    get innerHTML() { return this.markup || '' }
    all() { return this.children.flatMap(child => [child, ...child.all()]) }
    querySelectorAll(selector) {
      return this.all().filter(node => selector === 'button' ? node.tag === 'button' : selector.startsWith('#') ? node.attrs.id === selector.slice(1) : selector.startsWith('[') ? selector.slice(1, -1) in node.attrs : false)
    }
    querySelector(selector) { return this.querySelectorAll(selector)[0] || null }
    setAttribute(name, value) { this.attrs[name] = value }
    focus() {}
  }
  const stage = new Node(); const backdrop = new Node(); const calls = []; const messages = []
  const state = { player: { id: 1, is_admin: true } }
  const web = fs.readFileSync(path.join(root, '../web/app.js'), 'utf8')
  const start = web.indexOf('  function renderProfileReviewsPage(stage) {')
  const end = web.indexOf('  // 分页查看反馈和删除记录', start)
  const escape = value => String(value).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
  vm.runInNewContext(web.slice(start, end) + '\nrenderProfileReviewsPage(stage)', {
    stage, state, URLSearchParams, document: { getElementById: () => backdrop },
    esc: escape, avatarHtml: () => '<span>BIT</span>', formatTime: value => value,
    apiRequest: async (url, options) => { calls.push({ url, options }); return responder(url, options, calls.length) },
    showToast: value => messages.push(value), saveStoredPlayer() {}, renderTopAccountSlot() {},
    closeModal: () => { backdrop.hidden = true; backdrop.innerHTML = '' }
  })
  return { stage, backdrop, state, calls, messages }
}

const reviewFixture = (history = false) => ({
  items: [{ id: 101, player_id: 6, field: 'username', version: 7, status: 'pending', nickname: '<用户>', signature: '校园生活', updated_at: '2026-12-07', reviewed_at: '2026-12-07', decision: history ? 'approved' : undefined, admin_id: 1, admin_name: '管理员' }],
  total_count: 1, page_size: 10, stats: [1, 2, 3, 4, 5].map(id => ({ id, nickname: '同学' + id, count: 0 }))
})
const settleReview = () => new Promise(resolve => setImmediate(resolve))

test('网页资料审查：版本提交、重复点击、驳回原因和只读历史', async () => {
  let release; let hold = true
  const harness = reviewPageHarness((url, options) => {
    if (options.method === 'POST') return hold ? new Promise(resolve => { release = resolve }) : { reviewed: true }
    return reviewFixture(url.includes('view=history'))
  })
  const { stage, backdrop, calls } = harness
  await settleReview()
  assert.match(stage.querySelector('#review-list').innerHTML, /&lt;用户&gt;/)
  const pass = stage.querySelector('[data-review-pass]')
  const first = pass.onclick(); pass.onclick()
  assert.equal(calls.filter(call => call.options.method === 'POST').length, 1)
  const sent = calls.find(call => call.options.method === 'POST').options.data
  assert.equal(sent.version, 7); assert.equal(sent.source, 'pending'); assert.equal(sent.decision, 'approved')
  hold = false; release({ reviewed: true }); await first
  stage.querySelector('[data-review-reject]').onclick()
  const confirm = backdrop.querySelector('#review-reason-confirm')
  await confirm.onclick({ currentTarget: confirm })
  assert.equal(backdrop.querySelector('#review-reason-error').hidden, false)
  assert.equal(calls.filter(call => call.options.method === 'POST').length, 1)
  const select = backdrop.querySelector('#review-reason-select')
  select.value = 'custom'; select.onchange()
  assert.equal(backdrop.querySelector('#review-custom-reason').hidden, false)
  backdrop.querySelector('#review-custom-reason').value = '冒用他人身份'
  await confirm.onclick({ currentTarget: confirm })
  assert.equal(calls.filter(call => call.options.method === 'POST').at(-1).options.data.reason, '冒用他人身份')
  assert.equal(backdrop.hidden, true)
  stage.querySelectorAll('[data-review-view]')[1].onclick(); await settleReview()
  assert.equal(stage.querySelector('[data-review-pass]'), null)
  assert.equal(stage.querySelector('[data-review-reject]'), null)
  stage.querySelector('#review-id').value = '6'; stage.querySelector('#review-search').onclick(); await settleReview()
  await stage.querySelector('[data-review-pass]').onclick()
  assert.equal(calls.filter(call => call.options.method === 'POST').at(-1).options.data.source, 'search')
})

test('网页资料审查：标签切换后忽略旧请求，冲突关闭旧原因弹窗', async () => {
  let releaseOld
  const harness = reviewPageHarness((url, options, call) => {
    if (call === 1) return new Promise(resolve => { releaseOld = resolve })
    if (options.method === 'POST') { const error = new Error('资料已更新'); error.statusCode = 409; throw error }
    return reviewFixture(url.includes('view=history'))
  })
  const { stage, backdrop } = harness
  stage.querySelectorAll('[data-review-view]')[1].onclick(); await settleReview()
  releaseOld(reviewFixture()); await settleReview()
  assert.equal(stage.querySelector('[data-review-pass]'), null)
  stage.querySelectorAll('[data-review-view]')[0].onclick(); await settleReview()
  stage.querySelector('[data-review-reject]').onclick()
  backdrop.querySelector('#review-reason-select').value = '色情低俗'
  const confirm = backdrop.querySelector('#review-reason-confirm')
  await confirm.onclick({ currentTarget: confirm })
  assert.equal(backdrop.hidden, true)
})


test('网页资料审查：默认头像、访客昵称和空签名隐藏人工操作', async () => {
  for (const [field, label] of [['avatar', '默认头像'], ['username', '访客昵称'], ['signature', '未填写个性签名']]) {
    const harness = reviewPageHarness(() => {
      const data = reviewFixture()
      data.items[0] = { ...data.items[0], field, nickname: '访客6', signature: '', status: 'approved', auto_approved: true }
      return data
    })
    await settleReview()
    harness.stage.querySelector('#review-id').value = '6'
    harness.stage.querySelector('#review-search').onclick()
    await settleReview()
    assert.ok(harness.stage.querySelector('#review-list').innerHTML.includes(label + '，已自动通过'))
    assert.equal(harness.stage.querySelector('[data-review-pass]'), null)
    assert.equal(harness.stage.querySelector('[data-review-reject]'), null)
  }
})
