#!/usr/bin/env node
/**
 * 令牌映射校验：保证 Web 的颜色令牌与 Android 同源。
 *
 * 规则来源：docs/23-令牌映射与统一方案.md 第 3 节。
 * 上述文档改目标值时必须同步改本脚本，否则会失败——这是有意的。
 *
 * 用法：node scripts/check-tokens.mjs
 * 退出码：0 一致；1 有不一致
 */
import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const androidColors = resolve(here, '../../../app/src/main/res/values/colors.xml')
const webStyles = resolve(here, '../src/styles.scss')

const norm = (v) => String(v).trim().toLowerCase()

function readAndroidTokens() {
  const xml = readFileSync(androidColors, 'utf8')
  const tokens = {}
  for (const m of xml.matchAll(/<color\s+name="([^"]+)"\s*>\s*([^<]+?)\s*<\/color>/g)) {
    tokens[m[1]] = norm(m[2])
  }
  return tokens
}

function readScss() {
  const scss = readFileSync(webStyles, 'utf8')
  const vars = {}
  for (const m of scss.matchAll(/^\$([\w-]+):\s*([^;]+);/gm)) vars[m[1]] = norm(m[2])

  const [lightPart, darkPart = ''] = scss.split(':root[data-theme="dark"]')
  const collect = (part) => {
    const map = {}
    for (const m of part.matchAll(/--([\w-]+):\s*([^;]+);/g)) map[m[1]] = norm(m[2])
    return map
  }
  // 亮色块里的 --x: #{$y}; 需要回查 $y
  const resolveLight = (value) => {
    const m = String(value).match(/^#\{\$([\w-]+)\}$/)
    return m ? vars[m[1]] : value
  }
  const light = collect(lightPart)
  for (const k of Object.keys(light)) light[k] = resolveLight(light[k])

  return { vars, light, dark: collect(darkPart), scss }
}

/** 判分 / 品牌语义色：Android 名 → Web SCSS 变量名 */
const SEMANTIC_PAIRS = [
  ['fb_primary', '$primary', '主色·填充'],
  ['fb_primary_deep', '$primary-active', '主色·按下'],
  ['fb_success', '$success', '对'],
  ['fb_warning', '$warning', '部分分'],
  ['fb_danger', '$error', '错'],
]

/** 亮色底面 / 中性：Android 名 → Web 自定义属性名 */
const LIGHT_SURFACE_PAIRS = [
  ['fb_page_bg', 'bg-layout', '页面底'],
  ['fb_card_bg', 'bg-container', '卡面'],
  ['fb_sheet_bg', 'bg-elevated', '浮层'],
  ['fb_fill', 'bg-sunken', '内衬'],
  ['fb_border', 'border', '描边'],
  ['fb_divider', 'border-secondary', '分割线'],
]

/** 夜间底面 / 中性：Android 名 → Web 自定义属性名 */
const DARK_SURFACE_PAIRS = [
  ['fb_night_bg', 'bg-layout', '夜间页面底'],
  ['fb_night_card', 'bg-container', '夜间卡面'],
  ['fb_night_panel_bg', 'bg-elevated', '夜间浮层'],
  ['fb_night_note_bg', 'bg-sunken', '夜间内衬'],
  ['fb_night_divider', 'border', '夜间描边'],
  ['fb_night_question_divider', 'border-secondary', '夜间分割线'],
]

/** Web 亮/暗两块都必须存在的题面与状态令牌 */
const REQUIRED_CUSTOM = [
  'tag-bg', 'tag-text',
  'circle-stroke', 'circle-text', 'circle-fill', 'circle-on',
  'circle-crossed-fill', 'circle-crossed-text',
  'material-bg', 'material-panel',
  'tree-rail', 'tree-node-fill',
  'table-header-bg', 'table-line',
  'marked', 'favorite',
  'chart-1', 'chart-2', 'chart-3', 'chart-4', 'chart-5',
]

/** 文字层级：只管语义名存在与可读性，数值允许平台实现不同 */
const TEXT_LEVELS = [
  ['fb_text_title', 'text', '文字一级'],
  ['fb_text_secondary', 'text-secondary', '文字二级'],
  ['fb_text_tertiary', 'text-tertiary', '文字三级'],
  ['fb_text_meta', 'text-meta', '文字四级（元信息 / 提示）'],
  ['fb_text_placeholder', 'text-placeholder', '文字装饰（占位）'],
]

/** 这两级在 App 与 Web 必须完全同值 */
const TEXT_EXACT = [
  ['fb_text_meta', 'text-meta', '文字四级'],
  ['fb_text_placeholder', 'text-placeholder', '文字装饰'],
]

function parseHex(hex) {
  const v = hex.replace('#', '')
  if (v.length === 3) return v.split('').map((c) => parseInt(c + c, 16))
  if (v.length === 6) return [0, 2, 4].map((i) => parseInt(v.slice(i, i + 2), 16))
  return null
}

function luminance([r, g, b]) {
  const f = (c) => {
    const s = c / 255
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4
  }
  return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b)
}

function contrast(a, b) {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x)
  return (hi + 0.05) / (lo + 0.05)
}

const android = readAndroidTokens()
const web = readScss()
const failures = []

for (const [androidName, webName, label] of SEMANTIC_PAIRS) {
  const a = android[androidName]
  const w = web.vars[webName.slice(1)]
  if (!a) { failures.push(`Android 缺少 ${androidName}（${label}）`); continue }
  if (!w) { failures.push(`Web 缺少 ${webName}（${label}）`); continue }
  if (norm(a) !== norm(w)) failures.push(`${label} 不一致：${androidName}=${a} ≠ ${webName}=${w}`)
}

for (const [androidName, webName, label] of LIGHT_SURFACE_PAIRS) {
  const a = android[androidName]
  const w = web.light[webName]
  if (!a) { failures.push(`Android 缺少 ${androidName}（${label}）`); continue }
  if (!w) { failures.push(`Web 亮色缺少 --${webName}（${label}）`); continue }
  if (norm(a) !== norm(w)) failures.push(`${label} 不一致：${androidName}=${a} ≠ --${webName}=${w}`)
}

for (const [androidName, webName, label] of DARK_SURFACE_PAIRS) {
  const a = android[androidName]
  const w = web.dark[webName]
  if (!a) { failures.push(`Android 缺少 ${androidName}（${label}）`); continue }
  if (!w) { failures.push(`Web 暗色缺少 --${webName}（${label}）`); continue }
  if (norm(a) !== norm(w)) failures.push(`${label} 不一致：${androidName}=${a} ≠ --${webName}=${w}`)
}

for (const [androidName, webName, label] of TEXT_LEVELS) {
  if (!android[androidName]) failures.push(`Android 缺少 ${androidName}（${label}）`)
  if (!web.light[webName]) failures.push(`Web 亮色缺少 --${webName}（${label}）`)
  if (!web.dark[webName]) failures.push(`Web 暗色缺少 --${webName}（${label}）`)
}

for (const [androidName, webName, label] of TEXT_EXACT) {
  const a = android[androidName]
  const w = web.vars[webName]
  if (a && w && norm(a) !== norm(w)) failures.push(`${label} 不一致：${androidName}=${a} ≠ $${webName}=${w}`)
}

/* 提示可读性：四级文字在卡面上的对比度必须 ≥ 4.5:1 */
for (const [mode, map] of [['亮色', web.light], ['暗色', web.dark]]) {
  const fg = parseHex(map['text-meta'])
  const bg = parseHex(map['bg-container'])
  if (fg && bg) {
    const ratio = contrast(fg, bg)
    if (ratio < 4.5) failures.push(`${mode} --text-meta 对比度 ${ratio.toFixed(2)}:1 < 4.5:1`)
  }
}

for (const name of REQUIRED_CUSTOM) {
  const total = (web.scss.match(new RegExp(`--${name}:`, 'g')) || []).length
  if (total < 2) failures.push(`--${name} 未在亮/暗两块同时定义（当前 ${total} 处）`)
}

if (!/--primary:\s*#b39dff/.test(web.scss)) {
  failures.push('暗色 --primary 应为 #b39dff（对齐 fb_night_tag_text）')
}

if (failures.length) {
  console.error('令牌校验失败：')
  for (const f of failures) console.error(`  · ${f}`)
  process.exit(1)
}

const total = SEMANTIC_PAIRS.length + LIGHT_SURFACE_PAIRS.length + DARK_SURFACE_PAIRS.length
console.log(
  `令牌校验通过：${total} 组色彩与 Android 一致，${TEXT_LEVELS.length} 级文字语义齐备，` +
    `${REQUIRED_CUSTOM.length} 个组件令牌亮/暗齐备，四级文字对比度达标。`,
)
