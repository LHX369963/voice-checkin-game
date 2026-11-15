// AI-created: company=OpenAI; model=unknown; agent=Codex; date=2026-10-27
const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const vm = require('node:vm')

const root = path.resolve(__dirname, '..')
const pages = JSON.parse(fs.readFileSync(path.join(root, 'app.json'), 'utf8')).pages
const required = {
  index: ['locate', 'createTask', 'selectTask', 'openTask'],
  tasks: ['setMode', 'toggleDeleted', 'onSearchInput', 'clearSearch', 'onStatusChange', 'onSortChange', 'openTask', 'createTask'],
  create: ['choosePlace', 'onTitleInput', 'onSpellInput', 'onVisibility', 'chooseRecipients', 'onCountInput', 'onRepeatSwitch', 'onRadiusInput', 'onRadiusSlide', 'onDeadlineSwitch', 'onDeadlineDate', 'onDeadlineTime', 'publish', 'checkService', 'loadTask'],
  task: ['action', 'locate', 'cancelRecording', 'openLocation', 'editTask', 'manageTask', 'decideAssignment', 'retryPending', 'discardPending', 'setRecordScope', 'loadMoreRecords', 'loadTask'],
  friends: ['searchPlayers', 'addFriend', 'decide', 'remove', 'openFriend', 'refresh'],
  'friend-profile': ['loadProfile', 'openTask'],
  recipients: ['onSelection', 'confirm', 'loadFriends'],
  rankings: ['setMetric', 'loadRankings', 'openTasks'],
  profile: ['openSettings', 'openFriends', 'openRankings', 'onChooseAvatar', 'editNickname', 'saveNickname', 'openTask', 'loadProfile'],
  settings: ['openPermissions', 'openInfrastructure'],
  infrastructure: ['chooseTarget', 'locate', 'startRecording', 'stopRecording', 'playRecording', 'stopPlayback', 'checkAiService', 'transcribeRecording', 'judgeTranscript', 'openSettings', 'openPrivacyContract']
}

for (const page of pages) test('模板事件与功能入口完整：' + page, () => {
  const source = fs.readFileSync(path.join(root, page + '.js'), 'utf8')
  const markup = fs.readFileSync(path.join(root, page + '.wxml'), 'utf8')
  let definition
  vm.runInNewContext(source, { Page: value => { definition = value }, require: () => ({}), wx: {} }, { filename: page })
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
    assert.match(style, /\.history-title\s*\{[^}]*min-width: 0;[^}]*overflow: hidden;[^}]*white-space: nowrap;[^}]*text-overflow: ellipsis;/)
  }
})

test('地图和定位按钮位于第1步，录音和取消入口位于第2步', () => {
  const markup = fs.readFileSync(path.join(root, 'pages/task/index.wxml'), 'utf8')
  const stepOne = markup.indexOf('第 1 步</text><text>定位')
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
