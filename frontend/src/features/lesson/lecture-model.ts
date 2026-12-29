import type { Question, Sheet } from '../../types'
import type { AnnotationPaper } from '../annotation/annotation-api'
import { editorNavigationOwner } from '../editor/editor-navigation'
import { ANNOTATION_COLORS } from '../annotation/annotation-model'
const owner = editorNavigationOwner()
const scope = 'fenbi.lecture.' + encodeURIComponent(owner) + '.'
export function checkOwner() {
  if (editorNavigationOwner() !== owner) throw new Error('账号已切换，请重新打开讲解工作台')
}
export type LectureLayout = 'split' | 'question' | 'material' | 'board'
export type AnswerMode = 'manual' | 'always' | 'hidden'
export type LectureStyle = {
  theme: 'light' | 'dark' | 'mist'
  ratio: '16:9' | '4:3'
  font: number
  layout: LectureLayout
  answer: AnswerMode
  footer: boolean
  ink: string
  inkWidth: number
}
export const defaultStyle: LectureStyle = {
  theme: 'light',
  ratio: '16:9',
  font: 100,
  layout: 'split',
  answer: 'manual',
  footer: true,
  ink: ANNOTATION_COLORS[2],
  inkWidth: 4,
}
export type LectureQuestion = {
  id: string
  material: string
  kind: Question['type']
  label: string
  stem: string
  options: string[]
  optionKeys?: string[]
  answer: string
  note: string
}
export type LectureSource = {
  id: string
  name: string
  declaredCount: number
  material: string
  table: string[][]
  questions: LectureQuestion[]
  origin: 'editor'
}
export type LectureSlide = {
  id: string
  sourceId: string | null
  kind: 'material' | 'question' | 'manual'
  title: string
  body: string
  options: string[]
  optionKeys?: string[]
  answer: string
  notes: string
  material: string
  table: string[][]
  layout: LectureLayout | 'inherit'
  answerMode: AnswerMode | 'inherit'
  font: number | null
}
export type LectureDraft = {
  version: 1
  paperId: string
  name: string
  declaredCount: number
  sourceCount: number
  style: LectureStyle
  slides: LectureSlide[]
  updatedAt: number
}
export function optionKey(slide: LectureSlide, i: number) {
  return slide.optionKeys?.[i] || String.fromCharCode(65+i)
}

export function sourceFromPublished(paper: AnnotationPaper): LectureSource {
  const questions = paper.questions.filter(q=>!q.disabled).map((q,i)=>({
    id:q.gid,kind:q.type as Question['type'],label:'第 '+(i+1)+' 题',
    stem:q.stem,material:q.material||'',answer:q.answer||'',note:q.analysis||'',
    options:q.options.map(o=>typeof o==='string'?o:o.text??o.t??''),
    optionKeys:q.options.map(o=>typeof o==='string'?'':o.key??o.k??'')
  }))
  return {id:'published-'+paper.gid,name:paper.name,origin:'editor',questions,declaredCount:questions.length,material:'',table:[]}
}

export function sourceFromSheet(sheet: Sheet, setId: string): LectureSource {
  const questions = sheet.questions
    .filter((q) => !q.disabled)
    .map((q, i) => ({
      id: q.serverGid || String(q.id || q._uid || 'local-'+i),
      kind: q.type,
      label: '第 ' + (i + 1) + ' 题',
      stem: q.stem,
      options: q.options.map((o) => o.text),
      optionKeys: q.options.map((o)=>o.key||''),
      answer: q.answer,
      note: q.analysis,
      material: q.material || '',
    }))
  if (!questions.length) throw new Error('当前试卷没有启用的题目')
  return {
    id: sheet.serverGid || JSON.stringify([setId, sheet.id ?? sheet.name]),
    name: sheet.name,
    questions,
    origin: 'editor',
    material: '',
    table: [],
    declaredCount: questions.length,
  }
}
export function openStudio(sheet: Sheet, setId: string) {
  const source = sourceFromSheet(sheet, setId)
  if (!writeLectureSource(source)) throw new Error('无法保存讲解来源，请检查浏览器空间和题面长度')
  window.open(lectureHref(source.id, false, true), '_blank', 'noopener')
}
export function availableSources() {
  checkOwner()
  const items: LectureSource[] = []
  for (let i = 0; i < localStorage.length; i++) {
    const k = localStorage.key(i)
    if (k?.startsWith(sourceKey(''))) {
      const s = readLectureSource(k.slice(sourceKey('').length))
      if (s) items.push(s)
    }
  }
  return items
}
export function generateLecture(source: LectureSource, style: LectureStyle = defaultStyle): LectureDraft {
  if (!source.questions.length) throw new Error('试卷没有可生成的题目')
  const slides: LectureSlide[] = []
  const materials = new Set<string>()
  for (const q of source.questions) {
    if (q.material.trim() && !materials.has(q.material)) {
      materials.add(q.material)
      slides.push({
        id: 'material-' + q.id,
        sourceId: null,
        kind: 'material',
        title: '共享材料 ' + materials.size,
        body: q.material,
        options: [],
        answer: '',
        notes: '',
        material: '',
        table: [],
        layout: 'material',
        answerMode: 'hidden',
        font: null,
      })
    }
    slides.push({
      id: 'question-' + q.id,
      sourceId: q.id,
      kind: 'question',
      title: q.label,
      body: q.stem,
      options: [...q.options],
      optionKeys: q.optionKeys?.slice(),
      answer: q.answer,
      notes: q.note,
      material: q.material,
      table: [],
      layout: 'inherit',
      answerMode: 'inherit',
      font: null,
    })
  }
  return {
    version: 1,
    paperId: source.id,
    name: source.name,
    declaredCount: source.declaredCount,
    sourceCount: source.questions.length,
    style: { ...style },
    slides,
    updatedAt: 0,
  }
}
export function addManualSlide(
  draft: LectureDraft,
  after: number,
  kind: 'manual' | 'board' = 'manual',
): LectureSlide {
  const existing = new Set(draft.slides.map((s) => s.id))
  let serial = 1
  while (existing.has('manual-' + serial)) serial++
  const s: LectureSlide = {
    id: 'manual-' + serial,
    sourceId: null,
    kind: 'manual',
    title: kind === 'board' ? '白板' : '讲解补充',
    body: '',
    options: [],
    answer: '',
    notes: '',
    material: '',
    table: [],
    layout: kind === 'board' ? 'board' : 'question',
    answerMode: 'hidden',
    font: null,
  }
  draft.slides.splice(Math.min(draft.slides.length, Math.max(0, after + 1)), 0, s)
  return s
}
export function moveSlide(draft: LectureDraft, id: string, direction: number): boolean {
  const i = draft.slides.findIndex((s) => s.id === id),
    j = i + direction
  if (i < 0 || j < 0 || j >= draft.slides.length) return false
  ;[draft.slides[i], draft.slides[j]] = [draft.slides[j]!, draft.slides[i]!]
  return true
}
export function effectiveSlide(draft: LectureDraft, slide: LectureSlide) {
  return {
    ...draft.style,
    layout: slide.layout === 'inherit' ? draft.style.layout : slide.layout,
    answer: slide.answerMode === 'inherit' ? draft.style.answer : slide.answerMode,
    font: slide.font ?? draft.style.font,
  }
}
export const lectureHref = (id?: string, play = false, source = false) =>
  '?' +
  new URLSearchParams({
    tool: 'lecture',
    ...(id ? { paper: id } : {}),
    ...(source ? { source: 'editor' } : {}),
  }).toString() +
  '#lecture/' +
  (play ? 'play' : 'fenbi')
const key = (id: string) => scope + 'fenbi-lecture-draft-v1:' + id
const sourceKey = (id: string) => scope + 'fenbi-lecture-source-v1:' + id
const snapshotKey = (id: string) => scope + 'fenbi-lecture-play-v1:' + id
export function writeLectureSource(source: LectureSource, storage: Storage = localStorage) {
  try {
    if (!validSource(source, source.id)) return false
    checkOwner()
    storage.setItem(sourceKey(source.id), JSON.stringify(source))
    return true
  } catch {
    return false
  }
}
export function readLectureSource(id: string, storage: Storage = localStorage): LectureSource | null {
  try {
    checkOwner()
    const x = JSON.parse(storage.getItem(sourceKey(id)) || 'null')
    return validSource(x, id) ? x : null
  } catch {
    return null
  }
}
function validSource(x: any, id: string): x is LectureSource {
  return !(
    !x ||
    x.id !== id ||
    typeof x.name !== 'string' ||
    !Array.isArray(x.questions) ||
    x.questions.length < 1 ||
    x.questions.length > 500 ||
    !Array.isArray(x.table) ||
    typeof x.material !== 'string' ||
    !within(x.declaredCount, 0, 10000) ||
    x.origin !== 'editor' ||
    !isString(x.name) ||
    !isString(x.material) ||
    x.table.length > 40 ||
    !x.table.every((r: unknown) => Array.isArray(r) && r.length <= 12 && r.every(isString)) ||
    !x.questions.every(
      (q: any) =>
        q &&
        [q.id, q.label, q.material, q.stem, q.answer, q.note].every(isString) &&
        ['single', 'multi', 'truefalse', 'uncertain', 'match', 'order', 'fill', 'subjective'].includes(q.kind) &&
        Array.isArray(q.options) &&
        q.options.length <= 12 &&
        q.options.every(isString) && validKeys(q.optionKeys),
    ) ||
    new Set(x.questions.map((q: any) => q.id)).size !== x.questions.length
  )
}
const isString = (x: unknown): x is string => typeof x === 'string' && x.length <= 16000
const validKeys = (x:unknown)=>x===undefined || (Array.isArray(x)&&x.length<=12&&x.every(isString))
const isHex = (x: unknown) => typeof x === 'string' && /^#[A-Fa-f0-9]{6}$/.test(x)
const layouts = ['split', 'question', 'material', 'board']
const answers = ['manual', 'always', 'hidden']
const within = (v: unknown, min: number, max: number) =>
  typeof v === 'number' && Number.isFinite(v) && v >= min && v <= max
export function validateDraft(raw: unknown, id?: string): raw is LectureDraft {
  if (!raw || typeof raw !== 'object') return false
  const x = raw as LectureDraft,
    s = x.style
  if (
    x.version !== 1 ||
    !isString(x.paperId) ||
    (id !== undefined && x.paperId !== id) ||
    !isString(x.name) ||
    !within(x.declaredCount, 0, 10000) ||
    !within(x.sourceCount, 0, 500) ||
    !s ||
    !['light', 'dark', 'mist'].includes(s.theme) ||
    !['16:9', '4:3'].includes(s.ratio) ||
    !within(s.font, 75, 150) ||
    !layouts.includes(s.layout) ||
    !answers.includes(s.answer) ||
    typeof s.footer !== 'boolean' ||
    !isHex(s.ink) ||
    !within(s.inkWidth, 2, 14) ||
    !Array.isArray(x.slides) ||
    x.slides.length < 1 ||
    x.slides.length > 1100
  )
    return false
  return (
    x.slides.every((r) => !!r && typeof r === 'object') &&
    new Set(x.slides.map((r) => r.id)).size === x.slides.length &&
    x.slides.every(
      (r) =>
        !!r &&
        isString(r.id) &&
        ['material', 'question', 'manual'].includes(r.kind) &&
        (r.sourceId === null || isString(r.sourceId)) &&
        [r.title, r.body, r.answer, r.notes, r.material].every(isString) &&
        Array.isArray(r.options) &&
        r.options.length <= 12 &&
        r.options.every(isString) &&
        validKeys(r.optionKeys) &&
        Array.isArray(r.table) &&
        r.table.length <= 40 &&
        r.table.every((row) => Array.isArray(row) && row.length <= 12 && row.every(isString)) &&
        ['inherit', ...layouts].includes(r.layout) &&
        ['inherit', ...answers].includes(r.answerMode) &&
        (r.font === null || within(r.font, 75, 150)),
    )
  )
}
export function readLecture(id: string, storage: Storage = localStorage): LectureDraft | null {
  try {
    checkOwner()
    const x = JSON.parse(storage.getItem(key(id)) || 'null')
    return validateDraft(x, id) ? x : null
  } catch {
    return null
  }
}
export function saveLecture(draft: LectureDraft, storage: Storage = localStorage): boolean {
  if (!validateDraft(draft)) return false
  try {
    checkOwner()
    storage.setItem(key(draft.paperId), JSON.stringify({ ...draft, updatedAt: Date.now() }))
    return true
  } catch {
    return false
  }
}
export function savePresentation(draft: LectureDraft, slideId: string, storage: Storage = localStorage): boolean {
  if (!validateDraft(draft) || !draft.slides.some((s) => s.id === slideId)) return false
  try {
    checkOwner()
    storage.setItem(snapshotKey(draft.paperId), JSON.stringify({ draft, slideId }))
    return true
  } catch {
    return false
  }
}
export function readPresentation(
  id: string,
  storage: Storage = localStorage,
): { draft: LectureDraft; slideId: string } | null {
  try {
    checkOwner()
    const x = JSON.parse(storage.getItem(snapshotKey(id)) || 'null')
    return x && validateDraft(x.draft, id) && x.draft.slides.some((s: LectureSlide) => s.id === x.slideId)
      ? x
      : null
  } catch {
    return null
  }
}
