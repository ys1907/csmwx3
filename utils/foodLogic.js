// 纯业务逻辑：不依赖 wx / Page 实例，便于单元测试与复用
const { SCENE_OPTIONS, BUDGET_OPTIONS, TIME_OPTIONS, TASTE_OPTIONS, RARITY_PROB, NEWBIE_SSR_DRAW, SHELL_COLORS, QUOTA_PER_WINDOW, QUOTA_ANCHORS, CALENDAR_MILESTONES, CALENDAR_CYCLE_DAYS, FAST_REVEAL_FACTOR, REDUCED_TOTAL_MS } = require('../data/options.js')
const { shuffleArray } = require('./util.js')

const THREE_DAYS = 3 * 24 * 60 * 60 * 1000

// 场景/标签词表已全库统一（scripts/normalizeVocab.js 落盘归一 + migrateFood 在数据入口兜旧备份），
// 引擎层按字面比较，没有别名桥。新增词表取值时同步三处：data/options.js 选项数组、数据本身、
// （如出现新旧措辞）utils/util.js 的 LEGACY_SCENE_MAP/LEGACY_TAG_MAP。

// 菜品是否匹配某个场景：scenes 数组是唯一匹配权威（migrateFood 保证非空）；
// 极端脏数据下 scenes 缺失时回退顶层 scene。
function matchesScene(food, sceneValue) {
  if (Array.isArray(food.scenes) && food.scenes.length > 0) return food.scenes.includes(sceneValue)
  return food.scene === sceneValue
}

// 取菜品在某个场景下的渠道适配度（'高'|'中'|'低'|'极低'），找不到返回 undefined
function availabilityLevel(food, sceneValue) {
  return food.availability ? food.availability[sceneValue] : undefined
}

// 菜品是否带某个标签。「辣」额外认 spicyLevel——这是语义兜底（少数辣菜只标了辣度没打 tag），不是词表桥
function foodHasTag(food, tag) {
  if ((food.tags || []).includes(tag)) return true
  if (tag === '辣') return (food.spicyLevel || 0) > 0
  return false
}

// 根据筛选条件过滤食物。ctx: { excludeRecent, history, now }
function filterFoods(foods, filters, ctx) {
  const { excludeRecent = false, history = [], now = Date.now() } = ctx || {}
  foods = foods || []
  filters = filters || {}

  const recentNames = new Set()
  if (excludeRecent && history.length > 0) {
    history.forEach(h => {
      const d = new Date(h.date).getTime()
      if (!Number.isNaN(d) && (now - d) <= THREE_DAYS) recentNames.add(h.name)
    })
  }

  const avoidSet = new Set((filters.avoid || '').split(/[,，\s]+/).filter(Boolean))
  const sceneValue = SCENE_OPTIONS[filters.sceneIdx]
  const budgetValue = BUDGET_OPTIONS[filters.budgetIdx]
  const timeValue = TIME_OPTIONS[filters.timeIdx]
  const tasteValue = TASTE_OPTIONS[filters.tasteIdx]

  return foods.filter(f => {
    if (f.enabled === false) return false
    if (filters.sceneIdx > 0 && !matchesScene(f, sceneValue)) return false
    if (filters.budgetIdx > 0 && f.budget !== budgetValue) return false
    if (filters.timeIdx > 0 && f.time !== timeValue) return false
    if (filters.tasteIdx > 0 && !foodHasTag(f, tasteValue)) return false
    // NEW: 默认只推荐可作为完整一餐的菜品（严格模式）
    if (filters.requireMeal !== false && f.canBeMeal === false) return false
    // NEW: 时段过滤
    if (filters.mealPeriod && !(f.mealPeriods || []).includes(filters.mealPeriod)) return false
    // NEW: 粒度过滤（正餐模式只推荐完整餐食/单道菜/聚餐方式/餐厅品类）
    if (filters.itemLevel) {
      const mealLevels = ['完整餐食', '单道菜', '聚餐方式', '餐厅品类']
      if (filters.itemLevel === '正餐' && !mealLevels.includes(f.itemLevel)) return false
      if (filters.itemLevel !== '正餐' && f.itemLevel !== filters.itemLevel) return false
    }
    // NEW: 渠道过滤（根据当前场景，只保留渠道权重≥低的条目）
    if (filters.scene && f.availability) {
      const level = availabilityLevel(f, filters.scene)
      if (level === '极低' || level === '低') return false
    }
    if (excludeRecent && recentNames.has(f.name)) return false
    if (avoidSet.size > 0) {
      for (const a of avoidSet) if (foodHasTag(f, a)) return false
    }
    return true
  })
}

// 默认池谓词：经审查进入首页池的条目（权重为正且未出池）
function inDefaultPool(f) {
  return (f.defaultPoolWeight || 0) > 0 && f.enabled !== false
}

// 带回退的过滤：尽量不让用户看到「无菜可抽」。降级顺序是行为契约，调换即语义变化：
// ① 按时段过滤后收窄到默认池；② 时段命中但池为空 → 用时段命中的非池菜（时段匹配优先于池约束）；
// ③ 时段无命中 → 放宽时段，同样池优先、非池兜底。
// 注：池限制天然是「非空才生效」（poolFiltered 为空时保留原结果），所以不存在更低的「移除池限制」层级——
// 旧实现的第三级回退重算的输入与前两级完全相同，是可证明的死分支，平移时已删。
function filterFoodsWithFallback(foods, baseFilters, mealPeriod, ctx) {
  let result = filterFoods(foods, { ...baseFilters, mealPeriod }, ctx)
  const poolFiltered = result.filter(inDefaultPool)
  if (poolFiltered.length > 0) result = poolFiltered
  // 空集回退：放宽时段
  if (result.length === 0 && mealPeriod) {
    result = filterFoods(foods, baseFilters, ctx)
    const pf2 = result.filter(inDefaultPool)
    if (pf2.length > 0) result = pf2
  }
  return result
}

// 按小时推断当前餐段（喂给 filterFoods 的 mealPeriod 维度）。now 可注入便于测试。
function inferMealPeriod(now) {
  const hour = (now ? new Date(now) : new Date()).getHours()
  if (hour >= 5 && hour < 10) return '早餐'
  if (hour >= 10 && hour < 14) return '午餐'
  if (hour >= 14 && hour < 17) return '加餐'
  if (hour >= 17 && hour < 22) return '晚餐'
  return '夜宵'
}

// ========== 进化①：加权推荐（学自美团/大众点评「猜你喜欢」） ==========
// prefs: { favoriteSet:Set<name>, tasteCounts:{tag:count}, rejectedSet:Set<name>, cooldownFamilyPicks:{familyId:timestamp} }
// ctx:   { scene, weatherTags, now }（now 可注入便于测试，缺省 Date.now()）
// 设计目标：在均匀随机之上叠加温和偏好信号，绝不把任何选项权重归零（保留惊喜）。
function foodWeight(food, prefs, ctx) {
  const p = prefs || {}
  let w = food.defaultPoolWeight ?? 1.0 // NEW: 基础池权重（全国常见 1.0 / 套餐变体 0.65 / 异国 0.30）
  if (w <= 0) w = 0.01 // 保底非零，保留惊喜

  if (p.favoriteSet && p.favoriteSet.has(food.name)) w += 1.5 // 收藏强加成
  if (p.tasteCounts && food.tags) {
    let taste = 0
    for (const t of food.tags) taste += (p.tasteCounts[t] || 0)
    w += Math.min(taste * 0.15, 1.5) // 口味匹配温和加成，封顶防失衡
  }
  // 进化②：负反馈降权——本次会话刚拒绝的强力降权但不清零
  if (p.rejectedSet && p.rejectedSet.has(food.name)) w *= 0.15

  // NEW: 冷却族降权（同类食物 3 天内抽中过 → 权重 ×0.2）
  if (p.cooldownFamilyPicks && food.cooldownFamilyId) {
    const lastPick = p.cooldownFamilyPicks[food.cooldownFamilyId]
    const nowTs = ctx?.now ?? Date.now()
    if (lastPick && (nowTs - lastPick) <= THREE_DAYS) {
      w *= 0.2
    }
  }

  // NEW: 渠道匹配（当前场景与菜品渠道适配度）
  if (ctx?.scene && food.availability) {
    const level = availabilityLevel(food, ctx.scene) // '高'|'中'|'低'|'极低'
    const multipliers = { '高': 1.2, '中': 1.0, '低': 0.6, '极低': 0.1 }
    w *= (multipliers[level] ?? 1.0)
  }

  // NEW: 天气匹配
  if (ctx?.weatherTags && food.weatherTags?.length > 0) {
    const match = food.weatherTags.some(t => ctx.weatherTags.includes(t))
    if (match) w *= 1.15
  }

  return Math.max(w, 0.01)
}

// 加权随机取下标；prefs 为空时退化为均匀随机
// NEW: 增加 ε-greedy 探索概率——10% 概率完全随机，防止信息茧房
function weightedPickIndex(pool, prefs, rng, ctx) {
  if (!pool || pool.length === 0) return -1
  const random = rng || Math.random
  // ε-greedy: 10% 概率完全随机探索
  if (random() < 0.10) {
    return Math.floor(random() * pool.length)
  }
  const weights = pool.map(f => foodWeight(f, prefs, ctx))
  const total = weights.reduce((a, b) => a + b, 0)
  if (total <= 0) return Math.floor(random() * pool.length)
  let r = random() * total
  for (let i = 0; i < pool.length; i++) {
    r -= weights[i]
    if (r < 0) return i
  }
  return pool.length - 1
}

function weightedPick(pool, prefs, rng, ctx) {
  const idx = weightedPickIndex(pool, prefs, rng, ctx)
  return idx < 0 ? null : pool[idx]
}

// ========== 进化③：口味画像（学自 Spotify Wrapped 年度报告） ==========
// 把历史决策沉淀成可读洞察。history 仅存 {name,emoji,date}，需借 foods 反查 category/tags。
function buildTasteProfile(history, favorites, foods) {
  const nameIndex = new Map((foods || []).map(f => [f.name, f]))
  const catCount = {}
  const tagCount = {}
  let spicyCount = 0

  ;(history || []).forEach(h => {
    const f = nameIndex.get(h.name)
    if (!f) return
    if (f.category) catCount[f.category] = (catCount[f.category] || 0) + 1
    ;(f.tags || []).forEach(t => { tagCount[t] = (tagCount[t] || 0) + 1 })
    if (f.tags && f.tags.includes('辣')) spicyCount++
  })

  const topN = (obj, n) => Object.keys(obj)
    .map(k => ({ name: k, count: obj[k] }))
    .sort((a, b) => b.count - a.count)
    .slice(0, n)

  const total = (history || []).length
  const topCategories = topN(catCount, 3)
  const topTags = topN(tagCount, 3)
  const favoriteCount = (favorites || []).length

  let headline
  if (total === 0) {
    headline = '还没有记录，转一转开启你们的味觉档案吧'
  } else {
    const cat = topCategories[0]
    headline = `已为你们定下 ${total} 餐，最常吃「${cat ? cat.name : '各种美味'}」`
  }

  const spicyRatio = total > 0 ? spicyCount / total : 0
  return {
    total,
    topCategories,
    topTags,
    spicyCount,
    spicyRatio,
    spicyPercent: Math.round(spicyRatio * 100), // 便于 WXML 直接展示，无需在模板做运算
    favoriteCount,
    headline
  }
}

// ========== 进化④：可解释推荐（结构化推荐理由） ==========
function buildRichReason(food, ctx) {
  if (!food) return ''
  const parts = []
  // 预算
  if (food.budget === '💰') parts.push('15元以内')
  else if (food.budget === '💰💰') parts.push('30元以内')
  else if (food.budget === '💰💰💰') parts.push('高预算')
  // 渠道
  if (ctx?.scene && food.availability) {
    const level = availabilityLevel(food, ctx.scene)
    if (level === '高') parts.push(`适合${ctx.scene}`)
  }
  // 辣度
  if (food.spicyLevel >= 2) parts.push(food.spicyLevel >= 3 ? '重辣' : '微辣')
  else if (food.dietWarnings?.includes('含辣')) parts.push('微辣')
  else parts.push('不辣')
  // 时间
  if (food.time === '快') parts.push('预计较快')
  else if (food.time === '慢') parts.push('适合慢慢吃')
  // 粒度
  if (food.itemLevel === '完整餐食') parts.push('完整一餐')
  else if (food.itemLevel === '单道菜') parts.push('家常小炒')
  // 个性化（兜底）
  return parts.join(' · ') || '换换口味，碰碰运气 🎲'
}

// ========== 进化⑤：决策连胜（学自微信运动 / Duolingo 的连续打卡） ==========
function dayKey(d) {
  return `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`
}

// 从历史日期算出「当前连胜 / 最长连胜 / 今天是否已决定」。now 可注入便于测试。
function computeStreak(history, now) {
  const today = now ? new Date(now) : new Date()
  const days = new Set()
  ;(history || []).forEach(h => {
    const d = new Date(h.date)
    if (!Number.isNaN(d.getTime())) days.add(dayKey(d))
  })

  const decidedToday = days.has(dayKey(today))
  // 当前连胜：从今天（或昨天，给「还没决定但昨天决定过」留活口）向前数连续天数。
  // 日期游标用 setDate 按日历日推进而非减 24h 毫秒——夏令时地区某天是 23/25 小时，毫秒法会断链。
  let current = 0
  const cursor = new Date(today)
  if (!decidedToday) cursor.setDate(cursor.getDate() - 1)
  while (days.has(dayKey(cursor))) {
    current++
    cursor.setDate(cursor.getDate() - 1)
  }

  // 最长连胜：把所有去重日期排序，相邻日判定同样走日历日（setDate）而非毫秒差
  const sorted = Array.from(days).map(k => {
    const [y, m, d] = k.split('-').map(Number)
    return new Date(y, m, d)
  }).sort((a, b) => a - b)
  let longest = 0, run = 0, prev = null
  for (const dt of sorted) {
    if (prev !== null) {
      const next = new Date(prev)
      next.setDate(next.getDate() + 1)
      run = next.getTime() === dt.getTime() ? run + 1 : 1
    } else {
      run = 1
    }
    if (run > longest) longest = run
    prev = dt
  }

  return { current, longest, decidedToday }
}

// ========== 进化⑥：一键凑一桌（学自美团凑单 / 盒马「一桌好菜」） ==========
// 为「情侣一起点多道菜」场景，挑选品类尽量不重复的多样化组合。rng 可注入。
// 池可包含配菜/汤品（canBeMeal=false）——这是它们在全应用唯一的可达入口；
// 但只要池里有能当主角的正餐（canBeMeal !== false），就保证组合里至少一道，不会凑出三碗汤。
function buildMealCombo(foods, count, rng) {
  const n = count || 3
  const shuffled = shuffleArray(foods, rng)
  const picked = []
  const usedCat = new Set()
  // 第 0 轮：先锁定一道能当主角的正餐
  const main = shuffled.find(f => f.canBeMeal !== false)
  if (main) { picked.push(main); usedCat.add(main.category) }
  // 第一轮：优先不同品类，保证一桌的多样性
  for (const f of shuffled) {
    if (picked.length >= n) break
    if (picked.includes(f)) continue
    if (!usedCat.has(f.category)) { picked.push(f); usedCat.add(f.category) }
  }
  // 第二轮：品类不够时，用剩余菜补足数量
  if (picked.length < n) {
    for (const f of shuffled) {
      if (picked.length >= n) break
      if (!picked.includes(f)) picked.push(f)
    }
  }
  return picked
}

// ========== 季节弱信号：纯本地、零依赖（替代需联网的实时天气） ==========
// 由当前月份推断适配的 weatherTags，喂给 foodWeight 的天气匹配。now 可注入便于测试。
function inferSeason(now) {
  const month = (now ? new Date(now) : new Date()).getMonth() + 1 // 1..12
  if (month >= 6 && month <= 8) return ['炎热适合']
  if (month === 12 || month === 1 || month === 2) return ['降温适合']
  return [] // 春秋中性，不加权（「雨天适合」需实时天气，季节方案不触发）
}

// ===== 扭蛋四档抽取（v8）=====
// state: { ssrPity, totalDraws }   ctx: { forcedRarity, festivalKoiBoost, hasTicket }
// 判定顺序：日历强制 > 新手第8抽 > KOI(无任何保底) > SSR(软保底+25硬保底) > SR > R；福签最后兜底抬档。
// KOI/SSR 出货均清零 ssrPity。返回 { rarity, ssrPity, usedTicket }。
function rollRarity4(state, ctx, rng) {
  const random = rng || Math.random
  const pity = (state && state.ssrPity) || 0
  const total = (state && state.totalDraws) || 0
  const c = ctx || {}
  let rarity
  if (c.forcedRarity) {
    rarity = c.forcedRarity
  } else if (total + 1 === NEWBIE_SSR_DRAW) {
    rarity = 'SSR'
  } else if (pity + 1 >= 25) {
    rarity = 'SSR'
  } else {
    const pKoi = RARITY_PROB.KOI * (c.festivalKoiBoost ? 5 : 1)
    const pSsr = Math.min(RARITY_PROB.SSR + pity * 0.01, 0.15)
    const r = random()
    if (r < pKoi) rarity = 'KOI'
    else if (r < pKoi + pSsr) rarity = 'SSR'
    else if (r < pKoi + pSsr + RARITY_PROB.SR) rarity = 'SR'
    else rarity = 'R'
  }
  let usedTicket = false
  if (c.hasTicket && rarity === 'R') { rarity = 'SR'; usedTicket = true }
  const clearPity = rarity === 'SSR' || rarity === 'KOI'
  return { rarity, ssrPity: clearPity ? 0 : pity + 1, usedTicket }
}

// 档内壳色随机：命中上一次壳色则顺移一位（伪随机更像随机）；单色档直接返回。
function pickShellColor(rarity, lastShell, rng) {
  const colors = SHELL_COLORS[rarity] || SHELL_COLORS.R
  if (colors.length === 1) return colors[0]
  const random = rng || Math.random
  let idx = Math.min(Math.floor(random() * colors.length), colors.length - 1)
  if (colors[idx] === lastShell) idx = (idx + 1) % colors.length
  return colors[idx]
}

// ===== 时段配额：每窗 15 次，3/9/15/21 点刷新（本地时间）=====
function quotaWindowStart(now = Date.now()) {
  const d = new Date(now)
  const h = d.getHours()
  const s = new Date(d)
  if (h < QUOTA_ANCHORS[0]) { s.setDate(s.getDate() - 1); s.setHours(21, 0, 0, 0); return s.getTime() }
  let anchor = QUOTA_ANCHORS[0]
  for (const a of QUOTA_ANCHORS) if (h >= a) anchor = a
  s.setHours(anchor, 0, 0, 0)
  return s.getTime()
}

// record: { windowStart, used } | null → 归一化为含 remaining 的当前窗状态（旧窗自动重置）
function quotaState(record, now = Date.now()) {
  const ws = quotaWindowStart(now)
  if (!record || record.windowStart !== ws) return { windowStart: ws, used: 0, remaining: QUOTA_PER_WINDOW }
  return { windowStart: ws, used: record.used, remaining: Math.max(0, QUOTA_PER_WINDOW - record.used) }
}

function nextQuotaRefresh(now = Date.now()) {
  const d = new Date(now)
  const h = d.getHours()
  const s = new Date(d)
  const next = QUOTA_ANCHORS.find(a => h < a)
  if (next !== undefined) s.setHours(next, 0, 0, 0)
  else { s.setDate(s.getDate() + 1); s.setHours(QUOTA_ANCHORS[0], 0, 0, 0) }
  return s.getTime()
}

// ===== 饭运日历：累计活跃天数（断签不清零），每轮 52 天 =====
// record: { activeDays, lastDay, claimed:[], cycle } | null
// 当日首抽推进天数并检查里程碑；第 52 天里程碑领取即重置开新一轮。
// 注意：dayKey 月份从 0 计，仅作相等比较的不透明 key，禁止 new Date() 反解析
function calendarOnDraw(record, now = Date.now()) {
  const today = dayKey(new Date(now))
  const rec = record ? { ...record, claimed: (record.claimed || []).slice() } : { activeDays: 0, lastDay: '', claimed: [], cycle: 0 }
  if (rec.lastDay === today) return { record: rec, forcedRarity: null } // 同日再抽：无事发生
  rec.lastDay = today
  rec.activeDays += 1
  const m = CALENDAR_MILESTONES.find(x => x.day === rec.activeDays && !rec.claimed.includes(x.day))
  if (!m) return { record: rec, forcedRarity: null }
  rec.claimed.push(m.day)
  if (m.day === CALENDAR_CYCLE_DAYS) {
    return { record: { activeDays: 0, lastDay: today, claimed: [], cycle: rec.cycle + 1 }, forcedRarity: m.rarity }
  }
  return { record: rec, forcedRarity: m.rarity }
}

// ===== 福签发放：streak 每满 7 天发一张；断签清签不动保底；同日幂等 =====
// state: { tickets, lastGrantDay } → { tickets, lastGrantDay, granted }
function evaluateTicketGrant(history, state, now = Date.now()) {
  const s = state || { tickets: 0, lastGrantDay: '' }
  const today = dayKey(new Date(now))
  const cur = computeStreak(history, now).current
  if (cur === 0 && (s.tickets || 0) > 0) return { tickets: 0, lastGrantDay: s.lastGrantDay || '', granted: false } // 断签清签
  if (cur > 0 && cur % 7 === 0 && s.lastGrantDay !== today) {
    return { tickets: (s.tickets || 0) + 1, lastGrantDay: today, granted: true }
  }
  return { tickets: s.tickets || 0, lastGrantDay: s.lastGrantDay || '', granted: false }
}

// ===== 卡面配色表：WXSS 壳色变量与 canvas 分享卡的单一数据源 =====
const CARD_PALETTES = {
  milk:     { barFrom: '#C9BCAE', barTo: '#B5A793', artBg: '#FBF6EC', nameColor: '#2B2B2B', cardBg: '#FFFDF6', rayColor: 'rgba(0,0,0,0)' },
  sky:      { barFrom: '#9FD8F7', barTo: '#6FB5DE', artBg: '#F0F9FF', nameColor: '#2B2B2B', cardBg: '#FFFDF6', rayColor: 'rgba(0,0,0,0)' },
  leaf:     { barFrom: '#AEE49E', barTo: '#7FC56C', artBg: '#F2FBEE', nameColor: '#2B2B2B', cardBg: '#FFFDF6', rayColor: 'rgba(0,0,0,0)' },
  mando:    { barFrom: '#FFBE7E', barTo: '#EE9445', artBg: '#FFF6EB', nameColor: '#2B2B2B', cardBg: '#FFFDF6', rayColor: 'rgba(0,0,0,0)' },
  pink:     { barFrom: '#FF8FA3', barTo: '#F76D88', artBg: '#FFF0F3', nameColor: '#2B2B2B', cardBg: '#FFFDF6', rayColor: 'rgba(255,120,150,0.20)' },
  grape:    { barFrom: '#A78BFF', barTo: '#7E62DE', artBg: '#F5F1FF', nameColor: '#2B2B2B', cardBg: '#FFFDF6', rayColor: 'rgba(167,139,255,0.22)' },
  mint:     { barFrom: '#5ED8B5', barTo: '#34AE8C', artBg: '#EFFBF6', nameColor: '#2B2B2B', cardBg: '#FFFDF6', rayColor: 'rgba(62,201,167,0.20)' },
  ice:      { barFrom: '#DCE9F8', barTo: '#B9D0EC', artBg: '#E8F1FB', nameColor: '#2B2B2B', cardBg: '#FBFDFF', rayColor: 'rgba(170,205,242,0.13)' },
  goldia:   { barFrom: '#F6E7B8', barTo: '#E5C878', artBg: '#FAF0D2', nameColor: '#2B2B2B', cardBg: '#FFFEF8', rayColor: 'rgba(226,196,116,0.16)' },
  blackdia: { barFrom: '#211C33', barTo: '#4A4170', artBg: '#15121F', nameColor: '#FFFFFF', cardBg: '#100D17', rayColor: 'rgba(200,220,255,0.20)' },
}
// 配色只由 shell 决定（壳色已隐含稀有度）；曾有一个未使用的 rarity 形参，已删。
function cardPalette(shell) {
  return CARD_PALETTES[shell] || CARD_PALETTES.milk
}

// ===== 节日判定（锦鲤 ×5 彩头）=====
// 固定公历节 + 七夕公历对照表（农历换算无依赖不可行，硬编码至 2045）。
// ⚠️ 超出表的年份：七夕彩头静默失效（QIXI_DATES[year]===undefined → 不触发、不报错、不误判其它日期），
// 续期须用权威万年历逐年核对「农历七月初七」的公历日期后补入，不可凭算法/凭记忆填（红线：历法数据不编造）。
// 来源：2026-2034 双源核对一致；2035-2045 采用作者提供的万年历表（年际 -10~-12 平年 / +18~+19 闰月年，自洽）。
// ⚠️ 2035 原硬编码 08-09，作者表为 08-10（差 1 天），已采纳 08-10；发布前请就这一天再核一次权威万年历。
const FESTIVAL_FIXED = ['02-14', '05-20', '05-21']
const QIXI_DATES = {
  2026: '08-19', 2027: '08-08', 2028: '08-26', 2029: '08-16', 2030: '08-05',
  2031: '08-24', 2032: '08-12', 2033: '08-01', 2034: '08-20', 2035: '08-10',
  2036: '08-28', 2037: '08-17', 2038: '08-07', 2039: '08-26', 2040: '08-14',
  2041: '08-03', 2042: '08-22', 2043: '08-11', 2044: '07-31', 2045: '08-19',
}
function isFestival(date, anniversaries) {
  const d = date instanceof Date ? date : new Date(date)
  const mmdd = `${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
  if (FESTIVAL_FIXED.includes(mmdd)) return true
  if (QIXI_DATES[d.getFullYear()] === mmdd) return true
  return (anniversaries || []).includes(mmdd)
}

// ===== 图鉴聚合（首页「我的」tab 渲染数据，纯映射，从 switchTab 下沉）=====
// 图鉴记录 → 迷你卡渲染数据：脏数据过滤 + 稳定档序(rarityOrder) + topShell 高档优先。
function buildDexView(collection, rarityOrder) {
  return (collection || [])
    .filter(e => e && typeof e === 'object' && e.name)   // 历史脏数据（裸字符串/null/缺字段）不进渲染
    .map(e => {
      const tiers = rarityOrder.filter(t => t in (e.tiers || {}))   // 稳定档位序，不依赖键插入序
      const top = ['KOI', 'SSR', 'SR', 'R'].find(t => tiers.includes(t)) || 'R'
      const topShell = ((e.tiers || {})[top] || {}).shell || 'milk'
      // 只挑渲染字段，不 spread 整条记录（tiers 等大字段不过渲染层）；category 仅供分册过滤
      return { name: e.name, emoji: e.emoji, dexNo: e.dexNo, category: e.category || '', topShell, tierDots: tiers, full: tiers.length === 4 }
    })
}

// 分册书架：分母只计可抽主结果菜（enabled!==false && canBeMeal!==false，出池/配菜不计，避免永远集不满）；
// 首项恒为「全部」；按 categoryOptions 顺序列命中册；词表外分类（老备份/自建菜）兜底追加不丢册。
function buildDexBooks(dexView, foods, categoryOptions) {
  const enabledFoods = (foods || []).filter(f => f.enabled !== false && f.canBeMeal !== false)
  const totalByCat = {}
  enabledFoods.forEach(f => { totalByCat[f.category] = (totalByCat[f.category] || 0) + 1 })
  const litByCat = {}
  dexView.forEach(d => { if (d.category) litByCat[d.category] = (litByCat[d.category] || 0) + 1 })
  const books = [{ cat: '全部', lit: dexView.length, total: enabledFoods.length }]
  const seenCats = new Set()
  categoryOptions.forEach(cat => {
    if (litByCat[cat]) { seenCats.add(cat); books.push({ cat, lit: litByCat[cat], total: totalByCat[cat] || 0 }) }
  })
  // 词表外分类（老备份/自建菜）兜底追加，不丢册
  Object.keys(litByCat).forEach(cat => {
    if (!seenCats.has(cat)) books.push({ cat, lit: litByCat[cat], total: totalByCat[cat] || 0 })
  })
  return books
}

// 里程碑称号：earned=已达成最高称号(未达成'')；next=第一个未达成的 {n,title} 或 null；current=litCount。
function dexMilestone(litCount, milestones) {
  const earnedM = milestones.filter(m => litCount >= m.n).pop()
  const nextM = milestones.find(m => litCount < m.n) || null
  return { current: litCount, next: nextM, earned: earnedM ? earnedM.title : '' }
}

// ===== 揭晓时长系数（从 onTapBox 下沉，纯函数；逐字复刻原 onTapBox 真实逻辑）=====
// 真实逻辑：fast = 设置快速揭晓 || 同会话非首抽(sessionDrawCount>0)，与 reduceMotion 无关；
// factor = reduceMotion ? REDUCED_TOTAL_MS/总时长 : (fast ? FAST_REVEAL_FACTOR : 1)。
// consts 逐键可注入覆盖默认（便于测试），缺省取 options.js 的单一权威常量。
function revealFactor(settings, sessionDrawCount, timelineEntry, consts) {
  const reduced = (consts && consts.REDUCED_TOTAL_MS != null) ? consts.REDUCED_TOTAL_MS : REDUCED_TOTAL_MS
  const fastF = (consts && consts.FAST_REVEAL_FACTOR != null) ? consts.FAST_REVEAL_FACTOR : FAST_REVEAL_FACTOR
  const fast = !!((settings && settings.fastReveal) || sessionDrawCount > 0)
  const factor = (settings && settings.reduceMotion)
    ? reduced / timelineEntry.total
    : (fast ? fastF : 1)
  return { factor, fast }
}

module.exports = {
  filterFoods,
  filterFoodsWithFallback,
  inferMealPeriod,
  THREE_DAYS,
  matchesScene,
  availabilityLevel,
  foodHasTag,
  foodWeight,
  weightedPick,
  weightedPickIndex,
  buildTasteProfile,
  buildRichReason,
  computeStreak,
  buildMealCombo,
  inferSeason,
  rollRarity4,
  pickShellColor,
  quotaWindowStart,
  quotaState,
  nextQuotaRefresh,
  calendarOnDraw,
  isFestival,
  cardPalette,
  evaluateTicketGrant,
  buildDexView,
  buildDexBooks,
  dexMilestone,
  revealFactor
}
