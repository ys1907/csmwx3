# 设计文档 R2：体验修复 + 扭蛋机物理重做

> 日期：2026-06-11 ｜ 状态：设计已获用户逐项确认，待 writing-plans
> 基线：feat/dopamine-gashapon（R1 全部 17+1 任务已完成并通过终审，未合 main）
> 视觉权威稿：`.superpowers/brainstorm/2366-1781184051/content/machine-v13b.html`（机器最终版）、`machine-v5.html`（棘轮参数原始稿）
> UX 体检完整报告：`C:\Users\89429\AppData\Local\Temp\claude\...\tasks\wqvjox7ab.output`（六视角，全部 file:line 级根因——实施前若已失效可重跑体检）

## 0. 缘起

用户实测 R1 后反馈 7 条（蛋不从机器出/机器丑/点击跳动/开蛋丑/红点恒亮/确认无反馈/早上不出早餐）+ 要求全面体检找同类。六 agent 体检确认全部根因并新增 20+ 发现。本轮设计经 13 版 mockup 迭代，机器规格以 **v13b 封版**（用户原话：回归 v3 颜值 + 保留真物理；v8-v12 的 3D/50球/投蛋洞方向被否决，教训：宁简洁可爱不复杂花哨）。

## A. 已锁定产品决策（用户拍板）

1. **分享得抽数**：`button open-type="share"` 拉起转发面板即发奖（微信无分享成功回调，此为业界通行做法）。**+3 抽/次，每配额时段最多奖励 2 次（+6 上限），奖励不跨时段**（随时段刷新清零）。存储 `wtec_share_bonus = { windowStart, grants }`；`quotaState` 扩展：`remaining = QUOTA_PER_WINDOW + grants*3 - used`。入口：揭晓卡分享区 + 打烊态「分享给 TA · 立得 3 次」按钮。
2. **图鉴只显 SSR+**：R/SR 照常入库（addToDex 逻辑不动，将来可开全图鉴），渲染层只显示 `tiers` 含 SSR/KOI 的条目；分册进度 lit、里程碑称号全部按 SSR+ 点亮数计；空态文案「抽到 SSR 就会点亮图鉴 ✨」。
3. **补 3 道菜凑整 520**：新增 3 道国民级菜品（dexNo 518/519/520），`foods.integrity.test.js` 锁死 `length===520 && maxDexNo===520`，「No.x / 520」从此名实相符。
4. **凑一桌彻底下线**：删除 Sheet WXML、buildCombo/closeCombo/comboClosing/showCombo 等 JS 与 data、相关 WXSS；`foodLogic.buildMealCombo` 纯函数及其测试保留；代码处留一行「凑一桌已下线」注释。
5. **时段菜品匹配**（早上必须出早餐的体验）：见 B16。
6. **演出可跳过/盖章确认/打烊反馈**等沿 R1 既定 + 本轮 B 清单强化。

## B. UX 修复清单（体检产出，实施时逐条对照；file:line 见体检报告）

**布局与演出连续性（用户抱怨 ①③④ 根因）**
1. 零跳动：`quota-chip`/`cta-draw` 改常驻挂载 + `.ph-hide { visibility:hidden; pointer-events:none }` 占位；机器 wx:if 加上 `revealing`（全程在场，被 dim-layer 自然压暗）；`onRetry` 单帧 revealed→cranking（onTapBox 加 fromRetry 参数，去中间 idle 帧）；机身 float 与 shake 分两层（`.machine-inner` 包 dome+body，float 在内层、shake 在外层）。
2. 出蛋动线：点击时 `createSelectorQuery().select('.machine-slot').boundingClientRect` 算出蛋口相对演出锚点偏移，注入 `--slot-dx/--slot-dy`；掉落 keyframes 0% 改为从出蛋口起步：eject 200ms（蛋在口冒头微坠）+ roll 400ms（滚到台前放大 + squash 落地帧），合计顶替原 drop 600ms。
3. 开蛋重做（蛋分开、卡片由小变大）：删 `.burst-half` 节点；用胶囊自己的 `cap-top/cap-bot` 沿中缝上下对称分开（450ms split：上壳 -70rpx rotate-6°、下壳 +50rpx rotate4°，分开后悬停渐隐不飞走）；`cap-seam/cap-latch` 在 split 起点 80ms 内先隐；`.reveal-capsule` 去掉 overflow:hidden；演出层与揭晓卡统一锚点（均改 stage 内 absolute 同心）；dishPop 改 `scale 0.2→1.06→1`，时序衔接在半壳分开的空隙中。
4. 双时钟对齐：`_revealTimer` 改在 `setData({boxPhase:'revealing'}, callback)` 回调里起 `(total − cranking) × factor`，消除低端机渲染延迟掐尾。
5. 跳过提示：dim-layer 上加「轻触跳过」文字，`animation-delay: calc(600ms × var(--f))` 淡入（与 SKIP_LOCK_MS 对齐）；锁定期内点击给一次 `vibrate('light')`。
6. 暗色修复：`.dark .dim-layer` 加深（与暗色页底拉开）；`intro-capsule` 写死的 `#fff` 改 `var(--shell-white)`；`.dark` 下 machine-closed 反差核查。

**反馈体系（抱怨 ⑥ + 同类）**
7. 「就吃这个」盖章态：`_eatLogged` 升格 `data.eatConfirmed`；卡上「今日已定 ✓」红圈章旋转 -12° 盖下（scale 1.6→1，0.3s）+ `vibrate('medium')`；按钮变「✓ 就吃这个啦」描边态、重复点击 return；「再扭一颗」确认后弱化；福签提示改延后 600ms 的独立浮条（不再与确认 toast 互吞）；onRetry/applyFilterChange 重置 eatConfirmed。
8. 打烊/配额尽点击：`denyShake` 摇头动画（translateX ±10rpx 0.3s）+ toast「蛋仓补货中，{{quotaRefreshText}} 见」。
9. 收藏：favPop 弹跳（scale 1→1.45→1）+ `vibrate('light')` + 实心态底色反转（红底白心）+ hover。
10. 生成分享卡：`wx.showLoading('生成卡片中')`，`releaseShareCanvas` 里 hideLoading（仅手动按钮路径，系统转发路径不加）。
11. 按压态系统性补齐：app.wxss 加 `.btn-pop-hover { transform:translate(4rpx,4rpx); box-shadow:2rpx 2rpx 0 var(--ink) }`；「扭一颗/就吃这个/应用筛选」等挂之；行类元素（filter-row/picker-item/toggle-row/book-chip/mini-card/tab/gear）统一挂 `opacity-60`。注意：小程序 view 不响应 `:active`，hover-class 是唯一通道。
12. tabbar 药丸：改常驻同节点 `tab-pill {.tab-pill-on}` + transition 上色，去 wx:if 互换的几何跳变。
13. Sheet 关闭动画：抽 `closeSheet(flagKey, closingKey)` helper，五个 Sheet 复用 combo 的 `.out` 反向动画 220ms 再卸载。

**状态与文案（抱怨 ⑤ + 同类）**
14. 红点修复：`hasActiveFilters` 只统计偏离默认项（默认开启的 excludeRecent 不计）；`filterSummary` 上屏——topbar 下加可点的 filter-chip（点开筛选 Sheet，带 ✕ 一键重置）。
15. ⚙ 字符换 CSS 滑杆图标 `.icon-filter`（三横杆带圆钮，语义=筛选，跨端一致）。
16. **时段系统**（抱怨 ⑦）：① 机器上方加时段 chip「☀️ 早餐时间」可点弹 Sheet 切换（早餐/午餐/下午茶/晚餐/夜宵/不限），选中存 page data 覆盖 `inferMealPeriod`（缓存键已含 m 字段天然兼容）；② 边界联合池：10:00-11:00 早餐∪午餐、14:00-17:00 加餐∪晚餐（`filterFoods` 的 mealPeriod 改支持数组 some 命中 + foodLogic 测试）；③ 加餐时段默认 `requireMeal:false`（现加餐池仅 14 道馒头包子）；④ `filterFoodsWithFallback` 返回 `{ list, relaxedPeriod }`，放宽时揭晓卡显示小字「早餐选项不足，已放宽」；⑤ 配额文案「本时段」→「本轮」（与餐段「时段」解耦）。
17. 文案修：补货跨天显示「明早 3:00 补货」；空池 toast「没有符合条件的菜，去筛选里放宽看看」；**分享卡假二维码删除**（占位圆+「扫码一起决定」→「微信搜『到底该吃啥』」）。
18. 卡面细节：card-reason 两行钳制（-webkit-line-clamp:2 + min-height）+ chips nowrap（防按钮漂移）；card-no 20rpx + text-shadow；card-foot 字号提到 var(--text-xs)。
19. 我的页：空态改虚线占位框居中；switchTab 回 home 时 `wx.pageScrollTo(0)`（或 mine 改内部 scroll-view 保位）；图鉴只显 SSR+（见 A2）。

## C. 扭蛋机 v13b 最终规格（rpx = mockup px × 2）

**结构与视觉**
- 玻璃罩 400×244rpx：`rgba(255,255,255,0.40)` 底 + 左上实心高光斑（30%×16% 椭圆 rotate-22°）+ 150° 斜向渐变反光 + 右下冷色椭圆反光；圆角 192rpx 192rpx 16rpx 16rpx
- 颈圈 428×26rpx：黄底（#FFC83D）墨边 + 左侧高光，衔接罩与机身
- 机身 460×344rpx：红渐变 `linear-gradient(180deg,#FF7A6E,#FF5A4E 70%,#E84A3F)` + 左上椭圆高光 + 墨色底座脚（::before，左右内缩 28rpx、高 32rpx）；硬投影沿用贴纸语言
- 贴纸「今日饭运」rotate(-3deg) 蛋壳白墨边药丸，带 2rpx 投影
- 旋钮 112rpx 白底（radial 高光）+ 红色竖槽（14rpx 宽墨边）；视觉 ≥88rpx、热区 ≥140rpx
- 出蛋口 172×92rpx：#1C1820 深底 + inset 上阴影 0.7 + 半透明翻盖（::after 上半部白渐变 + 细白边）
- **几何不相交约束（验收项）**：机身内自上而下 贴纸→旋钮→出蛋口 三段任意两者间距 ≥24rpx
- 仓内球 7 颗 92rpx：与揭晓胶囊**同源结构同壳色变量**（cap-top 用 var(--s1/s2/s3) 球面渐变、白底、细缝、高光斑、卡扣），KOI blackdia 永不入仓；**idle 态球静止**（删原 capTumble infinite；idle infinite 只剩 machineFloat + knobBreath 2 组）

**拧法（两把棘轮，总时长 ~1.36s）**
- 蓄力：拨杆 -10°（~90ms）
- 第一把：4 次棘轮咔哒至 180°（每咔哒 +45° 进、4° 回弹，~60ms/步），每咔哒 `vibrate('light')`
- 换手停顿 160ms
- 第二把：4 咔哒至 360°，末尾 +6° 过冲回正
- ⚠️ cranking 段从 800ms 加长到 ~1400ms：REVEAL_TIMELINE 四档 total 相应重排（cranking 1400 + eject/roll 600 + dim 300 + wobble 不变 + burst 500），实施计划里给出新表并同步 WXSS delay 契约（绝对 −1400）

**搅动物理（与拧动同步的两段脉冲）**
- 模拟参数：重力 620、球-球弹性 0.75、侧壁反弹 0.55、地面反弹 0.32、阻尼 0.995/0.998、迭代松弛 2 轮、罩顶圆弧约束（R≈186rpx 随高度）
- 脉冲：第一把窗口 0-540ms ×1.0、换手歇 180ms、第二把 720-1320ms ×**1.25**；冲量=近地球以 0.18/帧概率获得（水平 ±420×p、垂直 -(280~580)×p）
- **实现**：JS 预计算整段轨迹（7 球 × ~1.4s × 60fps，<2ms），降采样为每球 12-15 个关键帧，用 `this.animate()` 一次性交合成器播放（零逐帧 setData）；落定姿态以 transform 静置保留
- 降级：`wx.getDeviceBenchmarkInfo` 低端档或 reduceMotion 开 → 跳过物理，机身 shake 0.8s 简化版
- 出蛋：拧到底（~1380ms）出蛋口弹出**同尺寸同结构**蛋（chute 弹跳 450ms，cubic-bezier(0.5,0,0.6,1.2)），壳色 = rollRarity4 结果（与仓内消失与否解耦——障眼法，仓内球仅作氛围不减员，此为 v13 简化共识）；随后接 B2 的 roll-to-center 放大进入既有揭晓流程

## D. 实施提示

- 顺序建议：纯逻辑（quotaState 扩展/分享奖励/时段数组/relaxedPeriod，全部 TDD）→ 数据（补 3 菜 v9 种子）→ 演出重构（B1-B6 + C，同一组文件一次改）→ 反馈/文案批（B7-B19）→ 凑一桌下线 → 体检回归 + 文档刷新
- R1 的工程红线全部继续有效（keyframes 只动 transform/opacity、conic 降级、setData 预算、hover-class 等）；`this.animate()` 是新引入的 API，基础库 2.9.0+，project.config libVersion 3.3.0 满足
- REVEAL_TIMELINE 重排后：JS/WXSS/震动三方对账是重点验收项（参照 R1 T12 审查方法）
- 体检报告中未列入本清单的 minors（暗色专项过审等）放进实施计划的最后验证任务

## E. 明确不做

3D 纵深球堆、50 颗球、投蛋洞吞球、仓存数字显示、搅动换位/减员（v8-v12 探索已被用户否决——保留代码考古价值仅此一句）；凑一桌复活；新增音频文件。
