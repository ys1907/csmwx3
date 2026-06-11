# CLAUDE.md

本文件为 Claude Code (claude.ai/code) 在本仓库中工作时提供指引。

## 项目

「到底该吃啥」—— 一款帮情侣 / 朋友决定吃什么的原生微信小程序。基于原生微信框架
（WXML / WXSS / JavaScript）开发，无第三方依赖，无后端，零图片资源（全部 CSS 绘制）。
所有用户数据通过 `wx.setStorage` 保存在设备本地。主玩法是**吃饭扭蛋机**：转动旋钮抽
今天这一餐，四档稀有度揭晓演出 + 集齐制图鉴 + 饭运日历 + 福签。

## 命令

- **运行单元测试：** `npm test`（执行 `node --test utils/*.test.js`，需要 Node >= 18）
- **运行单个测试文件：** `node --test utils/foodLogic.test.js`
- **关键帧性能红线检查：** `node scripts/checkKeyframes.js`（解析三份 wxss，校验所有
  `@keyframes` 只动 transform/opacity）
- **开发 / 预览：** 用微信开发者工具打开仓库根目录 → 导入项目 → 填入 AppID（或用测试号）
  → 编译。也可用 DevTools CLI：`cli preview --project <仓库根>`（顺带输出包体大小）。

测试使用内置的 `node:test` 运行器，只覆盖 `utils/` 中与框架无关的逻辑 —— 页面代码
（`pages/`）依赖 `wx` / `Page` 运行时，无法做单元测试。

## 架构

核心设计原则：**纯业务逻辑与微信运行时隔离，以便单元测试。** 新增决策 / 推荐逻辑时，
请放进 `utils/foodLogic.js`（纯函数、不依赖 `wx`、接受可注入的 `rng` 以做确定性测试），
而不是写在页面里。

分层：

- **`utils/foodLogic.js`** —— 纯决策引擎，全app的核心。筛选（`filterFoods`）、加权推荐
  （`foodWeight` / `weightedPick` —— 偏好只对随机结果做*温和加权*，绝不把任何选项清零，
  另有 10% ε-greedy 探索）、**扭蛋四档体系**（`rollRarity4` 四档抽取 / `pickShellColor`
  档内壳色 / `quotaState` 时段配额 / `calendarOnDraw` 饭运日历 / `isFestival` 节日判定 /
  `evaluateTicketGrant` 福签发放 / `cardPalette` 卡面配色 —— 全部纯演出层，与选菜解耦）、
  场景/标签匹配（`matchesScene` / `availabilityLevel` / `foodHasTag`，词表已全库
  统一、按字面比较，见下文）、带回退的过滤（`filterFoodsWithFallback`，降级顺序是行为契约）、
  口味画像（`buildTasteProfile`）、可解释推荐（`buildRichReason`）、决策连胜
  （`computeStreak`）、一桌好菜组合（`buildMealCombo`）。所有随机都经由可注入的 `rng`
  参数；时间相关逻辑接受可注入的 `now`（经 `ctx.now` 或末位参数）。
- **`utils/util.js`** —— `uid`、`shuffleArray`（Fisher–Yates，可注入 rng）、`formatDate`
  （手写实现 —— `toLocaleDateString` 在部分小程序运行时不稳定）、`migrateFood`
  （把食物记录归一化为当前结构并补默认值 —— 新增菜品字段必须在这里加默认值）。
- **`utils/storage.js`** —— `safeGet` / `safeSet` 用 try/catch 包装 `wx.*StorageSync`，
  让配额超限时弹 toast 而非中断业务流程。读写存储一律走这两个函数，不要直接用
  `wx.*StorageSync`。
- **`utils/migrations.js`** —— 存储 schema 迁移框架（`SCHEMA_VERSION` + 增量 `MIGRATIONS`），
  在 `app.js#onLaunch` 同步执行、先于任何页面读存储。要改用户数据的结构 / key：bump
  `SCHEMA_VERSION` 并追加一条迁移。**当前 `SCHEMA_VERSION = 3`**（v3 = SSR 图鉴迁移为
  集齐制 tiers 结构）。
- **`data/options.js`** —— 共享常量的唯一来源：`STORAGE_KEYS`、`FOODS_SEED_VERSION`、
  `APP_VERSION`（仅作导出 payload 的格式标记 —— 绝不进 storage key）、各选项列表
  （`SCENE_OPTIONS`、`BUDGET_OPTIONS`、`TASTE_OPTIONS` 等）以及**扭蛋四档常量**
  （`RARITY_ORDER`/`RARITY_LABEL`/`RARITY_PROB`/`SHELL_COLORS`/`QUOTA_*`/`CALENDAR_*`/
  `NEWBIE_SSR_DRAW`）。两个页面都从这里 import —— 不要在页面里重复定义这些常量。
- **`data/foods.js`** —— 内置 517 条的菜品数据库（治理后的富 schema：
  `scenes`/`availability`/`mealPeriods`/`defaultPoolWeight`/`enabled`/`dexNo` 等）。
  `data/sounds.js` 存放 base64 内嵌的揭晓音效。
- **`pages/index/`** —— 核心玩法：扭蛋机（四档揭晓演出 + 配额 + 日历 + 福签）、凑一桌、
  筛选 Sheet、「我的」tab（图鉴/连胜/日历/收藏/历史/设置/规则公示）、分享卡片（canvas
  现画 TCG 卡面）。这是把 `foodLogic` 接到 UI 上的编排层。
- **`pages/manage/`** —— 增删改菜品的 CRUD 页面；通过 `foodsRev` 存储 key 与首页同步
  （无事件总线 —— 首页在 `onShow` 重读）。

## 扭蛋四档玩法（v8）

抽取与演出全部走 `foodLogic` 纯函数，页面只做接线。**概率与规则在「我的 → 概率与规则」
Sheet 全部如实公示，改机制必须同步该 Sheet 文案。**

- **四档稀有度**：`RARITY_PROB = { R: 80%, SR: 14%, SSR: 5%, KOI(锦鲤): 1% }`。
  `rollRarity4(state, ctx, rng)` 判定顺序：日历强制 > 新手第 8 抽必 SSR > KOI > SSR > SR > R，
  最后福签兜底抬档（R→SR）。SSR 有软保底（每未中 +1%，封顶 15%）+ 25 抽硬保底；
  **锦鲤恒定 1%，无任何抽取保底**（仅饭运日历第 52 天强制必出）；节日（`isFestival`：
  固定公历节 + 七夕十年对照表 + 用户纪念日两槽）锦鲤概率 ×5。KOI/SSR 出货均清零 ssrPity。
- **壳色金字塔 4-3-2-1**：`SHELL_COLORS = { R: [milk,sky,leaf,mando], SR: [pink,grape,mint],
  SSR: [ice,goldia], KOI: [blackdia] }`。`pickShellColor` 档内随机，命中上次壳色顺移一位。
- **抽取配额**：每时段 `QUOTA_PER_WINDOW = 15` 次，时段锚点 `QUOTA_ANCHORS = [3,9,15,21]`
  整点刷新（`quotaState`/`nextQuotaRefresh`）；耗尽进「打烊」态。
- **饭运日历**：每轮 52 天，累计活跃天数**断签不清零**；第 14/28 天当日首抽强制 SSR、
  第 52 天强制锦鲤并重置开新一轮（`calendarOnDraw`，同日再抽幂等）。
- **福签**：连续决策 streak 每满 7 天发一张（`evaluateTicketGrant`，同日幂等）；
  **断签清签**（不动 SSR 保底计数）；消耗时机 = 抽到 R 自动抬到 SR（`usedTicket`）。
- **集齐制图鉴**：单位 = **菜 × 稀有度**。存储结构
  `{ name, emoji, category, dexNo, tiers: { R: {date, shell}, SR: {...}, ... } }`，
  同档重复不覆盖（首得壳色有纪念性），四档集齐显示「全家福」。图鉴编号 `dexNo` 持久
  （1..517，分母 520 是品牌数字）；自建菜显示 `No.???`。

### 卡面配色单一数据源

`foodLogic.cardPalette(rarity, shell)`（`CARD_PALETTES` 10 壳全表）是 **WXSS 壳色变量
（`.shell--*` 的 `--s1/--s2/--bar1/--bar2/--art/--ray`）与 canvas 分享卡的单一数据源**。
改卡面配色：先改 `CARD_PALETTES`，再同步 `index.wxss` 的 `.shell--*` 变量块（两处色值
必须严格一致，wxss 注释有回指）。

### 揭晓时序权威表 REVEAL_TIMELINE

`pages/index/index.js` 的 `REVEAL_TIMELINE` 是四档演出时长的**唯一权威**
（cranking 800 → drop 600 → dim 300 → wobble n×550 → 档位专属插段 → burst 500；
total：R 3300 / SR 3850 / SSR 4100 / KOI 5600 ms）。WXSS 契约：演出层在
`boxPhase === 'revealing'` 时挂载（≈ cranking 结束），所以 **WXSS 各 delay 一律写成
`calc((绝对时刻 - 800ms) * var(--f, 1))`**；`--t-dim`/`--t-burst` 变量保持「绝对时刻」
语义以便与 JS 总表对账。改任何一段时长必须 JS / WXSS 两边同步。

### 稀有度/壳色两轴类约定

WXML 节点同时挂两轴类：**`.shell--{壳色}`**（10 壳，只提供颜色变量）×
**`.rarity--{档位}`**（R/SR/SSR/KOI，决定光晕/动画档位/时序变量）。新增视觉特性时先
判断属于哪根轴，不要把颜色写进 rarity 类或把档位行为写进 shell 类。

### 性能红线（WXSS 演出层）

1. **所有 `@keyframes` 只动 transform/opacity**（`scripts/checkKeyframes.js` 把关）；
2. idle 态同屏 `infinite` 动画 ≤ 3 组，revealed 态 `infinite` = 0（流光扫 2 次 forwards 定格）；
3. conic-gradient 前必须有降级 `background` 底色（低端机不支持时不露底）；
4. 功能性全屏层四边用 `top/right/bottom/left` 长写，不用 `inset`（低版本 WebView 兼容）。

另：新增演出子元素必须同时登记 `.rm` 块与 `@media (prefers-reduced-motion: reduce)`
镜像块，改一处必同步另一处（手动开关与系统开关是两条独立通路）。

## 数据 / 存储约定

- 存储键**稳定且不带版本号**（`wtec_foods`、`wtec_history` 等），`APP_VERSION` 绝不出现在
  key 里。存在两个正交的版本闸门：`FOODS_SEED_VERSION`（**当前 `v8`** = 全量分配持久
  dexNo；bump → 下次启动从 `data/foods.js` 重播种菜品库，经 `mergeSeedWithLocal` 保留
  用户自建菜）与 `utils/migrations.js` 的 `SCHEMA_VERSION`（**当前 `3`**；bump +
  加迁移 → 原地迁移用户数据）。每条加载的菜品都会过一遍 `migrateFood`。
- `STORAGE_KEYS` 全清单（v8 新增项已注明）：`foods` / `history` / `favorites` / `pkData` /
  `localVersion` / `foodsRev` / `cooldownFamilyPicks` / `ssrPity` / `ssrCollection`（图鉴，
  现为集齐制结构）/ `schemaVersion`，以及 v8 新增：**`drawQuota`**（`{windowStart, used}`）、
  **`fortuneCalendar`**（`{activeDays, lastDay, claimed, cycle}`）、**`fortuneTicket`**
  （持有福签数）、**`ticketGrantDay`**（发放日幂等 key）、**`settings`**
  （`{fastReveal, reduceMotion, anniversaries}`）、**`totalDraws`**（终生抽数，新手第 8 抽
  判定）、**`lastShell`**（档内壳色防重复）。
- 完整菜品集与筛选缓存保存在**页面实例属性**（`this._foods` 等）上，而非 `data` 里，以避免
  每次 `setData` 都把大数组跨渲染层序列化。菜品库读写一律走 `utils/foodRepo.js`。
- 加权推荐用的用户偏好在 `index.js#buildPrefs()` 里实时由收藏 + 历史推导
  （`favoriteSet`、`tasteCounts`、会话内的 `rejectedSet`），再喂给 `foodLogic`。

## 词表统一

全库单一词表：UI 选项、菜品 `scenes`/`tags`、`availability` 的 key 用同一套措辞
（外卖/堂食/自己做/公司食堂；肉/素/脆/热）。归一发生在两处：`scripts/normalizeVocab.js`
一次性落盘 + `utils/util.js#migrateFood` 在数据入口兜底（旧版导出备份再导入也会被归一，
且保证 `scenes` 非空——它是场景匹配的唯一权威）。引擎层（`matchesScene`/`foodHasTag`）
按字面比较，没有别名桥。新增词表取值时同步三处：选项数组、数据本身、（如出现新旧措辞）
`migrateFood` 的 `LEGACY_SCENE_MAP`/`LEGACY_TAG_MAP`。
