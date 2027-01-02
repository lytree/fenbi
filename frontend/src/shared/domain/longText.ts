/**
 * 长文 / 申论 / 语文 / 英语写作与数学步骤的统一字数与提示规则。
 *
 * 与 Android `LongTextAnswer.kt` 保持同一口径：
 * - 默认按去除首尾空白后的 Unicode 字素（grapheme）计数；
 * - `excluding_punctuation` 口径同时去掉标点与空白；
 * - 题目显式声明的字数/口径/硬上限优先，卷级 `configJson` 只补齐未声明的项；
 * - 超过上限默认只提醒、不截断；`hardMax` 为真时才拒绝会使字数超限的整次输入，
 *   但已超限的历史答案仍允许继续删减。
 */
import type { Question } from '../../types'
import { responseSpecOf, specObject } from './spec'
import { normalizeGridCols } from './gridPaper'
import { isEnglishSubject } from './englishInput'

export const CHAR_COUNT_INCLUDING = 'including_punctuation'
export const CHAR_COUNT_EXCLUDING = 'excluding_punctuation'
export const COUNT_UNIT_CHARS = 'chars'
export const COUNT_UNIT_WORDS = 'words'

export interface PaperTextConfig {
  charCount: string
  hardMax: boolean
  /** 卷级默认计数单位；题目显式 `countUnit` 优先。 */
  countUnit: string
}

export interface LongTextRules {
  minChars: number
  maxChars: number
  recommendedChars: number
  hardMax: boolean
  charCount: string
  /** `chars` 按字素；`words` 按英文词（含中文逐字）。 */
  countUnit: string
  /** 作文格纸（仅按字计数时生效）。 */
  gridPaper: boolean
  gridCols: number
  taskKind: string
  languageTask: boolean
  mathTask: boolean
}

export interface LongTextStatus {
  count: number
  overMax: boolean
  belowMin: boolean
  recommendedReached: boolean
}

export const DEFAULT_PAPER_TEXT_CONFIG: PaperTextConfig = {
  charCount: CHAR_COUNT_INCLUDING,
  hardMax: false,
  countUnit: COUNT_UNIT_CHARS,
}

function nonNegativeInt(value: unknown): number {
  const n = Number(value)
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : 0
}

function normalizeCharCount(value: unknown): string {
  return value === CHAR_COUNT_EXCLUDING ? CHAR_COUNT_EXCLUDING : CHAR_COUNT_INCLUDING
}

function normalizeCountUnit(value: unknown): string {
  return value === COUNT_UNIT_WORDS ? COUNT_UNIT_WORDS : COUNT_UNIT_CHARS
}

/** 从卷级 `configJson` / `config` 读取字数口径、计数单位与硬上限；未知字段忽略。 */
export function paperTextConfigFrom(raw: unknown): PaperTextConfig {
  const obj = specObject(raw) ?? {}
  return {
    charCount: normalizeCharCount(obj.charCount),
    hardMax: obj.hardMax === true,
    countUnit: normalizeCountUnit(obj.countUnit),
  }
}

const LANGUAGE_TASKS = new Set([
  'translation', 'appreciation', 'essay', 'summary', 'analysis', 'countermeasure', 'application',
])
const MATH_TASKS = new Set(['calculation', 'proof'])

/** 从题目与卷级配置推导长文规则；缺省不限制字数，主观题默认人工评分。 */
export function longTextRulesFor(
  q: Pick<Question, 'type' | 'subject' | 'responseSpec' | 'responseJson'>,
  paper: PaperTextConfig = DEFAULT_PAPER_TEXT_CONFIG,
): LongTextRules {
  const spec = specObject(responseSpecOf(q)) ?? {}
  const taskRaw = typeof spec.taskKind === 'string' && spec.taskKind ? spec.taskKind : 'general'
  const subject = String(q.subject ?? '')
  const math = subject.includes('数学') || subject.includes('几何') || MATH_TASKS.has(taskRaw)
  const language = subject.includes('语文') || subject.includes('英语') ||
    (LANGUAGE_TASKS.has(taskRaw) && !math)
  const countUnit = normalizeCountUnit(spec.countUnit !== undefined ? spec.countUnit : paper.countUnit)
  return {
    minChars: nonNegativeInt(spec.minChars),
    maxChars: nonNegativeInt(spec.maxChars),
    recommendedChars: nonNegativeInt(spec.recommendedChars),
    hardMax: typeof spec.hardMax === 'boolean' ? spec.hardMax : paper.hardMax,
    charCount: spec.charCount !== undefined ? normalizeCharCount(spec.charCount) : paper.charCount,
    countUnit,
    // 按词计数时不显示格纸；格纸只来自题目规格，不随卷级扩散到所有长文。
    gridPaper: spec.gridPaper === true && countUnit !== COUNT_UNIT_WORDS,
    gridCols: normalizeGridCols(spec.gridCols),
    taskKind: taskRaw,
    languageTask: language && !math,
    mathTask: math,
  }
}

const PUNCTUATION = /[\p{P}\s]+/gu
const CJK_CHAR = /[\u3400-\u4DBF\u4E00-\u9FFF\uF900-\uFAFF]/g
const LATIN_WORD = /[\p{L}\p{N}]+(?:['’-][\p{L}\p{N}]+)*/gu

/** 与 Android `LongTextAnswer.count` 一致的字数统计。 */
export function countLongText(text: string, excludingPunctuation = false): number {
  const normalized = (text ?? '').trim()
  if (!normalized) return 0
  const source = excludingPunctuation ? normalized.replace(PUNCTUATION, '') : normalized
  if (!source) return 0
  const Segmenter = (Intl as unknown as {
    Segmenter?: new (locale?: string, options?: { granularity: string }) => {
      segment(input: string): Iterable<{ segment: string }>
    }
  }).Segmenter
  if (Segmenter) {
    let count = 0
    for (const part of new Segmenter('zh', { granularity: 'grapheme' }).segment(source)) {
      if (part.segment) count += 1
    }
    return count
  }
  return Array.from(source).length
}

/**
 * 英文词数：连续字母/数字（可含撇号、连字符）算一个词；
 * 中文等 CJK 字符逐字计入，标点与空白不计。
 */
export function countWords(text: string): number {
  const normalized = (text ?? '').trim()
  if (!normalized) return 0
  const cjk = normalized.match(CJK_CHAR)?.length ?? 0
  const rest = normalized.replace(CJK_CHAR, ' ')
  return cjk + (rest.match(LATIN_WORD)?.length ?? 0)
}

export function longTextCount(rules: LongTextRules, text: string): number {
  if (rules.countUnit === COUNT_UNIT_WORDS) return countWords(text)
  return countLongText(text, rules.charCount === CHAR_COUNT_EXCLUDING)
}

/** 计数单位文案：按字为「字」，按英文词为「词」。 */
export function longTextUnit(rules: LongTextRules): string {
  return rules.countUnit === COUNT_UNIT_WORDS ? '词' : '字'
}

/** 计数口径文案：按词为「按英文词数」，按字为「含标点/不含标点」。 */
export function longTextBasis(rules: LongTextRules): string {
  if (rules.countUnit === COUNT_UNIT_WORDS) return '按英文词数'
  return rules.charCount === CHAR_COUNT_EXCLUDING ? '不含标点' : '含标点'
}

export function longTextStatus(rules: LongTextRules, text: string): LongTextStatus {
  const count = longTextCount(rules, text)
  return {
    count,
    overMax: rules.maxChars > 0 && count > rules.maxChars,
    belowMin: rules.minChars > 0 && count < rules.minChars && text.trim().length > 0,
    recommendedReached: rules.recommendedChars > 0 && count >= rules.recommendedChars,
  }
}

/** 硬上限下拒绝会使总字数超限的整次输入；已超限答案允许继续删减。 */
export function acceptsLongTextEdit(before: string, candidate: string, rules: LongTextRules): boolean {
  if (!rules.hardMax || rules.maxChars <= 0) return true
  const candidateCount = longTextCount(rules, candidate)
  if (candidateCount <= rules.maxChars) return true
  const beforeCount = longTextCount(rules, before)
  return beforeCount > rules.maxChars && candidateCount < beforeCount
}

/** 与 Android `LongTextAnswer.hint` 对齐的学科/任务提示。 */
export function longTextHint(rules: LongTextRules): string {
  let task = ''
  if (rules.mathTask) {
    task = rules.taskKind === 'proof'
      ? '可输入证明步骤；也可点“手写批注”写推导过程'
      : '可输入解答步骤；也可点“手写批注”写计算过程'
  } else {
    switch (rules.taskKind) {
      case 'summary': task = '归纳概括：要点清楚、条理分明'; break
      case 'analysis': task = '综合分析：观点明确、分析有层次'; break
      case 'countermeasure': task = '提出对策：措施具体、可行'; break
      case 'application': task = '应用文：注意格式、对象与语气'; break
      case 'essay': task = '作文：围绕主题，结构完整'; break
      case 'translation': task = '翻译：忠实原文，语句通顺'; break
      case 'appreciation': task = '赏析：结合文本，说明表达效果'; break
      case 'calculation': task = '写出解答或计算步骤'; break
      case 'proof': task = '写出证明步骤'; break
      default: task = rules.languageTask ? '输入作答内容' : '输入你的答案'
    }
  }
  const unit = longTextUnit(rules)
  const limits: string[] = []
  if (rules.minChars > 0) limits.push(`不少于 ${rules.minChars} ${unit}`)
  if (rules.maxChars > 0) limits.push(`不超过 ${rules.maxChars} ${unit}`)
  if (rules.recommendedChars > 0) limits.push(`建议 ${rules.recommendedChars} ${unit}左右`)
  const basis = rules.countUnit === COUNT_UNIT_WORDS
    ? '按英文词数'
    : rules.charCount === CHAR_COUNT_EXCLUDING ? '不计标点' : '含标点'
  return [task, limits.join(' · '), basis].filter(Boolean).join('；')
}

export function longTextProgress(rules: LongTextRules, status: LongTextStatus): string {
  const unit = longTextUnit(rules)
  const basis = longTextBasis(rules)
  const target = rules.maxChars > 0
    ? `${status.count}/${rules.maxChars} ${unit}`
    : rules.recommendedChars > 0
      ? `${status.count} ${unit}（建议 ${rules.recommendedChars}）`
      : `${status.count} ${unit}`
  return `${target} · ${basis}`
}

export function longTextWarning(rules: LongTextRules, status: LongTextStatus): string | null {
  const unit = longTextUnit(rules)
  if (status.overMax && rules.hardMax) {
    return `已达上限 ${rules.maxChars} ${unit}，本次输入未写入；请先精简`
  }
  if (status.overMax) {
    return `已超过上限 ${rules.maxChars} ${unit}，可继续修改；交卷前请按题目要求调整`
  }
  if (status.belowMin) {
    return `距最低${rules.countUnit === COUNT_UNIT_WORDS ? '词数' : '字数'}还差 ${rules.minChars - status.count} ${unit}`
  }
  return null
}

/** 编辑端「按任务套用示例字数」模板；只填充初值，必须由编辑者确认保存，不强制。 */
export interface WordTemplate {
  taskKind: string
  minChars?: number
  maxChars?: number
  recommendedChars?: number
  countUnit?: string
}

export const TASK_WORD_TEMPLATES: Record<string, WordTemplate> = {
  summary: { taskKind: 'summary', minChars: 200, maxChars: 300, recommendedChars: 250 },
  analysis: { taskKind: 'analysis', minChars: 200, maxChars: 300, recommendedChars: 250 },
  countermeasure: { taskKind: 'countermeasure', minChars: 300, maxChars: 400, recommendedChars: 350 },
  application: { taskKind: 'application', minChars: 400, maxChars: 500, recommendedChars: 450 },
  essay: { taskKind: 'essay', minChars: 800, maxChars: 1000, recommendedChars: 900 },
  translation: { taskKind: 'translation' },
  appreciation: { taskKind: 'appreciation' },
  calculation: { taskKind: 'calculation' },
  proof: { taskKind: 'proof' },
  general: { taskKind: 'general' },
}

/** 英语写作/翻译的示例模板（词数，可改）；其他任务沿用中文模板并切到按词计数。 */
const ENGLISH_WORD_TEMPLATES: Record<string, WordTemplate> = {
  essay: { taskKind: 'essay', minChars: 80, maxChars: 120, recommendedChars: 100, countUnit: COUNT_UNIT_WORDS },
  translation: { taskKind: 'translation', countUnit: COUNT_UNIT_WORDS },
}

export function wordTemplateFor(taskKind: string, subject = ''): WordTemplate {
  const english = isEnglishSubject(subject)
  if (english) {
    const specific = ENGLISH_WORD_TEMPLATES[taskKind]
    if (specific) return specific
    return { ...(TASK_WORD_TEMPLATES[taskKind] ?? TASK_WORD_TEMPLATES.general), countUnit: COUNT_UNIT_WORDS }
  }
  return TASK_WORD_TEMPLATES[taskKind] ?? TASK_WORD_TEMPLATES.general
}

/** 编辑端/列表展示用的简洁字数要求文案（不含任务提示）。 */
export function longTextLimitsText(rules: LongTextRules): string {
  const unit = longTextUnit(rules)
  return [
    rules.minChars > 0 ? `至少 ${rules.minChars} ${unit}` : '',
    rules.maxChars > 0 ? `最多 ${rules.maxChars} ${unit}` : '',
    rules.recommendedChars > 0 ? `建议 ${rules.recommendedChars} ${unit}` : '',
  ].filter(Boolean).join(' · ')
}

/** Frozen per-question word policy only, never infer a historical paper's missing defaults. */
export function frozenWritingWordReview(question:unknown,text:string):string|null {
  if(!question||typeof question!=='object')return null
  const q=question as Record<string,unknown>,spec=specObject(q.responseSpec??q.responseJson)
  if(q.type!=='subjective'||!spec||spec.kind!=='longText'||spec.taskKind!=='essay'||spec.countUnit!==COUNT_UNIT_WORDS)return null
  const rules=longTextRulesFor({type:'subjective',subject:String(q.subject??''),responseSpec:spec}), status=longTextStatus(rules,text)
  const limits=longTextLimitsText(rules), advice=!text.trim()?'未作答':status.overMax?'超出上限 '+(status.count-rules.maxChars)+' 词':status.belowMin?'距最低还差 '+(rules.minChars-status.count)+' 词':rules.minChars>0||rules.maxChars>0?'符合词数范围':''
  return ['实际词数 '+status.count+' 词',limits,advice].filter(Boolean).join(' · ')
}
