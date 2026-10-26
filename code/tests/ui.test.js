// AI-created: company=OpenAI; model=unknown; agent=Codex; date=2026-10-27
const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const vm = require('node:vm')

const root = path.resolve(__dirname, '..')
const pages = JSON.parse(fs.readFileSync(path.join(root, 'app.json'), 'utf8')).pages
const required = {
  index: ['locate', 'createTask', 'showTasks', 'selectTask', 'openTask'],
  tasks: ['setMode', 'toggleDeleted', 'onSearchInput', 'clearSearch', 'onStatusChange', 'onSortChange', 'openTask', 'createTask'],
  create: ['choosePlace', 'onSpellInput', 'onVisibility', 'chooseRecipients', 'onCountInput', 'onRepeatSwitch', 'onRadiusInput', 'onRadiusSlide', 'onDeadlineSwitch', 'onDeadlineDate', 'onDeadlineTime', 'publish', 'checkService', 'loadTask'],
  task: ['action', 'openLocation', 'editTask', 'manageTask', 'decideAssignment', 'retryPending', 'discardPending', 'setRecordScope', 'loadMoreRecords', 'loadTask'],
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
