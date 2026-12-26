import type { CalcQuestion, CalcSessionRecord, CalcTolerance, TimeTargets, CalculationKindId } from '../exam/calc'
import { evaluateSession, kindTitle, nowText } from '../exam/calc'

export const STUDY_SCOPE = 'study-v1'
export const STUDY_SCHEMA_VERSION = 1
export const STUDY_ENTITY = 'calc_session'
export interface StudyParameters {
  correctValue: number
  decimals: number
  percentInput: boolean
  tolerance: CalcTolerance
  targets: TimeTargets | null
  title?: string
  correctAnswer?: string
}
export interface StudyItem {
  itemId: string
  prompt: string
  parameters: StudyParameters
  input: string | null
  correct: boolean | null
  durationMs: number | null
  targetMs: number | null
  originItemId?: string | null
}
export interface CalcSessionPayload {
  schemaVersion: 1
  finishedAt: number
  kind: string
  mode: string
  ruleVersion: string
  sourceGid?: string | null
  items: StudyItem[]
}
export interface StudyTombstone { schemaVersion: 1; deletedAt: number }
export type StudyPayload = CalcSessionPayload | StudyTombstone
export const isDeleted = (p: StudyPayload): p is StudyTombstone => 'deletedAt' in p
export const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
export function studyUuid(): string {
  // getRandomValues 在 HTTP 本机/局域网也可用；不依赖安全上下文下的 randomUUID。
  const bytes = crypto.getRandomValues(new Uint8Array(16))
  bytes[6] = (bytes[6] & 15) | 64
  bytes[8] = (bytes[8] & 63) | 128
  const hex = Array.from(bytes, n => n.toString(16).padStart(2, '0')).join('')
  return [hex.slice(0, 8), hex.slice(8, 12), hex.slice(12, 16), hex.slice(16, 20), hex.slice(20)].join('-')
}
const object = (x: unknown): x is Record<string, unknown> => x !== null && typeof x === 'object' && !Array.isArray(x)
const text = (x: unknown, max=100) => typeof x === 'string' && x.trim().length > 0 && x.length<=max
const timestamp=(x:unknown)=>millis(x)&&Number(x)>=1&&Number(x)<=253402300799999
const millis = (x: unknown) => typeof x === 'number' && Number.isSafeInteger(x) && x >= 0
const finite = (x: unknown) => typeof x === 'number' && Number.isFinite(x)
export const validStudyGid = (x: unknown) => typeof x === 'string' && uuidPattern.test(x) && x !== '00000000-0000-0000-0000-000000000000'
const nullableUuid = (x: unknown) => x === null || validStudyGid(x)
const nullableMs = (x: unknown) => x === null || millis(x)

export function assertStudyPayload(raw: unknown): StudyPayload {
  if (!object(raw) || new TextEncoder().encode(JSON.stringify(raw)).length>1048576 || raw.schemaVersion !== 1) throw new Error('不支持的学习数据版本')
  if ('deletedAt' in raw) {
    if (!timestamp(raw.deletedAt) || ['finishedAt','kind','mode','ruleVersion','sourceGid','items'].some(k=>k in raw)) throw new Error('无效删除墓碑')
    return raw as unknown as StudyTombstone
  }
  if (!timestamp(raw.finishedAt) || !text(raw.kind) || !text(raw.mode) || !text(raw.ruleVersion)
    || (raw.sourceGid !== undefined && !nullableUuid(raw.sourceGid)) || !Array.isArray(raw.items)
    || raw.items.length < 1 || raw.items.length > 1000) throw new Error('无效训练场次')
  const ids = new Set<string>()
  for (const item of raw.items) {
    if (!object(item) || !validStudyGid(item.itemId) || !text(item.prompt,16000) || (item.originItemId!==undefined && !nullableUuid(item.originItemId))
      || !(item.input === null || (typeof item.input === 'string' && item.input.length<=16000))
      || !(item.correct === null || typeof item.correct === 'boolean')
      || !nullableMs(item.durationMs) || !nullableMs(item.targetMs)
      || !object(item.parameters)) throw new Error('无效训练题次')
    const p = item.parameters
    const t = p.tolerance
    if (!finite(p.correctValue) || !millis(p.decimals) || Number(p.decimals)>15 || typeof p.percentInput !== 'boolean'
      || !object(t) || !(t.kind === 'exact' || (t.kind === 'percent' && finite(t.ratio) && Number(t.ratio) >= 0))
      || !(p.targets === null || (object(p.targets) && finite(p.targets.pass) && finite(p.targets.good) && finite(p.targets.excellent)
        && Number(p.targets.excellent)>=0 && Number(p.targets.good)>=0 && Number(p.targets.pass)>=0))
      || (p.title!==undefined && typeof p.title!=='string') || (p.correctAnswer!==undefined && typeof p.correctAnswer!=='string')) throw new Error('无效判题参数')
    const id = String(item.itemId).toLowerCase()
    if (ids.has(id)) throw new Error('重复训练题次')
    ids.add(id)
  }
  return raw as unknown as CalcSessionPayload
}

export function freezeStudyItem(question: CalcQuestion, input: string, correct: boolean, durationMs: number, correctAnswer: string): StudyItem {
  return {
    itemId: question.id, prompt: question.display,
    parameters: {
      correctValue: question.correctValue, decimals: question.decimals,
      percentInput: question.percentInput, tolerance: JSON.parse(JSON.stringify(question.tolerance)),
      targets: question.targets ? {...question.targets} : null, title: question.title, correctAnswer,
    },
    input: input.trim() ? input : null, correct: input.trim() ? correct : null,
    durationMs: Math.max(0, Math.round(durationMs)),
    targetMs: question.targets ? Math.round(question.targets.pass * 1000) : null,
    originItemId: null,
  }
}

/** 仅根据冻结事实展示历史；未作答与未知时长不重新判题。 */
export function calcHistoryRow(gid: string, p: CalcSessionPayload): CalcSessionRecord {
  const answered = p.items.filter(i=>i.input !== null).length
  const graded = p.items.filter(i=>i.input!==null&&i.correct!==null).length
  const correct = p.items.filter(i=>i.input!==null&&i.correct === true).length
  const known = p.items.every(i=>i.durationMs!==null)
  const totalMs=p.items.reduce((n,i)=>n+(i.durationMs??0),0)
  const timeSeconds = Math.floor(totalMs/1000)
  const kind = p.kind as CalculationKindId
  const targets = p.items[0]?.parameters.targets ?? undefined
  const gradeAvailable=known&&answered===p.items.length&&graded===answered&&!!targets
  return {
    id: gid, finishedAt: nowText(new Date(p.finishedAt)), kind,
    title: p.items[0]?.parameters.title || kindTitle(kind),
    answered, correct, accuracy: graded ? Math.round(correct*100/graded):0, timeSeconds,
    studyTotal:p.items.length,studyGraded:graded,studyDurationKnown:known,studyGradeAvailable:gradeAvailable,
    evaluation: gradeAvailable ? evaluateSession(correct,answered,totalMs/1000,targets) : 'keep-going',
    answers: p.items.map(i=>({
      display:i.prompt, userAnswer:i.input??'未作答', correctAnswer:i.parameters.correctAnswer??i.parameters.correctValue.toFixed(i.parameters.decimals),
      isCorrect:i.correct === true, durationMs:i.durationMs ?? 0,
      studyResult:i.input===null?'unanswered':i.correct===null?'unknown':i.correct?'correct':'wrong',
    })),
  }
}
