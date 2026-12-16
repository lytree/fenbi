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
const androidColors = resolve(here, '../../app/src/main/res/values/colors.xml')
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

/**
 * 判分语义色：跨端同一份作答记录，答卷上「对 / 部分分 / 错」不能变色，必须同值。
 * 品牌色不在此列——Web 按《雾白紫 V2》换成烟霞紫，属于有意差异（见 INTENTIONAL）。
 */
const SEMANTIC_PAIRS = [
  ['fb_success', '$success', '对'],
  ['fb_warning', '$warning', '部分分'],
  ['fb_danger', '$error', '错'],
]

/**
 * 有意差异：Web 品牌 / 底面按设计文档重做，不动 Android。
 * 这里把「哪一边是什么值」写清楚，脚本只做存在性检查，不做强一致。
 */
const INTENTIONAL = [
  ['fb_primary', '$primary', '品牌主色：App 与 Web 统一为冷暮紫 #5d4f85'],
  ['fb_primary_deep', '$primary-active', '主色按下：App 暮紫深调 / Web 三级紫阶'],
  ['fb_page_bg', '$bg-layout', '画布：统一为雾白 #f6f7f9'],
  ['fb_fill', '$bg-sunken', '内衬：统一为浅雾凹槽 #eff1f5'],
  ['fb_border', '$border', '描边：统一为细腻分割线 #e2e5ec'],
  ['fb_divider', '$border-secondary', '分割线：Web 更淡'],
]

/** 冻结的品牌值：文档改版时必须同时改这里，防止颜色悄悄漂移 */
const FROZEN_LIGHT = {
  '$primary': '#5d4f85',
  '$primary-hover': '#7667a3',
  '$primary-active': '#3b3355',
  '$bg-layout': '#f6f7f9',
  '$bg-container': '#ffffff',
  '$success': '#248a6e',
  '$warning': '#b87a28',
  '$error': '#c8465d',
}

const FROZEN_DARK_VARS = {
  'primary': '#b3a4db',
  'primary-solid': '#b3a4db',
  'on-primary': '#050505',
  'bg-layout': '#0e0e0e',
  'bg-container': '#202020',
  'bg-elevated': '#2c2c2c',
  'bg-sunken': '#171717',
  'surface-0': '#0e0e0e',
  'surface-1': '#171717',
  'surface-2': '#202020',
  'surface-3': '#2c2c2c',
  'border': '#2e2e2e',
  'border-secondary': '#2e2e2e',
  'border-subtle': '#2e2e2e',
  'border-strong': '#404040',
  'success': '#7bb5a3',
  'success-bg': '#1f332d',
  'warning': '#e0b075',
  'warning-bg': '#362814',
  'error': '#de7e8f',
  'error-bg': '#381e24',
}

const FROZEN_ANDROID_NIGHT = {
  fb_night_bg: '#0e0e0e',
  fb_night_bar: '#171717',
  fb_night_card: '#202020',
  fb_night_panel_bg: '#2c2c2c',
  fb_night_divider: '#2e2e2e',
  fb_night_border_strong: '#404040',
  fb_night_primary: '#b3a4db',
  fb_night_text_on_primary: '#050505',
  fb_night_success: '#7bb5a3',
  fb_night_success_bg: '#1f332d',
  fb_night_warning: '#e0b075',
  fb_night_warning_bg: '#362814',
  fb_night_danger: '#de7e8f',
  fb_night_danger_bg: '#381e24',
}

/** 品牌阶必须齐备：紫 11 阶 + 金 5 阶（文档 2.1） */
const BRAND_SCALES = {
  'violet-50': '#f6f7f9',
  'violet-100': '#e6e0f5',
  'violet-200': '#d5cbe9',
  'violet-300': '#c4b7e6',
  'violet-400': '#b3a4db',
  'violet-500': '#7667a3',
  'violet-600': '#5d4f85',
  'violet-700': '#3b3355',
  'violet-800': '#2e2942',
  'violet-900': '#221d33',
  'violet-950': '#050505',
  'gold-100': '#faf4e9',
  'gold-300': '#ebd4ae',
  'gold-500': '#c4a47c',
  'gold-700': '#a88654',
  'gold-900': '#3d2e17',
}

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
  'surface-0', 'surface-1', 'surface-2', 'surface-3', 'surface-4',
  'info', 'info-bg', 'info-border', 'info-text',
  'text-disabled', 'text-on-accent', 'border-subtle', 'border-stronger',
  'selection-bg', 'selection-text',
  'scrollbar-track', 'scrollbar-thumb', 'scrollbar-thumb-hover',
  'on-success', 'on-error', 'on-warning', 'on-ink-deep',
  'danger', 'success-soft', 'warning-soft', 'danger-soft',
]

/** 文字层级：语义名必须齐备，四级 / 装饰两级跨端同值 */
const TEXT_LEVELS = [
  ['fb_text_title', 'text', '文字一级'],
  ['fb_text_secondary', 'text-secondary', '文字二级'],
  ['fb_text_tertiary', 'text-tertiary', '文字三级'],
  ['fb_text_meta', 'text-meta', '文字四级（元信息 / 提示）'],
  ['fb_text_placeholder', 'text-placeholder', '文字装饰（占位）'],
]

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

/* 有意差异：只要两边都定义了即可，不要求相等 */
for (const [androidName, webName, note] of INTENTIONAL) {
  if (!android[androidName]) failures.push(`Android 缺少 ${androidName}（${note}）`)
  if (!web.vars[webName.slice(1)]) failures.push(`Web 缺少 ${webName}（${note}）`)
}

/* 冻结 V2 品牌值：防止改版时色值悄悄漂移 */
for (const [name, want] of Object.entries(FROZEN_LIGHT)) {
  const got = web.vars[name.slice(1)]
  if (got !== want) failures.push(`冻结品牌值 ${name} 应为 ${want}，当前 ${got ?? '缺失'}`)
}
for (const [name, want] of Object.entries(FROZEN_DARK_VARS)) {
  const got = web.dark[name]
  if (got !== want) failures.push(`暗色冻结值 --${name} 应为 ${want}，当前 ${got ?? '缺失'}`)
}
for (const [name, want] of Object.entries(FROZEN_ANDROID_NIGHT)) {
  const got = android[name]
  if (got !== want) failures.push(`Android 夜间令牌 ${name} 应为 ${want}，当前 ${got ?? '缺失'}`)
}
for (const [name, want] of Object.entries(BRAND_SCALES)) {
  const got = web.light[name]
  if (got !== want) failures.push(`品牌阶 --${name} 应为 ${want}，当前 ${got ?? '缺失'}`)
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

/* 提示可读性：三级文字在卡面上的对比度必须 ≥ 4.5:1
   （四级 meta 按设计文档承担占位符 / 时间戳，属于装饰性弱提示，不参与此门槛） */
for (const [mode, map] of [['亮色', web.light], ['暗色', web.dark]]) {
  for (const [role, bgRole, minimum] of [
    ['text-tertiary', 'bg-container', 4.5],
    ['on-primary', 'primary-solid', 4.5],
    ['on-success', 'success', 4.5],
    ['on-error', 'error', 4.5],
    ['on-warning', 'warning', 4.5],
    ['success-text', 'success-bg', 4.5],
    ['warning-text', 'warning-bg', 4.5],
    ['error-text', 'error-bg', 4.5],
    ['info-text', 'info-bg', 4.5],
  ]) {
    const fg = parseHex(map[role])
    const bg = parseHex(map[bgRole])
    if (!fg || !bg) {
      failures.push(`${mode} 对比度校验缺少 ${role} 或 ${bgRole} 的十六进制值`)
      continue
    }
    const ratio = contrast(fg, bg)
    if (ratio < minimum) failures.push(`${mode} --${role} 在 --${bgRole} 上对比度 ${ratio.toFixed(2)}:1 < ${minimum}:1`)
  }
}

for (const name of REQUIRED_CUSTOM) {
  const total = (web.scss.match(new RegExp(`--${name}:`, 'g')) || []).length
  if (total < 2) failures.push(`--${name} 未在亮/暗两块同时定义（当前 ${total} 处）`)
}

/* 暗色主色必须是紫阶 400，不再沿用 Android 的 #b39dff */
if (!/--primary:\s*#b3a4db/.test(web.scss)) {
  failures.push('暗色 --primary 应为 #b3a4db（紫阶 400）')
}

if (failures.length) {
  console.error('令牌校验失败：')
  for (const f of failures) console.error(`  · ${f}`)
  process.exit(1)
}

console.log(
  `令牌校验通过：${SEMANTIC_PAIRS.length} 个判分语义色与 Android 一致，` +
    `${TEXT_LEVELS.length} 级文字语义齐备，${REQUIRED_CUSTOM.length} 个组件令牌亮/暗齐备，` +
    `品牌阶、五级暗色海拔与 Android 夜间语义色未漂移，正文/主按钮/状态色对比度达标。`,
)
console.log(`有意差异（雾白紫暗色对齐版）：${INTENTIONAL.map((x) => x[2]).join('；')}`)
