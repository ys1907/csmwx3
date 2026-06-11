const util = require('../../utils/util.js')
const foodsData = require('../../data/foods.js')
const { DING_SOUND } = require('../../data/sounds.js')
const { safeGet, safeSet } = require('../../utils/storage.js')
const foodLogic = require('../../utils/foodLogic.js')
const foodRepo = require('../../utils/foodRepo.js')
const {
  STORAGE_KEYS,
  SCENE_OPTIONS,
  BUDGET_OPTIONS,
  TIME_OPTIONS,
  TASTE_OPTIONS,
  AVOID_TAG_OPTIONS,
  CATEGORY_OPTIONS,
  RARITY_LABEL,
  RARITY_ORDER,
} = require('../../data/options.js')

const STORAGE_FLUSH_DELAY_MS = 250

// 四档揭晓时序权威表（ms）。WXSS 各 keyframes 的 animation-duration/delay 注释必须回指此表。
// 结构：cranking 固定 800；drop 600；dim 300；wobble = 次数×550；burst 500。
// KOI 的 pause(假结束停顿)=700、leak(缝漏金光)=500、第4摇 550 已计入 total。
const REVEAL_TIMELINE = {
  R:   { cranking: 800, total: 800 + 600 + 300 + 2 * 550 + 500 },          // 3300
  SR:  { cranking: 800, total: 800 + 600 + 300 + 3 * 550 + 500 },          // 3850
  SSR: { cranking: 800, total: 800 + 600 + 300 + 3 * 550 + 250 + 500 },    // 4100（+250 顿挫）
  KOI: { cranking: 800, total: 800 + 600 + 300 + 3 * 550 + 700 + 500 + 550 + 500 }, // 5600
}
const FAST_REVEAL_FACTOR = 0.5      // 同会话第2抽起 / 设置开启「快速揭晓」
const REDUCED_TOTAL_MS = 900        // 「减少动效」开关下统一压缩总时长
const SKIP_LOCK_MS = 600            // 演出前 0.6s 不可跳过

// 图鉴里程碑称号（按已点亮菜数，单位=道，与分册「全部」口径一致）
const DEX_MILESTONES = [
  { n: 10, title: '初探食客' },
  { n: 30, title: '资深食客' },
  { n: 50, title: '美食家' },
  { n: 100, title: '传说食神' },
]

Page({
  data: {
    // ===== 顶层导航 =====
    activeTab: 'home',          // home=推荐(盲盒) | mine=我的
    // ===== 扭蛋状态机 =====
    boxPhase: 'idle',            // idle | cranking | revealing | revealed | closed(打烊)
    revealRarity: '', revealShell: '',
    currentRarity: '', currentShell: '',     // 揭晓后定格，供卡面/分享使用
    rarityLabel: '',
    fastReveal: false,
    quotaRemaining: 15, quotaRefreshText: '',
    calendarDays: 0, fortuneTickets: 0,
    settings: { fastReveal: false, reduceMotion: false, anniversaries: [] },
    currentResult: null,
    currentResultIsFav: false,
    resultReason: '',
    // ===== 头部 / 启动 =====
    headerDate: '',
    showIntro: true,
    introFading: false,
    darkMode: false,
    // ===== 筛选 =====
    filters: { sceneIdx: 0, budgetIdx: 0, timeIdx: 0, tasteIdx: 0, avoid: '' },
    excludeRecent: true,
    requireMeal: true,
    filterSummary: '未筛选',
    hasActiveFilters: false,
    showFilterSheet: false,
    showPickerSheet: false,
    pickerTitle: '',
    pickerOptions: [],
    pickerType: '',
    pickerActiveIdx: 0,
    sceneOptions: SCENE_OPTIONS,
    budgetOptions: BUDGET_OPTIONS,
    timeOptions: TIME_OPTIONS,
    tasteOptions: TASTE_OPTIONS,
    avoidOptions: AVOID_TAG_OPTIONS,
    // ===== 凑一桌 =====
    comboResult: [],
    showCombo: false,
    comboClosing: false,
    // ===== 我的 =====
    mineProfile: null,
    mineStreak: null,
    mineHistory: [],
    mineFavorites: [],
    mineDex: [],
    mineDexView: [],            // 按选中分册过滤后的网格数据（mineDex 仍承担「已点亮」计数）
    dexBooks: [],               // 分册书架：[{ cat, lit, total }]，首项恒为「全部」
    dexBookIdx: 0,
    dexMilestone: null,         // { current, next: {n,title}|null, earned: '' }
    showDexDetail: false,
    dexDetail: null,            // { name, emoji, dexNo, cards: [{tier,label,shell,dateStr}] }
    showSettingsSheet: false,
    showRulesSheet: false,
    // ===== 分享 =====
    shareCanvasMounted: false,
  },

  // ========== 生命周期 ==========

  onLoad() {
    this._isPageVisible = true
    this._introStartTs = Date.now()
    this.initData()
    const baseInfo = (wx.getAppBaseInfo && wx.getAppBaseInfo()) || {}
    this.setData({ darkMode: baseInfo.theme === 'dark' })
    // wx.onThemeChange 无返回值，解绑必须用 wx.offThemeChange(listener)
    this._themeListener = (res) => {
      const darkMode = res.theme === 'dark'
      if (this._isPageVisible) this.setData({ darkMode })
      else this._pendingDarkMode = darkMode
    }
    if (wx.onThemeChange) wx.onThemeChange(this._themeListener)
    this._introMaxTimer = setTimeout(() => this.finishIntro(true), 1800)
  },

  onShow() {
    this._isPageVisible = true
    if (this._everShown) this.refreshFromStorage()
    this._everShown = true
    if (typeof this._pendingDarkMode === 'boolean') {
      this.setData({ darkMode: this._pendingDarkMode })
      this._pendingDarkMode = null
    }
    this.resumePausedTasks()
    this.refreshQuotaView()
  },

  onHide() {
    this._isPageVisible = false
    this.flushPendingWrites()
    this.pauseActiveTasks()
    this.settleInterruptedSheets()
    this.releaseShareCanvas()
    this.clearTimer('_dingEchoTimer')
    this.stopAudio()
  },

  onUnload() {
    this._isPageVisible = false
    this.flushPendingWrites()
    this.clearTimer('_crankTimer')
    this.clearTimer('_revealTimer')
    this.clearTimer('_hapticTimer')
    this.clearTimer('_introDelayTimer')
    this.clearTimer('_introMaxTimer')
    this.clearTimer('_introFadeTimer')
    this.clearTimer('_comboCloseTimer')
    this.clearTimer('_storageFlushTimer')
    this.clearTimer('_shareMountTimer')
    this.clearTimer('_dingEchoTimer')
    this.releaseShareCanvas(false)
    this.stopAudio()
    if (this._dingAudio) { this._dingAudio.destroy(); this._dingAudio = null }
    if (this._themeListener && wx.offThemeChange) { wx.offThemeChange(this._themeListener) }
    this._themeListener = null
  },

  onShareAppMessage() {
    const { currentResult } = this.data
    const title = currentResult ? `到底该吃啥？我抽到了「${currentResult.name}」` : '到底该吃啥'
    const fallback = { title, path: '/pages/index/index' }
    // 不传 imageUrl 时微信默认截当前页面顶部 5:4 当分享图（效果差）；
    // 用离屏 canvas 现画一张定制封面，3 秒内完成即生效，失败/超时自动回退 fallback
    return {
      ...fallback,
      promise: this.buildShareCover(currentResult)
        .then(imageUrl => ({ ...fallback, imageUrl }))
        .catch(() => fallback),
    }
  },

  // 绘制 5:4 转发封面（500×400）：有结果=多巴胺底 + 白卡 + 稀有度章；无结果=简笔扭蛋机。
  // 复用按需挂载的 #shareCanvas，保留 3 秒超时回退（见 onShareAppMessage）。
  buildShareCover(food) {
    return new Promise((resolve, reject) => {
      if (this._shareBusy) { reject(new Error('share canvas busy')); return }
      this._shareRequestId = (this._shareRequestId || 0) + 1
      this.setData({ shareCanvasMounted: true }, () => {
        const start = () => {
          const query = wx.createSelectorQuery()
          query.select('#shareCanvas').fields({ node: true }).exec((res) => {
            if (!res[0] || !res[0].node) { this.releaseShareCanvas(); reject(new Error('no canvas')); return }
            try {
              const canvas = res[0].node
              this._shareCanvasNode = canvas
              const ctx = canvas.getContext('2d')
              // dpr 封顶 2：高分屏 3x 下 500×400 也只画 1000×800，内存/耗时减半，肉眼无差
              const dpr = Math.min((wx.getWindowInfo && wx.getWindowInfo().pixelRatio) || 2, 2)
              const w = 500, h = 400
              canvas.width = w * dpr
              canvas.height = h * dpr
              ctx.scale(dpr, dpr)
              const rarity = food ? this.data.currentRarity : ''
              const isDark = rarity === 'KOI'
              const pal = foodLogic.cardPalette(rarity, this.data.currentShell)
              const ink = isDark ? '#060509' : '#2B2B2B'
              // 页面底：多巴胺黄 / KOI 深底
              ctx.fillStyle = isDark ? '#1E1B22' : '#FFD43D'
              ctx.fillRect(0, 0, w, h)
              if (food) {
                // 居中白卡：先偏移 8px 纯黑硬投影，再卡底 + 8px 墨边
                const cx = 70, cy = 44, cw = 360, ch = 312, cr = 20
                ctx.fillStyle = '#000000'
                ctx.beginPath(); this.drawRoundRect(ctx, cx + 8, cy + 8, cw, ch, cr); ctx.fill()
                ctx.fillStyle = pal.cardBg
                ctx.beginPath(); this.drawRoundRect(ctx, cx, cy, cw, ch, cr); ctx.fill()
                ctx.lineWidth = 8
                ctx.strokeStyle = ink
                ctx.beginPath(); this.drawRoundRect(ctx, cx, cy, cw, ch, cr); ctx.stroke()
                ctx.textAlign = 'center'
                // 顶部小稀有度章：barFrom 圆角条 + RARITY_LABEL 白字
                const label = RARITY_LABEL[rarity] || ''
                if (label) {
                  ctx.font = 'bold 22px sans-serif'
                  const bw = Math.max(76, ctx.measureText(label).width + 40)
                  ctx.fillStyle = pal.barFrom
                  ctx.beginPath(); this.drawRoundRect(ctx, 250 - bw / 2, 66, bw, 36, 18); ctx.fill()
                  ctx.fillStyle = '#FFFFFF'
                  ctx.textBaseline = 'middle'
                  ctx.fillText(label, 250, 84)
                  ctx.textBaseline = 'alphabetic'
                }
                ctx.font = '110px sans-serif'
                ctx.fillText(food.emoji, 250, 230)
                ctx.fillStyle = pal.nameColor
                ctx.font = 'bold 40px sans-serif'
                ctx.fillText(this.fitText(ctx, food.name, 320), 250, 320)
              } else {
                // 无结果（idle 分享）：简笔扭蛋机三笔（白圆顶 + 白方身 + 红圆钮，全部墨边）
                ctx.lineWidth = 6
                ctx.strokeStyle = '#2B2B2B'
                ctx.fillStyle = '#FFFFFF'
                ctx.beginPath(); ctx.arc(250, 152, 62, Math.PI, Math.PI * 2); ctx.closePath(); ctx.fill(); ctx.stroke()
                ctx.beginPath(); this.drawRoundRect(ctx, 192, 152, 116, 88, 14); ctx.fill(); ctx.stroke()
                ctx.fillStyle = '#E5484D'
                ctx.beginPath(); ctx.arc(250, 196, 16, 0, Math.PI * 2); ctx.fill(); ctx.stroke()
                ctx.textAlign = 'center'
                ctx.fillStyle = '#2B2B2B'
                ctx.font = 'bold 36px sans-serif'
                ctx.fillText('到底该吃啥', 250, 308)
                ctx.font = '22px sans-serif'
                ctx.fillText('轻触揭晓今天的命运', 250, 348)
              }
              wx.canvasToTempFilePath({
                canvas,
                success: (r2) => { this.releaseShareCanvas(); resolve(r2.tempFilePath) },
                fail: (err) => { this.releaseShareCanvas(); reject(err) },
              })
            } catch (e) {
              this.releaseShareCanvas()
              reject(e)
            }
          })
        }
        if (wx.nextTick) wx.nextTick(start)
        else setTimeout(start, 0)
      })
    })
  },

  clearTimer(name) {
    if (!this[name]) return
    clearTimeout(this[name])
    this[name] = null
  },

  stopAudio() {
    if (this._dingAudio) this._dingAudio.stop()
  },

  // 后台时把正在退出的凑一桌 Sheet 收尾，避免回前台残留
  settleInterruptedSheets() {
    this.clearTimer('_comboCloseTimer')
    if (this.data.comboClosing) {
      this.setData({ showCombo: false, comboClosing: false })
    }
  },

  // 揭晓动画途中切后台：记住待揭晓内容并暂停定时器，回前台直接揭晓
  pauseActiveTasks() {
    this.stopRevealHaptics()
    if ((this.data.boxPhase === 'cranking' || this.data.boxPhase === 'revealing') && this._pendingReveal) {
      this._pausedReveal = this._pendingReveal
      this.clearTimer('_crankTimer')
      this.clearTimer('_revealTimer')
    }
  },

  // 震动统一入口：老机型（如 iPhone 6s 及以下）不支持 type 触感引擎时 vibrateShort 走 fail——
  // 标记后降级用 vibrateLong 兜底（脉冲场景不兜底：400ms 长震连发体验极差）。
  // 注意：API 成功但真机无感多为系统级开关（iOS 静音拨片/系统触感反馈/低电量模式；Android 勿扰/省电/静音）。
  vibrate(type, isPulse) {
    if (this._vibrateUnsupported) {
      if (!isPulse && wx.vibrateLong) wx.vibrateLong()
      return
    }
    if (!wx.vibrateShort) return
    wx.vibrateShort({
      type,
      fail: () => {
        this._vibrateUnsupported = true
        if (!isPulse && wx.vibrateLong) wx.vibrateLong()
      },
    })
  },

  // 分段震动计划（与 REVEAL_TIMELINE 对齐，乘以当次演出时间系数）；KOI 含假结束静默段。
  startRevealHaptics(rarity) {
    this.stopRevealHaptics()
    if (!wx.vibrateShort) return
    const T = REVEAL_TIMELINE[rarity]
    if (!T) return
    const f = this._revealFactor || 1
    const wobbleStart = T.cranking + 600 + 300
    const plan = []
    const wobbles = rarity === 'R' ? 2 : 3
    for (let i = 0; i < wobbles; i++) plan.push({ at: wobbleStart + i * 550, type: 'light' })
    if (rarity === 'SSR') plan.push({ at: wobbleStart + 3 * 550 + 250, type: 'medium' })       // 顿挫
    if (rarity === 'KOI') plan.push({ at: wobbleStart + 3 * 550 + 700 + 500, type: 'medium' }) // 漏光后第4摇
    const startTs = Date.now()
    const next = () => {
      this._hapticTimer = null
      const elapsed = Date.now() - startTs
      const upcoming = plan.find(s => s.at * f > elapsed)
      if (!upcoming) return
      this._hapticTimer = setTimeout(() => { this.vibrate(upcoming.type, true); next() }, upcoming.at * f - elapsed)
    }
    next()
  },

  stopRevealHaptics() {
    this.clearTimer('_hapticTimer')
  },

  resumePausedTasks() {
    if (this._pausedReveal) {
      this._pendingReveal = this._pausedReveal
      this._pausedReveal = null
      this.finishReveal()
    }
  },

  // ========== 初始化 ==========

  initData() {
    this._foods = foodRepo.loadFoods(foodsData)
    this._filteredCache = null
    this._cacheKey = ''
    this._nameIndex = null
    this._foodsRev = foodRepo.getFoodsRev()

    this._history = safeGet(STORAGE_KEYS.history, [])
    this._favorites = safeGet(STORAGE_KEYS.favorites, [])
    this._cooldownFamilyPicks = safeGet(STORAGE_KEYS.cooldownFamilyPicks, {})
    this._ssrPity = safeGet(STORAGE_KEYS.ssrPity, 0)
    this._ssrCollection = safeGet(STORAGE_KEYS.ssrCollection, [])
    this._drawQuota = safeGet(STORAGE_KEYS.drawQuota, null)
    this._calendar = safeGet(STORAGE_KEYS.fortuneCalendar, null)
    this._tickets = safeGet(STORAGE_KEYS.fortuneTicket, 0)
    this._ticketGrantDay = safeGet(STORAGE_KEYS.ticketGrantDay, '')
    this._settings = safeGet(STORAGE_KEYS.settings, { fastReveal: false, reduceMotion: false, anniversaries: [] })
    this._totalDraws = safeGet(STORAGE_KEYS.totalDraws, 0)
    this._lastShell = safeGet(STORAGE_KEYS.lastShell, {})

    // 断签清签：进入应用即结算（只取「清零」分支；发放只在 onConfirmEat 真实记账时评估，
    // 否则第 7 天发签后次日未决定前 streak 仍是 7，每次冷启动都会误发一张）
    const grant0 = foodLogic.evaluateTicketGrant(this._history, { tickets: this._tickets, lastGrantDay: this._ticketGrantDay })
    if (!grant0.granted && grant0.tickets !== this._tickets) { this._tickets = grant0.tickets; safeSet(STORAGE_KEYS.fortuneTicket, this._tickets) }

    this.setData({ headerDate: util.formatDate(new Date(), true), settings: this._settings }, () => {
      this.updateFilterSummary()
      this.refreshQuotaView()
      this.finishIntro()
    })
  },

  finishIntro(force) {
    if (!this.data.showIntro || this.data.introFading) return
    const elapsed = Date.now() - (this._introStartTs || Date.now())
    const MIN_INTRO_MS = 600
    if (!force && elapsed < MIN_INTRO_MS) {
      this._introDelayTimer = setTimeout(() => this.finishIntro(true), MIN_INTRO_MS - elapsed)
      return
    }
    this.setData({ introFading: true })
    this._introFadeTimer = setTimeout(() => {
      this.setData({ showIntro: false, introFading: false })
    }, 300)
  },

  refreshFromStorage() {
    const rev = foodRepo.getFoodsRev()
    if (rev !== this._foodsRev) {
      this._foods = foodRepo.loadFoods(foodsData)
      this._nameIndex = null
      this._foodsRev = rev
    }
    this._history = safeGet(STORAGE_KEYS.history, [])
    this._favorites = safeGet(STORAGE_KEYS.favorites, [])
    this.invalidateCache()
  },

  // ========== 存储（延迟合并写入） ==========

  queueStorageWrite(key, value) {
    if (!this._pendingStorageWrites) this._pendingStorageWrites = {}
    this._pendingStorageWrites[key] = value
    this.clearTimer('_storageFlushTimer')
    this._storageFlushTimer = setTimeout(() => {
      this._storageFlushTimer = null
      this.flushPendingWrites()
    }, STORAGE_FLUSH_DELAY_MS)
  },

  flushPendingWrites() {
    this.clearTimer('_storageFlushTimer')
    const writes = this._pendingStorageWrites
    this._pendingStorageWrites = null
    if (!writes) return
    Object.keys(writes).forEach(key => safeSet(key, writes[key]))
  },

  // ========== 过滤与缓存（实例缓存，不经 setData） ==========

  invalidateCache() {
    this._filteredCache = null
    this._cacheKey = ''
  },

  // opts.requireMeal 可覆盖页面默认（凑一桌传 false 放行配菜/汤品）；缓存键含 r 字段，两种池互不串。
  // 过滤与四级回退的决策逻辑在 foodLogic.filterFoodsWithFallback，这里只负责读 data、拼缓存键、查/存缓存。
  getFilteredFoods(opts) {
    const { filters, excludeRecent } = this.data
    const requireMeal = (opts && typeof opts.requireMeal === 'boolean') ? opts.requireMeal : this.data.requireMeal
    const history = this._history || []
    const now = Date.now()
    const mealPeriod = foodLogic.inferMealPeriod(now)
    let recentPart = ''
    if (excludeRecent) {
      recentPart = history
        .filter(h => { const d = new Date(h.date).getTime(); return !Number.isNaN(d) && now - d <= foodLogic.THREE_DAYS })
        .map(h => h.name).join('\x00')
    }
    const key = JSON.stringify({ s: filters.sceneIdx, b: filters.budgetIdx, t: filters.timeIdx, ta: filters.tasteIdx, a: filters.avoid, e: excludeRecent, r: requireMeal, m: mealPeriod, h: recentPart })
    if (this._filteredCache && this._cacheKey === key) return this._filteredCache

    // 注入场景名以启用渠道硬过滤（剔除该场景下可得性为低/极低的菜）
    const sceneName = filters.sceneIdx > 0 ? SCENE_OPTIONS[filters.sceneIdx] : null
    const baseFilters = { ...filters, requireMeal, scene: sceneName }
    const result = foodLogic.filterFoodsWithFallback(this._foods, baseFilters, mealPeriod, { excludeRecent, history, now })
    this._filteredCache = result
    this._cacheKey = key
    return result
  },

  buildPrefs() {
    const favorites = this._favorites || []
    const history = this._history || []
    const favoriteSet = new Set(favorites.map(f => f.name))
    const tasteCounts = {}
    const bump = tags => (tags || []).forEach(t => { tasteCounts[t] = (tasteCounts[t] || 0) + 1 })
    const nameIndex = this._nameIndex || (this._nameIndex = new Map(this._foods.map(f => [f.name, f])))
    // 收藏是历史快照，tags 可能还是旧词表——优先按名字反查当前菜库的归一 tags；
    // 反查不到（孤儿收藏）时快照 tags 也要过词表归一，否则旧词计数器对归一菜库永不命中
    favorites.forEach(f => { const cur = nameIndex.get(f.name); bump(cur ? cur.tags : util.normalizeTags(f.tags)) })
    history.forEach(h => { const f = nameIndex.get(h.name); if (f) bump(f.tags) })
    return {
      favoriteSet,
      tasteCounts,
      rejectedSet: this._rejected || (this._rejected = new Set()),
      cooldownFamilyPicks: this._cooldownFamilyPicks || {},
    }
  },

  buildCtx() {
    const { filters } = this.data
    const scene = filters.sceneIdx > 0 ? SCENE_OPTIONS[filters.sceneIdx] : null
    // 季节弱信号：按当前月份注入 weatherTags（纯本地，零依赖）
    const weatherTags = foodLogic.inferSeason()
    return { scene, weatherTags, now: Date.now() }
  },

  noteRejected(food) {
    if (!food) return
    if (!this._rejected) this._rejected = new Set()
    this._rejected.add(food.name)
  },

  candidatePool(base) {
    let pool = base || this.getFilteredFoods()
    if (this._rejected && this._rejected.size > 0 && pool.length > 1) {
      const without = pool.filter(f => !this._rejected.has(f.name))
      if (without.length > 0) pool = without
    }
    return pool
  },

  pickRandom(fromPool) {
    const pool = fromPool || this.candidatePool()
    return foodLogic.weightedPick(pool, this.buildPrefs(), null, this.buildCtx())
  },

  // ========== 扭蛋揭晓（核心） ==========

  refreshQuotaView() {
    const now = Date.now()
    const q = foodLogic.quotaState(this._drawQuota, now)
    this._drawQuota = { windowStart: q.windowStart, used: q.used }
    const refresh = new Date(foodLogic.nextQuotaRefresh(now))
    this.setData({
      quotaRemaining: q.remaining,
      quotaRefreshText: `${refresh.getHours()}:00 补货`,
      boxPhase: q.remaining === 0 && this.data.boxPhase === 'idle' ? 'closed' : (this.data.boxPhase === 'closed' && q.remaining > 0 ? 'idle' : this.data.boxPhase),
    })
  },

  onTapBox() {
    // 打烊自愈：跨过刷新点后点机器即重算配额开门（refreshQuotaView 会把 closed 拨回 idle）
    if (this.data.boxPhase === 'closed') { this.refreshQuotaView(); this.vibrate('light'); return }
    if (this.data.boxPhase !== 'idle') return
    const now = Date.now()
    const q = foodLogic.quotaState(this._drawQuota, now)
    if (q.remaining <= 0) { this.refreshQuotaView(); this.vibrate('light'); return }
    const food = this.pickRandom()
    if (!food) { wx.showToast({ title: '没有符合条件的食物', icon: 'none' }); return }
    // 日历推进（当日首抽可能触发里程碑强制）→ 四档抽取 → 壳色
    const cal = foodLogic.calendarOnDraw(this._calendar, now)
    const roll = foodLogic.rollRarity4(
      { ssrPity: this._ssrPity, totalDraws: this._totalDraws },
      {
        forcedRarity: cal.forcedRarity,
        festivalKoiBoost: foodLogic.isFestival(new Date(now), (this._settings.anniversaries || [])),
        hasTicket: (this._tickets || 0) > 0,
      })
    const shell = foodLogic.pickShellColor(roll.rarity, (this._lastShell || {})[roll.rarity], null)
    const isFav = (this._favorites || []).some(f => f.name === food.name)
    const resultReason = foodLogic.buildRichReason(food, this.buildCtx())
    // 全部副作用暂存，finishReveal 才提交（动画中杀进程不丢不重）
    this._pendingReveal = {
      food, rarity: roll.rarity, shell, isFav, resultReason,
      pityAfter: roll.ssrPity, usedTicket: roll.usedTicket,
      calendarAfter: cal.record, quotaAfter: { windowStart: q.windowStart, used: q.used + 1 },
      totalDrawsAfter: this._totalDraws + 1,
    }
    this._revealStartTs = now
    const fast = this._settings.fastReveal || (this._sessionDrawCount || 0) > 0
    this._sessionDrawCount = (this._sessionDrawCount || 0) + 1
    const factor = this._settings.reduceMotion
      ? REDUCED_TOTAL_MS / REVEAL_TIMELINE[roll.rarity].total
      : (fast ? FAST_REVEAL_FACTOR : 1)
    this._revealFactor = factor
    this.setData({
      boxPhase: 'cranking', revealRarity: roll.rarity, revealShell: shell,
      rarityLabel: RARITY_LABEL[roll.rarity], fastReveal: fast,
    })
    this.vibrate('medium')
    this.startRevealHaptics(roll.rarity)
    this.clearTimer('_crankTimer')
    this._crankTimer = setTimeout(() => {
      this._crankTimer = null
      if (this.data.boxPhase === 'cranking') this.setData({ boxPhase: 'revealing' })
    }, REVEAL_TIMELINE[roll.rarity].cranking * factor)
    this.clearTimer('_revealTimer')
    this._revealTimer = setTimeout(() => { this._revealTimer = null; this.finishReveal() },
      (REVEAL_TIMELINE[roll.rarity].total || 3300) * factor)
  },

  // 演出期间任意点击=快进到结果（绝不取消抽取）；前 0.6s 锁定防误触
  onSkipReveal() {
    if (this.data.boxPhase !== 'cranking' && this.data.boxPhase !== 'revealing') return
    if (Date.now() - (this._revealStartTs || 0) < SKIP_LOCK_MS) return
    this.clearTimer('_crankTimer'); this.clearTimer('_revealTimer')
    this.finishReveal()
  },

  finishReveal() {
    const p = this._pendingReveal
    if (!p) return
    this._pendingReveal = null
    this.stopRevealHaptics()
    this._ssrPity = p.pityAfter
    this._calendar = p.calendarAfter
    this._drawQuota = p.quotaAfter
    this._totalDraws = p.totalDrawsAfter
    if (!this._lastShell) this._lastShell = {}
    this._lastShell[p.rarity] = p.shell
    if (p.usedTicket) { this._tickets = Math.max(0, (this._tickets || 0) - 1); this.queueStorageWrite(STORAGE_KEYS.fortuneTicket, this._tickets) }
    this.queueStorageWrite(STORAGE_KEYS.ssrPity, p.pityAfter)
    this.queueStorageWrite(STORAGE_KEYS.fortuneCalendar, p.calendarAfter)
    this.queueStorageWrite(STORAGE_KEYS.drawQuota, p.quotaAfter)
    this.queueStorageWrite(STORAGE_KEYS.totalDraws, p.totalDrawsAfter)
    this.queueStorageWrite(STORAGE_KEYS.lastShell, this._lastShell)
    this.playDing()
    if (p.rarity === 'KOI') {
      this.vibrate('heavy')
      this.clearTimer('_dingEchoTimer')
      this._dingEchoTimer = setTimeout(() => { this._dingEchoTimer = null; this.playDing() }, 280) // 第二叮错峰，同实例 stop+play 同步连调只会出一声
    }
    else if (p.rarity === 'SSR') this.vibrate('heavy')
    else if (p.rarity === 'SR') this.vibrate('medium')
    this._eatLogged = false
    this.setData({
      boxPhase: 'revealed',
      currentResult: p.food, currentResultIsFav: p.isFav, resultReason: p.resultReason,
      currentRarity: p.rarity, currentShell: p.shell, rarityLabel: RARITY_LABEL[p.rarity],
      // 我的页两块只读数据顺手同步（福签消耗在上方分支已落 this._tickets）
      calendarDays: (p.calendarAfter || {}).activeDays || 0,
      fortuneTickets: this._tickets || 0,
    })
    this.addToDex(p.food, p.rarity, p.shell)   // 抽中即入册（集齐制）
    this.refreshQuotaView()
  },

  onRetry() {
    this.noteRejected(this.data.currentResult)
    this.clearTimer('_crankTimer')
    this.clearTimer('_revealTimer')
    this.stopRevealHaptics()
    this._pendingReveal = null
    this.setData({ boxPhase: 'idle', currentResult: null, revealRarity: '', revealShell: '', currentRarity: '', currentShell: '', rarityLabel: '' })
    const restart = () => this.onTapBox()
    if (wx.nextTick) wx.nextTick(restart)
    else setTimeout(restart, 0)
  },

  onConfirmEat() {
    const { currentResult } = this.data
    if (!currentResult) return
    wx.showToast({ title: `就吃 ${currentResult.name}`, icon: 'none' })   // 先弹；若下方发福签，发签 toast 顶替它展示
    if (!this._eatLogged) {
      this._eatLogged = true
      this.addToHistory(currentResult, this.data.currentRarity, this.data.currentShell)   // 历史与口味画像以确认吃为准；重复点击只提示不重复记
      const grant = foodLogic.evaluateTicketGrant(this._history, { tickets: this._tickets, lastGrantDay: this._ticketGrantDay })
      if (grant.granted) {
        this._tickets = grant.tickets; this._ticketGrantDay = grant.lastGrantDay
        this.queueStorageWrite(STORAGE_KEYS.fortuneTicket, this._tickets)
        this.queueStorageWrite(STORAGE_KEYS.ticketGrantDay, this._ticketGrantDay)
        this.setData({ fortuneTickets: this._tickets })
        wx.showToast({ title: '连续 7 天 · 获得 🎐 福签', icon: 'none' })
      }
    }
  },

  // ========== 历史 / 收藏 ==========

  // rarity/shell 可选：扭蛋确认吃时携带稀有度与壳色（spec §9.2；旧记录无此字段，渲染处自然降级不显徽章）
  addToHistory(food, rarity, shell) {
    if (!food) return
    const entry = { name: food.name, emoji: food.emoji, date: new Date().toISOString() }
    if (rarity) entry.rarity = rarity
    if (shell) entry.shell = shell
    const history = [entry, ...(this._history || [])]
    if (history.length > 50) history.length = 50
    this._history = history
    if (food.cooldownFamilyId) {
      if (!this._cooldownFamilyPicks) this._cooldownFamilyPicks = {}
      this._cooldownFamilyPicks[food.cooldownFamilyId] = Date.now()
      this.queueStorageWrite(STORAGE_KEYS.cooldownFamilyPicks, this._cooldownFamilyPicks)
    }
    this.invalidateCache()
    this.queueStorageWrite(STORAGE_KEYS.history, history)
  },

  // 集齐制图鉴：抽中即入册；单位=菜×稀有度；同档重复不覆盖（首得壳色有纪念性）
  addToDex(food, rarity, shell) {
    if (!food) return
    const col = (this._ssrCollection || []).slice()
    let entry = col.find(c => c && c.name === food.name)
    if (!entry) {
      entry = { name: food.name, emoji: food.emoji, category: food.category, dexNo: food.dexNo ?? null, tiers: {} }
      col.unshift(entry)
    }
    if (entry.dexNo == null && food.dexNo != null) entry.dexNo = food.dexNo
    if (!entry.tiers) entry.tiers = {}
    if (!entry.tiers[rarity]) {
      entry.tiers = { ...entry.tiers, [rarity]: { date: new Date().toISOString(), shell } }
      this._ssrCollection = col
      this.queueStorageWrite(STORAGE_KEYS.ssrCollection, col)
    }
  },

  onToggleFav() {
    const { currentResult } = this.data
    const favorites = this._favorites || []
    if (!currentResult) return
    const idx = favorites.findIndex(f => f.name === currentResult.name)
    let newFavorites
    if (idx >= 0) { newFavorites = favorites.slice(); newFavorites.splice(idx, 1) }
    else newFavorites = [...favorites, currentResult]
    this._favorites = newFavorites
    this.setData({ currentResultIsFav: idx < 0 })
    safeSet(STORAGE_KEYS.favorites, newFavorites)
  },

  // ========== 设置 / 规则 ==========

  saveSettings(patch) {
    this._settings = { ...this._settings, ...patch }
    safeSet(STORAGE_KEYS.settings, this._settings)
    this.setData({ settings: this._settings })
  },

  openSettingsSheet() { this.setData({ showSettingsSheet: true }) },
  closeSettingsSheet() { this.setData({ showSettingsSheet: false }) },
  openRulesSheet() { this.setData({ showRulesSheet: true }) },
  closeRulesSheet() { this.setData({ showRulesSheet: false }) },

  onToggleFastReveal() { this.saveSettings({ fastReveal: !this._settings.fastReveal }) },
  onToggleReduceMotion() { this.saveSettings({ reduceMotion: !this._settings.reduceMotion }) },

  // 纪念日固定两槽：picker 返回 'YYYY-MM-DD'，只存 'MM-DD'（isFestival 按 MM-DD 比对）
  _annivSlots() {
    const cur = this._settings.anniversaries || []
    return [cur[0] || '', cur[1] || '']
  },
  onAnniversaryChange(e) {
    const idx = Number(e.currentTarget.dataset.index) === 1 ? 1 : 0
    const mmdd = String(e.detail.value || '').slice(5)
    if (!/^\d{2}-\d{2}$/.test(mmdd)) return
    const list = this._annivSlots()
    list[idx] = mmdd
    this.saveSettings({ anniversaries: list })
  },
  onClearAnniversary(e) {
    const idx = Number(e.currentTarget.dataset.index) === 1 ? 1 : 0
    const list = this._annivSlots()
    list[idx] = ''
    this.saveSettings({ anniversaries: list })
  },

  // ========== 凑一桌 ==========

  buildCombo() {
    // 放宽「可成餐」限制：配菜/汤品可作为第 2、3 道入选（buildMealCombo 保证至少一道正餐）
    const filtered = this.getFilteredFoods({ requireMeal: false })
    if (filtered.length === 0) { wx.showToast({ title: '没有符合条件的食物', icon: 'none' }); return }
    this.clearTimer('_comboCloseTimer')
    this.setData({
      comboResult: foodLogic.buildMealCombo(filtered, 3),
      showCombo: true,
      comboClosing: false,
    })
    this.vibrate('light')
  },

  closeCombo() {
    if (this.data.comboClosing) return
    this.clearTimer('_comboCloseTimer')
    this.setData({ comboClosing: true })
    this._comboCloseTimer = setTimeout(() => {
      this._comboCloseTimer = null
      this.setData({ showCombo: false, comboClosing: false })
    }, 220)
  },

  onModalContentTap() {},

  // ========== 我的 tab ==========

  switchTab(e) {
    const tab = e.currentTarget.dataset.tab
    if (tab === 'mine') {
      const history = this._history || []
      const dex = (this._ssrCollection || [])
        .filter(e2 => e2 && typeof e2 === 'object' && e2.name)   // 防御：历史脏数据（裸字符串/null/缺字段）不进渲染
        .map(e2 => {
          const tiers = RARITY_ORDER.filter(t => t in (e2.tiers || {}))   // 稳定档位序（R→KOI），不依赖对象键插入序
          const top = ['KOI', 'SSR', 'SR', 'R'].find(t => tiers.includes(t)) || 'R'
          const topShell = ((e2.tiers || {})[top] || {}).shell || 'milk'
          // 只挑渲染要用的字段，不 spread 整条图鉴记录（tiers 等大字段不过渲染层）；
          // category 仅供分册过滤，不进迷你卡渲染
          return { name: e2.name, emoji: e2.emoji, dexNo: e2.dexNo, category: e2.category || '', topShell, tierDots: tiers, full: tiers.length === 4 }
        })
      this._mineDex = dex
      // 分册书架：只列图鉴里实际出现过的分册；分母只计 enabled !== false 的菜——
      // 出池菜（enabled===false）永不可被抽到，计入分母会使进度永远无法达成（负激励），故排除。
      const enabledFoods = (this._foods || []).filter(f => f.enabled !== false)
      const totalByCat = {}
      enabledFoods.forEach(f => { totalByCat[f.category] = (totalByCat[f.category] || 0) + 1 })
      const litByCat = {}
      dex.forEach(d => { if (d.category) litByCat[d.category] = (litByCat[d.category] || 0) + 1 })
      const dexBooks = [{ cat: '全部', lit: dex.length, total: enabledFoods.length }]
      const seenCats = new Set()
      CATEGORY_OPTIONS.forEach(cat => {
        if (litByCat[cat]) { seenCats.add(cat); dexBooks.push({ cat, lit: litByCat[cat], total: totalByCat[cat] || 0 }) }
      })
      // 词表外分类（老备份/自建菜）兜底追加，不丢册
      Object.keys(litByCat).forEach(cat => {
        if (!seenCats.has(cat)) dexBooks.push({ cat, lit: litByCat[cat], total: totalByCat[cat] || 0 })
      })
      // 里程碑称号：current = 已点亮菜数（去重后的道数）
      const litCount = dex.length
      const earnedM = DEX_MILESTONES.filter(m => litCount >= m.n).pop()
      const nextM = DEX_MILESTONES.find(m => litCount < m.n) || null
      const cal = this._calendar || { activeDays: 0 }
      this.setData({
        activeTab: 'mine',
        dexBooks,
        dexBookIdx: 0,           // 每次进「我的」回到「全部」册
        mineDexView: dex,
        dexMilestone: { current: litCount, next: nextM, earned: earnedM ? earnedM.title : '' },
        mineProfile: foodLogic.buildTasteProfile(history, this._favorites || [], this._foods || []),
        mineStreak: foodLogic.computeStreak(history, Date.now()),
        // rarityLabel 在此预映射：KOI 等枚举值不直出 WXML（界面显示「锦鲤」）
        mineHistory: history.slice(0, 20).map(h => ({
          ...h,
          dateStr: h.date ? util.formatDate(new Date(h.date)) : '',
          rarityLabel: h.rarity ? (RARITY_LABEL[h.rarity] || h.rarity) : '',
        })),
        mineFavorites: this._favorites || [],
        mineDex: dex,
        calendarDays: cal.activeDays || 0,
        fortuneTickets: this._tickets || 0,
      })
    } else {
      this.setData({ activeTab: 'home' })
    }
  },

  // 分册书架：切换分册 → 网格只看该 category（首项「全部」不过滤）
  onSelectDexBook(e) {
    const idx = Number(e.currentTarget.dataset.index) || 0
    const books = this.data.dexBooks || []
    if (idx < 0 || idx >= books.length) return
    const all = this._mineDex || []
    this.setData({
      dexBookIdx: idx,
      mineDexView: idx === 0 ? all : all.filter(d => d.category === books[idx].cat),
    })
  },

  // 单菜详情：点迷你卡查看已收各档卡（按 R→KOI 稳定档位序）
  openDexDetail(e) {
    const name = e.currentTarget.dataset.name
    const entry = (this._ssrCollection || []).find(c => c && typeof c === 'object' && c.name === name)
    if (!entry) return
    const tiers = entry.tiers || {}
    const cards = RARITY_ORDER.filter(t => t in tiers).map(t => ({
      tier: t,
      label: RARITY_LABEL[t] || t,
      shell: (tiers[t] || {}).shell || 'milk',
      dateStr: (tiers[t] || {}).date ? util.formatDate(new Date(tiers[t].date)) : '',
    }))
    this.setData({
      showDexDetail: true,
      dexDetail: { name: entry.name, emoji: entry.emoji, dexNo: entry.dexNo, cards },
    })
  },

  closeDexDetail() { this.setData({ showDexDetail: false }) },

  goToManage() {
    wx.navigateTo({ url: '/pages/manage/manage' })
  },

  // ========== 筛选 ==========

  updateFilterSummary() {
    const { filters, excludeRecent } = this.data
    const parts = []
    if (filters.sceneIdx > 0) parts.push(this.data.sceneOptions[filters.sceneIdx])
    if (filters.budgetIdx > 0) parts.push(this.data.budgetOptions[filters.budgetIdx])
    if (filters.timeIdx > 0) parts.push(this.data.timeOptions[filters.timeIdx])
    if (filters.tasteIdx > 0) parts.push(this.data.tasteOptions[filters.tasteIdx])
    if (filters.avoid) parts.push('避免' + filters.avoid)
    if (excludeRecent) parts.push('排除近期')
    const hasActiveFilters = parts.length > 0
    this.setData({ filterSummary: hasActiveFilters ? parts.join(' · ') : '未筛选', hasActiveFilters })
  },

  applyFilterChange() {
    if (this._rejected) this._rejected.clear()
    this.invalidateCache()
    // 换筛选 = 新语境，回到扭蛋待揭晓
    if (this.data.boxPhase !== 'idle') {
      this.clearTimer('_crankTimer')
      this.clearTimer('_revealTimer')
      this.stopRevealHaptics()
      this._pendingReveal = null
      this.setData({ boxPhase: 'idle', currentResult: null, revealRarity: '', revealShell: '', currentRarity: '', currentShell: '', rarityLabel: '' })
    }
    this.updateFilterSummary()
    this.refreshQuotaView()
  },

  onSceneChange(e) { this.setData({ 'filters.sceneIdx': e.detail.value }, () => this.applyFilterChange()) },
  onBudgetChange(e) { this.setData({ 'filters.budgetIdx': e.detail.value }, () => this.applyFilterChange()) },
  onTimeChange(e) { this.setData({ 'filters.timeIdx': e.detail.value }, () => this.applyFilterChange()) },
  onTasteChange(e) { this.setData({ 'filters.tasteIdx': e.detail.value }, () => this.applyFilterChange()) },
  onToggleExclude() { this.setData({ excludeRecent: !this.data.excludeRecent }, () => this.applyFilterChange()) },

  resetFilters() {
    this.setData({
      filters: { sceneIdx: 0, budgetIdx: 0, timeIdx: 0, tasteIdx: 0, avoid: '' },
      excludeRecent: true,
    }, () => this.applyFilterChange())
  },

  openFilterSheet() { this.setData({ showFilterSheet: true, showCombo: false }) },
  closeFilterSheet() { this.setData({ showFilterSheet: false }) },
  onResetFromSheet() { this.resetFilters(); this.closeFilterSheet() },

  openAvoidPicker() {
    this.setData({ showPickerSheet: true, pickerTitle: '选择要避免的口味', pickerOptions: this.data.avoidOptions, pickerType: 'avoid', pickerActiveIdx: this.data.avoidOptions.indexOf(this.data.filters.avoid || '无') })
  },
  onAvoidChange(e) {
    const val = this.data.avoidOptions[e.detail.value]
    this.setData({ 'filters.avoid': val === '无' ? '' : val }, () => this.applyFilterChange())
  },
  openScenePicker() { this.setData({ showPickerSheet: true, pickerTitle: '选择场景', pickerOptions: this.data.sceneOptions, pickerType: 'scene', pickerActiveIdx: this.data.filters.sceneIdx }) },
  openBudgetPicker() { this.setData({ showPickerSheet: true, pickerTitle: '选择预算', pickerOptions: this.data.budgetOptions, pickerType: 'budget', pickerActiveIdx: this.data.filters.budgetIdx }) },
  openTimePicker() { this.setData({ showPickerSheet: true, pickerTitle: '选择时间', pickerOptions: this.data.timeOptions, pickerType: 'time', pickerActiveIdx: this.data.filters.timeIdx }) },
  openTastePicker() { this.setData({ showPickerSheet: true, pickerTitle: '选择口味', pickerOptions: this.data.tasteOptions, pickerType: 'taste', pickerActiveIdx: this.data.filters.tasteIdx }) },
  closePickerSheet() { this.setData({ showPickerSheet: false }) },
  onPickerSelect(e) {
    const idx = parseInt(e.currentTarget.dataset.index)
    const { pickerType } = this.data
    this.setData({ showPickerSheet: false })
    if (pickerType === 'scene') this.onSceneChange({ detail: { value: idx } })
    else if (pickerType === 'budget') this.onBudgetChange({ detail: { value: idx } })
    else if (pickerType === 'time') this.onTimeChange({ detail: { value: idx } })
    else if (pickerType === 'taste') this.onTasteChange({ detail: { value: idx } })
    else if (pickerType === 'avoid') this.onAvoidChange({ detail: { value: idx } })
  },

  // ========== 音效 ==========

  playDing() {
    if (!this._dingAudio) {
      this._dingAudio = wx.createInnerAudioContext()
      this._dingAudio.src = DING_SOUND
      this._dingAudio.volume = 0.5
    }
    this._dingAudio.stop()
    this._dingAudio.play()
  },

  // ========== 分享卡片 ==========

  onShareResult() {
    const { currentResult } = this.data
    if (!currentResult || this._shareBusy) return
    this._shareBusy = true
    const requestId = (this._shareRequestId || 0) + 1
    this._shareRequestId = requestId
    this.setData({ shareCanvasMounted: true }, () => {
      const start = () => this.drawShareCard(currentResult, requestId)
      if (wx.nextTick) wx.nextTick(start)
      else this._shareMountTimer = setTimeout(() => { this._shareMountTimer = null; start() }, 0)
    })
  },

  // ===== 公共绘制工具（buildShareCover / drawShareCard 两路径共用） =====

  // 圆角矩形 path（只描路径，beginPath/fill/stroke 由调用方控制）
  drawRoundRect(c, x, y, rw, rh, r) {
    if (rw < 2 * r) r = rw / 2
    if (rh < 2 * r) r = rh / 2
    c.moveTo(x + r, y)
    c.lineTo(x + rw - r, y); c.arcTo(x + rw, y, x + rw, y + rh, r)
    c.lineTo(x + rw, y + rh - r); c.arcTo(x + rw, y + rh, x, y + rh, r)
    c.lineTo(x + r, y + rh); c.arcTo(x, y + rh, x, y, r)
    c.lineTo(x, y + r); c.arcTo(x, y, x + rw, y, r)
    c.closePath()
  },

  // 放射线：不依赖 conic 渐变 API（兼容性参差），单 path 拼扇形（24 楔，交替填充）
  drawRays(ctx, cx, cy, radius, color) {
    ctx.save(); ctx.beginPath()
    for (let i = 0; i < 24; i += 2) {
      const a0 = (i * 15) * Math.PI / 180, a1 = ((i + 1) * 15) * Math.PI / 180
      ctx.moveTo(cx, cy); ctx.arc(cx, cy, radius, a0, a1)
    }
    ctx.closePath(); ctx.fillStyle = color; ctx.fill(); ctx.restore()
  },

  // 文本按可用宽度截断（超出补 …）；依赖调用前已设好 ctx.font
  fitText(ctx, text, maxWidth) {
    let t = String(text || '')
    if (ctx.measureText(t).width <= maxWidth) return t
    while (t.length > 1 && ctx.measureText(t + '…').width > maxWidth) t = t.slice(0, -1)
    return t + '…'
  },

  drawShareCard(currentResult, requestId) {
    if (!this._isPageVisible || requestId !== this._shareRequestId) return
    const query = wx.createSelectorQuery()
    query.select('#shareCanvas').fields({ node: true, size: true }).exec((res) => {
      if (!this._isPageVisible || requestId !== this._shareRequestId) return
      if (!res[0] || !res[0].node) {
        wx.showToast({ title: '画布初始化失败', icon: 'none' })
        this.releaseShareCanvas()
        return
      }
      try {
        const canvas = res[0].node
        this._shareCanvasNode = canvas
        const ctx = canvas.getContext('2d')
        // dpr 封顶 2：600×800 在 3x 屏要画 1800×2400，内存压力大且收益肉眼不可见
        const dpr = Math.min((wx.getWindowInfo && wx.getWindowInfo().pixelRatio) || 2, 2)
        const w = 600, h = 800
        canvas.width = w * dpr
        canvas.height = h * dpr
        ctx.scale(dpr, dpr)

        // ===== TCG 五段式卡面：页面底 / 卡体 / 顶条 / 艺术窗 / 文字区 =====
        const rarity = this.data.currentRarity || 'R'
        const shell = this.data.currentShell
        const pal = foodLogic.cardPalette(rarity, shell)
        const isDark = rarity === 'KOI'                       // blackdia 暗卡
        const isSSR = shell === 'ice' || shell === 'goldia'
        const ink = isDark ? '#060509' : '#2B2B2B'            // 墨边
        const subColor = isDark ? '#7E8BB4' : '#8A7A6E'       // 次要文字
        const pillInk = isDark ? '#F4F2FF' : '#2B2B2B'        // 暗卡上墨色不可见，药丸提亮一档
        const CARD = { x: 40, y: 40, w: 520, h: 720, r: 24 }
        const BAR_BOTTOM = 124, ART_BOTTOM = 420

        // 1. 页面底：多巴胺黄 / KOI 深底
        ctx.fillStyle = isDark ? '#1E1B22' : '#FFD43D'
        ctx.fillRect(0, 0, w, h)

        // 2. 卡体：先偏移 12px 纯黑硬投影，再卡底（8px 墨边最后压在所有内容上）
        ctx.fillStyle = '#000000'
        ctx.beginPath(); this.drawRoundRect(ctx, CARD.x + 12, CARD.y + 12, CARD.w, CARD.h, CARD.r); ctx.fill()
        ctx.fillStyle = pal.cardBg
        ctx.beginPath(); this.drawRoundRect(ctx, CARD.x, CARD.y, CARD.w, CARD.h, CARD.r); ctx.fill()

        // 卡内填充统一裁剪进卡体圆角，顶条/艺术窗的方角不外溢
        ctx.save()
        ctx.beginPath(); this.drawRoundRect(ctx, CARD.x, CARD.y, CARD.w, CARD.h, CARD.r); ctx.clip()

        // 3. 顶条：稀有度渐变 + 底部 3px 墨线；左 RARITY_LABEL，右图鉴编号
        const barGrad = ctx.createLinearGradient(CARD.x, CARD.y, CARD.x + CARD.w, BAR_BOTTOM)
        barGrad.addColorStop(0, pal.barFrom); barGrad.addColorStop(1, pal.barTo)
        ctx.fillStyle = barGrad
        ctx.fillRect(CARD.x, CARD.y, CARD.w, BAR_BOTTOM - CARD.y)
        ctx.fillStyle = ink
        ctx.fillRect(CARD.x, BAR_BOTTOM - 3, CARD.w, 3)
        ctx.textBaseline = 'middle'
        ctx.textAlign = 'left'
        ctx.font = 'bold 40px sans-serif'
        const rarityText = RARITY_LABEL[rarity] || rarity
        ctx.fillStyle = '#FFFFFF'
        ctx.fillText(rarityText, 68, 82)
        if (!isDark) {           // 亮卡浅色顶条上白字加 1px 深描边保对比
          ctx.lineWidth = 1
          ctx.strokeStyle = '#2B2B2B'
          ctx.strokeText(rarityText, 68, 82)
        }
        ctx.textAlign = 'right'
        ctx.font = '24px sans-serif'
        ctx.fillStyle = '#FFFFFF'
        ctx.fillText(`No.${currentResult.dexNo || '???'} / 520`, 532, 84)

        // 4. 艺术窗：artBg + 放射线 + 椭圆投影 + 大 emoji（投影先画）
        ctx.fillStyle = pal.artBg
        ctx.fillRect(CARD.x, BAR_BOTTOM, CARD.w, ART_BOTTOM - BAR_BOTTOM)
        ctx.save()
        ctx.beginPath(); ctx.rect(CARD.x, BAR_BOTTOM, CARD.w, ART_BOTTOM - BAR_BOTTOM); ctx.clip()
        this.drawRays(ctx, 300, 290, 280, pal.rayColor)
        ctx.beginPath()
        ctx.fillStyle = isDark ? 'rgba(0,0,0,0.45)' : 'rgba(0,0,0,0.16)'
        ctx.ellipse(300, 380, 90, 16, 0, 0, Math.PI * 2)
        ctx.fill()
        ctx.textAlign = 'center'
        ctx.textBaseline = 'alphabetic'
        ctx.font = '160px sans-serif'
        ctx.fillText(currentResult.emoji, 300, 300)

        // 5. SSR（ice/goldia）叠层：45° 虹彩罩 + 固定白高光斜带 + 旋转皇冠
        if (isSSR) {
          const iri = ctx.createLinearGradient(CARD.x, BAR_BOTTOM, CARD.x + CARD.w, ART_BOTTOM)
          iri.addColorStop(0, 'rgba(96,216,255,0.18)')
          iri.addColorStop(0.5, 'rgba(255,128,190,0.18)')
          iri.addColorStop(1, 'rgba(255,214,82,0.18)')
          ctx.fillStyle = iri
          ctx.fillRect(CARD.x, BAR_BOTTOM, CARD.w, ART_BOTTOM - BAR_BOTTOM)
          ctx.save()
          ctx.translate(300, 272); ctx.rotate(-Math.PI / 4)
          ctx.fillStyle = 'rgba(255,255,255,0.5)'
          ctx.fillRect(-320, -14, 640, 28)
          ctx.restore()
          ctx.save()
          ctx.translate(430, 180); ctx.rotate(12 * Math.PI / 180)
          ctx.font = '36px sans-serif'
          ctx.fillText('👑', 0, 0)
          ctx.restore()
        }

        // 6. KOI 叠层：四道火彩斜带 + 🎏（棱镜双层边在卡边最后画）
        if (isDark) {
          const flames = [
            { x: 210, y: 230, rot: -38, c: '255,60,110' },   // #FF3C6E
            { x: 330, y: 200, rot: -52, c: '255,210,60' },   // #FFD23C
            { x: 270, y: 330, rot: -30, c: '90,255,190' },   // #5AFFBE
            { x: 400, y: 290, rot: -58, c: '110,170,255' },  // #6EAAFF
          ]
          flames.forEach((f) => {
            ctx.save()
            ctx.translate(f.x, f.y); ctx.rotate(f.rot * Math.PI / 180)
            const g = ctx.createLinearGradient(-170, 0, 170, 0)
            g.addColorStop(0, `rgba(${f.c},0)`)
            g.addColorStop(0.5, `rgba(${f.c},0.5)`)
            g.addColorStop(1, `rgba(${f.c},0)`)
            ctx.fillStyle = g
            ctx.fillRect(-170, -10, 340, 20)
            ctx.restore()
          })
          ctx.font = '32px sans-serif'
          ctx.fillText('🎏', 470, 170)
        }
        ctx.restore()   // 退出艺术窗 clip
        ctx.fillStyle = ink
        ctx.fillRect(CARD.x, ART_BOTTOM - 3, CARD.w, 3)
        ctx.restore()   // 退出卡体 clip

        // 7. 菜名 + 推荐理由
        ctx.textAlign = 'center'
        ctx.textBaseline = 'alphabetic'
        ctx.fillStyle = pal.nameColor
        ctx.font = 'bold 52px sans-serif'
        ctx.fillText(this.fitText(ctx, currentResult.name, 460), 300, 500)
        if (this.data.resultReason) {
          ctx.fillStyle = subColor
          ctx.font = '24px sans-serif'
          ctx.fillText(this.fitText(ctx, this.data.resultReason, 460), 300, 550)
        }

        // 8. 属性章：时间/场景两枚圆角药丸，水平居中于 y=600（time 映射与 wxml 屏显一致）
        ctx.font = '22px sans-serif'
        const timeLabel = currentResult.time ? (currentResult.time === '快' ? '约 15 分钟' : '约 30 分钟') : ''
        const pills = [timeLabel, currentResult.scene].filter(Boolean)
        if (pills.length) {
          const pillH = 44, pillGap = 16, pillPad = 22
          const widths = pills.map((t) => ctx.measureText(t).width + pillPad * 2)
          let px = 300 - (widths.reduce((a, b) => a + b, 0) + pillGap * (pills.length - 1)) / 2
          pills.forEach((t, i) => {
            ctx.beginPath(); this.drawRoundRect(ctx, px, 600 - pillH / 2, widths[i], pillH, pillH / 2)
            ctx.lineWidth = 2
            ctx.strokeStyle = isDark ? 'rgba(244,242,255,0.55)' : '#2B2B2B'
            ctx.stroke()
            ctx.fillStyle = pillInk
            ctx.textBaseline = 'middle'
            ctx.fillText(t, px + widths[i] / 2, 600)
            px += widths[i] + pillGap
          })
        }

        // 9. 卡脚：左「今日饭运」右日期 + 二维码占位圆 + 扫码文案（配色 token 化）
        ctx.font = '20px sans-serif'
        ctx.textBaseline = 'alphabetic'
        ctx.fillStyle = subColor
        ctx.textAlign = 'left'
        ctx.fillText('今日饭运', 76, 700)
        ctx.textAlign = 'right'
        ctx.fillText(util.formatDate(new Date()), 524, 700)
        ctx.textAlign = 'center'
        ctx.beginPath()
        ctx.fillStyle = isDark ? 'rgba(126,139,180,0.35)' : 'rgba(138,122,110,0.25)'
        ctx.arc(216, 733, 14, 0, Math.PI * 2)
        ctx.fill()
        ctx.fillStyle = subColor
        ctx.fillText('扫码一起决定', 320, 740)

        // 卡体 8px 墨边压顶；KOI 再叠棱镜双层边
        ctx.lineWidth = 8
        ctx.strokeStyle = ink
        ctx.beginPath(); this.drawRoundRect(ctx, CARD.x, CARD.y, CARD.w, CARD.h, CARD.r); ctx.stroke()
        if (isDark) {
          const prism = ctx.createLinearGradient(CARD.x, CARD.y, CARD.x + CARD.w, CARD.y + CARD.h)
          prism.addColorStop(0, '#FF4D6D'); prism.addColorStop(0.34, '#FFD23D')
          prism.addColorStop(0.67, '#4DC9FF'); prism.addColorStop(1, '#B86BFF')
          ctx.lineWidth = 6
          ctx.strokeStyle = prism
          ctx.beginPath(); this.drawRoundRect(ctx, CARD.x, CARD.y, CARD.w, CARD.h, CARD.r); ctx.stroke()
          ctx.save()
          ctx.lineWidth = 2
          ctx.strokeStyle = '#E5484D'
          ctx.setLineDash([18, 10])
          ctx.beginPath(); this.drawRoundRect(ctx, CARD.x + 12, CARD.y + 12, CARD.w - 24, CARD.h - 24, CARD.r - 8); ctx.stroke()
          ctx.restore()
        }
        wx.canvasToTempFilePath({
          canvas: canvas,
          success: (res) => {
            if (requestId !== this._shareRequestId) return
            this.releaseShareCanvas()
            wx.saveImageToPhotosAlbum({
              filePath: res.tempFilePath,
              success: () => wx.showToast({ title: '已保存到相册', icon: 'success' }),
              fail: (err) => {
                // 授权被永久拒绝后 wx 不再弹授权框，必须引导用户去设置页手动打开
                if (err.errMsg && err.errMsg.indexOf('auth') > -1) {
                  wx.showModal({
                    title: '需要相册权限',
                    content: '保存分享图需要相册权限，去设置中打开？',
                    confirmText: '去设置',
                    success: (r) => { if (r.confirm && wx.openSetting) wx.openSetting() },
                  })
                }
                wx.previewImage({ urls: [res.tempFilePath] })
              },
            })
          },
          fail: (err) => {
            if (requestId !== this._shareRequestId) return
            this.releaseShareCanvas()
            wx.showToast({ title: '图片生成失败：' + (err.errMsg || ''), icon: 'none' })
          },
        })
      } catch (e) {
        this.releaseShareCanvas()
        wx.showToast({ title: '生成失败：' + (e.message || ''), icon: 'none' })
      }
    })
  },

  releaseShareCanvas(updateView) {
    this.clearTimer('_shareMountTimer')
    this._shareRequestId = (this._shareRequestId || 0) + 1
    this._shareBusy = false
    if (this._shareCanvasNode) {
      this._shareCanvasNode.width = 1
      this._shareCanvasNode.height = 1
      this._shareCanvasNode = null
    }
    if (updateView !== false && this.data.shareCanvasMounted) {
      this.setData({ shareCanvasMounted: false })
    }
  },
})
