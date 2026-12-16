/**
 * 跨端共享的公式边界识别与缓存键规则。
 * 这里不依赖 DOM、Node crypto 或任何渲染器；Web 可直接打包，C#/Kotlin 按同一规则实现。
 */

export const FORMULA_SCHEMA_VERSION = 1
export const FORMULA_RENDERER_NAME = 'ratex-svg'
export const FORMULA_RENDERER_VERSION = '0.1.16'
export const FORMULA_FONT_SIZE = 40
export const FORMULA_PADDING = 0
export const FORMULA_STROKE_WIDTH = 1.5

const FENCE = '```'
const MAX_FORMULAS = 48
const MAX_INLINE_LENGTH = 2048
const MAX_DISPLAY_LENGTH = 16384
const MAX_TEXT_LENGTH = 32768

export function normalizeFormulaTex(tex) {
  return String(tex ?? '').replace(/\r\n?/g, '\n').replace(/^[\t\n\r ]+|[\t\n\r ]+$/g, '')
}

export function formulaCanonical(tex, display, theme = 'light') {
  if (theme !== 'light' && theme !== 'dark') throw new Error('theme must be light or dark')
  return [
    `qbank.formula.v${FORMULA_SCHEMA_VERSION}`,
    `renderer=${FORMULA_RENDERER_NAME}@${FORMULA_RENDERER_VERSION}`,
    `theme=${theme}`,
    `display=${display ? 'true' : 'false'}`,
    `fontSize=${FORMULA_FONT_SIZE}`,
    `padding=${FORMULA_PADDING}`,
    `strokeWidth=${FORMULA_STROKE_WIDTH}`,
    `tex=${normalizeFormulaTex(tex)}`,
  ].join('\n')
}

/** 同步、无依赖的 SHA-256（UTF-8），输出小写 hex。 */
export function sha256Hex(input) {
  const bytes = new TextEncoder().encode(String(input))
  const K = new Uint32Array([
    0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
    0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
    0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
    0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
    0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
    0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
    0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
    0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
  ])
  const H = new Uint32Array([0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19])
  const bitLength = bytes.length * 8
  const paddedLength = (((bytes.length + 9 + 63) >> 6) << 6)
  const padded = new Uint8Array(paddedLength)
  padded.set(bytes)
  padded[bytes.length] = 0x80
  const view = new DataView(padded.buffer)
  const high = Math.floor(bitLength / 0x100000000)
  view.setUint32(paddedLength - 8, high >>> 0)
  view.setUint32(paddedLength - 4, bitLength >>> 0)
  const w = new Uint32Array(64)
  for (let offset = 0; offset < paddedLength; offset += 64) {
    for (let i = 0; i < 16; i++) w[i] = view.getUint32(offset + i * 4)
    for (let i = 16; i < 64; i++) {
      const s0 = rotr(w[i - 15], 7) ^ rotr(w[i - 15], 18) ^ (w[i - 15] >>> 3)
      const s1 = rotr(w[i - 2], 17) ^ rotr(w[i - 2], 19) ^ (w[i - 2] >>> 10)
      w[i] = (w[i - 16] + s0 + w[i - 7] + s1) >>> 0
    }
    let [a, b, c, d, e, f, g, h] = H
    for (let i = 0; i < 64; i++) {
      const S1 = rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25)
      const ch = (e & f) ^ (~e & g)
      const t1 = (h + S1 + ch + K[i] + w[i]) >>> 0
      const S0 = rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22)
      const maj = (a & b) ^ (a & c) ^ (b & c)
      const t2 = (S0 + maj) >>> 0
      h = g; g = f; f = e; e = (d + t1) >>> 0
      d = c; c = b; b = a; a = (t1 + t2) >>> 0
    }
    H[0] = (H[0] + a) >>> 0; H[1] = (H[1] + b) >>> 0
    H[2] = (H[2] + c) >>> 0; H[3] = (H[3] + d) >>> 0
    H[4] = (H[4] + e) >>> 0; H[5] = (H[5] + f) >>> 0
    H[6] = (H[6] + g) >>> 0; H[7] = (H[7] + h) >>> 0
  }
  let hex = ''
  for (const value of H) hex += value.toString(16).padStart(8, '0')
  return hex
}

function rotr(value, bits) {
  return (value >>> bits) | (value << (32 - bits)) >>> 0
}

export function formulaKey(tex, display, theme = 'light') {
  return sha256Hex(formulaCanonical(tex, display, theme))
}

/** 与 Android LatexSegmenter 对齐的边界识别；只返回公式，raw 保留原始定界符。 */
export function extractFormulas(text) {
  return scanFormulas(text).map(({ tex, display, raw }) => ({ tex, display, raw }))
}

/** 同 extractFormulas，额外返回公式在原文中的 [start, end) 位置，供 qtext AST 使用。 */
export function scanFormulas(text) {
  const source = String(text ?? '')
  if (!source || source.length > MAX_TEXT_LENGTH) return []
  if (!source.includes('$') && !source.includes('\\(') && !source.includes('\\[')) return []
  const formulas = []
  let index = 0
  const length = source.length
  while (index < length && formulas.length < MAX_FORMULAS) {
    const ch = source[index]
    if (source.startsWith(FENCE, index) || source.startsWith('~~~', index)) {
      let afterOpening = index + 3
      while (source[afterOpening] === ch) afterOpening++
      const fence = source.slice(index, afterOpening)
      const close = source.indexOf(fence, afterOpening)
      index = close < 0 ? length : close + fence.length
      continue
    }
    if (ch === '`') {
      const close = findInlineCodeEnd(source, index + 1)
      if (close > 0) { index = close + 1; continue }
      index++
      continue
    }
    if (ch === '\\' && index + 1 < length) {
      const next = source[index + 1]
      if (next === '(' || next === '[') {
        const display = next === '['
        const parsed = parseDelimited(source, index + 2, display ? '\\]' : '\\)', display, index,
          display, display ? MAX_DISPLAY_LENGTH : MAX_INLINE_LENGTH)
        if (parsed) { formulas.push({ ...parsed.formula, start: index, end: parsed.end }); index = parsed.end; continue }
      } else if (next === '$' || next === '\\') {
        index += 2
        continue
      }
      index++
      continue
    }
    if (ch === '$') {
      const double = source[index + 1] === '$'
      if (double || source[index + 1] !== undefined && !/\s/.test(source[index + 1])) {
        const parsed = parseDelimited(source, index + (double ? 2 : 1), double ? '$$' : '$', double, index,
          double, double ? MAX_DISPLAY_LENGTH : MAX_INLINE_LENGTH)
        if (parsed) { formulas.push({ ...parsed.formula, start: index, end: parsed.end }); index = parsed.end; continue }
      }
      index += double ? 2 : 1
      continue
    }
    index++
  }
  return formulas
}

function parseDelimited(text, contentStart, closer, display, rawStart, allowNewline, maxScan) {
  let cursor = contentStart
  const limit = Math.min(text.length, contentStart + maxScan)
  while (cursor < limit) {
    if (text.startsWith(closer, cursor)) {
      const tex = text.slice(contentStart, cursor)
      if (!tex.trim()) return null
      const end = cursor + closer.length
      if (closer === '$' && (/\s$/.test(tex) || /[$\d]/.test(text[end] ?? ''))) return null
      return { formula: { tex, display, raw: text.slice(rawStart, end) }, end }
    }
    const ch = text[cursor]
    if (!allowNewline && (ch === '\n' || ch === '\r')) return null
    if (ch === '\\' && cursor + 1 < text.length) {
      if (!allowNewline && /[\r\n]/.test(text[cursor + 1])) return null
      cursor += 2
      continue
    }
    if (ch === '`' && text.startsWith(FENCE, cursor)) return null
    cursor++
  }
  return null
}

function findInlineCodeEnd(text, start) {
  for (let i = start; i < text.length; i++) {
    if (text[i] === '`') return i
    if (text[i] === '\n' || text[i] === '\r') return -1
  }
  return -1
}
