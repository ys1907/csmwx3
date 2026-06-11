// 一次性为 data/foods.js 全量条目分配持久图鉴编号 dexNo（1..N，按当前数组顺序）。
// 治理规则：删菜编号退役不复用；新菜在当前最大号之后追加；分母 520 为品牌数字写死在 UI。
// 幂等：已有 dexNo 的条目跳过，只补空缺。
// 运行：node scripts/assignDexNo.js（用 PowerShell 确保写盘落到磁盘，不落 overlay）
const fs = require('fs')
const path = require('path')

const FOODS_PATH = path.join(__dirname, '..', 'data', 'foods.js')
const foods = require(FOODS_PATH)

let maxNo = 0
for (const f of foods) if (typeof f.dexNo === 'number' && f.dexNo > maxNo) maxNo = f.dexNo

const out = foods.map(f => (typeof f.dexNo === 'number' ? f : { ...f, dexNo: ++maxNo }))

const body = 'module.exports = ' + JSON.stringify(out, null, 2) + '\n'
fs.writeFileSync(FOODS_PATH, body, 'utf8')
console.log(`assigned dexNo to ${out.length} foods, max=${maxNo}`)
