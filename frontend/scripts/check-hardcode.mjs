#!/usr/bin/env node
/**
 * Web 组件层硬编码拦截（docs/23 第 7 节）。
 *
 * 规则：除令牌文件外，组件 / 逻辑代码里不得出现裸 hex 或 rgba()。
 * 令牌文件（styles.scss）与图表调色板（mindmap/render.ts，写进 canvas 主题）例外，
 * 新增例外必须在本脚本 ALLOW 里登记，避免悄悄扩散。
 *
 * 用法：node scripts/check-hardcode.mjs
 */
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { dirname, join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const src = resolve(here, '../src')

const ALLOW = new Set([
  'styles.scss', // 令牌唯一来源
  'mindmap/render.ts', // markmap 主题需要具体色值，不是 CSS 变量
  'features/annotation/annotation-model.ts', // 批注墨色是要写入 payload 的用户数据，不能用主题变量
  'features/exam/calc.ts', // 导出的练习纸是要落盘的图片：纸面固定亮色，不能跟明暗主题走
])

const EXT = new Set(['.ts', '.tsx', '.scss'])
const HARDCODE = /#[0-9a-fA-F]{3,8}\b|rgba?\s*\(/g

function walk(dir, out = []) {
  for (const name of readdirSync(dir)) {
    const full = join(dir, name)
    if (statSync(full).isDirectory()) {
      walk(full, out)
    } else if (EXT.has(name.slice(name.lastIndexOf('.')))) {
      out.push(full)
    }
  }
  return out
}

const isComment = (line) => /^\s*(\/\/|\*|\/\*|<!--)/.test(line)

let failed = 0
for (const file of walk(src)) {
  const rel = relative(src, file).replace(/\\/g, '/')
  if (ALLOW.has(rel)) continue
  const lines = readFileSync(file, 'utf8').split(/\r?\n/)
  lines.forEach((line, i) => {
    if (isComment(line)) return
    const hits = line.match(HARDCODE)
    if (!hits) return
    failed += 1
    console.error(`${rel}:${i + 1}  硬编码 ${hits.join(', ')}：${line.trim()}`)
  })
}

if (failed) {
  console.error(`\n发现 ${failed} 处组件层硬编码颜色。请改用 CSS 变量（--text / --bg / --border / --primary / --error …）。`)
  process.exit(1)
}
console.log('Web 硬编码检查通过：组件层无裸 hex / rgba。')
