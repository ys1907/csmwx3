const test = require('node:test')
const assert = require('node:assert')
const {
  filterFoods, filterFoodsWithFallback, inferMealPeriod,
  matchesScene, availabilityLevel, foodHasTag,
  foodWeight, weightedPick, weightedPickIndex, buildTasteProfile,
  computeStreak, buildMealCombo,
  buildRichReason, inferSeason, rollRarity4, pickShellColor,
  quotaWindowStart, quotaState, nextQuotaRefresh,
  calendarOnDraw, isFestival, cardPalette, evaluateTicketGrant,
  buildDexView, buildDexBooks, dexMilestone, revealFactor
} = require('./foodLogic.js')
const { RARITY_PROB, SHELL_COLORS, CATEGORY_OPTIONS, DEX_MILESTONES } = require('../data/options.js')

const FOODS = [
  { name: '红烧肉', category: '家常菜', scene: '自己做', budget: '💰💰', time: '快', tags: ['肉', '甜'] },
  { name: '麻辣烫', category: '火锅冒菜', scene: '外卖', budget: '💰💰', time: '快', tags: ['辣', '热'] },
  { name: '白灼菜心', category: '家常菜', scene: '自己做', budget: '💰💰', time: '快', tags: ['素', '清淡'] },
]
const NO_FILTER = { sceneIdx: 0, budgetIdx: 0, timeIdx: 0, avoid: '' }

test('filterFoods: 无筛选返回全集', () => {
  const r = filterFoods(FOODS, NO_FILTER, { excludeRecent: false })
  assert.strictEqual(r.length, 3)
})

test('filterFoods: 场景维度精确过滤', () => {
  const r = filterFoods(FOODS, { ...NO_FILTER, sceneIdx: 1 }, { excludeRecent: false }) // 外卖
  assert.deepStrictEqual(r.map(f => f.name), ['麻辣烫'])
})

test('filterFoods: 预算/时间维度', () => {
  assert.strictEqual(filterFoods(FOODS, { ...NO_FILTER, budgetIdx: 2 }, {}).length, 3) // 💰💰
  assert.strictEqual(filterFoods(FOODS, { ...NO_FILTER, timeIdx: 2 }, {}).length, 0)   // 慢
})

test('filterFoods: avoid 支持中英逗号与空格分隔', () => {
  assert.strictEqual(filterFoods(FOODS, { ...NO_FILTER, avoid: '辣' }, {}).length, 2)
  assert.strictEqual(filterFoods(FOODS, { ...NO_FILTER, avoid: '辣，素' }, {}).length, 1)
  assert.strictEqual(filterFoods(FOODS, { ...NO_FILTER, avoid: '辣 素' }, {}).length, 1)
})

test('filterFoods: excludeRecent 仅排除 3 天内、跳过非法日期', () => {
  const now = Date.now()
  const day = 24 * 60 * 60 * 1000
  const recent = [{ name: '红烧肉', date: new Date(now - day).toISOString() }]
  assert.strictEqual(filterFoods(FOODS, NO_FILTER, { excludeRecent: true, history: recent, now }).length, 2)

  const stale = [{ name: '红烧肉', date: new Date(now - 4 * day).toISOString() }]
  assert.strictEqual(filterFoods(FOODS, NO_FILTER, { excludeRecent: true, history: stale, now }).length, 3)

  const bad = [{ name: '红烧肉', date: 'not-a-date' }]
  assert.strictEqual(filterFoods(FOODS, NO_FILTER, { excludeRecent: true, history: bad, now }).length, 3)
})

test('filterFoods: 组合条件可得空集', () => {
  const r = filterFoods(FOODS, { sceneIdx: 1, budgetIdx: 0, timeIdx: 0, avoid: '辣' }, {})
  assert.strictEqual(r.length, 0)
})

test('filterFoods: 口味维度按 tags 过滤', () => {
  // TASTE_OPTIONS = ['全部口味', '辣', '甜', '酸', '鲜']
  const spicy = filterFoods(FOODS, { ...NO_FILTER, tasteIdx: 1 }, { excludeRecent: false })
  assert.deepStrictEqual(spicy.map(f => f.name), ['麻辣烫'])
  const sweet = filterFoods(FOODS, { ...NO_FILTER, tasteIdx: 2 }, { excludeRecent: false })
  assert.deepStrictEqual(sweet.map(f => f.name), ['红烧肉'])
})

// ===== 场景/标签匹配（词表已全库归一，引擎按字面比较；旧词归一在 migrateFood，见 util.test.js） =====

test('matchesScene: scenes 数组是唯一匹配权威', () => {
  const food = { scene: '外卖', scenes: ['外卖', '堂食', '公司食堂'] }
  assert.strictEqual(matchesScene(food, '堂食'), true)
  assert.strictEqual(matchesScene(food, '公司食堂'), true)
  assert.strictEqual(matchesScene(food, '外卖'), true)
  assert.strictEqual(matchesScene(food, '自己做'), false)
})

test('matchesScene: 无 scenes 数组时回退顶层 scene', () => {
  assert.strictEqual(matchesScene({ scene: '堂食' }, '堂食'), true)
  assert.strictEqual(matchesScene({ scene: '堂食', scenes: [] }, '堂食'), true)
  assert.strictEqual(matchesScene({ scene: '自己做' }, '外卖'), false)
})

test('filterFoods: 场景过滤按 scenes 命中（公司食堂/堂食均可达）', () => {
  const foods = [
    { name: '木须肉套餐', scene: '堂食', scenes: ['堂食', '公司食堂'], budget: '💰', time: '快', tags: [] },
    { name: '红烧肉', scene: '自己做', budget: '💰💰', time: '快', tags: [] },
  ]
  // SCENE_OPTIONS = ['全部场景', '外卖', '堂食', '自己做', '公司食堂']
  const canteen = filterFoods(foods, { ...NO_FILTER, sceneIdx: 4 }, { excludeRecent: false })
  assert.deepStrictEqual(canteen.map(f => f.name), ['木须肉套餐'])
  const dineIn = filterFoods(foods, { ...NO_FILTER, sceneIdx: 2 }, { excludeRecent: false })
  assert.deepStrictEqual(dineIn.map(f => f.name), ['木须肉套餐'])
})

test('availabilityLevel: 按统一词表 key 直查', () => {
  const food = { availability: { 外卖: '高', 堂食: '中', 自己做: '低', 公司食堂: '极低' } }
  assert.strictEqual(availabilityLevel(food, '公司食堂'), '极低')
  assert.strictEqual(availabilityLevel(food, '堂食'), '中')
  assert.strictEqual(availabilityLevel({}, '外卖'), undefined)
})

test('foodHasTag: 字面匹配 + 「辣」的 spicyLevel 语义兜底', () => {
  assert.strictEqual(foodHasTag({ tags: ['肉'] }, '肉'), true)
  assert.strictEqual(foodHasTag({ tags: ['清淡'] }, '肉'), false)
  // 只标了辣度没打「辣」tag 的菜，「辣」也要认
  assert.strictEqual(foodHasTag({ tags: [], spicyLevel: 2 }, '辣'), true)
  assert.strictEqual(foodHasTag({ tags: [], spicyLevel: 0 }, '辣'), false)
})

test('filterFoods: 避雷按统一词表精确拦截', () => {
  const foods = [
    { name: '酱大骨', scene: '堂食', budget: '💰💰', time: '慢', tags: ['肉'] },
    { name: '白灼菜心', scene: '自己做', budget: '💰', time: '快', tags: ['素', '清淡'] },
  ]
  const r = filterFoods(foods, { ...NO_FILTER, avoid: '肉' }, {})
  assert.deepStrictEqual(r.map(f => f.name), ['白灼菜心'])
  const r2 = filterFoods(foods, { ...NO_FILTER, avoid: '素' }, {})
  assert.deepStrictEqual(r2.map(f => f.name), ['酱大骨'])
})

// ===== 进化①②：加权推荐 + 负反馈降权 =====

test('foodWeight: 收藏加成、口味加成、拒绝降权', () => {
  const base = { name: 'x', tags: [] }
  assert.strictEqual(foodWeight(base, {}), 1) // 无偏好 = 基准 1
  assert.strictEqual(foodWeight({ name: 'x', tags: [] }, { favoriteSet: new Set(['x']) }), 2.5)
  assert.ok(foodWeight({ name: 'x', tags: ['辣'] }, { tasteCounts: { 辣: 2 } }) > 1)
  // 拒绝项被强力降权但不清零
  const w = foodWeight({ name: 'x', tags: [] }, { rejectedSet: new Set(['x']) })
  assert.ok(w > 0 && w < 0.2)
})

test('weightedPickIndex: 空池返回 -1，权重全 0 退化均匀', () => {
  assert.strictEqual(weightedPickIndex([], {}), -1)
  // 所有项被拒绝（权重极小但 >0），仍能取到下标
  const pool = [{ name: 'a', tags: [] }, { name: 'b', tags: [] }]
  const prefs = { rejectedSet: new Set(['a', 'b']) }
  assert.ok(weightedPickIndex(pool, prefs, () => 0.5) >= 0)
})

test('weightedPick: 高权重项在确定 rng 下被选中', () => {
  const pool = [{ name: '冷门', tags: [] }, { name: '最爱', tags: [] }]
  const prefs = { favoriteSet: new Set(['最爱']) } // 权重 1 vs 2.5，total 3.5
  // r = 0.9*3.5 = 3.15 → 跳过冷门(1) 落到最爱
  assert.strictEqual(weightedPick(pool, prefs, () => 0.9).name, '最爱')
})

test('weightedPick: ε-greedy 探索概率可突破权重偏见', () => {
  const pool = [{ name: '热门', tags: [] }, { name: '冷门', tags: [] }]
  const prefs = { favoriteSet: new Set(['热门']) } // 热门权重 2.5，冷门 1
  // 第一次 rng=0.05(<0.10) 触发探索，第二次 rng=0.99 选中第二个
  let calls = 0
  const rng = () => { calls++; return calls === 1 ? 0.05 : 0.99 }
  assert.strictEqual(weightedPick(pool, prefs, rng).name, '冷门')
})

// ===== 进化③：口味画像 =====

test('buildTasteProfile: 空历史给出引导文案', () => {
  const p = buildTasteProfile([], [], FOODS)
  assert.strictEqual(p.total, 0)
  assert.strictEqual(p.topCategories.length, 0)
  assert.ok(p.headline.includes('还没有记录'))
})

test('buildTasteProfile: 统计品类/标签/辣度占比', () => {
  const history = [
    { name: '红烧肉' }, { name: '红烧肉' }, { name: '麻辣烫' }, { name: '不存在的菜' }
  ]
  const p = buildTasteProfile(history, [{ name: '红烧肉' }], FOODS)
  assert.strictEqual(p.total, 4)                       // 含未知菜也计入决策次数
  assert.strictEqual(p.topCategories[0].name, '家常菜') // 红烧肉×2 → 家常菜 居首
  assert.strictEqual(p.topCategories[0].count, 2)
  assert.strictEqual(p.favoriteCount, 1)
  assert.strictEqual(p.spicyCount, 1)                  // 仅麻辣烫含「辣」
  assert.ok(Math.abs(p.spicyRatio - 0.25) < 1e-9)
  assert.ok(p.headline.includes('4 餐'))
})

// ===== 回退阶梯与餐段推断（filterFoodsWithFallback / inferMealPeriod） =====

const FB_BASE = { sceneIdx: 0, budgetIdx: 0, timeIdx: 0, tasteIdx: 0, avoid: '', requireMeal: false }
const fbFood = (name, weight, periods) => ({
  name, scene: '自己做', budget: '💰', time: '快', tags: [],
  defaultPoolWeight: weight, mealPeriods: periods,
})

test('回退阶梯①：时段命中且池命中 → 只返回池菜', () => {
  const foods = [
    fbFood('池内早餐', 0.5, ['早餐']),
    fbFood('池外早餐', 0, ['早餐']),
    fbFood('池内午餐', 0.5, ['午餐']),
  ]
  const r = filterFoodsWithFallback(foods, FB_BASE, '早餐', {})
  assert.deepStrictEqual(r.map(f => f.name), ['池内早餐'])
})

test('回退阶梯②：时段命中但全在池外 → 时段匹配优先于池约束', () => {
  const foods = [
    fbFood('池外早餐', 0, ['早餐']),
    fbFood('池内午餐', 0.5, ['午餐']), // 不应为了进池而放宽时段
  ]
  const r = filterFoodsWithFallback(foods, FB_BASE, '早餐', {})
  assert.deepStrictEqual(r.map(f => f.name), ['池外早餐'])
})

test('回退阶梯③：时段无命中 → 放宽时段后池优先', () => {
  const foods = [
    fbFood('池内午餐', 0.5, ['午餐']),
    fbFood('池外午餐', 0, ['午餐']),
  ]
  const r = filterFoodsWithFallback(foods, FB_BASE, '早餐', {})
  assert.deepStrictEqual(r.map(f => f.name), ['池内午餐'])
})

test('回退阶梯③兜底：放宽时段后仍全在池外 → 返回非池菜', () => {
  const foods = [fbFood('池外午餐', 0, ['午餐'])]
  const r = filterFoodsWithFallback(foods, FB_BASE, '早餐', {})
  assert.deepStrictEqual(r.map(f => f.name), ['池外午餐'])
})

test('回退阶梯：硬条件不满足时如实返回空（回退只放宽时段与池，不放宽筛选）', () => {
  const foods = [fbFood('池内午餐', 0.5, ['午餐'])]
  const r = filterFoodsWithFallback(foods, { ...FB_BASE, avoid: '辣 甜 酸' , budgetIdx: 3 }, '早餐', {})
  assert.deepStrictEqual(r, [])
})

test('inferMealPeriod: 五个小时边界（5/10/14/17/22）', () => {
  const at = h => new Date(2026, 5, 10, h, 0, 0).getTime()
  assert.strictEqual(inferMealPeriod(at(4)), '夜宵')
  assert.strictEqual(inferMealPeriod(at(5)), '早餐')   // 下界含
  assert.strictEqual(inferMealPeriod(at(9)), '早餐')
  assert.strictEqual(inferMealPeriod(at(10)), '午餐')  // 10 整点已是午餐
  assert.strictEqual(inferMealPeriod(at(13)), '午餐')
  assert.strictEqual(inferMealPeriod(at(14)), '加餐')
  assert.strictEqual(inferMealPeriod(at(16)), '加餐')
  assert.strictEqual(inferMealPeriod(at(17)), '晚餐')
  assert.strictEqual(inferMealPeriod(at(21)), '晚餐')
  assert.strictEqual(inferMealPeriod(at(22)), '夜宵')
  assert.strictEqual(inferMealPeriod(at(0)), '夜宵')
})

// ===== 进化⑤：决策连胜 =====

test('computeStreak: 今天+昨天+前天 连续 3 天', () => {
  const now = new Date(2026, 4, 31, 12, 0, 0).getTime()
  const day = 24 * 60 * 60 * 1000
  const history = [
    { date: new Date(now).toISOString() },
    { date: new Date(now - day).toISOString() },
    { date: new Date(now - 2 * day).toISOString() },
  ]
  const s = computeStreak(history, now)
  assert.strictEqual(s.current, 3)
  assert.strictEqual(s.longest, 3)
  assert.strictEqual(s.decidedToday, true)
})

test('computeStreak: 今天没决定但昨天有 → 连胜仍存活', () => {
  const now = new Date(2026, 4, 31, 12, 0, 0).getTime()
  const day = 24 * 60 * 60 * 1000
  const s = computeStreak([{ date: new Date(now - day).toISOString() }], now)
  assert.strictEqual(s.current, 1)
  assert.strictEqual(s.decidedToday, false)
})

test('computeStreak: 断档后 current 归零、longest 保留', () => {
  const now = new Date(2026, 4, 31, 12, 0, 0).getTime()
  const day = 24 * 60 * 60 * 1000
  const history = [
    { date: new Date(now - 5 * day).toISOString() }, // 5 天前
    { date: new Date(now - 6 * day).toISOString() }, // 6 天前（与上面连成 2）
  ]
  const s = computeStreak(history, now)
  assert.strictEqual(s.current, 0)
  assert.strictEqual(s.longest, 2)
})

test('computeStreak: 空历史', () => {
  const s = computeStreak([], Date.now())
  assert.deepStrictEqual(s, { current: 0, longest: 0, decidedToday: false })
})

// ===== 进化⑥：一键凑一桌 =====

test('buildMealCombo: 优先不同品类、数量正确、无重复', () => {
  const foods = [
    { name: 'a', category: '家常菜' }, { name: 'b', category: '家常菜' },
    { name: 'c', category: '西式简餐' }, { name: 'd', category: '日韩料理' },
  ]
  const combo = buildMealCombo(foods, 3, () => 0) // 注入定长 rng，确定性
  assert.strictEqual(combo.length, 3)
  assert.strictEqual(new Set(combo.map(f => f.name)).size, 3) // 无重复菜
  assert.strictEqual(new Set(combo.map(f => f.category)).size, 3) // 三种不同品类
})

test('buildMealCombo: 品类不足时用剩余菜补足数量', () => {
  const foods = [
    { name: 'a', category: '家常菜' }, { name: 'b', category: '家常菜' }, { name: 'c', category: '家常菜' },
  ]
  const combo = buildMealCombo(foods, 3, () => 0)
  assert.strictEqual(combo.length, 3)
  assert.strictEqual(new Set(combo.map(f => f.name)).size, 3)
})

test('buildMealCombo: 池含配菜/汤品时保证至少一道正餐', () => {
  const foods = [
    { name: '紫菜蛋花汤', category: '汤粥炖品', canBeMeal: false },
    { name: '拍黄瓜', category: '配菜', canBeMeal: false },
    { name: '蒜蓉西兰花', category: '配菜', canBeMeal: false },
    { name: '红烧肉', category: '家常菜', canBeMeal: true },
  ]
  // 多个 rng 种子下都必须含正餐
  for (const seed of [0, 0.3, 0.6, 0.99]) {
    const combo = buildMealCombo(foods, 3, () => seed)
    assert.strictEqual(combo.length, 3)
    assert.ok(combo.some(f => f.canBeMeal !== false), `seed=${seed} 组合应含至少一道正餐`)
    assert.strictEqual(new Set(combo.map(f => f.name)).size, 3, '无重复')
  }
})

test('buildMealCombo: 全是配菜的极端池也能凑满（无正餐可锁定时回退）', () => {
  const foods = [
    { name: '拍黄瓜', category: '配菜', canBeMeal: false },
    { name: '蛋花汤', category: '汤粥炖品', canBeMeal: false },
    { name: '糖葫芦', category: '甜品饮品', canBeMeal: false },
  ]
  const combo = buildMealCombo(foods, 3, () => 0)
  assert.strictEqual(combo.length, 3)
})

// ===== 进化⑦：智能池过滤与权重分层 =====

test('filterFoods: 严格模式下排除 canBeMeal=false', () => {
  const foods = [
    { name: '红烧肉', canBeMeal: true, scene: '自己做', budget: '💰', time: '快', tags: ['肉'] },
    { name: '豆浆', canBeMeal: false, scene: '堂食', budget: '💰', time: '快', tags: [] },
    { name: '玉米排骨汤', canBeMeal: false, scene: '自己做', budget: '💰', time: '慢', tags: [] },
  ]
  // 默认 requireMeal 不为 false → 只返回 canBeMeal=true
  const r = filterFoods(foods, { sceneIdx: 0, budgetIdx: 0, timeIdx: 0, tasteIdx: 0, avoid: '' }, {})
  assert.strictEqual(r.length, 1)
  assert.strictEqual(r[0].name, '红烧肉')
})

test('filterFoods: 关闭严格模式后 canBeMeal=false 也进入池', () => {
  const foods = [
    { name: '红烧肉', canBeMeal: true, scene: '自己做', budget: '💰', time: '快', tags: [] },
    { name: '豆浆', canBeMeal: false, scene: '堂食', budget: '💰', time: '快', tags: [] },
  ]
  const r = filterFoods(foods, { sceneIdx: 0, budgetIdx: 0, timeIdx: 0, tasteIdx: 0, avoid: '', requireMeal: false }, {})
  assert.strictEqual(r.length, 2)
})

test('filterFoods: 时段过滤 mealPeriod', () => {
  const foods = [
    { name: '油条', canBeMeal: false, scene: '堂食', budget: '💰', time: '快', tags: [], mealPeriods: ['早餐', '加餐'] },
    { name: '红烧肉', canBeMeal: true, scene: '自己做', budget: '💰', time: '快', tags: [], mealPeriods: ['午餐', '晚餐'] },
  ]
  const r = filterFoods(foods, { sceneIdx: 0, budgetIdx: 0, timeIdx: 0, tasteIdx: 0, avoid: '', requireMeal: false, mealPeriod: '早餐' }, {})
  assert.strictEqual(r.length, 1)
  assert.strictEqual(r[0].name, '油条')
})

test('filterFoods: 排除 enabled=false', () => {
  const foods = [
    { name: '红烧肉', canBeMeal: true, enabled: true, scene: '自己做', budget: '💰', time: '快', tags: [] },
    { name: '辣椒船', canBeMeal: true, enabled: false, scene: '堂食', budget: '💰', time: '快', tags: [] },
  ]
  const r = filterFoods(foods, { sceneIdx: 0, budgetIdx: 0, timeIdx: 0, tasteIdx: 0, avoid: '' }, {})
  assert.strictEqual(r.length, 1)
  assert.strictEqual(r[0].name, '红烧肉')
})

test('foodWeight: defaultPoolWeight 基础权重生效', () => {
  const low = { name: 'a', defaultPoolWeight: 0.3, tags: [] }
  const high = { name: 'b', defaultPoolWeight: 1.0, tags: [] }
  const wLow = foodWeight(low, {})
  const wHigh = foodWeight(high, {})
  assert.ok(wHigh > wLow, '高池权重应大于低池权重')
  assert.ok(wLow > 0, '低池权重保底非零')
})

test('foodWeight: canBeMeal=false 的 defaultPoolWeight 为 0 时仍保底', () => {
  const food = { name: 'a', defaultPoolWeight: 0, tags: [] }
  const w = foodWeight(food, {})
  assert.strictEqual(w, 0.01)
})

test('foodWeight: 冷却族 3 天内降权', () => {
  const now = Date.now()
  const food = { name: '四川火锅', cooldownFamilyId: '火锅族', tags: [] }
  const prefsCold = { cooldownFamilyPicks: { '火锅族': now - 24 * 60 * 60 * 1000 } } // 1 天前
  const prefsHot = { cooldownFamilyPicks: { '火锅族': now - 5 * 24 * 60 * 60 * 1000 } } // 5 天前
  const wCold = foodWeight(food, prefsCold)
  const wHot = foodWeight(food, prefsHot)
  assert.ok(wCold < wHot, '3 天内同类应降权')
})

test('foodWeight: 冷却时间源可经 ctx.now 注入（时间旅行确定性）', () => {
  const pickedAt = new Date(2026, 0, 1).getTime()
  const food = { name: '四川火锅', cooldownFamilyId: '火锅族', tags: [] }
  const prefs = { cooldownFamilyPicks: { '火锅族': pickedAt } }
  const day = 24 * 60 * 60 * 1000
  const wWithin = foodWeight(food, prefs, { now: pickedAt + 2 * day })  // 2 天后：冷却中
  const wAfter = foodWeight(food, prefs, { now: pickedAt + 4 * day })   // 4 天后：冷却结束
  assert.ok(wWithin < wAfter, 'ctx.now 应驱动冷却判定')
  assert.strictEqual(wAfter, 1)
})

// ===== 进化⑧：数据字段扩充 + 受约束随机 =====

test('filterFoods: itemLevel 过滤正餐模式', () => {
  const foods = [
    { name: '红烧肉', itemLevel: '单道菜', canBeMeal: true, scene: '自己做', budget: '💰', time: '快', tags: [] },
    { name: '豆浆', itemLevel: '早餐单品', canBeMeal: false, scene: '堂食', budget: '💰', time: '快', tags: [], mealPeriods: ['早餐'] },
    { name: '拍黄瓜', itemLevel: '配菜', canBeMeal: false, scene: '自己做', budget: '💰', time: '快', tags: [] },
  ]
  const r = filterFoods(foods, { sceneIdx: 0, budgetIdx: 0, timeIdx: 0, tasteIdx: 0, avoid: '', itemLevel: '正餐' }, {})
  assert.strictEqual(r.length, 1)
  assert.strictEqual(r[0].name, '红烧肉')
})

test('filterFoods: availability 渠道过滤', () => {
  const foods = [
    { name: '烤全羊', availability: { 外卖: '极低', 堂食: '高', 自己做: '极低', 食堂: '极低' }, canBeMeal: true, scene: '堂食', budget: '💰💰💰', time: '慢', tags: [] },
    { name: '黄焖鸡', availability: { 外卖: '高', 堂食: '中', 自己做: '低', 食堂: '高' }, canBeMeal: true, scene: '外卖', budget: '💰💰', time: '慢', tags: [] },
  ]
  const r = filterFoods(foods, { sceneIdx: 0, budgetIdx: 0, timeIdx: 0, tasteIdx: 0, avoid: '', scene: '外卖' }, {})
  assert.strictEqual(r.length, 1)
  assert.strictEqual(r[0].name, '黄焖鸡')
})

test('foodWeight: 渠道匹配权重', () => {
  const foodHigh = { name: 'a', defaultPoolWeight: 1.0, availability: { 外卖: '高', 堂食: '中', 自己做: '低', 食堂: '中' }, tags: [] }
  const foodLow = { name: 'b', defaultPoolWeight: 1.0, availability: { 外卖: '低', 堂食: '中', 自己做: '低', 食堂: '中' }, tags: [] }
  const wHigh = foodWeight(foodHigh, {}, { scene: '外卖' })
  const wLow = foodWeight(foodLow, {}, { scene: '外卖' })
  assert.ok(wHigh > wLow, '渠道高匹配权重大于低匹配')
})

test('foodWeight: 天气匹配权重', () => {
  const foodMatch = { name: 'a', defaultPoolWeight: 1.0, weatherTags: ['降温适合', '雨天适合'], tags: [] }
  const foodNoMatch = { name: 'b', defaultPoolWeight: 1.0, weatherTags: ['炎热适合'], tags: [] }
  const wMatch = foodWeight(foodMatch, {}, { weatherTags: ['降温适合'] })
  const wNoMatch = foodWeight(foodNoMatch, {}, { weatherTags: ['降温适合'] })
  assert.ok(wMatch > wNoMatch, '天气匹配权重大于不匹配')
})

test('buildRichReason: 生成结构化推荐理由', () => {
  const food = { name: '黄焖鸡米饭', budget: '💰💰', time: '慢', spicyLevel: 2, itemLevel: '完整餐食', availability: { 外卖: '高' } }
  const reason = buildRichReason(food, { scene: '外卖' })
  assert.ok(reason.includes('30元以内'), '应包含预算')
  assert.ok(reason.includes('适合外卖'), '应包含渠道')
  assert.ok(reason.includes('微辣'), '应包含辣度')
  assert.ok(reason.includes('适合慢慢吃'), '应包含时间')
  assert.ok(reason.includes('完整一餐'), '应包含粒度')
})

test('buildRichReason: 不辣/含辣警示/较快/家常小炒 分支', () => {
  const mild = buildRichReason({ name: '白灼菜心', budget: '💰', time: '快', spicyLevel: 0, itemLevel: '单道菜' }, {})
  assert.ok(mild.includes('不辣'), 'spicyLevel=0 应标不辣')
  assert.ok(mild.includes('预计较快'), 'time=快 应标预计较快')
  assert.ok(mild.includes('家常小炒'), 'itemLevel=单道菜 应标家常小炒')
  // 无 spicyLevel 但 dietWarnings 含辣 → 微辣
  const warned = buildRichReason({ name: '香锅', budget: '💰💰', time: '慢', spicyLevel: 0, dietWarnings: ['含辣'] }, {})
  assert.ok(warned.includes('微辣'), 'dietWarnings 含辣应标微辣')
  // 重辣分支
  const hot = buildRichReason({ name: '变态辣烤翅', budget: '💰', time: '快', spicyLevel: 3 }, {})
  assert.ok(hot.includes('重辣'), 'spicyLevel>=3 应标重辣')
  // 空食物兜底
  assert.strictEqual(buildRichReason(null, {}), '')
})

test('inferSeason: 夏→炎热适合、冬→降温适合、春秋→空', () => {
  assert.deepStrictEqual(inferSeason(new Date(2026, 6, 15).getTime()), ['炎热适合'])  // 7 月
  assert.deepStrictEqual(inferSeason(new Date(2026, 7, 1).getTime()), ['炎热适合'])   // 8 月
  assert.deepStrictEqual(inferSeason(new Date(2026, 0, 15).getTime()), ['降温适合'])  // 1 月
  assert.deepStrictEqual(inferSeason(new Date(2026, 11, 15).getTime()), ['降温适合']) // 12 月
  assert.deepStrictEqual(inferSeason(new Date(2026, 3, 15).getTime()), [])            // 4 月（春）
  assert.deepStrictEqual(inferSeason(new Date(2026, 9, 15).getTime()), [])            // 10 月（秋）
  assert.deepStrictEqual(inferSeason(new Date(2026, 5, 1).getTime()), ['炎热适合'])   // 6 月（夏下界）
  assert.deepStrictEqual(inferSeason(new Date(2026, 1, 28).getTime()), ['降温适合'])  // 2 月（冬上界）
  assert.deepStrictEqual(inferSeason(new Date(2026, 4, 31).getTime()), [])            // 5 月（夏前）
  assert.deepStrictEqual(inferSeason(new Date(2026, 8, 1).getTime()), [])             // 9 月（夏后）
  assert.deepStrictEqual(inferSeason(new Date(2026, 2, 1).getTime()), [])             // 3 月（冬后）
  assert.deepStrictEqual(inferSeason(new Date(2026, 10, 30).getTime()), [])           // 11 月（冬前）
})

test('RARITY_PROB 总和为 1', () => {
  const sum = Object.values(RARITY_PROB).reduce((a, b) => a + b, 0)
  assert.ok(Math.abs(sum - 1) < 1e-9)
})

test('rollRarity4: 区间映射 KOI→SSR→SR→R（rng 注入）', () => {
  assert.equal(rollRarity4({ ssrPity: 0, totalDraws: 100 }, {}, () => 0.005).rarity, 'KOI')
  assert.equal(rollRarity4({ ssrPity: 0, totalDraws: 100 }, {}, () => 0.04).rarity, 'SSR')
  assert.equal(rollRarity4({ ssrPity: 0, totalDraws: 100 }, {}, () => 0.10).rarity, 'SR')
  assert.equal(rollRarity4({ ssrPity: 0, totalDraws: 100 }, {}, () => 0.50).rarity, 'R')
})

test('rollRarity4: SSR 软保底递增+封顶15%+25抽硬保底，KOI/SSR 均清零 pity', () => {
  assert.equal(rollRarity4({ ssrPity: 10, totalDraws: 100 }, {}, () => 0.15).rarity, 'SSR')
  assert.equal(rollRarity4({ ssrPity: 24, totalDraws: 100 }, {}, () => 0.99).rarity, 'SSR') // 硬保底第25抽
  const koi = rollRarity4({ ssrPity: 20, totalDraws: 100 }, {}, () => 0.005)
  assert.equal(koi.rarity, 'KOI'); assert.equal(koi.ssrPity, 0)
  const miss = rollRarity4({ ssrPity: 3, totalDraws: 100 }, {}, () => 0.9)
  assert.equal(miss.ssrPity, 4)
  // 封顶生效：pity=15 未封顶应为 0.05+0.15=0.20，封顶后 SSR 上界=0.01+0.15=0.16
  assert.equal(rollRarity4({ ssrPity: 15, totalDraws: 100 }, {}, () => 0.17).rarity, 'SR')
  assert.equal(rollRarity4({ ssrPity: 15, totalDraws: 100 }, {}, () => 0.155).rarity, 'SSR')
})

test('rollRarity4: 新手第8抽必SSR；日历强制覆盖一切；节日 KOI×5；福签把 R 抬到 SR', () => {
  assert.equal(rollRarity4({ ssrPity: 0, totalDraws: 7 }, {}, () => 0.99).rarity, 'SSR')
  assert.equal(rollRarity4({ ssrPity: 0, totalDraws: 7 }, { forcedRarity: 'KOI' }, () => 0.99).rarity, 'KOI')
  assert.equal(rollRarity4({ ssrPity: 0, totalDraws: 100 }, { festivalKoiBoost: true }, () => 0.04).rarity, 'KOI')
  const up = rollRarity4({ ssrPity: 0, totalDraws: 100 }, { hasTicket: true }, () => 0.9)
  assert.equal(up.rarity, 'SR'); assert.equal(up.usedTicket, true)
  const noUp = rollRarity4({ ssrPity: 10, totalDraws: 100 }, { hasTicket: true }, () => 0.15)
  assert.equal(noUp.rarity, 'SSR'); assert.equal(noUp.usedTicket, false)
})

test('pickShellColor: 只出本档色；rng 边界落首/尾', () => {
  assert.equal(pickShellColor('R', null, () => 0), 'milk')
  assert.equal(pickShellColor('R', null, () => 0.999), 'mando')
  assert.equal(pickShellColor('KOI', null, () => 0.5), 'blackdia')
  for (const tier of Object.keys(SHELL_COLORS)) {
    const c = pickShellColor(tier, null, Math.random)
    assert.ok(SHELL_COLORS[tier].includes(c))
  }
})

test('pickShellColor: 不立即重复（命中上次则顺移一位；单色档除外）', () => {
  assert.equal(pickShellColor('R', 'milk', () => 0), 'sky')
  assert.equal(pickShellColor('SR', 'mint', () => 0.999), 'pink')
  assert.equal(pickShellColor('KOI', 'blackdia', () => 0), 'blackdia')
})

test('quota: 时段归属 3/9/15/21，2:59 归前日21点窗、3:01 归当日3点窗', () => {
  const d259 = new Date(2026, 5, 11, 2, 59).getTime()
  const d301 = new Date(2026, 5, 11, 3, 1).getTime()
  assert.equal(quotaWindowStart(d259), new Date(2026, 5, 10, 21, 0, 0, 0).getTime())
  assert.equal(quotaWindowStart(d301), new Date(2026, 5, 11, 3, 0, 0, 0).getTime())
  assert.equal(quotaWindowStart(new Date(2026, 5, 11, 14, 59).getTime()), new Date(2026, 5, 11, 9, 0, 0, 0).getTime())
})

test('quota: 同窗累计、跨窗重置、剩余不为负；下次刷新点正确', () => {
  const now = new Date(2026, 5, 11, 10, 0).getTime()
  const ws = quotaWindowStart(now)
  assert.deepEqual(quotaState(null, now), { windowStart: ws, used: 0, remaining: 15 })
  assert.equal(quotaState({ windowStart: ws, used: 15 }, now).remaining, 0)
  assert.equal(quotaState({ windowStart: ws, used: 20 }, now).remaining, 0)
  assert.equal(quotaState({ windowStart: ws - 1, used: 15 }, now).remaining, 15)
  assert.equal(nextQuotaRefresh(now), new Date(2026, 5, 11, 15, 0, 0, 0).getTime())
  assert.equal(nextQuotaRefresh(new Date(2026, 5, 11, 22, 0).getTime()), new Date(2026, 5, 12, 3, 0, 0, 0).getTime())
})

// ===== 饭运日历 =====

function dayN(n) { return new Date(2026, 0, n, 12, 0).getTime() } // 2026-01-n 中午

test('日历: 新一天活跃天数+1，同日再抽不重复计数也不再强制', () => {
  let r = calendarOnDraw(null, dayN(1))
  assert.equal(r.record.activeDays, 1); assert.equal(r.forcedRarity, null)
  const again = calendarOnDraw(r.record, dayN(1))
  assert.equal(again.record.activeDays, 1); assert.equal(again.forcedRarity, null)
})

test('日历: 第14/28天首抽强制SSR、第52天强制KOI并重置开新一轮；断签不清零', () => {
  let rec = null
  for (let n = 1; n <= 13; n++) rec = calendarOnDraw(rec, dayN(n)).record
  const d14 = calendarOnDraw(rec, dayN(14))
  assert.equal(d14.forcedRarity, 'SSR')
  rec = d14.record
  const d21 = calendarOnDraw(rec, dayN(21))
  assert.equal(d21.record.activeDays, 15); assert.equal(d21.forcedRarity, null)
  rec = d21.record
  let day = 22
  while (rec.activeDays < 27) { rec = calendarOnDraw(rec, dayN(day++)).record }
  const d28 = calendarOnDraw(rec, dayN(day++))
  assert.equal(d28.forcedRarity, 'SSR'); rec = d28.record
  while (rec.activeDays < 51) { rec = calendarOnDraw(rec, dayN(day++)).record }
  const d52 = calendarOnDraw(rec, dayN(day++))
  assert.equal(d52.forcedRarity, 'KOI')
  assert.equal(d52.record.activeDays, 0)
  assert.equal(d52.record.cycle, 1)
  const next = calendarOnDraw(d52.record, dayN(day))
  assert.equal(next.record.activeDays, 1)
  assert.deepEqual(d52.record.claimed, [])   // 重置后 claimed 清空（第二轮里程碑可再触发）
  // 第二轮推进到第 14 天，SSR 里程碑再次生效
  let rec2 = next.record
  let day2 = day + 1
  while (rec2.activeDays < 13) { rec2 = calendarOnDraw(rec2, dayN(day2++)).record }
  assert.equal(calendarOnDraw(rec2, dayN(day2)).forcedRarity, 'SSR')
})

test('节日: 固定节日/七夕表/自定义纪念日命中，平日不命中', () => {
  assert.ok(isFestival(new Date(2026, 4, 20), []))                       // 5-20
  assert.ok(isFestival(new Date(2026, 1, 14), []))                       // 2-14
  assert.ok(isFestival(new Date(2026, 7, 19), []))                       // 七夕2026
  assert.ok(isFestival(new Date(2026, 2, 3), ['03-03']))                 // 自定义生日
  assert.equal(isFestival(new Date(2026, 2, 3), []), false)
})

test('cardPalette: 10 壳全覆盖且字段齐整；未知壳回退 milk', () => {
  for (const tier of Object.keys(SHELL_COLORS)) for (const shell of SHELL_COLORS[tier]) {
    const p = cardPalette(shell)
    for (const k of ['barFrom', 'barTo', 'artBg', 'nameColor', 'cardBg', 'rayColor']) {
      assert.equal(typeof p[k], 'string', `${shell}.${k}`)
      assert.ok(p[k].startsWith('#') || p[k].startsWith('rgba'), `${shell}.${k}`)
    }
  }
  assert.equal(cardPalette('nonsense').barFrom, cardPalette('milk').barFrom)
})

test('福签发放: 第7天发放 / 同日幂等 / 第8天不发 / 断签清签', () => {
  const mk = n => ({ name: 'x', emoji: '🍜', date: new Date(2026, 0, n).toISOString() })
  const h7 = [1, 2, 3, 4, 5, 6, 7].map(mk)              // 2026-01-01 ~ 01-07 连续 7 天
  const now7 = new Date(2026, 0, 7, 12, 0).getTime()
  // ① 第 7 天：发放一张，lastGrantDay 记为今天（dayKey 月份从 0 计）
  const g1 = evaluateTicketGrant(h7, { tickets: 0, lastGrantDay: '' }, now7)
  assert.equal(g1.granted, true)
  assert.equal(g1.tickets, 1)
  assert.equal(g1.lastGrantDay, '2026-0-7')
  // ② 同日重复调用：幂等，不再发
  const g2 = evaluateTicketGrant(h7, g1, now7)
  assert.equal(g2.granted, false)
  assert.equal(g2.tickets, 1)
  // ③ 第 8 天：streak=8 非 7 的倍数，不发
  const g3 = evaluateTicketGrant(h7.concat([mk(8)]), g1, new Date(2026, 0, 8, 12, 0).getTime())
  assert.equal(g3.granted, false)
  assert.equal(g3.tickets, 1)
  // ④ 断签：最后记录停在前天 → current=0，持有福签清零（lastGrantDay 不变）
  const g4 = evaluateTicketGrant(h7, g1, new Date(2026, 0, 9, 12, 0).getTime())
  assert.equal(g4.granted, false)
  assert.equal(g4.tickets, 0)
})

// ===== 图鉴聚合下沉（buildDexView / buildDexBooks / dexMilestone）=====

const DEX_RO = ['R', 'SR', 'SSR', 'KOI']  // 稳定档序，独立于 import 顺序

test('buildDexView: 过滤脏数据（null/裸字符串/无 name）', () => {
  const col = [null, 'x', { tiers: {} }, { name: '番茄炒蛋', emoji: '🍅', dexNo: 3, category: '家常菜', tiers: { R: { shell: 'milk' } } }]
  const out = buildDexView(col, DEX_RO)
  assert.equal(out.length, 1)
  assert.equal(out[0].name, '番茄炒蛋')
})

test('buildDexView: 稳定档序 + topShell 取高档', () => {
  const out = buildDexView([{ name: 'A', emoji: '🍜', tiers: { R: { shell: 'milk' }, SSR: { shell: 'ice' } } }], DEX_RO)
  assert.deepStrictEqual(out[0].tierDots, ['R', 'SSR'])
  assert.equal(out[0].topShell, 'ice')   // SSR 优先于 R
})

test('buildDexView: topShell 壳色缺省 milk', () => {
  const out = buildDexView([{ name: 'B', emoji: '🍙', tiers: { R: {} } }], DEX_RO)
  assert.equal(out[0].topShell, 'milk')
})

test('buildDexView: full 仅四档集齐为 true', () => {
  const three = buildDexView([{ name: 'C', tiers: { R: {}, SR: {}, SSR: {} } }], DEX_RO)
  assert.equal(three[0].full, false)
  const four = buildDexView([{ name: 'D', tiers: { R: {}, SR: {}, SSR: {}, KOI: {} } }], DEX_RO)
  assert.equal(four[0].full, true)
})

test('buildDexView: category 缺省空串且只含 7 个渲染键', () => {
  const out = buildDexView([{ name: 'E', emoji: '🍲', dexNo: 9, tiers: { R: { shell: 'sky' } }, date: 'x' }], DEX_RO)
  assert.equal(out[0].category, '')
  assert.deepStrictEqual(Object.keys(out[0]).sort(), ['category', 'dexNo', 'emoji', 'full', 'name', 'tierDots', 'topShell'])
})

test('buildDexBooks: 首项「全部」口径 = 可抽主结果菜数', () => {
  const dexView = buildDexView([{ name: 'a', category: '家常菜', tiers: { R: {} } }], DEX_RO)
  const foods = [
    { category: '家常菜', enabled: true, canBeMeal: true },
    { category: '家常菜', enabled: true, canBeMeal: true },
    { category: '小吃点心', enabled: true, canBeMeal: true },
  ]
  const books = buildDexBooks(dexView, foods, CATEGORY_OPTIONS)
  assert.deepStrictEqual(books[0], { cat: '全部', lit: 1, total: 3 })
})

test('buildDexBooks: 分母排除出池(enabled:false)/配菜(canBeMeal:false)', () => {
  const foods = [
    { category: '家常菜', enabled: true, canBeMeal: true },
    { category: '家常菜', enabled: false, canBeMeal: true },   // 出池
    { category: '家常菜', enabled: true, canBeMeal: false },   // 配菜
  ]
  const books = buildDexBooks([], foods, CATEGORY_OPTIONS)
  assert.equal(books[0].total, 1)
})

test('buildDexBooks: 按 CATEGORY_OPTIONS 顺序只列命中册', () => {
  const dexView = [{ category: '小吃点心' }, { category: '家常菜' }]
  const foods = [{ category: '家常菜', enabled: true, canBeMeal: true }, { category: '小吃点心', enabled: true, canBeMeal: true }]
  const books = buildDexBooks(dexView, foods, CATEGORY_OPTIONS)
  const cats = books.map(b => b.cat)
  assert.equal(cats[0], '全部')
  assert.deepStrictEqual(cats.slice(1), ['家常菜', '小吃点心'])   // 家常菜(idx0) 先于 小吃点心(idx1)
})

test('buildDexBooks: 词表外分类兜底不丢册且不重复', () => {
  const dexView = [{ category: '火星菜' }]
  const foods = [{ category: '火星菜', enabled: true, canBeMeal: true }]
  const books = buildDexBooks(dexView, foods, CATEGORY_OPTIONS)
  const mars = books.filter(b => b.cat === '火星菜')
  assert.equal(mars.length, 1)
  assert.deepStrictEqual(mars[0], { cat: '火星菜', lit: 1, total: 1 })
})

test('buildDexBooks: category 空串不产生空名分册（守卫 if(d.category)）', () => {
  const dexView = [{ category: '' }, { category: '家常菜' }]
  const foods = [{ category: '家常菜', enabled: true, canBeMeal: true }]
  const books = buildDexBooks(dexView, foods, CATEGORY_OPTIONS)
  assert.equal(books.some(b => b.cat === ''), false)
})

test('dexMilestone: 未达任何称号', () => {
  assert.deepStrictEqual(dexMilestone(5, DEX_MILESTONES), { current: 5, next: { n: 10, title: '初探食客' }, earned: '' })
})

test('dexMilestone: 达成中间称号取最高', () => {
  const m = dexMilestone(35, DEX_MILESTONES)
  assert.equal(m.earned, '资深食客')
  assert.deepStrictEqual(m.next, { n: 50, title: '美食家' })
  assert.equal(m.current, 35)
})

test('dexMilestone: 已达最高无下一档', () => {
  const m = dexMilestone(120, DEX_MILESTONES)
  assert.equal(m.earned, '传说食神')
  assert.equal(m.next, null)
})

test('options: DEX_MILESTONES 形状不变', () => {
  assert.deepStrictEqual(DEX_MILESTONES, [
    { n: 10, title: '初探食客' }, { n: 30, title: '资深食客' },
    { n: 50, title: '美食家' }, { n: 100, title: '传说食神' },
  ])
})

// ===== 揭晓时长系数下沉（revealFactor，逐字复刻原 onTapBox 真实逻辑：fast 与 reduceMotion 无关）=====

test('revealFactor: 常规(首抽,无fast无reduce)→ factor=1, fast=false', () => {
  assert.deepStrictEqual(revealFactor({ fastReveal: false, reduceMotion: false }, 0, { total: 3900 }), { factor: 1, fast: false })
})

test('revealFactor: 同会话第2抽起 → fast=true, factor=0.5', () => {
  assert.deepStrictEqual(revealFactor({ fastReveal: false, reduceMotion: false }, 1, { total: 3900 }), { factor: 0.5, fast: true })
})

test('revealFactor: 设置快速揭晓(首抽) → fast=true, factor=0.5', () => {
  assert.deepStrictEqual(revealFactor({ fastReveal: true, reduceMotion: false }, 0, { total: 3900 }), { factor: 0.5, fast: true })
})

test('revealFactor: reduceMotion 压缩 factor，但不吞 fast（fastReveal 时 fast 仍 true）', () => {
  const r = revealFactor({ fastReveal: true, reduceMotion: true }, 0, { total: 3900 })
  assert.equal(r.factor, 900 / 3900)
  assert.equal(r.fast, true)   // 真实 onTapBox: fast = fastReveal||sessionDrawCount>0，与 reduceMotion 无关
})

test('revealFactor: reduceMotion 且非 fast → factor=900/total, fast=false', () => {
  const r = revealFactor({ fastReveal: false, reduceMotion: true }, 0, { total: 3900 })
  assert.equal(r.factor, 900 / 3900)
  assert.equal(r.fast, false)
})

test('revealFactor: reduceMotion 各档 factor=900/total 精确', () => {
  assert.equal(revealFactor({ reduceMotion: true }, 0, { total: 4700 }).factor, 900 / 4700)
  assert.equal(revealFactor({ reduceMotion: true }, 0, { total: 6200 }).factor, 900 / 6200)
})

test('revealFactor: consts 逐键可注入覆盖默认', () => {
  assert.equal(revealFactor({ reduceMotion: true }, 0, { total: 1000 }, { REDUCED_TOTAL_MS: 500, FAST_REVEAL_FACTOR: 0.3 }).factor, 0.5)
})

test('revealFactor: settings 空对象兜底 → factor=1, fast=false', () => {
  assert.deepStrictEqual(revealFactor({}, 0, { total: 3900 }), { factor: 1, fast: false })
})
