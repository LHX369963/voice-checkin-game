// AI-created: company=Google; model=Gemini 4 Carbon; agent=Antigravity; date=2026-11-30
(() => {
  'use strict'

  // 基础配置：缓存键、地图默认中心、列表批次与录音动画。
  const STORAGE_PLAYER = 'voice_checkin_web_player_v2'
  const STORAGE_DEVICE_CODE = 'voice_checkin_web_device_code_v1'
  const STORAGE_MANUAL_LOGOUT = 'voice_checkin_web_manual_logout_v1'
  const BIT_CENTER = { latitude: 39.731737, longitude: 116.172181 }
  const EARTH_RADIUS = 6371008.8
  const PAGE_SIZE = 20
  const WAVE_BARS = [4, 8, 13, 9, 20, 33, 17, 10, 6, 11, 16, 14, 7, 12, 23, 34, 19, 15, 3, 5]

  // 排序菜单的文案、字段与升降序方向。
  // 通知分类的文字与配色由预览和完整消息页共用。
  const NOTIFICATION_TYPES = {
    welcome: { label: '欢迎消息', color: 'info' },
    announcement: { label: '系统消息', color: 'admin-badge' },
    admin_task_deleted: { label: '系统消息', color: 'admin-badge' },
    feedback_received: { label: '系统消息', color: 'admin-badge' },
    profile_review_rejected: { label: '系统消息', color: 'admin-badge' },
    friend_request: { label: '好友申请', color: 'pending' },
    friend_accepted: { label: '好友申请通过', color: 'pending' },
    task_invitation: { label: '任务邀请', color: 'pending' },
    task_response: { label: '任务回复', color: 'pending' },
    task_checkin: { label: '任务打卡', color: 'pending' },
    public_task_checkin: { label: '任务打卡', color: 'public-task' }
  }

  const TASK_SORTS = [
    { value: 'default', label: '默认排序', shortLabel: '默认排序' },
    { value: 'distance_asc', label: '距离 近→远', shortLabel: '由近到远', field: 'distance', direction: 1 },
    { value: 'distance_desc', label: '距离 远→近', shortLabel: '由远到近', field: 'distance', direction: -1 },
    { value: 'created', label: '发布时间 新→旧', shortLabel: '最新发布', field: 'created_at', type: 'time', direction: -1 },
    { value: 'created_asc', label: '发布时间 旧→新', shortLabel: '最早发布', field: 'created_at', type: 'time', direction: 1 },
    { value: 'ended', label: '结束时间 晚→早', shortLabel: '最近结束', field: 'closed_at', type: 'time', direction: -1 },
    { value: 'ended_asc', label: '结束时间 早→晚', shortLabel: '最早结束', field: 'closed_at', type: 'time', direction: 1 },
    { value: 'deadline_asc', label: '截止时间 早→晚', shortLabel: '最早截止', field: 'deadline', type: 'time', direction: 1 },
    { value: 'deadline_desc', label: '截止时间 晚→早', shortLabel: '最晚截止', field: 'deadline', type: 'time', direction: -1 },
    { value: 'participants_asc', label: '打卡人数 少→多', shortLabel: '人数最少', field: 'success_count', direction: 1 },
    { value: 'participants_desc', label: '打卡人数 多→少', shortLabel: '人数最多', field: 'success_count', direction: -1 },
    { value: 'checkins_asc', label: '本人成功次数 少→多', shortLabel: '次数最少', field: 'my_checkin_count', direction: 1 },
    { value: 'checkins_desc', label: '本人成功次数 多→少', shortLabel: '次数最多', field: 'my_checkin_count', direction: -1 }
  ]

  // 生成地图与任务列表各自使用的参与状态、完成情况筛选项。
  function createTaskFilters() {
    return [
      {
        value: 'participation',
        label: '参与状态',
        options: [
          { value: 'open', label: '进行中', className: 'active', checked: true },
          { value: 'ended', label: '已结束', className: '', checked: false }
        ]
      },
      {
        value: 'completion',
        label: '完成情况',
        options: [
          { value: 'checked', label: '已打卡', className: 'info', checked: true },
          { value: 'unchecked', label: '未打卡', className: 'unchecked', checked: true }
        ]
      }
    ]
  }

  // 共享状态：账号、位置、筛选、角标，以及当前页离开与清理回调。
  const state = {
    player: loadStoredPlayer(),
    position: null,
    locating: false,
    locationError: '',
    pendingCount: 0,
    incomingFriendsCount: 0,
    unreadNotifications: 0,
    map: {
      rawTasks: [],
      loading: false,
      error: '',
      selectedId: null,
      nearbyExpanded: false,
      filtersOpen: false,
      filters: createTaskFilters()
    },
    tasks: {
      mode: 'public',
      keyword: '',
      sortIndex: 0,
      activeDropdown: '',
      filters: createTaskFilters(),
      visibleCount: PAGE_SIZE,
      rawTasks: []
    },
    rankingsMetric: 'completed_tasks',
    cleanup: null,
    beforeLeave: null
  }

  // 持久地图对象、请求代次、短提示计时器与当前路由。
  let homeMap = null
  let homeMarkers = null
  let homeUserDot = null
  let homeRequestId = 0
  let toastTimer = null
  let currentRouteHash = window.location.hash || '#/map'

  // 转义动态文本，防止插入页面的用户名和任务内容被解释为标签。
  function esc(value) {
    return String(value ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;')
  }

  // 显示短提示并管理自动关闭计时器。
  function showToast(text, ms = 2000) {
    const el = document.getElementById('toast-box')
    el.textContent = text
    el.hidden = false
    clearTimeout(toastTimer)
    toastTimer = setTimeout(() => { el.hidden = true }, ms)
  }

  // 滚动并聚焦错误字段，输入后清除高亮。
  function focusFormError(root, target) {
    const field = typeof target === 'string' ? root.querySelector(target) : target
    if (!field || !field.isConnected) return
    root.querySelectorAll('.field-invalid').forEach(item => { item.classList.remove('field-invalid'); item.removeAttribute('aria-invalid') })
    if (field.matches('input, textarea, select, button')) {
      field.classList.add('field-invalid')
      field.setAttribute('aria-invalid', 'true')
      const clear = () => { field.classList.remove('field-invalid'); field.removeAttribute('aria-invalid') }
      field.addEventListener('input', clear, { once: true })
      field.addEventListener('change', clear, { once: true })
    } else field.setAttribute('tabindex', '-1')
    field.scrollIntoView({ behavior: 'smooth', block: 'center' })
    field.focus({ preventScroll: true })
  }

  // 在当前操作区域保留或清除错误信息。
  function setInlineError(root, selector, message) {
    const box = root.querySelector(selector)
    if (!root.isConnected || !box) return
    box.textContent = message
    box.hidden = !message
  }

  // 生成密码显隐的眼睛图标。
  function passwordVisibilityIcon() {
    return '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false"><path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12Z"/><circle cx="12" cy="12" r="3"/><path class="password-eye-slash" d="m3 3 18 18"/></svg>'
  }

  // 绑定密码显隐按钮和原生校验焦点，切换模式时恢复隐藏状态。
  function bindPasswordToggles(root) {
    root.querySelectorAll('[data-password-toggle]').forEach(button => {
      const input = root.querySelector('#' + button.dataset.passwordToggle)
      input.type = 'password'
      button.innerHTML = passwordVisibilityIcon()
      button.setAttribute('aria-label', '显示密码')
      button.setAttribute('aria-pressed', 'false')
      button.onclick = () => {
        const visible = input.type === 'password'
        input.type = visible ? 'text' : 'password'
        button.setAttribute('aria-label', visible ? '隐藏密码' : '显示密码')
        button.setAttribute('aria-pressed', String(visible))
      }
    })
    root.querySelectorAll('form').forEach(form => {
      if (form.dataset.invalidFocusBound) return
      form.dataset.invalidFocusBound = 'true'
      form.addEventListener('invalid', event => {
        if (form.querySelector(':invalid') === event.target) focusFormError(root, event.target)
      }, true)
    })
  }

  // 添加搜索清空按钮，复用输入监听或调用指定回调。
  function bindSearchClear(root, selector, onClear) {
    const input = root.querySelector(selector)
    if (!input) return
    const button = document.createElement('button')
    button.type = 'button'
    button.className = 'search-clear'
    button.textContent = '×'
    button.setAttribute('aria-label', '清空搜索')
    const update = () => { button.hidden = !input.value }
    input.addEventListener('input', update)
    input.addEventListener('compositionend', update)
    button.onclick = () => {
      input.value = ''
      if (onClear) onClear()
      else input.dispatchEvent(new Event('input', { bubbles: true }))
      update()
      const current = root.querySelector(selector)
      if (current) current.focus({ preventScroll: true })
    }
    input.parentElement.append(button)
    update()
  }

  // 读取并检查本机玩家会话缓存。
  function loadStoredPlayer() {
    try {
      const raw = localStorage.getItem(STORAGE_PLAYER)
      if (!raw) return null
      const p = JSON.parse(raw)
      if (p && Number.isSafeInteger(p.id) && p.id > 0 && typeof p.token === 'string' && p.token) return p
    } catch (_) {}
    return null
  }

  // 读取或生成浏览器设备标识，供设备登录接口查找关联账号。
  function getBrowserDeviceCode() {
    try {
      const saved = localStorage.getItem(STORAGE_DEVICE_CODE)
      if (saved && /^[A-Za-z0-9_-]{8,64}$/.test(saved)) return saved
    } catch (_) {}
    const traits = [
      navigator.platform || '',
      navigator.language || '',
      String(screen.width || 0),
      String(screen.height || 0),
      String(screen.colorDepth || 0),
      String(navigator.hardwareConcurrency || 0),
      String(navigator.maxTouchPoints || 0),
      Intl.DateTimeFormat().resolvedOptions().timeZone || ''
    ].join('|')
    let acc1 = 5381
    let acc2 = 52711
    for (let i = 0; i < traits.length; i += 1) {
      const code = traits.charCodeAt(i)
      acc1 = ((acc1 * 33) ^ code) >>> 0
      acc2 = ((acc2 * 31) + code) >>> 0
    }
    const randPart = Math.random().toString(36).slice(2, 10)
    const deviceCode = `dev_${acc1.toString(36)}_${acc2.toString(36)}_${randPart}`.slice(0, 48)
    try { localStorage.setItem(STORAGE_DEVICE_CODE, deviceCode) } catch (_) {}
    return deviceCode
  }

  let deviceLoginPromise = null
  // 合并设备登录请求，已有会话或主动退出时保持当前选择。
  async function ensureDeviceLogin() {
    if (state.player) return state.player
    try {
      if (localStorage.getItem(STORAGE_MANUAL_LOGOUT) === '1') return null
    } catch (_) {}
    if (!deviceLoginPromise) {
      deviceLoginPromise = apiRequest('/web/device-login', {
        method: 'POST',
        data: { device_code: getBrowserDeviceCode() },
        auth: 'none'
      }).then(player => {
        if (player && player.id && player.token) {
          saveStoredPlayer(player)
          return player
        }
        return null
      }).catch(() => null).finally(() => {
        deviceLoginPromise = null
      })
    }
    return deviceLoginPromise
  }

  // 同步会话、浏览器缓存与顶部入口，身份变化时清理消息角标。
  function saveStoredPlayer(player) {
    if (state.player?.token !== player?.token) state.unreadNotifications = 0
    state.player = player
    if (player) {
      localStorage.setItem(STORAGE_PLAYER, JSON.stringify(player))
      try { localStorage.removeItem(STORAGE_MANUAL_LOGOUT) } catch (_) {}
    } else {
      localStorage.removeItem(STORAGE_PLAYER)
    }
    renderTopAccountSlot()
  }

  // 生成头像或缺省头像片段，支持调用方指定尺寸样式。
  function avatarHtml(url, cls = 'publisher-avatar') {
    if (url) return `<img class="${cls}" src="${esc(url)}" alt="头像" loading="lazy">`
    return `<span class="${cls} publisher-placeholder">BIT</span>`
  }

  // 坐标与定位：转换浏览器坐标并计算距离与打卡范围。
  // 判断坐标是否位于本模块采用的中国区域边界之外。
  function outOfChina(lat, lon) {
    return lon < 72.004 || lon > 137.8347 || lat < 0.8293 || lat > 55.8271
  }
  // 计算 GCJ-02 转换的纬度偏移分量。
  function transformLat(x, y) {
    let r = -100.0 + 2.0 * x + 3.0 * y + 0.2 * y * y + 0.1 * x * y + 0.2 * Math.sqrt(Math.abs(x))
    r += (20.0 * Math.sin(6.0 * x * Math.PI) + 20.0 * Math.sin(2.0 * x * Math.PI)) * 2.0 / 3.0
    r += (20.0 * Math.sin(y * Math.PI) + 40.0 * Math.sin(y / 3.0 * Math.PI)) * 2.0 / 3.0
    r += (160.0 * Math.sin(y / 12.0 * Math.PI) + 320 * Math.sin(y * Math.PI / 30.0)) * 2.0 / 3.0
    return r
  }
  // 计算 GCJ-02 转换的经度偏移分量。
  function transformLon(x, y) {
    let r = 300.0 + x + 2.0 * y + 0.1 * x * x + 0.1 * x * y + 0.1 * Math.sqrt(Math.abs(x))
    r += (20.0 * Math.sin(6.0 * x * Math.PI) + 20.0 * Math.sin(2.0 * x * Math.PI)) * 2.0 / 3.0
    r += (20.0 * Math.sin(x * Math.PI) + 40.0 * Math.sin(x / 3.0 * Math.PI)) * 2.0 / 3.0
    r += (150.0 * Math.sin(x / 12.0 * Math.PI) + 300.0 * Math.sin(x / 30.0 * Math.PI)) * 2.0 / 3.0
    return r
  }
  // 将浏览器 WGS-84 坐标转换为 GCJ-02，区域外保留原坐标。
  function wgs84ToGcj02(lat, lon) {
    if (outOfChina(lat, lon)) return { latitude: lat, longitude: lon }
    const a = 6378245.0
    const ee = 0.00669342162296594323
    let dLat = transformLat(lon - 105.0, lat - 35.0)
    let dLon = transformLon(lon - 105.0, lat - 35.0)
    const radLat = lat / 180.0 * Math.PI
    let magic = Math.sin(radLat)
    magic = 1 - ee * magic * magic
    const sqrtMagic = Math.sqrt(magic)
    dLat = (dLat * 180.0) / ((a * (1 - ee)) / (magic * sqrtMagic) * Math.PI)
    dLon = (dLon * 180.0) / (a / sqrtMagic * Math.cos(radLat) * Math.PI)
    return { latitude: lat + dLat, longitude: lon + dLon }
  }

  // 检查经纬度是否为有效范围内的有限数值。
  function isCoordinate(p) {
    return !!p && Number.isFinite(p.latitude) && Number.isFinite(p.longitude)
      && Math.abs(p.latitude) <= 90 && Math.abs(p.longitude) <= 180
  }

  // 用 Haversine 公式计算两点球面距离，单位为米。
  function distanceMeters(from, to) {
    const rad = d => d * Math.PI / 180
    const dLat = rad(to.latitude - from.latitude)
    const dLon = rad(to.longitude - from.longitude)
    const hav = Math.sin(dLat / 2) ** 2 + Math.cos(rad(from.latitude)) * Math.cos(rad(to.latitude)) * Math.sin(dLon / 2) ** 2
    return 2 * EARTH_RADIUS * Math.asin(Math.sqrt(Math.min(1, Math.max(0, hav))))
  }

  // 将距离格式化为米或千米。
  function formatDistance(m) {
    if (!Number.isFinite(m)) return ''
    return m < 1000 ? Math.round(m) + ' 米' : (m / 1000).toFixed(2) + ' 公里'
  }

  // 根据距离、定位精度和任务半径生成范围判定结果。
  function assessLocation(position, target) {
    if (!isCoordinate(position)) return { status: 'unknown', withinRadius: false }
    const distance = distanceMeters(position, target)
    const accuracy = Number.isFinite(position.accuracy) && position.accuracy > 0 ? position.accuracy : null
    const radius = target.radius === undefined ? 10 : target.radius
    const allowedDistance = accuracy === null ? null : radius + accuracy
    const withinRadius = allowedDistance !== null && distance <= allowedDistance
    return {
      distance,
      accuracy,
      allowedDistance,
      withinRadius,
      status: accuracy === null ? 'uncertain' : (withinRadius ? 'inside' : 'outside')
    }
  }

  // 请求设备位置并转换坐标，更新共享位置和定位状态。
  function locateDevice(timeout = 10000) {
    return new Promise((resolve, reject) => {
      if (!navigator.geolocation) {
        const msg = '当前浏览器未支持定位功能'
        state.locationError = msg
        reject(new Error(msg))
        return
      }
      state.locating = true
      navigator.geolocation.getCurrentPosition(
        pos => {
          state.locating = false
          state.locationError = ''
          const gcj = wgs84ToGcj02(pos.coords.latitude, pos.coords.longitude)
          const accuracy = Number.isFinite(pos.coords.accuracy) && pos.coords.accuracy > 0 ? pos.coords.accuracy : 25
          state.position = { latitude: gcj.latitude, longitude: gcj.longitude, accuracy }
          syncHomeUserDot()
          resolve(state.position)
        },
        err => {
          state.locating = false
          const msg = err.code === 1
            ? '位置权限已关闭，请在浏览器地址栏开启位置访问权限'
            : '暂时无法获取当前位置，请检查设备定位服务后再试'
          state.locationError = msg
          reject(new Error(msg))
        },
        { enableHighAccuracy: true, timeout, maximumAge: 15000 }
      )
    })
  }

  // 按设备时区展示服务端时间。
  function formatTime(value) {
    if (!value) return ''
    const date = new Date(value)
    if (Number.isNaN(date.getTime())) return ''
    return (date.getMonth() + 1) + '月' + date.getDate() + '日 '
      + String(date.getHours()).padStart(2, '0') + ':' + String(date.getMinutes()).padStart(2, '0')
  }

  // 依据咒语长度计算单次录音上限。
  function recordingLimitSeconds(spell) {
    const length = Array.from(String(spell || '').trim()).length
    return Math.min(20, Math.max(5, length))
  }

  // 将录音秒数转换为分秒文字。
  function formatClock(seconds) {
    return String(Math.floor(seconds / 60)).padStart(2, '0') + ':' + String(seconds % 60).padStart(2, '0')
  }

  // 统一任务状态、距离、权限提示和标签等展示字段。
  function taskView(task) {
    let status = ({ active: 'open', closed: 'completed' })[task.status] || task.status
    if (status === 'open' && task.deadline && Date.parse(task.deadline) <= Date.now()) status = 'expired'
    const closedAt = task.closed_at || (status === 'expired' ? task.deadline : null)
    const count = task.participant_count === undefined ? task.success_count : task.participant_count
    const limit = task.participant_limit === undefined ? task.max_success_count : task.participant_limit
    const myCount = task.my_checkin_count === undefined ? (task.my_checkin_at ? 1 : 0) : task.my_checkin_count
    const canChallenge = status === 'open' && (typeof task.can_checkin === 'boolean'
      ? task.can_checkin
      : (task.visibility !== 'directed' || task.assignment_state === 'accepted')
        && (myCount > 0 ? !!task.allow_repeat : count < limit))
    let participationText = ''
    if (status === 'open') {
      if (task.visibility === 'directed' && task.assignment_state !== 'accepted') {
        participationText = ({ pending: '等待您接受任务', rejected: '您已拒绝这项任务', cancelled: '邀请已取消' })[task.assignment_state] || '好友定向任务'
      } else if (myCount > 0) participationText = canChallenge ? '您可以再次打卡' : '您已完成这项任务'
      else if (count >= limit) participationText = '首次打卡名额已满'
      else participationText = canChallenge ? '' : '当前无法打卡，请刷新任务'
    }
    const created = new Date(task.created_at)
    const defaultTitle = '打卡任务' + created.getFullYear() + [
      created.getMonth() + 1, created.getDate(), created.getHours(), created.getMinutes(), created.getSeconds()
    ].map(v => String(v).padStart(2, '0')).join('')
    const isTaskOngoing = canChallenge || (status === 'open' && task.visibility === 'directed'
      && (task.assignment_state === 'pending' || task.assignment_state == null))
    const distance = isCoordinate(state.position) ? distanceMeters(state.position, task) : null
    return {
      ...task,
      title: task.title || defaultTitle,
      status,
      closed_at: closedAt,
      success_count: count,
      max_success_count: limit,
      my_checkin_count: myCount,
      is_full: count >= limit,
      distance,
      distanceText: distance === null ? '' : formatDistance(distance),
      timeText: formatTime(task.created_at),
      completedTimeText: closedAt ? formatTime(closedAt) : '',
      creatorAvatarSrc: task.creator_avatar_url || '',
      participationStatus: isTaskOngoing ? 'open' : 'ended',
      statusText: isTaskOngoing ? '进行中' : '已结束',
      statusClass: isTaskOngoing ? 'active' : '',
      completionText: myCount > 0 ? '已打卡' : '未打卡',
      completionClass: myCount > 0 ? 'info' : 'unchecked',
      assignmentText: task.visibility === 'directed'
        ? ({ pending: '待接受', rejected: '已拒绝', cancelled: '已取消' })[task.assignment_state] || ''
        : '',
      progressText: count + ' / ' + limit + ' 人已打卡',
      deadlineText: task.deadline ? formatTime(task.deadline) : '不限时间',
      myCompleted: myCount > 0,
      myCompletedAt: task.my_checkin_at ? formatTime(task.my_checkin_at) : '',
      participationText,
      canChallenge
    }
  }

  // 整理打卡记录的昵称、头像、时间和次数。
  function recordView(record) {
    const created = new Date(record.created_at)
    const fallbackTitle = record.place_name || ('打卡记录' + created.getFullYear())
    return {
      ...record,
      title: record.title || fallbackTitle,
      ordinal: record.ordinal || 1,
      timeText: formatTime(record.created_at),
      avatarSrc: record.avatar_url || ''
    }
  }

  // 补齐任务展示字段并按当前位置排序。
  function sortTasksByDistance(rawTasks) {
    const list = rawTasks.map(taskView)
    if (isCoordinate(state.position)) {
      list.sort((a, b) => a.distance - b.distance || Date.parse(b.created_at) - Date.parse(a.created_at) || b.id - a.id)
    }
    return list
  }

  // 判断任务是否同时满足参与状态和完成情况筛选。
  function matchesTaskFilters(task, filters) {
    const values = [task.participationStatus, task.myCompleted ? 'checked' : 'unchecked']
    return filters.every(group => group.options.some(opt => opt.checked && values.includes(opt.value)))
  }

  // 判断状态筛选是否限制了结果范围。
  function hasTaskFilters(filters) {
    return filters.some(group => group.options.some(opt => !opt.checked))
  }

  // 组合类型、关键字、状态筛选与用户选择的排序。
  function queryTasks(rawTasks, { mode = 'public', keyword = '', filters = createTaskFilters(), sort = 'default' } = {}) {
    const search = keyword.trim().toLowerCase()
    const playerId = state.player && state.player.id
    const result = sortTasksByDistance(rawTasks).filter(task =>
      (mode !== 'mine' || task.creator_id === playerId)
      && (mode !== 'public' || !task.visibility || task.visibility === 'public')
      && matchesTaskFilters(task, filters)
      && (!search || [task.title, task.place_name, task.address, task.spell, task.creator_name]
        .some(v => typeof v === 'string' && v.toLowerCase().includes(search)))
    )
    const option = TASK_SORTS.find(item => item.value === sort) || TASK_SORTS[0]
    return result.sort((a, b) => {
      if (option.field) {
        const av = option.type === 'time' ? Date.parse(a[option.field]) : a[option.field]
        const bv = option.type === 'time' ? Date.parse(b[option.field]) : b[option.field]
        const aOk = Number.isFinite(av)
        const bOk = Number.isFinite(bv)
        if (!aOk && !bOk) return b.id - a.id
        if (!aOk) return 1
        if (!bOk) return -1
        return option.direction * (av - bv) || b.id - a.id
      }
      const aClosed = a.participationStatus === 'ended'
      const bClosed = b.participationStatus === 'ended'
      if (aClosed !== bClosed) return aClosed ? 1 : -1
      return aClosed
        ? Date.parse(b.closed_at || b.my_checkin_at || b.created_at) - Date.parse(a.closed_at || a.my_checkin_at || a.created_at) || b.id - a.id
        : 0
    })
  }

  // 统一 API 请求、协议头、会话和错误解析，并处理有效页面的重新登录。
  async function apiRequest(path, { method = 'GET', data, formData, auth = 'optional' } = {}) {
    const requestStage = document.getElementById('page-stage')
    if (auth === 'required' && !state.player) {
      const logged = await openLoginModal()
      if (!logged) throw new Error('登录未完成，请登录后继续')
    }
    const headers = { 'X-Client-Protocol': '2' }
    const sentToken = state.player ? state.player.token : null
    if (sentToken && !['/web/login', '/web/login-id', '/web/register', '/login'].includes(path)) {
      headers.Authorization = 'Bearer ' + sentToken
    }
    let body
    if (formData) body = formData
    else if (data !== undefined) {
      headers['Content-Type'] = 'application/json'
      body = JSON.stringify(data)
    }
    let res
    try {
      res = await fetch('/api' + path, { method, headers, body })
    } catch (_) {
      throw new Error('连接失败，请检查网络后重试。')
    }
    let payload
    try {
      payload = await res.json()
    } catch (_) {
      throw new Error(`服务返回无效内容（HTTP ${res.status}）`)
    }
    if (res.status === 401 && !['/web/login', '/web/login-id', '/web/register', '/web/device-login'].includes(path)) {
      if (state.player && state.player.token === sentToken) saveStoredPlayer(null)
      if (auth === 'required' && document.getElementById('page-stage') === requestStage) {
        const ok = await openLoginModal('登录状态已失效，请重新登录')
        if (ok) return apiRequest(path, { method, data, formData, auth: 'optional' })
      }
    }
    if (!res.ok) {
      const detail = payload && payload.detail
      const msg = typeof detail === 'string'
        ? detail
        : Array.isArray(detail)
          ? detail.map(d => (d && typeof d.msg === 'string' ? d.msg : '')).filter(Boolean).join('；')
          : `请求失败（HTTP ${res.status}）`
      const err = new Error(msg)
      err.statusCode = res.status
      err.code = payload && payload.code
      throw err
    }
    return payload
  }

  // 关闭并清空共用弹窗节点。
  function closeModal() {
    const backdrop = document.getElementById('modal-backdrop')
    backdrop.hidden = true
    backdrop.innerHTML = ''
  }

  // 显示确认弹窗，以 Promise 返回确认或取消结果。
  function showModalDialog({ title, content, showCancel = true, confirmText = '确定', danger = false }) {
    return new Promise(resolve => {
      const backdrop = document.getElementById('modal-backdrop')
      backdrop.innerHTML = `
        <div class="modal-dialog page" style="min-height:0;margin:0">
          <div class="title" style="margin-bottom:8px">${esc(title)}</div>
          <div class="meta" style="color:var(--ink);font-size:14px;white-space:pre-line;margin-bottom:16px">${esc(content)}</div>
          <div class="row" style="justify-content:flex-end">
            ${showCancel ? '<button type="button" data-size="mini" id="m-cancel">取消</button>' : ''}
            <button type="button" data-size="mini" class="${danger ? 'button-danger' : 'button-primary'}" id="m-ok">${esc(confirmText)}</button>
          </div>
        </div>
      `
      backdrop.hidden = false
      const done = v => { closeModal(); resolve(v) }
      const cBtn = backdrop.querySelector('#m-cancel')
      if (cBtn) cBtn.onclick = () => done(false)
      backdrop.querySelector('#m-ok').onclick = () => done(true)
      backdrop.onclick = e => { if (e.target === backdrop && showCancel) done(false) }
    })
  }

  // 在支持的浏览器中将登录凭据交给密码管理器保存。
  function storeBrowserCredential(id, password, name) {
    try {
      if (!id || !password) return
      if (window.PasswordCredential && navigator.credentials && typeof navigator.credentials.store === 'function') {
        const cred = new window.PasswordCredential({ id: String(id), password: String(password), name: String(name || id) })
        navigator.credentials.store(cred).catch(() => {})
      }
    } catch (_) {}
  }

  // 管理账号登录、ID 登录和注册表单，成功后更新会话及浏览器凭据。
  function openLoginModal(hint = '') {
    return new Promise(resolve => {
      const backdrop = document.getElementById('modal-backdrop')
      let mode = 'login'
      let submitting = false
      backdrop.innerHTML = `
        <div class="modal-dialog page" style="min-height:0;margin:0">
          <div class="section-heading">
            <div class="title" id="login-title">用户名登录</div>
            <button type="button" class="button-link" data-size="mini" id="login-close">关闭</button>
          </div>
          <div class="tabs" style="margin-bottom:12px">
            <button type="button" class="tab selected" id="login-mode">用户名登录</button>
            <button type="button" class="tab" id="login-id-mode">ID 登录</button>
            <button type="button" class="tab" id="register-mode">创建账号</button>
          </div>
          <div class="meta" id="login-hint" style="margin-bottom:12px"></div>
          <div id="login-error" class="error" hidden>
            <div class="error-title" id="login-error-title">登录未完成</div>
            <div class="error-detail" id="login-error-text"></div>
          </div>
          <div id="login-form-host"></div>
        </div>
      `
      backdrop.hidden = false
      const done = v => { closeModal(); resolve(v) }
      backdrop.querySelector('#login-close').onclick = () => done(false)
      backdrop.onclick = e => { if (e.target === backdrop) done(false) }

      const renderModeForm = next => {
        if (submitting) return
        mode = next
        const registering = mode === 'register'
        const idLogin = mode === 'id'
        backdrop.querySelector('#login-title').textContent = registering ? '创建账号' : (idLogin ? 'ID 登录' : '用户名登录')
        backdrop.querySelector('#login-mode').className = 'tab' + (mode === 'login' ? ' selected' : '')
        backdrop.querySelector('#login-id-mode').className = 'tab' + (idLogin ? ' selected' : '')
        backdrop.querySelector('#register-mode').className = 'tab' + (registering ? ' selected' : '')
        backdrop.querySelector('#login-hint').textContent = registering
          ? '用户名区分大小写，支持浏览器自动生成并保存强密码。'
          : (idLogin ? '使用个人主页中显示的账号 ID 和密码登录。' : (hint || '支持浏览器密码管理器自动填充，也可切换为 ID 登录。'))
        backdrop.querySelector('#login-error').hidden = true
        backdrop.querySelector('#login-error-title').textContent = registering ? '注册未完成' : '登录未完成'

        const action = registering ? '/api/web/register' : (idLogin ? '/api/web/login-id' : '/api/web/login')
        const host = backdrop.querySelector('#login-form-host')
        if (registering) {
          host.innerHTML = `
            <form id="login-form" action="${action}" method="post" autocomplete="on">
              <div class="field" style="margin-top:8px">
                <label class="meta" for="login-user" style="display:block;margin-bottom:4px">用户名</label>
                <div class="search-field">
                  <input id="login-user" name="username" type="text" minlength="2" maxlength="20" autocomplete="username" autocapitalize="off" autocorrect="off" spellcheck="false" placeholder="2-20 位中文、字母、数字或下划线" required>
                  <button type="button" class="button-link" data-size="mini" id="login-random-user">随机生成</button>
                </div>
              </div>
              <div class="field">
                <label class="meta" for="login-pass" style="display:block;margin-bottom:4px">密码</label>
                <div class="password-field">
                  <input id="login-pass" name="new-password" class="input" type="password" minlength="4" maxlength="64" autocomplete="new-password" passwordrules="minlength: 12; maxlength: 64; required: lower; required: upper; required: digit;" autocapitalize="off" autocorrect="off" spellcheck="false" placeholder="4-64 位密码（支持浏览器推荐强密码）" required>
                  <button type="button" class="password-toggle" data-password-toggle="login-pass" aria-label="显示密码" aria-pressed="false">${passwordVisibilityIcon()}</button>
                </div>
              </div>
              <div class="field">
                <label class="meta" for="register-confirm" style="display:block;margin-bottom:4px">确认密码</label>
                <div class="password-field">
                  <input id="register-confirm" name="confirm-password" class="input" type="password" minlength="4" maxlength="64" autocomplete="new-password" autocapitalize="off" autocorrect="off" spellcheck="false" placeholder="再次输入密码" required>
                  <button type="button" class="password-toggle" data-password-toggle="register-confirm" aria-label="显示密码" aria-pressed="false">${passwordVisibilityIcon()}</button>
                </div>
              </div>
              <button type="submit" id="login-submit" class="button-primary" style="width:100%">创建账号</button>
            </form>
          `
          host.querySelector('#login-random-user').onclick = () => {
            const words = [
              ['清晨', '午后', '傍晚', '夜里', '春日', '夏日', '秋日', '冬日', '晴天', '雨天', '雪天', '周末', '今天', '明天', '此刻', '平日'],
              ['听风的', '追光的', '看云的', '听雨的', '散步的', '读书的', '唱歌的', '旅行的', '探险的', '奔跑的', '画画的', '赏花的', '望月的', '数星的', '逐梦的', '漫游的'],
              ['森林', '山间', '湖畔', '海边', '草原', '溪边', '花园', '田野', '竹林', '松林', '雪山', '河畔', '云端', '山谷', '小岛', '校园'],
              ['小鹿', '松鼠', '白兔', '熊猫', '海豚', '小猫', '小狗', '狐狸', '企鹅', '白鲸', '水獭', '小熊', '刺猬', '考拉', '海豹', '云雀']
            ]
            const u = host.querySelector('#login-user')
            u.value = words.map(list => list[Math.floor(Math.random() * list.length)]).join('')
            u.focus()
          }
        } else {
          host.innerHTML = `
            <form id="login-form" action="${action}" method="post" autocomplete="on">
              <div class="field" style="margin-top:8px">
                <label class="meta" for="login-user" style="display:block;margin-bottom:4px">${idLogin ? '账号 ID' : '用户名'}</label>
                <div class="search-field">
                  <input id="login-user" name="username" type="text" inputmode="${idLogin ? 'numeric' : 'text'}" minlength="${idLogin ? '1' : '2'}" maxlength="${idLogin ? '16' : '20'}" ${idLogin ? 'pattern="[1-9][0-9]*"' : ''} autocomplete="username" autocapitalize="off" autocorrect="off" spellcheck="false" placeholder="${idLogin ? '填写个人主页中的 ID' : '2-20 位中文、字母、数字或下划线'}" required>
                </div>
              </div>
              <div class="field">
                <label class="meta" for="login-pass" style="display:block;margin-bottom:4px">密码</label>
                <div class="password-field">
                  <input id="login-pass" name="password" class="input" type="password" minlength="4" maxlength="64" autocomplete="current-password" autocapitalize="off" autocorrect="off" spellcheck="false" placeholder="4-64 位密码" required>
                  <button type="button" class="password-toggle" data-password-toggle="login-pass" aria-label="显示密码" aria-pressed="false">${passwordVisibilityIcon()}</button>
                </div>
              </div>
              <button type="submit" id="login-submit" class="button-primary" style="width:100%">登录</button>
            </form>
          `
        }

        bindPasswordToggles(host)
        const form = host.querySelector('#login-form')
        form.onsubmit = async e => {
          e.preventDefault()
          const errBox = backdrop.querySelector('#login-error')
          const errText = backdrop.querySelector('#login-error-text')
          const btn = form.querySelector('#login-submit')
          const username = form.querySelector('#login-user').value.trim()
          const password = form.querySelector('#login-pass').value
          if (submitting || btn.disabled) return
          errBox.hidden = true
          const confirmEl = form.querySelector('#register-confirm')
          const confirmPassword = confirmEl ? confirmEl.value : ''
          if (registering && password !== confirmPassword) {
            errText.textContent = '两次输入的密码不一致'
            errBox.hidden = false
            focusFormError(host, '#register-confirm')
            return
          }
          if (idLogin && (!/^[1-9][0-9]*$/.test(username) || !Number.isSafeInteger(Number(username)))) {
            errText.textContent = '请输入有效的账号 ID'
            errBox.hidden = false
            focusFormError(host, '#login-user')
            return
          }
          submitting = true
          btn.disabled = true
          btn.textContent = registering ? '正在创建账号...' : '正在登录...'
          try {
            const p = await apiRequest(registering ? '/web/register' : (idLogin ? '/web/login-id' : '/web/login'), {
              method: 'POST',
              data: { ...(idLogin ? { player_id: Number(username) } : { username }), password, ...(registering ? { confirm_password: confirmPassword } : {}) }
            })
            storeBrowserCredential(p.username || username, password, p.nickname || p.username || username)
            saveStoredPlayer(p)
            showToast(registering ? '账号创建成功' : '登录成功')
            refreshCounts()
            done(true)
          } catch (err) {
            errText.textContent = err.message
            errBox.hidden = false
            focusFormError(backdrop, '#login-error')
            submitting = false
            btn.disabled = false
            btn.textContent = registering ? '创建账号' : '登录'
          }
        }
        form.querySelector('#login-user').focus()
      }

      backdrop.querySelector('#login-mode').onclick = () => renderModeForm('login')
      backdrop.querySelector('#login-id-mode').onclick = () => renderModeForm('id')
      backdrop.querySelector('#register-mode').onclick = () => renderModeForm('register')
      renderModeForm('login')
    })
  }

  // 生成用户名颜色和管理员标签的展示片段。
  function playerNameHtml(player, showAdmin = true) {
    const color = player.is_admin && /^#[0-9a-f]{6}$/i.test(player.name_color || '') ? player.name_color : ''
    return `<span${color ? ` style="color:${color}"` : ''}>${esc(player.nickname)}</span>${showAdmin && player.is_admin ? '<span class="badge admin-badge">管理员</span>' : ''}`
  }

  // 分类标签保留各自配色，已读与未读通过状态文字和绿点区分。
  function notificationBadgeHtml(item) {
    const { label = '消息通知', color = '' } = NOTIFICATION_TYPES[item.kind] || {}
    return `<span class="badge ${color}">${esc(label)}</span>`
  }

  // 绘制顶部账号和通知入口，为电脑端提供个人信息与最近消息悬浮卡。
  function renderTopAccountSlot() {
    const slot = document.getElementById('nav-account-slot')
    if (!slot) return
    if (!state.player) {
      slot.innerHTML = `<button type="button" class="nav-user-chip" id="top-login-chip" style="color:var(--brand);font-weight:600">登录</button>`
      slot.querySelector('#top-login-chip').onclick = async () => { if (await openLoginModal()) route() }
      return
    }
    slot.innerHTML = `
      <div class="nav-notification-wrap" id="top-notification-wrap">
      <button type="button" class="nav-user-chip nav-notifications" id="top-notifications" aria-label="消息通知">
        <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M18 8a6 6 0 0 0-12 0c0 7-3 7-3 9h18c0-2-3-2-3-9M10 21h4"/></svg>
        <span class="tab-badge" data-badge="notifications" hidden></span>
      </button>
        <div class="nav-notification-popover" role="region" aria-label="最近消息通知">
          <div class="nav-profile-card nav-notification-card">
            <div class="nav-notification-heading"><strong>消息通知</strong><span class="meta" id="top-notification-unread"></span></div>
            <div class="nav-notification-preview" id="top-notification-preview" aria-live="polite"><div class="loading">正在读取消息</div></div>
            <button type="button" class="nav-notification-all" id="top-notification-all">查看全部消息</button>
          </div>
        </div>
      </div>
      <div class="nav-profile">
        <button type="button" class="nav-user-chip nav-avatar-button" id="top-user-chip" aria-label="查看个人主页">
          ${avatarHtml(state.player.avatar_url || '', 'publisher-avatar nav-avatar')}
        </button>
        <div class="nav-profile-popover" role="tooltip" aria-label="个人信息">
          <div class="nav-profile-card">
            <div class="nav-profile-heading">
              ${avatarHtml(state.player.avatar_url || '', 'friend-avatar')}
              <div class="nav-profile-name">${playerNameHtml(state.player)}</div>
            </div>
            <div class="meta">ID：${esc(state.player.id)}</div>
            ${state.player.signature ? `<div class="meta nav-profile-signature">${esc(state.player.signature)}</div>` : ''}
            <div class="nav-profile-counts">
              <div><div class="count-value">${esc(state.player.published_count ?? '—')}</div><div class="meta">发布任务</div></div>
              <div><div class="count-value">${esc(state.player.completed_task_count ?? '—')}</div><div class="meta">完成任务</div></div>
              <div><div class="count-value">${esc(state.player.checkin_count ?? '—')}</div><div class="meta">打卡次数</div></div>
            </div>
          </div>
        </div>
      </div>
    `
    slot.querySelector('#top-user-chip').onclick = () => navigate('#/profile')
    bindNotificationPreview(slot)
    updateNotificationBadge()
  }

  // 电脑端悬停或键盘进入通知区域时读取最近消息；预览保留原有已读状态。
  function bindNotificationPreview(slot) {
    const wrapper = slot.querySelector('#top-notification-wrap')
    const preview = slot.querySelector('#top-notification-preview')
    const unread = slot.querySelector('#top-notification-unread')
    const token = state.player.token
    let loading = false
    const current = () => wrapper.isConnected && state.player?.token === token
      && document.getElementById('top-notification-preview') === preview
    const load = async () => {
      if (loading || !current()) return
      loading = true
      preview.setAttribute('aria-busy', 'true')
      preview.innerHTML = '<div class="loading">正在读取消息</div>'
      try {
        const result = await apiRequest('/notifications')
        if (!current()) return
        state.unreadNotifications = result.unread_count
        updateNotificationBadge()
        unread.textContent = result.unread_count ? `${result.unread_count} 条未读` : '全部已读'
        const items = (result.items || []).slice(0, 5)
        preview.innerHTML = items.length ? items.map(item => `
          <article class="nav-notification-item">
            <div class="nav-notification-item-heading">${notificationBadgeHtml(item)}<span class="nav-notification-title">${esc(item.title)}</span>${item.read_at ? '' : '<span class="nav-notification-dot" role="img" aria-label="未读"></span>'}</div>
            <div class="meta nav-notification-summary">${esc(item.content)}</div>
            <div class="meta nav-notification-time">${esc(formatTime(item.created_at))}</div>
          </article>`).join('') : '<div class="nav-notification-empty meta">暂无消息</div>'
      } catch (err) {
        if (!current()) return
        unread.textContent = ''
        preview.innerHTML = `<div class="nav-notification-error" role="alert">${esc(err.message)}</div><button type="button" class="nav-notification-retry" id="top-notification-retry">重新加载</button>`
        preview.querySelector('#top-notification-retry').onclick = load
      } finally {
        loading = false
        if (current()) preview.setAttribute('aria-busy', 'false')
      }
    }
    const desktop = () => window.matchMedia && window.matchMedia('(min-width: 768px) and (hover: hover) and (pointer: fine)').matches
    wrapper.onpointerenter = event => {
      if (event.pointerType !== 'touch' && desktop()) { wrapper.classList.remove('is-dismissed'); load() }
    }
    wrapper.onfocusin = event => {
      if (!wrapper.contains(event.relatedTarget) && desktop()) { wrapper.classList.remove('is-dismissed'); load() }
    }
    // 打开消息页时主动收起卡片并释放按钮焦点，防止 focus-within 继续显示预览。
    const openAll = () => {
      wrapper.classList.add('is-dismissed')
      if (wrapper.contains(document.activeElement)) document.activeElement.blur()
      navigate('#/notifications')
    }
    slot.querySelector('#top-notification-all').onclick = openAll
    slot.querySelector('#top-notifications').onclick = openAll
  }

  // 更新标题、返回按钮、外部入口可见性及主导航选中项。
  function updateHeaderAndTabs({ title = 'BIT 声控打卡', activeTab = '', showBack = false } = {}) {
    document.getElementById('nav-title').textContent = title
    const backBtn = document.getElementById('nav-back-btn')
    backBtn.hidden = !showBack
    document.querySelectorAll('.nav-project-link').forEach(link => { link.hidden = showBack })

    document.querySelectorAll('[data-tab]').forEach(btn => {
      const tab = btn.dataset.tab
      const selected = tab === activeTab
      btn.classList.toggle('selected', selected)
      const img = btn.querySelector('img[data-icon]')
      if (img) {
        img.src = `/assets/tabbar/${tab}${selected ? '-selected' : ''}.png`
      }
    })
  }

  // 同步任务邀请和好友申请角标。
  function updateTabBadges() {
    document.querySelectorAll('[data-badge="pending"]').forEach(el => {
      if (state.pendingCount > 0) {
        el.textContent = String(state.pendingCount)
        el.hidden = false
      } else el.hidden = true
    })
    document.querySelectorAll('[data-badge="friends"]').forEach(el => {
      if (state.incomingFriendsCount > 0) {
        el.textContent = String(state.incomingFriendsCount)
        el.hidden = false
      } else el.hidden = true
    })
  }

  // 同步顶部未读通知数量和无障碍提示。
  function updateNotificationBadge() {
    const button = document.getElementById('top-notifications')
    if (!button) return
    const badge = button.querySelector('[data-badge="notifications"]')
    badge.hidden = !state.unreadNotifications
    badge.textContent = state.unreadNotifications > 99 ? '99+' : String(state.unreadNotifications)
    button.setAttribute('aria-label', state.unreadNotifications ? `消息通知，${state.unreadNotifications} 条未读` : '消息通知')
  }

  // 读取未读数，忽略其他账号留下的旧响应。
  async function refreshNotificationCount() {
    const token = state.player?.token
    if (!token) return
    try {
      const result = await apiRequest('/notifications/count')
      if (state.player?.token !== token) return
      state.unreadNotifications = result.unread_count
      updateNotificationBadge()
    } catch (_) {}
  }

  // 并行刷新任务、好友和资料统计，避免旧账号响应覆盖当前状态。
  async function refreshCounts() {
    refreshNotificationCount()
    if (!state.player) {
      state.pendingCount = 0
      state.incomingFriendsCount = 0
      updateTabBadges()
      return
    }
    const playerToken = state.player.token
    try {
      const [tasksRes, friendsRes, meRes] = await Promise.all([
        apiRequest('/tasks?scope=received'),
        apiRequest('/friends'),
        apiRequest('/me')
      ])
      if (!state.player || state.player.token !== playerToken) return
      state.pendingCount = tasksRes.pending_count || 0
      state.incomingFriendsCount = Array.isArray(friendsRes.incoming) ? friendsRes.incoming.length : 0
      if (meRes && state.player) {
        saveStoredPlayer({ ...state.player, nickname: meRes.nickname, signature: meRes.signature || '', published_count: meRes.published_count, completed_task_count: meRes.completed_task_count, checkin_count: meRes.checkin_count, avatar_url: meRes.avatar_url || '', is_admin: !!meRes.is_admin, name_color: meRes.name_color || '' })
      }
      updateTabBadges()
    } catch (_) {}
  }

  // 按中心、缩放和交互参数创建高德地图。
  function createMap(host, latitude, longitude, zoom, interactive = true) {
    return new window.AMap.Map(host, {
      center: [longitude, latitude], zoom, zooms: [3, 20],
      viewMode: '2D', resizeEnable: true,
      dragEnable: interactive, zoomEnable: interactive,
      doubleClickZoom: interactive, scrollWheel: interactive
    })
  }

  // 生成沿用 Logo 图形的任务标记，区分选中与结束状态。
  function mapPinContent(selected = false, ended = false) {
    const classes = ['wx-map-pin', selected ? 'selected' : '', ended ? 'ended' : ''].filter(Boolean).join(' ')
    return `<div class="${classes}"><svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 28 36" aria-hidden="true" focusable="false">
        <path d="M14 1.5C7.1 1.5 1.5 7.1 1.5 14c0 9.4 10.6 18.8 11.7 19.7a1.2 1.2 0 0 0 1.6 0C15.9 32.8 26.5 23.4 26.5 14 26.5 7.1 20.9 1.5 14 1.5Z" fill="currentColor" stroke="#fff" stroke-width="2" stroke-linejoin="round"/>
        <circle cx="14" cy="13.5" r="4.8" fill="#fff"/>
      </svg></div>`
  }

  // 创建高德标记并合并拖动等调用方配置。
  function addMapMarker(map, latitude, longitude, selected = true, options = {}) {
    const width = selected ? 32 : 26
    const height = selected ? 42 : 34
    return new window.AMap.Marker({
      map, position: [longitude, latitude],
      content: mapPinContent(selected),
      offset: new window.AMap.Pixel(-width / 2, -height), ...options
    })
  }

  // 初始化或重建首页地图，清理旧标记并绑定当前实例操作。
  function ensureHomeMap(refresh = false) {
    if (refresh) {
      if (homeMap) homeMap.destroy()
      homeMap = null
      homeMarkers = null
      homeUserDot = null
    }
    if (homeMap || !window.AMap) return homeMap
    const center = isCoordinate(state.position) ? state.position : BIT_CENTER
    homeMap = createMap('home-map', center.latitude, center.longitude, 16)
    document.getElementById('home-map').onclick = event => {
      const preview = event.target.closest('[data-map-task]')
      if (!preview) return
      event.stopPropagation()
      navigate('#/task/' + preview.dataset.mapTask)
    }
    const map = homeMap
    window.AMap.plugin('AMap.ToolBar', () => {
      if (homeMap === map) map.addControl(new window.AMap.ToolBar({ position: 'LB' }))
    })
    homeMarkers = []
    return homeMap
  }

  // 将共享位置同步到首页地图的当前位置标记。
  function syncHomeUserDot() {
    if (!homeMap || !isCoordinate(state.position) || !window.AMap) return
    const position = [state.position.longitude, state.position.latitude]
    if (!homeUserDot) {
      homeUserDot = new window.AMap.Marker({
        map: homeMap, position, content: '<div class="wx-user-dot"></div>',
        offset: new window.AMap.Pixel(-8, -8), zIndex: 1000
      })
    } else {
      homeUserDot.setPosition(position)
    }
  }

  // ==================== 地图首页：标记、任务预览与附近任务 ====================
  // 绘制任务标记、预览和附近列表，绑定筛选及进入任务操作。
  function renderMapPage() {
    const ms = state.map
    const allTasks = sortTasksByDistance(ms.rawTasks)
    const tasks = allTasks.filter(t => matchesTaskFilters(t, ms.filters))
    const nearest = tasks.find(t => t.canChallenge) || null
    const selected = tasks.find(t => t.id === ms.selectedId) || nearest || tasks[0] || null
    const isWide = window.innerWidth >= 768

    const filterPopup = document.getElementById('map-filter-popup')
    filterPopup.hidden = !ms.filtersOpen
    if (ms.filtersOpen) {
      filterPopup.innerHTML = `
        <div class="task-filters">
          ${ms.filters.map(group => `
            <div class="task-filter-group">
              <span class="meta">${esc(group.label)}</span>
              <div class="task-filter-options" data-fgroup="${group.value}">
                ${group.options.map(item => `
                  <label class="task-filter-option">
                    <input type="checkbox" value="${item.value}" ${item.checked ? 'checked' : ''}>
                    <span class="badge ${item.className}">${esc(item.label)}</span>
                  </label>
                `).join('')}
              </div>
            </div>
          `).join('')}
        </div>
      `
      filterPopup.querySelectorAll('[data-fgroup]').forEach(box => {
        box.querySelectorAll('input[type="checkbox"]').forEach(chk => {
          chk.onchange = () => {
            const gName = box.dataset.fgroup
            const vals = Array.from(box.querySelectorAll('input:checked')).map(c => c.value)
            ms.filters.forEach(g => {
              if (g.value === gName) g.options.forEach(o => { o.checked = vals.includes(o.value) })
            })
            renderMapPage()
          }
        })
      })
    }

    const displayList = (ms.nearbyExpanded || isWide) ? tasks : (selected ? [selected] : [])
    const sheet = document.getElementById('map-sheet')
    sheet.innerHTML = `
      ${state.locationError ? `
        <div class="error" role="alert">
          <div class="error-title">未能获取当前位置</div>
          <div class="error-detail">${esc(state.locationError)}</div>
          <div class="error-actions">
            <button type="button" class="button-soft" data-size="mini" id="sheet-relocate">重新定位</button>
          </div>
        </div>
      ` : ''}
      ${ms.error ? `
        <div class="error" role="alert">
          <div class="error-title">未能加载任务</div>
          <div class="error-detail">${esc(ms.error)}</div>
          <div class="error-actions">
            <button type="button" class="button-soft" data-size="mini" id="sheet-reload">重新加载任务</button>
          </div>
        </div>
      ` : ''}
      ${tasks.length ? `
        <button type="button" class="sheet-toggle" id="sheet-toggle-btn" aria-expanded="${ms.nearbyExpanded}">
          <span class="sheet-handle" aria-hidden="true"></span>
          <span class="sheet-heading">
            <span>附近任务</span>
            <span class="meta">${isWide ? `共 ${tasks.length} 项` : (ms.nearbyExpanded ? '收起' : `展开 ${tasks.length} 项`)}</span>
            ${isWide ? '' : `<span class="sheet-chevron ${ms.nearbyExpanded ? 'sheet-chevron-up' : ''}" aria-hidden="true"></span>`}
          </span>
        </button>
      ` : ''}
      ${displayList.length ? `
        <div class="nearby-list">
          ${displayList.map(item => `
            <button type="button" class="card nearby-card ${(ms.nearbyExpanded || isWide) && selected && item.id === selected.id ? 'nearby-selected' : ''}" data-open-id="${item.id}">
              <div class="nearby-content">
                <div class="title nearby-title">${esc(item.title)}</div>
                <div class="meta nearby-place">${esc(item.place_name)}</div>
                ${item.participationText && (!item.canChallenge || item.myCompleted) ? `<div class="meta participation-note">${esc(item.participationText)}</div>` : ''}
                <div class="publisher">
                  ${avatarHtml(item.creatorAvatarSrc)}
                  <div class="publisher-name meta">${esc(item.creator_name)} 发布</div>
                </div>
              </div>
              <div class="nearby-aside">
                <span class="badge ${item.statusClass}">${esc(item.statusText)}</span>
                <span class="badge ${item.completionClass}">${esc(item.completionText)}</span>
                ${item.distanceText ? `<span class="distance">${esc(item.distanceText)}</span>` : ''}
              </div>
            </button>
          `).join('')}
        </div>
      ` : ''}
      ${ms.loading ? '<div class="loading">正在加载任务</div>' : ''}
      ${!ms.loading && !ms.error && !state.locationError && !tasks.length ? `
        <div class="empty">
          <div class="title">${allTasks.length ? '当前筛选下没有附近任务' : '暂无附近任务'}</div>
          <button type="button" class="button-primary" id="empty-create-btn">发布任务</button>
        </div>
      ` : ''}
    `

    const reloc = sheet.querySelector('#sheet-relocate')
    if (reloc) reloc.onclick = () => triggerMapLocate()
    const reload = sheet.querySelector('#sheet-reload')
    if (reload) reload.onclick = () => loadMapData()
    const toggleBtn = sheet.querySelector('#sheet-toggle-btn')
    if (toggleBtn && !isWide) {
      toggleBtn.onclick = () => {
        ms.nearbyExpanded = !ms.nearbyExpanded
        renderMapPage()
      }
    }
    const emptyCreate = sheet.querySelector('#empty-create-btn')
    if (emptyCreate) emptyCreate.onclick = () => navigate('#/create')
    sheet.querySelectorAll('[data-open-id]').forEach(btn => {
      btn.onclick = () => navigate('#/task/' + btn.dataset.openId)
    })

    if (homeMap && homeMarkers && window.AMap) {
      homeMap.remove(homeMarkers)
      homeMarkers = tasks.map(task => {
        const isSel = ms.selectedId === task.id
        const marker = addMapMarker(homeMap, task.latitude, task.longitude, isSel, {
          content: mapPinContent(isSel, task.participationStatus === 'ended'), zIndex: isSel ? 500 : 100,
          title: `${task.title} · ${task.statusText} · ${task.completionText}`
        })
        if (isSel) marker.setLabel({
          content: `<button type="button" class="map-task-preview" data-map-task="${task.id}" aria-label="查看任务：${esc(task.title)}">
            <span class="map-task-preview-title">${esc(task.title)}</span>
            <span class="map-task-preview-status">
              <span class="badge ${task.statusClass}">${esc(task.statusText)}</span>
              <span class="badge ${task.completionClass}">${esc(task.completionText)}</span>
            </span>
          </button>`,
          direction: 'top', offset: new window.AMap.Pixel(0, -8)
        })
        marker.on('click', () => {
          if (ms.selectedId !== task.id) {
            ms.selectedId = task.id
            renderMapPage()
          }
        })
        return marker
      })
    }
  }

  // 读取首页任务，以请求代次和可见性排除迟到结果。
  async function loadMapData() {
    const request = ++homeRequestId
    const current = () => request === homeRequestId && !document.getElementById('page-map').hidden
    state.map.loading = true
    state.map.error = ''
    renderMapPage()
    try {
      const { tasks, pending_count } = await apiRequest('/tasks' + (state.player ? '?scope=available' : ''))
      if (!current()) return
      state.map.rawTasks = tasks || []
      if (typeof pending_count === 'number') {
        state.pendingCount = pending_count
        updateTabBadges()
      }
    } catch (err) {
      if (current()) state.map.error = err.message
    } finally {
      if (current()) { state.map.loading = false; renderMapPage() }
    }
  }

  // 重新定位并居中，地图实例变化后忽略旧居中操作。
  async function triggerMapLocate() {
    const map = homeMap
    try {
      const pos = await locateDevice()
      if (map !== homeMap || document.getElementById('page-map').hidden) return
      state.map.selectedId = null
      if (homeMap) homeMap.setZoomAndCenter(16, [pos.longitude, pos.latitude])
      renderMapPage()
    } catch (_) {
      renderMapPage()
    }
  }

  // ==================== 任务总览：搜索、筛选、排序与分批展示 ====================
  // 展示任务分类、搜索、筛选和排序，处理分批展示及响应乱序。
  async function renderTasksPage(stage) {
    const ts = state.tasks
    let taskRequestId = 0
    let loading = false
    let error = ''

    // 按当前条件重绘列表，并重新绑定本轮节点的操作。
    const draw = () => {
      if (!stage.isConnected) return
      const filtered = queryTasks(ts.rawTasks, {
        mode: ts.mode,
        keyword: ts.keyword,
        filters: ts.filters,
        sort: TASK_SORTS[ts.sortIndex].value
      })
      const visible = filtered.slice(0, ts.visibleCount)
      const hasMore = filtered.length > ts.visibleCount
      const filtersActive = hasTaskFilters(ts.filters)
      const hasLocation = isCoordinate(state.position)

      stage.innerHTML = `
        <div class="page tasks-page">
          <div class="home-toolbar">
            <div class="home-toolbar-title">任务总览</div>
            <button type="button" class="toolbar-button button-primary" data-size="mini" id="t-create">＋ 发布任务</button>
          </div>
          <div class="tabs task-tabs">
            <button type="button" class="tab ${ts.mode === 'public' ? 'selected' : ''}" data-size="mini" data-mode="public">公开任务</button>
            <button type="button" class="tab ${ts.mode === 'mine' ? 'selected' : ''}" data-size="mini" data-mode="mine">我发布的</button>
            <button type="button" class="tab ${ts.mode === 'received' ? 'selected' : ''}" data-size="mini" data-mode="received">
              我收到的${state.pendingCount ? `<span class="pending-count">${state.pendingCount}</span>` : ''}
            </button>
          </div>

          <div class="search-field task-search">
            <span class="meta task-search-label" aria-hidden="true">搜索</span>
            <input id="t-search" value="${esc(ts.keyword)}" maxlength="100" placeholder="搜索标题、地点、咒语或发布者" aria-label="搜索任务">
            ${ts.keyword ? '<button type="button" data-size="mini" class="clear-search button-link" id="t-clear" aria-label="清空搜索">×</button>' : ''}
          </div>

          ${ts.activeDropdown ? '<div class="query-filter-backdrop" id="t-backdrop"></div>' : ''}
          <div class="query-options">
            <div class="query-filter query-sort">
              <button type="button" class="query-filter-button" data-size="mini" data-dd="sort">
                <span>${esc(TASK_SORTS[ts.sortIndex].shortLabel)}</span>
                <span class="query-chevron"></span>
              </button>
              ${ts.activeDropdown === 'sort' ? `
                <div class="query-filter-menu query-sort-menu">
                  <div class="sort-menu-grid">
                    ${TASK_SORTS.map((item, idx) => `
                      <button type="button" class="sort-menu-option ${idx === 0 ? 'sort-menu-default' : ''} ${ts.sortIndex === idx ? 'sort-menu-selected' : ''}" data-size="mini" data-sort-idx="${idx}">${esc(item.label)}${idx === 0 ? `（${hasLocation ? '进行中按距离 · 已结束按结束时间' : '进行中优先 · 定位后按距离排序'}）` : ''}</button>
                    `).join('')}
                  </div>
                </div>
              ` : ''}
            </div>

            ${ts.filters.map(group => `
              <div class="query-filter">
                <button type="button" class="query-filter-button" data-size="mini" data-dd="${group.value}">
                  <span>${esc(group.label)}</span>
                  <span class="query-chevron"></span>
                </button>
                ${ts.activeDropdown === group.value ? `
                  <div class="query-filter-menu query-filter-menu-${group.value}" data-fgroup="${group.value}">
                    <div class="task-filter-options" style="flex-direction:column;gap:2px">
                      ${group.options.map(opt => `
                        <label class="task-filter-option">
                          <input type="checkbox" value="${opt.value}" ${opt.checked ? 'checked' : ''}>
                          <span class="badge ${opt.className}">${esc(opt.label)}</span>
                        </label>
                      `).join('')}
                    </div>
                  </div>
                ` : ''}
              </div>
            `).join('')}

          </div>


          ${state.locationError ? `
            <div class="error" role="alert">
              <div class="error-title">未能获取当前位置</div>
              <div class="error-detail">${esc(state.locationError)}</div>
              <div class="error-actions"><button type="button" class="button-soft" data-size="mini" id="t-relocate">重新定位</button></div>
            </div>
          ` : ''}

          ${loading ? '<div class="loading">正在加载任务</div>' : ''}
          ${error ? `
            <div class="error" role="alert">
              <div class="error-title">未能加载任务</div>
              <div class="error-detail">${esc(error)}</div>
              <div class="error-actions"><button type="button" class="button-soft" data-size="mini" id="t-reload">重新加载任务</button></div>
            </div>
          ` : ''}

          ${!loading && !error && !visible.length ? `
            <div class="empty">
              <div class="title">${ts.keyword || filtersActive ? '未找到任务' : ts.mode === 'received' ? '暂无收到的任务' : '暂无任务'}</div>
              ${ts.keyword || filtersActive || ts.mode === 'received' ? `<div class="hint">${ts.keyword || filtersActive ? '调整搜索或状态后重试' : '好友发来的挑战会显示在这里'}</div>` : ''}
              ${ts.keyword || filtersActive ? '<button type="button" class="button-soft" data-size="mini" id="t-reset-query">重置搜索和筛选</button>' : ''}
            </div>
          ` : ''}

          <div class="tasks-grid-responsive">
            ${visible.map(item => `
              <div class="card task-card" data-task-id="${item.id}">
                <div class="task-card-heading">
                  <img class="pin-icon" src="/assets/tabbar/map-selected.png" alt="">
                  <div class="title">${esc(item.title)}</div>
                  ${item.distanceText ? `<span class="distance">${esc(item.distanceText)}</span>` : ''}
                </div>
                <div class="meta task-place">${esc(item.place_name)}</div>
                <div class="task-state">
                  <span class="badge ${item.statusClass}">${esc(item.statusText)}</span>
                  <span class="badge ${item.completionClass}">${esc(item.completionText)}</span>
                  ${item.myCompleted || (item.participationText && !item.canChallenge) ? `
                    <div class="task-participation">
                      ${item.myCompleted ? `<span class="badge info">成功 ${item.my_checkin_count} 次</span>` : ''}
                      ${item.participationText ? `<span class="meta participation-note">${esc(item.participationText)}</span>` : ''}
                    </div>
                  ` : ''}
                </div>
                <div class="task-spell"><span class="meta">咒语</span><span>${esc(item.spell)}</span></div>
                ${item.assignmentText ? `<div class="task-tags"><span class="badge ${item.assignment_state === 'pending' ? 'pending' : 'info'}">${esc(item.assignmentText)}</span></div>` : ''}
                <div class="publisher">
                  ${avatarHtml(item.creatorAvatarSrc)}
                  <div class="publisher-name meta">${esc(item.creator_name)} 发布</div>
                  <span class="task-progress">${esc(item.progressText)}</span>
                </div>
                <div class="card-footer meta">
                  <div>发布于 ${esc(item.timeText)}</div>
                  ${item.status === 'open' && item.deadline ? `<div>截止于 ${esc(item.deadlineText)}</div>` : ''}
                  ${item.status !== 'open' && item.completedTimeText ? `<div>结束于 ${esc(item.completedTimeText)}</div>` : ''}
                </div>
              </div>
            `).join('')}
          </div>

          ${visible.length && !loading ? `
            <div class="list-footer">
              ${hasMore
                ? '<button type="button" class="button-soft" data-size="mini" id="t-more">加载更多任务</button>'
                : `已显示全部任务 · ${filtered.length} 项`}
            </div>
          ` : ''}
        </div>
      `

      stage.querySelector('#t-create').onclick = () => navigate('#/create')
      stage.querySelectorAll('[data-mode]').forEach(btn => {
        btn.onclick = async () => {
          const nextMode = btn.dataset.mode
          if (nextMode !== 'public' && !state.player) {
            if (!await openLoginModal()) return
          }
          ts.mode = nextMode
          ts.visibleCount = PAGE_SIZE
          ts.activeDropdown = ''
          fetchTasks()
        }
      })

      const searchEl = stage.querySelector('#t-search')
      let composing = false
      let searchUpdateTimer = null
      // 中文组词完成后再更新搜索，重绘时恢复输入焦点和选区。
      const updateSearch = () => {
        if (ts.keyword === searchEl.value) return
        ts.keyword = searchEl.value
        ts.visibleCount = PAGE_SIZE
        const start = searchEl.selectionStart
        const end = searchEl.selectionEnd
        draw()
        const nextInput = stage.querySelector('#t-search')
        nextInput.focus()
        try { nextInput.setSelectionRange(start, end) } catch (_) {}
      }
      const scheduleSearch = () => {
        clearTimeout(searchUpdateTimer)
        searchUpdateTimer = setTimeout(() => {
          if (!composing && stage.querySelector('#t-search') === searchEl) updateSearch()
        }, 0)
      }
      searchEl.oncompositionstart = () => {
        composing = true
        clearTimeout(searchUpdateTimer)
      }
      searchEl.oncompositionend = () => { composing = false; scheduleSearch() }
      searchEl.oninput = e => {
        if (!composing && !e.isComposing) scheduleSearch()
      }
      searchEl.onkeydown = e => {
        if (e.key === 'Enter' && !composing && !e.isComposing && e.keyCode !== 229) {
          e.preventDefault()
          scheduleSearch()
        }
      }
      const clearBtn = stage.querySelector('#t-clear')
      if (clearBtn) {
        clearBtn.onclick = () => {
          ts.keyword = ''
          ts.visibleCount = PAGE_SIZE
          draw()
          stage.querySelector('#t-search').focus({ preventScroll: true })
        }
      }
      const resetQuery = stage.querySelector('#t-reset-query')
      if (resetQuery) resetQuery.onclick = () => {
        ts.keyword = ''
        ts.filters = createTaskFilters()
        ts.activeDropdown = ''
        ts.visibleCount = PAGE_SIZE
        draw()
        stage.querySelector('#t-search').focus({ preventScroll: true })
      }
      const backdrop = stage.querySelector('#t-backdrop')
      if (backdrop) backdrop.onclick = () => { ts.activeDropdown = ''; draw() }

      stage.querySelectorAll('[data-dd]').forEach(btn => {
        btn.onclick = () => {
          ts.activeDropdown = ts.activeDropdown === btn.dataset.dd ? '' : btn.dataset.dd
          draw()
        }
      })
      stage.querySelectorAll('[data-sort-idx]').forEach(btn => {
        btn.onclick = () => {
          ts.sortIndex = Number(btn.dataset.sortIdx)
          ts.visibleCount = PAGE_SIZE
          ts.activeDropdown = ''
          draw()
        }
      })
      stage.querySelectorAll('[data-fgroup]').forEach(menu => {
        menu.querySelectorAll('input[type="checkbox"]').forEach(chk => {
          chk.onchange = () => {
            const gName = menu.dataset.fgroup
            const vals = Array.from(menu.querySelectorAll('input:checked')).map(c => c.value)
            ts.filters.forEach(g => {
              if (g.value === gName) g.options.forEach(o => { o.checked = vals.includes(o.value) })
            })
            ts.visibleCount = PAGE_SIZE
            draw()
          }
        })
      })

      const doLocate = async () => {
        try { await locateDevice() } catch (_) {}
        draw()
      }
      const reloc = stage.querySelector('#t-relocate')
      if (reloc) reloc.onclick = doLocate
      const reload = stage.querySelector('#t-reload')
      if (reload) reload.onclick = fetchTasks
      const more = stage.querySelector('#t-more')
      if (more) more.onclick = () => { ts.visibleCount += PAGE_SIZE; draw() }

      stage.querySelectorAll('[data-task-id]').forEach(card => {
        card.onclick = () => navigate('#/task/' + card.dataset.taskId)
      })
    }

    // 最新请求拥有数据和加载状态，避免旧分类覆盖新分类。
    const fetchTasks = async () => {
      if (!stage.isConnected) return
      const request = ++taskRequestId
      loading = true
      error = ''
      draw()
      try {
        const suffix = ts.mode === 'public' ? '' : '?scope=' + ts.mode
        const res = await apiRequest('/tasks' + suffix, { auth: ts.mode === 'public' ? 'optional' : 'required' })
        if (!stage.isConnected || request !== taskRequestId) return
        ts.rawTasks = res.tasks || []
        if (typeof res.pending_count === 'number') {
          state.pendingCount = res.pending_count
          updateTabBadges()
        }
      } catch (err) {
        if (!stage.isConnected || request !== taskRequestId) return
        error = err.message
        ts.rawTasks = []
      } finally {
        if (stage.isConnected && request === taskRequestId) { loading = false; draw() }
      }
    }

    await fetchTasks()
    if (!stage.isConnected) return
    if (!state.position) locateDevice().then(() => draw()).catch(() => draw())
  }

  // ==================== 任务详情：定位、录音打卡、管理与记录 ====================
  // 管理任务详情、定位折叠、录音核验、记录和任务管理操作。
  async function renderTaskDetailPage(stage, taskId) {
    let detailMap = null
    let mediaRecorder = null
    let mediaStream = null
    let recordTimer = null
    let recordSeconds = 0
    let discardCurrent = false
    let stopStartedAt = 0
    let pendingSubmission = null

    let loading = true
    let error = ''
    let errorArea = ''
    let resultData = null
    let assignments = []
    let recordScope = 'task'
    let visibleRecords = []
    let recordsCursor = null
    let recordCount = 0
    let recordsLoading = false
    let recordsError = ''
    let recordsRequestId = 0
    let detailRequestId = 0
    let locationExpanded = true
    let lastLocationStatus = null
    let phase = 'idle'
    let statusText = ''
    let elapsedText = ''
    let managing = false

    // 离页时释放计时器、录音和地图，并丢弃未提交片段。
    const cleanup = () => {
      clearInterval(recordTimer)
      recordTimer = null
      if (mediaRecorder && mediaRecorder.state !== 'inactive') {
        discardCurrent = true
        try { mediaRecorder.stop() } catch (_) {}
      }
      if (mediaStream) {
        mediaStream.getTracks().forEach(t => t.stop())
        mediaStream = null
      }
      if (detailMap) {
        detailMap.destroy()
        detailMap = null
      }
    }
    state.cleanup = cleanup

    // 根据任务、位置和录音阶段重绘详情及当前可用操作。
    const draw = () => {
      if (!stage.isConnected) return
      if (detailMap) {
        detailMap.destroy()
        detailMap = null
      }

      if (loading && !resultData) {
        stage.innerHTML = '<div class="page task-page"><div class="loading">正在加载任务</div></div>'
        return
      }
      if (!resultData) {
        stage.innerHTML = `
          <div class="page task-page">
            <div class="error" role="alert">
              <div class="error-title">未能打开任务</div>
              <div class="error-detail">${esc(error || '任务不存在或无访问权限')}</div>
              <div class="error-actions"><button type="button" class="button-soft" data-size="mini" id="td-reload">重新加载任务</button></div>
            </div>
          </div>
        `
        stage.querySelector('#td-reload').onclick = loadAll
        return
      }

      const task = taskView(resultData.task)
      const maxSeconds = recordingLimitSeconds(task.spell)
      // 前端身份用于展示管理入口，实际权限由服务端再次校验。
      const canManage = !!(state.player && state.player.id === task.creator_id)
      const canAdminDelete = !!(state.player && state.player.is_admin)
      const canEdit = typeof task.can_edit === 'boolean'
        ? task.can_edit
        : (canManage && task.status === 'open' && task.success_count === 0)

      const loc = assessLocation(state.position, task)
      const withinRadius = loc.withinRadius
      if (loc.status !== lastLocationStatus) {
        locationExpanded = !withinRadius
        lastLocationStatus = loc.status
      }
      const distanceText = Number.isFinite(loc.distance) ? formatDistance(loc.distance) : ''
      const accuracyText = Number.isFinite(loc.accuracy) ? `±${Math.round(loc.accuracy)} 米` : '尚未定位'
      let locationHint = '先定位，确认是否到达任务地点'
      if (loc.status === 'inside') locationHint = '已到达打卡范围，可以开始语音打卡'
      else if (loc.status === 'outside') locationHint = `尚未进入打卡范围（需在 ${Math.round(loc.allowedDistance)} 米内）`
      else if (loc.status === 'uncertain') locationHint = '尚未获得有效定位精度，请重新定位'

      const micDisabled = loading || managing || state.locating || phase === 'preparing' || phase === 'submitting'
      const micLocationBlocked = phase === 'idle' && !!state.player && (loc.status === 'outside' || loc.status === 'uncertain')

      stage.innerHTML = `
        <div class="page task-page">
          <div class="task-detail-layout">
            <div class="task-detail-main">
              <div class="section task-overview">
            <div class="task-heading">
              <div class="page-title">${esc(task.title)}</div>
              <span class="badge ${task.statusClass}">${esc(task.statusText)}</span>
              <span class="badge ${task.completionClass}">${esc(task.completionText)}</span>
            </div>
            <div class="meta task-place"><img class="pin-icon" src="/assets/tabbar/map-selected.png" alt=""><span>${esc(task.place_name)}</span></div>
            <div class="publisher">
              ${avatarHtml(task.creatorAvatarSrc)}
              <div class="publisher-name meta">${esc(task.creator_name)} 发布</div>
              <span class="badge ${task.visibility === 'directed' ? 'pending' : 'public-task'}">${task.visibility === 'directed' ? '好友定向' : '公开任务'}</span>
            </div>
            <div class="meta published-time"><span>发布于 ${esc(task.timeText)}</span></div>
            ${task.participationText ? `<div class="participation-note" role="status">${esc(task.participationText)}</div>` : ''}
          </div>

          ${task.assignment_state === 'pending' && task.status === 'open' ? `
            <div class="section invitation">
              <div class="section-heading">
                <div class="title">好友邀请您挑战</div>
                <span class="badge pending">待接受</span>
              </div>
              <div class="decision-actions">
                <button type="button" data-decision="rejected" ${managing ? 'disabled' : ''}>拒绝</button>
                <button type="button" class="button-primary" data-decision="accepted" ${managing ? 'disabled' : ''}>接受任务</button>
              </div>
              ${error && errorArea === 'invitation' ? `<div class="error"><div class="error-title">未能处理好友邀请</div><div class="error-detail">${esc(error)}</div></div>` : ''}
            </div>
          ` : ''}

              <div class="section location-section ${task.canChallenge ? 'checkin-step' : ''}">
                <div class="section-heading">
                  ${task.canChallenge ? `
                    <div class="title step-title">
                      <span class="step-label">第 1 步</span>
                      <span>校验定位</span>
                      ${withinRadius ? '<span class="location-success">✓ 定位成功</span>' : ''}
                    </div>
                  ` : '<div class="title">任务地点</div>'}
                  ${task.canChallenge && withinRadius ? `<button type="button" class="button-link" data-size="mini" id="td-toggle-loc">${locationExpanded ? '收起' : '展开'}</button>` : ''}
                </div>

                ${!task.canChallenge || locationExpanded ? `
                  <div class="location-address-row">
                    <div class="meta location-address">${esc(task.address || task.place_name)}</div>
                    <button type="button" class="button-link" data-size="mini" id="td-open-amap">查看地点</button>
                  </div>
                  <div id="td-map" class="map-preview task-map"></div>
                  ${!task.canChallenge ? `<div class="meta" style="margin-top:8px">打卡半径 ${task.radius} 米</div>` : ''}
                  ${task.canChallenge ? `
                    <div class="location-control">
                      <button type="button" class="checkin-action" id="td-locate-btn" ${state.locating || phase !== 'idle' ? 'disabled' : ''} aria-label="重新定位">
                        <span class="checkin-action-disc">
                          <img class="location-icon" src="/assets/tabbar/map.png" alt="">
                        </span>
                      </button>
                      <div class="meta">${state.locating ? '正在校验定位' : '重新定位'}</div>
                    </div>
                    <div class="checkin-location">
                      <div class="location-facts">
                        <div><div class="meta">距打卡点</div><div class="location-value">${esc(distanceText || '尚未定位')}</div></div>
                        <div><div class="meta">打卡半径</div><div class="location-value">${task.radius} 米</div></div>
                        <div><div class="meta">定位精度</div><div class="location-value">${esc(accuracyText)}</div></div>
                      </div>
                      <div class="${loc.status === 'outside' || loc.status === 'uncertain' ? 'notice' : 'meta'} ${withinRadius ? 'success' : ''}">${esc(locationHint)}</div>
                    </div>
                  ` : ''}
                  ${error && errorArea === 'location' ? `
                    <div class="error">
                      <div class="error-title">未能确认当前位置</div>
                      <div class="error-detail">${esc(error)}</div>
                      <div class="error-actions"><button type="button" class="button-soft" data-size="mini" id="td-retry-loc">重新定位</button></div>
                    </div>
                  ` : ''}
                ` : ''}
              </div>
            </div>
            <div class="task-detail-side">
              ${!task.canChallenge && state.player ? `
                <div class="section result-section">
                  <div class="title ${task.myCompleted ? 'success' : ''}">${esc(task.myCompleted ? '您已打卡成功' : task.participationText || task.statusText)}</div>
                  ${task.myCompleted ? `<div class="meta">累计 ${task.my_checkin_count} 次 · ${esc(task.myCompletedAt)}</div>` : ''}
                  ${task.status !== 'open' ? '<div class="hint">打卡记录已保留</div>' : ''}
                  ${elapsedText ? `<div class="meta">本次验证用时 ${esc(elapsedText)}</div>` : ''}
                  <div class="saved-spell">咒语：${esc(task.spell)}</div>
                </div>
              ` : ''}
              ${task.canChallenge || !state.player ? `
                <div class="section checkin-step challenge-section">
                  <div class="section-heading">
                    <div class="title step-title"><span class="step-label">第 2 步</span><span>语音打卡</span></div>
                    ${task.myCompleted ? `<span class="badge info">已成功 ${task.my_checkin_count} 次</span>` : ''}
                  </div>
                  <div class="spell-panel">
                    <div class="meta">打卡咒语</div>
                    <div class="spell">${esc(task.spell)}</div>
                  </div>
                  <div class="mic-controls">
                    <button type="button" id="record-mic" class="checkin-action ${phase === 'recording' ? 'mic-ring-recording' : ''}" aria-disabled="${micDisabled || micLocationBlocked}" ${micDisabled ? 'disabled' : ''}>
                      <span class="checkin-action-disc">
                        ${phase === 'recording' ? '<span class="mic-stop-icon"></span>' : '<span class="mic-icon"><span class="mic-capsule"></span></span>'}
                      </span>
                    </button>
                  </div>
                  ${phase === 'idle' ? `<div class="meta mic-hint"><div>${state.player ? '点按圆形按钮开始录音' : '点按圆形按钮登录后打卡'}</div><div>本任务最长录音 ${maxSeconds} 秒</div></div>` : ''}
                  ${phase === 'recording' ? '<div class="meta mic-hint">点按圆形按钮结束并打卡</div>' : ''}
                  ${phase === 'recording' ? `
                    <div class="voice-wave" aria-hidden="true">
                      ${WAVE_BARS.map(h => `<span style="height:${h}px"></span>`).join('')}
                    </div>
                    <div class="recording-status recording-live" role="status">
                      <span class="live-dot"></span>正在录音
                      <span class="recording-time" id="td-rec-clock">${formatClock(recordSeconds)} / ${formatClock(maxSeconds)}</span>
                    </div>
                  ` : (statusText ? `<div class="recording-status" role="status">${esc(statusText)}</div>` : '')}
                  ${phase === 'submitting' ? '<div class="verification-progress"><div class="verification-progress-segment"></div></div>' : ''}
                  ${phase === 'recording' ? '<button type="button" class="button-link cancel-recording" id="td-cancel-rec">取消录音</button>' : ''}
                  ${elapsedText && task.myCompleted ? `<div class="meta" style="text-align:center;color:var(--brand)">本次验证用时 ${esc(elapsedText)}</div>` : ''}
                  ${error && errorArea === 'voice' ? `
                    <div class="error" role="alert">
                      <div class="error-title">语音打卡未完成</div>
                      <div class="error-detail">${esc(error)}</div>
                      <div class="error-actions">
                        ${pendingSubmission ? '<button type="button" class="button-soft" data-size="mini" id="td-retry-submit">重传原录音</button>' : ''}
                      </div>
                    </div>
                  ` : ''}
                </div>
              ` : ''}

              <div class="section rules-summary">
                <div><div class="meta">首次打卡人数</div><div class="rule-value">${task.success_count} / ${task.max_success_count}</div></div>
                <div><div class="meta">截止时间</div><div class="rule-value rule-deadline">${esc(task.deadline ? task.deadlineText : '不限时间')}</div></div>
              </div>

              ${canManage || canAdminDelete ? `
                <div class="section">
                  <div class="section-heading">
                    <div class="title">任务管理</div>
                  </div>
                  <div class="management">
                    ${canManage && canEdit ? '<button type="button" class="button-soft" data-size="mini" id="td-edit">编辑任务</button>' : ''}
                    ${canManage && task.status === 'open' ? `<button type="button" data-size="mini" id="td-close" ${managing || phase !== 'idle' ? 'disabled' : ''}>结束任务</button>` : ''}
                    <button type="button" class="button-danger" data-size="mini" id="td-delete" ${managing || phase !== 'idle' ? 'disabled' : ''}>删除任务${canAdminDelete ? '<span class="badge admin-badge">管理员</span>' : ''}</button>
                  </div>
                  ${error && errorArea === 'management' ? `<div class="error" role="alert"><div class="error-title">操作未完成</div><div class="error-detail">${esc(error)}</div></div>` : ''}
                </div>
              ` : ''}

              ${canManage && assignments.length ? `
                <div class="section participants">
                  <div class="title">任务参与者</div>
                  ${assignments.map(item => `
                    <div class="record participant-row">
                      <div class="participant-name">${esc(item.nickname)}</div>
                      <div>
                        <div class="meta">${esc(({ pending: '待接受', accepted: '已接受', rejected: '已拒绝', cancelled: '已取消' })[item.state] || item.state)}</div>
                        <div class="meta">完成 ${item.checkin_count || 0} 次</div>
                      </div>
                    </div>
                  `).join('')}
                </div>
              ` : ''}
              <div class="section history-section">
                <div class="section-heading">
                  <div class="title">打卡记录</div>
                  <span class="meta">${recordCount} 条</span>
                </div>
                ${state.player ? `
                  <div class="tabs record-filters" style="margin-bottom:10px">
                    <button type="button" data-size="mini" class="tab ${recordScope === 'task' ? 'selected' : ''}" data-rscope="task">全部记录</button>
                    <button type="button" data-size="mini" class="tab ${recordScope === 'mine' ? 'selected' : ''}" data-rscope="mine">我的记录</button>
                  </div>
                ` : ''}
                ${recordsError ? `<div class="error" role="alert">${esc(recordsError)}</div>` : ''}
                ${recordsLoading ? '<div class="loading">正在读取记录</div>' : ''}
                ${!visibleRecords.length && !recordsLoading ? '<div class="hint">暂无打卡记录</div>' : ''}
                ${visibleRecords.map(item => `
                  <div class="record record-player">
                    ${avatarHtml(item.avatarSrc)}
                    <div class="record-info">
                      <div class="record-heading">
                        <span class="record-name">${esc(item.nickname)}</span>
                        <span class="badge info">第 ${item.ordinal} 次</span>
                      </div>
                      <div class="meta">${esc(item.timeText)}</div>
                    </div>
                  </div>
                `).join('')}
                ${recordsCursor ? `<button type="button" data-size="mini" id="td-more-rec" style="width:100%;margin-top:8px" ${recordsLoading ? 'disabled' : ''}>更多记录</button>` : ''}
              </div>
            </div>
          </div>
        </div>
      `

      const mapEl = stage.querySelector('#td-map')
      if (mapEl && window.AMap) {
        detailMap = createMap(mapEl, task.latitude, task.longitude, 17, false)
        detailMap.add(new window.AMap.Circle({
          center: [task.longitude, task.latitude], radius: task.radius,
          strokeColor: '#096448', fillColor: '#096448', fillOpacity: 0.14, strokeWeight: 2
        }))
        addMapMarker(detailMap, task.latitude, task.longitude)
        if (isCoordinate(state.position)) {
          new window.AMap.Marker({
            map: detailMap, position: [state.position.longitude, state.position.latitude],
            content: '<div class="wx-user-dot"></div>', offset: new window.AMap.Pixel(-8, -8)
          })
        }
      }

      const toggleLoc = stage.querySelector('#td-toggle-loc')
      if (toggleLoc) toggleLoc.onclick = () => { locationExpanded = !locationExpanded; draw() }

      const openAmap = stage.querySelector('#td-open-amap')
      if (openAmap) {
        openAmap.onclick = () => {
          window.open(`https://uri.amap.com/marker?position=${task.longitude},${task.latitude}&name=${encodeURIComponent(task.place_name)}`, '_blank', 'noopener')
        }
      }

      const doLoc = async () => {
        error = ''
        errorArea = ''
        draw()
        try { await locateDevice() } catch (err) { error = err.message; errorArea = 'location' }
        draw()
      }
      const locBtn = stage.querySelector('#td-locate-btn')
      if (locBtn) locBtn.onclick = doLoc
      const retryLoc = stage.querySelector('#td-retry-loc')
      if (retryLoc) retryLoc.onclick = doLoc

      stage.querySelectorAll('[data-decision]').forEach(btn => {
        btn.onclick = async () => {
          managing = true
          error = ''
          draw()
          try {
            await apiRequest(`/tasks/${task.id}/assignment`, {
              method: 'PATCH',
              data: { decision: btn.dataset.decision, version: task.version },
              auth: 'required'
            })
            refreshCounts()
            if (!stage.isConnected) return
            await loadAll()
          } catch (err) {
            error = err.message
            errorArea = 'invitation'
            managing = false
            draw()
          }
        }
      })

      const editBtn = stage.querySelector('#td-edit')
      if (editBtn) editBtn.onclick = () => navigate(`#/edit/${task.id}`)

      const closeBtn = stage.querySelector('#td-close')
      if (closeBtn) {
        closeBtn.onclick = async () => {
          if (!await showModalDialog({ title: '结束任务', content: '结束后无法继续打卡，确认结束这项任务？' })) return
          if (!stage.isConnected) return
          managing = true; draw()
          try {
            await apiRequest(`/tasks/${task.id}/close`, { method: 'POST', data: { version: task.version }, auth: 'required' })
            if (!stage.isConnected) return
            await loadAll()
          } catch (err) { error = err.message; errorArea = 'management'; managing = false; draw() }
        }
      }

      const delBtn = stage.querySelector('#td-delete')
      if (delBtn) {
        delBtn.onclick = async () => {
          if (!await showModalDialog({ title: canAdminDelete && !canManage ? '管理员删除任务' : '删除任务', content: '永久删除将同时清除关联打卡记录与排行统计，确认删除？', confirmText: '删除', danger: true })) return
          if (!stage.isConnected) return
          managing = true; draw()
          try {
            await apiRequest(`/tasks/${task.id}?version=${task.version}`, { method: 'DELETE', auth: 'required' })
            if (!stage.isConnected) return
            showToast('已删除任务')
            navigate('#/tasks')
          } catch (err) { error = err.message; errorArea = 'management'; managing = false; draw() }
        }
      }

      // 记录切换与追加通过请求代次隔离，防止不同范围的结果混入。
      stage.querySelectorAll('[data-rscope]').forEach(btn => {
        btn.onclick = async () => {
          recordScope = btn.dataset.rscope
          const request = ++recordsRequestId
          recordsError = ''
          recordsLoading = true; draw()
          try {
            const r = await apiRequest(`/tasks/${task.id}/records?scope=${recordScope}`, { auth: 'required' })
            if (!stage.isConnected || request !== recordsRequestId) return
            visibleRecords = (r.records || []).map(recordView)
            recordsCursor = r.next_cursor || null
            recordCount = r.visible_record_count ?? visibleRecords.length
          } catch (err) { if (stage.isConnected && request === recordsRequestId) recordsError = err.message }
          if (stage.isConnected && request === recordsRequestId) { recordsLoading = false; draw() }
        }
      })

      const moreRec = stage.querySelector('#td-more-rec')
      if (moreRec) {
        moreRec.onclick = async () => {
          const request = ++recordsRequestId
          recordsError = ''
          recordsLoading = true; draw()
          try {
            const r = await apiRequest(`/tasks/${task.id}/records?scope=${recordScope}&before=${recordsCursor}`, { auth: 'required' })
            if (!stage.isConnected || request !== recordsRequestId) return
            visibleRecords = visibleRecords.concat((r.records || []).map(recordView))
            recordsCursor = r.next_cursor || null
            recordCount = r.visible_record_count ?? recordCount
          } catch (err) { if (stage.isConnected && request === recordsRequestId) recordsError = err.message }
          if (stage.isConnected && request === recordsRequestId) { recordsLoading = false; draw() }
        }
      }

      // 刷新位置后携带录音版本和提交标识上传，失败保留片段供重传。
      const submitBlob = async sub => {
        phase = 'submitting'
        statusText = '正在核对位置与语音咒语'
        error = ''
        errorArea = ''
        draw()
        try {
          let pos = state.position
          try { pos = await locateDevice(6000) } catch (e) { if (!isCoordinate(pos)) throw e }
          if (!stage.isConnected) return
          const fd = new FormData()
          fd.append('file', sub.blob, sub.filename)
          fd.append('latitude', String(pos.latitude))
          fd.append('longitude', String(pos.longitude))
          fd.append('accuracy', String(pos.accuracy))
          fd.append('version', String(sub.version))
          fd.append('request_id', sub.requestId)
          const res = await apiRequest(`/tasks/${task.id}/checkins`, { method: 'POST', formData: fd, auth: 'required' })
          if (!stage.isConnected) return
          pendingSubmission = null
          const secs = Math.max(0.1, (performance.now() - sub.startedAt) / 1000)
          elapsedText = `${secs.toFixed(1)} 秒`
          resultData = res
          visibleRecords = (res.records || []).map(recordView)
          recordsCursor = res.next_cursor || null
          recordCount = res.visible_record_count ?? visibleRecords.length
          phase = 'idle'
          statusText = '打卡成功'
          showToast('打卡成功')
          draw()
        } catch (err) {
          pendingSubmission = sub
          phase = 'idle'
          statusText = ''
          error = err.message
          errorArea = 'voice'
          draw()
        }
      }

      const retrySub = stage.querySelector('#td-retry-submit')
      if (retrySub && pendingSubmission) {
        retrySub.onclick = () => {
          pendingSubmission.startedAt = performance.now()
          submitBlob(pendingSubmission)
        }
      }

      const cancelRec = stage.querySelector('#td-cancel-rec')
      if (cancelRec) {
        cancelRec.onclick = () => {
          discardCurrent = true
          if (mediaRecorder && mediaRecorder.state === 'recording') mediaRecorder.stop()
        }
      }

      // 录音按钮驱动准备、录制与提交，离页后返回的媒体流立即释放。
      const micBtn = stage.querySelector('#record-mic')
      if (micBtn) {
        micBtn.onclick = async () => {
          if (!state.player) {
            if (await openLoginModal()) await loadAll()
            return
          }
          if (phase === 'recording' && mediaRecorder && mediaRecorder.state === 'recording') {
            stopStartedAt = performance.now()
            discardCurrent = false
            mediaRecorder.stop()
            return
          }
          if (!isCoordinate(state.position)) {
            await doLoc()
            if (!stage.isConnected) return
            if (!isCoordinate(state.position)) return
          }
          const check = assessLocation(state.position, task)
          if (!check.withinRadius) {
            showToast(check.status === 'uncertain' ? '尚未获得有效定位精度，请重新定位' : '尚未到达任务地点，请进入打卡范围后再录音')
            return
          }
          if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
            error = '当前浏览器不支持麦克风访问，请使用 HTTPS 地址打开'
            errorArea = 'voice'
            draw()
            return
          }
          phase = 'preparing'
          error = ''
          draw()
          try {
            mediaStream = await navigator.mediaDevices.getUserMedia({
              audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true }
            })
            if (!stage.isConnected) { mediaStream.getTracks().forEach(track => track.stop()); mediaStream = null; return }
          } catch (_) {
            phase = 'idle'
            error = '麦克风权限未开启，请在浏览器地址栏开启麦克风访问权限'
            errorArea = 'voice'
            draw()
            return
          }

          const candidates = ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4', 'audio/ogg']
          const mime = (window.MediaRecorder && window.MediaRecorder.isTypeSupported)
            ? candidates.find(m => window.MediaRecorder.isTypeSupported(m)) || ''
            : ''
          const chunks = []
          discardCurrent = false
          recordSeconds = 0
          stopStartedAt = 0

          mediaRecorder = mime ? new window.MediaRecorder(mediaStream, { mimeType: mime }) : new window.MediaRecorder(mediaStream)
          mediaRecorder.ondataavailable = e => { if (e.data && e.data.size > 0) chunks.push(e.data) }
          // 停止后释放音轨，区分主动取消和可提交的录音。
          mediaRecorder.onstop = () => {
            if (!stage.isConnected) return
            clearInterval(recordTimer)
            recordTimer = null
            if (mediaStream) {
              mediaStream.getTracks().forEach(t => t.stop())
              mediaStream = null
            }
            if (discardCurrent) {
              phase = 'idle'
              statusText = ''
              draw()
              return
            }
            const blob = new Blob(chunks, { type: mediaRecorder.mimeType || mime || 'audio/webm' })
            if (!blob.size) {
              phase = 'idle'
              error = '录音内容为空，请重新录制'
              errorArea = 'voice'
              draw()
              return
            }
            const ext = (blob.type || '').includes('mp4') ? 'm4a' : (blob.type || '').includes('ogg') ? 'ogg' : 'webm'
            submitBlob({
              blob,
              filename: `speech.${ext}`,
              version: task.version,
              requestId: `web_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`,
              startedAt: stopStartedAt || performance.now()
            })
          }

          mediaRecorder.start(200)
          phase = 'recording'
          statusText = '正在录音'
          draw()
          recordTimer = setInterval(() => {
            recordSeconds += 1
            const clockEl = stage.querySelector('#td-rec-clock')
            if (clockEl) clockEl.textContent = `${formatClock(recordSeconds)} / ${formatClock(maxSeconds)}`
            if (recordSeconds >= maxSeconds && mediaRecorder && mediaRecorder.state === 'recording') {
              stopStartedAt = performance.now()
              mediaRecorder.stop()
            }
          }, 1000)
        }
      }
    }

    // 刷新详情、记录与发布者可见的接收名单，并废弃旧读取结果。
    const loadAll = async () => {
      if (!stage.isConnected) return
      const request = ++detailRequestId
      recordsRequestId += 1
      recordsError = ''
      recordsLoading = false
      loading = true
      managing = false
      error = ''
      draw()
      try {
        const result = await apiRequest(`/tasks/${taskId}`)
        if (!stage.isConnected || request !== detailRequestId) return
        resultData = result
        visibleRecords = (resultData.records || []).map(recordView)
        recordsCursor = resultData.next_cursor || null
        recordCount = resultData.visible_record_count ?? visibleRecords.length
        if (state.player && resultData.task.creator_id === state.player.id && resultData.task.visibility === 'directed') {
          const ar = await apiRequest(`/tasks/${taskId}/assignments`, { auth: 'required' })
          if (!stage.isConnected || request !== detailRequestId) return
          assignments = ar.assignments || []
        }
      } catch (err) {
        if (!stage.isConnected || request !== detailRequestId) return
        error = err.message
        resultData = null
      } finally {
        if (stage.isConnected && request === detailRequestId) { loading = false; draw() }
      }
      if (stage.isConnected && request === detailRequestId && resultData && taskView(resultData.task).canChallenge && !state.position) {
        locateDevice().then(() => draw()).catch(() => draw())
      }
    }

    await loadAll()
  }

  // ==================== 发布与编辑任务：地点、好友与表单 ====================
  // 提供地图选点、校区附近搜索及最近命名地点补全，返回所选地点。
  function openPlacePickerModal(initialPlace) {
    return new Promise(resolve => {
      const backdrop = document.getElementById('modal-backdrop')
      let lat = initialPlace ? initialPlace.latitude : BIT_CENTER.latitude
      let lon = initialPlace ? initialPlace.longitude : BIT_CENTER.longitude
      let pMap = null
      let pMarker = null
      let closed = false
      let searchRequestId = 0

      backdrop.innerHTML = `
        <div class="modal-dialog modal-dialog-wide page" style="min-height:0;margin:0">
          <div class="section-heading">
            <div class="title">选择任务地点</div>
            <button type="button" class="button-link" data-size="mini" id="pm-locate">定位当前位置</button>
          </div>
          <div class="search-controls" style="margin-bottom:8px">
            <div class="search-field">
              <input id="pm-q" maxlength="60" placeholder="优先搜索良乡校区内的建筑或地点">
            </div>
            <button type="button" class="button-soft" data-size="mini" id="pm-search">搜索</button>
          </div>
          <div id="pm-results" style="display:flex;flex-wrap:wrap;gap:6px;margin-bottom:6px"></div>
          <div id="pm-map" class="picker-modal-map"></div>
          <div class="meta" id="pm-coords" style="margin-bottom:10px">点击地图或拖动图钉选点：${lat.toFixed(6)}, ${lon.toFixed(6)}</div>
          <div class="field-error" role="alert" id="pm-error" hidden></div>
          <div class="field" style="margin:8px 0">
            <input id="pm-name" class="input" maxlength="100" placeholder="地点名称（选填，留空使用最近的地点名称）" value="${esc(initialPlace ? initialPlace.name : '')}">
          </div>
          <div class="field" style="margin:8px 0 14px">
            <input id="pm-addr" class="input" maxlength="300" placeholder="详细地址（选填）" value="${esc(initialPlace ? initialPlace.address : '')}">
          </div>
          <div class="row" style="justify-content:flex-end;margin-top:8px">
            <button type="button" data-size="mini" id="pm-cancel">取消</button>
            <button type="button" class="button-primary" data-size="mini" id="pm-ok">完成选点</button>
          </div>
        </div>
      `
      backdrop.hidden = false

      const finish = val => {
        closed = true
        if (pMap) pMap.destroy()
        closeModal()
        resolve(val)
      }

      // 移动选点时清空旧名称和地址，避免文字与新坐标错配。
      const updatePin = (newLat, newLon, pan = false) => {
        setInlineError(backdrop, '#pm-error', '')
        lat = newLat
        lon = newLon
        backdrop.querySelector('#pm-name').value = ''
        backdrop.querySelector('#pm-addr').value = ''
        backdrop.querySelector('#pm-coords').textContent = `点击地图或拖动图钉选点：${lat.toFixed(6)}, ${lon.toFixed(6)}`
        if (pMarker) pMarker.setPosition([lon, lat])
        if (pan && pMap) pMap.setZoomAndCenter(17, [lon, lat])
      }

      if (window.AMap) {
        pMap = createMap('pm-map', lat, lon, 16)
        pMarker = addMapMarker(pMap, lat, lon, true, { draggable: true })
        pMap.on('click', e => updatePin(e.lnglat.getLat(), e.lnglat.getLng()))
        pMarker.on('dragend', () => {
          const ll = pMarker.getPosition()
          updatePin(ll.getLat(), ll.getLng())
        })
      }

      backdrop.querySelector('#pm-locate').onclick = async () => {
        try {
          const pos = await locateDevice()
          updatePin(pos.latitude, pos.longitude, true)
        } catch (err) { if (!closed) setInlineError(backdrop, '#pm-error', err.message) }
      }

      // 优先搜索良乡校区周边，按结果扩大范围，忽略清空或关闭后的查询。
      const runSearch = async () => {
        const request = ++searchRequestId
        const q = backdrop.querySelector('#pm-q').value.trim()
        const box = backdrop.querySelector('#pm-results')
        if (!q) return
        box.innerHTML = '<span class="meta">正在搜索...</span>'
        try {
          const arr = await new Promise((resolve, reject) => {
            window.AMap.plugin('AMap.PlaceSearch', () => {
              const search = new window.AMap.PlaceSearch({ pageSize: 5, city: '北京', citylimit: true, sortrule: 'distance' })
              const receive = (status, result) => {
                if (status === 'complete') resolve(result.poiList.pois)
                else if (status === 'no_data') resolve([])
                else reject(new Error('地点搜索失败'))
              }
              search.searchNearBy(q, [BIT_CENTER.longitude, BIT_CENTER.latitude], 2000, (status, result) => {
                if (status === 'no_data') search.search(q, receive)
                else receive(status, result)
              })
            })
          })
          if (closed || request !== searchRequestId || backdrop.querySelector('#pm-q').value.trim() !== q) return
          if (!Array.isArray(arr) || !arr.length) {
            box.innerHTML = '<span class="meta">未搜到结果，请直接点击地图选点</span>'
            return
          }
          box.innerHTML = arr.map((it, i) => `<button type="button" class="button-soft" data-size="mini" data-idx="${i}">${esc((it.name || '').slice(0, 20))}</button>`).join('')
          box.querySelectorAll('[data-idx]').forEach(b => {
            b.onclick = () => {
              const item = arr[Number(b.dataset.idx)]
              updatePin(item.location.getLat(), item.location.getLng(), true)
              const nEl = backdrop.querySelector('#pm-name')
              const aEl = backdrop.querySelector('#pm-addr')
              nEl.value = (item.name || '').slice(0, 100)
              aEl.value = (typeof item.address === 'string' ? item.address : '').slice(0, 300)
              box.innerHTML = ''
            }
          })
        } catch (_) {
          if (closed || request !== searchRequestId || backdrop.querySelector('#pm-q').value.trim() !== q) return
          box.innerHTML = '<span class="meta">搜索暂不可用，可直接点击地图选点</span>'
        }
      }
      bindSearchClear(backdrop, '#pm-q', () => { searchRequestId += 1; backdrop.querySelector('#pm-results').innerHTML = '' })
      backdrop.querySelector('#pm-search').onclick = runSearch
      backdrop.querySelector('#pm-q').onkeydown = e => { if (e.key === 'Enter') { e.preventDefault(); runSearch() } }

      backdrop.querySelector('#pm-cancel').onclick = () => finish(null)
      // 名称留空时补全最近命名地点，保持用户选定的坐标。
      backdrop.querySelector('#pm-ok').onclick = async () => {
        setInlineError(backdrop, '#pm-error', '')
        const button = backdrop.querySelector('#pm-ok')
        if (button.disabled) return
        const selectedLat = lat
        const selectedLon = lon
        let name = backdrop.querySelector('#pm-name').value.trim()
        let address = backdrop.querySelector('#pm-addr').value.trim()
        if (!name) {
          button.disabled = true
          button.textContent = '正在获取地点名称'
          try {
            const regeocode = await new Promise((resolve, reject) => {
              window.AMap.plugin('AMap.Geocoder', () => {
                const geocoder = new window.AMap.Geocoder({ extensions: 'all' })
                geocoder.getAddress([selectedLon, selectedLat], (status, result) => {
                  if (status === 'complete' && result.regeocode) resolve(result.regeocode)
                  else reject(new Error('地点名称获取失败，请重试'))
                })
              })
            })
            if (closed) return
            if (lat !== selectedLat || lon !== selectedLon) {
              setInlineError(backdrop, '#pm-error', '选点已改变，请重新确认')
              return
            }
            const nearest = (regeocode.pois || [])
              .filter(poi => poi.name && poi.name.trim())
              .sort((a, b) => Number(a.distance) - Number(b.distance))[0]
            if (!nearest) {
              setInlineError(backdrop, '#pm-error', '附近未找到有名称的地点，请移动选点或填写名称')
              focusFormError(backdrop, '#pm-name')
              return
            }
            name = backdrop.querySelector('#pm-name').value.trim() || nearest.name.trim().slice(0, 100)
            address = backdrop.querySelector('#pm-addr').value.trim() || (typeof nearest.address === 'string' ? nearest.address : '').slice(0, 300)
          } catch (err) {
            if (!closed) setInlineError(backdrop, '#pm-error', err.message)
            return
          } finally {
            if (!closed) {
              button.disabled = false
              button.textContent = '完成选点'
            }
          }
        }
        finish({ latitude: selectedLat, longitude: selectedLon, name, address })
      }
    })
  }

  // 搜索并选择接收好友，原地更新勾选状态以保留滚动位置。
  function openRecipientsModal(friends, currentSelected) {
    return new Promise(resolve => {
      const backdrop = document.getElementById('modal-backdrop')
      const sortedFriends = sortPeopleByName(friends)
      const selectedIds = new Set(currentSelected.map(r => r.id))
      let kw = ''

      // 搜索决定可见列表，已选集合独立保存以保留筛选范围外的选择。
      const render = () => {
        const list = kw ? sortedFriends.filter(f => f.nickname.toLowerCase().includes(kw.toLowerCase())) : sortedFriends
        const allChecked = list.length > 0 && list.every(f => selectedIds.has(f.id))
        backdrop.innerHTML = `
          <div class="modal-dialog page" style="min-height:0;margin:0">
            <div class="section-heading">
              <div class="title">选择接收好友</div>
              <button type="button" class="button-link" data-size="mini" id="rc-close">关闭</button>
            </div>
            <div class="search-field" style="margin-bottom:10px">
              <input id="rc-search" maxlength="20" placeholder="搜索好友昵称" value="${esc(kw)}">
            </div>
            <div class="row" style="margin-bottom:8px">
              <span class="meta" id="rc-selected-count">已选 ${selectedIds.size} 人</span>
              ${list.length ? `<button type="button" class="button-link" data-size="mini" id="rc-all">${allChecked ? '取消全选' : '全选'}</button>` : ''}
            </div>
            <div class="section" style="max-height:46vh;overflow-y:auto;padding:4px 12px">
              ${list.length ? list.map(f => `
                <label class="friend-row" style="cursor:pointer">
                  <input type="checkbox" value="${f.id}" ${selectedIds.has(f.id) ? 'checked' : ''} style="width:18px;height:18px;accent-color:var(--brand)">
                  <span class="friend-name">${esc(f.nickname)}</span>
                  <span class="badge active" data-recipient-selected ${selectedIds.has(f.id) ? '' : 'hidden'}>已选</span>
                </label>
              `).join('') : '<div class="hint">暂无匹配好友</div>'}
            </div>
            <button type="button" class="button-primary" style="width:100%" id="rc-confirm">确定 · ${selectedIds.size} 人</button>
          </div>
        `
        backdrop.hidden = false
        backdrop.querySelector('#rc-close').onclick = () => { closeModal(); resolve(null) }
        const search = backdrop.querySelector('#rc-search')
        let composing = false
        let searchTimer = null
        const searchFriends = () => {
          clearTimeout(searchTimer)
          searchTimer = setTimeout(() => {
            if (composing || backdrop.querySelector('#rc-search') !== search) return
            kw = search.value
            const start = search.selectionStart
            const end = search.selectionEnd
            render()
            const next = backdrop.querySelector('#rc-search')
            next.focus()
            next.setSelectionRange(start, end)
          }, 0)
        }
        search.oncompositionstart = () => { composing = true; clearTimeout(searchTimer) }
        search.oncompositionend = () => { composing = false; searchFriends() }
        search.oninput = e => { if (!composing && !e.isComposing) searchFriends() }
        search.onkeydown = e => {
          if (e.key === 'Enter' && !composing && !e.isComposing && e.keyCode !== 229) {
            e.preventDefault()
            searchFriends()
          }
        }
        bindSearchClear(backdrop, '#rc-search', () => { kw = ''; render() })
        const allBtn = backdrop.querySelector('#rc-all')
        // 勾选与全选直接更新节点，避免重建弹窗使列表滚回顶部。
        const updateSelection = () => {
          backdrop.querySelector('#rc-selected-count').textContent = `已选 ${selectedIds.size} 人`
          backdrop.querySelector('#rc-confirm').textContent = `确定 · ${selectedIds.size} 人`
          if (allBtn) allBtn.textContent = list.every(f => selectedIds.has(f.id)) ? '取消全选' : '全选'
          backdrop.querySelectorAll('input[type="checkbox"]').forEach(chk => {
            chk.checked = selectedIds.has(Number(chk.value))
            chk.closest('.friend-row').querySelector('[data-recipient-selected]').hidden = !chk.checked
          })
        }
        if (allBtn) {
          allBtn.onclick = () => {
            if (list.every(f => selectedIds.has(f.id))) list.forEach(f => selectedIds.delete(f.id))
            else list.forEach(f => selectedIds.add(f.id))
            updateSelection()
          }
        }
        backdrop.querySelectorAll('input[type="checkbox"]').forEach(chk => {
          chk.onchange = () => {
            const id = Number(chk.value)
            if (chk.checked) selectedIds.add(id)
            else selectedIds.delete(id)
            updateSelection()
          }
        })
        backdrop.querySelector('#rc-confirm').onclick = () => {
          const chosen = sortedFriends.filter(f => selectedIds.has(f.id)).map(f => ({ id: f.id, nickname: f.nickname }))
          closeModal()
          resolve(chosen)
        }
      }
      render()
    })
  }

  // 共用发布与编辑表单，处理校验、未保存退出确认及提交跳转。
  async function renderCreatePage(stage, editId = null) {
    if (!state.player) {
      if (!await openLoginModal('发布任务前请先登录玩家账号')) {
        if (stage.isConnected) navigate('#/tasks')
        return
      }
    }
    if (!stage.isConnected) return

    let previewMap = null

    const nowPlus = new Date(Date.now() + 3600 * 1000)
    const todayStr = `${nowPlus.getFullYear()}-${String(nowPlus.getMonth() + 1).padStart(2, '0')}-${String(nowPlus.getDate()).padStart(2, '0')}`
    const timeStr = `${String(nowPlus.getHours()).padStart(2, '0')}:${String(nowPlus.getMinutes()).padStart(2, '0')}`

    const data = {
      editing: !!editId,
      loading: !!editId,
      publishing: false,
      title: '',
      place: null,
      spell: '',
      visibility: 'public',
      recipients: [],
      maxSuccessCount: '1',
      allowRepeat: false,
      radius: '10',
      radiusSlider: 10,
      showDeadline: false,
      hasDeadline: false,
      deadlineDate: todayStr,
      deadlineTime: timeStr,
      version: 1,
      error: '',
      fieldErrors: {}
    }

    stage.innerHTML = '<div class="page create-page"><div class="loading">正在加载任务表单</div></div>'
    let allFriends = []
    try {
      const fr = await apiRequest('/friends', { auth: 'required' })
      if (!stage.isConnected) return
      allFriends = fr.friends || []
    } catch (_) {}

    if (!stage.isConnected) return
    if (editId) {
      stage.innerHTML = '<div class="page create-page"><div class="loading">正在加载任务</div></div>'
      try {
        const { task } = await apiRequest(`/tasks/${editId}`, { auth: 'required' })
        if (!stage.isConnected) return
        data.title = taskView(task).title
        data.place = { latitude: task.latitude, longitude: task.longitude, name: task.place_name, address: task.address || '' }
        data.spell = task.spell
        data.visibility = task.visibility || 'public'
        data.maxSuccessCount = String(task.participant_limit || task.max_success_count || 1)
        data.allowRepeat = !!task.allow_repeat
        data.radius = String(task.radius || 10)
        data.radiusSlider = Math.min(100, task.radius || 10)
        data.version = task.version
        if (task.deadline) {
          const dl = new Date(task.deadline)
          data.hasDeadline = true
          data.showDeadline = true
          data.deadlineDate = `${dl.getFullYear()}-${String(dl.getMonth() + 1).padStart(2, '0')}-${String(dl.getDate()).padStart(2, '0')}`
          data.deadlineTime = `${String(dl.getHours()).padStart(2, '0')}:${String(dl.getMinutes()).padStart(2, '0')}`
        }
        if (data.visibility === 'directed') {
          const ar = await apiRequest(`/tasks/${editId}/assignments`, { auth: 'required' })
          if (!stage.isConnected) return
          data.recipients = (ar.assignments || []).map(a => ({ id: a.player_id, nickname: a.nickname }))
        }
        data.loading = false
      } catch (err) {
        if (!stage.isConnected) return
        stage.innerHTML = `<div class="page create-page"><div class="error"><div class="error-title">未能加载任务</div><div class="error-detail">${esc(err.message)}</div></div></div>`
        return
      }
    }

    // 记录初始表单快照，区分默认或已有内容与用户后续修改。
    const formValues = () => JSON.stringify({
      title: data.title.trim(), place: data.place, spell: data.spell.trim(),
      visibility: data.visibility, recipients: data.recipients.map(item => item.id).sort((a, b) => a - b),
      maxSuccessCount: Number(data.maxSuccessCount), allowRepeat: data.allowRepeat, radius: Number(data.radius),
      hasDeadline: data.hasDeadline,
      deadlineDate: data.hasDeadline ? data.deadlineDate : null,
      deadlineTime: data.hasDeadline ? data.deadlineTime : null
    })
    const initialValues = formValues()
    let submitted = false
    const hasUnsavedChanges = () => !submitted && formValues() !== initialValues
    if (!stage.isConnected) return
    // 页内返回与浏览器关闭分别提示未保存内容，提交成功后放行。
    state.beforeLeave = () => !hasUnsavedChanges() || window.confirm(
      `${data.editing ? '退出任务编辑' : '退出发布任务'}？已填写的内容将丢失。`
    )
    const warnBeforeUnload = event => {
      if (hasUnsavedChanges()) {
        event.preventDefault()
        event.returnValue = ''
      }
    }
    window.addEventListener('beforeunload', warnBeforeUnload)
    state.cleanup = () => {
      window.removeEventListener('beforeunload', warnBeforeUnload)
      state.beforeLeave = null
      if (previewMap) { previewMap.destroy(); previewMap = null }
    }

    const getSubmitHint = () => {
      const missing = []
      if (!data.place) missing.push('选择任务地点')
      if (!data.spell.trim()) missing.push('填写打卡咒语')
      if (data.visibility === 'directed' && !data.recipients.length) missing.push('选择接收好友')
      if (!data.radius.trim()) missing.push('填写打卡半径')
      if (data.visibility === 'public' && !data.maxSuccessCount.trim()) missing.push('填写人数上限')
      if (data.hasDeadline && (!data.deadlineDate || !data.deadlineTime)) missing.push('补全截止时间')
      return missing.length ? '请' + missing.join('、') : ''
    }

    const updateSubmitState = () => {
      const hint = getSubmitHint()
      const button = stage.querySelector('#c-submit')
      button.disabled = data.publishing
      button.setAttribute('aria-disabled', String(data.publishing || !!hint))
    }

    // 重绘表单并绑定地点、好友、人数、半径与截止时间交互。
    const draw = () => {
      if (!stage.isConnected) return
      if (previewMap) { previewMap.destroy(); previewMap = null }
      const spellLen = Array.from(data.spell).length
      const submitHint = getSubmitHint()

      stage.innerHTML = `
        <div class="page create-page">
          <div class="section">
            <div class="section-heading"><div class="title">任务标题</div><span class="meta" id="c-title-count">${Array.from(data.title).length} / 20</span></div>
            <input id="c-title" class="input" maxlength="20" value="${esc(data.title)}" placeholder="选填，留空按发布时间自动命名">
          </div>

          <div class="section">
            <div class="section-heading">
              <div class="title">任务地点</div>
            </div>
            ${data.place ? `
              <div class="chosen-place">
                <button type="button" class="button-link" data-size="mini" id="c-choose-place">${esc(data.place.name)} · 更换地点</button>
                ${data.place.address ? `<div class="meta">${esc(data.place.address)}</div>` : ''}
              </div>
              <div id="c-place-map" class="map-preview place-preview"></div>
            ` : '<button type="button" class="button-soft" id="c-choose-place">选择任务地点</button>'}
            ${data.fieldErrors.place ? `<div class="field-error">${esc(data.fieldErrors.place)}</div>` : ''}

          </div>

          <div class="section">
            <div class="section-heading"><div class="title">打卡咒语</div><span class="meta" id="c-spell-count">${spellLen} / 20</span></div>
            <input id="c-spell" class="input" maxlength="20" value="${esc(data.spell)}" placeholder="例如：芝麻开门">
            ${data.fieldErrors.spell ? `<div class="field-error">${esc(data.fieldErrors.spell)}</div>` : ''}
          </div>

          <div class="section recipients-section">
            <div class="section-heading"><div class="title">谁可以参与</div></div>
            <div class="tabs audience-options">
              <div class="audience-option ${data.visibility === 'public' ? 'selected' : ''}" data-vis="public">公开任务</div>
              <div class="audience-option ${data.visibility === 'directed' ? 'selected' : ''}" data-vis="directed">好友定向</div>
            </div>
            ${data.visibility === 'directed' ? `
              <div class="setting-row">
                <div>接收好友 <span class="selection-count">${data.recipients.length} 人</span></div>
                <button type="button" class="button-link" data-size="mini" id="c-choose-friends">选择好友</button>
              </div>
              ${data.recipients.length ? `<div class="recipient-names">${data.recipients.map(r => `<span class="recipient-name">${esc(r.nickname)}</span>`).join('')}</div>` : ''}
              <div class="meta">选中的好友接受任务后即可参与</div>
              ${data.fieldErrors.recipients ? `<div class="field-error">${esc(data.fieldErrors.recipients)}</div>` : ''}
            ` : `
              <div class="setting-row">
                <div>首次打卡人数上限</div>
                <div class="number-field"><input id="c-limit" type="number" inputmode="numeric" min="1" step="1" value="${esc(data.maxSuccessCount)}"><span>人</span></div>
              </div>
              ${data.fieldErrors.maxSuccessCount ? `<div class="field-error">${esc(data.fieldErrors.maxSuccessCount)}</div>` : ''}
            `}
          </div>

          <div class="section rules-section">
            <div class="title">挑战规则</div>
            <div class="setting-row">
              <div><div>允许重复打卡</div><div class="meta">每次成功独立保留记录</div></div>
              <label class="wx-switch"><input id="c-repeat" type="checkbox" ${data.allowRepeat ? 'checked' : ''}><span class="wx-switch-track"></span></label>
            </div>
            <div>
              <div class="setting-row">
                <div>打卡半径</div>
                <div class="number-field"><input id="c-radius" type="number" inputmode="numeric" min="1" step="1" value="${esc(data.radius)}"><span>米</span></div>
              </div>
              <input id="c-slider" class="slider-input" type="range" min="1" max="100" step="1" value="${data.radiusSlider}">
              <div class="slider-labels meta"><span>1 米</span><span>100 米</span></div>
            </div>
            <button type="button" class="disclosure" id="c-dl-toggle">
              <span>截止时间</span>
              <span class="disclosure-value meta">${data.hasDeadline ? `${esc(data.deadlineDate)} ${esc(data.deadlineTime)}` : '不限'} <span class="chevron ${data.showDeadline ? 'chevron-expanded' : ''}">›</span></span>
            </button>
            ${data.showDeadline ? `
              <div class="expanded-rules">
                <div class="setting-row">
                  <div>设置截止时间</div>
                  <label class="wx-switch"><input id="c-has-dl" type="checkbox" ${data.hasDeadline ? 'checked' : ''}><span class="wx-switch-track"></span></label>
                </div>
                ${data.hasDeadline ? `
                  <div class="deadline-pickers">
                    <input id="c-dl-date" type="date" value="${esc(data.deadlineDate)}">
                    <input id="c-dl-time" type="time" value="${esc(data.deadlineTime)}">
                  </div>
                ` : ''}
                ${data.fieldErrors.deadline ? `<div class="field-error">${esc(data.fieldErrors.deadline)}</div>` : ''}
              </div>
            ` : ''}
          </div>

          ${data.error ? `
            <div class="error" id="c-error" role="alert">
              <div class="error-title">${data.editing ? '未能完成任务编辑' : '未能完成任务发布'}</div>
              <div class="error-detail">${esc(data.error)}</div>
            </div>
          ` : ''}

          <div class="submit-bar">
            <div class="submit-bar-inner">
              <button type="button" class="button-primary" id="c-submit" aria-disabled="${data.publishing || !!submitHint}" ${data.publishing ? 'disabled' : ''}>
                ${data.publishing ? (data.editing ? '正在保存' : '正在发布') : data.editing ? '保存修改' : data.visibility === 'directed' ? '发布定向任务' : '发布公开任务'}
              </button>
            </div>
          </div>
        </div>
      `

      const pMapEl = stage.querySelector('#c-place-map')
      if (pMapEl && data.place && window.AMap) {
        previewMap = createMap(pMapEl, data.place.latitude, data.place.longitude, 17, false)
        addMapMarker(previewMap, data.place.latitude, data.place.longitude)
        pMapEl.onclick = async () => {
          const chosen = await openPlacePickerModal(data.place)
          if (!stage.isConnected) return
          if (chosen) { data.place = chosen; data.fieldErrors = {}; draw() }
        }
      }

      stage.querySelector('#c-title').oninput = e => {
        data.title = e.target.value
        stage.querySelector('#c-title-count').textContent = `${Array.from(data.title).length} / 20`
      }
      stage.querySelector('#c-spell').oninput = e => {
        data.spell = e.target.value
        stage.querySelector('#c-spell-count').textContent = `${Array.from(data.spell).length} / 20`
        updateSubmitState()
      }
      stage.querySelector('#c-choose-place').onclick = async () => {
        const chosen = await openPlacePickerModal(data.place)
        if (!stage.isConnected) return
        if (chosen) { data.place = chosen; data.fieldErrors = {}; draw() }
      }
      stage.querySelectorAll('[data-vis]').forEach(el => {
        el.onclick = () => {
          if (data.editing) return
          data.visibility = el.dataset.vis
          data.fieldErrors = {}
          draw()
        }
      })
      const chooseFriends = stage.querySelector('#c-choose-friends')
      if (chooseFriends) {
        chooseFriends.onclick = async () => {
          const picked = await openRecipientsModal(allFriends, data.recipients)
          if (!stage.isConnected) return
          if (picked) { data.recipients = picked; draw() }
        }
      }
      const limitEl = stage.querySelector('#c-limit')
      if (limitEl) limitEl.oninput = e => { data.maxSuccessCount = e.target.value; updateSubmitState() }

      stage.querySelector('#c-repeat').onchange = e => { data.allowRepeat = e.target.checked }
      const radInput = stage.querySelector('#c-radius')
      const radSlider = stage.querySelector('#c-slider')
      radInput.oninput = e => {
        data.radius = e.target.value
        updateSubmitState()
        data.radiusSlider = Math.max(1, Math.min(100, Number(data.radius) || 10))
        radSlider.value = String(data.radiusSlider)
      }
      radSlider.oninput = e => {
        data.radiusSlider = Number(e.target.value)
        data.radius = String(data.radiusSlider)
        radInput.value = data.radius
        updateSubmitState()
      }
      stage.querySelector('#c-dl-toggle').onclick = () => { data.showDeadline = !data.showDeadline; draw() }
      const hasDl = stage.querySelector('#c-has-dl')
      if (hasDl) hasDl.onchange = e => { data.hasDeadline = e.target.checked; draw() }
      const dlDate = stage.querySelector('#c-dl-date')
      if (dlDate) dlDate.onchange = e => { data.deadlineDate = e.target.value; updateSubmitState() }
      const dlTime = stage.querySelector('#c-dl-time')
      if (dlTime) dlTime.onchange = e => { data.deadlineTime = e.target.value; updateSubmitState() }

      // 校验必填项和数值范围，定位错误字段后提交创建或编辑接口。
      stage.querySelector('#c-submit').onclick = async () => {
        if (data.publishing) return
        const hint = getSubmitHint()
        if (hint) {
          showToast(hint)
          const target = !data.place ? '#c-choose-place' : !data.spell.trim() ? '#c-spell' : data.visibility === 'directed' && !data.recipients.length ? '#c-choose-friends' : !data.radius.trim() ? '#c-radius' : data.visibility === 'public' && !data.maxSuccessCount.trim() ? '#c-limit' : '#c-dl-toggle'
          focusFormError(stage, target)
          return
        }
        if (Array.from(data.title.trim()).length > 20) { data.error = '任务标题最多20个字符'; draw(); focusFormError(stage, '#c-title'); return }
        data.error = ''
        data.fieldErrors = {}
        const spell = data.spell.trim()
        if (!data.place) { data.fieldErrors.place = '请选择任务地点'; draw(); focusFormError(stage, '#c-choose-place'); return }
        if (!spell || !/[A-Za-z0-9\u4e00-\u9fff]/.test(spell)) { data.fieldErrors.spell = '咒语需要包含可朗读的文字'; draw(); focusFormError(stage, '#c-spell'); return }
        // 对完整输入校验正整数，避免小数或指数写法被截断后提交。
        const radiusNum = Number(data.radius)
        if (!/^\d+$/.test(data.radius.trim()) || !Number.isSafeInteger(radiusNum) || radiusNum < 1) { data.error = '打卡半径须为正整数'; draw(); focusFormError(stage, '#c-radius'); return }

        let limitNum = 1
        let recipientIds = []
        if (data.visibility === 'directed') {
          recipientIds = data.recipients.map(r => r.id)
          if (!recipientIds.length) { data.fieldErrors.recipients = '请至少选择一位接收好友'; draw(); focusFormError(stage, '#c-choose-friends'); return }
          limitNum = recipientIds.length
        } else {
          limitNum = Number(data.maxSuccessCount)
          if (!/^\d+$/.test(data.maxSuccessCount.trim()) || !Number.isSafeInteger(limitNum) || limitNum < 1) { data.fieldErrors.maxSuccessCount = '首次打卡人数上限须为正整数'; draw(); focusFormError(stage, '#c-limit'); return }
        }

        let deadline = null
        if (data.hasDeadline) {
          const dt = new Date(`${data.deadlineDate}T${data.deadlineTime}`)
          if (Number.isNaN(dt.getTime()) || dt.getTime() <= Date.now()) {
            data.fieldErrors.deadline = '请选择未来的截止时间'
            data.showDeadline = true
            draw()
            focusFormError(stage, '#c-dl-date')
            return
          }
          deadline = dt.toISOString()
        }

        data.publishing = true
        draw()
        try {
          const body = {
            title: data.title.trim(),
            place_name: data.place.name,
            address: data.place.address,
            latitude: data.place.latitude,
            longitude: data.place.longitude,
            spell,
            radius: radiusNum,
            participant_limit: limitNum,
            max_success_count: limitNum,
            visibility: data.visibility,
            allow_repeat: data.allowRepeat,
            recipient_ids: recipientIds,
            deadline,
            ...(data.editing ? { version: data.version } : {})
          }
          const saved = await apiRequest(data.editing ? `/tasks/${editId}` : '/tasks', {
            method: data.editing ? 'PATCH' : 'POST',
            data: body,
            auth: 'required'
          })
          if (!stage.isConnected) return
          submitted = true
          showToast(data.editing ? '已保存' : '已发布')
          navigate(`#/task/${saved.id}`)
        } catch (err) {
          data.error = err.message
          data.publishing = false
          draw()
          focusFormError(stage, '#c-error')
        }
      }
    }

    draw()
  }

  // ==================== 个人资料：主页、编辑与设置入口 ====================
  // 展示个人资料、任务统计、最近记录和常用入口。
  async function renderProfilePage(stage) {
    if (!state.player) {
      stage.innerHTML = `
        <div class="page profile-page">
          <div class="section profile-identity" style="text-align:center;padding:24px 16px">
            <div class="avatar publisher-placeholder" style="margin:0 auto 10px">BIT</div>
            <div class="title">登录后同步个人资料与打卡记录</div>
            <div class="meta" style="margin-bottom:14px">支持手机、电脑、平板多端同号登录</div>
            <button type="button" class="button-primary" id="p-login">登录 / 创建账号</button>
          </div>
        </div>
      `
      stage.querySelector('#p-login').onclick = async () => { if (await openLoginModal() && stage.isConnected) renderProfilePage(stage) }
      return
    }

    stage.innerHTML = '<div class="page profile-page"><div class="loading">正在读取玩家信息</div></div>'
    try {
      const player = await apiRequest('/me', { auth: 'required' })
      if (!stage.isConnected) return
      saveStoredPlayer({ ...state.player, nickname: player.nickname, signature: player.signature || '', published_count: player.published_count, completed_task_count: player.completed_task_count, checkin_count: player.checkin_count, avatar_url: player.avatar_url || '', is_admin: !!player.is_admin, name_color: player.name_color || '' })
      const records = (player.records || []).slice(0, 2).map(recordView)
      stage.innerHTML = `
        <div class="page profile-page">
          <div class="section profile-identity">
            <div class="profile-heading">
              ${avatarHtml(player.avatar_url || '', 'avatar')}
              <div class="profile-name">
                <div class="title">${playerNameHtml(player)}</div>
                <div class="meta">ID：${player.id}</div>
                ${player.signature ? `<div class="meta profile-signature">${esc(player.signature)}</div>` : ''}
              </div>
              <button type="button" class="button-outline" data-size="mini" id="p-edit"><span aria-hidden="true">✎</span> 编辑资料</button>
            </div>
            <div class="profile-counts">
              <button type="button" class="profile-count" id="p-pub"><div class="count-value">${player.published_count}</div><div class="meta">发布任务</div></button>
              <button type="button" class="profile-count" id="p-comp"><div class="count-value">${player.completed_task_count}</div><div class="meta">完成任务</div></button>
              <button type="button" class="profile-count" id="p-chk"><div class="count-value">${player.checkin_count}</div><div class="meta">打卡次数</div></button>
            </div>
          </div>

          <div class="section profile-navigation">
            <button type="button" class="navigation-row" id="p-friends">
              <span class="navigation-label"><img class="pin-icon" src="/assets/tabbar/profile-selected.png" alt="">我的好友${state.incomingFriendsCount ? `<span class="badge pending">${state.incomingFriendsCount}</span>` : ''}</span>
              <span class="chevron">›</span>
            </button>
            <button type="button" class="navigation-row" id="p-rankings">
              <span class="navigation-label"><span class="rank-icon"><span></span><span></span><span></span></span>打卡排行</span>
              <span class="chevron">›</span>
            </button>
            <button type="button" class="navigation-row" id="p-settings">
              <span class="navigation-label"><span class="settings-icon">⚙</span>设置</span>
              <span class="chevron">›</span>
            </button>
          </div>

          <div class="section history-section">
            <div class="section-heading history-section-heading">
              <div class="title">我的打卡记录</div>
              <span class="meta">共 ${player.checkin_count} 次打卡</span>
            </div>
            ${!records.length ? '<div class="empty"><div class="title">暂无打卡记录</div></div>' : records.map(item => `
              <div class="record history-link" data-tid="${item.task_id}">
                <img class="pin-icon" src="/assets/tabbar/map-selected.png" alt="">
                <div class="history-main">
                  <div class="history-heading">
                    <div class="history-title">${esc(item.place_name)}</div>
                    ${item.ordinal > 1 ? `<span class="badge info">本任务第 ${item.ordinal} 次</span>` : ''}
                  </div>
                  <div class="meta history-place">咒语：${esc(item.spell)}</div>
                  <div class="meta">${esc(item.timeText)}</div>
                </div>
                <span class="chevron">›</span>
              </div>
            `).join('')}
            <button type="button" class="button-link history-all" id="p-all-rec">查看全部记录<span class="chevron">›</span></button>
          </div>
        </div>
      `
      stage.querySelector('#p-edit').onclick = () => navigate('#/profile-edit')
      stage.querySelector('#p-pub').onclick = () => navigate('#/me-list/published')
      stage.querySelector('#p-comp').onclick = () => navigate('#/me-list/completed')
      stage.querySelector('#p-chk').onclick = () => navigate('#/me-list/records')
      stage.querySelector('#p-all-rec').onclick = () => navigate('#/me-list/records')
      stage.querySelector('#p-friends').onclick = () => navigate('#/friends')
      stage.querySelector('#p-rankings').onclick = () => navigate('#/rankings')
      stage.querySelector('#p-settings').onclick = () => navigate('#/settings')
      stage.querySelectorAll('[data-tid]').forEach(el => {
        el.onclick = () => navigate('#/task/' + el.dataset.tid)
      })
    } catch (err) {
      if (!stage.isConnected) return
      stage.innerHTML = `<div class="page profile-page"><div class="error"><div class="error-title">未能读取个人资料</div><div class="error-detail">${esc(err.message)}</div></div></div>`
    }
  }

  // 解码并居中裁剪头像，完成后释放临时图片 URL。
  function cropAvatarFile(file) {
    return new Promise((resolve, reject) => {
      const url = URL.createObjectURL(file)
      const img = new Image()
      img.onload = () => {
        URL.revokeObjectURL(url)
        const side = Math.min(img.naturalWidth, img.naturalHeight)
        const out = Math.min(640, side)
        const canvas = document.createElement('canvas')
        canvas.width = out
        canvas.height = out
        canvas.getContext('2d').drawImage(img, (img.naturalWidth - side) / 2, (img.naturalHeight - side) / 2, side, side, 0, 0, out, out)
        canvas.toBlob(b => (b ? resolve(b) : reject(new Error('头像处理失败'))), 'image/jpeg', 0.88)
      }
      img.onerror = () => { URL.revokeObjectURL(url); reject(new Error('请选择有效的 JPG、PNG 或 WebP 图片')) }
      img.src = url
    })
  }

  // 编辑头像、用户名和签名，为管理员提供色板与页内选色。
  async function renderProfileEditPage(stage) {
    stage.innerHTML = '<div class="page profile-edit-page"><div class="loading">正在读取个人资料</div></div>'
    try {
      const player = await apiRequest('/me', { auth: 'required' })
      if (!stage.isConnected) return
      let nameColor = player.name_color || ''
      const nameColors = [['#096448', '绿色'], ['#246197', '蓝色'], ['#875015', '棕色'], ['#a73631', '红色'], ['#7356a6', '紫色'], ['#148078', '青色'], ['#b54874', '玫红色']]
      stage.innerHTML = `
        <div class="page profile-edit-page">
          <div id="pe-err" class="error" hidden><div class="error-title">保存未完成</div><div class="error-detail" id="pe-err-msg"></div></div>
          <div class="section">
            <label class="avatar-row">
              <span class="field-label">头像（点击更换）</span>
              <span id="pe-avatar-box">${avatarHtml(player.avatar_url || '', 'editor-avatar')}</span>
              <input id="pe-file" type="file" accept="image/jpeg,image/png,image/webp" hidden>
            </label>
            <div class="profile-id"><span class="field-label">ID</span><span class="meta">${player.id}</span></div>
            <div class="field" style="margin-bottom:0">
              <label for="pe-nick" class="field-label" style="display:block;margin-bottom:8px">${player.username ? '用户名' : '昵称'}</label>
              <input id="pe-nick" class="input" minlength="${player.username ? 2 : 1}" maxlength="20" value="${esc(player.username || player.nickname)}" placeholder="${player.username ? '填写用户名' : '填写昵称'}">
              ${player.username ? '<div class="meta" style="margin-top:6px">修改后请使用新用户名登录</div>' : ''}
            </div>
            <div class="field" style="margin-bottom:0">
              <div class="section-heading"><label for="pe-signature" class="field-label">个性签名</label><span class="meta" id="pe-signature-count">${Array.from(player.signature || '').length} / 50</span></div>
              <input id="pe-signature" class="input" maxlength="50" value="${esc(player.signature || '')}" placeholder="选填，介绍一下自己">
            </div>
            ${player.is_admin && player.username ? `
              <div class="field profile-color-settings" data-color-controls style="margin-bottom:0">
                <div class="section-heading profile-color-heading"><span class="field-label">用户名颜色</span><span class="badge admin-badge">管理员</span></div>
                <div class="profile-color-preview">
                  ${avatarHtml(player.avatar_url || '', 'friend-avatar')}
                  <div class="profile-color-preview-text"><div id="pe-color-preview">${esc(player.username)}</div></div>
                </div>
                <div class="profile-color-palette" role="group" aria-label="选择用户名颜色">
                  <button type="button" class="profile-color-default" data-name-color="" aria-pressed="false">默认</button>
                  ${nameColors.map(([color, label]) => `<button type="button" class="profile-color-swatch" data-name-color="${color}" style="--swatch:${color}" aria-label="${label}" aria-pressed="false"><span aria-hidden="true">✓</span></button>`).join('')}
                </div>
                <button type="button" class="profile-custom-color" id="pe-custom-color-toggle" aria-expanded="false" aria-controls="pe-color-panel">
                  <span class="profile-custom-color-label"><span class="profile-custom-color-dot" id="pe-custom-color-dot"></span>自定义颜色</span>
                  <span class="profile-color-disclosure"><span class="meta" id="pe-custom-color-state">展开选色</span><span class="query-chevron" aria-hidden="true"></span></span>
                </button>
                <div class="profile-color-panel" id="pe-color-panel" hidden>
                  <div class="profile-color-plane" id="pe-color-plane" tabindex="0" aria-label="选择颜色深浅，方向键微调"><span id="pe-color-cursor"></span></div>
                  <label class="profile-hue-label" for="pe-color-hue">色相</label>
                  <input type="range" id="pe-color-hue" class="profile-color-hue" min="0" max="360" step="1" aria-label="色相">
                  <div class="profile-color-value"><label for="pe-name-color">颜色值</label><input id="pe-name-color" maxlength="7" value="${esc(player.name_color || '#096448')}" autocomplete="off" autocapitalize="off" spellcheck="false" aria-label="十六进制颜色值"></div>
                </div>
              </div>
            ` : ''}
          </div>
          <button type="button" class="button-primary save-profile" id="pe-save">保存资料</button>
        </div>
      `
      const showErr = (msg, target = '#pe-err') => {
        stage.querySelector('#pe-err-msg').textContent = msg
        stage.querySelector('#pe-err').hidden = false
        focusFormError(stage, target)
      }
      stage.querySelector('#pe-file').onchange = async e => {
        const f = e.target.files && e.target.files[0]
        if (!f) return
        stage.querySelector('#pe-err').hidden = true
        try {
          const blob = await cropAvatarFile(f)
          if (!stage.isConnected) return
          const fd = new FormData()
          fd.append('file', blob, 'avatar.jpg')
          const up = await apiRequest('/me/avatar', { method: 'POST', formData: fd, auth: 'required' })
          if (!stage.isConnected) return
          saveStoredPlayer({ ...state.player, avatar_url: up.avatar_url })
          stage.querySelector('#pe-avatar-box').innerHTML = avatarHtml(up.avatar_url, 'editor-avatar')
          showToast('头像已更新')
        } catch (err) { showErr(err.message) }
      }
      // 预设色板、触摸色盘、色相和颜色值共享同一预览状态。
      const colorInput = stage.querySelector('#pe-name-color')
      if (colorInput) {
        const plane = stage.querySelector('#pe-color-plane')
        const hue = stage.querySelector('#pe-color-hue')
        const panel = stage.querySelector('#pe-color-panel')
        const toggle = stage.querySelector('#pe-custom-color-toggle')
        const toHsv = hex => {
          const rgb = hex.match(/[a-f0-9]{2}/gi).map(x => parseInt(x, 16) / 255)
          const [r, g, b] = rgb, v = Math.max(...rgb), min = Math.min(...rgb), d = v - min
          let h = !d ? 0 : v === r ? (g - b) / d : v === g ? (b - r) / d + 2 : (r - g) / d + 4
          return { h: (h * 60 + 360) % 360, s: v ? d / v : 0, v }
        }
        const toHex = ({ h, s, v }) => {
          const f = n => { const k = (n + h / 60) % 6; return Math.round(255 * (v - v * s * Math.max(0, Math.min(k, 4 - k, 1)))).toString(16).padStart(2, '0') }
          return '#' + f(5) + f(3) + f(1)
        }
        let hsv = toHsv(nameColor || '#096448')
        const updatePreview = () => {
          const preview = stage.querySelector('#pe-color-preview')
          preview.style.color = nameColor
          preview.textContent = stage.querySelector('#pe-nick').value || player.username
          stage.querySelectorAll('[data-name-color]').forEach(button => {
            button.setAttribute('aria-pressed', String(button.dataset.nameColor === nameColor.toLowerCase()))
          })
          const custom = !!nameColor && !nameColors.some(([color]) => color === nameColor.toLowerCase())
          toggle.classList.toggle('selected', custom)
          stage.querySelector('#pe-custom-color-dot').style.background = toHex(hsv)
          stage.querySelector('#pe-custom-color-state').textContent = panel.hidden ? '展开选色' : '收起选色'
          colorInput.value = toHex(hsv)
          colorInput.setAttribute('aria-invalid', 'false')
          hue.value = String(Math.round(hsv.h))
          plane.style.backgroundColor = `hsl(${hsv.h} 100% 50%)`
          const cursor = stage.querySelector('#pe-color-cursor')
          cursor.style.left = `${hsv.s * 100}%`
          cursor.style.top = `${(1 - hsv.v) * 100}%`
        }
        const selectHsv = () => { nameColor = toHex(hsv); updatePreview() }
        toggle.onclick = () => {
          panel.hidden = !panel.hidden
          toggle.setAttribute('aria-expanded', String(!panel.hidden))
          updatePreview()
        }
        stage.querySelectorAll('[data-name-color]').forEach(button => {
          button.onclick = () => {
            nameColor = button.dataset.nameColor
            if (nameColor) hsv = toHsv(nameColor)
            updatePreview()
          }
        })
        const pickPoint = e => {
          const rect = plane.getBoundingClientRect()
          hsv.s = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width))
          hsv.v = 1 - Math.max(0, Math.min(1, (e.clientY - rect.top) / rect.height))
          selectHsv()
        }
        let dragging = null
        plane.onpointerdown = e => {
          if (e.isPrimary === false || e.button > 0) return
          e.preventDefault()
          dragging = e.pointerId
          plane.setPointerCapture(e.pointerId)
          pickPoint(e)
        }
        plane.onpointermove = e => { if (e.pointerId === dragging) pickPoint(e) }
        plane.onpointerup = plane.onpointercancel = plane.onlostpointercapture = () => { dragging = null }
        plane.onkeydown = e => {
          if (!['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(e.key)) return
          e.preventDefault()
          if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') hsv.s = Math.max(0, Math.min(1, hsv.s + (e.key === 'ArrowRight' ? .01 : -.01)))
          else hsv.v = Math.max(0, Math.min(1, hsv.v + (e.key === 'ArrowUp' ? .01 : -.01)))
          selectHsv()
        }
        hue.oninput = () => { hsv.h = Number(hue.value); selectHsv() }
        colorInput.oninput = () => {
          if (!/^#[0-9a-f]{6}$/i.test(colorInput.value)) { colorInput.setAttribute('aria-invalid', 'true'); return }
          nameColor = colorInput.value.toLowerCase()
          hsv = toHsv(nameColor)
          updatePreview()
        }
        colorInput.onblur = updatePreview
        stage.querySelector('#pe-nick').oninput = updatePreview
        updatePreview()
      }
      stage.querySelector('#pe-signature').oninput = e => {
        stage.querySelector('#pe-signature-count').textContent = `${Array.from(e.target.value).length} / 50`
      }
      // 保存用户名、签名与管理员颜色，并同步本机展示缓存。
      stage.querySelector('#pe-save').onclick = async () => {
        const nickname = stage.querySelector('#pe-nick').value.trim()
        const signature = stage.querySelector('#pe-signature').value.trim()
        if (Array.from(signature).length > 50) { showErr('个性签名最多50个字符', '#pe-signature'); return }
        if (!nickname) { showErr(player.username ? '用户名不能为空' : '昵称不能为空', '#pe-nick'); return }
        if (player.username && (nickname.length < 2 || nickname.length > 20)) { showErr('用户名需为 2 至 20 个字符', '#pe-nick'); return }
        stage.querySelector('#pe-err').hidden = true
        try {
          const res = await apiRequest(player.username ? '/web/profile' : '/me', { method: 'PATCH', data: { ...(player.username ? { username: nickname } : { nickname }), signature, ...(colorInput ? { name_color: nameColor } : {}) } })
          if (!stage.isConnected) return
          saveStoredPlayer({ ...state.player, nickname: res.nickname, signature: res.signature, is_admin: !!res.is_admin, name_color: res.name_color || '', ...(res.username ? { username: res.username } : {}) })
          showToast('资料已保存')
          history.back()
        } catch (err) { showErr(err.message) }
      }
    } catch (err) {
      if (!stage.isConnected) return
      stage.innerHTML = `<div class="page profile-edit-page"><div class="error"><div class="error-title">未能读取个人资料</div><div class="error-detail">${esc(err.message)}</div></div></div>`
    }
  }

  // 展示账号、权限、帮助、隐私及管理入口，处理切换账号和退出。
  function renderSettingsPage(stage) {
    stage.innerHTML = `
      <div class="page settings-page">
        <div class="section settings-list">
          <button type="button" class="settings-row" id="s-edit"><span>个人资料</span><span class="chevron">›</span></button>
          <button type="button" class="settings-row" id="s-password"><span>修改密码</span><span class="chevron">›</span></button>
          <button type="button" class="settings-row" id="s-permissions"><span>检查权限</span><span class="chevron">›</span></button>
          <button type="button" class="settings-row" id="s-help"><span>使用帮助</span><span class="chevron">›</span></button>
          <button type="button" class="settings-row" id="s-feedback"><span>问题反馈</span><span class="chevron">›</span></button>
          <button type="button" class="settings-row" id="s-privacy"><span>隐私说明</span><span class="chevron">›</span></button>
          ${state.player && state.player.is_admin ? '<button type="button" class="settings-row" id="s-admin"><span class="navigation-label">管理功能<span class="badge admin-badge">管理员</span></span><span class="chevron">›</span></button>' : ''}
          <button type="button" class="settings-row" id="s-switch"><span>${state.player ? '切换账号' : '登录账号'}</span><span class="chevron">›</span></button>
          ${state.player ? '<button type="button" class="settings-row" id="s-logout"><span style="color:var(--danger)">退出当前账号</span><span class="chevron">›</span></button>' : ''}
          <button type="button" class="settings-row" id="s-about"><span>关于声控打卡</span><span class="chevron">›</span></button>
        </div>
      </div>
    `
    stage.querySelector('#s-edit').onclick = () => navigate('#/profile-edit')
    const adminButton = stage.querySelector('#s-admin')
    if (adminButton) adminButton.onclick = () => navigate('#/settings/admin')
    for (const section of ['password', 'permissions', 'help', 'feedback', 'privacy']) {
      stage.querySelector('#s-' + section).onclick = () => navigate('#/settings/' + section)
    }
    stage.querySelector('#s-switch').onclick = async () => {
      if (await openLoginModal('输入用户名与密码切换玩家身份') && stage.isConnected) navigate('#/profile')
    }
    const logoutBtn = stage.querySelector('#s-logout')
    if (logoutBtn) {
      logoutBtn.onclick = async () => {
        if (!await showModalDialog({ title: '退出登录', content: '确认退出当前账号？', danger: true })) return
        if (!stage.isConnected) return
        try { localStorage.setItem(STORAGE_MANUAL_LOGOUT, '1') } catch (_) {}
        saveStoredPlayer(null)
        state.pendingCount = 0
        state.incomingFriendsCount = 0
        updateTabBadges()
        showToast('已退出登录')
        navigate('#/profile')
      }
    }
    stage.querySelector('#s-about').onclick = () => {
      showModalDialog({ title: '关于声控打卡', content: 'BIT 声控打卡 V2.0 · 多端网页版\n支持手机、平板与电脑浏览器访问。\n开发与维护：BIT声控打卡项目开发团队。', showCancel: false })
    }
  }

  // ==================== 设置子页、通知与管理员功能 ====================
  // 校验密码修改并保存新会话，成功后返回设置。
  async function renderPasswordPage(stage) {
    if (!state.player && !await openLoginModal('修改密码前请先登录')) { if (stage.isConnected) navigate('#/settings'); return }
    if (!stage.isConnected) return
    stage.innerHTML = `
      <div class="page settings-page">
        <form id="password-form" class="section" action="/api/web/password" method="post" autocomplete="on">
          <input type="text" name="username" autocomplete="username" value="${esc(state.player.username || state.player.nickname || '')}" readonly tabindex="-1" aria-hidden="true" style="position:absolute;width:1px;height:1px;opacity:0;pointer-events:none">
          <div class="field"><label for="password-old" class="field-label">原密码</label><div class="password-field"><input id="password-old" name="current-password" class="input" type="password" minlength="4" maxlength="64" autocomplete="current-password" autocapitalize="off" autocorrect="off" spellcheck="false" required><button type="button" class="password-toggle" data-password-toggle="password-old" aria-label="显示密码" aria-pressed="false">${passwordVisibilityIcon()}</button></div></div>
          <div class="field"><label for="password-new" class="field-label">新密码</label><div class="password-field"><input id="password-new" name="new-password" class="input" type="password" minlength="4" maxlength="64" autocomplete="new-password" passwordrules="minlength: 12; maxlength: 64; required: lower; required: upper; required: digit;" autocapitalize="off" autocorrect="off" spellcheck="false" placeholder="4-64 位密码" required><button type="button" class="password-toggle" data-password-toggle="password-new" aria-label="显示密码" aria-pressed="false">${passwordVisibilityIcon()}</button></div></div>
          <div class="field"><label for="password-confirm" class="field-label">确认新密码</label><div class="password-field"><input id="password-confirm" name="confirm-password" class="input" type="password" minlength="4" maxlength="64" autocomplete="new-password" autocapitalize="off" autocorrect="off" spellcheck="false" required><button type="button" class="password-toggle" data-password-toggle="password-confirm" aria-label="显示密码" aria-pressed="false">${passwordVisibilityIcon()}</button></div></div>
          <div class="meta">修改后，其他设备需使用新密码重新登录。</div>
          <div class="field-error" id="password-error" role="alert" hidden></div>
          <button type="submit" class="button-primary settings-submit" id="password-save">保存新密码</button>
        </form>
      </div>`
    bindPasswordToggles(stage)
    stage.querySelector('#password-form').onsubmit = async event => {
      event.preventDefault()
      const error = stage.querySelector('#password-error')
      const button = stage.querySelector('#password-save')
      if (button.disabled) return
      const oldPassword = stage.querySelector('#password-old').value.trim()
      const newPassword = stage.querySelector('#password-new').value.trim()
      const confirm = stage.querySelector('#password-confirm').value.trim()
      error.hidden = true
      const fail = (message, target) => { error.textContent = message; error.hidden = false; focusFormError(stage, target) }
      if (newPassword.length < 4 || newPassword.length > 64) { fail('新密码须为4-64位', '#password-new'); return }
      if (newPassword !== confirm) { fail('两次输入的新密码不一致', '#password-confirm'); return }
      if (oldPassword === newPassword) { fail('新密码不能与原密码相同', '#password-new'); return }
      button.disabled = true
      const account = state.player
      try {
        const result = await apiRequest('/web/password', { method: 'PATCH', data: { old_password: oldPassword, new_password: newPassword } })
        storeBrowserCredential(account.username || account.nickname || String(account.id), newPassword, account.nickname || account.username)
        if (state.player && state.player.token === account.token) saveStoredPlayer({ ...state.player, token: result.token })
        if (!stage.isConnected) return
        showToast('密码已修改')
        navigate('#/settings')
      } catch (err) { if (!stage.isConnected) return; fail(err.message, '#password-error'); button.disabled = false }
    }
  }

  // 检查位置和麦克风权限，显示检测结果并释放测试音轨。
  function renderPermissionsPage(stage) {
    stage.innerHTML = `
      <div class="page settings-page">
        <div class="section">
          <div class="section-heading"><div class="title">位置信息</div><span class="badge pending" id="permission-geolocation">正在检查</span></div>
          <div class="meta">用于显示当前位置和校验打卡范围。</div>
          <div class="field-error" role="alert" id="permission-location-error" hidden></div>
          <button type="button" class="button-soft settings-submit" id="permission-locate">检测定位</button>
        </div>
        <div class="section">
          <div class="section-heading"><div class="title">麦克风</div><span class="badge pending" id="permission-microphone">正在检查</span></div>
          <div class="meta">用于语音打卡。此处检测授权后会立即释放麦克风。</div>
          <div class="field-error" role="alert" id="permission-mic-error" hidden></div>
          <button type="button" class="button-soft settings-submit" id="permission-mic">检测麦克风</button>
        </div>
        <div class="section settings-copy"><div class="title">如何开启权限</div><p>在浏览器地址栏的站点信息或网站设置中，允许使用位置和麦克风。如果仍无法使用，请检查手机或电脑系统中的定位服务及浏览器权限，再刷新网页。</p><p>部分浏览器无法直接显示权限状态，可以点击检测按钮确认是否可用。</p></div>
      </div>`
    const updateStatus = (name, text, allowed = false) => {
      const label = stage.querySelector('#permission-' + name)
      if (label) { label.textContent = text; label.className = 'badge ' + (allowed ? 'active' : 'pending') }
    }
    for (const name of ['geolocation', 'microphone']) {
      if (navigator.permissions && navigator.permissions.query) {
        navigator.permissions.query({ name }).then(result => {
          updateStatus(name, ({ granted: '已允许', denied: '已拒绝', prompt: '尚未授权' })[result.state] || '请点击检测', result.state === 'granted')
        }).catch(() => updateStatus(name, '请点击检测'))
      } else updateStatus(name, '请点击检测')
    }
    const locateButton = stage.querySelector('#permission-locate')
    locateButton.onclick = async () => {
      locateButton.disabled = true
      setInlineError(stage, '#permission-location-error', '')
      try {
        const position = await locateDevice()
        if (!stage.isConnected) return
        updateStatus('geolocation', '定位正常', true)
        showToast(`定位检测成功\n定位精度：±${Math.round(position.accuracy)} 米`)
      }
      catch (err) { updateStatus('geolocation', '定位未成功'); setInlineError(stage, '#permission-location-error', err.message) }
      finally { locateButton.disabled = false }
    }
    const micButton = stage.querySelector('#permission-mic')
    micButton.onclick = async () => {
      micButton.disabled = true
      setInlineError(stage, '#permission-mic-error', '')
      try {
        if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) throw new Error('当前浏览器不支持麦克风访问，请使用 HTTPS 地址打开')
        const stream = await navigator.mediaDevices.getUserMedia({ audio: true })
        stream.getTracks().forEach(track => track.stop())
        if (!stage.isConnected) return
        updateStatus('microphone', '麦克风正常', true)
        showToast('麦克风检测成功')
      } catch (_) { updateStatus('microphone', '麦克风未可用'); setInlineError(stage, '#permission-mic-error', '无法使用麦克风，请检查浏览器和系统权限') }
      finally { micButton.disabled = false }
    }
  }

  // 分页查看消息、标记已读和打开关联入口，维护未读角标。
  async function renderNotificationsPage(stage) {
    if (!state.player) {
      stage.innerHTML = '<div class="page"><div class="section empty"><div class="title">登录后查看消息通知</div><button class="button-primary" id="notifications-login">登录</button></div></div>'
      stage.querySelector('#notifications-login').onclick = async () => { if (await openLoginModal()) route() }
      return
    }
    const token = state.player.token
    let active = true
    let items = []
    let nextBefore = null
    let loading = false
    let busy = false
    let error = ''
    state.cleanup = () => { active = false }
    // 同时校验页面与登录令牌，避免通知响应串入其他账号。
    const current = () => active && stage.isConnected && state.player?.token === token
    const render = () => {
      if (!active || !stage.isConnected) return
      if (state.player?.token !== token) {
        stage.innerHTML = '<div class="page"><div class="section empty"><div class="title">登录状态已变化</div><button type="button" class="button-primary" id="notifications-reload">重新加载消息</button></div></div>'
        stage.querySelector('#notifications-reload').onclick = route
        return
      }
      stage.innerHTML = `<div class="page notifications-page">
        <div class="section-heading"><div class="title">消息通知</div><div class="notification-actions">
          <button type="button" class="button-link" data-size="mini" id="notifications-refresh" ${loading || busy ? 'disabled' : ''}>刷新</button>
          <button type="button" class="button-link" data-size="mini" id="notifications-read-all" ${loading || busy ? 'disabled' : ''}>全部已读</button>
        </div></div>
        ${error ? `<div class="error" role="alert">${esc(error)}</div>` : ''}
        <div class="notification-list" aria-busy="${loading}">
          ${items.map(item => `<article class="section notification-card ${item.read_at ? '' : 'notification-unread'}">
            <div class="section-heading">${notificationBadgeHtml(item)}<div class="notification-time-status"><span class="meta">${esc(formatTime(item.created_at))}</span>${item.read_at ? '' : '<span class="notification-unread-dot" role="img" aria-label="未读消息"></span>'}</div></div>
            <div class="title">${esc(item.title)}</div><div class="notification-content">${esc(item.content)}</div>
            <div class="notification-actions">
              ${!item.read_at ? `<button type="button" class="button-link" data-size="mini" data-read-notification="${item.id}" ${busy || loading ? 'disabled' : ''}>标为已读</button>` : '<span class="meta">已读</span>'}
              ${item.kind === 'friend_request' || item.kind === 'friend_accepted' || (item.task_id && item.task_exists) ? `<button type="button" class="button-soft" data-size="mini" data-open-notification="${item.id}" ${busy || loading ? 'disabled' : ''}>${item.kind === 'friend_request' ? '查看申请' : item.kind === 'friend_accepted' ? '查看好友' : '查看任务'}</button>` : item.task_id ? '<span class="meta">任务已删除或无法查看</span>' : ''}
            </div></article>`).join('')}
        </div>
        ${loading ? '<div class="loading" role="status">正在加载消息</div>' : !items.length && !error ? '<div class="section empty"><div class="title">暂无消息</div><div class="meta">好友和任务的新动态将在这里通知您</div></div>' : ''}
        ${nextBefore ? `<button type="button" class="button-soft load-more" id="notifications-more" ${loading || busy ? 'disabled' : ''}>加载更多</button>` : ''}
      </div>`
      stage.querySelector('#notifications-refresh').onclick = () => load(null, true)
      stage.querySelector('#notifications-read-all').onclick = () => markRead(null)
      const more = stage.querySelector('#notifications-more')
      if (more) more.onclick = () => load(nextBefore)
      stage.querySelectorAll('[data-read-notification]').forEach(button => { button.onclick = () => markRead(Number(button.dataset.readNotification)) })
      stage.querySelectorAll('[data-open-notification]').forEach(button => { button.onclick = () => markRead(Number(button.dataset.openNotification), true) })
    }
    // 标记单条或当前批次已读，并按消息类型打开关联页面。
    const markRead = async (id, open = false) => {
      if (busy || loading) return
      if (!id && !state.unreadNotifications) { showToast('暂无未读消息'); return }
      if (!items.length) { showToast('请先刷新消息后重试'); return }
      const item = items.find(row => row.id === id)
      const throughId = items[0].id
      busy = true
      error = ''
      render()
      try {
        const result = await apiRequest(id ? `/notifications/${id}/read` : '/notifications/read', {
          method: 'PATCH', ...(id ? {} : { data: { through_id: throughId } })
        })
        if (!current()) return
        items.forEach(row => { if (!id || row.id === id) row.read_at = row.read_at || new Date().toISOString() })
        state.unreadNotifications = result.unread_count
        updateNotificationBadge()
        if (!id) showToast(result.unread_count ? '当前消息已标为已读，有新消息待查看' : '已全部标为已读')
        if (open && item) {
          navigate(item.kind === 'friend_request' ? '#/friends/requests' : item.kind === 'friend_accepted' ? `#/friend/${item.actor_id}` : `#/task/${item.task_id}`)
        }
      } catch (err) {
        if (current()) {
          error = err.message
          if (!id) showToast('全部已读失败：' + err.message)
        }
      }
      finally { busy = false; render() }
    }
    // 刷新首批或追加旧消息，同时维护游标与未读数。
    const load = async (before = null, notifyResult = false) => {
      if (loading || busy) return
      loading = true
      error = ''
      render()
      try {
        const result = await apiRequest('/notifications' + (before ? `?before=${before}` : ''))
        if (!current()) return
        items = before ? items.concat(result.items) : result.items
        nextBefore = result.next_before
        state.unreadNotifications = result.unread_count
        updateNotificationBadge()
        if (notifyResult) showToast('刷新成功')
      } catch (err) {
        if (current()) {
          error = err.message
          if (notifyResult) showToast('刷新失败：' + err.message)
        }
      }
      finally { loading = false; render() }
    }
    await load()
  }

  // 管理员可向当前所有用户或指定的一个、多个用户 ID 发布系统消息。
  function renderAnnouncementPage(stage) {
    if (!state.player?.is_admin) {
      stage.innerHTML = '<div class="page"><div class="section">需要管理员身份</div></div>'
      return
    }
    let audience = 'all'
    stage.innerHTML = `<div class="page settings-page"><form class="section" id="announcement-form">
      <div class="title">发布系统消息</div>
      <div class="field">
        <div class="field-label">接收范围</div>
        <div class="tabs" role="group" aria-label="接收范围">
          <button type="button" class="tab selected" data-message-audience="all" aria-pressed="true">所有用户</button>
          <button type="button" class="tab" data-message-audience="selected" aria-pressed="false">指定用户 ID</button>
        </div>
        <div class="meta" id="announcement-audience-hint">发送给当前所有用户。</div>
      </div>
      <div class="field" id="announcement-recipients-field" hidden><label class="field-label" for="announcement-recipients">接收用户 ID</label><input class="input" id="announcement-recipients" placeholder="例如：1, 3, 5"><div class="meta">多个 ID 可用逗号、空格或顿号分隔。</div></div>
      <div class="field"><label class="field-label" for="announcement-title">消息标题</label><input class="input" id="announcement-title" maxlength="100" required></div>
      <div class="field"><label class="field-label" for="announcement-content">消息内容</label><textarea class="input" rows="6" id="announcement-content" maxlength="2000" required></textarea></div>
      <div class="error" id="announcement-error" role="alert" hidden></div>
      <button type="submit" class="button-primary settings-submit">发布系统消息</button>
    </form></div>`
    const token = state.player.token
    // 切换范围保留未提交的 ID 输入，提交时按当前范围决定接收集合。
    const setAudience = value => {
      audience = value
      stage.querySelectorAll('[data-message-audience]').forEach(button => {
        const selected = button.dataset.messageAudience === value
        button.classList.toggle('selected', selected)
        button.setAttribute('aria-pressed', String(selected))
      })
      stage.querySelector('#announcement-recipients-field').hidden = value !== 'selected'
      stage.querySelector('#announcement-recipients').required = value === 'selected'
      stage.querySelector('#announcement-audience-hint').textContent = value === 'all' ? '发送给当前所有用户。' : '发送给下方指定的用户。'
      setInlineError(stage, '#announcement-error', '')
    }
    stage.querySelectorAll('[data-message-audience]').forEach(button => { button.onclick = () => setAudience(button.dataset.messageAudience) })
    stage.querySelector('#announcement-form').onsubmit = async event => {
      event.preventDefault()
      const button = stage.querySelector('[type="submit"]')
      if (button.disabled) return
      const title = stage.querySelector('#announcement-title').value.trim()
      const content = stage.querySelector('#announcement-content').value.trim()
      if (!title || !content) { setInlineError(stage, '#announcement-error', '请填写消息标题和内容'); focusFormError(stage, !title ? '#announcement-title' : '#announcement-content'); return }
      let recipientIds = []
      if (audience === 'selected') {
        const values = stage.querySelector('#announcement-recipients').value.trim().split(/[\s,，、;；]+/).filter(Boolean)
        if (!values.length || values.some(value => !/^[0-9]+$/.test(value) || !Number.isSafeInteger(Number(value)) || Number(value) <= 0)) {
          setInlineError(stage, '#announcement-error', '请填写有效的正整数用户 ID，多个 ID 用逗号或空格分隔。')
          focusFormError(stage, '#announcement-recipients')
          return
        }
        recipientIds = [...new Set(values.map(Number))]
      }
      button.disabled = true
      setInlineError(stage, '#announcement-error', '')
      try {
        const result = await apiRequest('/admin/announcements', { method: 'POST', data: { title, content, audience, recipient_ids: recipientIds }, auth: 'required' })
        if (!stage.isConnected || state.player?.token !== token) return
        stage.querySelector('#announcement-form').reset()
        setAudience('all')
        showToast(`系统消息已发送给 ${result.recipient_count} 位用户`)
        refreshNotificationCount()
      } catch (err) {
        if (stage.isConnected) { setInlineError(stage, '#announcement-error', err.message); focusFormError(stage, '#announcement-error') }
      } finally { button.disabled = false }
    }
  }

  // 共享资料审查队列、按 ID 复查与只读历史，所有决定携带当前资料版本。
  function renderProfileReviewsPage(stage) {
    if (!state.player?.is_admin) {
      stage.innerHTML = '<div class="page"><div class="section">需要管理员身份</div></div>'
      return
    }
    const labels = { avatar: '头像', username: '用户名', signature: '个性签名' }
    let view = 'pending'
    let page = 1
    let searchId = null
    let adminId = null
    let active = true
    let requestId = 0
    let busy = false
    let items = []
    let closeReason = null
    state.cleanup = () => { active = false; if (closeReason) closeReason() }
    stage.innerHTML = `
      <div class="page review-page">
        <div class="section-heading"><div class="title">用户资料审查</div><button type="button" class="button-link" data-size="mini" id="review-refresh">刷新</button></div>
        <div class="meta review-intro">五位管理员共享审查进度，资料修改后重新待审。</div>
        <div class="search-controls review-search"><div class="search-field"><input id="review-id" inputmode="numeric" placeholder="输入用户 ID，直接审查当前资料" aria-label="用户 ID"></div><button type="button" class="button-primary" data-size="mini" id="review-search">搜索</button></div>
        <div class="review-stats" id="review-stats" aria-label="管理员累计审查数量"></div>
        <div class="tabs admin-record-tabs"><button type="button" class="tab selected" data-review-view="pending">待审查</button><button type="button" class="tab" data-review-view="history">审查记录</button></div>
        <div id="review-filter"></div><div id="review-list" aria-live="polite"></div>
      </div>`
    const list = stage.querySelector('#review-list')
    const current = () => active && stage.isConnected
    const profilePreview = item => `
      <div class="review-profile">
        <div class="review-avatar ${item.field === 'avatar' ? 'review-target' : ''}">${avatarHtml(item.avatar_url || '', 'friend-avatar')}</div>
        <div class="review-profile-text"><div class="review-field ${item.field === 'username' ? 'review-target' : ''}"><span class="meta">用户名</span><strong>${esc(item.nickname)}</strong></div>
        <div class="review-field ${item.field === 'signature' ? 'review-target' : ''}"><span class="meta">个性签名</span><span>${esc(item.signature || '未填写')}</span></div></div>
      </div>`
    const setBusy = value => {
      busy = value
      stage.querySelectorAll('button').forEach(button => { button.disabled = value || button.dataset.pageDisabled === 'true' })
    }
    const decide = async (item, decision, reason = '') => {
      if (busy || !current()) return false
      setBusy(true)
      try {
        await apiRequest(`/admin/profile-reviews/${item.id}`, { method: 'POST', auth: 'required', data: { version: item.version, decision, reason, source: view === 'search' ? 'search' : 'pending' } })
        if (!current()) return true
        showToast(decision === 'approved' ? '已通过审查' : '已处理并通知用户')
        if (item.player_id === state.player.id) {
          const player = await apiRequest('/me', { auth: 'required' })
          if (current()) { saveStoredPlayer({ ...state.player, ...player }); renderTopAccountSlot() }
        }
        await load()
        return true
      } catch (err) {
        if (current()) {
          showToast(err.message)
          if (err.statusCode === 409) { if (closeReason) closeReason(); await load() }
        }
        return false
      } finally {
        if (current()) setBusy(false)
      }
    }
    const reject = item => {
      if (busy || !current()) return
      const backdrop = document.getElementById('modal-backdrop')
      const presets = ['色情低俗', '辱骂或歧视攻击', '广告或恶意引流', '冒用他人身份', '涉政违规表达', '其他不适宜内容']
      backdrop.innerHTML = `<div class="modal-dialog page" style="min-height:0"><div class="title">${esc(labels[item.field])}审查不通过</div><div class="meta">用户 ID：${item.player_id} · ${esc(item.nickname)}</div>
        <label class="review-reason-label" for="review-reason-select">不通过原因</label>
        <select id="review-reason-select" class="review-reason-select"><option value="">请选择原因</option>${presets.map(reason => `<option value="${esc(reason)}">${esc(reason)}</option>`).join('')}<option value="custom">自定义原因</option></select>
        <textarea id="review-custom-reason" class="review-custom-reason" maxlength="200" placeholder="请填写具体原因，最多 200 字" hidden></textarea>
        <div class="field-error" id="review-reason-error" hidden></div>
        <div class="review-actions"><button type="button" class="button-soft" id="review-reason-cancel">取消</button><button type="button" class="button-danger" id="review-reason-confirm">确认不通过</button></div></div>`
      backdrop.hidden = false
      const select = backdrop.querySelector('#review-reason-select')
      const custom = backdrop.querySelector('#review-custom-reason')
      const error = backdrop.querySelector('#review-reason-error')
      const close = () => { closeReason = null; closeModal() }
      closeReason = close
      select.onchange = () => { custom.hidden = select.value !== 'custom'; if (!custom.hidden) custom.focus(); error.hidden = true }
      backdrop.querySelector('#review-reason-cancel').onclick = () => { if (!busy) close() }
      backdrop.onclick = event => { if (event.target === backdrop && !busy) close() }
      backdrop.querySelector('#review-reason-confirm').onclick = async event => {
        if (busy) return
        const reason = select.value === 'custom' ? custom.value.trim() : select.value
        if (!reason) { error.textContent = '请选择或填写不通过原因'; error.hidden = false; return }
        event.currentTarget.disabled = true
        const ok = await decide(item, 'rejected', reason)
        if (ok && current()) close()
        else if (current()) { const confirm = backdrop.querySelector('#review-reason-confirm'); if (confirm) confirm.disabled = false }
      }
    }
    const load = async () => {
      if (!current()) return
      const request = ++requestId
      const query = new URLSearchParams({ view, page: String(page) })
      if (view === 'search') query.set('player_id', searchId)
      if (view === 'history' && adminId) query.set('admin_id', adminId)
      list.innerHTML = '<div class="section loading">正在读取审查资料</div>'
      try {
        const result = await apiRequest(`/admin/profile-reviews?${query}`, { auth: 'required' })
        if (!current() || request !== requestId) return
        if (page > 1 && !result.items.length) { page--; return load() }
        items = result.items
        stage.querySelector('#review-stats').innerHTML = result.stats.map(admin => `<button type="button" class="review-stat ${adminId === admin.id && view === 'history' ? 'selected' : ''}" data-review-admin="${admin.id}" ${busy ? 'disabled' : ''}><span class="count-value">${admin.count}</span><span>${esc(admin.nickname)}</span><span class="meta">ID ${admin.id} · 查看记录</span></button>`).join('')
        stage.querySelectorAll('[data-review-admin]').forEach(button => { button.onclick = () => { if (busy) return; view = 'history'; adminId = Number(button.dataset.reviewAdmin); page = 1; syncTabs(); load() } })
        stage.querySelector('#review-filter').innerHTML = view === 'search' ? `<div class="meta review-filter">用户 ID ${searchId} 的当前资料，可重新审查。</div>` : adminId && view === 'history' ? `<button type="button" class="button-link review-filter" id="review-all-admins">管理员 ID ${adminId} 的记录 · 查看全部管理员</button>` : ''
        const allAdmins = stage.querySelector('#review-all-admins')
        if (allAdmins) allAdmins.onclick = () => { adminId = null; page = 1; load() }
        list.innerHTML = `<div class="meta admin-record-total">${view === 'history' ? '审查记录' : view === 'search' ? '当前资料' : '待审查'} · ${result.total_count} 条</div>
          ${items.length ? items.map(item => `<article class="section review-card">
            <div class="review-card-heading"><span class="badge review-kind-${esc(item.field)}">${esc(labels[item.field])}</span><strong>用户 ID：${item.player_id}</strong>${view === 'search' ? `<span class="meta">${({ pending: '待审查', approved: '已通过', rejected: '已处理' })[item.status]}</span>` : ''}</div>
            ${profilePreview(item)}
            <div class="meta">${view === 'history' ? '审查时间' : '资料更新时间'}：${esc(formatTime(view === 'history' ? item.reviewed_at : item.updated_at))}</div>
            ${view === 'history' ? `<div class="review-history-result"><span class="review-decision ${item.decision}">${item.decision === 'approved' ? '通过' : '不通过'}</span><span class="meta">${esc(item.admin_name || '管理员')} · ID ${item.admin_id}</span></div>${item.reason ? `<div class="review-history-reason">原因：${esc(item.reason)}</div>` : ''}` : item.auto_approved ? `<div class="meta review-filter">${({ avatar: '默认头像', username: '访客昵称', signature: '未填写个性签名' })[item.field]}，已自动通过</div>` : `<div class="review-actions"><button type="button" class="button-primary" data-review-pass="${item.id}" ${busy ? 'disabled' : ''}>通过</button><button type="button" class="button-danger" data-review-reject="${item.id}" ${busy ? 'disabled' : ''}>不通过</button></div>`}
          </article>`).join('') : '<div class="section empty"><div class="title">暂无' + (view === 'history' ? '审查记录' : '待审查资料') + '</div></div>'}
          <div class="ranking-pagination"><button type="button" class="button-link" id="review-prev" data-page-disabled="${page <= 1}" ${page <= 1 || busy ? 'disabled' : ''}>上一页</button><span class="meta">${page} / ${Math.max(1, Math.ceil(result.total_count / 10))}</span><button type="button" class="button-link" id="review-next" data-page-disabled="${page * 10 >= result.total_count}" ${page * 10 >= result.total_count || busy ? 'disabled' : ''}>下一页</button></div>`
        list.querySelectorAll('[data-review-pass]').forEach(button => { button.onclick = () => decide(items.find(item => item.id === Number(button.dataset.reviewPass)), 'approved') })
        list.querySelectorAll('[data-review-reject]').forEach(button => { button.onclick = () => reject(items.find(item => item.id === Number(button.dataset.reviewReject))) })
        list.querySelector('#review-prev').onclick = () => { page--; load() }
        list.querySelector('#review-next').onclick = () => { page++; load() }
      } catch (err) {
        if (!current() || request !== requestId) return
        list.innerHTML = `<div class="section error"><div class="error-title">未能读取审查资料</div><div class="error-detail">${esc(err.message)}</div><button type="button" class="button-soft" id="review-retry">重新加载</button></div>`
        list.querySelector('#review-retry').onclick = load
      }
    }
    const syncTabs = () => stage.querySelectorAll('[data-review-view]').forEach(button => {
      button.classList.toggle('selected', button.dataset.reviewView === view)
      button.setAttribute('aria-pressed', String(button.dataset.reviewView === view))
    })
    stage.querySelectorAll('[data-review-view]').forEach(button => { button.onclick = () => { if (busy) return; view = button.dataset.reviewView; page = 1; adminId = null; stage.querySelector('#review-id').value = ''; syncTabs(); load() } })
    const search = () => {
      if (busy) return
      const raw = stage.querySelector('#review-id').value.trim()
      const id = Number(raw)
      if (!/^[1-9]\d*$/.test(raw) || !Number.isSafeInteger(id)) { showToast('请输入有效用户 ID'); return }
      searchId = id; view = 'search'; adminId = null; page = 1; syncTabs(); load()
    }
    stage.querySelector('#review-search').onclick = search
    stage.querySelector('#review-id').onkeydown = event => { if (event.key === 'Enter' && !event.isComposing) { event.preventDefault(); search() } }
    stage.querySelector('#review-refresh').onclick = load
    load()
  }

  // 分页查看反馈和删除记录，阻止旧标签响应覆盖当前列表。
  function renderAdminPage(stage) {
    if (!state.player || !state.player.is_admin) {
      stage.innerHTML = '<div class="page settings-page"><div class="section"><div class="title">需要管理员身份</div><div class="meta">请使用管理员账号登录后查看。</div></div></div>'
      return
    }
    let kind = 'feedback'
    let page = 1
    let active = true
    let requestId = 0
    state.cleanup = () => { active = false }
    stage.innerHTML = `
      <div class="page settings-page admin-page">
        <div class="section-heading admin-management-heading"><div class="title">管理功能</div><div class="admin-management-actions"><button type="button" class="button-primary" data-size="mini" id="admin-profile-reviews">用户资料审查</button><button type="button" class="button-primary" data-size="mini" id="admin-announcement">发布系统消息</button></div></div>
        <div class="tabs admin-record-tabs" role="group" aria-label="管理记录类型">
          <button type="button" class="tab selected" data-admin-kind="feedback" aria-pressed="true">意见反馈</button>
          <button type="button" class="tab" data-admin-kind="deletions" aria-pressed="false">删除记录</button>
        </div>
        <div id="admin-records" aria-live="polite"></div>
      </div>`
    stage.querySelector('#admin-announcement').onclick = () => navigate('#/settings/announcements')
    stage.querySelector('#admin-profile-reviews').onclick = () => navigate('#/settings/reviews')
    const content = stage.querySelector('#admin-records')
    const load = async () => {
      if (!stage.isConnected) return
      const request = ++requestId
      content.innerHTML = '<div class="section"><div class="loading">正在读取记录</div></div>'
      try {
        const result = await apiRequest(`/admin/records?kind=${kind}&page=${page}`, { auth: 'required' })
        if (!stage.isConnected) return
        if (!active || request !== requestId || stage.querySelector('#admin-records') !== content) return
        const feedback = kind === 'feedback'
        content.innerHTML = `
          <div class="meta admin-record-total">共 ${result.total_count} 条记录</div>
          ${result.items.length ? result.items.map(item => feedback ? `
            <article class="section admin-record-card">
              <div class="admin-record-heading"><span class="field-label">${esc(item.nickname || '用户')} · ID ${item.player_id}</span><span class="meta">反馈 #${item.id}</span></div>
              <div class="meta">${esc(formatTime(item.created_at))}</div>
              <div class="admin-record-content">${esc(item.content)}</div>
            </article>` : `
            <article class="section admin-record-card">
              <div class="admin-record-heading"><span class="field-label">${esc(item.task_title)}</span><span class="badge unchecked">已删除</span></div>
              <div class="meta">任务 ID：${item.task_id}</div>
              <div class="admin-record-content">操作管理员：${esc(item.admin_name || '用户')} · ID ${item.admin_id}</div>
              <div class="meta">原发布者：${esc(item.creator_name || '用户')} · ID ${item.creator_id}</div>
              <div class="meta">删除时间：${esc(formatTime(item.deleted_at))}</div>
            </article>`).join('') : `<div class="section empty"><div class="title">${feedback ? '暂无意见反馈' : '暂无删除记录'}</div></div>`}
          ${result.total_count > result.page_size ? `
            <div class="ranking-pagination">
              <button type="button" class="button-link" data-size="mini" id="admin-prev" ${page <= 1 ? 'disabled' : ''}>上一页</button>
              <span class="meta">${page} / ${Math.ceil(result.total_count / result.page_size)}</span>
              <button type="button" class="button-link" data-size="mini" id="admin-next" ${page * result.page_size >= result.total_count ? 'disabled' : ''}>下一页</button>
            </div>` : ''}`
        const previous = content.querySelector('#admin-prev')
        const next = content.querySelector('#admin-next')
        if (previous) previous.onclick = () => { page -= 1; load() }
        if (next) next.onclick = () => { page += 1; load() }
      } catch (err) {
        if (!active || request !== requestId || stage.querySelector('#admin-records') !== content) return
        content.innerHTML = `<div class="section"><div class="error"><div class="error-title">未能读取记录</div><div class="error-detail">${esc(err.message)}</div></div><button type="button" class="button-soft settings-submit" id="admin-retry">重新加载</button></div>`
        content.querySelector('#admin-retry').onclick = load
      }
    }
    stage.querySelectorAll('[data-admin-kind]').forEach(button => {
      button.onclick = () => {
        if (kind === button.dataset.adminKind) return
        kind = button.dataset.adminKind
        page = 1
        stage.querySelectorAll('[data-admin-kind]').forEach(tab => {
          tab.classList.toggle('selected', tab === button)
          tab.setAttribute('aria-pressed', String(tab === button))
        })
        load()
      }
    })
    load()
  }

  // 展示使用帮助或隐私说明的分节内容。
  function renderSettingsTextPage(stage, section) {
    const help = [
      ['账号与资料', '通过创建账号入口注册，再使用用户名或账号 ID 配合密码登录。用户名严格区分大小写，账号 ID 可在个人主页查看。更换设备时使用同一账号登录，即可查看自己的任务和记录。可在个人资料中修改用户名、头像和个性签名，修改用户名后请使用新用户名登录。'],
      ['发布任务', '选择任务地点并填写打卡咒语即可发布。任务标题选填，最多20个字符；留空会自动命名。地图选点时名称可留空，系统会采用附近最近的有名地点。'],
      ['定位与语音打卡', '进入任务后会校验定位，满足范围要求时第1步自动折叠。位置距离不超过打卡半径加定位精度时可录音，按提示朗读咒语。范围外点击录音按钮会显示提示。'],
      ['好友与定向任务', '可在我的好友中搜索玩家、添加好友。定向任务从好友列表选择接收者，对方接受任务后可参与。好友按中文拼音和英文字母排序。'],
      ['遇到问题', '定位或录音异常时先使用检查权限；仍有问题可通过问题反馈描述发生的步骤与提示。']
    ]
    const privacy = [
      ['账号与个人资料', '服务器保存账号信息、昵称、头像和个性签名，用于登录和展示个人资料。浏览器本地保存登录状态，请妥善保管密码，并在共用设备上退出账号。'],
      ['密码安全', '密码使用独立随机盐和 PBKDF2-SHA256 慢哈希保存，服务器不保存原始密码。登录时通过密码校验确认身份；修改密码后，其他设备需要重新登录。请妥善保管密码，避免与其他平台共用。'],
      ['位置与任务记录', '位置用于显示当前位置、计算距离和校验打卡范围。发布的任务包含所选地点与坐标，按公开或好友定向规则展示；打卡记录和统计保存在服务器。'],
      ['麦克风与录音', '开始语音打卡时使用麦克风。录音上传至服务器进行转写与咒语核对，原始录音不会作为历史记录长期保存；成功记录会保存转写结果和打卡信息。检查权限中的麦克风检测不会录音或上传音频。'],
      ['地图服务', '地图展示、地点搜索与地点名称查询使用高德地图服务，相关地图范围、搜索内容和选点坐标会发送给高德。'],
      ['问题反馈', '反馈内容、提交账号与提交时间保存在现有服务器数据库，供项目开发团队排查问题。请勿在反馈中填写密码等敏感信息。'],
      ['权限管理', '位置和麦克风权限由浏览器及设备系统管理，可随时在站点设置中关闭。关闭后，对应的定位或录音功能可能无法使用。']
    ]
    stage.innerHTML = `<div class="page settings-page settings-copy">${(section === 'privacy' ? privacy : help).map(([title, content]) => `<div class="section"><div class="title">${title}</div><p>${content}</p></div>`).join('')}</div>`
  }

  // 校验并提交反馈，失败保留输入和错误，成功清空内容。
  function renderFeedbackPage(stage) {
    const maxLength = 1000
    stage.innerHTML = `
      <div class="page settings-page"><form id="feedback-form" class="section">
        <div class="section-heading"><label for="feedback-content" class="title">问题描述</label><span class="meta" id="feedback-count">0 / ${maxLength}</span></div>
        <textarea id="feedback-content" class="input" rows="6" aria-describedby="feedback-count feedback-error" placeholder="请描述遇到的问题、操作步骤和出现的提示" required></textarea>
        <div class="meta">反馈会关联当前账号，供项目开发团队查看和排查问题。</div>
        <div id="feedback-error" class="field-error" role="alert" hidden></div>
        <button type="submit" class="button-primary settings-submit" id="feedback-submit">提交反馈</button>
      </form></div>`
    const field = stage.querySelector('#feedback-content')
    const counter = stage.querySelector('#feedback-count')
    const updateLength = () => {
      const length = Array.from(field.value.trim()).length
      const message = length > maxLength ? `问题描述最多 ${maxLength} 个字符，请删减后提交` : ''
      counter.textContent = `${length} / ${maxLength}`
      field.setCustomValidity(message)
      setInlineError(stage, '#feedback-error', message)
    }
    field.oninput = updateLength
    field.oncompositionend = updateLength
    stage.querySelector('#feedback-form').onsubmit = async event => {
      event.preventDefault()
      const content = field.value.trim()
      const error = stage.querySelector('#feedback-error')
      const button = stage.querySelector('#feedback-submit')
      if (button.disabled) return
      updateLength()
      if (!field.reportValidity()) return
      if (!content) { error.textContent = '请填写问题描述'; error.hidden = false; focusFormError(stage, '#feedback-content'); return }
      button.disabled = true
      try {
        await apiRequest('/feedback', { method: 'POST', data: { content }, auth: 'required' })
        if (!stage.isConnected) return
        field.value = ''
        updateLength()
        showToast('反馈成功')
        refreshNotificationCount()
      } catch (err) { if (!stage.isConnected) return; error.textContent = err.message; error.hidden = false; focusFormError(stage, '#feedback-error') }
      finally { button.disabled = false }
    }
  }

  // ==================== 好友分组与个人历史记录 ====================
  // 用本地拼音库生成排序键，中英文按字母分组，其他字符归入井号组。
  function sortPeopleByName(people) {
    const letters = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ#'
    return people.map(person => {
      const namePinyin = window.pinyinPro.pinyin((person.nickname || '').trim(), { toneType: 'none', nonZh: 'consecutive' }).replace(/\s+/g, '').toUpperCase()
      const nameInitial = /^[A-Z]/.test(namePinyin) ? namePinyin[0] : '#'
      return { ...person, namePinyin, nameInitial }
    }).sort((a, b) => letters.indexOf(a.nameInitial) - letters.indexOf(b.nameInitial)
      || a.namePinyin.localeCompare(b.namePinyin, 'en', { numeric: true })
      || a.nickname.localeCompare(b.nickname, 'zh-CN') || a.id - b.id)
  }

  // 生成首字母分组标题和定位锚点。
  function friendLetterHeading(people, index) {
    const letter = people[index].nameInitial
    if (index && people[index - 1].nameInitial === letter) return ''
    return `<div class="friend-letter-heading" id="friend-letter-${letter === '#' ? 'other' : letter}">${letter}</div>`
  }

  // 按列表实际存在的分组生成字母导航。
  function friendLetterNav(people) {
    const letters = [...new Set(people.map(person => person.nameInitial))]
    if (!letters.length) return ''
    return `<nav class="friend-letter-index" aria-label="按昵称首字母导航">${letters.map(letter =>
      `<button type="button" data-letter-index="${letter}" aria-label="跳转到${letter}分组">${letter}</button>`
    ).join('')}</nav>`
  }

  // 展示好友、玩家搜索与申请，处理中文输入、关系操作和分组导航。
  async function renderFriendsPage(stage, subview = 'friends') {
    let friendKeyword = ''
    let searchKeyword = ''
    let searched = false
    let searchResults = []
    let hasMore = false
    let reqTab = 'incoming'
    let playerSearchComposing = false
    let playerSearchRequest = 0

    // 滚动时按顶部可见分组同步字母导航，重绘和离页时清理旧状态。
    let updateLetterIndex = () => {}
    let letterFrame = null
    const scheduleLetterIndex = () => {
      if (letterFrame !== null) return
      letterFrame = requestAnimationFrame(() => {
        letterFrame = null
        updateLetterIndex()
      })
    }
    window.addEventListener('scroll', scheduleLetterIndex, { passive: true })
    window.addEventListener('resize', scheduleLetterIndex)
    state.cleanup = () => {
      window.removeEventListener('scroll', scheduleLetterIndex)
      window.removeEventListener('resize', scheduleLetterIndex)
      if (letterFrame !== null) cancelAnimationFrame(letterFrame)
    }

    const load = async () => {
      if (!stage.isConnected) return
      stage.innerHTML = '<div class="page friends-page"><div class="loading">正在加载好友</div></div>'
      try {
        const res = await apiRequest('/friends', { auth: 'required' })
        if (!stage.isConnected) return
        state.incomingFriendsCount = (res.incoming || []).length
        updateTabBadges()

        const draw = () => {
          if (!stage.isConnected) return
          const friends = sortPeopleByName(res.friends || [])
          const sortedSearchResults = sortPeopleByName(searchResults)
          const visibleFriends = friendKeyword
            ? friends.filter(f => f.nickname.toLowerCase().includes(friendKeyword.toLowerCase()))
            : friends

          stage.innerHTML = `
            <div class="page friends-page">
              <div class="error" role="alert" id="f-error" hidden></div>
              ${subview === 'friends' ? `
                <div class="friends-toolbar">
                  <button type="button" class="button-outline friends-request-button" data-size="mini" id="f-open-req">
                    好友申请${res.incoming.length ? `<span class="badge pending">${res.incoming.length}</span><span class="friend-request-dot"></span>` : ''}
                  </button>
                  <button type="button" class="button-primary" data-size="mini" id="f-open-add">添加好友</button>
                </div>
                <div class="search-field" style="margin-bottom:12px">
                  <input id="f-filter" maxlength="20" value="${esc(friendKeyword)}" placeholder="搜索好友昵称">
                </div>
                <div class="friend-index-layout">
                <div class="section friend-index-content">
                  <div class="section-heading"><span class="meta">好友 · ${friends.length} 人</span></div>
                  ${!friends.length ? '<div class="hint">还没有好友</div>' : (!visibleFriends.length ? '<div class="hint">未找到匹配的好友</div>' : visibleFriends.map((item, index) => `
                    ${friendLetterHeading(visibleFriends, index)}
                    <div class="friend-row" style="cursor:pointer" data-fid="${item.id}">
                      ${avatarHtml(item.avatar_url || '', 'friend-avatar')}
                      <div class="friend-name">${esc(item.nickname)}</div>
                    </div>
                  `).join(''))}
                </div>
                ${friendLetterNav(visibleFriends)}
                </div>
              ` : ''}

              ${subview === 'add' ? `
                <div class="search-controls">
                  <div class="search-field">
                    <input id="f-q" maxlength="20" value="${esc(searchKeyword)}" placeholder="输入玩家昵称">
                  </div>
                  <button type="button" class="button-primary" data-size="mini" id="f-do-search">搜索</button>
                </div>
                ${searched ? `
                  <div class="friend-index-layout">
                      <div class="section friend-index-content">
                        ${!sortedSearchResults.length ? '<div class="hint">未找到玩家</div>' : sortedSearchResults.map((item, index) => `
                          ${friendLetterHeading(sortedSearchResults, index)}
                          <div class="friend-row">
                            ${avatarHtml(item.avatar_url || '', 'friend-avatar')}
                            <div class="friend-name">
                              ${esc(item.nickname)}
                              ${item.relationship === 'friends' || item.relationship === 'outgoing' ? `<div class="meta">${item.relationship === 'friends' ? '已是好友' : '已申请'}</div>` : ''}
                            </div>
                            ${item.relationship === 'none' ? `<button type="button" class="button-soft" data-size="mini" data-add-id="${item.id}">添加</button>` : ''}
                            ${item.relationship === 'incoming' ? '<button type="button" class="button-soft" data-size="mini" id="f-goto-in">处理申请</button>' : ''}
                          </div>
                        `).join('')}
                        ${hasMore ? '<div class="hint">匹配较多，请补充昵称</div>' : ''}
                      </div>
                      ${friendLetterNav(sortedSearchResults)}
                    </div>
                ` : ''}
              ` : ''}

              ${subview === 'requests' ? `
                <div class="tabs" style="margin-bottom:12px">
                  <button type="button" class="tab ${reqTab === 'incoming' ? 'selected' : ''}" data-rtab="incoming">收到的${res.incoming.length ? ` (${res.incoming.length})` : ''}</button>
                  <button type="button" class="tab ${reqTab === 'outgoing' ? 'selected' : ''}" data-rtab="outgoing">发出的</button>
                </div>
                <div class="section">
                  ${reqTab === 'incoming' ? (
                    !res.incoming.length ? '<div class="hint">暂无收到的申请</div>' : res.incoming.map(item => `
                      <div>
                        <div class="friend-row" style="border-bottom:0">
                          ${avatarHtml(item.avatar_url || '', 'friend-avatar')}
                          <div class="friend-name">${esc(item.nickname)}</div>
                        </div>
                        <div class="request-actions">
                          <button type="button" class="button-link" data-size="mini" data-dec-id="${item.id}" data-ok="no">拒绝</button>
                          <button type="button" class="button-soft" data-size="mini" data-dec-id="${item.id}" data-ok="yes">接受</button>
                        </div>
                      </div>
                    `).join('')
                  ) : (
                    !res.outgoing.length ? '<div class="hint">暂无发出的申请</div>' : res.outgoing.map(item => `
                      <div class="friend-row">
                        ${avatarHtml(item.avatar_url || '', 'friend-avatar')}
                        <div class="friend-name">${esc(item.nickname)}<div class="meta">等待对方处理</div></div>
                        <button type="button" class="button-link" data-size="mini" data-cancel-id="${item.id}">撤回</button>
                      </div>
                    `).join('')
                  )}
                </div>
              ` : ''}
            </div>
          `

          const letterHeadings = [...stage.querySelectorAll('.friend-letter-heading')]
          const letterButtons = [...stage.querySelectorAll('[data-letter-index]')]
          updateLetterIndex = () => {
            if (!stage.isConnected || !letterHeadings.length) return
            const top = parseFloat(getComputedStyle(letterHeadings[0]).scrollMarginTop) || 0
            let current = letterHeadings[0]
            for (const heading of letterHeadings) {
              if (heading.getBoundingClientRect().top > top + 1) break
              current = heading
            }
            for (const button of letterButtons) {
              const selected = current.id === 'friend-letter-' + (button.dataset.letterIndex === '#' ? 'other' : button.dataset.letterIndex)
              if (selected) button.setAttribute('aria-current', 'location')
              else button.removeAttribute('aria-current')
            }
          }
          updateLetterIndex()
          letterButtons.forEach(button => {
            button.onclick = () => {
              const letter = button.dataset.letterIndex
              stage.querySelector('#friend-letter-' + (letter === '#' ? 'other' : letter)).scrollIntoView({ behavior: 'smooth', block: 'start' })
            }
          })
          const openReq = stage.querySelector('#f-open-req')
          if (openReq) openReq.onclick = () => navigate('#/friends/requests')
          const openAdd = stage.querySelector('#f-open-add')
          if (openAdd) openAdd.onclick = () => navigate('#/friends/add')
          const fFilter = stage.querySelector('#f-filter')
          if (fFilter) {
            let composing = false
            let filterTimer = null
            const filterFriends = () => {
              clearTimeout(filterTimer)
              filterTimer = setTimeout(() => {
                if (composing || stage.querySelector('#f-filter') !== fFilter) return
                if (friendKeyword === fFilter.value) return
                friendKeyword = fFilter.value
                const start = fFilter.selectionStart
                const end = fFilter.selectionEnd
                draw()
                const next = stage.querySelector('#f-filter')
                next.focus()
                next.setSelectionRange(start, end)
              }, 0)
            }
            fFilter.oncompositionstart = () => { composing = true; clearTimeout(filterTimer) }
            fFilter.oncompositionend = () => { composing = false; filterFriends() }
            fFilter.oninput = e => { if (!composing && !e.isComposing) filterFriends() }
            fFilter.onkeydown = e => {
              if (e.key === 'Enter' && !composing && !e.isComposing && e.keyCode !== 229) {
                e.preventDefault()
                filterFriends()
              }
            }
          }
          bindSearchClear(stage, '#f-filter', () => { friendKeyword = ''; draw() })
          stage.querySelectorAll('[data-fid]').forEach(row => {
            row.onclick = () => navigate('#/friend/' + row.dataset.fid)
          })

          const runPlayerSearch = async () => {
            const input = stage.querySelector('#f-q')
            if (!input || playerSearchComposing) return
            setInlineError(stage, '#f-error', '')
            const keyword = input.value.trim()
            searchKeyword = input.value
            const request = ++playerSearchRequest
            if (!keyword) {
              const focused = document.activeElement === input
              searchResults = []
              hasMore = false
              searched = false
              draw()
              if (focused) stage.querySelector('#f-q').focus()
              return
            }
            try {
              const sr = await apiRequest('/players/search?q=' + encodeURIComponent(keyword), { auth: 'required' })
              if (!stage.isConnected) return
              if (request !== playerSearchRequest || playerSearchComposing || stage.querySelector('#f-q') !== input || input.value.trim() !== keyword) return
              const focused = document.activeElement === input
              const start = input.selectionStart
              const end = input.selectionEnd
              searchResults = sr.players || []
              hasMore = !!sr.has_more
              searched = true
              draw()
              if (focused) {
                const next = stage.querySelector('#f-q')
                next.focus()
                next.setSelectionRange(start, end)
              }
            } catch (err) {
              if (request === playerSearchRequest && stage.querySelector('#f-q') === input && !playerSearchComposing && input.value.trim() === keyword) setInlineError(stage, '#f-error', err.message)
            }
          }
          const searchBtn = stage.querySelector('#f-do-search')
          if (searchBtn) {
            const input = stage.querySelector('#f-q')
            const scheduleSearch = () => setTimeout(() => {
              if (!playerSearchComposing && stage.querySelector('#f-q') === input) runPlayerSearch()
            }, 0)
            bindSearchClear(stage, '#f-q', () => { playerSearchComposing = false; runPlayerSearch() })
            searchBtn.onclick = scheduleSearch
            input.oncompositionstart = () => { playerSearchComposing = true }
            input.oncompositionend = () => { playerSearchComposing = false; searchKeyword = input.value }
            input.oninput = () => { searchKeyword = input.value }
            input.onkeydown = e => {
              if (e.key === 'Enter' && !playerSearchComposing && !e.isComposing && e.keyCode !== 229) {
                e.preventDefault()
                scheduleSearch()
              }
            }
          }
          stage.querySelectorAll('[data-add-id]').forEach(btn => {
            btn.onclick = async () => {
              setInlineError(stage, '#f-error', '')
              try {
                await apiRequest('/friends', { method: 'POST', data: { player_id: Number(btn.dataset.addId) }, auth: 'required' })
                if (!stage.isConnected) return
                showToast('已发送申请')
                await runPlayerSearch()
              } catch (err) { setInlineError(stage, '#f-error', err.message) }
            }
          })
          const gotoIn = stage.querySelector('#f-goto-in')
          if (gotoIn) gotoIn.onclick = () => navigate('#/friends/requests')

          stage.querySelectorAll('[data-rtab]').forEach(btn => {
            btn.onclick = () => { reqTab = btn.dataset.rtab; draw() }
          })
          stage.querySelectorAll('[data-dec-id]').forEach(btn => {
            btn.onclick = async () => {
              setInlineError(stage, '#f-error', '')
              try {
                await apiRequest(`/friends/${btn.dataset.decId}`, { method: 'PATCH', data: { accept: btn.dataset.ok === 'yes' }, auth: 'required' })
                if (!stage.isConnected) return
                showToast('操作成功')
                await load()
              } catch (err) { setInlineError(stage, '#f-error', err.message) }
            }
          })
          stage.querySelectorAll('[data-cancel-id]').forEach(btn => {
            btn.onclick = async () => {
              if (!await showModalDialog({ title: '撤回申请', content: '确认撤回这条好友申请？' })) return
              if (!stage.isConnected) return
              setInlineError(stage, '#f-error', '')
              try {
                await apiRequest(`/friends/${btn.dataset.cancelId}`, { method: 'DELETE', auth: 'required' })
                if (!stage.isConnected) return
                showToast('已撤回')
                await load()
              } catch (err) { setInlineError(stage, '#f-error', err.message) }
            }
          })
        }

        draw()
      } catch (err) {
        if (!stage.isConnected) return
        stage.innerHTML = `<div class="page friends-page"><div class="error"><div class="error-title">好友操作未完成</div><div class="error-detail">${esc(err.message)}</div></div></div>`
      }
    }

    await load()
  }

  // 展示本人或他人的资料、任务及记录，处理分页和好友操作。
  async function renderPersonRecordsPage(stage, { self = false, friendId = null, view = 'profile' } = {}) {
    stage.innerHTML = `<div class="page friend-profile-page"><div class="loading">${view === 'profile' ? '正在读取个人主页' : '正在加载详情'}</div></div>`
    let cursor = null
    let records = []
    let tasks = []
    let profile = null

    const uniqueByTask = list => {
      const seen = new Set()
      return list.filter(r => {
        if (seen.has(r.task_id)) return false
        seen.add(r.task_id)
        return true
      })
    }

    const fetchPage = async append => {
      if (!stage.isConnected) return
      if (self && view === 'published') {
        const res = await apiRequest('/tasks?scope=mine', { auth: 'required' })
        if (!stage.isConnected) return
        profile = state.player
        tasks = (res.tasks || []).sort((a, b) => b.id - a.id).map(taskView)
        cursor = null
        return
      }
      const url = (self ? '/me' : `/players/${friendId}/profile`) + (append && cursor ? `?before=${cursor}` : '')
      const res = await apiRequest(url, { auth: 'required' })
      if (!stage.isConnected) return
      profile = res
      cursor = res.next_cursor || null
      const mapped = (res.records || []).map(recordView)
      records = append ? records.concat(mapped) : mapped
      if (view === 'completed') records = uniqueByTask(records)
    }

    const draw = () => {
      if (!stage.isConnected) return
      const shownRecords = view === 'profile' ? records.slice(0, 2) : records
      stage.innerHTML = `
        <div class="page friend-profile-page">
          <div class="error" role="alert" id="person-error" hidden></div>
          ${view === 'profile' ? `
            <div class="section">
              <div class="profile-heading">
                ${avatarHtml(profile.avatar_url || '', 'avatar')}
                <div class="profile-name">
                  <div class="title">${playerNameHtml(profile)}</div>
                  <div class="meta">ID：${profile.id}</div>
                  ${profile.signature ? `<div class="meta profile-signature">${esc(profile.signature)}</div>` : ''}
                </div>
              </div>
              <div class="profile-counts">
                <div><div class="count-value">${profile.completed_task_count}</div><div class="meta">完成任务</div></div>
                <div><div class="count-value">${profile.checkin_count}</div><div class="meta">打卡次数</div></div>
              </div>
            </div>
          ` : ''}

          ${view === 'published' ? `
            <div class="section">
              ${!tasks.length ? '<div class="empty"><div class="title">暂无发布任务</div></div>' : tasks.map(item => `
                <div class="record history-link" data-tid="${item.id}">
                  <div class="history-main">
                    <div class="history-heading">
                      <div class="history-title">${esc(item.title)}</div>
                      <span class="badge ${item.statusClass}">${esc(item.statusText)}</span>
                      <span class="badge ${item.completionClass}">${esc(item.completionText)}</span>
                    </div>
                    <div class="meta history-place">${esc(item.place_name)}</div>
                    <div class="meta">${esc(item.spell)} · ${esc(item.timeText)}</div>
                  </div>
                  <span class="chevron">›</span>
                </div>
              `).join('')}
            </div>
          ` : `
            <div class="section">
              <div class="section-heading history-section-heading">
                ${view === 'profile' ? '<div class="title">成功打卡记录</div>' : ''}
                <span class="meta">${view === 'completed' ? `${profile.completed_task_count} 项` : `共 ${self ? profile.checkin_count : profile.visible_record_count} 次打卡`}</span>
              </div>
              ${!shownRecords.length ? `<div class="empty"><div class="title">${view === 'completed' ? '暂无完成任务' : '暂无打卡记录'}</div></div>` : shownRecords.map(item => `
                <div class="record history-link" data-tid="${item.task_id}">
                  <div class="history-main">
                    <div class="history-heading">
                      <div class="history-title">${esc(item.place_name)}</div>
                      ${view !== 'completed' && item.ordinal > 1 ? `<span class="badge info">本任务第 ${item.ordinal} 次</span>` : ''}
                    </div>
                    <div class="meta history-place">咒语：${esc(item.spell)}</div>
                    <div class="meta">${esc(item.timeText)}</div>
                  </div>
                  <span class="chevron">›</span>
                </div>
              `).join('')}
              ${view === 'profile' ? '<button type="button" class="button-link history-all" id="fp-all">查看全部记录<span class="chevron">›</span></button>' : ''}
              ${view !== 'profile' && cursor ? '<button type="button" class="button-link history-all" id="fp-more">加载更多</button>' : ''}
              ${view !== 'profile' && shownRecords.length && !cursor ? '<div class="list-footer">已显示全部记录</div>' : ''}
            </div>
          `}

          ${view === 'profile' && !self ? (
            profile.relationship === 'friends' ? '<button type="button" class="button-remove-friend" style="width:100%" id="fp-remove">解除好友</button>' :
            profile.relationship === 'outgoing' ? '<button type="button" style="width:100%" disabled>已申请，等待验证</button>' :
            profile.relationship === 'incoming' ? '<button type="button" class="button-primary" style="width:100%" id="fp-accept">接受好友申请</button>' :
            profile.relationship === 'none' ? '<button type="button" class="button-primary" style="width:100%" id="fp-add">添加好友</button>' : ''
          ) : ''}
        </div>
      `

      stage.querySelectorAll('[data-tid]').forEach(el => {
        el.onclick = () => navigate('#/task/' + el.dataset.tid)
      })
      const allBtn = stage.querySelector('#fp-all')
      if (allBtn) allBtn.onclick = () => navigate(`#/friend/${friendId}/records`)
      const moreBtn = stage.querySelector('#fp-more')
      if (moreBtn) moreBtn.onclick = async () => {
        moreBtn.disabled = true
        setInlineError(stage, '#person-error', '')
        try { await fetchPage(true); draw() }
        catch (err) { if (stage.isConnected) { setInlineError(stage, '#person-error', err.message); moreBtn.disabled = false } }
      }
      const addBtn = stage.querySelector('#fp-add')
      if (addBtn) addBtn.onclick = async () => {
        setInlineError(stage, '#person-error', '')
        addBtn.disabled = true
        try {
          await apiRequest('/friends', { method: 'POST', data: { player_id: friendId }, auth: 'required' })
          if (!stage.isConnected) return
          showToast('好友申请已发送')
          await fetchPage(false)
          draw()
        } catch (err) { addBtn.disabled = false; setInlineError(stage, '#person-error', err.message) }
      }
      const acceptBtn = stage.querySelector('#fp-accept')
      if (acceptBtn) acceptBtn.onclick = async () => {
        setInlineError(stage, '#person-error', '')
        acceptBtn.disabled = true
        try {
          await apiRequest(`/friends/${friendId}`, { method: 'PATCH', data: { accept: true }, auth: 'required' })
          if (!stage.isConnected) return
          showToast('已成为好友')
          refreshCounts()
          await fetchPage(false)
          draw()
        } catch (err) { acceptBtn.disabled = false; setInlineError(stage, '#person-error', err.message) }
      }
      const rmBtn = stage.querySelector('#fp-remove')
      if (rmBtn) {
        rmBtn.onclick = async () => {
          if (!await showModalDialog({ title: '解除好友', content: `确认解除与“${profile.nickname}”的好友关系？`, confirmText: '解除', danger: true })) return
          if (!stage.isConnected) return
          try {
            await apiRequest(`/friends/${friendId}`, { method: 'DELETE', auth: 'required' })
            if (!stage.isConnected) return
            showToast('已解除好友')
            navigate('#/friends')
          } catch (err) { setInlineError(stage, '#person-error', err.message) }
        }
      }
    }

    try {
      await fetchPage(false)
      draw()
    } catch (err) {
      if (!stage.isConnected) return
      stage.innerHTML = `<div class="page friend-profile-page"><div class="error"><div class="error-title">操作未完成</div><div class="error-detail">${esc(err.message)}</div></div></div>`
    }
  }

  // ==================== 打卡排行：统计指标与分页榜单 ====================
  // 展示本人排名和分页榜单，支持切换指标及进入用户资料。
  async function renderRankingsPage(stage, page = 1) {
    const metric = state.rankingsMetric
    const metricText = metric === 'checkins' ? '累计打卡次数' : '完成任务数'
    stage.innerHTML = '<div class="page rankings-page"><div class="loading">正在读取排行</div></div>'
    try {
      const res = await apiRequest(`/rankings?metric=${metric}&page=${page}`, { auth: 'required' })
      if (!stage.isConnected) return
      const myRank = res.my_rank
      const players = res.players || []
      const myId = state.player && state.player.id
      stage.innerHTML = `
        <div class="page rankings-page">
          <div class="tabs metric-tabs" style="margin-bottom:12px">
            <button type="button" class="tab ${metric === 'completed_tasks' ? 'selected' : ''}" data-m="completed_tasks">完成任务</button>
            <button type="button" class="tab ${metric === 'checkins' ? 'selected' : ''}" data-m="checkins">累计打卡</button>
          </div>
          <div class="section my-rank">
            <div><div class="meta">我的排名</div><div class="rank-value ${myRank ? '' : 'unranked'}">${myRank ? myRank.rank : '暂未上榜'}</div></div>
            <div class="my-count"><div class="meta">${esc(metricText)}</div><div class="rank-value">${myRank ? myRank.score : 0}</div></div>
          </div>
          ${players.length ? `
            <div class="section ranking-list">
              ${players.slice(0, 10).map(item => `
                <button type="button" class="ranking-row ${item.id === myId ? 'current-player' : ''}" data-player-id="${item.id}">
                  <div class="rank-number">
                    <span class="rank-badge ${item.rank <= 3 ? 'rank-medal rank-medal-' + item.rank : ''}"><span class="rank-digit">${item.rank}</span></span>
                  </div>
                  <div class="rank-player">
                    ${avatarHtml(item.avatar_url || '')}
                    <div class="rank-name">${esc(item.nickname)}${item.id === myId ? '<span class="badge active current-label">我</span>' : ''}</div>
                  </div>
                  <div class="rank-score">${item.score}</div>
                </button>
              `).join('')}
              ${res.total_count > 10 ? `
                <div class="ranking-pagination">
                  <button type="button" class="button-link" data-size="mini" id="rk-prev" ${page <= 1 ? 'disabled' : ''}>上一页</button>
                  <span class="meta">${page} / ${Math.ceil(res.total_count / 10)}</span>
                  <button type="button" class="button-link" data-size="mini" id="rk-next" ${page * 10 >= res.total_count ? 'disabled' : ''}>下一页</button>
                </div>
              ` : ''}
            </div>
          ` : `
            <div class="empty">
              <div class="title">还没有人上榜</div>
              <div class="meta">成功打卡后留下您的名次</div>
              <button type="button" class="button-primary" id="rk-tasks">查看任务</button>
            </div>
          `}
        </div>
      `
      stage.querySelectorAll('[data-m]').forEach(btn => {
        btn.onclick = () => {
          state.rankingsMetric = btn.dataset.m
          renderRankingsPage(stage)
        }
      })
      stage.querySelectorAll('[data-player-id]').forEach(row => {
        row.onclick = () => navigate(Number(row.dataset.playerId) === myId ? '#/profile' : '#/friend/' + row.dataset.playerId)
      })
      const prev = stage.querySelector('#rk-prev')
      if (prev) prev.onclick = () => renderRankingsPage(stage, page - 1)
      const next = stage.querySelector('#rk-next')
      if (next) next.onclick = () => renderRankingsPage(stage, page + 1)
      const rkTasks = stage.querySelector('#rk-tasks')
      if (rkTasks) rkTasks.onclick = () => navigate('#/tasks')
    } catch (err) {
      if (!stage.isConnected) return
      stage.innerHTML = `<div class="page rankings-page"><div class="error"><div class="error-title">未能加载打卡排行</div><div class="error-detail">${esc(err.message)}</div></div></div>`
    }
  }

  // ==================== 页面路由、资源清理与事件绑定 ====================
  // 切换哈希路由，目标与当前地址相同时主动刷新页面。
  function navigate(hash) {
    if (window.location.hash === hash) route()
    else window.location.hash = hash
  }

  // 处理离开确认和资源清理，为本次访问创建独立容器后分发渲染。
  function route() {
    if (state.beforeLeave && !state.beforeLeave()) {
      window.history.replaceState(null, '', currentRouteHash)
      return
    }
    currentRouteHash = window.location.hash || '#/map'
    if (typeof state.cleanup === 'function') {
      try { state.cleanup() } catch (_) {}
      state.cleanup = null
    }
    const raw = (window.location.hash || '#/map').replace(/^#\/?/, '')
    const parts = raw.split('/').filter(Boolean)
    const head = parts[0] || 'map'

    const mapPage = document.getElementById('page-map')
    // 替换本次访问的容器，旧请求持有的脱离文档节点无法重画当前页面。
    const previousStage = document.getElementById('page-stage')
    const stage = previousStage.cloneNode(false)
    previousStage.replaceWith(stage)

    if (head === 'map') {
      state.map.selectedId = null
      mapPage.hidden = false
      stage.hidden = true
      stage.innerHTML = ''
      updateHeaderAndTabs({ title: 'BIT 声控打卡', activeTab: 'map', showBack: false })
      ensureHomeMap(true)
      loadMapData()
      if (!state.position) triggerMapLocate()
      else syncHomeUserDot()
      return
    }

    mapPage.hidden = true
    stage.hidden = false
    window.scrollTo(0, 0)

    if (head === 'tasks') {
      updateHeaderAndTabs({ title: 'BIT 声控打卡', activeTab: 'tasks', showBack: false })
      renderTasksPage(stage)
    } else if (head === 'profile') {
      updateHeaderAndTabs({ title: 'BIT 声控打卡', activeTab: 'profile', showBack: false })
      renderProfilePage(stage)
    } else if (head === 'notifications') {
      updateHeaderAndTabs({ title: '消息通知', showBack: true })
      renderNotificationsPage(stage)
    } else if (head === 'profile-edit') {
      updateHeaderAndTabs({ title: '个人资料', activeTab: 'profile', showBack: true })
      renderProfileEditPage(stage)
    } else if (head === 'settings') {
      const section = parts[1]
      const titles = { password: '修改密码', permissions: '检查权限', help: '使用帮助', feedback: '问题反馈', privacy: '隐私说明', admin: '管理功能', announcements: '发布系统消息', reviews: '用户资料审查' }
      updateHeaderAndTabs({ title: titles[section] || '设置', activeTab: 'profile', showBack: true })
      if (section === 'password') renderPasswordPage(stage)
      else if (section === 'permissions') renderPermissionsPage(stage)
      else if (section === 'feedback') renderFeedbackPage(stage)
      else if (section === 'admin') renderAdminPage(stage)
      else if (section === 'reviews') renderProfileReviewsPage(stage)
      else if (section === 'announcements') renderAnnouncementPage(stage)
      else if (section === 'help' || section === 'privacy') renderSettingsTextPage(stage, section)
      else renderSettingsPage(stage)
    } else if (head === 'rankings') {
      updateHeaderAndTabs({ title: '打卡排行', activeTab: 'profile', showBack: true })
      renderRankingsPage(stage)
    } else if (head === 'friends') {
      const sub = parts[1] || 'friends'
      const titles = { friends: '我的好友', add: '添加好友', requests: '好友申请' }
      updateHeaderAndTabs({ title: titles[sub] || '我的好友', activeTab: 'profile', showBack: true })
      renderFriendsPage(stage, sub)
    } else if (head === 'friend' && parts[1]) {
      const view = parts[2] === 'records' ? 'records' : 'profile'
      updateHeaderAndTabs({ title: view === 'records' ? '成功打卡记录' : '个人主页', activeTab: 'profile', showBack: true })
      renderPersonRecordsPage(stage, { self: false, friendId: Number(parts[1]), view })
    } else if (head === 'me-list' && parts[1]) {
      const view = parts[1]
      const titles = { records: '我的打卡记录', published: '发布任务', completed: '完成任务' }
      updateHeaderAndTabs({ title: titles[view] || '我的记录', activeTab: 'profile', showBack: true })
      renderPersonRecordsPage(stage, { self: true, view })
    } else if (head === 'create') {
      updateHeaderAndTabs({ title: 'BIT 声控打卡', activeTab: 'tasks', showBack: true })
      renderCreatePage(stage, null)
    } else if (head === 'edit' && parts[1]) {
      updateHeaderAndTabs({ title: '编辑任务', activeTab: 'tasks', showBack: true })
      renderCreatePage(stage, Number(parts[1]))
    } else if (head === 'task' && parts[1]) {
      updateHeaderAndTabs({ title: 'BIT 声控打卡', activeTab: 'tasks', showBack: true })
      renderTaskDetailPage(stage, Number(parts[1]))
    } else {
      navigate('#/map')
    }
  }

  // 限制页面缩放，保留交互地图手势并放行选色区域连续点击。
  function preventNonMapZoom() {
    const inZoomableMap = target => !!(target && target.closest && target.closest('#home-map, #pm-map'))
    document.addEventListener('gesturestart', e => {
      if (!inZoomableMap(e.target)) e.preventDefault()
    }, { passive: false })
    document.addEventListener('gesturechange', e => {
      if (!inZoomableMap(e.target)) e.preventDefault()
    }, { passive: false })
    document.addEventListener('gestureend', e => {
      if (!inZoomableMap(e.target)) e.preventDefault()
    }, { passive: false })
    document.addEventListener('touchmove', e => {
      if (e.touches && e.touches.length > 1 && !inZoomableMap(e.target)) {
        e.preventDefault()
      }
    }, { passive: false })
    let lastTouchEnd = 0
    document.addEventListener('touchend', e => {
      if (inZoomableMap(e.target) || e.target.closest('[data-color-controls]')) return
      const now = Date.now()
      if (now - lastTouchEnd <= 300) e.preventDefault()
      lastTouchEnd = now
    }, { passive: false })
  }

  // 绑定导航、地图与浏览器事件，启动账号、通知和页面初始化。
  function init() {
    preventNonMapZoom()
    renderTopAccountSlot()
    document.querySelectorAll('[data-tab]').forEach(btn => {
      btn.onclick = () => navigate('#/' + btn.dataset.tab)
    })
    document.getElementById('nav-back-btn').onclick = () => {
      if (window.history.length > 1) window.history.back()
      else navigate('#/map')
    }
    document.getElementById('map-publish-btn').onclick = () => navigate('#/create')
    document.getElementById('map-filter-btn').onclick = () => {
      state.map.filtersOpen = !state.map.filtersOpen
      renderMapPage()
    }
    document.getElementById('map-locate-btn').onclick = () => triggerMapLocate()

    window.addEventListener('hashchange', route)
    window.addEventListener('focus', refreshNotificationCount)
    document.addEventListener('visibilitychange', () => { if (!document.hidden) refreshNotificationCount() })
    setInterval(() => { if (!document.hidden) refreshNotificationCount() }, 30000)
    window.addEventListener('resize', () => {
      if (homeMap && !document.getElementById('page-map').hidden) {
        renderMapPage()
      }
    })
    if (!state.player) {
      ensureDeviceLogin().then(player => {
        if (player) {
          refreshCounts()
          route()
        }
      })
    }
    refreshCounts()
    route()
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init)
  else init()
})()
