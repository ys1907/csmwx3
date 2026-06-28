// 共享常量：index 页与 manage 页统一从此处引用，避免重复定义导致不一致
// 仅作导出/导入的数据格式标记（manage 导出 payload.version）。
// ⚠️ 绝不进任何 storage key——用户数据 key 已与版本解耦，见 STORAGE_KEYS 与 utils/migrations.js。
const APP_VERSION = 'v3'

// foods 种子版本：仅用于「是否从 data/foods.js 重播种菜品库」的闸门（与用户数据无关）。
// bump 它 → 下次启动从 data/foods.js 重播种菜品库；history/收藏/SSR 图鉴全不受影响，
// 用户自建菜经 util.mergeSeedWithLocal 保留（对内置菜的编辑会被新种子覆盖）。
// v5: 同名菜去重 524→519（scripts/dedupeFoods.js）
// v6: 词表归一——scenes/availability/tags 对齐 UI 措辞（scripts/normalizeVocab.js）
// v7: 全库重审 519→517——删 42 道猎奇/异国/重复、出池 56、校正 453 道的价格/辣度/场景、新增 40 道国民菜（scripts/applyRebuild.js）
// v8: 全量分配持久图鉴编号 dexNo（scripts/assignDexNo.js）
// v9: 菜单瘦身——出池 174 道同质/重复/二梯队菜，主池 311→137（scripts/applyMenuSlim.js）；
//     图鉴编号 dexNo 重排连续 1~137、分母 520→137（scripts/renumberDex.js，配合全新版本重置）
// v10: 时段标注修正——加餐 7→16、早餐去重口(螺蛳粉/酸辣粉/烤冷面)、夜宵补漏(纸上烤鱼/干锅牛蛙/东北铁锅炖/肉蟹煲)（scripts/applyPeriodFix.js）
const FOODS_SEED_VERSION = 'v10'

// 所有 key 稳定、与版本号解耦：版本变更永不误删用户数据。数据结构变更走 utils/migrations.js。
const STORAGE_KEYS = {
  foods: 'wtec_foods',
  history: 'wtec_history',
  favorites: 'wtec_fav',
  localVersion: 'wtec_foods_local_version',
  foodsRev: 'wtec_foods_rev', // 菜品库修订标记：管理页每次持久化时更新，供首页判断是否需重建全量 foods
  cooldownFamilyPicks: 'wtec_cooldown_fam',
  ssrPity: 'wtec_ssr_pity',        // 抽卡保底计数（自上次 SSR 后的累计抽数）
  ssrCollection: 'wtec_ssr_dex',   // SSR 图鉴（抽到过的 SSR 菜，去重）
  schemaVersion: 'wtec_schema_version', // 存储 schema 版本，见 utils/migrations.js
  drawQuota: 'wtec_draw_quota',            // { windowStart:ms, used:n }
  fortuneCalendar: 'wtec_fortune_calendar', // { activeDays, lastDay, claimed:[], cycle }
  fortuneTicket: 'wtec_fortune_ticket',     // 持有福签数 n
  ticketGrantDay: 'wtec_ticket_grant_day',  // 福签最近发放日 dayKey（同日幂等用）
  settings: 'wtec_settings',                // { fastReveal, reduceMotion, anniversaries:[ 'MM-DD' ] }
  totalDraws: 'wtec_total_draws',   // 终生抽取计数（新手第8抽判定）
  lastShell: 'wtec_last_shell',     // { R:'milk', ... } 档内壳色防重复
}

const SCENE_OPTIONS = ['全部场景', '外卖', '堂食', '自己做', '公司食堂']
const BUDGET_OPTIONS = ['全部预算', '💰', '💰💰', '💰💰💰']
const TIME_OPTIONS = ['全部时间', '快', '慢']
const CATEGORY_OPTIONS = ['家常菜', '小吃点心', '日韩料理', '汤粥炖品', '火锅冒菜', '烧烤', '甜品饮品', '西式简餐', '轻食', '配菜', '面食粉类', '饭类套餐']
const TASTE_OPTIONS = ['全部口味', '辣', '甜', '酸', '鲜']
const AVOID_TAG_OPTIONS = ['无', '肉', '鲜', '香', '素', '辣', '甜', '海鲜', '脆', '热', '清淡', '健康', '糯', '酱香', '酸', '咸', '凉']

// ===== 扭蛋四档体系（v8 重构）=====
const RARITY_ORDER = ['R', 'SR', 'SSR', 'KOI']
const RARITY_LABEL = { R: 'R', SR: 'SR', SSR: 'SSR', KOI: '锦鲤' }
// 概率表（单次抽取，总和必为 1）
const RARITY_PROB = { R: 0.80, SR: 0.14, SSR: 0.05, KOI: 0.01 }
// 壳色金字塔 4-3-2-1
const SHELL_COLORS = {
  R: ['milk', 'sky', 'leaf', 'mando'],
  SR: ['pink', 'grape', 'mint'],
  SSR: ['ice', 'goldia'],
  KOI: ['blackdia'],
}
const QUOTA_PER_WINDOW = 15            // 每时段抽取配额
const QUOTA_ANCHORS = [3, 9, 15, 21]   // 时段刷新整点（本地时间）
const CALENDAR_CYCLE_DAYS = 52         // 饭运日历一轮天数
const CALENDAR_MILESTONES = [          // 累计活跃天数 → 当日首抽必出
  { day: 14, rarity: 'SSR' },
  { day: 28, rarity: 'SSR' },
  { day: 52, rarity: 'KOI' },
]
const NEWBIE_SSR_DRAW = 8              // 新手第 8 抽必出 SSR

// 揭晓演出时长系数（REVEAL_TIMELINE 仍留 index.js 作 JS/WXSS 对账锚，仅这两个标量在此作单一权威）
const FAST_REVEAL_FACTOR = 0.5        // 同会话第2抽起 / 开启「快速揭晓」：总时长 ×0.5
const REDUCED_TOTAL_MS = 900          // 「减少动效」开关下统一压缩到的总时长(ms)

// 图鉴里程碑称号（已点亮道数→称号，与分册「全部」口径一致；改此处须同步 foodLogic.dexMilestone 测试）
const DEX_MILESTONES = [
  { n: 10, title: '初探食客' },
  { n: 30, title: '资深食客' },
  { n: 50, title: '美食家' },
  { n: 100, title: '传说食神' },
]

module.exports = {
  APP_VERSION,
  FOODS_SEED_VERSION,
  STORAGE_KEYS,
  SCENE_OPTIONS,
  BUDGET_OPTIONS,
  TIME_OPTIONS,
  CATEGORY_OPTIONS,
  TASTE_OPTIONS,
  AVOID_TAG_OPTIONS,
  RARITY_ORDER,
  RARITY_LABEL,
  RARITY_PROB,
  SHELL_COLORS,
  QUOTA_PER_WINDOW,
  QUOTA_ANCHORS,
  CALENDAR_CYCLE_DAYS,
  CALENDAR_MILESTONES,
  NEWBIE_SSR_DRAW,
  FAST_REVEAL_FACTOR,
  REDUCED_TOTAL_MS,
  DEX_MILESTONES,
}
