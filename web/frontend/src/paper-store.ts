/**
 * 试卷共享状态：编辑器与非编辑学习端共用。
 *
 * 这里只包含读取试卷、当前卷定位、通用提示/确认和笔记；不得引入导入、发布、
 * 编辑器自动草稿等写流程。编辑器专属状态与动作仍在 `store.ts`，并从这里再导出。
 */
import { reactive } from 'vue'
import { clientApi } from './client-api'
import { currentOfflineOwner, loadCatalog, saveCatalog } from './offline-db'
import { offlinePaperResponse } from './offline-content'
import type {
  DifficultyFilter, EditorPaper, EditorView, Filter, Group,
  PaperSetInfo, Question, QuestionType, ResourceFile, Sheet, SubjectFilter,
  TypeFilter,
} from './types'
import { nextUid } from './util'
import type { ParsedSheet, BackfillPlan, ImportNote, BackfillEntry } from './importx'

export const TYPE_LABEL: Record<QuestionType, string> = {
  single: '单选题',
  multi: '多选题',
  uncertain: '不定项',
  truefalse: '判断题',
  fill: '填空题',
  subjective: '主观题',
  match: '配对题',
  order: '排序题',
}

export const TYPE_SHORT: Record<QuestionType, string> = {
  single: '单选',
  multi: '多选',
  uncertain: '不定项',
  truefalse: '判断',
  fill: '填空',
  subjective: '主观',
  match: '配对',
  order: '排序',
}

export const PROFILE_LABEL: Record<string, string> = {
  GENERAL: '通用', XINGCE: '行测', SHENLUN: '申论', CHINESE: '语文',
  MATH: '数学', ENGLISH: '英语', CUSTOM: '其他',
}

export const CHOICE: QuestionType[] = ['single', 'multi', 'uncertain', 'truefalse']
export const LETTERS = 'ABCDEFGH'.split('')

export interface ModalState {
  kind: 'text' | 'confirm' | 'errors' | 'paste' | 'waiting' | 'import'
  title: string
  label?: string
  message?: string
  value?: string
  rows?: number
  okText?: string
  resolve: (v: any) => void
}

/** 「导入文件」弹层的预览数据；仅类型被共享，不会把导入实现带进学习端。 */
export interface ImportPreview {
  fileName: string
  mode: 'questions' | 'backfill'
  sheets: ParsedSheet[]
  plan: BackfillPlan | null
  notes: ImportNote[]
  entries: BackfillEntry[]
  target: 'new' | 'current'
  skipQuestions?: number[]
  skipEntries?: number[]
}

export const state = reactive({
  /** 顶层工作模式：题库编辑 / 背诵词库编辑（两边的状态互不覆盖） */
  mode: 'paper' as 'paper' | 'recite',
  sets: [] as PaperSetInfo[],
  questionTotal: 0,
  paper: null as EditorPaper | null,
  sheet: 0,
  view: 'list' as EditorView,
  selected: [] as number[],
  dirty: false,
  expanded: [] as number[],
  query: '',
  filter: 'all' as Filter,
  typeFilter: 'all' as TypeFilter,
  subjectFilter: 'all' as SubjectFilter,
  subTopicFilter: 'all' as SubjectFilter,
  difficultyFilter: 'all' as DifficultyFilter,
  pane: 'answer' as 'answer' | 'records' | 'review',
  versions: [] as import('./types').VersionInfo[],
  versionLoading: false,
  resources: [] as ResourceFile[],
  resourceLoading: false,
  resourceSetId: 0,
  focused: null as number | null,
  groups: [] as Group[],
})

export const ui = reactive({
  toastText: '',
  toastKind: '' as '' | 'ok' | 'err',
  toastShow: false,
  modal: null as ModalState | null,
  busy: false,
  waitingId: null as string | null,
  waitingKind: null as string | null,
  draftSavedAt: 0,
  importPreview: null as ImportPreview | null,
  tool: null as 'issue' | 'version' | 'resource' | 'dedupe' | 'server' | null,
})

let toastTimer: number | undefined
export function toast(text: string, kind: '' | 'ok' | 'err' = '') {
  ui.toastText = text
  ui.toastKind = kind
  ui.toastShow = true
  window.clearTimeout(toastTimer)
  toastTimer = window.setTimeout(() => { ui.toastShow = false }, 3200)
}

export function askText(opts: {
  title: string
  label?: string
  value?: string
  rows?: number
  okText?: string
}): Promise<string | null> {
  return new Promise((resolve) => {
    ui.modal = {
      kind: 'text',
      title: opts.title,
      label: opts.label,
      value: opts.value ?? '',
      rows: opts.rows ?? 1,
      okText: opts.okText ?? '确定',
      resolve,
    }
  })
}

export function askConfirm(title: string, message: string, okText = '确定'): Promise<boolean> {
  return new Promise((resolve) => {
    ui.modal = { kind: 'confirm', title, message, okText, resolve }
  })
}

export function showErrors(title: string, message: string): Promise<void> {
  return new Promise((resolve) => {
    ui.modal = { kind: 'errors', title, message, resolve }
  })
}

export function closeModal(value?: unknown) {
  const m = ui.modal
  ui.modal = null
  m?.resolve(value)
}

/** 笔记不参与发布；题目 id 是跨页面共用的稳定数字标识。 */
export async function editNote(target: { id?: number; note?: string }, where: string): Promise<void> {
  const text = await askText({
    title: `笔记 · ${where}`,
    label: '笔记只挂在题目上，不参与发布；App 答题页和解析页读的是同一份。',
    value: target.note ?? '',
    rows: 6,
    okText: '保存笔记',
  })
  if (text === null) return
  if (!target.id) {
    toast('这题还没有同步到题库，暂时不能写笔记', 'err')
    return
  }
  try {
    const res = await clientApi.note(target.id, text)
    target.note = res.note
    toast(res.note ? '笔记已保存' : '笔记已清空', 'ok')
  } catch (e) {
    toast(e instanceof Error ? e.message : '保存笔记失败', 'err')
  }
}

export function currentSheet(): Sheet | null {
  return state.paper ? state.paper.sheets[state.sheet] ?? null : null
}

export function currentQuestions(): Question[] {
  return currentSheet()?.questions ?? []
}

export function groupsOf(qs: Question[]): Group[] {
  const out: Group[] = []
  let i = 0
  while (i < qs.length) {
    const material = (qs[i].material || '').trim()
    if (!material) { i++; continue }
    let j = i
    while (j + 1 < qs.length && (qs[j + 1].material || '').trim() === material) j++
    out.push({ start: i, end: j, material: qs[i].material })
    i = j + 1
  }
  return out
}

export function groupAt(groups: Group[], index: number): Group | null {
  return groups.find((g) => index >= g.start && index <= g.end) ?? null
}

export function refreshGroups() {
  state.groups = groupsOf(currentQuestions())
}

export function clearSelection() {
  state.selected = []
}

export function resetFilters() {
  state.filter = 'all'
  state.typeFilter = 'all'
  state.subjectFilter = 'all'
  state.subTopicFilter = 'all'
  state.difficultyFilter = 'all'
}

export async function loadSets() {
  try {
    const r = await clientApi.sets()
    state.sets = r.sets ?? []
    state.questionTotal = r.questionTotal ?? 0
    // 目录只是轻量缓存，帮助断网时仍然能看到已下载题库组；不触发内容下载。
    void saveCatalog(currentOfflineOwner(), 'sets', state.sets).catch(() => {})
  } catch (error) {
    const cached = await loadCatalog(currentOfflineOwner(), 'sets').catch(() => null)
    const sets = Array.isArray(cached?.items) ? cached.items as PaperSetInfo[] : []
    if (!sets.length) {
      throw new Error('当前离线，且还没有缓存题库目录；请联网打开一次题库后再试。')
    }
    state.sets = sets
    state.questionTotal = sets.reduce((sum, set) => sum + (set.questionCount || 0), 0)
    void error
  }
}

/** 把服务端试卷装入共享状态；是否处理未保存草稿由编辑器调用方决定。 */
export async function loadPaperIntoState(id: number, opts: { focusFirst?: boolean } = {}): Promise<boolean> {
  let p: Awaited<ReturnType<typeof clientApi.paper>>
  try {
    p = await clientApi.paper(id)
  } catch (error) {
    // 在线优先；只有确实安装了该组的离线内容才降级，未下载时给出明确提示。
    const offline = await offlinePaperResponse(id).catch(() => null)
    if (!offline) {
      const message = error instanceof Error ? error.message : '题库加载失败'
      throw new Error(`${message}；当前离线且这个题库组尚未下载离线内容，请联网后先下载。`)
    }
    p = offline
  }
  state.paper = {
    id: p.id,
    name: p.title,
    sheets: (p.sheets ?? []).map((s) => ({
      ...s,
      id: s.id,
      name: s.name,
      questions: (s.questions ?? []).map((q) => ({
        ...q,
        optionLayout: q.optionLayout ?? '',
        disabled: q.disabled ?? false,
        _uid: nextUid(),
        _issues: null,
      })),
    })),
  }
  state.resources = []
  state.resourceSetId = 0
  if (!state.paper.sheets.length) state.paper.sheets = [{ name: '试卷', questions: [] }]
  state.sheet = 0
  state.expanded = []
  state.focused = null
  state.dirty = false
  clearSelection()
  resetFilters()
  refreshGroups()
  if (opts.focusFirst !== false) {
    const first = currentQuestions()[0]
    if (first) {
      state.expanded = [first._uid]
      state.focused = first._uid
    }
  }
  return true
}

/** 学习端切换题库组：没有编辑器脏检查，也不清编辑器草稿。 */
export async function openClientSet(id: number): Promise<boolean> {
  return loadPaperIntoState(id)
}

/**
 * 复习/收藏可以跨题库。优先使用已加载的卷；只有找不到目标 GID 时才读取其他组，
 * 并把题面转成与整卷加载相同的临时 uid 结构，不改变当前浏览的试卷。
 */
export async function loadQuestionSheetsForGids(gids: string[]): Promise<Sheet[]> {
  const sheets = (state.paper?.sheets ?? []).map((s) => s)
  const questionGid = (q: Question) => q.serverGid || (q.id ? `local:${q.id}` : '')
  const found = new Set(sheets.flatMap((s) => s.questions.map(questionGid)))
  const missing = gids.filter((gid) => gid && !found.has(gid))
  if (!missing.length) return sheets

  const sets = state.sets.length ? state.sets : (await clientApi.sets()).sets ?? []
  for (const set of sets) {
    if (set.id <= 0 || set.archived) continue
    // 当前组已经在 sheets 里；跳过可避免重复请求。
    if (set.id === state.paper?.id) continue
    const paper = await clientApi.paper(set.id)
    for (const source of paper.sheets ?? []) {
      const sheet: Sheet = {
        ...source,
        questions: (source.questions ?? []).map((q) => ({
          ...q,
          optionLayout: q.optionLayout ?? '',
          disabled: q.disabled ?? false,
          _uid: nextUid(),
          _issues: null,
        })),
      }
      sheets.push(sheet)
      for (const q of sheet.questions) {
        const gid = questionGid(q)
        if (gid) found.add(gid)
      }
    }
    if (missing.every((gid) => found.has(gid))) break
  }
  return sheets
}

export function focusQuestion(index: number) {
  const q = currentQuestions()[index]
  if (!q) return
  if (!state.expanded.includes(q._uid)) state.expanded = [...state.expanded, q._uid]
  state.focused = q._uid
  requestAnimationFrame(() => {
    document
      .querySelector(`.qcard[data-uid="${q._uid}"]`)
      ?.scrollIntoView({ block: 'center', behavior: 'smooth' })
  })
}
