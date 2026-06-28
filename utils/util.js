// 旧分类 → 新 12 分类（权威映射源自 scripts/cleanFoods.js）
const LEGACY_CATEGORY_MAP = {
  '中式快餐': '饭类套餐',
  '街边小吃': '小吃点心',
  '日韩': '日韩料理',
  '西式': '西式简餐',
}

// 旧词表 → 统一词表（第二道防线）：数据已由 scripts/normalizeVocab.js 落盘归一，
// 这里兜「归一前的导出备份再导入」——migrateFood 是全部数据入口的唯一咽喉，
// 入口归一后引擎层（matchesScene/foodHasTag）才能按字面比较、不需要别名桥。
const LEGACY_SCENE_MAP = { '到店吃': '堂食', '食堂': '公司食堂' }
const LEGACY_TAG_MAP = { '肉食': '肉', '素食': '素', '酥脆': '脆', '热食': '热' }

function normalizeTags(tags) {
  if (!Array.isArray(tags)) return []
  return [...new Set(tags.map(t => LEGACY_TAG_MAP[t] || t))]
}

const UI_SCENES = ['外卖', '堂食', '自己做', '公司食堂']

// scenes 归一 + 去重；空则回填主场景，保证非空（matchesScene 以 scenes 为唯一匹配权威）。
// 末步复刻 scripts/normalizeVocab.js 的「高可得补标」：availability 为「高」但 scenes 漏标的场景补回——
// 这是被删除的 matchesScene 运行时兜底的语义等价物，少了它，归一前的旧备份导入会覆盖掉落盘补标、
// 让菜在高可得场景下静默消失（防线必须与落盘脚本同一条规则）。
function normalizeScenes(food, scene, availability) {
  const list = (Array.isArray(food.scenes) ? food.scenes : []).map(s => LEGACY_SCENE_MAP[s] || s)
  let out = [...new Set(list)]
  if (out.length === 0) out = [scene]
  for (const s of UI_SCENES) {
    if (availability && availability[s] === '高' && !out.includes(s)) out.push(s)
  }
  return out
}

function normalizeAvailability(av) {
  if (!av || typeof av !== 'object') return { 外卖: '中', 堂食: '中', 自己做: '中', 公司食堂: '中' }
  const out = {}
  for (const [k, v] of Object.entries(av)) out[LEGACY_SCENE_MAP[k] || k] = v
  return out
}

// 归一单条记录的 category；火锅烧烤按 foodType/菜名细分到烧烤 vs 火锅冒菜
function normalizeCategory(food) {
  const c = food.category
  if (c === '火锅烧烤') {
    if (food.foodType === '烧烤' || /烧烤|烤串|烤羊/.test(food.name || '')) return '烧烤'
    return '火锅冒菜'
  }
  return LEGACY_CATEGORY_MAP[c] || c || '家常菜'
}

// 按 name/category/tags/foodType/mealRole 推断季节适配标签（炎热/降温/雨天适合）。
// 供 migrateFood 在 weatherTags 缺失时运行时填充，使季节弱信号加权生效。
function inferWeatherTags(food) {
  const name = food.name || ''
  const category = food.category
  const tags = Array.isArray(food.tags) ? food.tags : []
  const foodType = food.foodType
  const mealRole = food.mealRole
  const weather = []
  if (tags.includes('凉') || tags.includes('清爽') || category === '轻食') weather.push('炎热适合')
  if (/凉皮|冷面|沙拉|凉面|凉粉|冰/.test(name) && !weather.includes('炎热适合')) weather.push('炎热适合')
  if ((foodType === '饮品' || mealRole === '饮品') && !weather.includes('炎热适合')) weather.push('炎热适合')
  if (tags.includes('热') || tags.includes('辣') || category === '火锅冒菜' || category === '烧烤') weather.push('降温适合')
  if (/火锅|羊肉汤|麻辣烫|烧烤|烤肉|烤鱼|串串/.test(name) && !weather.includes('降温适合')) weather.push('降温适合')
  if (category === '汤粥炖品' && mealRole === '汤品' && !weather.includes('降温适合')) weather.push('降温适合')
  if (/馄饨|云吞|抄手|热汤|汤面|拉面|火锅/.test(name) && !weather.includes('雨天适合')) weather.push('雨天适合')
  if ((category === '火锅冒菜' || category === '汤粥炖品') && !weather.includes('雨天适合')) weather.push('雨天适合')
  return weather
}

function uid() {
  return Math.random().toString(36).slice(2) + Date.now().toString(36)
}

// 重播种合并：bump FOODS_SEED_VERSION 重置菜品库时，把本地「用户自建菜」（_id 不在种子里）带进新库，
// 不再整库替换丢数据。同名冲突时用户自建菜优先、对应种子条让位（避免重名破坏 name 主键约定）。
// 注意：用户对内置菜的编辑不保留——重播种的本义就是接受新种子的治理结果。
function mergeSeedWithLocal(seedFoods, localFoods) {
  const seed = Array.isArray(seedFoods) ? seedFoods : []
  const local = Array.isArray(localFoods) ? localFoods : []
  if (local.length === 0) return seed.slice()
  const seedIds = new Set(seed.map(f => f._id))
  const custom = local.filter(f => f && f._id && f.name && !seedIds.has(f._id))
  if (custom.length === 0) return seed.slice()
  const customNames = new Set(custom.map(f => f.name))
  return seed.filter(s => !customNames.has(s.name)).concat(custom)
}

function shuffleArray(arr, rng) {
  const random = rng || Math.random
  const a = arr.slice()
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1))
    ;[a[i], a[j]] = [a[j], a[i]]
  }
  return a
}

const WEEKDAYS = ['周日', '周一', '周二', '周三', '周四', '周五', '周六']

// 手写日期格式化，替代在部分小程序运行时不稳定的 toLocaleDateString(locale, options)
function formatDate(date, withWeekday) {
  if (!date || Number.isNaN(date.getTime())) return ''
  const base = `${date.getMonth() + 1}月${date.getDate()}日`
  return withWeekday ? `${WEEKDAYS[date.getDay()]} ${base}` : base
}

// 导出对照白名单：管理页判定「内置菜是否被编辑过」时逐字段比对的字段集，是 migrateFood 富 schema 中
// 「用户可在管理页编辑 / 影响匹配与抽取」的显式子集。⚠️新增可编辑字段必须在此登记，否则导出会漏判、
// 用户对新字段的编辑被当原版丢失；改此表须同步更新 util.test.js 的键集合快照断言（漏改即测试变红）。
const EDITABLE_FIELDS = [
  { key: 'name', kind: 'scalar' },
  { key: 'emoji', kind: 'scalar' },
  { key: 'category', kind: 'scalar' },
  { key: 'scene', kind: 'scalar' },
  { key: 'budget', kind: 'scalar' },
  { key: 'time', kind: 'scalar' },
  { key: 'canBeMeal', kind: 'scalar' },
  { key: 'enabled', kind: 'scalar' },
  { key: 'defaultPoolWeight', kind: 'scalar' },
  { key: 'spicyLevel', kind: 'scalar' },
  { key: 'tags', kind: 'array' },
  { key: 'scenes', kind: 'array' },
  { key: 'mealPeriods', kind: 'array' },
]

function migrateFood(food) {
  const category = normalizeCategory(food)
  const scene = LEGACY_SCENE_MAP[food.scene] || food.scene || '堂食'
  const tags = normalizeTags(food.tags)
  const availability = normalizeAvailability(food.availability)
  return {
    _id: food._id || uid(),
    dexNo: typeof food.dexNo === 'number' ? food.dexNo : null, // 持久图鉴编号；自建菜为 null（UI 显示 No.???）
    name: food.name || '未知食物',
    emoji: food.emoji || '🍽️',
    category,
    scene,
    scenes: normalizeScenes(food, scene, availability), // 多渠道场景，matchesScene 的唯一匹配权威（保证非空、含高可得补标）
    budget: food.budget || '💰',
    time: food.time || '快',
    tags,
    calories: food.calories ?? null,
    spicyLevel: food.spicyLevel ?? 0,
    // NEW: 智能池字段（v3 数据清洗后新增）
    canBeMeal: food.canBeMeal !== false,
    mealPeriods: Array.isArray(food.mealPeriods) ? food.mealPeriods : ['午餐', '晚餐'],
    mealRole: food.mealRole || '正餐',
    defaultPoolWeight: food.defaultPoolWeight ?? 1.0,
    equivalentGroupId: food.equivalentGroupId || null,
    cooldownFamilyId: food.cooldownFamilyId || null,
    rawFood: food.rawFood || false,
    safetyNotice: food.safetyNotice || '',
    seasonTags: Array.isArray(food.seasonTags) ? food.seasonTags : [],
    festivalTags: Array.isArray(food.festivalTags) ? food.festivalTags : [],
    enabled: food.enabled !== false,
    // NEW: v3 字段扩充（阶段1）
    itemLevel: food.itemLevel || '完整餐食',
    availability,
    aliases: Array.isArray(food.aliases) ? food.aliases : [],
    regionTags: Array.isArray(food.regionTags) ? food.regionTags : [],
    weatherTags: (Array.isArray(food.weatherTags) && food.weatherTags.length > 0)
      ? food.weatherTags
      : inferWeatherTags({ name: food.name, category, tags, foodType: food.foodType, mealRole: food.mealRole }),
    dietWarnings: Array.isArray(food.dietWarnings) ? food.dietWarnings : [],
    allergenTags: Array.isArray(food.allergenTags) ? food.allergenTags : [],
  }
}

// 判断一道菜相对其内置种子是否被编辑过（自建菜——seed 为假值——恒为 true）。
// 逐 EDITABLE_FIELDS 比对：scalar 用 !==，array 用 (a||[]).join(',')（沿用原 manage 语义：
// undefined/null ≡ []、对元素顺序敏感）。与 manage.js 旧内联 isCustomOrEdited 行为逐字等价。
function isSeedEdited(food, seed) {
  if (!seed) return true
  return EDITABLE_FIELDS.some(({ key, kind }) =>
    kind === 'array'
      ? (food[key] || []).join(',') !== (seed[key] || []).join(',')
      : food[key] !== seed[key]
  )
}

module.exports = {
  uid,
  shuffleArray,
  formatDate,
  migrateFood,
  mergeSeedWithLocal,
  normalizeTags,
  isSeedEdited,
  EDITABLE_FIELDS
}
