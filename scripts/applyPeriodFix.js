// applyPeriodFix.js — 时段标注审查修正（配合菜单瘦身后的时段平衡）
// ① 补加餐池（下午 2-5 点仅 7 道太小）：补 10 道下午茶轻食小点
// ② 早餐去重口：螺蛳粉/酸辣粉/烤冷面 移出早餐（胡辣汤/重庆小面/红油抄手是地道早餐，保留）
// ③ 夜宵补漏：纸上烤鱼/干锅牛蛙/东北铁锅炖/肉蟹煲 补夜宵
// 运行：node scripts/applyPeriodFix.js（带名单核对，拼错则抛错不写）
const fs = require('fs')
const path = require('path')
const foods = require('../data/foods.js')
const allNames = new Set(foods.map(f => f.name))

const ADD_SNACK = ['吐司', '蔬菜沙拉', '鸡胸肉沙拉', '燕麦碗', '煎饼果子', '豆腐脑', '钵钵鸡', '生煎包', '小笼包', '烧麦']
const RM_BREAKFAST = ['螺蛳粉', '酸辣粉', '烤冷面']
const ADD_NIGHT = ['纸上烤鱼', '干锅牛蛙', '东北铁锅炖', '肉蟹煲']

// 核对名单都在库
const miss = [...ADD_SNACK, ...RM_BREAKFAST, ...ADD_NIGHT].filter(n => !allNames.has(n))
if (miss.length) throw new Error('名单拼错/不在库: ' + miss.join('、'))

let c1 = 0, c2 = 0, c3 = 0
foods.forEach(f => {
  const mp = f.mealPeriods || []
  if (ADD_SNACK.includes(f.name) && !mp.includes('加餐')) { f.mealPeriods = [...mp, '加餐']; c1++ }
  if (RM_BREAKFAST.includes(f.name) && mp.includes('早餐')) { f.mealPeriods = mp.filter(p => p !== '早餐'); c2++ }
  if (ADD_NIGHT.includes(f.name) && !mp.includes('夜宵')) { f.mealPeriods = [...mp, '夜宵']; c3++ }
})
console.log(`补加餐 +${c1}  早餐去重口 -${c2}  补夜宵 +${c3}`)

const pool = foods.filter(f => f.enabled !== false && f.canBeMeal !== false)
;['早餐', '午餐', '晚餐', '夜宵', '加餐'].forEach(p =>
  console.log(`  ${p}: ${pool.filter(f => (f.mealPeriods || []).includes(p)).length}`))

fs.writeFileSync(path.join(__dirname, '../data/foods.js'), 'module.exports = ' + JSON.stringify(foods, null, 2) + '\n', 'utf8')
console.log('✅ 已写回 data/foods.js')
