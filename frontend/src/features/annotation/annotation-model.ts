/** Server 私有批注的传输无关模型、定位键与几何辅助。坐标一律相对整页宽高归一化。 */

export type AnnotationTool = 'browse' | 'select' | 'pen' | 'highlighter' | 'eraser' | 'text' | 'line' | 'arrow' | 'rectangle' | 'ellipse' | 'triangle' | 'diamond'

// 用普通笔迹保存图形。重复折点让画布的二次曲线平滑算法保留尖角。
export function shapePoints(tool: AnnotationTool, start: AnnotationPoint, end: AnnotationPoint,
  height: number, width: number): AnnotationPoint[] {
  const [x, y] = start
  const [u, v] = end
  if (tool === 'rectangle') {
    return [start, [u, y], [u, y], end, end, [x, v], [x, v], start]
  }
  if (tool === 'triangle') {
    const top: AnnotationPoint = [(x + u) / 2, y]
    const left: AnnotationPoint = [x, v]
    const right: AnnotationPoint = [u, v]
    return [top, right, right, left, left, top]
  }
  if (tool === 'diamond') {
    const top: AnnotationPoint = [(x + u) / 2, y]
    const right: AnnotationPoint = [u, (y + v) / 2]
    const bottom: AnnotationPoint = [(x + u) / 2, v]
    const left: AnnotationPoint = [x, (y + v) / 2]
    return [top, right, right, bottom, bottom, left, left, top]
  }
  if (tool === 'ellipse') {
    return Array.from({ length: 65 }, (_, i) => {
      const angle = i * Math.PI / 32
      return [x + (u - x) * (1 + Math.cos(angle)) / 2, y + (v - y) * (1 + Math.sin(angle)) / 2]
    })
  }
  if (tool === 'arrow') {
    const dx = (u - x) * 1000
    const dy = (v - y) * height
    const angle = Math.atan2(dy, dx)
    const size = Math.min(Math.hypot(dx, dy) / 2, 14 + width * 2)
    const wing = (a: number) => normalizedPoint(u * 1000 - size * Math.cos(a), v * height - size * Math.sin(a),
      { left: 0, top: 0, width: 1000, height })
    const left = wing(angle - 0.48)
    return [start, end, end, left, left, end, end, wing(angle + 0.48)]
  }
  return [start, end]
}

export interface AnnotationPoint extends Array<number> {
  0: number
  1: number
}

export interface AnnotationStroke {
  id: string
  tool: 'pen' | 'highlighter' | 'eraser'
  color: string
  width: number
  points: AnnotationPoint[]
}

export interface AnnotationTextNote {
  id: string
  x: number
  y: number
  text: string
  color: string
  fontSize: number
}

export interface AnnotationDoc {
  version?: 1
  canvas: {
    version: 1
    width: 1000
    height: number
    transform: 'normalized-v1'
  }
  strokes: AnnotationStroke[]
  textNotes: AnnotationTextNote[]
  [key: string]: unknown
}

export interface AnnotationScope {
  paperGid: string
  recordGid: string
  questionGid: string
  pageKey: string
  lessonStep: number
  contentFingerprint: string
}

/** 试卷级白板不依赖题目内容版本；其坐标设计尺寸固定，账号由 API 身份隔离。 */
export const WHITEBOARD_HEIGHT = 480
export const WHITEBOARD_PAGES = 12
export type BoardBackground = 'white' | 'grid' | 'lines' | 'dots'
export function boardBackground(doc?: AnnotationDoc | null): BoardBackground { const b = doc?.boardBackground; return b === 'grid' || b === 'lines' || b === 'dots' ? b : 'white' }
export function recordWhiteboardScope(paperGid: string, recordGid: string, page = 1): AnnotationScope | null {
  if (!recordGid || !Number.isInteger(page) || page < 1 || page > WHITEBOARD_PAGES) return null
  return {paperGid, recordGid, questionGid: '', pageKey: page === 1 ? 'record-whiteboard:v1' : 'record-whiteboard:v1:' + page,
    lessonStep: -1, contentFingerprint: 'record-whiteboard-v1'}
}
export function paperWhiteboardScope(paperGid: string, page = 1): AnnotationScope | null {
  if (!paperGid || !Number.isInteger(page) || page < 1 || page > WHITEBOARD_PAGES) return null
  return {
    paperGid, recordGid: '', questionGid: '',
    pageKey: page === 1 ? 'paper-whiteboard:v1' : 'paper-whiteboard:v1:' + page, lessonStep: -1,
    contentFingerprint: 'paper-whiteboard-v1',
  }
}

export interface AnnotationDto {
  id: string
  rev: number
  updatedAt: number
  payload: unknown
  scope?: AnnotationScope
}

export interface AnnotationConflictDetails {
  currentRev?: number
  expectedRev?: number
  server?: AnnotationDto
  annotation?: AnnotationDto
}

export const ANNOTATION_LIMITS = {
  requestBytes: 1024 * 1024,
  strokes: 400,
  pointsPerStroke: 4000,
  totalPoints: 30000,
  textNotes: 100,
  textCharsPerNote: 2000,
  totalTextChars: 20000,
  history: 30,
  autoSaveMs: 800,
  retryMs: 5000,
} as const

// Fixed, theme-independent RGB for canvas/PNG serialization even if CSS is unavailable.
export const ANNOTATION_BOARD_COLORS = { paper: '#FFFFFF', grid: '#e4e5ea', dots: '#d5d7df' } as const
export const ANNOTATION_COLORS = ['#7C3AED', '#DB2777', '#DC2626', '#2563EB', '#059669', '#111827'] as const

export function emptyDoc(pageHeight = 1400): AnnotationDoc {
  return {
    version: 1,
    canvas: { version: 1, width: 1000, height: pageHeight, transform: 'normalized-v1' },
    strokes: [],
    textNotes: [],
  }
}

export function docJson(doc: AnnotationDoc): string {
  return JSON.stringify(doc)
}

export function cloneDoc(doc: AnnotationDoc): AnnotationDoc {
  return JSON.parse(docJson(doc)) as AnnotationDoc
}

function finite01(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= 1
}

/** 读取服务端/本机副本时拒绝畸形已知字段，避免坏数据让 canvas 或保存循环崩溃。 */
export function parseAnnotationDoc(raw: unknown): AnnotationDoc {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('批注内容不是对象')
  const value = raw as Record<string, unknown>
  const canvas = value.canvas as Record<string, unknown> | undefined
  if (!canvas || canvas.version !== 1 || canvas.transform !== 'normalized-v1' ||
    typeof canvas.width !== 'number' || !Number.isFinite(canvas.width) || canvas.width <= 0 ||
    typeof canvas.height !== 'number' || !Number.isFinite(canvas.height) || canvas.height <= 0) {
    throw new Error('批注画布版本或尺寸不受支持')
  }
  if (!Array.isArray(value.strokes) || !Array.isArray(value.textNotes)) {
    throw new Error('批注缺少笔迹或文字数组')
  }
  let totalPoints = 0
  const strokes = value.strokes.map((item): AnnotationStroke => {
    if (!item || typeof item !== 'object') throw new Error('批注笔迹格式错误')
    const stroke = item as Record<string, unknown>
    if (stroke.tool !== 'pen' && stroke.tool !== 'highlighter' && stroke.tool !== 'eraser') {
      throw new Error('批注画笔类型不受支持')
    }
    if (typeof stroke.id !== 'string' || typeof stroke.color !== 'string' ||
      typeof stroke.width !== 'number' || !Number.isFinite(stroke.width) ||
      !Array.isArray(stroke.points)) throw new Error('批注笔迹字段不完整')
    const points = stroke.points.map((point): AnnotationPoint => {
      if (!Array.isArray(point) || point.length !== 2 || !finite01(point[0]) || !finite01(point[1])) {
        throw new Error('批注包含无效坐标')
      }
      return [point[0], point[1]]
    })
    totalPoints += points.length
    return {
      id: stroke.id,
      tool: stroke.tool,
      color: stroke.color,
      width: stroke.width,
      points,
    }
  })
  if (strokes.length > ANNOTATION_LIMITS.strokes || totalPoints > ANNOTATION_LIMITS.totalPoints) {
    throw new Error('批注笔迹超过数量上限')
  }
  const textNotes = value.textNotes.map((item): AnnotationTextNote => {
    if (!item || typeof item !== 'object') throw new Error('文字批注格式错误')
    const note = item as Record<string, unknown>
    if (typeof note.id !== 'string' || !finite01(note.x) || !finite01(note.y) ||
      typeof note.text !== 'string' || typeof note.color !== 'string' ||
      typeof note.fontSize !== 'number' || !Number.isFinite(note.fontSize)) {
      throw new Error('文字批注字段不完整')
    }
    return {
      id: note.id,
      x: note.x,
      y: note.y,
      text: note.text,
      color: note.color,
      fontSize: note.fontSize,
    }
  })
  return {
    ...value,
    canvas: {
      version: 1,
      width: canvas.width,
      height: canvas.height,
      transform: 'normalized-v1',
    },
    strokes,
    textNotes,
  } as AnnotationDoc
}

/** 稳定定位键：任何一项不同都不会共享同一份批注。 */
export function scopeKey(scope: AnnotationScope): string {
  return JSON.stringify([
    scope.paperGid,
    scope.recordGid,
    scope.questionGid,
    scope.pageKey,
    scope.lessonStep,
    scope.contentFingerprint,
  ])
}

export function sameScope(a: AnnotationScope, b: AnnotationScope): boolean {
  return scopeKey(a) === scopeKey(b)
}

/** FNV-1a 双 32 位摘要；只用于旧记录缺少快照时的稳定定位，不冒充服务端 SHA-256。 */
export function fallbackFingerprint(value: unknown): string {
  const text = typeof value === 'string' ? value : JSON.stringify(value ?? null)
  let h1 = 0x811c9dc5
  let h2 = 0x9e3779b9
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i)
    h1 ^= code
    h1 = Math.imul(h1, 0x01000193)
    h2 ^= code + i
    h2 = Math.imul(h2, 0x85ebca6b)
  }
  return `${(h1 >>> 0).toString(16).padStart(8, '0')}${(h2 >>> 0).toString(16).padStart(8, '0')}`
    .repeat(4)
    .slice(0, 64)
}

export function hashText(value: string): string {
  return fallbackFingerprint(value).slice(0, 16)
}

/** 将指针的客户区坐标换算为整页归一化坐标；getBoundingClientRect 已包含 CSS 缩放。 */
export function normalizedPoint(
  clientX: number,
  clientY: number,
  rect: Pick<DOMRect, 'left' | 'top' | 'width' | 'height'>,
): AnnotationPoint {
  if (!(rect.width > 0 && rect.height > 0)) return [0, 0]
  return [
    Math.min(1, Math.max(0, (clientX - rect.left) / rect.width)),
    Math.min(1, Math.max(0, (clientY - rect.top) / rect.height)),
  ]
}

/** 橡皮按页面实际像素距离命中整条笔迹，避免宽高不同导致横向/纵向手感不一致。 */
export function strokeNearPoint(
  stroke: AnnotationStroke,
  point: AnnotationPoint,
  pageHeight: number,
  radius: number,
): boolean {
  const x = point[0] * 1000
  const y = point[1] * pageHeight
  const r2 = radius * radius
  for (let i = 1; i < stroke.points.length; i += 1) {
    const a = stroke.points[i - 1]
    const b = stroke.points[i]
    const ax = a[0] * 1000
    const ay = a[1] * pageHeight
    const bx = b[0] * 1000
    const by = b[1] * pageHeight
    const dx = bx - ax
    const dy = by - ay
    const length2 = dx * dx + dy * dy
    const t = length2 === 0 ? 0 : Math.min(1, Math.max(0, ((x - ax) * dx + (y - ay) * dy) / length2))
    const px = ax + dx * t
    const py = ay + dy * t
    if ((x - px) ** 2 + (y - py) ** 2 <= r2) return true
  }
  if (stroke.points.length === 1) {
    const only = stroke.points[0]
    return (x - only[0] * 1000) ** 2 + (y - only[1] * pageHeight) ** 2 <= r2
  }
  return false
}

export function createId(prefix: string): string {
  const random = typeof crypto !== 'undefined' && 'randomUUID' in crypto
    ? crypto.randomUUID().replace(/-/g, '')
    : `${Date.now().toString(36)}${Math.random().toString(36).slice(2)}`
  return `${prefix}-${random}`
}

/** 整个对象平移，超出边界时等量限制位移，避免笔迹变形。 */
export function translateStrokePoints(points: AnnotationPoint[], dx: number, dy: number): AnnotationPoint[] {
  if (!points.length) return []
  const xs = points.map(p => p[0]), ys = points.map(p => p[1])
  const x = Math.max(-Math.min(...xs), Math.min(1 - Math.max(...xs), dx))
  const y = Math.max(-Math.min(...ys), Math.min(1 - Math.max(...ys), dy))
  return points.map(p => [Math.max(0, Math.min(1, p[0] + x)), Math.max(0, Math.min(1, p[1] + y))])
}