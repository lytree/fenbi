/**
 * qtext-v1：题目展示文本的唯一跨端语法契约。
 * 无 DOM、无 Node 依赖。Web 直接使用；Android/Typst 按 qtext-vectors.json 实现。
 */
import { scanFormulas } from './formula.mjs'

export const QTEXT_CONTRACT = 'qtext-v1'
const BLOCK_LIMIT = 32768
const IMAGE_RE = /^!\[([^\]]*)\]\(\s*([^)\n]+?)\s*\)/
const SPECIAL_PUNCT = /[\\`*_{}\[\]()#+\-.!|$~>]/

function diagnostic(code, message) {
  return { code, message }
}

function text(value) {
  return { type: 'text', value }
}

function flushText(out, value) {
  if (value) out.push(text(value))
}

function isEscaped(source, index) {
  let slashes = 0
  for (let i = index - 1; i >= 0 && source[i] === '\\'; i--) slashes++
  return slashes % 2 === 1
}

function findCodeEnd(source, start, fence) {
  let index = start + fence
  while (index < source.length) {
    if (source[index] === '\n' || source[index] === '\r') return -1
    if (source.startsWith('`'.repeat(fence), index)) return index
    index++
  }
  return -1
}

function parseImageAt(source, index) {
  const match = IMAGE_RE.exec(source.slice(index))
  if (!match || match.index !== 0) return null
  const end = index + match[0].length
  let size
  const suffix = /^\s*\{\s*([^}]*)\}\s*/.exec(source.slice(end))
  if (suffix) {
    const attr = suffix[1]
    if (/full|fill|满|铺/i.test(attr)) size = 'full'
    else if (/natural|original|原尺寸|原图/i.test(attr)) size = 'natural'
  }
  return {
    node: { type: 'image', src: match[2].trim(), alt: match[1].trim(), ...(size ? { size } : {}) },
    end: end + (suffix ? suffix[0].length : 0),
  }
}

/** 行内解析：公式、图片、粗体、删除线、代码、换行；其余文本原样保留。 */
export function parseQInline(source, options = {}) {
  const input = String(source ?? '').replace(/\r\n?/g, '\n')
  const diagnostics = options.diagnostics ?? []
  return parseInlineNodes(input, diagnostics, true, true)
}

function parseInlineNodes(source, diagnostics, strongAllowed, strikeAllowed) {
  const out = []
  let buffer = ''
  let index = 0
  const formulas = scanFormulas(source)
  let formulaIndex = 0

  while (index < source.length) {
    const formula = formulas[formulaIndex]
    if (formula && formula.start === index) {
      flushText(out, buffer)
      buffer = ''
      out.push({ type: 'formula', tex: formula.tex.trim(), display: formula.display })
      index = formula.end
      formulaIndex++
      continue
    }
    if (formula && formula.start < index) {
      formulaIndex++
      continue
    }

    const ch = source[index]
    if (ch === '\\' && (source[index + 1] === '(' || source[index + 1] === '[')) {
      // 能闭合的公式已在前面被 scanFormulas 取走；走到这里说明定界符未闭合，
      // 必须保留反斜杠原文，不能把它当成普通标点转义吃掉。
      diagnostics.push(diagnostic('UNCLOSED_FORMULA', '可能存在未闭合或不符合边界规则的公式定界符'))
      buffer += ch
      index++
      continue
    }
    if (ch === '\\' && index + 1 < source.length && SPECIAL_PUNCT.test(source[index + 1])) {
      buffer += source[index + 1]
      index += 2
      continue
    }
    if (ch === '$') {
      diagnostics.push(diagnostic('UNCLOSED_FORMULA', '可能存在未闭合或不符合边界规则的公式定界符'))
    }
    if (ch === '\n') {
      flushText(out, buffer)
      buffer = ''
      out.push({ type: 'break' })
      index++
      continue
    }
    if (ch === '`') {
      let fence = 1
      while (source[index + fence] === '`') fence++
      const close = findCodeEnd(source, index, fence)
      if (close >= 0) {
        flushText(out, buffer)
        buffer = ''
        out.push({ type: 'code', value: source.slice(index + fence, close) })
        index = close + fence
        continue
      }
    }
    if (ch === '!' && source[index + 1] === '[') {
      const image = parseImageAt(source, index)
      if (image) {
        flushText(out, buffer)
        buffer = ''
        out.push(image.node)
        if (/^https?:\/\//i.test(image.node.src)) {
          diagnostics.push(diagnostic('REMOTE_IMAGE', '网络图片可能无法在 Android 或打印端显示，建议上传到题库'))
        }
        index = image.end
        continue
      }
    }
    if (strongAllowed && source.startsWith('**', index) && !isEscaped(source, index)) {
      const close = findWrappedEnd(source, index + 2, '**')
      if (close > index + 2) {
        flushText(out, buffer)
        buffer = ''
        out.push({
          type: 'strong',
          children: parseInlineNodes(source.slice(index + 2, close), diagnostics, false, strikeAllowed),
        })
        index = close + 2
        continue
      }
    }
    if (strikeAllowed && source.startsWith('~~', index) && !isEscaped(source, index)) {
      const close = findWrappedEnd(source, index + 2, '~~')
      if (close > index + 2) {
        flushText(out, buffer)
        buffer = ''
        out.push({
          type: 'strike',
          children: parseInlineNodes(source.slice(index + 2, close), diagnostics, strongAllowed, false),
        })
        index = close + 2
        continue
      }
    }
    if (ch === '<' && /^<\/?[A-Za-z][^>]*>/.test(source.slice(index))) {
      diagnostics.push(diagnostic('UNSUPPORTED_SYNTAX', '原始 HTML 不参与题目排版，将按普通文本显示'))
    }
    if (ch === '[' && source[index - 1] !== '!' && source[index + 1] !== '[') {
      const link = /^\[[^\]]*\]\([^)\n]+\)/.exec(source.slice(index))
      if (link) {
        diagnostics.push(diagnostic('UNSUPPORTED_SYNTAX', '链接不在 qtext-v1 承诺范围内，将按普通文本显示'))
      }
    }
    if (ch === '!' && source[index + 1] === '[' &&
        /^!\[[^\]]*\]\(\s*https?:\/\//i.test(source.slice(index))) {
      diagnostics.push(diagnostic('REMOTE_IMAGE', '网络图片可能无法在 Android 或打印端显示，建议上传到题库'))
    }
    buffer += ch
    index++
  }
  flushText(out, buffer)
  return mergeTextNodes(out)
}

function findWrappedEnd(source, start, marker) {
  let index = source.indexOf(marker, start)
  while (index >= 0) {
    if (!isEscaped(source, index)) return index
    index = source.indexOf(marker, index + marker.length)
  }
  return -1
}

function mergeTextNodes(nodes) {
  const merged = []
  for (const node of nodes) {
    if (node.type === 'text' && merged.at(-1)?.type === 'text') merged.at(-1).value += node.value
    else merged.push(node)
  }
  return merged
}

function splitTableRow(line) {
  if (!line.includes('|')) return null
  const formulas = scanFormulas(line)
  let formulaIndex = 0
  const pipes = []
  let index = 0
  while (index < line.length) {
    const formula = formulas[formulaIndex]
    if (formula && formula.start < index) {
      formulaIndex++
      continue
    }
    if (formula && formula.start === index) {
      index = formula.end
      formulaIndex++
      continue
    }
    const ch = line[index]
    if (ch === '`') {
      let fence = 1
      while (line[index + fence] === '`') fence++
      const close = findCodeEnd(line, index, fence)
      if (close >= 0) {
        index = close + fence
        continue
      }
    }
    if (ch === '\\') {
      index += 2
      continue
    }
    if (ch === '|') pipes.push(index)
    index++
  }
  if (!pipes.length) return null
  const bounds = [-1, ...pipes, line.length]
  let cells = []
  for (let i = 0; i < bounds.length - 1; i++) {
    cells.push(line.slice(bounds[i] + 1, bounds[i + 1]).trim())
  }
  if (line.slice(0, pipes[0]).trim() === '') cells = cells.slice(1)
  if (line.slice(pipes.at(-1) + 1).trim() === '') cells = cells.slice(0, -1)
  return cells
}

function tableAlign(cell) {
  if (!/^:?-+:?$/.test(cell.replace(/\s/g, ''))) return null
  const left = cell.startsWith(':')
  const right = cell.endsWith(':')
  if (left && right) return 'center'
  if (right) return 'right'
  return 'left'
}

function isTableDelimiter(line) {
  const cells = splitTableRow(line)
  return !!cells?.length && cells.every((cell) => tableAlign(cell) !== null)
}

function parseStandaloneImage(line) {
  const trimmed = line.trim()
  const match = IMAGE_RE.exec(trimmed)
  if (match) {
    const parsed = parseImageAt(trimmed, 0)
    if (parsed && parsed.end >= trimmed.replace(/\s+$/, '').length) return parsed.node
  }
  const bracket = /^\[\s*(?:图片|图片地址|图)\s*\]\(\s*([^)\n]+?)\s*\)\s*$/.exec(trimmed)
  if (bracket) return { type: 'image', src: bracket[1].trim(), alt: '' }
  const bare = trimmed.replace(/^\[图片\]/, '').trim()
  const looksLikePath = bare.includes('://') || bare.startsWith('/') ||
    /^[A-Za-z]:[\\/]/.test(bare) || /^data:/i.test(bare)
  if (looksLikePath && (
    /\.(?:png|jpe?g|webp|gif|bmp)(?:\?.*)?$/i.test(bare) ||
    /^data:image\//i.test(bare) || /\/v1\/files\//i.test(bare)
  )) return { type: 'image', src: bare, alt: '' }
  return null
}

function newParagraph(lines, diagnostics) {
  const body = lines.join('\n').trim()
  return body ? { type: 'paragraph', children: parseQInline(body, { diagnostics }) } : null
}

/**
 * 解析题目文本。
 * @returns {{contract:string, profile:string, blocks:object[], diagnostics:object[]}}
 */
export function parseQText(input, options = {}) {
  const profile = options.profile ?? 'block'
  const source = String(input ?? '').replace(/\r\n?/g, '\n').trim()
  const diagnostics = []
  if (!source) return { contract: QTEXT_CONTRACT, profile, blocks: [], diagnostics }
  if (source.length > BLOCK_LIMIT) {
    diagnostics.push(diagnostic('FORMULA_LIMIT', '文本超过共享扫描上限，公式可能按普通文本显示'))
  }
  if (profile === 'inline') {
    return {
      contract: QTEXT_CONTRACT,
      profile,
      blocks: [{ type: 'paragraph', children: parseQInline(source, { diagnostics }) }],
      diagnostics: dedupeDiagnostics(diagnostics),
    }
  }

  const lines = source.split('\n')
  const blocks = []
  let paragraph = []
  const flush = () => {
    const node = newParagraph(paragraph, diagnostics)
    if (node) blocks.push(node)
    paragraph = []
  }
  let index = 0

  while (index < lines.length) {
    const raw = lines[index]
    const line = raw.trim()
    if (!line) {
      flush()
      index++
      continue
    }

    const displayStart = /^\s*(\$\$|\\\[)/.exec(raw)
    if (displayStart) {
      const closing = displayStart[1] === '$$' ? '$$' : '\\]'
      const first = raw.indexOf(closing, displayStart[0].length)
      if (first < 0) {
        flush()
        const formulaLines = [raw]
        index++
        while (index < lines.length) {
          formulaLines.push(lines[index])
          const closed = lines[index].includes(closing)
          index++
          if (closed) break
        }
        const formulaRaw = formulaLines.join('\n').trim()
        blocks.push({ type: 'paragraph', children: parseQInline(formulaRaw, { diagnostics }) })
        continue
      }
    }

    const fence = /^\s*(`{3,}|~{3,})\s*([^\s`~]*)\s*$/.exec(raw)
    if (fence) {
      flush()
      const marker = fence[1][0]
      const length = fence[1].length
      const code = []
      index++
      while (index < lines.length) {
        const close = new RegExp(`^\\s*${marker}{${length},}\\s*$`).test(lines[index])
        if (close) { index++; break }
        code.push(lines[index])
        index++
      }
      blocks.push({ type: 'code', language: fence[2] || '', value: code.join('\n') })
      continue
    }

    if (line.includes('|') && index + 1 < lines.length && isTableDelimiter(lines[index + 1])) {
      flush()
      const header = splitTableRow(line) ?? []
      const alignCells = splitTableRow(lines[index + 1]) ?? []
      const align = alignCells.map((cell) => tableAlign(cell) ?? 'left')
      const rawRows = [header]
      index += 2
      while (index < lines.length && lines[index].trim() && lines[index].includes('|')) {
        rawRows.push(splitTableRow(lines[index]) ?? [lines[index].trim()])
        index++
      }
      const columns = Math.max(align.length, ...rawRows.map((row) => row.length), 1)
      while (align.length < columns) align.push('left')
      const rows = rawRows.map((row) => {
        if (row.length !== columns) {
          diagnostics.push(diagnostic('TABLE_CELL_COUNT', `表格行有 ${row.length} 列，已按 ${columns} 列补齐`))
        }
        const cells = row.slice(0, columns)
        while (cells.length < columns) cells.push('')
        return cells.map((cell) => parseQInline(cell, { diagnostics }))
      })
      blocks.push({ type: 'table', align, rows })
      continue
    }

    if (/^(?:-{3,}|\*{3,}|_{3,})$/.test(line)) {
      flush()
      blocks.push({ type: 'divider' })
      index++
      continue
    }

    const quote = /^>\s?(.*)$/.exec(line)
    if (quote) {
      flush()
      const quoted = []
      while (index < lines.length) {
        const match = /^>\s?(.*)$/.exec(lines[index].trim())
        if (!match) break
        quoted.push(match[1].trim())
        index++
      }
      blocks.push({ type: 'quote', children: parseQInline(quoted.join('\n'), { diagnostics }) })
      continue
    }

    const heading = /^(#{1,6})\s+(.+)$/.exec(line)
    if (heading) {
      flush()
      blocks.push({
        type: 'heading',
        level: heading[1].length,
        children: parseQInline(heading[2].trim(), { diagnostics }),
      })
      index++
      continue
    }

    const list = /^\s*([-*+]|\d+[.)])\s+(.+)$/.exec(line)
    if (list) {
      flush()
      const ordered = /^\d/.test(list[1])
      const start = ordered ? Number.parseInt(list[1], 10) : 1
      const items = []
      while (index < lines.length) {
        const item = /^\s*([-*+]|\d+[.)])\s+(.+)$/.exec(lines[index].trim())
        if (!item || /^\d/.test(item[1]) !== ordered) break
        items.push(parseQInline(item[2].trim(), { diagnostics }))
        index++
      }
      blocks.push({ type: 'list', ordered, start, items })
      continue
    }

    const image = parseStandaloneImage(line)
    if (image) {
      flush()
      if (/^https?:\/\//i.test(image.src)) {
        diagnostics.push(diagnostic('REMOTE_IMAGE', '网络图片可能无法在 Android 或打印端显示，建议上传到题库'))
      }
      blocks.push(image)
      index++
      continue
    }

    paragraph.push(raw)
    index++
  }
  flush()

  return { contract: QTEXT_CONTRACT, profile, blocks, diagnostics: dedupeDiagnostics(diagnostics) }
}

function dedupeDiagnostics(items) {
  const seen = new Set()
  return items.filter((item) => {
    if (seen.has(item.code)) return false
    seen.add(item.code)
    return true
  })
}

export function qtextPlainText(documentOrNodes, maxLength) {
  const blocks = Array.isArray(documentOrNodes) ? documentOrNodes : documentOrNodes?.blocks ?? []
  const parts = []
  const inline = (nodes) => nodes.map((node) => {
    switch (node.type) {
      case 'text': return node.value
      case 'break': return '\n'
      case 'formula': return node.tex
      case 'code': return node.value
      case 'image': return '［图片］'
      case 'strong':
      case 'strike': return inline(node.children)
      default: return ''
    }
  }).join('')
  for (const block of blocks) {
    if (block.type === 'paragraph' || block.type === 'heading') parts.push(inline(block.children))
    else if (block.type === 'quote') parts.push(inline(block.children))
    else if (block.type === 'list') parts.push(block.items.map(inline).join('\n'))
    else if (block.type === 'table') {
      parts.push(block.rows.map((row) => row.map(inline).join(' ')).join('\n'))
    } else if (block.type === 'code') parts.push(block.value)
    else if (block.type === 'image') parts.push('［图片］')
  }
  const value = parts.join('\n').replace(/\s+/g, ' ').trim()
  return maxLength && value.length > maxLength ? `${value.slice(0, maxLength)}…` : value
}
