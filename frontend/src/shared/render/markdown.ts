import katex from 'katex'
import { api } from '../api/api'
import { normalizeMediaPath } from '../api/server-api'
import { esc } from '../core/util'
import { formulaKey, normalizeFormulaTex } from '@fenbi/contracts/formula'
import { parseQText, qtextPlainText } from '@fenbi/contracts/qtext'
import type { QInlineNode, QTextBlock } from '@fenbi/contracts/qtext'

/**
 * 图片地址 → <img>。网络图片 App 读不了，只提示不加载。
 * full = 铺满这一栏；其余尺寸交给 CSS，不写内联宽高。
 */
function safeImageSrc(src: string): string {
  const s = (src || '').trim()
  if (!s || /[\u0000-\u001f\u007f]/.test(s)) return ''
  if (/^data:/i.test(s)) {
    return /^data:image\/(?:png|jpe?g|gif|webp|bmp);/i.test(s) ? s : ''
  }
  if (/^(?:javascript|vbscript|file):/i.test(s)) return ''
  return s
}

function imgTag(src: string, full = false): string {
  const s = normalizeMediaPath(safeImageSrc(src))
  if (!s) return '<span class="pv-note">图片地址不可用</span>'
  const cls = `pv-img${full ? ' pv-img-full' : ''}`
  if (s.startsWith('data:')) return `<img class="${cls}" src="${esc(s)}" alt="">`
  if (/^(https?:)?\/\//.test(s)) {
    return `<img class="${cls}" src="${esc(s)}" alt="" loading="lazy">`
  }
  const rel = s.replace(/^\.\//, '')
  return `<img class="${cls}" src="${esc(api.imgUrl(rel))}" alt="" ` +
    `onerror="this.replaceWith(Object.assign(document.createElement('div'),{className:'pv-note',textContent:'这张图在手机里没找到'}))">`
}

function formulaHtml(tex: string, display: boolean): string {
  let rendered = ''
  try {
    rendered = katex.renderToString(tex, {
      displayMode: display,
      throwOnError: false,
      trust: false,
      strict: 'ignore',
      output: 'htmlAndMathml',
    })
  } catch {
    rendered = `<span class="pv-formula-error">${esc(tex)}</span>`
  }
  const normalizedTex = normalizeFormulaTex(tex)
  const key = formulaKey(normalizedTex, display)
  return `<span class="qbf-formula${display ? ' qbf-display' : ''}" ` +
    `data-qbf-key="${key}" data-qbf-tex="${esc(normalizedTex)}" ` +
    `data-qbf-display="${display ? '1' : '0'}" data-qbf-state="fallback">${rendered}</span>`
}

interface ReciteState {
  answers: string[]
  reveal: boolean
  index: number
}

function reciteText(value: string, recite?: ReciteState): string {
  if (!recite || !/_{2,}/.test(value)) return esc(value)
  return esc(value).split(/(_{2,})/g).map((part) => {
    if (!/^_{2,}$/.test(part)) return part
    const n = recite.index++
    const answer = (recite.answers[n] ?? '').trim()
    if (!recite.reveal) return `<span class="rcp-blank" data-n="${n + 1}">${n + 1}</span>`
    return answer
      ? `<span class="rcp-blank on" data-n="${n + 1}">${esc(answer)}</span>`
      : `<span class="rcp-blank empty" data-n="${n + 1}">（未填）</span>`
  }).join('')
}

function inlineHtml(nodes: QInlineNode[], recite?: ReciteState): string {
  return nodes.map((node) => {
    switch (node.type) {
      case 'text': return reciteText(node.value, recite)
      case 'break': return '<br>'
      case 'formula': return formulaHtml(node.tex, node.display)
      case 'code': return `<code>${esc(node.value)}</code>`
      case 'image': return imgTag(node.src, node.size === 'full')
      case 'strong': return `<strong>${inlineHtml(node.children, recite)}</strong>`
      case 'strike': return `<del>${inlineHtml(node.children, recite)}</del>`
      default: return ''
    }
  }).join('')
}

function alignAttr(align: 'left' | 'center' | 'right'): string {
  return align === 'left' ? '' : ` style="text-align:${align}"`
}

function blockHtml(block: QTextBlock, paraClass: string, recite?: ReciteState): string {
  const p = paraClass
    ? `<p class="${paraClass}" style="margin:0 0 6px">`
    : '<p style="margin:0 0 6px">'
  switch (block.type) {
    case 'paragraph':
      return `${p}${inlineHtml(block.children, recite)}</p>`
    case 'heading': {
      const level = Math.min(6, Math.max(1, block.level))
      return `<h${level} class="pv-h pv-h${level}">${inlineHtml(block.children, recite)}</h${level}>`
    }
    case 'list': {
      const body = block.items.map((item) => `<li>${inlineHtml(item, recite)}</li>`).join('')
      return block.ordered
        ? `<ol class="pv-list"${block.start > 1 ? ` start="${block.start}"` : ''}>${body}</ol>`
        : `<ul class="pv-list">${body}</ul>`
    }
    case 'quote':
      return `<blockquote class="pv-quote">${inlineHtml(block.children, recite)}</blockquote>`
    case 'divider':
      return '<hr class="pv-hr">'
    case 'image':
      return imgTag(block.src, block.size === 'full')
    case 'code':
      return `<pre class="pv-code"><code>${esc(block.value)}</code></pre>`
    case 'table': {
      const [head, ...body] = block.rows
      const th = head.map((cell, i) =>
        `<th${alignAttr(block.align[i] ?? 'left')}>${inlineHtml(cell, recite)}</th>`).join('')
      const tr = body.map((row) => '<tr>' + row.map((cell, i) =>
        `<td${alignAttr(block.align[i] ?? 'left')}>${inlineHtml(cell, recite)}</td>`).join('') + '</tr>').join('')
      return `<table class="pv-tbl"><thead><tr>${th}</tr></thead><tbody>${tr}</tbody></table>`
    }
    default:
      return ''
  }
}

function renderBlocks(text: string, paraClass = '', recite?: ReciteState): string {
  const doc = parseQText(text, { profile: 'block' })
  return doc.blocks.map((block) => blockHtml(block, paraClass, recite)).join('')
}

/** 行内：公式 / 图片 / 粗体 / 代码 / 删除线 / 换行；不识别块级标记。 */
export function renderInline(text: string): string {
  const doc = parseQText(text, { profile: 'inline' })
  const paragraph = doc.blocks[0]
  return paragraph?.type === 'paragraph' ? inlineHtml(paragraph.children) : ''
}

/** 材料：段落 / 标题 / 列表 / 引用 / 表格 / 代码 / 图片。 */
export function renderMaterial(text: string): string {
  return renderBlocks(text, '')
}

/** 题干与材料使用同一套块级语法，仅段落类名不同。 */
export function renderStem(text: string): string {
  return renderRich(text, 'pv-stem-p')
}

/** 任意题目富文本：[paraClass] 只影响段落外层类名。 */
export function renderRich(text: string, paraClass = ''): string {
  return renderBlocks(text, paraClass)
}

/** 编辑器预览：inline 字段不能因预览而识别标题、列表或表格。 */
export function renderQTextField(
  text: string,
  profile: 'block' | 'inline' | 'reference',
  paraClass = '',
): string {
  if (profile === 'inline') {
    const p = paraClass ? `<p class="${paraClass}">` : '<p>'
    return `${p}${renderInline(text)}</p>`
  }
  return renderBlocks(text, paraClass)
}

/** 背诵正文；填空只替换普通文本节点，不进入公式 TeX 或 HTML 属性。 */
export function renderRecite(text: string, answers: string[], reveal: boolean): string {
  return renderBlocks(text, 'rcp-p', { answers, reveal, index: 0 })
}

/** 摘要用：把 qtext 压成一行纯文字。 */
export function plain(text: string, n: number): string {
  const value = qtextPlainText(parseQText(text, { profile: 'block' }))
  return value.length > n ? `${value.slice(0, n)}…` : value
}

/** 编辑字段可复用的非破坏式语法诊断。 */
export function qtextDiagnostics(text: string, profile: 'block' | 'inline' | 'reference' = 'block') {
  return parseQText(text, { profile }).diagnostics
}
