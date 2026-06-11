// 性能红线终检：所有 @keyframes 只允许动 transform / opacity（避免触发布局/重绘）。
// 用法：node scripts/checkKeyframes.js  （退出码 0=全过，1=有违规）
const fs = require('fs')
const path = require('path')

const FILES = ['app.wxss', 'pages/index/index.wxss', 'pages/manage/manage.wxss']
const ALLOWED = new Set(['transform', 'opacity'])

let bad = 0
for (const rel of FILES) {
  const file = path.join(__dirname, '..', rel)
  const css = fs.readFileSync(file, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '') // 去注释
  const re = /@(?:-webkit-)?keyframes\s+([\w-]+)\s*\{/g
  let m
  let count = 0
  while ((m = re.exec(css))) {
    count++
    // 花括号配对截取整个 keyframes 块
    let depth = 1, i = re.lastIndex
    while (i < css.length && depth > 0) {
      if (css[i] === '{') depth++
      else if (css[i] === '}') depth--
      i++
    }
    const block = css.slice(re.lastIndex, i - 1)
    // 提取每个帧内的声明：prop: value;
    const decls = block.match(/[\w-]+\s*:[^;{}]+/g) || []
    for (const d of decls) {
      const prop = d.split(':')[0].trim().toLowerCase()
      if (!ALLOWED.has(prop)) {
        bad++
        console.log(`VIOLATION  ${rel}  @keyframes ${m[1]}  ->  ${d.trim()}`)
      }
    }
  }
  console.log(`${rel}: ${count} keyframes scanned`)
}
console.log(bad === 0 ? 'PASS: all keyframes animate transform/opacity only' : `FAIL: ${bad} violation(s)`)
process.exit(bad === 0 ? 0 : 1)
