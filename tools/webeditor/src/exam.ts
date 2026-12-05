/**
 * Web 端在线练习：作答状态、判分与记录生成。
 *
 * 判分口径对齐 Android `engine/Judge.kt`：选择按集合比对、判断做宽松归一、
 * 多空按空给分（支持数值容差）、配对 / 排序按命中比例、主观题默认转人工。
 * 这里只负责纯逻辑与一份内存状态，界面在 `components/ExamOverlay.tsx`。
 */
import { reactive } from 'vue'
import type { Question } from './types'
import { currentQuestions, currentSheet, openSet, state, toast } from './store'
import { api, serverMode } from './api'
import { responseSpecOf, specItems, specObject } from './spec'
import { normKeys } from './qview'

export interface ExamResponse {
  /** 选择题 / 判断题：`A,C` 形式；填空 / 主观题：用户原文 */
  text: string
  /** 多空填空：每空一段 */
  blanks: string[]
  /** 配对：leftId -> rightId */
  pairs: Record<string, string>
  /** 排序：片段 id 序列 */
  order: string[]
}

export interface ExamResult {
  question: Question
  response: ExamResponse
  correct: boolean
  partial: boolean
  /** 缺标准答案，未参与判分 */
  pending: boolean
  pendingReview: boolean
  earned: number
  full: number
}

export interface ExamSummary {
  total: number
  answered: number
  correct: number
  partial: number
  wrong: number
  blank: number
  pending: number
  pendingReview: number
  score: number
  fullScore: number
  correctRate: number
}

const emptyResponse = (): ExamResponse => ({ text: '', blanks: [], pairs: {}, order: [] })

export const exam = reactive({
  open: false,
  /** 练习名（默认「卷名 · 在线练习」） */
  title: '',
  paperName: '',
  /** 服务端卷 gid：写记录时要用 */
  paperGid: '',
  /** 这份练习来自哪条记录（0 = 不是错题重练） */
  recordSource: 0,
  wrongOnly: false,
  questions: [] as Question[],
  answers: {} as Record<number, ExamResponse>,
  startedAt: 0,
  /** 交卷时的用时（秒），报告页显示 */
  durationSec: 0,
  submitted: false,
  saved: false,
  saveError: '',
  results: [] as ExamResult[],
  summary: null as ExamSummary | null,
})

/* ------------------------------------------------------------------ 规格读取 */

/** 答案规格对象；旧题没有规格时返回空对象。 */
export function responseSpec(q: Question): Record<string, unknown> {
  return specObject(responseSpecOf(q)) ?? {}
}

export function scoreOf(q: Question): number {
  const n = Number(q.score)
  return Number.isFinite(n) && n > 0 ? n : 0
}

/** 多空标答：`||` 分空，同一空里 `|` 分可接受答案；旧格式按行 / 分号分空。 */
export function standardBlanks(answer: string): string[][] {
  const raw = (answer ?? '').trim()
  if (!raw) return []
  const parts = raw.includes('||') ? raw.split('||') : raw.split(/\r?\n|；|;/)
  return parts.map((part) => {
    const text = part.trim()
    return text ? text.split('|').map((x) => x.trim()).filter(Boolean) : []
  })
}

export function expectedBlankCount(q: Question): number {
  const spec = responseSpec(q)
  const declared = Number(spec.expectedCount)
  if (Number.isInteger(declared) && declared > 0) return declared
  const blanks = standardBlanks(q.answer).length
  return blanks > 0 ? blanks : 1
}

/** 配对左项 / 右项：优先读规格，旧数据从标答的 `左=右` 反推。 */
export function matchItems(q: Question): { lefts: { id: string; text: string }[]; rights: { id: string; text: string }[] } {
  const spec = responseSpec(q)
  let lefts = specItems(spec.lefts)
  let rights = specItems(spec.rights)
  if (!lefts.length || !rights.length) {
    const pairs = Object.entries(expectedPairs(q.answer))
    if (!lefts.length) lefts = pairs.map(([id]) => ({ id, text: id }))
    if (!rights.length) rights = pairs.map(([, id]) => ({ id, text: id }))
  }
  return { lefts, rights }
}

/** 排序片段：优先读规格；没有就按标答里的 id 反推。 */
export function orderItems(q: Question): { id: string; text: string }[] {
  const spec = responseSpec(q)
  const items = specItems(spec.fragments)
  if (items.length) return items
  return parseOrderIds(q.answer).map((id) => ({ id, text: id }))
}

/* ------------------------------------------------------------------ 作答状态 */

export function responseOf(q: Question): ExamResponse {
  const uid = q._uid
  const hit = exam.answers[uid]
  if (hit) {
    if (!hit.blanks.length && q.type === 'fill') hit.blanks = Array(expectedBlankCount(q)).fill('')
    if (!hit.order.length && q.type === 'order') hit.order = orderItems(q).map((x) => x.id)
    return hit
  }
  const fresh = emptyResponse()
  if (q.type === 'fill') fresh.blanks = Array(expectedBlankCount(q)).fill('')
  if (q.type === 'order') fresh.order = orderItems(q).map((x) => x.id)
  exam.answers[uid] = fresh
  return fresh
}

export function isAnswered(q: Question, resp: ExamResponse): boolean {
  if (q.type === 'fill') return resp.blanks.some((x) => x.trim()) || resp.text.trim().length > 0
  if (q.type === 'match') return Object.keys(resp.pairs).length > 0
  if (q.type === 'order') return resp.order.some((x) => x.trim())
  return resp.text.trim().length > 0
}

/* ------------------------------------------------------------------ 启动 / 结束 */

function labelOf(q: Question, index: number): string {
  return `第 ${index + 1} 题`
}

export function startExam(questions: Question[], title: string, opts: { recordSource?: number; wrongOnly?: boolean } = {}) {
  const sheet = currentSheet()
  exam.open = true
  exam.title = title
  exam.paperName = sheet?.name ?? state.paper?.name ?? ''
  exam.paperGid = String((sheet as { serverGid?: string } | null)?.serverGid ?? '')
  exam.recordSource = opts.recordSource ?? 0
  exam.wrongOnly = opts.wrongOnly ?? false
  exam.questions = questions
  exam.answers = {}
  questions.forEach((q, i) => {
    const resp = emptyResponse()
    if (q.type === 'fill') resp.blanks = Array(expectedBlankCount(q)).fill('')
    if (q.type === 'order') resp.order = orderItems(q).map((x) => x.id)
    exam.answers[q._uid] = resp
    // 顺手把题号缓存到对象上，报告里不用再按下标找
    ;(q as Question & { _examLabel?: string })._examLabel = labelOf(q, i)
  })
  exam.startedAt = Date.now()
  exam.durationSec = 0
  exam.submitted = false
  exam.saved = false
  exam.saveError = ''
  exam.results = []
  exam.summary = null
}

/** 用当前打开的那份卷开始练习。 */
export function startExamForCurrentSheet(): void {
  const sheet = currentSheet()
  const qs = currentQuestions().filter((q) => !q.disabled)
  if (!sheet || !qs.length) {
    toast('这份卷还没有可练习的题目', 'err')
    return
  }
  startExam(qs, `${sheet.name} · 在线练习`)
}

export function closeExam(): void {
  exam.open = false
  exam.submitted = false
  exam.questions = []
  exam.answers = {}
  exam.results = []
  exam.summary = null
}

/**
 * 错题重练：只挑这条记录里「已判、答错且确实作答过」的题。
 * 记录可能来自别的组，先用组列表里的卷摘要把它所在的卷打开。
 */
export async function startWrongRetry(recordId: number): Promise<void> {
  let detail
  try {
    detail = await api.record(recordId)
  } catch (e) {
    toast(e instanceof Error ? e.message : '读取记录失败', 'err')
    return
  }
  const wrongIds = new Set(
    detail.answers
      .filter((a) => !a.pending && !a.correct && a.userAnswer.trim().length > 0)
      .map((a) => a.id),
  )
  if (!wrongIds.size) {
    toast('这条记录没有可重练的错题（主观题未判分时不重练）', 'ok')
    return
  }

  const hasPaper = state.paper?.sheets.some((s) => s.id === detail.paperId)
  if (!hasPaper) {
    const targetSet = state.sets.find((s) => s.papers.some((p) => p.id === detail.paperId))
    if (!targetSet) {
      toast('这条记录对应的卷不在当前题库里', 'err')
      return
    }
    try {
      await openSet(targetSet.id, { force: true })
    } catch (e) {
      toast(e instanceof Error ? e.message : '打不开题库', 'err')
      return
    }
  }
  const idx = state.paper?.sheets.findIndex((s) => s.id === detail.paperId) ?? -1
  if (idx >= 0) state.sheet = idx

  const qs = currentQuestions().filter((q) => !q.disabled && q.id != null && wrongIds.has(q.id))
  if (!qs.length) {
    toast('这条记录的题目已不在当前卷里，无法重练', 'err')
    return
  }
  startExam(qs, `错题重练 · ${detail.paperName || detail.name || '本卷'}`, {
    recordSource: recordId,
    wrongOnly: true,
  })
}

/* ------------------------------------------------------------------ 判分 */

const choiceKeys = (type: string, raw: string): string[] => {
  const keys = normKeys(type, raw)
  return [...new Set(keys.map((k) => k.toUpperCase()))].sort()
}

const sameKeys = (a: string[], b: string[]): boolean => a.length === b.length && a.every((k, i) => k === b[i])

const normalizeJudgeKey = (key: string): string => {
  switch (key.toUpperCase()) {
    case 'T': case 'TRUE': case 'Y': case 'YES': case '正确': case '对': case '√': case 'A': case '1':
      return 'T'
    case 'F': case 'FALSE': case 'N': case 'NO': case '错误': case '错': case '×': case 'X': case 'B': case '0':
      return 'F'
    default:
      return key.toUpperCase()
  }
}

function normalizeText(raw: string, ignoreCase = true): string {
  let out = ''
  const s = ignoreCase ? raw.toLowerCase() : raw
  for (const ch of s) {
    const code = ch.codePointAt(0) ?? 0
    if (code >= 0xff01 && code <= 0xff5e) out += String.fromCharCode(code - 0xfee0)
    else if (ch === '\u3000' || /\s/.test(ch)) continue
    else if ('，。！？；：、,.!?;:()（）【】[]<>《》"\'“”‘’~-_—'.includes(ch)) continue
    else out += ch
  }
  return out
}

function matchesText(actual: string, accepted: string, spec: Record<string, unknown>): boolean {
  if (spec.caseSensitive === true) {
    const a = spec.ignorePunctuation ? normalizeText(actual, false) : actual.trim()
    const e = spec.ignorePunctuation ? normalizeText(accepted, false) : accepted.trim()
    return a === e
  }
  return normalizeText(actual) === normalizeText(accepted)
}

interface ParsedNumber { value: number; unit: string }

function parseNumber(raw: string): ParsedNumber | null {
  const normalized = raw.replace(/[\u3000]/g, ' ').replace(/[\uff01-\uff5e]/g, (ch) =>
    String.fromCharCode(ch.charCodeAt(0) - 0xfee0)).trim()
  if (!normalized) return null
  if (/nan|infinity|∞/i.test(normalized)) return null
  const fraction = /^([+-]?\d+(?:\.\d+)?)\s*\/\s*([+-]?\d+(?:\.\d+)?)$/.exec(normalized)
  if (fraction) {
    const numerator = Number(fraction[1])
    const denominator = Number(fraction[2])
    if (denominator === 0) return null
    return { value: numerator / denominator, unit: '' }
  }
  const match = /^([+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?)\s*(.*)$/.exec(normalized)
  if (!match) return null
  const value = Number(match[1])
  if (!Number.isFinite(value)) return null
  const unit = match[2].trim()
  if (unit.length > 12 || /[\d.,，。;；]/.test(unit)) return null
  return { value, unit }
}

function numberMatches(actual: ParsedNumber, expected: ParsedNumber, spec: Record<string, unknown>): boolean {
  const toleranceAbs = Number(spec.toleranceAbs ?? 0) || 0
  const toleranceRel = Number(spec.toleranceRel ?? 0) || 0
  const mode = String(spec.toleranceMode ?? 'abs_or_rel')
  const abs = Math.abs(actual.value - expected.value)
  const rel = abs / Math.max(Math.abs(expected.value), 1e-12)
  const absOk = abs <= toleranceAbs + 1e-12
  const relOk = rel <= toleranceRel + 1e-12
  if (mode === 'abs_and_rel') return absOk && relOk
  if (mode === 'abs') return absOk
  if (mode === 'rel') return relOk
  return absOk || relOk
}

function unitMatches(actual: string, spec: Record<string, unknown>): boolean {
  const normalizeUnit = (raw: string) => raw.replace(/[\u3000]/g, ' ').trim().toLowerCase().replace(/\s+/g, '')
  const expected = normalizeUnit(String(spec.unit ?? ''))
  if (!expected) return !actual.trim() || spec.unitRequired !== true
  const aliases = specObject(spec.unitAliases) ?? {}
  const mapped = normalizeUnit(String(aliases[normalizeUnit(actual)] ?? actual))
  return mapped === expected
}

/** 旧数据里配对关系的两种写法：JSON `pairs` 或 `左=右` 行。 */
function expectedPairs(raw: string): Record<string, string> {
  const text = (raw ?? '').trim()
  if (!text) return {}
  if (text.startsWith('{')) {
    try {
      const obj = JSON.parse(text) as { pairs?: { leftId?: string; rightId?: string }[] }
      const out: Record<string, string> = {}
      for (const pair of obj.pairs ?? []) {
        const left = String(pair.leftId ?? '').trim()
        const right = String(pair.rightId ?? '').trim()
        if (left && right) out[left] = right
      }
      return out
    } catch { /* 落回文本解析 */ }
  }
  const out: Record<string, string> = {}
  for (const entry of text.split(/\r?\n|;|；|,|，/)) {
    const parts = entry.split(/=|→|:|：/).map((x) => x.trim())
    if (parts.length >= 2 && parts[0] && parts[1]) out[parts[0]] = parts[1]
  }
  return out
}

function parseOrderIds(raw: string): string[] {
  const text = (raw ?? '').trim()
  if (!text) return []
  if (text.startsWith('[')) {
    try {
      const arr = JSON.parse(text)
      if (Array.isArray(arr)) return arr.map((x) => String(x).trim()).filter(Boolean)
    } catch { /* 落回分隔符 */ }
  }
  return text.split(/\|\||[,，;；\s]+/).map((x) => x.trim()).filter(Boolean)
}

function proportional(
  q: Question,
  resp: ExamResponse,
  full: number,
  hit: number,
  total: number,
  partialAllowed: boolean,
): ExamResult {
  const allHit = total > 0 && hit === total
  const partial = !allHit && partialAllowed && hit > 0
  const earned = allHit ? full : partial ? (full * hit) / total : 0
  return { question: q, response: resp, correct: allHit, partial, pending: false, pendingReview: false, earned, full }
}

function judgeOne(q: Question, resp: ExamResponse): ExamResult {
  const full = scoreOf(q)
  const base = (patch: Partial<ExamResult> = {}): ExamResult => ({
    question: q, response: resp, correct: false, partial: false, pending: false,
    pendingReview: false, earned: 0, full, ...patch,
  })

  const answered = isAnswered(q, resp)
  if (!q.answer.trim() && !(q.type === 'subjective' && q.keywords.trim())) {
    return base({ pending: true })
  }

  switch (q.type) {
    case 'single':
    case 'multi':
    case 'uncertain': {
      const expected = choiceKeys(q.type, q.answer)
      const actual = choiceKeys(q.type, resp.text)
      const ok = actual.length > 0 && sameKeys(actual, expected)
      const subset = actual.length > 0 && actual.every((k) => expected.includes(k))
      const partial = !ok && subset && q.type === 'uncertain'
      const multiPartial = !ok && subset && q.type === 'multi'
      const earned = ok ? full : partial ? full * 0.5 : multiPartial ? (full * actual.length) / Math.max(expected.length, 1) : 0
      return base({ correct: ok, partial: partial || multiPartial, earned })
    }
    case 'truefalse': {
      const expected = choiceKeys(q.type, q.answer).map(normalizeJudgeKey).sort()
      const actual = choiceKeys(q.type, resp.text).map(normalizeJudgeKey).sort()
      const ok = actual.length > 0 && sameKeys(actual, expected)
      return base({ correct: ok, earned: ok ? full : 0 })
    }
    case 'fill':
      return judgeFill(q, resp, base)
    case 'subjective':
      if (!answered) return base()
      return base({ pendingReview: true })
    case 'match':
      return judgeMatch(q, resp, base)
    case 'order':
      return judgeOrder(q, resp, base)
    default:
      return base()
  }
}

function judgeFill(q: Question, resp: ExamResponse, base: (patch?: Partial<ExamResult>) => ExamResult): ExamResult {
  const standard = standardBlanks(q.answer)
  const spec = responseSpec(q)
  const declaredNumber = specObject(spec.number)
  const numberSpec = declaredNumber && Object.keys(declaredNumber).length
    ? declaredNumber
    : spec.kind === 'number' ? spec : null
  let mine = resp.blanks
  if (!mine.length && resp.text.trim()) {
    mine = resp.text.includes('||') ? resp.text.split('||').map((x) => x.trim()) : [resp.text.trim()]
  }
  const hits = standard.map((accepted, i) => {
    const raw = (mine[i] ?? '').trim()
    if (!raw) return false
    if (numberSpec) {
      const actual = parseNumber(raw)
      const expected = accepted.map(parseNumber).filter((x): x is ParsedNumber => !!x)
      return !!actual && expected.some((e) => numberMatches(actual, e, numberSpec) && unitMatches(actual.unit, numberSpec))
    }
    return accepted.some((e) => matchesText(raw, e, spec))
  })
  return proportional(q, resp, scoreOf(q), hits.filter(Boolean).length, standard.length, true)
}

function judgeMatch(q: Question, resp: ExamResponse, base: (patch?: Partial<ExamResult>) => ExamResult): ExamResult {
  const expected = expectedPairs(q.answer)
  const actual = Object.keys(resp.pairs).length ? resp.pairs : expectedPairs(resp.text)
  if (!Object.keys(expected).length) return base({ pending: true })
  const values = Object.values(actual)
  if (!values.length || new Set(values).size !== values.length) return base()
  const hit = Object.entries(expected).filter(([left, right]) => actual[left] === right).length
  return proportional(q, resp, scoreOf(q), hit, Object.keys(expected).length, false)
}

function judgeOrder(q: Question, resp: ExamResponse, base: (patch?: Partial<ExamResult>) => ExamResult): ExamResult {
  const expected = parseOrderIds(q.answer)
  const actual = resp.order.length ? resp.order : parseOrderIds(resp.text)
  if (!expected.length) return base({ pending: true })
  if (!actual.length || actual.some((x) => !x.trim()) || new Set(actual).size !== actual.length) return base()
  const hit = expected.filter((id, i) => actual[i] === id).length
  return proportional(q, resp, scoreOf(q), hit, expected.length, false)
}

export function judgeExam(): { results: ExamResult[]; summary: ExamSummary } {
  const results = exam.questions.map((q) => judgeOne(q, responseOf(q)))
  const scored = results.filter((r) => !r.pending)
  const answered = scored.filter((r) => isAnswered(r.question, r.response))
  const correct = scored.filter((r) => r.correct && !r.pendingReview).length
  const partial = scored.filter((r) => r.partial && !r.correct && !r.pendingReview).length
  const blank = scored.filter((r) => !isAnswered(r.question, r.response)).length
  const wrong = scored.filter((r) => !r.pendingReview && isAnswered(r.question, r.response) && !r.correct && !r.partial).length
  const pendingReview = results.filter((r) => r.pendingReview).length
  const score = scored.reduce((n, r) => n + r.earned, 0)
  const fullScore = scored.reduce((n, r) => n + r.full, 0)
  return {
    results,
    summary: {
      total: results.length,
      answered: answered.length,
      correct,
      partial,
      wrong,
      blank,
      pending: results.filter((r) => r.pending).length,
      pendingReview,
      score,
      fullScore,
      correctRate: answered.length ? correct / answered.length : 0,
    },
  }
}

/* ------------------------------------------------------------------ 交卷 */

const userAnswerText = (q: Question, resp: ExamResponse): string => {
  if (q.type === 'fill') return resp.blanks.map((x) => x.trim()).join('||')
  if (q.type === 'match') return Object.entries(resp.pairs).map(([l, r]) => `${l}=${r}`).join('；')
  if (q.type === 'order') return resp.order.join(',')
  return resp.text.trim()
}

/** 交卷：先本地判分出报告，再尝试把记录上行到服务端。 */
export async function submitExam(): Promise<void> {
  if (exam.submitted) return
  const { results, summary } = judgeExam()
  exam.results = results
  exam.summary = summary
  exam.durationSec = Math.max(1, Math.round((Date.now() - exam.startedAt) / 1000))
  exam.submitted = true
  exam.saveError = ''
  exam.saved = false

  if (!serverMode() || !exam.paperGid) {
    exam.saveError = '当前不是服务端模式，本卷成绩只显示在页面上，没有写入记录。'
    return
  }
  const unansweredGid = exam.questions.filter((q) => !q.serverGid)
  if (unansweredGid.length) {
    exam.saveError = '有题目还没有发布到服务端，本次成绩未写入记录。'
    return
  }

  const now = Date.now()
  try {
    await api.recordSave(
      {
        paperGid: exam.paperGid,
        paperName: exam.paperName,
        name: exam.title,
        mode: 'practice',
        status: 'done',
        scope: exam.wrongOnly ? 'wrong' : 'sheet',
        startedAt: exam.startedAt,
        submittedAt: now,
        durationSec: exam.durationSec,
        score: summary.score,
        fullScore: summary.fullScore,
        correctRate: summary.correctRate,
        markedJson: '',
      },
      results.map((r, i) => ({
        questionGid: String(r.question.serverGid),
        position: i,
        userAnswer: userAnswerText(r.question, r.response),
        earned: r.earned,
        full: r.full,
        correct: r.correct,
        partial: r.partial,
        pending: r.pending,
        pendingReview: r.pendingReview,
        reviewStatus: r.pendingReview ? 'pending_review' : 'auto',
      })),
    )
    exam.saved = true
    toast('已交卷，成绩已写入记录', 'ok')
    window.dispatchEvent(new CustomEvent('qbank:records-changed'))
  } catch (e) {
    exam.saveError = e instanceof Error ? e.message : '成绩写入记录失败'
  }
}

/** 报告页的「错题重练」：只收本次答错且作答过的题。 */
export function retryWrongFromResults(): void {
  const wrong = exam.results
    .filter((r) => !r.pending && !r.correct && !r.pendingReview && isAnswered(r.question, r.response))
    .map((r) => r.question)
  if (!wrong.length) {
    toast('本次没有错题', 'ok')
    return
  }
  startExam(wrong, `错题重练 · ${exam.title}`, { wrongOnly: true, recordSource: exam.recordSource })
}
