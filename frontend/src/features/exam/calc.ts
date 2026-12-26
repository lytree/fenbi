import {webState} from '../../shared/api/web-state'
/**
 * 基础计算练习（docs/18）的纯逻辑层：题型、出题、判题、评价、本地历史与导出图片。
 *
 * 与安卓 `ui/calculation` 共用同一套口径：
 * - 随机数闭区间：min + round(random * (max - min))；
 * - 除法 2 位小数，三位数除四位数 3 位且按百分数输入；
 * - 容差 1% / 3% / 5%，其余精确；只有全对才按用时给优秀/良好/合格。
 */

export type CalculationKindId =
  | 'two-digit-add-sub'
  | 'round-hundred-sub'
  | 'three-digit-add'
  | 'three-digit-sub'
  | 'three-digit-add-sub'
  | 'multi-add'
  | 'mixed-add-sub'
  | 'two-by-one'
  | 'three-by-one'
  | 'two-by-eleven'
  | 'two-by-fifteen'
  | 'two-by-two'
  | 'three-by-one-div'
  | 'three-by-two-div'
  | 'multiply-estimate'
  | 'five-by-three-div'
  | 'three-by-four-div'
  | 'custom-standard'
  | 'custom-power'

export interface CalculationKind {
  id: CalculationKindId
  title: string
  custom?: boolean
}

export const CALCULATION_KINDS: CalculationKind[] = [
  { id: 'two-digit-add-sub', title: '两位数加减' },
  { id: 'round-hundred-sub', title: '凑整百练习' },
  { id: 'three-digit-add', title: '三位数加法' },
  { id: 'three-digit-sub', title: '三位数减法' },
  { id: 'three-digit-add-sub', title: '三位数加减' },
  { id: 'multi-add', title: '多数相加' },
  { id: 'mixed-add-sub', title: '混合加减' },
  { id: 'two-by-one', title: '两位数乘一位数' },
  { id: 'three-by-one', title: '三位数乘一位数' },
  { id: 'two-by-eleven', title: '两位数乘11' },
  { id: 'two-by-fifteen', title: '两位数乘15' },
  { id: 'two-by-two', title: '两位数乘两位数' },
  { id: 'three-by-one-div', title: '三位数除一位数' },
  { id: 'three-by-two-div', title: '三位数除两位数' },
  { id: 'multiply-estimate', title: '乘法估算' },
  { id: 'five-by-three-div', title: '五位数除三位数' },
  { id: 'three-by-four-div', title: '三位数除四位数' },
  { id: 'custom-standard', title: '自定义', custom: true },
  { id: 'custom-power', title: '自定义幂运算', custom: true },
]

export type SessionSize = 'fast' | 'normal' | 'custom'
export const SESSION_SIZE_COUNT: Record<Exclude<SessionSize, 'custom'>, number> = {
  fast: 10,
  normal: 15,
}
export const CUSTOM_COUNT_MIN = 5
export const CUSTOM_COUNT_MAX = 100
export const MAX_EXPORT = 75

export type KeyboardMode = 'normal' | 'reversed' | 'random'
export const KEYBOARD_LABEL: Record<KeyboardMode, string> = {
  normal: '正序',
  reversed: '倒序',
  random: '乱序',
}

export type CustomOperator = '+' | '-' | '×' | '÷'
export const CUSTOM_OPERATORS: CustomOperator[] = ['+', '-', '×', '÷']

export type SecondOperand =
  | { mode: 'digits'; digits: number }
  | { mode: 'fixed'; value: number }
  | { mode: 'range'; min: number; max: number }

export type PowerMode = 'square' | 'cube'

export type CustomSpec =
  | {
      type: 'standard'
      firstDigits: number
      operators: CustomOperator[]
      second: SecondOperand
    }
  | {
      type: 'power'
      baseDigits: number
      baseMin?: number
      baseMax?: number
      modes: PowerMode[]
    }

export const DEFAULT_STANDARD_SPEC: CustomSpec = {
  type: 'standard',
  firstDigits: 2,
  operators: ['+'],
  second: { mode: 'digits', digits: 2 },
}

export const DEFAULT_POWER_SPEC: CustomSpec = {
  type: 'power',
  baseDigits: 2,
  modes: ['square'],
}

export type CalcTolerance = { kind: 'exact' } | { kind: 'percent'; ratio: number }
export interface TimeTargets {
  pass: number
  good: number
  excellent: number
}

export type Evaluation = 'excellent' | 'good' | 'pass' | 'keep-going'
export const EVALUATION_LABEL: Record<Evaluation, string> = {
  excellent: '优秀',
  good: '良好',
  pass: '合格',
  'keep-going': '加油',
}

export interface CalcQuestion {
  id: string
  kind: CalculationKindId
  display: string
  title: string
  correctValue: number
  decimals: number
  percentInput: boolean
  tolerance: CalcTolerance
  targets?: TimeTargets
}

export interface CalcAnswerRecord {
  display: string
  userAnswer: string
  correctAnswer: string
  isCorrect: boolean
  durationMs: number
  /** 来自跨端事实，旧记录可缺失；未知不显示为错误。 */
  studyResult?: 'correct' | 'wrong' | 'unanswered' | 'unknown'
}

export interface CalcSessionRecord {
  id: string
  finishedAt: string
  kind: CalculationKindId
  title: string
  answered: number
  correct: number
  accuracy: number
  timeSeconds: number
  evaluation: Evaluation
  answers: CalcAnswerRecord[]
  /** 已冻结的场次总数/判分数，旧记录缺失时沿用原展示。 */
  studyTotal?: number
  studyGraded?: number
  studyDurationKnown?: boolean
  studyGradeAvailable?: boolean
}

const EXACT: CalcTolerance = { kind: 'exact' }
const percent = (ratio: number): CalcTolerance => ({ kind: 'percent', ratio })

export function timeTargetsOf(kind: CalculationKindId): TimeTargets | undefined {
  switch (kind) {
    case 'two-digit-add-sub':
    case 'round-hundred-sub':
      return { pass: 2.8, good: 2.2, excellent: 1.8 }
    case 'three-digit-add':
    case 'three-digit-sub':
    case 'two-by-one':
    case 'three-by-one-div':
    case 'two-by-eleven':
    case 'two-by-fifteen':
      return { pass: 3.8, good: 3.0, excellent: 2.4 }
    case 'three-digit-add-sub':
      return { pass: 4.0, good: 3.2, excellent: 2.6 }
    case 'three-by-one':
      return { pass: 6.0, good: 5.0, excellent: 4.0 }
    case 'mixed-add-sub':
      return { pass: 4.2, good: 3.4, excellent: 2.8 }
    case 'multiply-estimate':
      return { pass: 4.8, good: 4.0, excellent: 3.2 }
    case 'two-by-two':
    case 'multi-add':
    case 'three-by-two-div':
    case 'five-by-three-div':
    case 'three-by-four-div':
      return { pass: 9.0, good: 7.5, excellent: 6.0 }
    default:
      return undefined
  }
}

export function formatHms(seconds: number): string {
  const safe = Math.max(0, Math.floor(seconds))
  return `${Math.floor(safe / 3600)}:${Math.floor((safe % 3600) / 60)}:${safe % 60}`
}

export function formatValue(value: number, decimals: number): string {
  return value.toFixed(decimals)
}

export function correctText(question: CalcQuestion): string {
  return formatValue(question.correctValue, question.decimals)
}

export function evaluateSession(
  correct: number,
  answered: number,
  timeSeconds: number,
  targets?: TimeTargets,
): Evaluation {
  if (answered <= 0 || correct < answered || !targets) return 'keep-going'
  if (timeSeconds <= targets.excellent * answered) return 'excellent'
  if (timeSeconds <= targets.good * answered) return 'good'
  if (timeSeconds <= targets.pass * answered) return 'pass'
  return 'keep-going'
}

export function cleanAnswer(raw: string): string {
  return raw.trim().replace(/[,，%％\s]/g, '')
}

export function judge(raw: string, question: CalcQuestion): boolean {
  const cleaned = cleanAnswer(raw)
  if (!cleaned || cleaned === '-' || cleaned === '.' || cleaned === '-.') return false
  let value = Number(cleaned)
  if (!Number.isFinite(value)) return false
  if (question.percentInput) value /= 100
  const factor = 10 ** question.decimals
  const rounded = Math.round(value * factor) / factor
  const correct = Math.round(question.correctValue * factor) / factor
  if (question.tolerance.kind === 'exact') {
    return Math.abs(rounded - correct) < 0.5 / factor
  }
  const ratio = question.tolerance.ratio
  return rounded >= correct * (1 - ratio) - 1e-9 && rounded <= correct * (1 + ratio) + 1e-9
}

export function kindTitle(kind: CalculationKindId): string {
  return CALCULATION_KINDS.find((item) => item.id === kind)?.title ?? '基础计算'
}

// ---------------------------------------------------------------- 出题

function rand(min: number, max: number): number {
  if (max <= min) return min
  return min + Math.round(Math.random() * (max - min))
}

let seq = 0
function nextId(): string {
  seq += 1
  return `calc-${Date.now()}-${seq}`
}

function digitsRange(digits: number): [number, number] {
  switch (Math.min(4, Math.max(1, Math.trunc(digits)))) {
    case 1:
      return [1, 9]
    case 2:
      return [10, 99]
    case 3:
      return [100, 999]
    default:
      return [1000, 9999]
  }
}

function binary(
  kind: CalculationKindId,
  title: string,
  a: number,
  b: number,
  op: '+' | '-' | '×' | '÷',
  options: { tolerance?: CalcTolerance; decimals?: number; percentInput?: boolean } = {},
): CalcQuestion {
  let value = 0
  if (op === '+') value = a + b
  else if (op === '-') value = a - b
  else if (op === '×') value = a * b
  else value = a / b
  return {
    id: nextId(),
    kind,
    display: `${a} ${op} ${b} =`,
    title,
    correctValue: value,
    decimals: options.decimals ?? 2,
    percentInput: options.percentInput ?? false,
    tolerance: options.tolerance ?? EXACT,
    targets: timeTargetsOf(kind),
  }
}

function randomMagnitude(): number {
  return rand(1, 3) === 1 ? rand(10, 99) : rand(1, 2) === 1 ? rand(100, 999) : rand(1000, 9999)
}

function generatePreset(kind: CalculationKindId): CalcQuestion {
  const title = kindTitle(kind)
  switch (kind) {
    case 'two-digit-add-sub': {
      const a = rand(11, 99)
      const b = rand(11, 99)
      return binary(kind, title, a, b, a > b ? '-' : '+')
    }
    case 'round-hundred-sub': {
      let a = 100
      let b = rand(30, 89)
      const t = rand(1, 4)
      const s = rand(1, 8)
      if (t !== 1) {
        a += 100 * s
        b += 100 * s
      }
      return binary(kind, title, a, b, '-')
    }
    case 'three-digit-add':
      return binary(kind, title, rand(101, 999), rand(101, 999), '+')
    case 'three-digit-sub': {
      // 小程序：b=rand(1,898)，a=rand(101,999-b)，显示 a+b 作被减数、a 作减数
      const b = rand(1, 898)
      const a = rand(101, 999 - b)
      return binary(kind, title, a + b, a, '-')
    }
    case 'three-digit-add-sub': {
      const a = rand(101, 999)
      const b = rand(101, 999)
      return binary(kind, title, a, b, a > b ? '-' : '+')
    }
    case 'multi-add': {
      const a = rand(10, 99)
      const b = rand(10, 99)
      const c = rand(10, 99)
      const d = rand(10, 99)
      return {
        id: nextId(),
        kind,
        display: `${a} + ${b} + ${c} + ${d} =`,
        title,
        correctValue: a + b + c + d,
        decimals: 2,
        percentInput: false,
        tolerance: EXACT,
        targets: timeTargetsOf(kind),
      }
    }
    case 'mixed-add-sub':
      return binary(kind, title, randomMagnitude(), randomMagnitude(), Math.random() < 0.5 ? '+' : '-')
    case 'two-by-one':
      return binary(kind, title, rand(11, 99), rand(2, 9), '×')
    case 'three-by-one':
      return binary(kind, title, rand(100, 999), rand(2, 9), '×')
    case 'two-by-eleven':
      return binary(kind, title, rand(11, 99), 11, '×')
    case 'two-by-fifteen':
      return binary(kind, title, rand(11, 99), 15, '×')
    case 'two-by-two':
      return binary(kind, title, rand(11, 99), rand(11, 99), '×')
    case 'three-by-one-div':
      return binary(kind, title, rand(101, 999), rand(2, 9), '÷', { tolerance: percent(0.01) })
    case 'three-by-two-div':
      return binary(kind, title, rand(101, 999), rand(11, 99), '÷', { tolerance: percent(0.03) })
    case 'multiply-estimate':
      return binary(kind, title, rand(11, 99), rand(11, 99), '×', { tolerance: percent(0.05) })
    case 'five-by-three-div':
      return binary(kind, title, rand(10001, 99999), rand(101, 999), '÷', { tolerance: percent(0.03) })
    case 'three-by-four-div':
      return binary(kind, title, rand(101, 999), rand(1000, 9999), '÷', {
        tolerance: percent(0.03),
        decimals: 3,
        percentInput: true,
      })
    default:
      throw new Error(`未知题型：${kind}`)
  }
}

function secondValue(second: SecondOperand): number {
  if (second.mode === 'digits') {
    const [min, max] = digitsRange(second.digits)
    return rand(min, max)
  }
  if (second.mode === 'fixed') return Math.min(999, Math.max(1, Math.trunc(second.value)))
  const min = Math.max(1, Math.trunc(second.min))
  const max = Math.max(min, Math.trunc(second.max))
  return rand(min, max)
}

export function standardTitle(spec: Extract<CustomSpec, { type: 'standard' }>, op?: CustomOperator): string {
  const first = `${Math.min(4, Math.max(1, spec.firstDigits))}位数`
  const second = spec.second.mode === 'digits'
    ? `${Math.min(4, Math.max(1, spec.second.digits))}位数`
    : spec.second.mode === 'fixed'
      ? String(spec.second.value)
      : `${spec.second.min}~${spec.second.max}`
  const symbol = spec.operators.length > 1 ? spec.operators.join('') : (op ?? spec.operators[0] ?? '+')
  return `${first}${symbol}${second}`
}

export function powerTitle(spec: Extract<CustomSpec, { type: 'power' }>, mode?: PowerMode): string {
  const suffix = spec.modes.length > 1 ? '混合幂次' : (mode ?? spec.modes[0]) === 'cube' ? '立方' : '平方'
  if (spec.baseMin != null || spec.baseMax != null) {
    return `${spec.baseMin ?? 1}~${spec.baseMax ?? 9999}${suffix}`
  }
  return `${Math.min(4, Math.max(1, spec.baseDigits))}位数${suffix}`
}

export function describeSpec(spec: CustomSpec): string {
  return spec.type === 'standard'
    ? standardTitle(spec, spec.operators[0])
    : powerTitle(spec, spec.modes[0])
}

function generateCustomStandard(spec: Extract<CustomSpec, { type: 'standard' }>): CalcQuestion {
  const [firstMin, firstMax] = digitsRange(spec.firstDigits)
  let a = rand(firstMin, firstMax)
  const operators = spec.operators.length ? spec.operators : (['+'] as CustomOperator[])
  const op = operators[Math.floor(Math.random() * operators.length)]
  let b = secondValue(spec.second)
  if (op === '-' && a < b) [a, b] = [b, a]
  const value = op === '+' ? a + b : op === '-' ? a - b : op === '×' ? a * b : a / Math.max(1, b)
  const tolerance = op === '×' ? percent(0.05) : op === '÷' ? percent(0.03) : EXACT
  return {
    id: nextId(),
    kind: 'custom-standard',
    display: `${a} ${op} ${b} =`,
    title: standardTitle(spec, op),
    correctValue: value,
    decimals: 2,
    percentInput: false,
    tolerance,
  }
}

function generateCustomPower(spec: Extract<CustomSpec, { type: 'power' }>): CalcQuestion {
  const base = spec.baseMin != null || spec.baseMax != null
    ? rand(Math.max(1, spec.baseMin ?? 1), Math.max(Math.max(1, spec.baseMin ?? 1), spec.baseMax ?? 9999))
    : rand(...digitsRange(spec.baseDigits))
  const modes = spec.modes.length ? spec.modes : (['square'] as PowerMode[])
  const mode = modes[Math.floor(Math.random() * modes.length)]
  return {
    id: nextId(),
    kind: 'custom-power',
    display: `${base}${mode === 'square' ? '²' : '³'} =`,
    title: powerTitle(spec, mode),
    correctValue: mode === 'square' ? base ** 2 : base ** 3,
    decimals: 0,
    percentInput: false,
    tolerance: EXACT,
  }
}

export function generateQuestions(
  kind: CalculationKindId,
  count: number,
  custom?: CustomSpec,
): CalcQuestion[] {
  const total = Math.min(100, Math.max(1, Math.trunc(count)))
  return Array.from({ length: total }, () => {
    if (kind === 'custom-standard') {
      return generateCustomStandard(
        custom?.type === 'standard' ? custom : (DEFAULT_STANDARD_SPEC as Extract<CustomSpec, { type: 'standard' }>),
      )
    }
    if (kind === 'custom-power') {
      return generateCustomPower(
        custom?.type === 'power' ? custom : (DEFAULT_POWER_SPEC as Extract<CustomSpec, { type: 'power' }>),
      )
    }
    return generatePreset(kind)
  })
}

// ---------------------------------------------------------------- 历史

const HISTORY_KEY = 'fenbi.calc.history.v1'
const STANDARD_HISTORY_KEY = 'fenbi.calc.custom.standard.v1'
const POWER_HISTORY_KEY = 'fenbi.calc.custom.power.v1'
const HISTORY_LIMIT = 200
const QUESTION_LIMIT = 1500
const CUSTOM_LIMIT = 8

function readJson<T>(key: string, fallback: T): T {
  try {
    const raw = webState.getItem(key)
    return raw ? JSON.parse(raw) as T : fallback
  } catch {
    return fallback
  }
}

function writeJson(key: string, value: unknown): void {
  try {
    webState.setItem(key, JSON.stringify(value))
  } catch {
    /* 存储满了或隐私模式：练习本身不阻塞 */
  }
}

export function loadCalcHistory(): CalcSessionRecord[] {
  const rows = readJson<CalcSessionRecord[]>(HISTORY_KEY, [])
  return Array.isArray(rows) ? rows.filter((row) => row && typeof row.answered === 'number') : []
}

export function saveCalcSession(record: CalcSessionRecord): CalcSessionRecord[] {
  const list = [record, ...loadCalcHistory()]
  let total = list.reduce((sum, row) => sum + (row.answered || 0), 0)
  while (total > QUESTION_LIMIT && list.length > 1) {
    total -= list[list.length - 1].answered || 0
    list.pop()
  }
  while (list.length > HISTORY_LIMIT) list.pop()
  writeJson(HISTORY_KEY, list)
  return list
}

export function clearCalcHistory(): void {
  try {
    webState.removeItem(HISTORY_KEY)
  } catch {
    /* ignore */
  }
}

export function loadCustomHistory(type: 'standard'): Extract<CustomSpec, { type: 'standard' }>[]
export function loadCustomHistory(type: 'power'): Extract<CustomSpec, { type: 'power' }>[]
export function loadCustomHistory(type: 'standard' | 'power'): CustomSpec[]
export function loadCustomHistory(type: 'standard' | 'power'): CustomSpec[] {
  const key = type === 'standard' ? STANDARD_HISTORY_KEY : POWER_HISTORY_KEY
  const rows = readJson<CustomSpec[]>(key, [])
  return Array.isArray(rows) ? rows.filter((row) => row && row.type === type) : []
}

export function saveCustomHistory(spec: CustomSpec): void {
  const key = spec.type === 'standard' ? STANDARD_HISTORY_KEY : POWER_HISTORY_KEY
  const rows = loadCustomHistory(spec.type)
  const next = [spec, ...rows.filter((row) => JSON.stringify(row) !== JSON.stringify(spec))]
    .slice(0, CUSTOM_LIMIT)
  writeJson(key, next)
}

export function nowText(date = new Date()): string {
  const pad = (n: number) => String(n)
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`
}

// ---------------------------------------------------------------- 导出图片

const SHEET_WIDTH = 794
const SHEET_HEIGHT = 1123

/** 画一张 794×1123 的练习图（浏览器 / 测试环境都可用） */
export function buildCalcSheet(title: string, questions: CalcQuestion[]): HTMLCanvasElement {
  const list = questions.slice(0, MAX_EXPORT)
  const canvas = document.createElement('canvas')
  canvas.width = SHEET_WIDTH
  canvas.height = SHEET_HEIGHT
  const ctx = canvas.getContext('2d')
  if (!ctx) return canvas
  ctx.fillStyle = '#ffffff'
  ctx.fillRect(0, 0, SHEET_WIDTH, SHEET_HEIGHT)

  const font = '"PingFang SC", "Microsoft YaHei", "Noto Sans CJK SC", system-ui, sans-serif'
  const margin = 48

  ctx.save()
  ctx.translate(SHEET_WIDTH / 2, SHEET_HEIGHT / 2)
  ctx.rotate(-Math.PI / 8)
  ctx.fillStyle = 'rgba(31, 36, 48, 0.07)'
  ctx.font = `700 64px ${font}`
  ctx.textAlign = 'center'
  ctx.fillText('基础计算练习', 0, -40)
  ctx.fillText('基础计算练习', 0, 60)
  ctx.restore()

  ctx.textAlign = 'left'
  ctx.fillStyle = '#1f2430'
  ctx.font = `700 34px ${font}`
  ctx.fillText('基础计算练习', margin, 66)
  ctx.fillStyle = '#5b4bc4'
  ctx.font = `700 20px ${font}`
  ctx.fillText(`口算练习题 - ${title}`, margin, 104)

  const targets = list[0]?.targets
  ctx.fillStyle = '#6b7280'
  ctx.font = `15px ${font}`
  if (targets && list.length) {
    const n = list.length
    ctx.fillText(
      `建议用时  合格：${trim(targets.pass * n)}s   良好：${trim(targets.good * n)}s   优秀：${trim(targets.excellent * n)}s`,
      margin,
      136,
    )
  }
  const tolerance = list[0]?.tolerance
  const toleranceText = tolerance?.kind === 'percent' ? `允许误差：±${Math.round(tolerance.ratio * 100)}%` : '精确判题'
  const percentNote = list[0]?.percentInput ? '   ·   按百分数输入（如 25 表示 0.25）' : ''
  ctx.fillText(`${toleranceText}${percentNote}`, margin, 160)

  const cols = 3
  const colWidth = (SHEET_WIDTH - margin * 2) / cols
  const rows = Math.max(1, Math.ceil(list.length / cols))
  const qTop = 196
  const qArea = 590
  const rowH = Math.min(30, qArea / rows)
  ctx.fillStyle = '#1f2430'
  ctx.font = `${Math.min(18, rowH * 0.76)}px ${font}`
  list.forEach((q, i) => {
    const x = margin + (i % cols) * colWidth
    const y = qTop + Math.floor(i / cols) * rowH + rowH * 0.72
    ctx.fillText(`(${i + 1}) ${q.display}`, x, y)
  })

  const lineY = 822
  ctx.strokeStyle = '#d8d5e6'
  ctx.lineWidth = 1.5
  ctx.beginPath()
  ctx.moveTo(margin, lineY)
  ctx.lineTo(SHEET_WIDTH - margin, lineY)
  ctx.stroke()

  ctx.fillStyle = '#5b4bc4'
  ctx.font = `700 16px ${font}`
  ctx.fillText('参考答案：', margin, lineY + 30)

  const ansCols = 6
  const ansColWidth = (SHEET_WIDTH - margin * 2) / ansCols
  const ansRows = Math.max(1, Math.ceil(list.length / ansCols))
  const ansTop = lineY + 50
  const ansRowH = Math.min(30, (SHEET_HEIGHT - ansTop - 24) / ansRows)
  ctx.fillStyle = '#1f2430'
  ctx.font = `${Math.min(14, ansRowH * 0.74)}px ${font}`
  list.forEach((q, i) => {
    const x = margin + (i % ansCols) * ansColWidth
    const y = ansTop + Math.floor(i / ansCols) * ansRowH + ansRowH * 0.72
    ctx.fillText(`${i + 1}. ${correctText(q)}`, x, y)
  })

  return canvas
}

/** 生成并触发浏览器下载，返回文件名 */
export function downloadCalcSheet(title: string, questions: CalcQuestion[]): string {
  const canvas = buildCalcSheet(title, questions)
  const fileName = `基础计算练习_${title.replace(/[\\/:*?"<>|\s]+/g, '_')}.png`
  const link = document.createElement('a')
  link.download = fileName
  link.href = canvas.toDataURL('image/png')
  link.click()
  return fileName
}

function trim(value: number): string {
  return value.toFixed(1).replace(/\.0$/, '')
}
