import {poemProjection} from './poem-inline'
import {clozeChoices} from './cloze-choices'
import { translationSentences } from './translation-sentences'
/**
 * 结构化作答 / 评分规格的解析与校验。
 *
 * 规则与 `tools/qbank-mcp/src/schema.ts`、Android `DisciplineSpecValidator` 对齐：
 * 枚举只在这里定义一次，Web 表单、问题面板与测试都复用。
 * 未知字段一律原样保留（旧题、后续新增键不丢）。
 */
import type { Question } from '../../types'

export type SpecObject = Record<string, unknown>

export interface SpecIssue {
  level: 'error' | 'warn'
  message: string
}

export const RESPONSE_KINDS = [
  'single', 'multi', 'judge', 'text', 'blanks', 'number', 'longText', 'handwriting', 'match', 'order', 'subjective',
] as const
export type ResponseKind = (typeof RESPONSE_KINDS)[number]

/** 长文/手写/主观作答共用的长文容器类型；三端统一按并集识别。 */
export function isLongTextKind(kind: unknown): boolean {
  return kind === 'longText' || kind === 'handwriting' || kind === 'subjective'
}

export const TASK_KINDS = [
  'general', 'summary', 'analysis', 'countermeasure', 'application',
  'essay', 'translation', 'appreciation', 'calculation', 'proof',
] as const

export const GRADING_MODES = ['auto', 'per_blank', 'manual', 'rubric'] as const

export const INPUT_MODES = ['text', 'handwriting'] as const

export const CHAR_COUNT_MODES = ['including_punctuation', 'excluding_punctuation'] as const

/** 长文计数单位：默认按字；英语写作/翻译可按英文词计数（`countUnit`）。 */
export const COUNT_UNITS = ['chars', 'words'] as const
export type CountUnit = (typeof COUNT_UNITS)[number]

export const GRID_COLS_MIN = 10
export const GRID_COLS_MAX = 40
export const GRID_COLS_DEFAULT = 20

export const TOLERANCE_MODES = ['abs_or_rel', 'abs', 'rel'] as const

export const RESPONSE_KIND_LABEL: Record<string, string> = {
  single: '单选',
  multi: '多选',
  judge: '判断',
  text: '文本',
  blanks: '多空填空',
  number: '数值',
  longText: '长文 / 主观',
  handwriting: '手写',
  match: '配对',
  order: '排序',
  subjective: '主观',
}

export const TASK_KIND_LABEL: Record<string, string> = {
  general: '通用',
  summary: '概括',
  analysis: '分析',
  countermeasure: '对策',
  application: '应用文',
  essay: '议论文',
  translation: '翻译',
  appreciation: '赏析',
  calculation: '计算',
  proof: '证明',
}

export const GRADING_MODE_LABEL: Record<string, string> = {
  auto: '自动判分',
  per_blank: '按空给分',
  manual: '人工评分',
  rubric: '量表评分',
}

function isPlainObject(value: unknown): value is SpecObject {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

/** 把对象 / JSON 字符串解析成规格对象；空白视为空对象，非法返回 null。 */
export function specObject(value: unknown): SpecObject | null {
  if (value === undefined || value === null) return {}
  if (typeof value === 'string') {
    if (!value.trim()) return {}
    try {
      const parsed: unknown = JSON.parse(value)
      return isPlainObject(parsed) ? parsed : null
    } catch {
      return null
    }
  }
  return isPlainObject(value) ? value : null
}

/** JSON 语法层面的错误；空串或合法对象返回空串。 */
export function specSyntaxError(value: unknown): string {
  if (value === undefined || value === null) return ''
  if (typeof value !== 'string') return isPlainObject(value) ? '' : '规格必须是 JSON 对象'
  if (!value.trim()) return ''
  try {
    const parsed: unknown = JSON.parse(value)
    return isPlainObject(parsed) ? '' : '规格必须是 JSON 对象'
  } catch (e) {
    return `JSON 格式有误：${e instanceof Error ? e.message : '无法解析'}`
  }
}

/** 文本框展示：对象缩进美化，字符串原样保留（输入中不打断用户）。 */
export function specText(value: unknown): string {
  if (value === undefined || value === null) return ''
  if (typeof value === 'string') return value
  try {
    return JSON.stringify(value, null, 2)
  } catch {
    return String(value)
  }
}

/** 取题目当前生效的规格：新字段优先，旧字段别名兜底。 */
export function responseSpecOf(q: Pick<Question, 'responseSpec' | 'responseJson'>): unknown {
  return q.responseSpec ?? q.responseJson ?? null
}

export function gradingSpecOf(q: Pick<Question, 'gradingSpec' | 'gradingJson'>): unknown {
  return q.gradingSpec ?? q.gradingJson ?? null
}

/** 规格是否等于空对象（旧题懒推导）。 */
export function isEmptySpec(value: unknown): boolean {
  const obj = specObject(value)
  return !obj || Object.keys(obj).length === 0
}

/** 去掉空值后的对象；全空返回 null，避免写入 `{}` 改变旧题口径。 */
function compact(obj: SpecObject): SpecObject | null {
  const out: SpecObject = {}
  for (const [key, value] of Object.entries(obj)) {
    if (value === undefined || value === null) continue
    if (typeof value === 'string' && !value.trim()) continue
    if (Array.isArray(value) && value.length === 0) continue
    if (isPlainObject(value) && Object.keys(value).length === 0) continue
    out[key] = value
  }
  return Object.keys(out).length ? out : null
}

function withPatch(base: SpecObject | null, patch: SpecObject): SpecObject | null {
  const next = { ...(base ?? {}), ...patch }
  for (const key of Object.keys(patch)) {
    const value = patch[key]
    if (value === undefined || value === null || value === '') delete next[key]
  }
  return compact(next)
}

export function patchResponseSpec(value: unknown, patch: SpecObject): SpecObject | null {
  return withPatch(specObject(value), patch)
}

export function patchGradingSpec(value: unknown, patch: SpecObject): SpecObject | null {
  return withPatch(specObject(value), patch)
}

/* ------------------------------------------------------------------ 条目列表 */

export interface SpecItem {
  id: string
  text: string
}

export function specItems(value: unknown): SpecItem[] {
  if (!Array.isArray(value)) return []
  return value.flatMap((entry) => {
    if (typeof entry === 'string') return entry.trim() ? [{ id: entry.trim(), text: entry }] : []
    if (!isPlainObject(entry)) return []
    const id = typeof entry.id === 'string' ? entry.id.trim() : ''
    const text = typeof (entry.text ?? entry.content) === 'string'
      ? String(entry.text ?? entry.content)
      : ''
    return id || text ? [{ id, text }] : []
  })
}

export function itemsToSpec(items: SpecItem[]): { id: string; text: string }[] {
  return items
    .map((item) => ({ id: item.id.trim(), text: item.text }))
    .filter((item) => item.id || item.text)
}

/* ------------------------------------------------------------------ 多空答案 */

/** 与 Web 判分和 Android BlankAnswerCodec 对齐，单个 | 属于同一空的备选。 */
export function splitAnswerBlanks(answer: string): string[] {
  const raw = answer ?? ''
  if (!raw.trim()) return []
  return (raw.includes('||') ? raw.split('||') : raw.split(/\r?\n|；|;/)).map(part => part.trim())
}

export function joinAnswerBlanks(parts: string[]): string {
  return parts.join('||')
}

/** 可参与比较的非空答案数。 */
export function answerBlankCount(answer: string): number {
  return splitAnswerBlanks(answer).filter((part) => part.length > 0).length
}

/* ------------------------------------------------------------------ 校验 */

function addIssue(out: SpecIssue[], level: SpecIssue['level'], message: string) {
  out.push({ level, message })
}

function finiteNonNegative(out: SpecIssue[], obj: SpecObject, key: string, label: string) {
  const value = obj[key]
  if (value === undefined) return
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) {
    addIssue(out, 'error', `${label}必须是有限非负数`)
  }
}

function validateItems(out: SpecIssue[], obj: SpecObject, key: 'lefts' | 'rights' | 'fragments') {
  const raw = obj[key]
  if (raw === undefined) return
  if (!Array.isArray(raw)) {
    addIssue(out, 'error', `${key} 必须是数组`)
    return
  }
  const ids = new Set<string>()
  raw.forEach((entry, index) => {
    if (typeof entry === 'string') {
      if (!entry.trim()) addIssue(out, 'error', `${key}[${index}] 文本不能为空`)
      return
    }
    if (!isPlainObject(entry)) {
      addIssue(out, 'error', `${key}[${index}] 必须是 {id,text} 或非空字符串`)
      return
    }
    const id = typeof entry.id === 'string' ? entry.id.trim() : ''
    const text = typeof (entry.text ?? entry.content) === 'string'
      ? String(entry.text ?? entry.content).trim()
      : ''
    if (!id) addIssue(out, 'error', `${key}[${index}].id 不能为空`)
    if (!text) addIssue(out, 'error', `${key}[${index}].text 不能为空`)
    if (id) {
      if (ids.has(id)) addIssue(out, 'error', `${key} 存在重复 id：${id}`)
      else ids.add(id)
    }
  })
}

/** 依据题型推断默认 kind，用于旧题的空规格展示。 */
export function inferResponseKind(q: Pick<Question, 'type'>): ResponseKind {
  switch (q.type) {
    case 'single': return 'single'
    case 'multi':
    case 'uncertain': return 'multi'
    case 'truefalse': return 'judge'
    case 'fill': return 'blanks'
    case 'subjective': return 'longText'
    case 'match': return 'match'
    case 'order': return 'order'
    default: return 'text'
  }
}

function checkOrderAnswer(out: SpecIssue[], q: Pick<Question, 'answer'>, fragments: SpecItem[]) {
  if (!q.answer.trim() || !fragments.length) return
  let ids: unknown = null
  try {
    ids = JSON.parse(q.answer)
  } catch {
    addIssue(out, 'warn', '排序答案不是 JSON id 数组，App 可能无法还原顺序')
    return
  }
  if (!Array.isArray(ids)) {
    addIssue(out, 'warn', '排序答案不是 JSON id 数组，App 可能无法还原顺序')
    return
  }
  const valid = new Set(fragments.map((item) => item.id))
  const unknown = ids.filter((id) => typeof id !== 'string' || !valid.has(id))
  if (unknown.length) {
    addIssue(out, 'warn', `排序答案里有片段 id 不在 fragments 中：${unknown.map(String).join('、')}`)
  }
}

/**
 * 作答规格校验。返回的问题会并入「校验」面板：
 * error 拦发布，warn 只提示（例如旧题空数未声明、答案与规格空数不一致）。
 */
export function responseSpecIssues(
  value: unknown,
  q: Pick<Question, 'type' | 'answer'> & Partial<Pick<Question,'stem'|'material'>>,
): SpecIssue[] {
  const out: SpecIssue[] = []
  if (value === undefined || value === null || (typeof value === 'string' && !value.trim())) return out
  const obj = specObject(value)
  if (!obj) {
    addIssue(out, 'error', '必须是 JSON 对象或可解析为 JSON 对象的字符串')
    return out
  }
  if (obj.version !== undefined && obj.version !== 1) addIssue(out, 'error', 'version 若存在必须等于 1')
  if (obj.kind !== undefined && !RESPONSE_KINDS.includes(String(obj.kind) as ResponseKind)) {
    addIssue(out, 'error', `kind 非法：${String(obj.kind)}`)
  }
  if (obj.taskKind !== undefined && !TASK_KINDS.includes(String(obj.taskKind) as (typeof TASK_KINDS)[number])) {
    addIssue(out, 'error', `taskKind 非法：${String(obj.taskKind)}`)
  }
  if (obj.translationSentences !== undefined && !translationSentences(obj,q.type,q.stem??'',q.material??'')) {
    addIssue(out, 'error', '翻译分句需要2–30条有效唯一ID，原句必须来自题干或材料；仅适用于普通翻译长文本')
  }
  if (obj.inputModes !== undefined) {
    if (!Array.isArray(obj.inputModes)) {
      addIssue(out, 'error', 'inputModes 必须是数组')
    } else {
      obj.inputModes.forEach((mode, index) => {
        if (!INPUT_MODES.includes(mode as (typeof INPUT_MODES)[number])) {
          addIssue(out, 'error', `inputModes[${index}] 非法：${String(mode)}`)
        }
      })
    }
  }
  const charCount = obj.charCount ?? 'including_punctuation'
  if (!CHAR_COUNT_MODES.includes(String(charCount) as (typeof CHAR_COUNT_MODES)[number])) {
    addIssue(out, 'error', `charCount 非法：${String(charCount)}`)
  }
  if (obj.hardMax !== undefined && typeof obj.hardMax !== 'boolean') {
    addIssue(out, 'error', 'hardMax 必须是布尔值')
  }
  if (obj.countUnit !== undefined && !COUNT_UNITS.includes(String(obj.countUnit) as CountUnit)) {
    addIssue(out, 'error', `countUnit 非法：${String(obj.countUnit)}`)
  }
  if (obj.gridPaper !== undefined && typeof obj.gridPaper !== 'boolean') {
    addIssue(out, 'error', 'gridPaper 必须是布尔值')
  }
  if(obj.poemInline!==undefined&&!poemProjection(obj,{type:q.type,stem:q.stem??"",material:q.material??""}))addIssue(out,"error","诗文文中空位必须与作者确认的遮挡题干、空序和稳定ID一致")
  if(obj.clozeChoices!==undefined&&!clozeChoices(obj,{type:q.type,stem:q.stem??'',material:q.material??''}))addIssue(out,'error','完形候选需明确编号原文、顺序唯一空 ID、每空有效选项；不得从标准答案推断')
  if (obj.cloze !== undefined && typeof obj.cloze !== 'boolean') {
    addIssue(out, 'error', 'cloze 必须是布尔值')
  }
  if (obj.gridCols !== undefined) {
    const cols = obj.gridCols
    if (typeof cols !== 'number' || !Number.isInteger(cols) || cols < GRID_COLS_MIN || cols > GRID_COLS_MAX) {
      addIssue(out, 'error', `gridCols 必须是 ${GRID_COLS_MIN}–${GRID_COLS_MAX} 的整数`)
    }
  }
  if (obj.expectedCount !== undefined) {
    const count = obj.expectedCount
    if (typeof count !== 'number' || !Number.isInteger(count) || count <= 0) {
      addIssue(out, 'error', 'expectedCount 必须是正整数')
    }
  }
  if (obj.blankIds !== undefined) {
    if (!Array.isArray(obj.blankIds)) {
      addIssue(out, 'error', 'blankIds 必须是数组')
    } else {
      const ids = new Set<string>()
      obj.blankIds.forEach((id, index) => {
        if (typeof id !== 'string' || !id.trim()) {
          addIssue(out, 'error', `blankIds[${index}] 不能为空`)
        } else if (ids.has(id)) {
          addIssue(out, 'error', `blankIds 存在重复：${id}`)
        } else ids.add(id)
      })
      if (typeof obj.expectedCount === 'number' && obj.blankIds.length !== obj.expectedCount) {
        addIssue(out, 'error', 'blankIds 数量必须与 expectedCount 一致')
      }
    }
  }
  validateItems(out, obj, 'lefts')
  validateItems(out, obj, 'rights')
  validateItems(out, obj, 'fragments')
  if (obj.kind === 'order' && Array.isArray(obj.fragments) &&
      typeof obj.expectedCount === 'number' && obj.fragments.length !== obj.expectedCount) {
    addIssue(out, 'error', `排序片段数必须与 expectedCount=${obj.expectedCount} 一致`)
  }
  const min = obj.minChars
  const max = obj.maxChars
  if (min !== undefined && (typeof min !== 'number' || !Number.isFinite(min) || min < 0)) {
    addIssue(out, 'error', 'minChars 必须是非负有限数字')
  }
  if (max !== undefined && (typeof max !== 'number' || !Number.isFinite(max) || max < 0)) {
    addIssue(out, 'error', 'maxChars 必须是非负有限数字')
  }
  if (typeof min === 'number' && Number.isFinite(min) &&
      typeof max === 'number' && Number.isFinite(max) && min >= 0 && max >= 0 && min > max) {
    addIssue(out, 'error', 'minChars 不能大于 maxChars')
  }
  if (obj.number !== undefined) {
    if (!isPlainObject(obj.number)) {
      addIssue(out, 'error', 'number 必须是 JSON 对象')
    } else {
      finiteNonNegative(out, obj.number, 'toleranceAbs', 'number.toleranceAbs ')
      finiteNonNegative(out, obj.number, 'toleranceRel', 'number.toleranceRel ')
    }
  }
  finiteNonNegative(out, obj, 'toleranceAbs', 'toleranceAbs ')
  finiteNonNegative(out, obj, 'toleranceRel', 'toleranceRel ')

  // 与题目实际内容的一致性：只给提示，不擅自拆分或改写答案。
  const kind = obj.kind === undefined ? inferResponseKind(q) : String(obj.kind)
  if (kind === 'blanks') {
    const declared = typeof obj.expectedCount === 'number' ? obj.expectedCount : 0
    const actual = answerBlankCount(q.answer)
    if (declared > 0 && actual > 0 && declared !== actual) {
      addIssue(out, 'warn', `答案可解析为 ${actual} 空，规格声明 ${declared} 空`)
    }
  }
  if (kind === 'order' && Array.isArray(obj.fragments)) {
    checkOrderAnswer(out, q, specItems(obj.fragments))
  }
  if (kind === 'match' && obj.lefts === undefined && obj.rights === undefined) {
    addIssue(out, 'warn', '配对题建议声明 lefts / rights，否则 App 无法点选配对')
  }
  if (obj.gridPaper === true) {
    if (String(obj.countUnit ?? 'chars') === 'words') {
      addIssue(out, 'warn', '按词计数时不显示作文格纸')
    }
    if (!(isLongTextKind(kind) || kind === 'text')) {
      addIssue(out, 'warn', '作文格纸仅用于长文 / 主观作答')
    }
  }
  return out
}

/** 评分规格校验。 */
export function gradingSpecIssues(value: unknown): SpecIssue[] {
  const out: SpecIssue[] = []
  if (value === undefined || value === null || (typeof value === 'string' && !value.trim())) return out
  const obj = specObject(value)
  if (!obj) {
    addIssue(out, 'error', '必须是 JSON 对象或可解析为 JSON 对象的字符串')
    return out
  }
  if (obj.version !== undefined && obj.version !== 1) addIssue(out, 'error', 'version 若存在必须等于 1')
  if (obj.mode !== undefined && !GRADING_MODES.includes(String(obj.mode) as (typeof GRADING_MODES)[number])) {
    addIssue(out, 'error', `mode 非法：${String(obj.mode)}`)
  }
  if (obj.keywordHintsOnly !== undefined && typeof obj.keywordHintsOnly !== 'boolean') {
    addIssue(out, 'error', 'keywordHintsOnly 必须是布尔值')
  }
  const rubric = obj.rubric
  if (rubric === undefined) {
    if (obj.mode === 'rubric') addIssue(out, 'warn', '旧逐点模式未配置细则；主观题仍可整题评阅')
    return out
  }
  if (!Array.isArray(rubric)) {
    addIssue(out, 'error', 'rubric 必须是数组')
    return out
  }
  const ids = new Set<string>()
  rubric.forEach((item, index) => {
    if (!isPlainObject(item)) {
      addIssue(out, 'error', `rubric[${index}] 必须是对象`)
      return
    }
    const rawId = item.id
    const id = typeof rawId === 'string' ? rawId.trim() : ''
    if (!id) addIssue(out, 'error', `rubric[${index}].id 不能为空`)
    else if (ids.has(id)) addIssue(out, 'error', `rubric 存在重复 id：${id}`)
    else ids.add(id)
    const maxScore = item.maxScore
    if (typeof maxScore !== 'number' || !Number.isFinite(maxScore) || maxScore <= 0) {
      addIssue(out, 'error', `rubric[${index}].maxScore 必须是有限正数`)
    }
  })
  if (rubric.length > 0 && obj.mode !== undefined && obj.mode !== 'rubric') {
    addIssue(out, 'warn', 'rubric 非空但 mode 不是 rubric，App 可能忽略量表')
  }
  return out
}

/** A complete positive rubric is a scoring basis even without a model answer. */
export function hasCompleteRubric(q: Pick<Question, 'gradingSpec' | 'gradingJson' | 'score'>): boolean {
  const rows = specObject(gradingSpecOf(q))?.rubric
  const full = Number(q.score)
  if (!Array.isArray(rows) || rows.length === 0 || rows.length > 80 ||
      typeof full !== 'number' || !Number.isFinite(full) || full <= 0) return false
  const ids = new Set<string>()
  let sum = 0
  for (const raw of rows) {
    if (!isPlainObject(raw)) return false
    const r = raw
    const id = typeof r.id === 'string' ? r.id.trim() : ''
    const text = (typeof r.text === 'string' && r.text.trim()) || (typeof r.label === 'string' && r.label.trim()) || ''
    const max = r.maxScore
    if (!id || id.length > 160 || ids.has(id) || !text || text.length > 4000 ||
        typeof max !== 'number' || !Number.isFinite(max) || max <= 0) return false
    ids.add(id); sum += max
  }
  return Math.abs(sum - full) <= 1e-7
}
export function hasScoringBasis(q: Question | undefined): boolean {
  if (!q) return false
  return q.type === 'subjective' || !!q.answer.trim()
}

/** Reference-less subjective items can still be scored from their rubric or keywords. */
export function scoringBasisLabel(q: Question): string {
  if (q.answer.trim()) return '有答案'
  if (q.type === 'subjective' && hasCompleteRubric(q)) return '评分量表'
  if (q.type === 'subjective' && q.keywords.trim()) return '评分要点'
  return q.type === 'subjective' ? '人工评阅' : '缺答案'
}

export function referenceAnswerFallback(q: Question): string {
  const basis = scoringBasisLabel(q)
  return basis === '评分量表' ? '按评分量表评阅' : basis === '评分要点' ? '按评分要点评阅' : q.type === 'subjective' ? '无参考答案，可人工评阅' : '待补答案'
}
