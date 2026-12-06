// AI-created: company=OpenAI; model=unknown; agent=Codex; date=2026-10-26
const api = require('../../utils/api')
const theme = require('../../utils/theme')
const presentation = require('../../utils/presentation')
const DISPLAY_LIMIT = 10
Page({
  data: { players: [], myRank: null, playerId: null, totalCount: 0, limit: DISPLAY_LIMIT, loading: false, error: '', metric: 'completed_tasks', metricText: '完成任务数' },
  onLoad() { this._visible = true; this._destroyed = false; this._load = 0 },
  onShow() { this._visible = true; theme.applyTheme(this); return this.loadRankings() },
  onHide() {
    this._visible = false
    this._load += 1
    this.setData({ players: [], myRank: null, playerId: null, totalCount: 0, loading: false, error: '' })
  },
  onUnload() { this.onHide(); this._destroyed = true },
  onPullDownRefresh() { return this.loadRankings().finally(() => wx.stopPullDownRefresh()) },
  async loadRankings() {
    if (!this._visible || this._destroyed) return
    const request = ++this._load
    const metric = this.data.metric
    this.setData({ loading: true, error: '' })
    try {
      await api.requireCapabilities(['rankings'])
      if (!this._visible || request !== this._load) return
      const player = await api.ensurePlayer()
      if (!this._visible || request !== this._load) return
      const result = await api.request('/rankings?metric=' + metric)
      if (!this._visible || request !== this._load) return
      api.validateRankings(result, metric)
      const view = item => ({ ...item, avatarSrc: presentation.avatarUrl(item.avatar_url) })
      this.setData({ players: result.players.slice(0, DISPLAY_LIMIT).map(view), myRank: result.my_rank ? view(result.my_rank) : null,
        playerId: player.id, totalCount: result.total_count, limit: DISPLAY_LIMIT })
    } catch (error) {
      if (this._visible && request === this._load) this.setData({ error: error.statusCode === 404 ? '排行服务尚未更新，您可以先去查看任务。' : api.errorText(error),
        rankingsUnavailable: error.statusCode === 404 || error.code === 'UPGRADE_REQUIRED',
        ...(error.statusCode === 401 ? { players: [], myRank: null, playerId: null, totalCount: 0 } : {}) })
    } finally {
      if (this._visible && request === this._load) this.setData({ loading: false })
    }
  },
  setMetric(event) {
    const metric = event.currentTarget.dataset.metric
    if (!['completed_tasks', 'checkins'].includes(metric) || metric === this.data.metric) return
    this.setData({ metric, metricText: metric === 'checkins' ? '累计打卡次数' : '完成任务数' })
    return this.loadRankings()
  },
  openTasks() { wx.switchTab({ url: '/pages/tasks/index' }) }
})
