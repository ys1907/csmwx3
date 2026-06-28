# 多巴胺扭蛋机 · 全量 UI 重构实施计划

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 按已批准设计文档 `docs/superpowers/specs/2026-06-11-ui-overhaul-dopamine-gashapon-design.md`，把「到底该吃啥」从奶油盲盒重构为多巴胺扭蛋机（四档稀有度 R/SR/SSR/锦鲤 + 壳色金字塔 + TCG 卡 + 集齐制图鉴 + 时段配额 + 饭运日历）。

**Architecture:** 纯逻辑先行（utils/foodLogic.js 新增四档抽取/壳色/配额/日历/节日/配色纯函数，全部注入 rng/now、node:test 锁死）→ 数据层（foods.js 加持久 dexNo、SCHEMA v3 迁移图鉴结构）→ UI 层自底向上（app.wxss token → 首页扭蛋机 → 卡牌 → 我的页 → Sheet/管理页 → canvas → 暗色）。JS 揭晓保持「单总时长 timer + _pendingReveal 快进」架构，演出分段全部交给 WXSS animation-delay。

**Tech Stack:** 微信原生小程序（WXML/WXSS/JS）、node:test（Node ≥18）、零第三方依赖、零图片资源。

**环境注意（本仓库已知坑，来自项目记忆）：**
- 跑 node 脚本/测试用 **PowerShell**（沙箱下 Bash 跑 node 不稳）：`npm test`、`node scripts/xxx.js`。
- 英文 `CLAUDE.md` 被 hook 锁写——**不要改它**；文档收尾只刷 `CLAUDE.zh.md` 与 `docs/HANDOFF.md`。
- 设计過程稿（视觉基准）在 `.superpowers/brainstorm/539-1781160610/content/`（`final-family.html` = 最终全家福；`mine-page.html` = 我的页/Sheet）。该目录被 gitignore，**本计划中的代码块才是权威**，mockup 仅作视觉对照。px→rpx 换算：mockup 按 375 稿，**1px = 2rpx**。

**全局命名锁定（所有任务统一引用，禁止变体）：**
- 稀有度内部 id：`'R' | 'SR' | 'SSR' | 'KOI'`（锦鲤=KOI，WXML class 不用中文）；展示名查 `RARITY_LABEL`。
- 壳色 id（10 个）：R=`milk|sky|leaf|mando`，SR=`pink|grape|mint`，SSR=`ice|goldia`，KOI=`blackdia`。
- WXML 两轴类：`shell--{{shell}}` + `rarity--{{rarity}}`（小写，如 `shell--grape rarity--SR`）。
- 新增 storage key：`wtec_draw_quota` / `wtec_fortune_calendar` / `wtec_fortune_ticket` / `wtec_settings`。

---

## Phase A · 纯逻辑层（先行，全 TDD）

### Task 1: 四档稀有度常量与 rollRarity4

**Files:**
- Modify: `data/options.js`（追加常量与 STORAGE_KEYS）
- Modify: `utils/foodLogic.js`（新增函数；保留旧 `rollRarityWithPity` 暂不删）
- Test: `utils/foodLogic.test.js`（追加用例）

- [ ] **Step 1: 在 `data/options.js` 追加常量**（`module.exports` 同步导出）：

```js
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
```

STORAGE_KEYS 追加四行（保留现有所有 key 不动）：

```js
  drawQuota: 'wtec_draw_quota',            // { windowStart:ms, used:n }
  fortuneCalendar: 'wtec_fortune_calendar', // { activeDays, lastDay, claimed:[], cycle }
  fortuneTicket: 'wtec_fortune_ticket',     // 持有福签数 n
  settings: 'wtec_settings',                // { fastReveal, reduceMotion, anniversaries:[ 'MM-DD' ] }
```

- [ ] **Step 2: 写失败测试**（追加到 `utils/foodLogic.test.js`，沿用文件既有的 `node:test` + 常量 rng 桩风格）：

```js
const { rollRarity4 } = require('./foodLogic.js')
const { RARITY_PROB } = require('../data/options.js')

test('RARITY_PROB 总和为 1', () => {
  const sum = Object.values(RARITY_PROB).reduce((a, b) => a + b, 0)
  assert.ok(Math.abs(sum - 1) < 1e-9)
})

test('rollRarity4: 区间映射 KOI→SSR→SR→R（rng 注入）', () => {
  // 判定顺序：先 KOI(0.01)，再 SSR(基础0.05+pity递增)，再 SR(0.14)，余 R
  assert.equal(rollRarity4({ ssrPity: 0, totalDraws: 100 }, {}, () => 0.005).rarity, 'KOI')
  assert.equal(rollRarity4({ ssrPity: 0, totalDraws: 100 }, {}, () => 0.04).rarity, 'SSR')
  assert.equal(rollRarity4({ ssrPity: 0, totalDraws: 100 }, {}, () => 0.10).rarity, 'SR')
  assert.equal(rollRarity4({ ssrPity: 0, totalDraws: 100 }, {}, () => 0.50).rarity, 'R')
})

test('rollRarity4: SSR 软保底递增+封顶15%+25抽硬保底，KOI/SSR 均清零 pity', () => {
  // pity=10 → SSR 区间 = 0.01 + (0.05+0.10)=0.16 上界，r=0.15 命中 SSR
  assert.equal(rollRarity4({ ssrPity: 10, totalDraws: 100 }, {}, () => 0.15).rarity, 'SSR')
  // 封顶：pity=99 → SSR 概率 0.15，0.01+0.15=0.16 之外不命中
  assert.equal(rollRarity4({ ssrPity: 24, totalDraws: 100 }, {}, () => 0.99).rarity, 'SSR') // 硬保底第25抽
  const koi = rollRarity4({ ssrPity: 20, totalDraws: 100 }, {}, () => 0.005)
  assert.equal(koi.rarity, 'KOI'); assert.equal(koi.ssrPity, 0)   // KOI 清零 SSR pity
  const miss = rollRarity4({ ssrPity: 3, totalDraws: 100 }, {}, () => 0.9)
  assert.equal(miss.ssrPity, 4)                                    // miss 递增
})

test('rollRarity4: 新手第8抽必SSR；日历强制覆盖一切；节日 KOI×5；福签把 R 抬到 SR', () => {
  assert.equal(rollRarity4({ ssrPity: 0, totalDraws: 7 }, {}, () => 0.99).rarity, 'SSR')
  assert.equal(rollRarity4({ ssrPity: 0, totalDraws: 7 }, { forcedRarity: 'KOI' }, () => 0.99).rarity, 'KOI')
  assert.equal(rollRarity4({ ssrPity: 0, totalDraws: 100 }, { festivalKoiBoost: true }, () => 0.04).rarity, 'KOI') // 0.05 区间
  const up = rollRarity4({ ssrPity: 0, totalDraws: 100 }, { hasTicket: true }, () => 0.9)
  assert.equal(up.rarity, 'SR'); assert.equal(up.usedTicket, true)
  const noUp = rollRarity4({ ssrPity: 10, totalDraws: 100 }, { hasTicket: true }, () => 0.15)
  assert.equal(noUp.rarity, 'SSR'); assert.equal(noUp.usedTicket, false) // 高于SR不消耗
})
```

- [ ] **Step 3: 跑测试确认失败** — PowerShell: `node --test utils/foodLogic.test.js`，预期 FAIL（rollRarity4 is not a function）。

- [ ] **Step 4: 在 `utils/foodLogic.js` 实现**（文件顶部 require 处追加 `RARITY_PROB, NEWBIE_SSR_DRAW` 导入；`module.exports` 追加 `rollRarity4`）：

```js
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
```

- [ ] **Step 5: 跑测试确认通过** — `node --test utils/foodLogic.test.js` 预期 PASS；再跑 `npm test` 确认全绿。
- [ ] **Step 6: Commit** — `git add data/options.js utils/foodLogic.js utils/foodLogic.test.js; git commit -m "feat(logic): 四档稀有度 rollRarity4（KOI无保底/SSR软硬保底/新手/节日/福签）"`

### Task 2: pickShellColor 壳色抽取

**Files:** Modify `utils/foodLogic.js`；Test `utils/foodLogic.test.js`

- [ ] **Step 1: 失败测试**：

```js
const { pickShellColor } = require('./foodLogic.js')
const { SHELL_COLORS } = require('../data/options.js')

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
  assert.equal(pickShellColor('R', 'milk', () => 0), 'sky')      // 命中 milk → 顺移
  assert.equal(pickShellColor('SR', 'mint', () => 0.999), 'pink') // 尾部命中 → 回绕
  assert.equal(pickShellColor('KOI', 'blackdia', () => 0), 'blackdia') // 单色档允许重复
})
```

- [ ] **Step 2: 跑测试确认失败**。
- [ ] **Step 3: 实现**：

```js
// 档内壳色随机：命中上一次壳色则顺移一位（伪随机更像随机）；单色档直接返回。
function pickShellColor(rarity, lastShell, rng) {
  const colors = SHELL_COLORS[rarity] || SHELL_COLORS.R
  if (colors.length === 1) return colors[0]
  const random = rng || Math.random
  let idx = Math.min(Math.floor(random() * colors.length), colors.length - 1)
  if (colors[idx] === lastShell) idx = (idx + 1) % colors.length
  return colors[idx]
}
```

- [ ] **Step 4: 测试通过 + 全量 `npm test` 绿。**
- [ ] **Step 5: Commit** — `git commit -am "feat(logic): pickShellColor 档内壳色抽取（不立即重复）"`

### Task 3: 时段配额（quotaWindowStart / quotaState / nextQuotaRefresh）

**Files:** Modify `utils/foodLogic.js`；Test `utils/foodLogic.test.js`

- [ ] **Step 1: 失败测试**（注入 now，钉死 2:59/3:01 边界与跨午夜）：

```js
const { quotaWindowStart, quotaState, nextQuotaRefresh } = require('./foodLogic.js')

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
  assert.equal(quotaState({ windowStart: ws - 1, used: 15 }, now).remaining, 15) // 旧窗记录重置
  assert.equal(nextQuotaRefresh(now), new Date(2026, 5, 11, 15, 0, 0, 0).getTime())
  assert.equal(nextQuotaRefresh(new Date(2026, 5, 11, 22, 0).getTime()), new Date(2026, 5, 12, 3, 0, 0, 0).getTime()) // 跨午夜
})
```

- [ ] **Step 2: 确认失败。**
- [ ] **Step 3: 实现**（require 处追加 `QUOTA_PER_WINDOW, QUOTA_ANCHORS` 导入）：

```js
// ===== 时段配额：每窗 15 次，3/9/15/21 点刷新（本地时间）=====
function quotaWindowStart(now) {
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
function quotaState(record, now) {
  const ws = quotaWindowStart(now)
  if (!record || record.windowStart !== ws) return { windowStart: ws, used: 0, remaining: QUOTA_PER_WINDOW }
  return { windowStart: ws, used: record.used, remaining: Math.max(0, QUOTA_PER_WINDOW - record.used) }
}

function nextQuotaRefresh(now) {
  const d = new Date(now)
  const h = d.getHours()
  const s = new Date(d)
  const next = QUOTA_ANCHORS.find(a => h < a)
  if (next !== undefined) s.setHours(next, 0, 0, 0)
  else { s.setDate(s.getDate() + 1); s.setHours(QUOTA_ANCHORS[0], 0, 0, 0) }
  return s.getTime()
}
```

- [ ] **Step 4: 测试通过 + 全量绿。** Step 5: Commit `"feat(logic): 时段配额纯函数（15次/窗，3/9/15/21 刷新）"`

### Task 4: 饭运日历（calendarOnDraw）

**Files:** Modify `utils/foodLogic.js`；Test `utils/foodLogic.test.js`

- [ ] **Step 1: 失败测试**：

```js
const { calendarOnDraw } = require('./foodLogic.js')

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
  // 跳过 15-20 日（断签），21 日继续 → activeDays=15（累计制）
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
  assert.equal(d52.record.activeDays, 0)   // 第52天领取后重置
  assert.equal(d52.record.cycle, 1)
  const next = calendarOnDraw(d52.record, dayN(day))
  assert.equal(next.record.activeDays, 1)  // 新一轮从 1 重新累计
})
```

- [ ] **Step 2: 确认失败。** Step 3: 实现（require 追加 `CALENDAR_MILESTONES, CALENDAR_CYCLE_DAYS`；复用文件已有 `dayKey`）：

```js
// ===== 饭运日历：累计活跃天数（断签不清零），每轮 52 天 =====
// record: { activeDays, lastDay, claimed:[], cycle } | null
// 当日首抽推进天数并检查里程碑；第 52 天里程碑领取即重置开新一轮。
function calendarOnDraw(record, now) {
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
```

- [ ] **Step 4: 测试通过 + 全量绿。** Step 5: Commit `"feat(logic): 饭运日历 calendarOnDraw（14/28 SSR、52 KOI、循环）"`

### Task 5: isFestival 节日判定

**Files:** Modify `utils/foodLogic.js`；Test `utils/foodLogic.test.js`

- [ ] **Step 1: 失败测试**：

```js
const { isFestival } = require('./foodLogic.js')
test('节日: 固定节日/七夕表/自定义纪念日命中，平日不命中', () => {
  assert.ok(isFestival(new Date(2026, 4, 20), []))                       // 5-20
  assert.ok(isFestival(new Date(2026, 1, 14), []))                       // 2-14
  assert.ok(isFestival(new Date(2026, 7, 19), []))                       // 七夕2026
  assert.ok(isFestival(new Date(2026, 2, 3), ['03-03']))                 // 自定义生日
  assert.equal(isFestival(new Date(2026, 2, 3), []), false)
})
```

- [ ] **Step 2: 确认失败。** Step 3: 实现：

```js
// ===== 节日判定（锦鲤 ×5 彩头）=====
// 固定公历节 + 七夕公历对照表（农历换算无依赖不可行，硬编码十年；⚠️ 发布前用万年历逐年核对）
const FESTIVAL_FIXED = ['02-14', '05-20', '05-21']
const QIXI_DATES = {
  2026: '08-19', 2027: '08-08', 2028: '08-26', 2029: '08-16', 2030: '08-05',
  2031: '08-24', 2032: '08-12', 2033: '08-01', 2034: '08-20', 2035: '08-09',
}
function isFestival(date, anniversaries) {
  const d = date instanceof Date ? date : new Date(date)
  const mmdd = `${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
  if (FESTIVAL_FIXED.includes(mmdd)) return true
  if (QIXI_DATES[d.getFullYear()] === mmdd) return true
  return (anniversaries || []).includes(mmdd)
}
```

- [ ] **Step 4: 测试通过 + 全量绿。** Step 5: Commit `"feat(logic): isFestival 节日判定（固定节+七夕十年表+纪念日）"`

### Task 6: cardPalette 卡面配色表（canvas/WXSS 共用数据源）

**Files:** Modify `utils/foodLogic.js`；Test `utils/foodLogic.test.js`

- [ ] **Step 1: 失败测试**：

```js
const { cardPalette } = require('./foodLogic.js')
const { SHELL_COLORS: SC2 } = require('../data/options.js')
test('cardPalette: 10 壳全覆盖且字段齐整；未知壳回退 milk', () => {
  for (const tier of Object.keys(SC2)) for (const shell of SC2[tier]) {
    const p = cardPalette(tier, shell)
    for (const k of ['barFrom', 'barTo', 'artBg', 'nameColor', 'cardBg', 'rayColor']) {
      assert.equal(typeof p[k], 'string', `${shell}.${k}`)
      assert.ok(p[k].startsWith('#') || p[k].startsWith('rgba'), `${shell}.${k}`)
    }
  }
  assert.equal(cardPalette('R', 'nonsense').barFrom, cardPalette('R', 'milk').barFrom)
})
```

- [ ] **Step 2: 确认失败。** Step 3: 实现（色值即最终视觉基准，与 Task 11 的 WXSS 壳色变量一字不差共用）：

```js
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
function cardPalette(rarity, shell) {
  return CARD_PALETTES[shell] || CARD_PALETTES.milk
}
```

- [ ] **Step 4: 测试通过 + 全量绿。** Step 5: `module.exports` 确认已追加 Task1-6 全部新函数（`rollRarity4, pickShellColor, quotaWindowStart, quotaState, nextQuotaRefresh, calendarOnDraw, isFestival, cardPalette`）。Commit `"feat(logic): cardPalette 十壳配色单一数据源"`

---

## Phase B · 数据层

### Task 7: foods.js 持久 dexNo + 种子 v8 + migrateFood 透传

**Files:**
- Create: `scripts/assignDexNo.js`
- Modify: `data/foods.js`（脚本生成）、`data/options.js`（FOODS_SEED_VERSION）、`utils/util.js`（migrateFood）
- Test: `utils/util.test.js`（若不存在则在 `utils/foodLogic.test.js` 追加）

- [ ] **Step 1: 写脚本** `scripts/assignDexNo.js`（参考 scripts/ 既有治理脚本的读写方式）：

```js
// 一次性为 data/foods.js 全量条目分配持久图鉴编号 dexNo（1..N，按当前数组顺序）。
// 治理规则（写进 HANDOFF）：删菜编号退役不复用；新菜在当前最大号之后追加；分母 520 为品牌数字写死在 UI。
const fs = require('fs')
const path = require('path')
const foods = require('../data/foods.js')
let maxNo = 0
for (const f of foods) if (typeof f.dexNo === 'number' && f.dexNo > maxNo) maxNo = f.dexNo
const out = foods.map(f => (typeof f.dexNo === 'number' ? f : { ...f, dexNo: ++maxNo }))
const body = 'module.exports = ' + JSON.stringify(out, null, 2) + '\n'
fs.writeFileSync(path.join(__dirname, '../data/foods.js'), body, 'utf8')
console.log(`assigned dexNo to ${out.length} foods, max=${maxNo}`)
```

- [ ] **Step 2: 运行**（PowerShell）：`node scripts/assignDexNo.js`，预期输出 `assigned dexNo to 517 foods, max=517`。抽查 `data/foods.js` 首尾条目含 `"dexNo": 1` / `"dexNo": 517`。**幂等性检查**：再跑一次输出相同（已有编号不重排）。
- [ ] **Step 3:** `data/options.js` 注释块追加一行 `// v8: 全量分配持久图鉴编号 dexNo（scripts/assignDexNo.js）`，并把 `FOODS_SEED_VERSION = 'v7'` 改为 `'v8'`。
- [ ] **Step 4: migrateFood 透传 dexNo**（`utils/util.js` migrateFood 返回对象内、`_id` 行之后加一行）：

```js
    dexNo: typeof food.dexNo === 'number' ? food.dexNo : null, // 持久图鉴编号；自建菜为 null（UI 显示 No.???）
```

- [ ] **Step 5: 测试**（追加用例）：

```js
const { migrateFood } = require('./util.js')
test('migrateFood: dexNo 透传，缺省 null', () => {
  assert.equal(migrateFood({ name: 'x', dexNo: 42 }).dexNo, 42)
  assert.equal(migrateFood({ name: 'x' }).dexNo, null)
})
```

跑 `npm test` 全绿（注意 foods.js 体积 ~520KB，确认仍低于微信主包预算——`(Get-Item data/foods.js).Length / 1KB`，超 600KB 则把 JSON.stringify 缩进改为 0）。
- [ ] **Step 6: Commit** — `"feat(data): foods.js 持久 dexNo + 种子 v8 + migrateFood 透传"`

### Task 8: SCHEMA v3 图鉴结构迁移（集齐制）

**Files:** Modify `utils/migrations.js`；Test: `utils/migrations.test.js`（已有则追加，没有则新建，store 用内存桩）

- [ ] **Step 1: 失败测试**：

```js
const { test } = require('node:test')
const assert = require('node:assert')
const { runMigrations, SCHEMA_VERSION } = require('./migrations.js')

function memStore(init) {
  const m = new Map(Object.entries(init || {}))
  return { get: (k, d) => (m.has(k) ? m.get(k) : d), set: (k, v) => m.set(k, v), remove: (k) => m.delete(k), _m: m }
}

test('v3: 老 SSR 图鉴条目迁入 tiers.SSR（默认壳 goldia），新结构幂等', () => {
  const s = memStore({
    wtec_schema_version: 2,
    wtec_ssr_dex: [{ name: '红烧牛肉面', emoji: '🍜', category: '面食粉类', date: '2026-01-01T00:00:00.000Z' }],
  })
  const r = runMigrations(s)
  assert.equal(r.to, SCHEMA_VERSION)
  const dex = s.get('wtec_ssr_dex')
  assert.equal(dex[0].name, '红烧牛肉面')
  assert.deepEqual(Object.keys(dex[0].tiers), ['SSR'])
  assert.equal(dex[0].tiers.SSR.shell, 'goldia')
  assert.equal(dex[0].tiers.SSR.date, '2026-01-01T00:00:00.000Z')
  // 幂等：再跑一遍不再变形
  runMigrations(s)
  assert.deepEqual(Object.keys(s.get('wtec_ssr_dex')[0].tiers), ['SSR'])
})
```

- [ ] **Step 2: 确认失败。** Step 3: 实现 — `SCHEMA_VERSION` 改 3，MIGRATIONS 追加：

```js
  {
    v: 3, // v2→v3：图鉴改集齐制——条目从 {name,emoji,category,date} 升为 {…, dexNo, tiers:{SSR:{date,shell}}}
    run: (s) => {
      const dex = s.get('wtec_ssr_dex', [])
      if (!Array.isArray(dex)) return
      const out = dex.map(e => {
        if (e && e.tiers) return e // 已是新结构（幂等）
        return {
          name: e.name, emoji: e.emoji, category: e.category, dexNo: null,
          tiers: { SSR: { date: e.date || new Date().toISOString(), shell: 'goldia' } },
        }
      })
      s.set('wtec_ssr_dex', out)
    },
  },
```

- [ ] **Step 4: `npm test` 全绿。** Step 5: Commit `"feat(migrations): SCHEMA v3 图鉴集齐制结构（老SSR归入 tiers.SSR）"`

---

## Phase C · 设计 token 与全局层

### Task 9: app.json / theme.json / app.wxss 多巴胺 token

**Files:**
- Modify: `app.json`、`app.js`（第 6 行旧名日志改「到底该吃啥」）
- Create: `theme.json`
- Modify: `app.wxss`（整体重写 token；保留 keyframes 区段名）

- [ ] **Step 1: app.json**：`window.navigationBarBackgroundColor` 改 `"#FFD43D"`、`backgroundColor` 改 `"#FFD43D"`，顶层加 `"renderer": "webview"`、`"themeLocation": "theme.json"`。
- [ ] **Step 2: theme.json**（新建）：

```json
{
  "light": { "navBgColor": "#FFD43D", "bgColor": "#FFD43D" },
  "dark": { "navBgColor": "#1E1B22", "bgColor": "#1E1B22" }
}
```

并在 `app.json` 的 window 中用变量引用：`"navigationBarBackgroundColor": "@navBgColor"`, `"backgroundColor": "@bgColor"`。
- [ ] **Step 3: app.wxss 重写**。删除旧 `--glass-*` 别名区与暗色旧值，写入（核心块全文）：

```css
/**app.wxss — 多巴胺食堂 Design Tokens（v8 全量重构）**/
page {
  /* ===== 多巴胺亮色 ===== */
  --pop-yellow: #FFD43D; --pop-red: #FF5A4E; --pop-mint: #3EC9A7; --pop-grape: #8C7BFF;
  --ink: #2B2B2B; --paper: #FFFDF6; --shell-white: #FFF6E5;
  --page-bg: var(--pop-yellow); --card-bg: var(--paper);
  --text-primary: var(--ink); --text-secondary: #5C5240; --text-tertiary: #8A7A66; --text-inverse: #FFFFFF;
  /* 贴纸语言（两档：标准/密集） */
  --ink-border-w: 6rpx; --ink-border: 6rpx solid var(--ink);
  --shadow-sticker: 8rpx 8rpx 0 var(--ink);
  --ink-border-dense: 4rpx solid var(--ink); --shadow-sticker-dense: 4rpx 4rpx 0 var(--ink);
  --separator: #EBDFC8;
  --radius-xl: 36rpx; --radius-lg: 28rpx; --radius-md: 20rpx; --radius-sm: 14rpx; --radius-pill: 999rpx;
  --transition-fast: 0.15s cubic-bezier(0.4,0,0.2,1); --transition-base: 0.25s cubic-bezier(0.4,0,0.2,1);
  --transition-spring: 0.45s cubic-bezier(0.34,1.4,0.64,1);
  --font-stack: -apple-system, BlinkMacSystemFont, "PingFang SC", "Noto Sans SC", sans-serif;
  --text-xs: 22rpx; --text-sm: 24rpx; --text-base: 28rpx; --text-lg: 32rpx;
  --text-xl: 36rpx; --text-2xl: 40rpx; --text-3xl: 48rpx; --text-4xl: 56rpx;
  --sheet-bg: var(--paper);
  /* 对比度红线：黄底次要文字 ≥#5C5240；红钮上墨字或大号白粗体；紫底不放小号白字；薄荷上墨字安全 */
}
/* 宽屏钳制贴纸尺寸（rpx 在 iPad/折叠屏膨胀） */
@media (min-width: 600px) {
  page { --ink-border-w: 4rpx; --ink-border: 4rpx solid var(--ink); --shadow-sticker: 6rpx 6rpx 0 var(--ink); }
}
/* ===== 暗色多巴胺：媒体查询主通道 + .dark 类手动覆盖（两份内容一致） ===== */
@media (prefers-color-scheme: dark) {
  page {
    --pop-yellow: #2A2630; --pop-red: #FF6B5E; --pop-mint: #4ADBB5; --pop-grape: #A78BFF;
    --ink: #F2EDE4; --paper: #2A2630; --shell-white: #232027;
    --page-bg: #1E1B22; --card-bg: #2A2630;
    --text-primary: #F5F1E8; --text-secondary: #B5AC9E; --text-tertiary: #847B70; --text-inverse: #1E1B22;
    --shadow-sticker: 0 0 18rpx rgba(255,107,94,0.25); --shadow-sticker-dense: 0 0 10rpx rgba(255,107,94,0.2);
    --separator: #3A3542; --sheet-bg: #2A2630;
  }
}
.dark {
  --pop-yellow: #2A2630; --pop-red: #FF6B5E; --pop-mint: #4ADBB5; --pop-grape: #A78BFF;
  --ink: #F2EDE4; --paper: #2A2630; --shell-white: #232027;
  --page-bg: #1E1B22; --card-bg: #2A2630;
  --text-primary: #F5F1E8; --text-secondary: #B5AC9E; --text-tertiary: #847B70; --text-inverse: #1E1B22;
  --shadow-sticker: 0 0 18rpx rgba(255,107,94,0.25); --shadow-sticker-dense: 0 0 10rpx rgba(255,107,94,0.2);
  --separator: #3A3542; --sheet-bg: #2A2630;
}
.container { min-height: 100vh; background: var(--page-bg); font-family: var(--font-stack); color: var(--text-primary); -webkit-font-smoothing: antialiased; }
/* ===== 贴纸基元（两页共用） ===== */
.sticker { background: var(--card-bg); border: var(--ink-border); border-radius: var(--radius-lg); box-shadow: var(--shadow-sticker); }
.sticker-dense { background: var(--card-bg); border: var(--ink-border-dense); border-radius: var(--radius-md); box-shadow: var(--shadow-sticker-dense); }
.title-heavy { font-weight: 700; -webkit-text-stroke: 0.5px currentColor; letter-spacing: -0.5rpx; }
.btn-pop {
  display: inline-flex; align-items: center; justify-content: center; gap: 12rpx;
  min-height: 88rpx; padding: 0 48rpx; border-radius: var(--radius-pill);
  font-size: 30rpx; font-weight: 700; -webkit-text-stroke: 0.3px currentColor;
  background: var(--pop-red); color: #fff; border: var(--ink-border); box-shadow: var(--shadow-sticker);
  transition: transform var(--transition-fast); line-height: 1.2;
}
.btn-pop::after { border: none; }
.btn-pop:active { transform: translate(4rpx, 4rpx); box-shadow: 2rpx 2rpx 0 var(--ink); }
.btn-pop-ghost { background: transparent; color: var(--text-primary); box-shadow: none; }
.btn-pop-ghost:active { transform: scale(0.97); }
.tag-pill { font-size: 22rpx; font-weight: 700; color: var(--text-primary); background: var(--shell-white); padding: 6rpx 18rpx; border-radius: var(--radius-pill); border: 2rpx solid var(--ink); }
.hairline { height: 2rpx; background: var(--separator); }
.tap-target { min-width: 88rpx; min-height: 88rpx; display: flex; align-items: center; justify-content: center; }
.sr-only { position: absolute; width: 1rpx; height: 1rpx; overflow: hidden; }
```

并保留/迁移原文件的 `@keyframes fadeIn/fadeScale/sheetSlideUp/popIn/floatUp/fadeUp/shake` 与 `prefers-reduced-motion` 全局压制块、CSS 几何图标（`.icon-close` 等）原样不动。**搜索检查**：`grep -n "glass" app.wxss pages/**/*.wxss` —— Task 13/15/16 重写两页 WXSS 后必须为 0 命中，本任务先容忍。
- [ ] **Step 4: app.js 第 6 行**日志文案改 `'到底该吃啥'`。
- [ ] **Step 5: 验证**：`npm test` 全绿（纯逻辑不受影响）；微信开发者工具编译无 WXSS 报错（此刻两页观感会暂时混乱——旧页引用的 `--glass-*` 变量已删，属预期中间态，Task 10-16 重写两页后恢复）。
- [ ] **Step 6: Commit** — `"feat(ui): 多巴胺 token 体系 + theme.json + renderer 锁 webview（中间态：页面待重写）"`

---

## Phase D · 首页（扭蛋机 + 揭晓 + 卡牌）

> D 阶段三个任务（10/11/12）改同一组文件，**每任务结束都必须可编译、可点通主流程**。视觉对照 `final-family.html`（胶囊/卡）与 `reveal-storyboard.html`（六段分镜）。

### Task 10: index.js 状态机与新机制接线（先 JS 后 UI）

**Files:** Modify `pages/index/index.js`

- [ ] **Step 1: 顶部时序权威表**（替换原 `REVEAL_DURATION` 常量）：

```js
// 四档揭晓时序权威表（ms）。WXSS 各 keyframes 的 animation-duration/delay 注释必须回指此表。
// 结构：cranking 固定 800；drop 600；dim 300；wobble = 次数×550；burst 500；卡片弹出含在 burst 后由 revealed 态接管。
// KOI 的 pause(假结束停顿)=700、leak(缝漏金光)=500 已计入 total。
const REVEAL_TIMELINE = {
  R:   { cranking: 800, total: 800 + 600 + 300 + 2 * 550 + 500 },          // 3300
  SR:  { cranking: 800, total: 800 + 600 + 300 + 3 * 550 + 500 },          // 3850
  SSR: { cranking: 800, total: 800 + 600 + 300 + 3 * 550 + 250 + 500 },    // 4100（+250 顿挫）
  KOI: { cranking: 800, total: 800 + 600 + 300 + 3 * 550 + 700 + 500 + 550 + 500 }, // 5600
}
const FAST_REVEAL_FACTOR = 0.5      // 同会话第2抽起 / 设置开启「快速揭晓」
const SKIP_LOCK_MS = 600            // 演出前 0.6s 不可跳过
```

- [ ] **Step 2: data 扩展**（data 对象追加/修改）：

```js
    boxPhase: 'idle',            // idle | cranking | revealing | revealed | closed(打烊)
    revealRarity: '', revealShell: '',
    currentRarity: '', currentShell: '',     // 揭晓后定格，供卡面/分享使用
    rarityLabel: '',                          // 展示名（锦鲤）
    quotaRemaining: 15, quotaRefreshText: '',
    calendarDays: 0, fortuneTickets: 0,
    settings: { fastReveal: false, reduceMotion: false, anniversaries: [] },
```

- [ ] **Step 3: initData 追加读取**（`this._ssrCollection` 行后）：

```js
    this._drawQuota = safeGet(STORAGE_KEYS.drawQuota, null)
    this._calendar = safeGet(STORAGE_KEYS.fortuneCalendar, null)
    this._tickets = safeGet(STORAGE_KEYS.fortuneTicket, 0)
    this._settings = safeGet(STORAGE_KEYS.settings, { fastReveal: false, reduceMotion: false, anniversaries: [] })
    this._totalDraws = safeGet('wtec_total_draws', 0)
    this._lastShell = safeGet('wtec_last_shell', {})   // { R:'milk', SR:'pink', ... } 档内防重复
    this.refreshQuotaView()
```

`STORAGE_KEYS` 不再扩（`wtec_total_draws`/`wtec_last_shell` 为内部计数，直接字面量 key 并在 options.js STORAGE_KEYS 同步补两行：`totalDraws: 'wtec_total_draws', lastShell: 'wtec_last_shell'`——统一走 STORAGE_KEYS 引用）。
- [ ] **Step 4: 配额视图与打烊**（新方法）：

```js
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
```

`onShow` 末尾追加 `this.refreshQuotaView()`。
- [ ] **Step 5: 重写 onTapBox**（整函数替换）：

```js
  onTapBox() {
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
    const fast = this._settings.fastReveal || this._sessionDrawCount > 0
    this._sessionDrawCount = (this._sessionDrawCount || 0) + 1
    const factor = fast ? FAST_REVEAL_FACTOR : 1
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
```

`RARITY_LABEL` 从 options.js require 进来。**onUnload/pauseActiveTasks/applyFilterChange/onRetry 的 clearTimer 清单全部加 `_crankTimer`。**
- [ ] **Step 6: 跳过手势**（新方法 + WXML 在 Task 11 绑定到舞台与遮罩）：

```js
  onSkipReveal() {
    if (this.data.boxPhase !== 'cranking' && this.data.boxPhase !== 'revealing') return
    if (Date.now() - (this._revealStartTs || 0) < SKIP_LOCK_MS) return
    this.clearTimer('_crankTimer'); this.clearTimer('_revealTimer')
    this.finishReveal()   // 快进=立即出卡，绝不取消
  },
```

- [ ] **Step 7: 重写 finishReveal**（整函数替换；提交全部暂存副作用）：

```js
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
    if (p.rarity === 'KOI') { this.playDing(); this.vibrate('heavy') } // 双叮（同源音连发）
    else if (p.rarity === 'SSR') this.vibrate('heavy')
    else if (p.rarity === 'SR') this.vibrate('medium')
    this.setData({
      boxPhase: 'revealed',
      currentResult: p.food, currentResultIsFav: p.isFav, resultReason: p.resultReason,
      currentRarity: p.rarity, currentShell: p.shell, rarityLabel: RARITY_LABEL[p.rarity],
    })
    this.addToDex(p.food, p.rarity, p.shell)   // 抽中即入册（集齐制）
    this.refreshQuotaView()
  },
```

`addToHistory(p.food)` **从 finishReveal 移除**，改到 `onConfirmEat`（见 Step 8）——历史/口味画像只记确认吃。
- [ ] **Step 8: onConfirmEat / addToDex**：

```js
  onConfirmEat() {
    const { currentResult } = this.data
    if (!currentResult) return
    this.addToHistory(currentResult)          // 历史与口味画像以确认吃为准
    wx.showToast({ title: `就吃 ${currentResult.name}`, icon: 'none' })
  },

  // 集齐制图鉴：抽中即入册；单位=菜×稀有度；同档重复不覆盖（首得壳色有纪念性）
  addToDex(food, rarity, shell) {
    if (!food) return
    const col = (this._ssrCollection || []).slice()
    let entry = col.find(c => c.name === food.name)
    if (!entry) {
      entry = { name: food.name, emoji: food.emoji, category: food.category, dexNo: food.dexNo ?? null, tiers: {} }
      col.unshift(entry)
    }
    if (entry.dexNo == null && food.dexNo != null) entry.dexNo = food.dexNo
    if (!entry.tiers[rarity]) {
      entry.tiers = { ...entry.tiers, [rarity]: { date: new Date().toISOString(), shell } }
      this._ssrCollection = col
      this.queueStorageWrite(STORAGE_KEYS.ssrCollection, col)
    }
  },
```

`addToSsrCollection` 整函数删除（调用点已在 Step 7 替换）。
- [ ] **Step 9: startRevealHaptics 升级分段计划**（整函数替换）：

```js
  // 分段震动计划（与 REVEAL_TIMELINE 对齐）：[{at:ms 相对演出开始, type}]；KOI 含假结束静默段。
  startRevealHaptics(rarity) {
    this.stopRevealHaptics()
    if (!wx.vibrateShort) return
    const T = REVEAL_TIMELINE[rarity]
    if (!T) return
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
      const upcoming = plan.find(s => s.at > elapsed)
      if (!upcoming) return
      this._hapticTimer = setTimeout(() => { this.vibrate(upcoming.type, true); next() }, upcoming.at - elapsed)
    }
    next()
  },
```

- [ ] **Step 10: 设置读写**（新方法，Sheet UI 在 Task 14 接）：

```js
  saveSettings(patch) {
    this._settings = { ...this._settings, ...patch }
    safeSet(STORAGE_KEYS.settings, this._settings)
    this.setData({ settings: this._settings })
  },
```

- [ ] **Step 11: 编译冒烟**：开发者工具点扭蛋（旧 WXML 还绑 onTapBox，可触发新链路）→ Console 无报错、能 revealed。`npm test` 全绿。
- [ ] **Step 12: Commit** — `"feat(index): 扭蛋状态机接线（四档/壳色/配额/日历/福签/跳过/集齐制图鉴）"`

### Task 11: 首页 WXML 重写（扭蛋机 + 揭晓层 + 菜卡 + tabbar）

**Files:** Modify `pages/index/index.wxml`（整体重写 home 区；mine 区 Task 14 再动，本任务保持原样可渲染）

- [ ] **Step 1: home 区整体替换**（启动页/筛选 Sheet/选择器 Sheet/canvas 节点保留原结构，仅类名随 Task 12/15 样式调整）：

```xml
<!-- ============ 扭蛋 tab ============ -->
<view hidden="{{activeTab !== 'home'}}" class="home">
  <view class="topbar">
    <view class="topbar-text">
      <text class="app-title title-heavy">到底该吃啥</text>
      <text class="app-date">{{headerDate}}</text>
    </view>
    <view class="gear tap-target" bindtap="openFilterSheet">
      <view class="gear-dot" wx:if="{{hasActiveFilters}}"></view>⚙
    </view>
  </view>

  <view class="stage" bindtap="onSkipReveal">
    <!-- 扭蛋机（idle/cranking/closed 可见） -->
    <view wx:if="{{boxPhase === 'idle' || boxPhase === 'cranking' || boxPhase === 'closed'}}"
          class="machine {{boxPhase === 'cranking' ? 'machine-cranking' : ''}} {{boxPhase === 'closed' ? 'machine-closed' : ''}}"
          catchtap="onTapBox">
      <view class="machine-dome">
        <view class="dome-cap c1"></view><view class="dome-cap c2"></view><view class="dome-cap c3"></view>
        <view class="dome-cap c4"></view><view class="dome-cap c5"></view><view class="dome-cap c6"></view>
      </view>
      <view class="machine-body">
        <view class="machine-sticker">今日饭运</view>
        <view class="machine-knob tap-target"><view class="knob-line"></view></view>
        <view class="machine-slot"></view>
      </view>
      <view wx:if="{{boxPhase === 'closed'}}" class="machine-zzz">💤 蛋仓补货中</view>
    </view>
    <view wx:if="{{boxPhase === 'idle'}}" class="quota-chip">本时段还能扭 {{quotaRemaining}} 次 · {{quotaRefreshText}}</view>
    <view wx:if="{{boxPhase === 'closed'}}" class="quota-chip">{{quotaRefreshText}}</view>
    <view wx:if="{{boxPhase === 'idle'}}" class="btn-pop cta-draw" catchtap="onTapBox">扭一颗</view>

    <!-- 揭晓演出层（revealing）：压暗遮罩 + 掉落/摇摆胶囊 + 炸开粒子 -->
    <block wx:if="{{boxPhase === 'revealing'}}">
      <view class="dim-layer {{fastReveal ? 'fast' : ''}}" catchtap="onSkipReveal" catchtouchmove="onModalContentTap"></view>
      <view class="reveal-capsule shell--{{revealShell}} rarity--{{revealRarity}} {{fastReveal ? 'fast' : ''}}">
        <view class="cap-top"></view><view class="cap-bot"></view><view class="cap-seam"></view>
        <view class="cap-shade"></view><view class="cap-shine"></view><view class="cap-latch"></view>
        <view wx:if="{{revealRarity === 'KOI'}}" class="cap-koi">🎏</view>
        <view wx:if="{{revealRarity === 'KOI'}}" class="cap-leak"></view>
      </view>
      <view class="burst-layer rarity--{{revealRarity}} {{fastReveal ? 'fast' : ''}}">
        <view class="burst-flash"></view>
        <view class="burst-half burst-half-t"></view><view class="burst-half burst-half-b"></view>
        <view class="spark" wx:for="{{[0,1,2,3,4,5,6,7,8,9,10,11]}}" wx:key="*this" style="--i:{{item}}"></view>
      </view>
    </block>

    <!-- 揭晓菜卡（revealed） -->
    <block wx:if="{{boxPhase === 'revealed'}}">
      <view class="dish-card shell--{{currentShell}} rarity--{{currentRarity}}">
        <view class="card-top">
          <text class="card-rar">{{rarityLabel}}</text>
          <text class="card-no">No.{{currentResult.dexNo ? currentResult.dexNo : '???'}} / 520</text>
        </view>
        <view class="card-art">
          <view class="card-rays"></view>
          <view class="card-fire" wx:if="{{currentRarity === 'SSR' || currentRarity === 'KOI'}}"></view>
          <view class="card-pod"></view>
          <view class="card-emoji-box">
            <text class="card-emoji">{{currentResult.emoji}}</text>
            <text class="card-crown" wx:if="{{currentRarity === 'SSR'}}">👑</text>
            <text class="card-koi" wx:if="{{currentRarity === 'KOI'}}">🎏</text>
          </view>
          <view class="card-sweep" wx:if="{{currentRarity !== 'R'}}"></view>
          <view class="fav-corner" catchtap="onToggleFav">{{currentResultIsFav ? '♥' : '♡'}}</view>
        </view>
        <view class="card-body">
          <text class="card-name title-heavy">{{currentResult.name}}</text>
          <text class="card-reason">{{resultReason}}</text>
          <view class="card-chips">
            <text class="tag-pill">{{currentResult.time === '快' ? '约 15 分钟' : '约 30 分钟'}}</text>
            <text class="tag-pill">{{currentResult.scene}}</text>
          </view>
        </view>
        <view class="card-foot"><text>今日饭运</text><text>{{headerDate}}</text></view>
      </view>
      <view class="dish-actions">
        <view class="btn-pop-ghost btn-retry" hover-class="opacity-60" hover-stay-time="70" catchtap="onRetry">↻ 再扭一颗</view>
        <view class="btn-pop btn-eat" hover-class="none" catchtap="onConfirmEat">就吃这个</view>
        <text class="share-link" catchtap="onShareResult">📤 生成分享卡片</text>
      </view>
    </block>
  </view>
</view>

<!-- ============ 底部 tab ============ -->
<view class="tabbar">
  <view class="tab {{activeTab === 'home' ? 'on' : ''}}" bindtap="switchTab" data-tab="home"><text class="tab-pill {{activeTab === 'home' ? 'show' : ''}}">🎰 扭蛋</text><text wx:if="{{activeTab !== 'home'}}">🎰 扭蛋</text></view>
  <view class="tab {{activeTab === 'mine' ? 'on' : ''}}" bindtap="switchTab" data-tab="mine"><text class="tab-pill {{activeTab === 'mine' ? 'show' : ''}}">♥ 我的</text><text wx:if="{{activeTab !== 'mine'}}">♥ 我的</text></view>
</view>
```

要点：`stage` 整层 `bindtap="onSkipReveal"`（演出期任意点击=快进）；机器/CTA 用 `catchtap` 防冒泡误触发跳过；「再扭一颗」在「就吃这个」上方且垂直分离（样式保证 ≥24rpx 间距）。
- [ ] **Step 2: 编译冒烟**：开发者工具能渲染（样式未到位是预期，无绑定报错即可）。
- [ ] **Step 3: Commit** — `"feat(index): 首页 WXML 重写（扭蛋机/演出层/TCG卡/红药丸tabbar）"`

### Task 12: 首页 WXSS 重写（机器 + 六段演出 + 胶囊 + 卡牌）

**Files:** Modify `pages/index/index.wxss`（整体重写；mine 区样式 Task 14 补）

> 性能验收红线（本任务自查）：**所有 @keyframes 只含 transform/opacity**；同屏 infinite ≤3；conic 前有降级底色；功能性全屏层用四边长写不用 inset。

- [ ] **Step 1: 壳色两轴变量（10 壳 = 10 个三行类；色值与 Task 6 CARD_PALETTES 严格一致）**：

```css
/* ===== 壳色轴（球与卡共用变量） ===== */
.shell--milk  { --s1: #FFFEF9; --s2: #F6EFE2; --s3: #E3D6C2; --bar1: #C9BCAE; --bar2: #B5A793; --art: #FBF6EC; --ray: rgba(0,0,0,0); --glow: transparent; }
.shell--sky   { --s1: #D9F1FF; --s2: #9FD8F7; --s3: #6FB5DE; --bar1: #9FD8F7; --bar2: #6FB5DE; --art: #F0F9FF; --ray: rgba(0,0,0,0); --glow: transparent; }
.shell--leaf  { --s1: #E2F8DC; --s2: #AEE49E; --s3: #7FC56C; --bar1: #AEE49E; --bar2: #7FC56C; --art: #F2FBEE; --ray: rgba(0,0,0,0); --glow: transparent; }
.shell--mando { --s1: #FFE8CF; --s2: #FFBE7E; --s3: #EE9445; --bar1: #FFBE7E; --bar2: #EE9445; --art: #FFF6EB; --ray: rgba(0,0,0,0); --glow: transparent; }
.shell--pink  { --s1: #FFC4D0; --s2: #FF8FA3; --s3: #E06378; --bar1: #FF8FA3; --bar2: #F76D88; --art: #FFF0F3; --ray: rgba(255,120,150,0.20); --glow: rgba(255,140,170,0.60); }
.shell--grape { --s1: #DCD2FF; --s2: #A78BFF; --s3: #7E62DE; --bar1: #A78BFF; --bar2: #7E62DE; --art: #F5F1FF; --ray: rgba(167,139,255,0.22); --glow: rgba(167,139,255,0.60); }
.shell--mint  { --s1: #C9F2E4; --s2: #5ED8B5; --s3: #34AE8C; --bar1: #5ED8B5; --bar2: #34AE8C; --art: #EFFBF6; --ray: rgba(62,201,167,0.20); --glow: rgba(94,216,181,0.60); }
.shell--ice    { --s1: #FFFFFF; --s2: #E2EEFC; --s3: #9CBEE6; --bar1: #DCE9F8; --bar2: #B9D0EC; --art: #E8F1FB; --ray: rgba(170,205,242,0.13); --glow: rgba(170,215,255,0.65); }
.shell--goldia { --s1: #FBEFCB; --s2: #F2DC9E; --s3: #DDBC66; --bar1: #F6E7B8; --bar2: #E5C878; --art: #FAF0D2; --ray: rgba(226,196,116,0.16); --glow: rgba(255,210,110,0.65); }
.shell--blackdia { --s1: #969FC8; --s2: #50557D; --s3: #14121E; --bar1: #211C33; --bar2: #4A4170; --art: #15121F; --ray: rgba(200,220,255,0.20); --glow: rgba(190,215,255,0.70); }
```

- [ ] **Step 2: 布局骨架 + 扭蛋机**（home/topbar 沿用原单屏 flex 思路；机器为 CSS 绘制，对照 `reveal-storyboard.html` ①②帧放大到 420rpx 宽机身，全部用上面 token；idle 动画三组以内：机身 boxFloat、蛋仓两套错相滚动共用 keyframes、旋钮 scale 呼吸——离开 idle 由 `.machine-cranking`/`.machine-closed` 类切换停掉）。`machine-cranking` 时：knob-line `transform: rotate(170deg)` 过渡、机身 `shake` 0.8s 单次、dome-cap 共用 `capTumble` 0.8s。`machine-closed`：整机 `opacity .55; filter: none;` + zzz 文案。蛋仓 6 颗 dome-cap 配色直接硬编 R/SR 六色（黑钻永不出现在仓内）。
- [ ] **Step 3: 演出层**（核心代码全文）：

```css
/* ===== 压暗聚光（单层预绘渐变，只动 opacity；四边长写） ===== */
.dim-layer {
  position: fixed; top: 0; right: 0; bottom: 0; left: 0; z-index: 100;
  background: radial-gradient(circle at 50% 42%, rgba(30,22,34,0.50) 0%, rgba(30,22,34,0.92) 75%);
  animation: dimIn 0.3s ease both; animation-delay: calc(var(--t-dim, 1400ms) * var(--f, 1));
}
@keyframes dimIn { from { opacity: 0; } to { opacity: 1; } }

/* ===== 揭晓胶囊：掉落→居中→摇摆（次数=档位）→隐去交给 burst ===== */
.reveal-capsule {
  position: fixed; left: 50%; top: 42%; z-index: 110; width: 220rpx; height: 220rpx; margin: -110rpx 0 0 -110rpx;
  animation: capDropWobbleR calc(2400ms * var(--f, 1)) linear both;
  animation-delay: calc(800ms * var(--f, 1));
}
.reveal-capsule .cap-top { position: absolute; left: 0; right: 0; top: 0; height: 50%;
  background: radial-gradient(circle at 38% 58%, var(--s1), var(--s2) 52%, var(--s3) 96%); }
.reveal-capsule .cap-bot { position: absolute; left: 0; right: 0; bottom: 0; height: 50%;
  background: linear-gradient(180deg, rgba(255,255,255,0.96), rgba(226,233,242,0.94) 70%, rgba(200,210,224,0.95)); }
.reveal-capsule { border-radius: 50%; overflow: visible; }
.reveal-capsule .cap-top, .reveal-capsule .cap-bot, .reveal-capsule .cap-seam, .reveal-capsule .cap-shade { border-radius: 50%; }
/* …cap-seam / cap-shade / cap-shine / cap-latch 按 final-family.html .gc-* 等价移植（px×2=rpx），全静态 … */
.rarity--SR.reveal-capsule  { box-shadow: 0 0 36rpx var(--glow); }
.rarity--SSR.reveal-capsule { box-shadow: 0 0 44rpx 8rpx var(--glow), 0 0 88rpx 24rpx rgba(255,180,110,0.30); }
.rarity--KOI.reveal-capsule { box-shadow: 0 0 40rpx 8rpx rgba(255,255,255,0.70), 0 0 88rpx 28rpx var(--glow); }
.cap-koi { position: absolute; left: 50%; top: 24%; transform: translateX(-50%) rotate(-14deg); font-size: 52rpx; z-index: 1; }
/* KOI 假结束漏光：静态金光层只动 opacity */
.cap-leak { position: absolute; left: -10%; right: -10%; top: 40%; height: 20%; border-radius: 50%;
  background: radial-gradient(ellipse, rgba(255,220,120,0.9), transparent 70%);
  opacity: 0; animation: leakIn 0.5s ease both; animation-delay: calc(3350ms * var(--f, 1)); }
@keyframes leakIn { to { opacity: 1; } }

/* 摇摆动画：每档一套（关键帧只动 transform）。时长与 REVEAL_TIMELINE 严格对齐：
   drop 600 → wobble n×550（R=2 SR=3 SSR=3+250顿挫 KOI=3+700停+500漏+550第4摇）→ 隐去 */
@keyframes capDropWobbleR {
  0%   { transform: translateY(-60vh) scale(0.5); opacity: 1; }
  18%  { transform: translateY(0) scale(1); }       /* 600ms 掉落+弹 */
  27%  { transform: translateY(0) rotate(0); }       /* dim 300ms */
  43%  { transform: rotate(-16deg); } 52% { transform: rotate(14deg); }  /* 摇1 550ms */
  68%  { transform: rotate(-14deg); } 77% { transform: rotate(12deg); }  /* 摇2 550ms */
  85%  { transform: rotate(0); opacity: 1; }
  100% { transform: scale(1.15); opacity: 0; }       /* 交给 burst 500ms */
}
/* SR/SSR/KOI 的 capDropWobbleSR / capDropWobbleSSR / capDropWobbleKOI 同构：
   摇 3 次；SSR 在第 3 摇后停 250ms（百分比留平台）；KOI 第 3 摇后回正停 700ms（假结束）→ 漏光 500ms → 第 4 摇 550ms → 隐去。
   动画总时长分别为 calc(3050ms|3300ms|4800ms × var(--f))，delay 均为 800ms×var(--f)。按 R 模板逐档写出。 */
.rarity--SR.reveal-capsule  { animation-name: capDropWobbleSR;  animation-duration: calc(3050ms * var(--f, 1)); }
.rarity--SSR.reveal-capsule { animation-name: capDropWobbleSSR; animation-duration: calc(3300ms * var(--f, 1)); }
.rarity--KOI.reveal-capsule { animation-name: capDropWobbleKOI; animation-duration: calc(4800ms * var(--f, 1)); }

/* ===== 炸开层：白闪(径向、峰值70%、0.1s缓入缓出) + 半壳飞出 + 12 星屑共用2套keyframes ===== */
.burst-layer { position: fixed; top: 0; right: 0; bottom: 0; left: 0; z-index: 115; pointer-events: none; }
.burst-flash { position: absolute; left: 50%; top: 42%; width: 60vw; height: 60vw; margin: -30vw 0 0 -30vw; border-radius: 50%;
  background: radial-gradient(circle, rgba(255,255,255,0.70) 28%, rgba(255,255,255,0) 70%);
  opacity: 0; animation: flashPop 0.5s ease-in-out both; animation-delay: calc(var(--t-burst, 2700ms) * var(--f, 1)); }
@keyframes flashPop { 0% { opacity: 0; transform: scale(0.4); } 30% { opacity: 1; transform: scale(1.2); } 100% { opacity: 0; transform: scale(1.9); } }
.dark .burst-flash { background: radial-gradient(circle, rgba(255,236,200,0.50) 28%, rgba(255,236,200,0) 70%); }
.burst-half { position: absolute; left: 50%; top: 42%; width: 120rpx; height: 64rpx; margin-left: -60rpx; border: 6rpx solid var(--ink); opacity: 0;
  animation: halfFly 0.5s ease-out both; animation-delay: calc(var(--t-burst, 2700ms) * var(--f, 1)); }
.burst-half-t { border-radius: 64rpx 64rpx 0 0; background: var(--s2, #FFC53D); }
.burst-half-b { border-radius: 0 0 64rpx 64rpx; background: #F2F5F8; animation-name: halfFlyB; }
@keyframes halfFly  { 0% { opacity: 1; transform: translate(0,0) rotate(0); } 100% { opacity: 0; transform: translate(-160rpx,-200rpx) rotate(-40deg); } }
@keyframes halfFlyB { 0% { opacity: 1; transform: translate(0,0) rotate(0); } 100% { opacity: 0; transform: translate(160rpx,140rpx) rotate(36deg); } }
.spark { position: absolute; left: 50%; top: 42%; width: 14rpx; height: 14rpx; border-radius: 50%;
  background: radial-gradient(circle, #FFF, #FFD43D); opacity: 0;
  --ang: calc(var(--i) * 30deg);
  animation: sparkFly 0.6s ease-out both; animation-delay: calc((var(--t-burst, 2700ms) + 40ms) * var(--f, 1));
  transform: rotate(var(--ang)); }
@keyframes sparkFly { 0% { opacity: 1; transform: rotate(var(--ang)) translateY(0) scale(1); } 100% { opacity: 0; transform: rotate(var(--ang)) translateY(-240rpx) scale(0.4); } }

/* fast 档（同会话第2抽/设置快速揭晓）：时间系数减半 */
.reveal-capsule.fast, .dim-layer.fast, .burst-layer.fast { --f: 0.5; }
/* 每档的 --t-dim/--t-burst 由 rarity 类给值（与 TIMELINE 对齐）： */
.rarity--R   { --t-dim: 1400ms; --t-burst: 2800ms; }
.rarity--SR  { --t-dim: 1400ms; --t-burst: 3350ms; }
.rarity--SSR { --t-dim: 1400ms; --t-burst: 3600ms; }
.rarity--KOI { --t-dim: 1400ms; --t-burst: 5100ms; }
```

- [ ] **Step 4: 菜卡五段式**（`.dish-card` 按 `final-family.html` 的 .ck 系移植 ×2 换算：卡宽 100%/封顶 640rpx、顶条 `linear-gradient(90deg,var(--bar1),var(--bar2))`、艺术窗 `background: var(--art)` + `.card-rays` 用 `repeating-conic-gradient(var(--ray) 0deg 12deg, transparent 12deg 24deg)` **前置一条 `background: var(--art)` 降级**、emoji 容器 200rpx 定位锚、`card-sweep` 斜白渐变 translateX 扫 2 次后 forwards 定格、SSR `.card-fire` 三道静态火彩 + 金光 box-shadow（静态）、KOI 暗卡反白文字 + 棱镜包边用外层 `padding+渐变背景` 实现、卡弹出 `dishPop` 0.5s 单次）。揭晓卡上 **infinite 动画数 = 0**（全部有限次定格），符合静帧红线。
- [ ] **Step 5: tabbar 红药丸 + 配额 chip + 打烊态样式 + reduced-motion 块**：

```css
@media (prefers-reduced-motion: reduce) {
  .reveal-capsule, .burst-flash, .burst-half, .spark { animation-duration: 0.01ms !important; animation-delay: 0.01ms !important; }
  .dim-layer { animation: dimIn 0.3s ease both !important; animation-delay: 0ms !important; }
  .dish-card { animation: fadeIn 0.5s ease both !important; }
}
```

并且 Task 10 的 `_settings.reduceMotion === true` 时 JS 把 total 压到 900ms 统一档（在 onTapBox 的 factor 计算处补：`const factor = this._settings.reduceMotion ? 900 / REVEAL_TIMELINE[roll.rarity].total : (fast ? FAST_REVEAL_FACTOR : 1)`），手动开关同时驱动 JS/WXSS（WXML 容器加 `{{settings.reduceMotion ? 'rm' : ''}}` 类，`.rm .reveal-capsule` 等比照媒体查询块复制一份）。
- [ ] **Step 6: 自查清单**：grep 本文件 `box-shadow` 不出现在任何 `@keyframes` 内；`filter` 不出现在 keyframes；conic 处上一行有降级 background；`inset:` 不用于 fixed 功能层。开发者工具真跑四档（用控制台临时 `this.setData` 或把 RARITY_PROB 暂调为 KOI=1 体验——**调完改回**）。
- [ ] **Step 7: Commit** — `"feat(index): 扭蛋六段演出与 TCG 卡 WXSS（transform/opacity-only，揭晓后静帧）"`

---

## Phase E · 我的页 / Sheet / 管理页

### Task 13: 我的页（图鉴集齐制 + 饭运日历 + 设置 + 规则）

**Files:** Modify `pages/index/index.wxml`（mine 区重写）、`pages/index/index.wxss`（mine 样式）、`pages/index/index.js`（switchTab 数据组装 + 设置/规则 Sheet 事件）

- [ ] **Step 1: switchTab('mine') 数据组装替换**：

```js
    if (tab === 'mine') {
      const history = this._history || []
      const dex = (this._ssrCollection || []).map(e => {
        const tiers = Object.keys(e.tiers || {})
        const top = ['KOI', 'SSR', 'SR', 'R'].find(t => tiers.includes(t)) || 'R'
        return { ...e, topTier: top, topShell: (e.tiers[top] || {}).shell || 'milk', tierDots: tiers, full: tiers.length === 4 }
      })
      const cal = this._calendar || { activeDays: 0 }
      this.setData({
        activeTab: 'mine',
        mineProfile: foodLogic.buildTasteProfile(history, this._favorites || [], this._foods || []),
        mineStreak: foodLogic.computeStreak(history, Date.now()),
        mineHistory: history.slice(0, 20).map(h => ({ ...h, dateStr: h.date ? util.formatDate(new Date(h.date)) : '' })),
        mineFavorites: this._favorites || [],
        mineDex: dex,
        calendarDays: cal.activeDays,
        fortuneTickets: this._tickets || 0,
      })
    }
```

- [ ] **Step 2: mine 区 WXML**（对照 `mine-page.html`）：连胜贴纸卡（大红数字+🔥+福签 chip `wx:if="{{fortuneTickets > 0}}"`）→ 图鉴卡（分册 chips `scroll-view scroll-x`，**容器右缘加渐隐遮罩元素、首 chip 激活态、末尾自然裁切**；迷你卡网格 `wx:for="{{mineDex}}"`：`shell--{{item.topShell}}` 顶条色 + emoji + 名 + `No.{{item.dexNo || '???'}}` + 已集档位色点 `wx:for="{{item.tierDots}}"` 小圆点 + `wx:if="{{item.full}}"` 全家福角标；**无任何未获得占位**）→ 饭运日历进度条（`第 {{calendarDays}} / 52 天`，14/28 画 👑、52 画 ◆，不写字）→ 爱吃榜/最近吃过 → 底部三入口：管理菜品库 / 概率与规则 / 设置。
- [ ] **Step 3: 设置 Sheet**（复用 sheet 结构）：快速揭晓 toggle → `saveSettings({fastReveal})`；减少动效 toggle → `saveSettings({reduceMotion})`；纪念日输入（两个 `picker mode="date"` 取 MM-DD 存 `anniversaries`）。规则 Sheet：静态文案列出 R80/SR14/SSR5/锦鲤1、SSR 25 抽保底、锦鲤无保底、配额 15 次/时段、日历 14/28/52、节日彩头——**全部公示**。
- [ ] **Step 4: mine WXSS**：贴纸卡用全局 `.sticker`；迷你卡 `.mini-card`（顶条 8rpx 色条=var(--bar1)、描边 3rpx、投影 3rpx 3rpx 0、**零 animation**）；分册 chip 行右缘 `.fade-edge`（绝对定位 60rpx 宽 `linear-gradient(90deg, transparent, var(--page-bg))`）。
- [ ] **Step 5: 编译走查**（图鉴空态文案「还没抽到卡，去扭一颗 🎰」）→ Commit `"feat(mine): 集齐制图鉴/饭运日历/福签/设置与规则公示"`

### Task 14: Sheet 体系贴纸化 + 启动页

**Files:** Modify `pages/index/index.wxml`（筛选/选择器 Sheet 区微调类名）、`pages/index/index.wxss`（sheet 样式重写、intro 重写）

- [ ] **Step 1:** sheet 样式按 `mine-page.html` 右机：`.sheet { background: var(--sheet-bg); border-top: var(--ink-border); border-radius: 40rpx 40rpx 0 0; }`、把手墨色胶囊、筛选值贴纸药丸（激活 `background: var(--pop-red); color:#fff`）、toggle 墨边胶囊（on=红）、应用按钮 `.btn-pop` 全宽。overlay/功能层四边长写。
- [ ] **Step 2: 启动页**：黄底 + 一颗 CSS 胶囊（复用 `.reveal-capsule` 静态结构缩到 160rpx）`capDropBounce` 0.8s 单次 + 标题 `title-heavy`；逻辑沿用现有 `_introMaxTimer` 链不动。
- [ ] **Step 3:** 编译走查 + Commit `"feat(ui): Sheet 贴纸化 + 胶囊启动页"`

### Task 15: 管理页换皮

**Files:** Modify `pages/manage/manage.wxss`（去 glass、引贴纸 token）、`pages/manage/manage.wxml`（删除确认改自绘 Sheet）、`pages/manage/manage.js`（删除确认状态）

- [ ] **Step 1:** manage.wxss：`.section-glass → .sticker` 语义（直接改类定义不改 WXML 类名也可：把 `.section-glass` 定义改为引用贴纸 token：`background: var(--card-bg); border: var(--ink-border-dense); box-shadow: var(--shadow-sticker-dense);`）；`.back-btn`、`.chip`、`.search-bar`、`.form-input`、`.list-item` 全部按 token 改（墨边、贴纸药丸、激活红）；删除所有 `--glass-*` 引用（grep 验证 0 命中）。
- [ ] **Step 2:** 删除确认：`manage.js` 现 `wx.showModal` 调用改为 `this.setData({ confirmDeleteId: id })`，WXML 加自绘贴纸 Sheet（标题「删除这道菜？」+ `.btn-pop` 红色确认 + ghost 取消）。
- [ ] **Step 3:** 编译走查（搜索/筛选/增删改全流程）+ Commit `"feat(manage): 管理页多巴胺换皮 + 自绘删除确认"`

---

## Phase F · 分享与收尾

### Task 16: 分享 canvas 两路径重绘

**Files:** Modify `pages/index/index.js`（`buildShareCover` 与 `drawShareCard` 重写）

- [ ] **Step 1: 公共绘制工具**（Page 方法）：

```js
  // 放射线：不依赖 createConicGradient，单 path 拼扇形（24 楔，交替填充）
  drawRays(ctx, cx, cy, radius, color) {
    ctx.save(); ctx.beginPath()
    for (let i = 0; i < 24; i += 2) {
      const a0 = (i * 15) * Math.PI / 180, a1 = ((i + 1) * 15) * Math.PI / 180
      ctx.moveTo(cx, cy); ctx.arc(cx, cy, radius, a0, a1)
    }
    ctx.closePath(); ctx.fillStyle = color; ctx.fill(); ctx.restore()
  },
```

- [ ] **Step 2: drawShareCard 重写为 TCG 五段式**：调 `foodLogic.cardPalette(this.data.currentRarity, this.data.currentShell)` 取色；600×800：外框 roundRect 8px 墨边 + 偏移 12px 黑色矮矩形当硬投影；顶条 `createLinearGradient(barFrom→barTo)` + 左 `RARITY_LABEL` 右 `No.x/520`；艺术窗 artBg 填充 + `drawRays(rayColor)` + emoji 160px 居中 + 椭圆投影（`ctx.ellipse` alpha 0.16）；KOI 卡 cardBg 暗底 + 名字白字 + 四道火彩（4 条旋转细长渐变矩形 alpha 0.5）+ 棱镜边（两层 roundRect strokeStyle 用 linearGradient 多停靠）；SSR 叠 45° holo linearGradient（青→粉→黄 alpha 0.25）+ 固定白高光斜带；卡脚日期与「今日饭运」。**0 次 shadowBlur；dpr `Math.min(pixelRatio, 2)`**。底部二维码占位圆与文案保留。
- [ ] **Step 3: buildShareCover 重写**：500×400 黄底 `#FFD43D` + 白卡墨边 + emoji + 名 + 右上角稀有度色块章（barFrom 填充 + RARITY_LABEL 白字）；无结果时画扭蛋机简形（圆顶+方身+圆钮三笔）。
- [ ] **Step 4:** 真机/工具验证：揭晓后「生成分享卡片」保存成功、四档卡面正确、转发封面正确。Commit `"feat(share): canvas 双路径重绘为 TCG 卡面（扇形放射线/无shadowBlur/dpr≤2）"`

### Task 17: 全量验证 + 文档刷新

**Files:** Modify: `CLAUDE.zh.md`、`docs/HANDOFF.md`

- [ ] **Step 1:** `npm test` 全绿；`grep -rn "glass" app.wxss pages/` 0 命中；`grep -rn "rollRarityWithPity" pages/ utils/` 仅剩 foodLogic 定义与测试（页面无调用）→ 删除 `rollRarityWithPity` 与其测试（或保留并标注 @deprecated——**删除**，YAGNI）。
- [ ] **Step 2: 开发者工具全流程走查清单**：四档演出各跳过/不跳过 ×1、配额耗尽打烊、跨时段恢复（改系统时间）、日历第 14 天强制（临时改 storage 注入 activeDays:13 验证后清掉）、图鉴集齐点亮与全家福、福签消耗、暗色模式全页、分享两路径、管理页 CRUD、`prefers-reduced-motion`（iOS 模拟器）。
- [ ] **Step 3: 真机验证清单**（发布前必做，结果记入 HANDOFF）：conic 摩尔纹（低端安卓）、text-stroke 糊边、暗色跟随、低端安卓揭晓帧率、七夕对照表用万年历逐年核对。
- [ ] **Step 4:** 刷新 `CLAUDE.zh.md`（玩法描述、四档概率、壳色表、REVEAL_TIMELINE 约定、新 storage key、SCHEMA_VERSION=3、FOODS_SEED_VERSION=v8）与 `docs/HANDOFF.md`（同步 + dexNo 治理规则：退役不复用/尾号追加）。**不要动英文 CLAUDE.md（hook 锁写）。**
- [ ] **Step 5: Commit** — `"docs: 刷新 CLAUDE.zh.md 与 HANDOFF（扭蛋机 v8 体系）+ 移除旧三档抽取"`

---

## Self-Review 记录

- **Spec 覆盖**：设计文档 §2 token→Task 9；§3.1 布局→T11；§3.2 状态机/跳过/打烊/reduced→T10/T12；§3.3 数值全套→T1-T5+T10；§3.4 壳色→T2/T12；§4 卡牌→T11/T12；§5 我的页→T13；§6 管理→T15;§7 canvas→T16；§8 启动/Sheet/音效震动→T10(震动)/T14；§9 架构迁移→T7/T8；§10 顺序=Phase 顺序；§11 YAGNI 无任务（正确）。音效新增 click：**T10 用既有 DING 连发替代，新 click 音延后**（设计文档允许「纯震动代替」，避免 base64 制作阻塞主线——记入 HANDOFF 待办）。
- **占位符**：SR/SSR/KOI 摇摆 keyframes 在 T12 以 R 模板+逐档参数表述（时长/平台百分比已给死），实施者无需自行设计；胶囊静态细节明确指向 final-family.html 的 .gc-* 等价移植 ×2 换算——为「移植规则+权威色表」，非 TBD。
- **类型一致**：`rollRarity4(state{ssrPity,totalDraws}, ctx{forcedRarity,festivalKoiBoost,hasTicket}, rng) → {rarity,ssrPity,usedTicket}` 在 T1/T10 一致；`calendarOnDraw → {record, forcedRarity}` T4/T10 一致；dex 条目 `{name,emoji,category,dexNo,tiers}` T8/T10/T13 一致；壳色 id 与 `CARD_PALETTES`/WXSS 类名逐字对照过。
