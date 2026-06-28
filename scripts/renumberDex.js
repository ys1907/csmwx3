// renumberDex.js — 配合 v9 菜单瘦身 + 全新版本：把图鉴编号 dexNo 重排成连续 1~137。
// 背景：删 174 道后旧编号散落（4~517、92 断点），且分母 520 已改 137（用户拍板）。
// 因「全新版本」已清空收集，重编号无老用户包袱（推翻 HANDOFF 旧规则「退役不复用」）。
// 口径：可集菜 = 可抽主结果菜（enabled!==false && canBeMeal!==false）= 137 道。
//   - 可集菜：按图鉴分册顺序（= CATEGORY_OPTIONS）、册内按原 dexNo 升序，连续编 1..137。
//   - 出池菜 / 配菜 / 汤品(canBeMeal=false)：dexNo=null（不入图鉴，不显示编号）。
// 运行：node scripts/renumberDex.js（带连续性校验，不连续/数目不符则抛错不写）。
const fs = require('fs')
const path = require('path')
const foods = require('../data/foods.js')

// 与 data/options.js 的 CATEGORY_OPTIONS 一致（图鉴分册显示顺序）
const CATEGORY_ORDER = ['家常菜', '小吃点心', '日韩料理', '汤粥炖品', '火锅冒菜', '烧烤', '甜品饮品', '西式简餐', '轻食', '配菜', '面食粉类', '饭类套餐']
const isDexable = f => f.enabled !== false && f.canBeMeal !== false

const pool = foods.filter(isDexable)
console.log('可集菜（图鉴全集）:', pool.length)

let counter = 0
const newNo = new Map()
CATEGORY_ORDER.forEach(cat => {
  pool.filter(f => f.category === cat)
    .sort((a, b) => (a.dexNo || 1e9) - (b.dexNo || 1e9))
    .forEach(f => { counter++; newNo.set(f.name, counter) })
})
// 兜底：CATEGORY_ORDER 之外的分类（防遗漏）
pool.forEach(f => { if (!newNo.has(f.name)) { counter++; newNo.set(f.name, counter) } })
if (counter !== pool.length) throw new Error(`编号数 ${counter} ≠ 可集菜数 ${pool.length}`)

let renum = 0, nulled = 0
foods.forEach(f => {
  if (isDexable(f)) { f.dexNo = newNo.get(f.name); renum++ }
  else { if (f.dexNo !== null) nulled++; f.dexNo = null }
})
console.log('重新编号:', renum, ' 清空编号(出池/配菜):', nulled)

// 校验：可集菜 dexNo 必须 1..N 连续无重
const nos = foods.filter(isDexable).map(f => f.dexNo).sort((a, b) => a - b)
for (let i = 0; i < nos.length; i++) if (nos[i] !== i + 1) throw new Error(`编号不连续：位置 ${i} 是 ${nos[i]}`)
console.log(`校验：1~${nos.length} 连续无重 ✓`)

const out = 'module.exports = ' + JSON.stringify(foods, null, 2) + '\n'
fs.writeFileSync(path.join(__dirname, '../data/foods.js'), out, 'utf8')
console.log('✅ 已写回 data/foods.js')
