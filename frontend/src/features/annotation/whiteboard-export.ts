import { pixelRegion, type BoardRegion } from './BoardRegionSelector'
import { ANNOTATION_BOARD_COLORS, boardBackground, type AnnotationDoc, WHITEBOARD_HEIGHT } from './annotation-model'

/** 仅导出当前板书页的笔迹、文字与背景，不读取题库 DOM 或用户作答记录。 */
export async function downloadWhiteboardPng(source: HTMLCanvasElement, doc: AnnotationDoc, filename: string, region?: BoardRegion): Promise<void> {
  const canvas = document.createElement('canvas')
  canvas.width = 1600
  canvas.height = Math.round(1600 * WHITEBOARD_HEIGHT / 1000)
  const ctx = canvas.getContext('2d')
  if (!ctx) throw new Error('浏览器无法导出白板')
  const scale = canvas.width / 1000
  const w = canvas.width, h = canvas.height
  const css=getComputedStyle(source)
  const color=(key: keyof typeof ANNOTATION_BOARD_COLORS)=>css.getPropertyValue('--lecture-'+key).trim()||ANNOTATION_BOARD_COLORS[key]
  ctx.fillStyle = color('paper')
  ctx.fillRect(0, 0, w, h)
  const pattern = boardBackground(doc)
  ctx.strokeStyle = color('grid')
  ctx.fillStyle = color('dots')
  ctx.lineWidth = 1
  const spacing = 24 * scale
  if (pattern === 'grid' || pattern === 'lines') {
    ctx.beginPath()
    for (let y = spacing; y < h; y += spacing) { ctx.moveTo(0, y); ctx.lineTo(w, y) }
    if (pattern === 'grid') for (let x = spacing; x < w; x += spacing) { ctx.moveTo(x, 0); ctx.lineTo(x, h) }
    ctx.stroke()
  } else if (pattern === 'dots') {
    for (let x = spacing; x < w; x += spacing) for (let y = spacing; y < h; y += spacing) {
      ctx.beginPath(); ctx.arc(x, y, 1.5, 0, Math.PI * 2); ctx.fill()
    }
  }
  ctx.drawImage(source, 0, 0, w, h)
  for (const note of doc.textNotes) {
    ctx.fillStyle = note.color
    ctx.font = note.fontSize * scale + 'px "Microsoft YaHei", sans-serif'
    ctx.textBaseline = 'top'
    const maxWidth = w * .46 - 12 * scale
    const lines: string[] = []
    for (const part of note.text.split('\n')) {
      let line = ''
      for (const ch of part) {
        if (line && ctx.measureText(line + ch).width > maxWidth) { lines.push(line); line = '' }
        line += ch
      }
      lines.push(line)
    }
    const lineHeight = note.fontSize * scale * 1.35
    const left = note.x * w + 6 * scale
    const top = Math.max(0, note.y * h - lines.length * lineHeight - 3 * scale)
    for (let i = 0; i < lines.length; i++) ctx.fillText(lines[i], left, top + i * lineHeight, maxWidth)
  }
  let output=canvas
  if(region){
    const crop=pixelRegion(region,w,h)
    output=document.createElement('canvas');output.width=crop.width;output.height=crop.height
    const target=output.getContext('2d');if(!target)throw new Error('浏览器无法裁剪白板')
    target.drawImage(canvas,crop.x,crop.y,crop.width,crop.height,0,0,crop.width,crop.height)
  }
  const blob = await new Promise<Blob>((resolve, reject) => output.toBlob(b => b ? resolve(b) : reject(new Error('白板图片生成失败')), 'image/png'))
  const url = URL.createObjectURL(blob)
  const link = document.createElement('a')
  link.href = url
  link.download = filename.replace(/[\\/:*?"<>|]/g, '_') + '.png'
  link.click()
  window.setTimeout(() => URL.revokeObjectURL(url), 1000)
}