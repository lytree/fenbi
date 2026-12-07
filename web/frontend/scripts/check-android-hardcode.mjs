#!/usr/bin/env node
/**
 * Android 端颜色硬编码拦截（docs/23 第 7 节）。
 *
 * 检查 res/layout 下的 XML 与 java 下的 Kotlin 文件里是否出现裸 `#RRGGBB`。
 * 注释行、令牌文件与独立登录页（LanEditorServer 里那段手写 HTML）例外。
 *
 * 用法：node scripts/check-android-hardcode.mjs
 */
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { dirname, join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const repo = resolve(here, '../../..')
const layoutDir = resolve(repo, 'app/src/main/res/layout')
const javaDir = resolve(repo, 'app/src/main/java')

const ALLOW_FILES = new Set([
  // 独立登录页：不经过 WebView 主题，刻意内联一套最小样式
  'app/src/main/java/com/lytree/qbank/ui/laneditor/LanEditorServer.kt',
])

const HARDCODE = /#[0-9a-fA-F]{6,8}\b/g

function walk(dir, ext, out = []) {
  for (const name of readdirSync(dir)) {
    const full = join(dir, name)
    if (statSync(full).isDirectory()) walk(full, ext, out)
    else if (name.endsWith(ext)) out.push(full)
  }
  return out
}

const files = [
  ...walk(layoutDir, '.xml'),
  ...walk(javaDir, '.kt'),
]

/** 把注释替换成等长空白（保留换行），行号不变，注释里的色值不误报。 */
function stripComments(text, xml) {
  let out = text
  if (xml) {
    out = out.replace(/<!--[\s\S]*?-->/g, (m) => m.replace(/[^\n]/g, ' '))
  }
  out = out.replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, ' '))
  out = out.replace(/^\s*\/\/.*$/gm, (m) => m.replace(/[^\n]/g, ' '))
  return out
}

let failed = 0
for (const file of files) {
  const rel = relative(repo, file).replace(/\\/g, '/')
  if (ALLOW_FILES.has(rel)) continue
  const xml = file.endsWith('.xml')
  const lines = stripComments(readFileSync(file, 'utf8'), xml).split(/\r?\n/)
  lines.forEach((line, i) => {
    const hits = line.match(HARDCODE)
    if (!hits) return
    failed += 1
    console.error(`${rel}:${i + 1}  硬编码 ${hits.join(', ')}：${line.trim()}`)
  })
}

if (failed) {
  console.error(`\n发现 ${failed} 处 Android 硬编码颜色。请改用 @color/fb_* 或 colors.xml 里的语义色。`)
  process.exit(1)
}
console.log('Android 硬编码检查通过：布局与 Kotlin 无裸 hex 颜色。')
