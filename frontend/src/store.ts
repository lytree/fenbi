import { evidenceWarning, evidenceBlocksPublish, relocateEvidence, evidenceRefs, evidenceV2 } from './shared/domain/materialEvidence'
import {webState} from './shared/api/web-state'
import { computed, reactive } from 'vue'
import {
  CHOICE, LETTERS, askConfirm, askText, clearSelection, closeModal, currentQuestions,
  currentSheet, focusQuestion, groupAt, loadSets, refreshGroups, resetFilters,
  showErrors, state, toast, ui,
} from './features/editor/paper-store'
import { api, serverMode } from './shared/api/api'
import { qtextDiagnostics } from './shared/render/markdown'
import { isJudgeQuestionType, normKeys } from './shared/render/qview'
import { hasScoringBasis } from './shared/domain/spec'

export { state, ui } from './features/editor/paper-store'
export {
  CHOICE, LETTERS, askConfirm, askText, clearSelection, closeModal, currentQuestions,
  currentSheet, editNote, focusQuestion, groupAt, groupsOf, loadSets, refreshGroups,
  reorderSets, resetFilters, setTree, showErrors, toast,
} from './features/editor/paper-store'
export type { SetNode } from './features/editor/paper-store'
import {
  loadServerSession, normalizeMediaPath, serverDeleteFile, serverFiles, serverFilePath, serverUploadFile, serverUpdatePaperMetadata,
  serverSets, serverPapers, ServerRequestError, type ServerSession,
} from './shared/api/server-api'
import type {
  DedupeResponse, PublishResponse, SearchHit, SearchResponse,
} from './shared/api/api'
import type {
  BankOverview, DifficultyFilter,
  EditorPaper, EditorView, Filter, Group, Issue, LibraryCatalog, LibraryItem,
  LibraryTag, MindMapCatalog, MindMapNode, MindMapSaveResult,
  MindMapSection, MindMapTopic, PaperSetInfo,
  QIssue, Question, QuestionType, ReciteCard, ReciteCatalog, ReciteCategory,
  ReciteSubjectInfo, ResourceFile, Sheet, SubjectFilter,
  TypeFilter, WireSheet, WordItem, PaperProfile, Publication,
} from './types'
import { formatTime, nextUid } from './shared/core/util'
import { parsePasted } from './features/editor/paste'
// Excel 解析器（含 xlsx 大依赖）仅在真正导入时动态加载，避免常驻编辑器启动内存。
import type { BackfillEntry, BackfillPlan, ImportNote, ParsedSheet } from './features/editor/importx'
import { typeName } from './shared/domain/xingce'
import { clearAllLessonDrafts, clearLessonDraft, hasUnsavedLessonDrafts, lessonDraftState, getLessonDraft } from './features/lesson/lesson-draft'
import {
  gradingSpecOf, gradingSpecIssues, responseSpecIssues, responseSpecOf, specSyntaxError, specObject,
  type SpecObject,
} from './shared/domain/spec'
import { hasBlockingIssues, reviewQuestions } from './features/editor/import-review'

/* ------------------------------------------------------------------ 常量 */

export { TYPE_LABEL, TYPE_SHORT, PROFILE_LABEL } from './features/editor/paper-store'
export type { ModalState, ImportPreview } from './features/editor/paper-store'

/* ------------------------------------------------------------------ 全库检索 / 查重 */

/** 搜索范围：本卷只走本地过滤；本组 / 全库走手机 SQL 检索 */
export type SearchScope = 'paper' | 'set' | 'all'

export const searchUi = reactive({
  scope: 'paper' as SearchScope,
  loading: false,
  error: '',
  result: null as SearchResponse | null,
  type: 'all',
  missing: 'all',
  includeDisabled: false,
})

export const dedupeUi = reactive({
  /** paper = 只查本卷；set = 查本组全部卷 */
  scope: 'paper' as 'paper' | 'set',
  threshold: 0.72,
  loading: false,
  error: '',
  result: null as DedupeResponse | null,
})

/** 管理端工具；import 只出现在试卷编辑模式，不进入共享学习端。 */
export type EditorTool = 'issue' | 'version' | 'resource' | 'dedupe' | 'server' | 'import' | 'grading' | 'completeness'

/** 同一 ui 的管理端视图；import 不进入共享学习端的工具类型。 */
export const editorUi = ui as Omit<typeof ui, 'tool'> & { tool: EditorTool | null }

/** 打开工具弹框；版本页顺手拉一次列表（和以前切页签时的口径一致） */
export const imagePicker = reactive<{ insert: ((path: string) => void) | null }>({ insert: null })

export function openTool(kind: EditorTool, insert?: (path: string) => void) {
  imagePicker.insert = insert ?? null
  editorUi.tool = kind
  if (kind === 'version') void loadVersions()
  if (kind === 'dedupe' && !dedupeUi.result && !dedupeUi.loading) void runDedupe()
}

export function closeTool() {
  imagePicker.insert = null
  ui.tool = null
}

/* ------------------------------------------------------------------ 基础工具 */

export function blankQuestion(type: QuestionType = 'single'): Question {
  const tf = type === 'truefalse'
  const structured = type === 'match' || type === 'order'
  const keys = structured ? [] : tf ? ['A', 'B'] : ['A', 'B', 'C', 'D']
  return {
    _uid: nextUid(),
    type,
    subject: '',
    material: '',
    images: '',
    stem: '',
    options: keys.map((key) => ({ key, text: tf ? (key === 'A' ? '正确' : '错误') : '' })),
    answer: '',
    analysis: '',
    knowledge: '',
    difficulty: '',
    region: '',
    source: '',
    year: '',
    score: '',
    keywords: '',
    /** 选项排布：'' = 单列 1×4（默认），'2x2' = 两列 */
    optionLayout: '',
    disabled: false,
    _issues: null,
  }
}

const isLegacyJudge = (q: Pick<Question, 'type'>) => isJudgeQuestionType(q.type) && q.type !== 'truefalse'
/** Existing two-key legacy choices only. Never create, reorder, or normalize persisted options on read. */
export function legacyJudgeChoice(q: Pick<Question, 'type' | 'options'>): boolean {
  return isLegacyJudge(q) && q.options.length === 2 &&
    q.options.some(o => o.key === 'A') && q.options.some(o => o.key === 'B')
}

export function legacyJudgeWarning(q: Pick<Question, 'type' | 'options' | 'answer'>): string {
  if (!isLegacyJudge(q)) return ''
  if (!legacyJudgeChoice(q)) return '旧判断题选项不是原有 A/B 两项，原选项已保留，请核对。'
  if (q.answer.trim() && normKeys(q.type, q.answer).length !== 1)
    return '旧判断题答案未识别，原值已保留：' + q.answer
  return ''
}

export function ansSet(q: Question): string[] {
  if (isLegacyJudge(q)) return legacyJudgeChoice(q) ? normKeys(q.type, q.answer) : []
  if (q.type === 'truefalse') return q.answer ? [q.answer] : []
  // 答案有三种常见写法：AC / A,C / A C（导入的卷子多是第一种，网页手点的是第二种）。
  // 统一按字母拆开，选中态与「答案不在选项范围内」的校验才是同一个口径
  return (q.answer || '').toUpperCase().split(/[^A-H]+/).filter(Boolean)
}

export function ansValues(q: Question): string[] {
  if (q.type === 'truefalse') return ['正确', '错误']
  return q.options.map((o) => o.key)
}

export function toggleAnswer(q: Question, val: string) {
  const current = ansSet(q)
  if (isLegacyJudge(q)) {
    if (!legacyJudgeChoice(q) || (val !== 'A' && val !== 'B')) return
    // Explicit user selection only: keep raw kind and options, write the chosen existing key.
    updateQuestion(q, 'answer', current.includes(val) ? '' : val)
    return
  }
  const multi = q.type === 'multi' || q.type === 'uncertain'
  let next: string[]
  if (multi) next = current.includes(val) ? current.filter((x) => x !== val) : [...current, val]
  else next = current.includes(val) ? [] : [val]
  q.answer = q.type === 'truefalse' ? next[0] ?? '' : next.sort().join(',')
}

/** 单题的即时检查：纯函数，不缓存（渲染期写缓存会和响应式打架） */
export function localIssues(q: Question): QIssue[] {
  const out: QIssue[] = []
  // 禁用题不参与卷面，也就不该报「题干为空 / 缺答案」——它本来就没打算发布
  if (q.disabled) return out
  if (!q.stem.trim()) out.push({ level: 'error', field: 'stem', message: '题干为空，请填写题干' })
  const opts = q.options.filter((o) => o.text.trim())
  if ((CHOICE.includes(q.type) || legacyJudgeChoice(q)) && opts.length < 2) {
    const empty = q.options.findIndex(o => !o.text.trim())
    out.push({ level: 'error', field: empty < 0 ? 'add-option' : `option-${empty}`, message: '选择题至少要 2 个有内容的选项' })
  }
  const legacyWarning = legacyJudgeWarning(q)
  if (legacyWarning) out.push({ level: 'warn', field: 'answer', message: legacyWarning })
  if (!hasScoringBasis(q)) {
    out.push({ level: 'warn', field: 'answer', message: '还没填答案（App 里按「待补答案」处理）' })
  } else if (['single', 'multi', 'uncertain'].includes(q.type)) {
    const letters = ansSet(q)
    const keys = opts.map((o) => o.key)
    if (letters.some((l) => !keys.includes(l))) out.push({ level: 'warn', field: 'answer', message: '答案不在选项范围内' })
    if (q.type === 'single' && letters.length > 1) out.push({ level: 'warn', field: 'answer', message: '单选题给了多个答案，App 会按多选判' })
  }
  // 结构化规格：语法错误与字段规则并入同一份校验面板，error 拦发布。
  const responseRaw = responseSpecOf(q)
  const gradingRaw = gradingSpecOf(q)
  const responseSyntax = specSyntaxError(responseRaw)
  const gradingSyntax = specSyntaxError(gradingRaw)
  if (responseSyntax) out.push({ level: 'error', field: 'response', message: `作答规格：${responseSyntax}` })
  else responseSpecIssues(responseRaw, q).forEach((x) => {
    out.push({ level: x.level, field: 'response', message: `作答规格：${x.message}` })
  })
  if (gradingSyntax) out.push({ level: 'error', field: 'grading', message: `评分规格：${gradingSyntax}` })
  else gradingSpecIssues(gradingRaw).forEach((x) => {
    out.push({ level: x.level, field: 'grading', message: `评分规格：${x.message}` })
  })
  const evidence = evidenceWarning(gradingRaw, q.material)
  if (evidence) out.push({ level: evidenceBlocksPublish(gradingRaw,q.material) ? 'error' : 'warn', field: 'material-evidence', message: evidence })
  return out
}

// 只重新解析发生变化的题目，避免每次输入都对所有卷执行 QText 扫描。
const questionChecks = new WeakMap<Question, Readonly<{ value: QIssue[] }>>()

function questionIssues(q: Question) {
  let check = questionChecks.get(q)
  if (!check) {
    check = computed(() => {
      const issues = localIssues(q)
      const inspect = (field: string, label: string, value: string, profile: 'block' | 'inline' | 'reference' = 'block') => {
        if (!value) return
        for (const item of qtextDiagnostics(value, profile)) {
          issues.push({ level: 'warn', field, message: `${label}：${item.message}` })
        }
      }
      inspect('stem', '题干', q.stem)
      q.options.forEach((o, index) => inspect(`option-${index}`, `选项 ${o.key}`, o.text, 'inline'))
      if (q.type === 'subjective') inspect('answer', '参考答案', q.answer, 'reference')
      inspect('analysis', '解析', q.analysis)
      return issues
    })
    questionChecks.set(q, check)
  }
  return check.value
}

export function collectIssues(): Issue[] {
  return state.paper?.sheets.flatMap((s, sheet) => sheetIssues(s.questions, sheet)) ?? []
}

function sheetIssues(qs: Question[], sheet: number): Issue[] {
  const runs = new Map<string, number[]>()
  let previousMaterial = ''
  // 材料组以「连续同材料的首题下标」作标识，-1 表示这道题不带材料
  let materialGroup = -1
  const out: Issue[] = []
  const seen = new Map<string, { index: number; group: number }>()

  qs.forEach((q, i) => {
    if (q.disabled) return
    questionIssues(q).forEach((x) => {
      out.push({ ...x, sheet, index: i, message: `第 ${i + 1} 题：${x.message}` })
    })
    const material = (q.material || '').trim()
    if (material && material !== previousMaterial) {
      if (!runs.has(material)) runs.set(material, [])
      runs.get(material)!.push(i)
      materialGroup = i
      for (const item of qtextDiagnostics(q.material)) {
        out.push({ level: 'warn', field: 'material', sheet, index: i, message: `第 ${i + 1} 题 · 材料：${item.message}` })
      }
    } else if (!material) {
      materialGroup = -1
    }
    previousMaterial = material
    const stem = q.stem.trim()
    if (stem) {
      const prev = seen.get(stem)
      // 同一材料组内的小题共用材料，题干逐字相同属正常写法，不按重复题处理
      const sameGroup = prev !== undefined && prev.group >= 0 && prev.group === materialGroup
      if (prev !== undefined && !sameGroup) {
        out.push({
          level: 'warn', field: 'stem', sheet, index: i,
          message: `第 ${i + 1} 题：题干与第 ${prev.index + 1} 题完全相同，App 会把后一道当重复题去掉`,
        })
      } else if (prev === undefined) {
        seen.set(stem, { index: i, group: materialGroup })
      }
    }
  })

  // 材料组被拆：同一段材料在卷面上出现成多段
  runs.forEach((starts) => {
    if (starts.length > 1) {
      out.push({
        level: 'warn', field: 'material', sheet, index: starts[1],
        message: `同一则材料分别从第 ${starts.map((s) => s + 1).join('、')} 题开始，中间隔了别的题，会拆成多个材料组`,
      })
    }
  })

  return out
}

export function issueCounts(): { errors: number; warns: number } {
  return issueStats.value
}

/**
 * 校验计数按依赖缓存。
 *
 * 以前每次渲染都全量扫一遍（App 里两处各调一次 counts()），千题规模下
 * 光是打字就一直在重算 —— 搜索框每敲一个字都会触发整页渲染。
 */
export const issueStats = computed(() => {
  const all = collectIssues()
  return {
    errors: all.filter((i) => i.level === 'error').length,
    warns: all.filter((i) => i.level === 'warn').length,
  }
})

export function isExpanded(uid: number) {
  return state.expanded.includes(uid)
}

export function toggleExpand(uid: number) {
  state.expanded = isExpanded(uid)
    ? state.expanded.filter((x) => x !== uid)
    : [...state.expanded, uid]
  state.focused = isExpanded(uid) ? uid : null
}

export function markDirty() {
  state.dirty = true
  ui.draftSavedAt = 0
  scheduleDraftSave()
}

/* ------------------------------------------------------------------ 多选 */

export function isSelected(uid: number): boolean {
  return state.selected.includes(uid)
}

export function toggleSelected(uid: number) {
  state.selected = isSelected(uid)
    ? state.selected.filter((x) => x !== uid)
    : [...state.selected, uid]
}

export function selectOnly(uid: number) {
  state.selected = [uid]
}

export function selectMany(uids: number[]) {
  state.selected = [...new Set(uids)]
}

/** 按卷面顺序返回选中的 uid（拖动 / 批量操作都按卷面顺序处理） */
export function selectedUids(): number[] {
  return currentQuestions()
    .filter((q) => state.selected.includes(q._uid))
    .map((q) => q._uid)
}

/* ------------------------------------------------------------------ 载入 / 发布 */

/**
 * 归档 / 恢复一组。
 *
 * 归档不删任何东西：题目、作答记录都留着，App 首页与网页侧栏默认不再显示，
 * 随时能恢复——所以这一步不走手机确认。归档的正好是当前打开的那组时，
 * 顺手把编辑器关掉，免得对着一个已经收起的组继续改。
 */
export async function setSetArchived(id: number, archived: boolean): Promise<boolean> {
  const title = state.sets.find((s) => s.id === id)?.title ?? state.paper?.name ?? ''
  try {
    await api.archiveSet(id, archived)
  } catch (e) {
    toast(e instanceof Error ? e.message : '归档失败', 'err')
    return false
  }
  if (archived && state.paper?.id === id) {
    state.paper = null
    state.dirty = false
    state.sheet = 0
    state.expanded = []
    state.focused = null
  }
  await loadSets()
  toast(
    archived ? `已归档「${title}」，点「归档」里的「恢复」可以拿回来` : `「${title}」已恢复`,
    'ok',
  )
  return true
}

let openSetGeneration = 0

export async function openSet(id: number, opts: { force?: boolean; canApply?: () => boolean; onlineOnly?: boolean } = {}): Promise<boolean> {
  const generation = ++openSetGeneration
  const previous = state.paper
  const owner = draftPrefix()
  // 普通题目草稿按账号+套卷持久化，不再用切换代替丢弃。
  // 人工讲解草稿仍以临时题号缓存，必须保存或明确放弃；不得误带入另一组。
  const lessonSignature = () => JSON.stringify([...lessonDraftState.dirtyUids].map(uid => [uid, getLessonDraft(uid)]))
  const beforeLessons = lessonSignature()
  if (hasUnsavedLessonDrafts()) {
    const ok = await askConfirm('人工讲解尚未保存',
      '题目修改会保留为本机草稿。未保存的人工讲解脚本不能跨组恢复，是否放弃这些讲解修改？', '仅放弃讲解修改')
    if (!ok) return false
  }
  const canApply = () => {
    if (generation !== openSetGeneration || previous !== state.paper || owner !== draftPrefix() ||
        lessonSignature() !== beforeLessons || (opts.canApply && !opts.canApply())) return false
    if (state.dirty) {
      if (state.paper?.draftOwner && state.paper.draftOwner !== owner) {
        toast('账号已变化，请切回原账号后处理草稿', 'err')
        return false
      }
      flushDraft()
      if (ui.draftFailed) {
        toast('本机草稿保存失败，请下载草稿或释放空间后再切换', 'err')
        return false
      }
    }
    return true
  }
  if (!canApply()) return false
  const { loadPaperIntoState } = await import('./features/editor/paper-store')
  if (!await loadPaperIntoState(id, { canApply, onlineOnly: opts.onlineOnly })) return false
  if (state.paper) state.paper.draftOwner = owner
  clearAllLessonDrafts()
  window.clearTimeout(draftTimer)
  ui.draftSavedAt = 0
  ui.draftFailed = false
  // force 表示发布/版本操作后重读服务端，不悄悄覆盖新版本；旧草稿仍可按组恢复。
  const current = state.paper
  if (!opts.force && current) {
    const saved = readDraft(current)
    if (saved) {
      applyDraft(saved, current.id)
      toast('已继续本机未发布草稿，发布时仍检查服务端版本', 'ok')
    }
  }
  void loadVersions()
  return true
}

export function newPaper(name: string, parentId = 0): boolean {
  if (state.dirty) {
    if (state.paper?.draftOwner && state.paper.draftOwner !== draftPrefix()) {
      toast('账号已变化，请切回原账号后处理草稿', 'err')
      return false
    }
    flushDraft()
    if (ui.draftFailed) {
      toast('本机草稿保存失败，请先下载草稿或释放空间', 'err')
      return false
    }
  }
  ++openSetGeneration
  clearAllLessonDrafts()
  window.clearTimeout(draftTimer)
  ui.draftSavedAt = 0
  ui.draftFailed = false
  state.paper = { id: 0, name, parentId, draftOwner: draftPrefix(), sheets: [{ name: '试卷', questions: [] }] }
  state.sheet = 0
  state.expanded = []
  state.focused = null
  state.dirty = true
  state.versions = []
  clearSelection()
  resetFilters()
  scheduleDraftSave()
  refreshGroups()
  return true
}


export function serialize(): WireSheet[] {
  return (state.paper?.sheets ?? []).map((s) => ({
    // 保留 profile/configJson 及未来新增的卷级字段，只转换题目里的网页临时字段。
    ...s,
    id: s.id,
    name: s.name,
    questions: s.questions.map((q) => {
      const { _uid, _issues, ...rest } = q
      return rest
    }),
  }))
}

/**
 * 发布到题库。
 *
 * 登录会话就是写权限：点「发布到题库」直接写库，返回发布结果。
 */
export async function publish(opts: { replace?: boolean } = {}): Promise<boolean> {
  const paper = state.paper
  if (!paper || ui.busy) return false
  const title = (paper.name || '').trim()
  if (!title) { toast('先给这一组起个名字', 'err'); return false }
  if (issueCounts().errors) {
    openTool('issue')
    toast('请先修复各卷中的错误', 'err')
    return false
  }
  if (paper.draftOwner && paper.draftOwner !== draftPrefix()) {
    await showErrors('登录状态已变化', '请切回打开这份草稿时的账号和服务器再发布。')
    return false
  }
  if (serverMode() && paper.id > 0 && !paper.publishBase) {
    await showErrors('缺少发布版本', '旧草稿或离线内容没有服务器版本，请先下载草稿备份，再联网打开原组核对。')
    return false
  }
  const snapshot = JSON.stringify(serialize())
  const sheets: WireSheet[] = JSON.parse(snapshot)
  if (!sheets.length || sheets.every((s) => !s.questions.some(isEnabled)) && !(serverMode() && paper.publishBase && sheets.some(s => s.questions.length))) {
    toast('还一道可用的题都没有，先加题（或启用已禁用的题）', 'err')
    return false
  }
  ui.busy = true
  try {
    const r = await api.publish(title, !!opts.replace, sheets, paper.parentId ?? 0, paper.publishBase)
    if (paper !== state.paper) return true
    if (title !== paper.name.trim() || snapshot !== JSON.stringify(serialize())) {
      markDirty()
      flushDraft()
      toast('已发布提交时的版本，后续修改仍在本页。请下载草稿并核对最新版本。')
      return true
    }
    await afterPublished(paper, title, r)
    return true
  } catch (e) {
    const msg = e instanceof Error ? e.message : '发布失败'
    if (msg.includes('确认覆盖')) {
      const ok = await askConfirm(
        '已经有同名的一组',
        `${msg}\n\n覆盖发布是原地合并：题目按 id 更新，练习记录与未交卷草稿全部保留；从卷面上去掉的题只停用、不删除。确定覆盖吗？`,
        '覆盖发布',
      )
      if (ok && paper === state.paper && title === paper.name.trim() && snapshot === JSON.stringify(serialize())) {
        ui.busy = false
        return await publish({ replace: true })
      }
      return false
    }
    await showErrors('发布没成功', msg)
    return false
  } finally {
    ui.busy = false
  }
}

/** 发布成功后统一收尾：记住组 id、清掉未发布标记和草稿、刷新列表与版本 */
async function afterPublished(paper: EditorPaper, title: string, r: PublishResponse): Promise<void> {
  paper.id = r.setId
  state.dirty = false
  // 材料编辑区可能还没失焦就按了 Ctrl+S，发布后按最新内容重算一次分组
  refreshGroups()
  clearDraft()
  await loadSets()
  // 服务器模式：重新打开这组，把服务端分配的 gid / rev 带回内存，下次发布才不会重复建题
  if (paper !== state.paper || state.dirty) return
  if (loadServerSession()) {
    if (!await openSet(paper.id, { force: true, canApply: () => paper === state.paper && !state.dirty })) return
  }
  await loadVersions()
  const archived = r.version ? ' · 旧内容已存为版本' : ''
  const off = r.disabledQuestions ? ` · ${r.disabledQuestions} 题已禁用` : ''
  toast(
    `已发布「${title}」· ${r.questionCount} 题${off}${r.replaced ? ' · 覆盖了同名组' : ''}${archived}` +
      (loadServerSession() ? '，可在工作表中设置下载权限' : '，手机上就能刷'),
    'ok',
  )
}

/* ------------------------------------------------------------------ 题目操作 */

export function addQuestion(afterIndex?: number, type: QuestionType = 'single') {
  const qs = currentQuestions()
  const q = blankQuestion(type)
  const at = afterIndex === undefined ? qs.length : afterIndex + 1
  qs.splice(at, 0, q)
  state.expanded = [q._uid]
  state.focused = q._uid
  // An explicit creation must be editable even if an old search/filter excludes its blank contents.
  if (!visibleIndexes().includes(at)) { state.query = ''; resetFilters() }
  markDirty()
  refreshGroups()
  return q
}

/**
 * 在材料组末尾加一道小题：材料文本直接复制，落进去就是同一组，
 * 不用再点「沿用上一题材料」。
 */
export function addQuestionToGroup(startIndex: number) {
  const g = state.groups.find((x) => x.start === startIndex)
  if (!g) return
  const q = addQuestion(g.end)
  // 取题上的当前文本而不是组快照：材料编辑区可能刚改过、还没重新分组
  q.material = currentQuestions()[g.start]?.material ?? g.material
  refreshGroups()
  return q
}

/**
 * 「删除」一道题 = **禁用**，不是真删。
 *
 * 手机上题行和作答记录都留着：删掉的话，历史记录里那一次的作答就成了找不到题的孤儿，
 * 收藏 / 笔记也跟着没。禁用的题在编辑器里置灰、留在原位，随时点「启用」回来。
 * 例外：这次新加、还没发布过的题（没有 id）库里根本没有它，直接从列表拿走。
 */
export function disableQuestion(uid: number) {
  const qs = currentQuestions()
  const i = qs.findIndex((q) => q._uid === uid)
  if (i < 0) return
  const q = qs[i]
  if (!q.id) {
    qs.splice(i, 1)
    clearLessonDraft(uid)
    state.expanded = state.expanded.filter((x) => x !== uid)
    state.selected = state.selected.filter((x) => x !== uid)
    if (state.focused === uid) state.focused = null
  } else {
    q.disabled = true
    q._issues = null
    state.expanded = state.expanded.filter((x) => x !== uid)
    if (state.focused === uid) state.focused = null
  }
  markDirty()
  refreshGroups()
}

/** 把一道禁用题重新启用（发布后才会回到 App 的卷面里） */
export function enableQuestion(uid: number) {
  const qs = currentQuestions()
  const q = qs.find((x) => x._uid === uid)
  if (!q || !q.disabled) return
  q.disabled = false
  q._issues = null
  markDirty()
  refreshGroups()
}

/** 一道题是不是启用的（老草稿里没有这个字段 = 启用） */
export function isEnabled(q: { disabled?: boolean }): boolean {
  return !q.disabled
}

/** 当前卷里启用的题数（侧栏、发布前的计数都用它） */
export function enabledCount(sheet: Sheet | null | undefined): number {
  return (sheet?.questions ?? []).filter(isEnabled).length
}

export function duplicateQuestion(uid: number) {
  const qs = currentQuestions()
  const i = qs.findIndex((q) => q._uid === uid)
  if (i < 0) return
  const copy: Question = JSON.parse(JSON.stringify(qs[i]))
  delete copy.serverGid
  delete copy.id
  copy._uid = nextUid()
  copy._issues = null
  qs.splice(i + 1, 0, copy)
  state.expanded = [copy._uid]
  state.focused = copy._uid
  markDirty()
  refreshGroups()
}

export function moveQuestion(uid: number, delta: number) {
  const qs = currentQuestions()
  const i = qs.findIndex((q) => q._uid === uid)
  const j = i + delta
  if (i < 0 || j < 0 || j >= qs.length) return
  const [q] = qs.splice(i, 1)
  qs.splice(j, 0, q)
  markDirty()
  refreshGroups()
}

/* ------------------------------------------------------------------ 分组板：拖拽与批量操作 */

export type DropTarget =
  | { kind: 'pool' }
  | { kind: 'group'; start: number }
  | { kind: 'index'; uid: number; position: 'before' | 'after' }

/**
 * 把题目移动到池子或材料组。
 *
 * 数据口径不变：材料仍然「连续 + 全文相等」才算一组，所以拖进材料组时不能只改
 * `material`——必须把题挪到组内（拖到组尾 / 某道小题前），否则卷面上会裂成两组。
 * 拖进池子则清空材料、挪到卷尾。
 */
export function moveQuestionsTo(uids: number[], target: DropTarget) {
  const qs = currentQuestions()
  if (!qs.length) return
  const moving = qs.filter((q) => uids.includes(q._uid))
  if (!moving.length) return
  const movingSet = new Set(moving.map((q) => q._uid))

  let material = ''
  let anchorUid: number | null = null
  let beforeAnchor = false

  if (target.kind === 'group') {
    const g = state.groups.find((x) => x.start === target.start)
    if (!g) return
    material = qs[g.start]?.material ?? g.material
    // 组尾若也在拖动集合里，退到组内最后一道没被拖走的题，别把整批甩到卷末
    for (let i = g.end; i >= g.start; i--) {
      if (!movingSet.has(qs[i]._uid)) { anchorUid = qs[i]._uid; break }
    }
    // 整组都在拖：没有可依附的锚点，当作原地不动
    if (anchorUid === null) return
  } else if (target.kind === 'index') {
    const idx = qs.findIndex((q) => q._uid === target.uid)
    if (idx < 0) return
    const g = groupAt(state.groups, idx)
    material = g ? (qs[g.start]?.material ?? g.material) : ''
    anchorUid = target.uid
    beforeAnchor = target.position === 'before'
    if (movingSet.has(target.uid)) {
      // 目标本身也在拖动集合里：插到它前面最近一道没被拖走的题后面
      anchorUid = null
      beforeAnchor = false
      for (let i = idx - 1; i >= 0; i--) {
        if (!movingSet.has(qs[i]._uid)) { anchorUid = qs[i]._uid; break }
      }
    }
  }

  // 拖到自己身上：什么都不做，避免题在数组里「原地转一圈」
  if (anchorUid !== null && movingSet.has(anchorUid)) {
    if (moving.length === 1) return
  }

  const block = moving.slice()
  // 只有「独立题」才在数组里单独占位；按卷面顺序取出后整体插入
  const rest = qs.filter((q) => !movingSet.has(q._uid))
  for (const q of block) {
    q.material = material
    q._issues = null
  }

  let at = rest.length
  if (anchorUid !== null && !movingSet.has(anchorUid)) {
    const anchor = rest.findIndex((q) => q._uid === anchorUid)
    if (anchor >= 0) at = beforeAnchor ? anchor : anchor + 1
  }
  rest.splice(at, 0, ...block)
  qs.splice(0, qs.length, ...rest)

  state.focused = block[block.length - 1]._uid
  markDirty()
  refreshGroups()
}

/** 整组拖动：把一则材料连同它的小题一起移动到另一组前 / 后 */
export function moveGroupTo(start: number, targetStart: number, position: 'before' | 'after' = 'before') {
  if (start === targetStart) return
  const qs = currentQuestions()
  const from = state.groups.find((g) => g.start === start)
  const to = state.groups.find((g) => g.start === targetStart)
  if (!from || !to) return

  const block = qs.slice(from.start, from.end + 1)
  const rest = [...qs.slice(0, from.start), ...qs.slice(from.end + 1)]
  const anchorUid = position === 'before' ? qs[to.start]?._uid : qs[to.end]?._uid
  const anchor = rest.findIndex((q) => q._uid === anchorUid)
  const at = anchor < 0 ? rest.length : position === 'before' ? anchor : anchor + 1
  rest.splice(at, 0, ...block)
  qs.splice(0, qs.length, ...rest)

  markDirty()
  refreshGroups()
}

/** 把选中的题并进某个材料组（追加到组尾） */
export function assignSelectedToGroup(start: number) {
  const uids = selectedUids()
  if (!uids.length) return
  moveQuestionsTo(uids, { kind: 'group', start })
  clearSelection()
}

/** 把选中的题移出材料组，回到「未分组」 */
export function ungroupSelected() {
  const uids = selectedUids()
  if (!uids.length) return
  moveQuestionsTo(uids, { kind: 'pool' })
  clearSelection()
}

export function setQuestionVisibility(ids: number[], visible: boolean) {
  const selected = new Set(ids)
  let changed = false
  for (const q of currentQuestions()) {
    if (!selected.has(q._uid) || isEnabled(q) === visible) continue
    q.disabled = !visible
    q._issues = null
    changed = true
  }
  clearSelection()
  if (changed) {
    markDirty()
    refreshGroups()
  }
}

/** 批量「删除」选中的题 = 批量禁用；还没发布过的新题直接移除 */
export function disableSelected() {
  const uids = new Set(state.selected)
  if (!uids.size) return
  const qs = currentQuestions()
  for (let i = qs.length - 1; i >= 0; i--) {
    if (!uids.has(qs[i]._uid)) continue
    if (qs[i].id) {
      qs[i].disabled = true
      qs[i]._issues = null
    } else {
      clearLessonDraft(qs[i]._uid)
      qs.splice(i, 1)
    }
  }
  state.expanded = state.expanded.filter((x) => !uids.has(x))
  if (state.focused !== null && uids.has(state.focused)) state.focused = null
  clearSelection()
  markDirty()
  refreshGroups()
}

export function updateQuestion(q: Question, field: keyof Question, value: string) {
  if(field==='material')replaceQuestionMaterial(q,value)
  else (q as any)[field] = value
  q._issues = null
  markDirty()
  if (field === 'material') refreshGroups()
}

/** Preserve only provably unchanged anchors when author edits the material. */
export function replaceQuestionMaterial(q:Question,text:string){
  if(q.material===text)return
  const grading=specObject(gradingSpecOf(q))
  const next=relocateEvidence(grading,q.material,text)
  q.material=text
  if(next&&grading){q.gradingSpec={...grading,materialEvidence:next};q.gradingJson=null}
  q._issues=null
}
export function releaseStaleEvidence(questions:readonly Question[]):number{
  let count=0
  for(const q of questions){
    const grading=specObject(gradingSpecOf(q));if(!grading)continue
    const refs=evidenceRefs(grading,q.material)
    if(!refs.some(r=>r.state==='stale'))continue
    const next=refs.map(r=>{if(r.state!=='stale')return r;count++;return {id:r.id,state:'pending' as const}})
    setQuestionSpec(q,'gradingSpec',{...grading,materialEvidence:evidenceV2(next)})
  }
  return count
}
/** 写入结构化作答 / 评分规格；空规格还原成 null，并清掉旧字段别名。 */
export function setQuestionSpec(q: Question, field: 'responseSpec' | 'gradingSpec', spec: SpecObject | null) {
  const value = spec && Object.keys(spec).length ? spec : null
  ;(q as unknown as Record<string, unknown>)[field] = value
  if (field === 'responseSpec') q.responseJson = null
  else q.gradingJson = null
  q._issues = null
  markDirty()
}

export function setSheetConfig(index: number, config: SpecObject | null) {
  const sheet = state.paper?.sheets[index]
  if (!sheet) return
  sheet.configJson = config && Object.keys(config).length ? config : null
  markDirty()
}

export function setQuestionType(q: Question, type: QuestionType) {
  if (type === 'truefalse') {
    const prev = q.answer
    q.options = [
      { key: 'A', text: '正确' },
      { key: 'B', text: '错误' },
    ]
    q.answer = prev === 'A' || prev === '正确' ? '正确' : prev === 'B' || prev === '错误' ? '错误' : ''
  }
  q.type = type
  q._issues = null
  markDirty()
  refreshGroups()
}

export function addOption(q: Question) {
  const used = new Set(q.options.map((o) => o.key))
  const key = LETTERS.find((l) => !used.has(l))
  if (!key) { toast('最多 8 个选项'); return }
  q.options.push({ key, text: '' })
  q._issues = null
  markDirty()
}

export function removeOption(q: Question, key: string) {
  if (q.options.length <= 2) return
  q.options = q.options.filter((o) => o.key !== key)
  q.answer = ansSet(q).filter((x) => x !== key).join(',')
  q._issues = null
  markDirty()
}

/**
 * 改材料组正文：写回组内每一题。
 *
 * `refresh = false` 供材料编辑区连续输入时用——分组要等失焦再重算，
 * 否则材料被删空的瞬间这一组就没了，输入框和焦点会一起消失。
 */
export function setGroupMaterial(startIndex: number, text: string, refresh = true) {
  const qs = currentQuestions()
  const g = state.groups.find((x) => x.start === startIndex)
  if (!g) return
  for (let i = g.start; i <= g.end; i++) {
    replaceQuestionMaterial(qs[i],text)
    qs[i]._issues = null
  }
  markDirty()
  if (refresh) refreshGroups()
}

/** 把上一题的材料沿用过来（这两题就并成一个材料组了） */
export function adoptPreviousMaterial(q: Question) {
  const qs = currentQuestions()
  const i = qs.findIndex((x) => x._uid === q._uid)
  if (i <= 0) return
  replaceQuestionMaterial(q,qs[i - 1].material)
  q._issues = null
  markDirty()
  refreshGroups()
}

export function ungroupMaterial(q: Question) {
  replaceQuestionMaterial(q,'')
  q._issues = null
  markDirty()
  refreshGroups()
}

/** 当前打开的组编号；新建还没发布的组是 0（图片先落手机端的 draft 目录） */
export function currentSetId(): number {
  const id = state.paper?.id ?? 0
  return id > 0 ? id : 0
}

export async function uploadImage(file: File, replacePath?: string): Promise<string | null> {
  // 只在显示图片时拼接当前登录的服务器地址。
  const session = loadServerSession()
  if (session) {
    try {
      const media = await serverUploadFile(session, file)
      const url = serverFilePath(media)
      if (replacePath) replaceImageRefs(replacePath, url)
      toast(`图片已上传到服务器：${media.name}`, 'ok')
      if (state.resourceSetId === currentSetId()) void loadResources()
      return url
    } catch (e) {
      toast(e instanceof Error ? e.message : '图片上传失败', 'err')
      return null
    }
  }
  try {
    const path = await api.upload(file, currentSetId(), replacePath)
    toast(replacePath ? `已替换这张图：${path}` : `图片已存进手机：${path}`, 'ok')
    // 资源面板开着时顺手刷新，别让新图要手动点「刷新」才出现
    if (state.resourceSetId === currentSetId()) void loadResources()
    return path
  } catch (e) {
    toast(e instanceof Error ? e.message : '图片上传失败', 'err')
    return null
  }
}

/** 服务器图片「换图」：URL 变了，把引用旧地址的题目文本一并改写。 */
function replaceImageRefs(from: string, to: string) {
  const paper = state.paper
  if (!paper || from === to) return
  const swap = (text: string) => text.replace(/(!\[[^\]]*\]\(\s*)([^)\s]+)(\s*\))/g,
    (match, prefix, src, suffix) => normalizeMediaPath(src) === from ? prefix + to + suffix : match)
  for (const sheet of paper.sheets) {
    for (const q of sheet.questions) {
      q.material = swap(q.material)
      q.stem = swap(q.stem)
      q.answer = swap(q.answer)
      q.analysis = swap(q.analysis)
      for (const option of q.options) option.text = swap(option.text)
    }
  }
  markDirty()
  refreshGroups()
}

function serverFileId(url: string): string | null {
  const match = url.match(/\/v1\/files\/([^/?#]+)\/?(?:[?#].*)?$/)
  return match ? decodeURIComponent(match[1]) : null
}

/* ------------------------------------------------------------------ 图片资源（按组编号分目录） */

/** 拉当前这组的图片列表；新组（id=0）读的是手机端的 draft 目录。 */
export async function loadResources(): Promise<void> {
  const setId = currentSetId()
  if (!state.paper && !serverMode()) {
    state.resources = []
    state.resourceSetId = setId
    return
  }
  state.resourceLoading = true
  const session = loadServerSession()
  if (session) {
    // 登录服务器后，资源面板换成服务端媒体库（列表按账号隔离，不分组）
    try {
      const files = await serverFiles(session, 'image')
      state.resources = files.map((f) => ({
        path: serverFilePath(f),
        name: f.name,
        size: f.bytes,
        mtime: f.createdAt,
      }))
      state.resourceSetId = setId
    } catch (error) {
      toast(error instanceof Error ? error.message : '图片资源加载失败', 'err')
      state.resources = []
      state.resourceSetId = setId
    } finally {
      state.resourceLoading = false
    }
    return
  }
  try {
    const r = await api.resources(setId)
    state.resources = r.files ?? []
    state.resourceSetId = setId
  } catch {
    state.resources = []
    state.resourceSetId = setId
  } finally {
    state.resourceLoading = false
  }
}

export async function deleteResource(file: ResourceFile): Promise<void> {
  const ok = await askConfirm(
    '删掉这张图？',
    `${file.path}\n\n删除后，所有试卷组和历史版本中引用此图的位置都将无法显示。`,
    '删图',
  )
  if (!ok) return
  const session = loadServerSession()
  const id = session ? serverFileId(file.path) : null
  if (session && id) {
    try {
      await serverDeleteFile(session, id)
      state.resources = state.resources.filter((x) => x.path !== file.path)
      toast('图片已从服务器删除', 'ok')
    } catch (e) {
      toast(e instanceof Error ? e.message : '删图失败', 'err')
    }
    return
  }
  try {
    await api.deleteResource(file.path)
    state.resources = state.resources.filter((x) => x.path !== file.path)
    toast('图片已删', 'ok')
  } catch (e) {
    toast(e instanceof Error ? e.message : '删图失败', 'err')
  }
}

/**
 * 整理本组图片：把老的平铺图、导入试卷包留下的绝对路径复制进 `images/<组编号>/`，
 * 并让手机端把题库里的图片路径改过去。
 *
 * 有未发布改动时不做：迁移会重写题目行，库里改完而网页上还留着草稿，
 * 两边的图片路径就对不上了。先发布再整理。
 */
export async function migrateImages(): Promise<boolean> {
  const setId = currentSetId()
  if (setId <= 0) {
    toast('这一组还没发布：先把图片存进手机、发布之后再整理', 'err')
    return false
  }
  if (state.dirty) {
    toast('先把当前改动发布到题库，再整理图片', 'err')
    return false
  }
  const ok = await askConfirm(
    '把图片整理进本组目录？',
    '会把题目引用到的散图复制进 images/<组编号>/，并把题库里的路径改成新位置。\n\n' +
      '题目内容不变；源文件不删，没人引用的散图也不会动。',
    '开始整理',
  )
  if (!ok) return false

  ui.busy = true
  try {
    const r = await api.migrateImages(setId)
    await openSet(setId, { force: true })
    const tail = r.missing ? ` · ${r.missing} 处引用找不到文件` : ''
    toast(`整理完成：搬了 ${r.moved} 张，已在组目录 ${r.reused} 张${tail}`, r.missing ? '' : 'ok')
    return true
  } catch (e) {
    toast(e instanceof Error ? e.message : '整理图片失败', 'err')
    return false
  } finally {
    ui.busy = false
  }
}

/* ------------------------------------------------------------------ 工作表 */

export function addSheet(name: string) {
  if (!state.paper) return
  state.paper.sheets.push({ name: name.trim() || `卷${state.paper.sheets.length + 1}`, questions: [] })
  state.sheet = state.paper.sheets.length - 1
  state.expanded = []
  state.focused = null
  markDirty()
  refreshGroups()
}

export function renameSheet(index: number, name: string) {
  if (!state.paper) return
  const s = state.paper.sheets[index]
  if (!s) return
  s.name = name.trim() || s.name
  markDirty()
}

export function setSheetProfile(index: number, profile: string) {
  const sheet = state.paper?.sheets[index]
  if (!sheet) return
  sheet.profile = profile as PaperProfile
  markDirty()
}

/**
 * 改卷级元数据：来源卷种 / 年份 / 地区。
 *
 * [applyToAll] 用于批量修改：把这三项同步写到当前组里的每一张工作表；
 * 只改元数据，不碰题目、科目、作答记录和 scope。
 */
export function setSheetMetadata(
  index: number,
  meta: { sourceKind?: string; examYear?: string; examRegion?: string },
  applyToAll = false,
) {
  if (!state.paper) return
  const targets = applyToAll ? state.paper.sheets : [state.paper.sheets[index]].filter(Boolean)
  for (const sheet of targets) {
    if (!sheet) continue
    if (meta.sourceKind !== undefined) sheet.sourceKind = meta.sourceKind
    if (meta.examYear !== undefined) sheet.examYear = meta.examYear.trim()
    if (meta.examRegion !== undefined) sheet.examRegion = meta.examRegion.trim()
  }
  markDirty()
}

/** 停用一张工作表（不是删）：发布后后端只把卷标成停用，题与记录都留着 */
export function removeSheet(index: number) {
  if (!state.paper || state.paper.sheets.length <= 1) return
  state.paper.sheets.splice(index, 1)
  if (state.sheet >= state.paper.sheets.length) state.sheet = state.paper.sheets.length - 1
  state.expanded = []
  state.focused = null
  markDirty()
  refreshGroups()
}

/**
 * 拖动调整工作表顺序：这份顺序就是发布后 App 里的卷序（发布时按数组下标写 position），
 * 所以必须标脏。拖的是正在编辑的那张时，选中态跟着走到新位置，别把焦点留在别的卷上。
 */
export function moveSheet(from: number, to: number) {
  const sheets = state.paper?.sheets
  if (!sheets) return
  if (from === to || from < 0 || to < 0 || from >= sheets.length || to >= sheets.length) return
  const [moved] = sheets.splice(from, 1)
  sheets.splice(to, 0, moved)
  if (state.sheet === from) state.sheet = to
  else if (from < state.sheet && to >= state.sheet) state.sheet -= 1
  else if (from > state.sheet && to <= state.sheet) state.sheet += 1
  markDirty()
}

export const publicationProgress = reactive({ done: 0, total: 0 })
export const publicationLabels: Record<Publication, string> = {
  draft: '草稿', locked: '已发布 · 禁止下载', download: '已发布 · 允许下载',
}

export async function changePublication(gids: string[], target: Publication, batch = false) {
  const paper = state.paper
  if (!paper?.publishBase || ui.busy) return
  const selected = new Set(gids)
  const changes = paper.publishBase.papers.filter(p =>
    selected.has(p.gid) && p.publication && p.publication !== target)
  if (!changes.length) { toast('所选试卷已是该状态'); return }
  if (batch && !await askConfirm('批量修改发布状态',
    `将「${paper.name}」中的 ${changes.length} 张工作表设为「${publicationLabels[target]}」？立即生效，仅修改服务器上已保存的试卷，不提交本页的内容修改。`,
    '确认修改')) return
  if (state.paper !== paper || ui.busy) return
  const session = loadServerSession()
  if (!session || (paper.draftOwner && paper.draftOwner !== draftPrefix())) {
    toast('请使用打开该组的服务器账号重新登录', 'err')
    return
  }
  await applyPublication(session, changes.map(item => ({
    gid: item.gid, rev: item.rev, name: paper.sheets.find(s => s.serverGid === item.gid)?.name ?? item.gid,
  })), target)
}

export async function publishSetTree(set: PaperSetInfo) {
  const session = loadServerSession()
  if (!set.serverGid || !session || ui.busy) return
  const owner = draftPrefix()
  ui.busy = true
  try {
    const [sets, papers] = await Promise.all([serverSets(session), serverPapers(session, null)])
    const root = sets.find(s => s.gid === set.serverGid)
    if (!root) { toast('套卷已变更，请刷新列表', 'err'); return }
    // 按服务端完整层级取范围，折叠、未打开和归档的子套卷都要计入。
    const children = new Map<string, typeof sets>()
    for (const child of sets) {
      if (!child.parentGid) continue
      const list = children.get(child.parentGid) ?? []
      list.push(child)
      children.set(child.parentGid, list)
    }
    const scope = new Map<string, boolean>()
    function collect(node: typeof sets[number], archived: boolean) {
      if (scope.has(node.gid)) return
      scope.set(node.gid, archived || node.archived)
      for (const child of children.get(node.gid) ?? []) collect(child, archived || node.archived)
    }
    collect(root, false)
    const all = papers.filter(p => scope.has(p.setGid))
    if (!all.length) { toast('该套卷及子套卷中没有可发布的试卷'); return }
    if (all.some(p => p.published === undefined || p.allowDownload === undefined)) {
      toast('当前服务器未提供发布状态，请检查服务端版本', 'err')
      return
    }
    const changes = all.filter(p => !p.published || !p.allowDownload)
    if (!changes.length) { toast('全部试卷已发布并允许下载', 'ok'); return }
    const archived = changes.filter(p => scope.get(p.setGid)).length
    const message = [
      `「${root.title}」及其 ${scope.size - 1} 个子套卷共 ${all.length} 份试卷。`,
      `将发布并允许下载 ${changes.length} 份，跳过已允许下载的 ${all.length - changes.length} 份。`,
      archived ? `其中 ${archived} 份位于归档套卷内，发布后也可下载。套卷保留归档状态。` : '',
      '只发布服务器已保存的内容，不提交本页的编辑。',
    ].filter(Boolean).join('\n')
    if (!await askConfirm('批量发布套卷', message, '发布并允许下载')) return
    if (owner !== draftPrefix()) { toast('账号已变化，请刷新列表', 'err'); return }
    await applyPublication(session, changes, 'download')
  } catch (error) {
    toast(error instanceof Error ? error.message : '批量发布失败', 'err')
  } finally {
    ui.busy = false
  }
}

async function applyPublication(session: ServerSession, changes: { gid: string; name: string; rev: number }[], target: Publication) {
  const failures: string[] = []
  const payload = { published: target !== 'draft', allowDownload: target === 'download' }
  ui.busy = true
  try {
    publicationProgress.total = changes.length
    for (const item of changes) {
      try {
        const save = () => serverUpdatePaperMetadata(session, item.gid, item.rev, payload)
        const result = await save().catch(async error => {
          if (!(error instanceof ServerRequestError) || error.status !== 429) throw error
          const seconds = Number(error.details?.retryAfterSec)
          if (!Number.isFinite(seconds) || seconds <= 0 || seconds > 60) throw error
          toast(`服务器请求较多，${seconds} 秒后自动继续`)
          await new Promise(resolve => setTimeout(resolve, seconds * 1000))
          return save()
        })
        // 修改下载权限也会递增版本，保留未提交的题目及原有题目版本。
        const base = state.paper?.publishBase?.papers.find(p => p.gid === item.gid)
        if (base && base.rev === item.rev) {
          base.rev = result.rev
          base.publication = target
          if (state.dirty) scheduleDraftSave()
        }
      } catch (error) {
        failures.push(`${item.name}：${error instanceof Error ? error.message : '请求失败'}`)
      }
      publicationProgress.done++
    }
  } finally {
    publicationProgress.done = publicationProgress.total = 0
    ui.busy = false
  }
  if (failures.length) {
    await showErrors(`已修改 ${changes.length - failures.length} 张，失败 ${failures.length} 张`,
      failures.join('\n'), '已成功的修改会保留。请核对以下试卷后重试。')
  } else toast(`已将 ${changes.length} 张工作表设为「${publicationLabels[target]}」`, 'ok')
}

export async function moveSheetToSet(index: number, targetId: number): Promise<boolean> {
  const paper = state.paper
  const sheet = paper?.sheets[index]
  const gid = sheet?.serverGid
  const base = paper?.publishBase?.papers.find(p => p.gid === gid)
  const target = state.sets.find(s => s.id === targetId && !s.archived)
  if (!paper || !sheet || !gid || !base || !target || paper.id === targetId || ui.busy) return false
  if (state.dirty || hasUnsavedLessonDrafts()) {
    toast('请先发布当前修改并保存讲解草稿，再移动工作表', 'err')
    return false
  }
  if (!await askConfirm('移动工作表', `将「${sheet.name}」移至「${target.title}」？立即生效，题目和历史版本一并保留。`, '移动')) return false
  if (state.paper !== paper || state.dirty || hasUnsavedLessonDrafts() || ui.busy) return false
  ui.busy = true
  let moved = false
  try {
    const { moveServerPaper } = await import('./features/editor/server-edit')
    await moveServerPaper(gid, base.rev, targetId)
    moved = true
    await loadSets()
    if (await openSet(targetId, { force: true, canApply: () => state.paper === paper && !state.dirty && !hasUnsavedLessonDrafts() })) {
      const next = state.paper?.sheets.findIndex(s => s.serverGid === gid) ?? -1
      if (next >= 0) switchSheet(next)
    }
    toast(`已移至「${target.title}」`, 'ok')
  } catch (error) {
    toast(moved ? '工作表已移动，请刷新分组列表' : error instanceof Error ? error.message : '移动失败', 'err')
  } finally {
    ui.busy = false
  }
  return moved
}

export function switchSheet(index: number) {
  state.sheet = index
  state.expanded = []
  state.focused = null
  clearSelection()
  resetFilters()
  refreshGroups()
  // 服务端按卷存版本，切卷后版本面板要跟着换
  if (serverMode()) void loadVersions()
}

/* ------------------------------------------------------------------ 筛选 */

/** 「没填一级 / 二级题型」在下拉里单独列一项：这些题恰恰最该被筛出来补 */
export const TYPE_NONE_VALUE = '__none__'

/** 当前这卷各作答形式的题数，下拉里直接带出来，省得盲选 */
export function typeCounts(): Partial<Record<QuestionType, number>> {
  const out: Partial<Record<QuestionType, number>> = {}
  for (const q of currentQuestions()) out[q.type] = (out[q.type] ?? 0) + 1
  return out
}

/** 难度档位（与题目字段 `difficulty` 一一对应） */
export const DIFFICULTY_LEVELS: { value: DifficultyFilter; label: string }[] = [
  { value: '1', label: '易' },
  { value: '2', label: '中' },
  { value: '3', label: '难' },
  { value: 'none', label: '未标' },
]

/** 难度字段可能来自 Excel 的中文「易/中/难」，统一成筛选值 */
function difficultyKey(raw: string): DifficultyFilter {
  if (raw === '1' || raw === '2' || raw === '3') return raw
  if (raw === '易') return '1'
  if (raw === '中') return '2'
  if (raw === '难') return '3'
  return 'none'
}

/** 当前这卷各难度题数：下拉里带计数，省得盲选 */
export function difficultyCounts(): Record<DifficultyFilter, number> {
  const out: Record<DifficultyFilter, number> = { all: 0, '1': 0, '2': 0, '3': 0, none: 0 }
  for (const q of currentQuestions()) {
    out.all += 1
    out[difficultyKey(q.difficulty)] += 1
  }
  return out
}

/**
 * 题库概览：当前工作表的题量、难度分布与缺项计数。
 *
 * 只统计未禁用题——禁用题不参与卷面与统计，算进来会让「缺答案」看起来永远清不掉。
 */
export function bankOverview(): BankOverview {
  const counts: Record<DifficultyFilter, number> = { all: 0, '1': 0, '2': 0, '3': 0, none: 0 }
  let missingAnswer = 0
  let missingAnalysis = 0
  let missingKnowledge = 0
  for (const q of currentQuestions()) {
    if (q.disabled) continue
    counts.all += 1
    counts[difficultyKey(q.difficulty)] += 1
    if (!hasScoringBasis(q)) missingAnswer += 1
    if (!q.analysis.trim()) missingAnalysis += 1
    if (!q.knowledge.trim()) missingKnowledge += 1
  }
  return {
    total: counts.all,
    difficulty: DIFFICULTY_LEVELS.map((d) => ({ ...d, count: counts[d.value] })),
    missingAnswer,
    missingAnalysis,
    missingKnowledge,
  }
}

/**
 * 一级题型下拉：值取归一后的科目名（`行测·资料分析` → `资料分析`），
 * 所以同一大类的不同写法会并成一项；认不出的自由文本原样列出来。
 */
export function level1Options(): { value: string; label: string; count: number }[] {
  const map = new Map<string, number>()
  let missing = 0
  for (const q of currentQuestions()) {
    const s = typeName(q.subject)
    if (!s) { missing++; continue }
    map.set(s, (map.get(s) ?? 0) + 1)
  }
  const out = [...map.entries()]
    .map(([value, count]) => ({ value, label: value, count }))
    .sort((a, b) => b.count - a.count || a.label.localeCompare(b.label, 'zh'))
  if (missing) out.push({ value: TYPE_NONE_VALUE, label: '未填一级', count: missing })
  // 选中的一级在这卷里已经不存在时（改过名 / 换过卷）补一条空计数，
  // 否则 select 找不到对应 option 会显示成空白，看着像筛选坏了
  const cur = state.subjectFilter
  if (cur !== 'all' && !out.some((o) => o.value === cur)) {
    out.push({ value: cur, label: cur === TYPE_NONE_VALUE ? '未填一级' : cur, count: 0 })
  }
  return out
}

/** 二级题型下拉：一级筛选生效时只列这一级下的二级，否则列全卷的二级 */
export function level2Options(): { value: string; label: string; count: number }[] {
  const level1 = state.subjectFilter
  const map = new Map<string, number>()
  let missing = 0
  for (const q of currentQuestions()) {
    if (level1 !== 'all') {
      const s = typeName(q.subject)
      if (level1 === TYPE_NONE_VALUE ? s !== '' : s !== level1) continue
    }
    const t = typeName(q.knowledge)
    if (!t) { missing++; continue }
    map.set(t, (map.get(t) ?? 0) + 1)
  }
  const out = [...map.entries()]
    .map(([value, count]) => ({ value, label: value, count }))
    .sort((a, b) => b.count - a.count || a.label.localeCompare(b.label, 'zh'))
  if (missing) out.push({ value: TYPE_NONE_VALUE, label: '未填二级', count: missing })
  const cur = state.subTopicFilter
  if (cur !== 'all' && !out.some((o) => o.value === cur)) {
    out.push({ value: cur, label: cur === TYPE_NONE_VALUE ? '未填二级' : cur, count: 0 })
  }
  return out
}

/** 除搜索外还有筛选条件生效（工具栏据此显示筛出题数和「清除筛选」） */
export function filtersActive(): boolean {
  return state.filter !== 'all' || state.typeFilter !== 'all' ||
    state.subjectFilter !== 'all' || state.subTopicFilter !== 'all' ||
    state.visibilityFilter !== 'all' || state.difficultyFilter !== 'all'
}

/** 筛选结果按依赖缓存：列表每次渲染都要这份索引，直接算等于每帧扫全卷 */
const visibleCache = computed(() => {
  const qs = currentQuestions()
  const groups = state.groups
  const kw = state.query.trim().toLowerCase()
  const type = state.typeFilter
  const subject = state.subjectFilter
  const topic = state.subTopicFilter
  const difficulty = state.difficultyFilter
  const out: number[] = []
  qs.forEach((q, i) => {
    if (state.visibilityFilter !== 'all' && isEnabled(q) !== (state.visibilityFilter === 'shown')) return
    if (type !== 'all' && q.type !== type) return
    if (subject !== 'all') {
      const s = typeName(q.subject)
      if (subject === TYPE_NONE_VALUE ? s !== '' : s !== subject) return
    }
    if (topic !== 'all') {
      const t = typeName(q.knowledge)
      if (topic === TYPE_NONE_VALUE ? t !== '' : t !== topic) return
    }
    if (difficulty !== 'all' && difficultyKey(q.difficulty) !== difficulty) return
    if (state.filter !== 'all') {
      // 看「有问题的题 / 缺答案」时跳过禁用题：它不参与发布，列出来只是噪音
      if (q.disabled) return
      const hasIssue = localIssues(q).length > 0
      if (state.filter === 'issue' && !hasIssue) return
      if (state.filter === 'noanswer' && hasScoringBasis(q)) return
      if (state.filter === 'noanalysis' && q.analysis.trim()) return
      if (state.filter === 'noknowledge' && q.knowledge.trim()) return
      if (state.filter === 'group' && !groupAt(groups, i)) return
      if (state.filter === 'image') {
        const blob = `${q.material}${q.stem}${q.options.map((o) => o.text).join('')}`
        if (!/!\[.*?\]\(/.test(blob)) return
      }
    }
    if (kw) {
      const hay = [q.stem, q.material, q.answer, q.analysis, q.subject, q.knowledge, q.source,
        q.options.map((o) => o.text).join(' ')].join(' ').toLowerCase()
      if (!hay.includes(kw)) return
    }
    out.push(i)
  })
  return out
})

export function visibleIndexes(): number[] {
  return visibleCache.value
}


/* ------------------------------------------------------------------ 全库检索 / 查重 */

let searchTimer: number | undefined
let searchToken = 0

/** 当前是否处于「本组 / 全库」检索结果模式（本卷仍走本地过滤） */
export function searchScopeActive(): boolean {
  return state.mode === 'paper' && searchUi.scope !== 'paper' && !!state.paper
}

export async function runSearch() {
  if (state.mode !== 'paper' || !state.paper) return
  if (searchUi.scope === 'paper') {
    searchUi.result = null
    searchUi.error = ''
    return
  }
  const token = ++searchToken
  searchUi.loading = true
  searchUi.error = ''
  try {
    const result = await api.search({
      q: state.query.trim(),
      type: searchUi.type,
      missing: searchUi.missing,
      includeDisabled: searchUi.includeDisabled,
      setId: searchUi.scope === 'set' ? state.paper.id : undefined,
      limit: 80,
    })
    if (token !== searchToken) return
    searchUi.result = result
  } catch (e) {
    if (token !== searchToken) return
    searchUi.error = e instanceof Error ? e.message : '检索失败'
    searchUi.result = null
  } finally {
    if (token === searchToken) searchUi.loading = false
  }
}

/** 输入防抖：整库检索走手机 SQL，没必要每敲一个字就请求一次 */
export function scheduleSearch(delay = 250) {
  if (searchUi.scope === 'paper') return
  window.clearTimeout(searchTimer)
  searchTimer = window.setTimeout(() => { void runSearch() }, delay)
}

export function setSearchScope(scope: SearchScope) {
  if (searchUi.scope === scope) return
  searchUi.scope = scope
  searchUi.result = null
  searchUi.error = ''
  if (scope === 'paper') {
    window.clearTimeout(searchTimer)
    searchToken += 1
    searchUi.loading = false
  } else {
    void runSearch()
  }
}

/** 点检索结果：打开对应组 / 卷，切回本卷列表并滚动到那道题 */
export async function openSearchHit(hit: SearchHit) {
  if (!state.paper || state.paper.id !== hit.setId) {
    const ok = await openSet(hit.setId)
    if (!ok) return
  }
  const index = (state.paper?.sheets ?? []).findIndex((s) => s.id === hit.paperId)
  if (index >= 0) {
    state.sheet = index
    state.focused = null
    refreshGroups()
  }
  searchUi.scope = 'paper'
  searchUi.result = null
  searchUi.error = ''
  state.query = ''
  state.view = 'list'
  resetFilters()
  const qIndex = currentQuestions().findIndex((q) => q.id === hit.id)
  if (qIndex >= 0) focusQuestion(qIndex)
  else toast('这道题已不在打开的卷里（可能被 App 删除或迁移）', 'err')
}

/** 从查重结果定位题目：切到对应卷、关弹框、滚动到题目 */
export function openDedupeHit(paperId: number, questionId: number) {
  const index = (state.paper?.sheets ?? []).findIndex((s) => s.id === paperId)
  if (index < 0) {
    toast('这道题所在的卷已不在当前组里（可能被 App 删除或迁移）', 'err')
    return
  }
  state.sheet = index
  state.focused = null
  refreshGroups()
  closeTool()
  state.query = ''
  state.view = 'list'
  resetFilters()
  const qIndex = currentQuestions().findIndex((q) => q.id === questionId)
  if (qIndex >= 0) focusQuestion(qIndex)
  else toast('这道题已不在打开的卷里（可能被 App 删除或迁移）', 'err')
}

/** 查重：只读，不合并、不删题 */
export async function runDedupe() {
  if (!state.paper) return
  dedupeUi.loading = true
  dedupeUi.error = ''
  try {
    dedupeUi.result = await api.dedupe({
      setId: state.paper.id,
      paperId: dedupeUi.scope === 'paper' ? currentSheet()?.id : undefined,
      threshold: dedupeUi.threshold,
    })
  } catch (e) {
    dedupeUi.error = e instanceof Error ? e.message : '查重失败'
    dedupeUi.result = null
  } finally {
    dedupeUi.loading = false
  }
}

/* ------------------------------------------------------------------ 定位 / 批量插入 */

export function insertQuestions(list: Question[]) {
  if (!list.length) return
  const qs = currentQuestions()
  qs.push(...list)
  state.expanded = list.map((q) => q._uid)
  state.focused = list[0]._uid
  markDirty()
  refreshGroups()
}

let lastPaste: {sheet:ReturnType<typeof currentSheet>;rows:Array<{uid:number;fingerprint:string}>}|null=null
const pasteFingerprint=(q:Question)=>JSON.stringify({...q,_issues:null})
export async function undoLastPaste(){
  const batch=lastPaste
  if(!batch||batch.sheet!==currentSheet()){toast('当前试卷没有可撤销的批量追加','err');return}
  const qs=currentQuestions()
  const remove=new Set(batch.rows.filter(row=>qs.some(q=>q._uid===row.uid&&!q.id&&pasteFingerprint(q)===row.fingerprint)).map(row=>row.uid))
  if(!remove.size){toast('本批题目已修改或发布，保留现状','err');return}
  if(!await askConfirm('撤销本次追加','移除 '+remove.size+' 道仍保持本批原样的未发布题，保留后来修改。','撤销追加'))return
  if(lastPaste!==batch||batch.sheet!==currentSheet())return
  for(let i=qs.length-1;i>=0;i--)if(remove.has(qs[i]._uid)&&batch.rows.some(row=>row.uid===qs[i]._uid&&!qs[i].id&&row.fingerprint===pasteFingerprint(qs[i])))qs.splice(i,1)
  lastPaste=null;markDirty();refreshGroups();toast('已撤销未修改的本批追加','ok')
}
export function openPasteDialog() {
  const sheet=currentSheet(),qs=currentQuestions()
  if(!sheet)return
  const group=groupAt(state.groups,qs.findIndex(q=>q._uid===state.focused))
  const groupIds=group?qs.slice(group.start,group.end+1).map(q=>q._uid):[]
  const material=group?qs[group.start].material:''
  const baseline=JSON.stringify(qs.map(q=>[q._uid,q.stem,q.material]))
  ui.modal = {
    kind: 'paste',
    title: '批量粘贴题目',
    label: '支持简答：题型：主观题；分值：5；参考答案：…。先检验并预览，再确认追加。',
    value: '',
    rows: 14,
    okText: '解析并预览',
    resolve: async (v: unknown) => {
      if (typeof v !== 'string' || !v.trim()) return
      const list = parsePasted(v,true)
      if (!list.length) {toast('没解析出题目，请检查写法','err');return}
      const key=(s:string)=>s.normalize('NFKC').replace(/\s+/g,'').trim()
      const seen=new Set(qs.map(q=>key(q.stem)).filter(Boolean))
      const problems:string[]=[], rows:string[]=[]
      list.forEach((q,i)=>{
        const n=i+1,k=key(q.stem)
        const flags:string[]=[]
        if(!k)flags.push('缺少题干')
        else if(seen.has(k))flags.push('重复题干')
        if(k)seen.add(k)
        if(!q.answer.trim())flags.push('缺少参考答案')
        if(!String(q.score).trim()||!Number.isFinite(Number(q.score))||Number(q.score)<0||Number(q.score)>10000||q.type==='subjective'&&Number(q.score)<=0)flags.push('分值缺失或非法')
        if(['single','multi','uncertain'].includes(q.type)&&q.options.filter(o=>o.text.trim()).length<2)flags.push('缺少选项')
        if(group&&q.material.trim()&&q.material!==material)flags.push('材料与当前组不一致')
        if(flags.length)problems.push('第 '+n+' 题：'+flags.join('、'))
        rows.push(n+'. '+(q.stem.slice(0,100)||'（空题干）')+' · '+(q.score||'未配置')+' 分'+(flags.length?' · '+flags.join('、'):''))
      })
      const total=list.reduce((n,q)=>n+(Number.isFinite(Number(q.score))?Number(q.score):0),0)
      const summary='共 '+list.length+' 题，分值合计 '+total+' 分。'+(group?'\n追加到当前共享材料组。':'\n追加到当前卷末。')+'\n\n'+rows.join('\n')
      if(problems.length){await showErrors('批量粘贴预览 · 有错误，未追加',summary+'\n\n'+problems.join('\n'),'请返回批量粘贴修正后重新预览。');return}
      if(!await askConfirm('批量粘贴预览',summary,'确认追加'))return
      if(currentSheet()!==sheet||JSON.stringify(currentQuestions().map(q=>[q._uid,q.stem,q.material]))!==baseline){toast('当前试卷或材料已发生变化，请重新预览','err');return}
      if(group){
        const end=qs.findIndex(q=>q._uid===groupIds[groupIds.length-1])
        if(end<0){toast('材料组已变化，请重新预览','err');return}
        for(const q of list)q.material=material
        qs.splice(end+1,0,...list);state.expanded=list.map(q=>q._uid);state.focused=list[0]._uid;markDirty();refreshGroups()
      }else insertQuestions(list)
      lastPaste={sheet,rows:list.map(q=>({uid:q._uid,fingerprint:pasteFingerprint(q)}))}
      toast('已追加 '+list.length+' 题；未发布，可撤销本次追加','ok')
    },
  }
}
/* ------------------------------------------------------------------ 导入文件（Excel / 答案后补） */

/**
 * 工具条「导入文件」的入口：文件选择完在这里解析并弹预览。
 *
 * 解析全在前端做（importx.ts），提交的仍是普通 JSON——手机端不需要认识 Excel。
 * 文件里认得出题干/选项列 → 题目导入；只有题号/答案/解析 → 按当前卷做答案后补。
 */
export async function handleImportFiles(files: FileList | null): Promise<void> {
  const file = files?.[0]
  // 同一个文件选两次不触发 change，用完清掉
  const input = document.getElementById('file-import') as HTMLInputElement | null
  if (input) input.value = ''
  if (!file) return
  if (!state.paper) { toast('先在左边打开一组，再导入', 'err'); return }

  const fileName = file.name
  if (!/\.xlsx$/i.test(fileName)) {
    toast('只支持 Excel（.xlsx）文件，WPS 另存为 .xlsx 即可', 'err')
    return
  }

  ui.busy = true
  try {
    const parserReady = import('./features/editor/importx')
    const data = await file.arrayBuffer()
    const { parseWorkbook, matchBackfill } = await parserReady
    const result = parseWorkbook(data, fileName.replace(/\.xlsx$/i, ''))
    if (result.kind === 'empty') {
      await showErrors('导入没成功', result.error)
      return
    }
    if (result.kind === 'questions') {
      const total = result.sheets.reduce((s, x) => s + x.questions.length, 0)
      if (!total) {
        await showErrors('导入没成功', result.notes.map((n) => n.message).join('\n') || '没解析出题目')
        return
      }
      ui.importPreview = {
        fileName,
        mode: 'questions',
        sheets: result.sheets,
        entries: [],
        plan: null,
        notes: result.notes,
        target: result.sheets.length === 1 ? 'current' : 'new',
        skipQuestions: [],
        skipEntries: [],
      }
    } else {
      const qs = currentQuestions()
      if (!qs.length) {
        toast('当前工作表一道题都没有，答案没处可补', 'err')
        return
      }
      ui.importPreview = {
        fileName,
        mode: 'backfill',
        sheets: [],
        entries: result.entries,
        plan: matchBackfill(result.entries, qs),
        notes: result.notes,
        target: 'current',
        skipQuestions: [],
        skipEntries: [],
      }
    }
    ui.modal = {
      kind: 'import',
      title: '导入文件',
      okText: ui.importPreview.mode === 'backfill' ? '补进当前卷' : '导入',
      resolve: () => {},
    }
  } catch (e) {
    toast(e instanceof Error ? e.message : '读取文件失败', 'err')
  } finally {
    ui.busy = false
  }
}

/** 工作表重名时补个序号：2023国考 → 2023国考 2 */
function uniqueSheetName(name: string): string {
  const used = new Set((state.paper?.sheets ?? []).map((s) => s.name))
  if (!used.has(name)) return name
  let i = 2
  while (used.has(`${name} ${i}`)) i++
  return `${name} ${i}`
}

/** 预览弹层里点「导入 / 补进当前卷」：真正把解析结果写进当前内容 */
export function confirmImport(): void {
  const p = ui.importPreview
  if (!p) { ui.modal = null; return }

  if (p.mode === 'questions') {
    const skipped = new Set(p.skipQuestions ?? [])
    const reviews = reviewQuestions(p.sheets)
    // 未修复的 error 拦住导入：弹层保持打开，让用户改或勾跳过。
    if (hasBlockingIssues(reviews, skipped)) {
      const n = reviews.filter(
        (r) => !skipped.has(r.question._uid) && r.issues.some((i) => i.severity === 'error'),
      ).length
      toast(`还有 ${n} 题存在未修复的错误：改好字段或勾选「跳过此题」`, 'err')
      return
    }
    const sheets = p.sheets.map((s) => ({
      ...s,
      questions: s.questions.filter((q) => !skipped.has(q._uid)),
    }))
    const all = sheets.flatMap((s) => s.questions)
    if (!all.length) {
      ui.importPreview = null
      ui.modal = null
      toast('预览里没有可导入的题目', 'err')
      return
    }
    ui.importPreview = null
    ui.modal = null
    if (p.target === 'current' && sheets.length === 1) {
      insertQuestions(all)
      const miss = all.filter((q) => !q.answer).length
      toast(`已追加 ${all.length} 题${miss ? `（缺答案 ${miss} 题）` : ''}，记得发布`, 'ok')
    } else {
      for (const s of sheets) {
        if (!s.questions.length) continue
        state.paper!.sheets.push({
          name: uniqueSheetName(s.name),
          questions: s.questions,
          ...(s.sourceKind ? { sourceKind: s.sourceKind } : {}),
          ...(s.examYear ? { examYear: s.examYear } : {}),
          ...(s.examRegion ? { examRegion: s.examRegion } : {}),
        })
      }
      const added = sheets.filter((s) => s.questions.length).length
      // 指到新加的第一张表，让用户立刻看到导进来的东西
      state.sheet = state.paper!.sheets.length - added
      state.expanded = []
      state.focused = null
      markDirty()
      refreshGroups()
      const total = sheets.reduce((sum, s) => sum + s.questions.length, 0)
      toast(`已加 ${added} 张工作表 · 共 ${total} 题，记得发布`, 'ok')
    }
    return
  }

  // 答案后补：只动答案和解析，题目内容一个字不改
  const plan = p.plan
  const skippedEntries = new Set(p.skipEntries ?? [])
  const matches = (plan?.matches ?? []).filter((m) => !skippedEntries.has(m.entry.line))
  if (!matches.length) {
    ui.importPreview = null
    ui.modal = null
    toast('没有可补的条目：文件里的题号 / 题干和当前卷对不上，或都被勾选跳过', 'err')
    return
  }
  ui.importPreview = null
  ui.modal = null
  const qs = currentQuestions()
  let wroteAnswer = 0
  let wroteAnalysis = 0
  for (const m of matches) {
    const q = qs.find((x) => x._uid === m.uid)
    if (!q) continue
    if (m.answer) { q.answer = m.answer; wroteAnswer++ }
    if (m.analysis) { q.analysis = m.analysis; wroteAnalysis++ }
    q._issues = null
  }
  markDirty()
  toast(
    `补了 ${wroteAnswer} 题答案${wroteAnalysis ? `、${wroteAnalysis} 题解析` : ''}` +
      (plan?.unmatched.length ? `；${plan.unmatched.length} 条没匹配上已忽略` : '') +
      (matches.length < (plan?.matches.length ?? 0) ? `；跳过 ${(plan?.matches.length ?? 0) - matches.length} 条` : ''),
    'ok',
  )
}


/* ------------------------------------------------------------------ 版本存档 */

/**
 * 拉当前这一卷的历史版本。
 *
 * 服务端按单卷存快照，卷 gid 跟着当前 sheet 走；本地模式还是按组名查老接口。
 * 新组（还没发布过）没有存档，直接清空；接口挂了也不该让整个页面报错，
 * 所以这里吞掉异常——版本面板空着比弹一堆红字友好。
 */
export async function loadVersions() {
  if (serverMode()) {
    const gid = currentSheet()?.serverGid ?? ''
    state.versions = []
    if (!gid) {
      state.versionLoading = false
      return
    }
    state.versionLoading = true
    try {
      const r = await api.paperVersions(gid)
      if (currentSheet()?.serverGid === gid) state.versions = r.versions ?? []
    } catch {
      if (currentSheet()?.serverGid === gid) state.versions = []
    } finally {
      if (currentSheet()?.serverGid === gid) state.versionLoading = false
    }
    return
  }

  const title = (state.paper?.name ?? '').trim()
  if (!state.paper || state.paper.id <= 0 || !title) {
    state.versions = []
    return
  }
  state.versionLoading = true
  try {
    const r = await api.versions(title)
    state.versions = r.versions ?? []
  } catch {
    state.versions = []
  } finally {
    state.versionLoading = false
  }
}

/** 当前卷在服务端的 gid；本地模式或没打开试卷时为空。 */
function versionPaperGid(): string {
  if (!serverMode()) return ''
  return currentSheet()?.serverGid ?? ''
}

/** 手动给当前卷存一版快照。 */
export async function createPaperVersion(): Promise<void> {
  const gid = versionPaperGid()
  if (!gid) {
    toast('当前卷还没有同步到服务器，先发布再存版本', 'err')
    return
  }
  ui.busy = true
  try {
    const r = await api.createPaperVersion(gid)
    toast(
      r.version ? `已存一版（${r.version.questionCount} 题）` : '这一卷没有内容，没有存新版本',
      'ok',
    )
    await loadVersions()
  } catch (e) {
    toast((e as Error).message || '存档失败', 'err')
  } finally {
    ui.busy = false
  }
}

/** 把当前卷恢复到指定版本；恢复前服务端会自动存一版，方便再回滚。 */
export async function restorePaperVersion(versionId: string): Promise<void> {
  const gid = versionPaperGid()
  if (!gid) return
  const version = state.versions.find((v) => v.id === versionId)
  const when = version ? formatTime(version.savedAt) : ''
  const ok = await askConfirm(
    when ? `把这一卷恢复到 ${when} 的版本？` : '把这一卷恢复到这一版？',
    '当前内容会先自动存一版，恢复后还能再回滚；组里其他卷不受影响。',
    '恢复',
  )
  if (!ok) return
  const setId = state.paper?.id ?? 0
  ui.busy = true
  try {
    await api.restorePaperVersion(gid, versionId)
    if (setId > 0) await openSet(setId, { force: true })
    else await loadVersions()
    toast('已恢复到这一版', 'ok')
  } catch (e) {
    toast((e as Error).message || '恢复失败', 'err')
  } finally {
    ui.busy = false
  }
}

/** 删掉当前卷的一版快照；题目内容不受影响。 */
export async function deletePaperVersion(versionId: string): Promise<void> {
  const gid = versionPaperGid()
  if (!gid) return
  const version = state.versions.find((v) => v.id === versionId)
  const when = version ? formatTime(version.savedAt) : '这版'
  const ok = await askConfirm(
    `删掉 ${when} 的版本存档？`,
    '这份快照将从版本列表移除，当前试卷和练习记录不受影响。',
    '删除',
  )
  if (!ok) return
  ui.busy = true
  try {
    await api.deletePaperVersion(gid, versionId)
    state.versions = state.versions.filter((v) => v.id !== versionId)
    toast('已删除这一版存档', 'ok')
  } catch (e) {
    toast((e as Error).message || '删除失败', 'err')
  } finally {
    ui.busy = false
  }
}

export const versionReason = (reason: string) => {
  if (reason === 'restore') return '回滚前存档'
  if (reason === 'manual') return '手动存档'
  return '发布前存档'
}

/* ------------------------------------------------------------------ 删除：网页上直接执行 */

/**
 * 删一组：弹一次普通确认，然后直接删。
 *
 * 编辑已经统一在服务端做，登录会话本身就是写权限的边界；
 * 以前那套「发请求到手机、等手机点确认」在局域网编辑器下线后就只剩删除还挂着，
 * 结果是点了删除永远等不到确认。现在删完立即刷新左栏。
 * 组里的卷和题一起删，练习记录保留（记录里有题面快照，成绩还能回看）。
 */
export async function requestDeleteSet(setId: number, title: string): Promise<void> {
  if (setId <= 0) return
  const go = await askConfirm(
    `删除「${title}」这一组？`,
    '组内试卷和题目将从目录移除，练习记录、收藏和笔记会保留。',
    '删除',
  )
  if (!go) return
  ui.busy = true
  try {
    const r = await api.deleteSet(setId)
    if (state.paper && state.paper.id === setId) {
      state.paper = null
      state.dirty = false
      state.versions = []
      state.expanded = []
      state.focused = null
    }
    await loadSets()
    refreshGroups()
    toast(`已删除「${r.title || title}」· ${r.deletedPapers} 卷 ${r.deletedQuestions} 题`, 'ok')
  } catch (e) {
    toast(e instanceof Error ? e.message : '删除失败', 'err')
  } finally {
    ui.busy = false
  }
}

/* ------------------------------------------------------------------ 背诵词库（政治 / 常识） + 词库（词条） */

/**
 * 背诵编辑器自己的状态。与题库编辑完全独立：
 * `subject = 'words'` 是词条词库（DB 逐条改），其余是政治 / 常识两块背诵内容
 * （整份编辑、整份保存）。
 */
export const recite = reactive({
  subjects: [] as ReciteSubjectInfo[],
  /** '' = 还没选；'words' = 词条词库；'politics' / 'common' = 背诵内容 */
  subject: '',
  catalog: null as ReciteCatalog | null,
  loading: false,
  /** 有没保存的改动（保存成功后清掉） */
  dirty: false,
  query: '',
  catFilter: 'all' as string,
  /** 正在展开编辑的卡片 id */
  expanded: [] as string[],

  // ---- 词条词库 ----
  words: [] as WordItem[],
  wordsTotal: 0,
  wordsTags: [] as { name: string; count: number }[],
  wordsCounts: {} as Record<string, number>,
  wordQuery: '',
  wordCategory: 'all' as string,
  wordTag: 'all' as string,
  /** 词条两千多条，一次全渲染会明显卡顿：按页切片，只在列表区渲染当前页 */
  wordPage: 1,
  wordPageSize: 50,
  /** 正在展开编辑的词条 id（0 = 新词条还没落库） */
  wordExpanded: [] as number[],
})

/** 背诵卡片的本地 id 前缀：新卡在保存前都是这个开头，落盘前由服务器校验唯一 */
let reciteSeq = 0

function nextReciteCardId(): string {
  reciteSeq++
  return `web-${Date.now().toString(36)}-${reciteSeq.toString(36)}`
}

/* ---------------- 模式切换 ---------------- */

export async function switchMode(mode: 'paper' | 'recite'): Promise<void> {
  if (state.mode === mode) return
  if (mode === 'paper' && (recite.dirty || library.dirty || mindmap.dirty)) {
    const ok = await askConfirm(
      '背诵词库还有没保存的改动',
      '切回题库编辑不会丢内容，但改动要记得保存；确定切换吗？',
      '切换',
    )
    if (!ok) return
  }
  state.mode = mode
}

/* ---------------- 列表与打开 ---------------- */

export async function loadReciteSubjects(): Promise<void> {
  try {
    const r = await api.reciteSubjects()
    recite.subjects = r.subjects ?? []
  } catch (e) {
    toast(e instanceof Error ? e.message : '读取背诵词库失败', 'err')
  }
}

/** 打开一块内容。'words' = 词条词库，'mindmap' = 思维导图，其余 = 背诵内容 */
export async function openReciteSubject(id: string, opts: { force?: boolean } = {}): Promise<void> {
  if (recite.subject === id && !opts.force) return
  if ((recite.dirty || mindmap.dirty || library.dirty) && !opts.force) {
    const ok = await askConfirm(
      '还有没保存的改动',
      '换一块内容不会丢改动（改动还在内存里），但先保存更稳。直接换吗？',
      '直接换',
    )
    if (!ok) return
  }
  recite.subject = id
  recite.query = ''
  recite.catFilter = 'all'
  recite.expanded = []
  recite.wordExpanded = []
  recite.wordQuery = ''
  recite.wordCategory = 'all'
  recite.wordTag = 'all'
  recite.wordPage = 1
  recite.catalog = null
  recite.words = []
  if (id === 'words') {
    await loadWords()
  } else if (id === 'mindmap') {
    await loadMindMap(opts.force === true)
  } else if (id === 'library') {
    await loadLibrary(opts.force === true)
  } else {
    recite.loading = true
    try {
      recite.catalog = await api.reciteCatalog(id)
      recite.dirty = false
    } catch (e) {
      toast(e instanceof Error ? e.message : '读取失败', 'err')
    } finally {
      recite.loading = false
    }
  }
}

/* ---------------- 背诵卡片：编辑 / 校验 ---------------- */

/** 单卡检查：和手机端落盘校验同一套口径，发布前就地兜住 */
export function reciteCardIssues(c: ReciteCard): string[] {
  const out: string[] = []
  if (!c.text.trim()) out.push('正文为空')
  const blanks = (c.text.match(/____/g) ?? []).length
  if (blanks !== c.answers.length) {
    out.push(`正文有 ${blanks} 个 ____，但给了 ${c.answers.length} 个答案`)
  }
  if (c.answers.some((a) => !a.trim())) out.push('有空答案')
  if (!recite.catalog?.categories.some((x) => x.id === c.cat)) out.push('所属分类不存在')
  return out
}

export function reciteIssueCount(): number {
  return (recite.catalog?.cards ?? []).reduce((n, c) => n + reciteCardIssues(c).length, 0)
}

export function reciteDirty(): boolean {
  return recite.dirty
}

export function markReciteDirty() {
  recite.dirty = true
}

export function toggleReciteCard(id: string) {
  recite.expanded = recite.expanded.includes(id)
    ? recite.expanded.filter((x) => x !== id)
    : [...recite.expanded, id]
}

export function addReciteCard(catId?: string): ReciteCard | null {
  const cat = recite.catalog
  if (!cat) return null
  // 优先用调用方给的分类；没给就落进当前筛选的分类，再退到第一个分类
  const target = catId ?? (recite.catFilter !== 'all' ? recite.catFilter : cat.categories[0]?.id)
  if (!target) { toast('先建一个分类', 'err'); return null }
  const card: ReciteCard = { id: nextReciteCardId(), cat: target, text: '', answers: [], note: '', source: '' }
  cat.cards.push(card)
  recite.expanded = [card.id]
  markReciteDirty()
  return card
}

export function removeReciteCard(id: string) {
  const cat = recite.catalog
  if (!cat) return
  cat.cards = cat.cards.filter((c) => c.id !== id)
  recite.expanded = recite.expanded.filter((x) => x !== id)
  markReciteDirty()
}

export function updateReciteCard(id: string, patch: Partial<ReciteCard>) {
  const c = recite.catalog?.cards.find((x) => x.id === id)
  if (!c) return
  Object.assign(c, patch)
  markReciteDirty()
}

/** 换填空答案列表：数量要与正文里的 ____ 对上（界面负责让两处一起改） */
export function setReciteCardAnswers(id: string, answers: string[]) {
  updateReciteCard(id, { answers })
}

export function moveReciteCard(id: string, catId: string) {
  updateReciteCard(id, { cat: catId })
}

/* ---------------- 背诵分类 ---------------- */

function reciteCategoryId(name: string): string {
  const base = (recite.catalog?.subject === 'common' ? 'cs' : 'p') +
    name.replace(/[^\u4e00-\u9fa5a-zA-Z0-9]/g, '').slice(0, 6) || 'cat'
  let id = base
  let i = 2
  while (recite.catalog?.categories.some((c) => c.id === id)) id = `${base}${i++}`
  return id
}

export async function addReciteCategory(): Promise<void> {
  if (!recite.catalog) return
  const group = (await askText({
    title: '新分类 · 所属分组',
    label: '二级分组标题（弹层里的分组行）。留空 = 落到「未分组」',
    value: recite.catalog.categories[0]?.group ?? '',
    rows: 1,
  }))
  if (group === null) return
  const name = await askText({ title: '新分类 · 名称', label: '分类名（范围弹层里的一行）', rows: 1 })
  if (!name?.trim()) return
  const id = reciteCategoryId(name.trim())
  recite.catalog.categories.push({
    id,
    name: name.trim(),
    group: group.trim(),
  })
  markReciteDirty()
  recite.catFilter = id
  toast('分类已加，记得「＋ 新卡」往里放内容', 'ok')
}

export async function renameReciteCategory(id: string): Promise<void> {
  const c = recite.catalog?.categories.find((x) => x.id === id)
  if (!c) return
  const name = await askText({ title: '改分类名', value: c.name, rows: 1 })
  if (name?.trim()) { c.name = name.trim(); markReciteDirty() }
  const group = await askText({
    title: '改所属分组',
    label: '二级分组标题。留空 = 未分组',
    value: c.group,
    rows: 1,
  })
  if (group !== null && group.trim() !== c.group) { c.group = group.trim(); markReciteDirty() }
}

/** 只许删空分类：带着卡删会把卡挂到不存在的分类上 */
export async function removeReciteCategory(id: string): Promise<void> {
  const cat = recite.catalog
  const c = cat?.categories.find((x) => x.id === id)
  if (!cat || !c) return
  const n = cat.cards.filter((x) => x.cat === id).length
  if (n > 0) { toast(`「${c.name}」里还有 ${n} 张卡，先移走或删掉再删分类`, 'err'); return }
  const ok = await askConfirm(`删除分类「${c.name}」？`, '分类是空的，删掉不影响任何卡片。', '删除')
  if (!ok) return
  cat.categories = cat.categories.filter((x) => x.id !== id)
  if (recite.catFilter === id) recite.catFilter = 'all'
  markReciteDirty()
}

/* ---------------- 背诵筛选 ---------------- */

/** 当前筛选下的卡片（分类 + 搜索） */
export const reciteVisibleCards = computed<ReciteCard[]>(() => {
  const cards = recite.catalog?.cards ?? []
  const cat = recite.catFilter
  const kw = recite.query.trim().toLowerCase()
  return cards.filter((c) => {
    if (cat !== 'all' && c.cat !== cat) return false
    if (kw) {
      const hay = `${c.text} ${c.answers.join(' ')} ${c.note} ${c.source}`.toLowerCase()
      if (!hay.includes(kw)) return false
    }
    return true
  })
})

/* ---------------- 背诵保存 / 重置 ---------------- */

/**
 * 整份保存背诵词库：校验结构后直接写库（登录会话本身就有写权限）。
 */
export async function saveRecite(): Promise<boolean> {
  const cat = recite.catalog
  if (!cat) return false
  const issues = reciteIssueCount()
  if (issues > 0) {
    toast(`有 ${issues} 处校验问题（空正文 / ____ 与答案数对不上），改完再保存`, 'err')
    return false
  }
  if (!cat.title.trim()) { toast('先给这块内容起个标题', 'err'); return false }

  ui.busy = true
  try {
    const payload = {
      subject: cat.subject,
      title: cat.title,
      intro: cat.intro,
      categories: cat.categories.map((c) => ({ id: c.id, name: c.name, group: c.group })),
      cards: cat.cards.map((c) => ({ ...c })),
    }
    const result = await api.reciteSave(payload)
    recite.dirty = false
    await loadReciteSubjects()
    await openReciteSubject(cat.subject, { force: true })
    const cardCount = 'cardCount' in result ? result.cardCount : undefined
    const savedTitle = 'title' in result ? result.title : cat.title
    toast(
      `已保存「${savedTitle ?? cat.title}」· ${cardCount ?? '?'} 张卡片` +
        (loadServerSession() ? '，已同步到服务端' : '，回手机就能背'),
      'ok',
    )
    return true
  } catch (e) {
    await showErrors('保存没成功', e instanceof Error ? e.message : '保存失败')
    return false
  } finally {
    ui.busy = false
  }
}

/** 重置为 App 内置内容：删掉覆盖文件，网页上的改动就没了 */
export async function resetRecite(): Promise<void> {
  const cat = recite.catalog
  if (!cat) return
  const ok = await askConfirm(
    `把「${cat.title}」重置回 App 内置内容？`,
    '会删掉网页 / AI 存过的那版，回到 APK 里内置的词库。' +
      (cat.hasEdits ? '\n\n这块内容现在有覆盖版，重置后当前网页上的未保存改动也一并丢弃。' : ''),
    '重置',
  )
  if (!ok) return
  ui.busy = true
  try {
    const result = await api.reciteReset(cat.subject)
    recite.dirty = false
    await loadReciteSubjects()
    await openReciteSubject(cat.subject, { force: true })
    const wasReset = 'reset' in result ? result.reset : undefined
    toast(wasReset === false ? '本来就没有覆盖版，内置内容原样' : '已重置回内置内容', 'ok')
  } catch (e) {
    toast(e instanceof Error ? e.message : '重置失败', 'err')
  } finally {
    ui.busy = false
  }
}

/* ---------------- 词库（词条） ---------------- */

export const WORD_CATEGORY_LABEL: Record<string, string> = {
  idiom: '成语',
  word: '实词',
  other: '其他',
}

export async function loadWords(): Promise<void> {
  recite.loading = true
  try {
    const r = await api.words({
      q: recite.wordQuery,
      category: recite.wordCategory,
      tag: recite.wordTag,
    })
    recite.words = r.words ?? []
    recite.wordsTotal = r.total ?? 0
    recite.wordsTags = r.tags ?? []
    recite.wordsCounts = r.counts ?? {}
    // 筛选 / 搜索后条数变少，当前页可能已经越界
    recite.wordPage = Math.min(recite.wordPage, wordPageCount())
  } catch (e) {
    toast(e instanceof Error ? e.message : '读取词库失败', 'err')
  } finally {
    recite.loading = false
  }
}

export function toggleWord(id: number) {
  recite.wordExpanded = recite.wordExpanded.includes(id)
    ? recite.wordExpanded.filter((x) => x !== id)
    : [...recite.wordExpanded, id]
}

/** 当前筛选结果的总页数（至少 1 页，空列表也能显示「第 1 / 1 页」） */
export function wordPageCount(): number {
  return Math.max(1, Math.ceil(recite.words.length / recite.wordPageSize))
}

/** 跳页：越界直接夹到首尾页 */
export function setWordPage(page: number) {
  recite.wordPage = Math.min(Math.max(1, page), wordPageCount())
}

export function addWordRow(): void {
  const blank: WordItem = {
    id: 0, text: '', pinyin: '', initial: '#', category: recite.wordCategory === 'all' ? 'idiom' : recite.wordCategory,
    tag: recite.wordTag === 'all' ? '' : recite.wordTag, meaning: '', example: '', source: '',
  }
  if (!recite.words.some(w => w.id === 0)) recite.words = [blank, ...recite.words]
  recite.wordExpanded = [0]
  recite.wordPage = 1
}

export function updateWordRow(id: number, patch: Partial<WordItem>) {
  const w = recite.words.find((x) => x.id === id)
  if (!w) return
  Object.assign(w, patch)
}

/** 保存一条词条：直接写库，失败弹原因 */
export async function saveWordItem(w: WordItem): Promise<void> {
  if (!w.text.trim()) { toast('词条不能为空', 'err'); return }
  ui.busy = true
  try {
    const saved = await api.wordSave({ ...w })
    const i = recite.words.findIndex((x) => x.id === w.id)
    if (i >= 0) recite.words.splice(i, 1, saved)
    toast(`已保存「${saved.text}」${w.id === 0 ? '，词库里能搜到了' : ''}`, 'ok')
    recite.wordExpanded = recite.wordExpanded.filter((x) => x !== w.id)
    // 分类 / 标签计数变了，后台刷一遍筛选数据（不打断编辑）
    void loadWords()
  } catch (e) {
    toast(e instanceof Error ? e.message : '保存失败', 'err')
  } finally {
    ui.busy = false
  }
}

export async function deleteWordItem(w: WordItem): Promise<void> {
  if (!w.id) {
    // 没落过库的新行：撤掉就行
    recite.words = recite.words.filter((x) => x !== w)
    recite.wordExpanded = recite.wordExpanded.filter((x) => x !== w.id)
    return
  }
  const ok = await askConfirm(`删除词条「${w.text}」？`, '此词条将从词表移除，可重新添加。', '删除')
  if (!ok) return
  try {
    await api.wordDelete(w.id)
    recite.words = recite.words.filter((x) => x.id !== w.id)
    recite.wordExpanded = recite.wordExpanded.filter((x) => x !== w.id)
    recite.wordsTotal = Math.max(0, recite.wordsTotal - 1)
    toast('词条已删', 'ok')
    void loadWords()
  } catch (e) {
    toast(e instanceof Error ? e.message : '删除失败', 'err')
  }
}


/* ------------------------------------------------------------------ 草稿（防丢） */

const LEGACY_DRAFT_KEY = 'fenbi.lan-editor.draft.v2'

function draftPrefix() {
  const s = loadServerSession()
  const owner = s ? [s.baseUrl, s.identifier] : ['local']
  return 'fenbi.lan-editor.draft.v3.' + encodeURIComponent(JSON.stringify(owner)) + '.'
}

function draftKey(paper: EditorPaper) {
  paper.draftOwner ??= draftPrefix()
  paper.draftId ??= paper.publishBase?.gid || (paper.id ? String(paper.id) : `new-${Date.now()}-${nextUid()}`)
  return paper.draftOwner + paper.draftId
}

/** 停手 700ms 落一份，另外每 30 秒兜底存一次（有的改动不经过 markDirty） */
const DRAFT_DEBOUNCE_MS = 700
export const DRAFT_INTERVAL_MS = 30_000

interface Draft {
  publishBase?: EditorPaper['publishBase']
  draftId?: string
  parentId?: number
  setId: number
  name: string
  sheets: WireSheet[]
  savedAt: number
  deletedAt?: number
  /** 旧版草稿里有 source / local 字段（本地试卷包模式），现在只认手机题库，读到就忽略 */
  source?: string
}

let draftTimer: number | undefined
let draftInterval: number | undefined

/**
 * 把当前内容写进 localStorage。
 *
 * 以前只有 beforeunload 一句「确定离开吗」：关掉标签页、电脑休眠、浏览器崩了，
 * 一下午的改动就没了。这里落一份草稿，下次打开还能捡回来。
 *
 * **草稿不设过期时间**：只要还没发布、也没主动丢弃，它就一直在，
 * 隔几天回来打开照样能接着改（旧版本是 3 天过期，删掉了）。
 */
function draftData(paper: EditorPaper, savedAt: number): Draft {
  return {
    setId: paper.id, parentId: paper.parentId, name: paper.name, draftId: paper.draftId,
    publishBase: paper.publishBase, sheets: serialize(), savedAt,
  }
}

export function downloadDraft() {
  if (!state.paper) return
  const data = JSON.stringify(draftData(state.paper, Date.now()), null, 2)
  const link = document.createElement('a')
  link.href = URL.createObjectURL(new Blob([data], { type: 'application/json' }))
  link.download = 'qbank-draft.json'
  link.click()
  window.setTimeout(() => URL.revokeObjectURL(link.href), 1000)
}

function saveDraftNow() {
  const paper = state.paper
  if (!paper || !state.dirty) return
  const savedAt = Date.now()
  try {
    webState.setItem(draftKey(paper), JSON.stringify(draftData(paper, savedAt)))
    ui.draftFailed = false
    ui.draftSavedAt = savedAt
  } catch {
    ui.draftFailed = true
    ui.draftSavedAt = 0
  }
}

export function scheduleDraftSave() {
  window.clearTimeout(draftTimer)
  draftTimer = window.setTimeout(saveDraftNow, DRAFT_DEBOUNCE_MS)
}

/** 立刻落盘（关页面 / 切到后台时用，不留最后一次改动在内存里） */
export function flushDraft() {
  window.clearTimeout(draftTimer)
  saveDraftNow()
}

/** 开始定期兜底保存；重复调用只保留一个定时器 */
export function startDraftAutoSave() {
  if (draftInterval !== undefined) return
  draftInterval = window.setInterval(saveDraftNow, DRAFT_INTERVAL_MS)
}

export function stopDraftAutoSave() {
  window.clearInterval(draftInterval)
  draftInterval = undefined
  window.clearTimeout(draftTimer)
}

function hideDraft(key: string) {
  const raw = webState.getItem(key)
  if (raw) webState.setItem(key, JSON.stringify({ ...JSON.parse(raw), deletedAt: Date.now() }))
}

/** 发布成功、或用户明确选择丢弃时才清；草稿本身不会因为时间久了被删 */
export function clearDraft(paper = state.paper) {
  window.clearTimeout(draftTimer)
  ui.draftSavedAt = 0
  ui.draftFailed = false
  if (paper?.draftId) {
    try { hideDraft(draftKey(paper)) } catch { /* 忽略 */ }
  }
}

function readDraft(paper?: EditorPaper): (Draft & { key: string }) | null {
  try {
    const prefix = draftPrefix()
    const keys = webState.keys().filter(key => key.startsWith(prefix))
    if (!keys.length && !paper) keys.push(LEGACY_DRAFT_KEY)
    let latest: (Draft & { key: string }) | null = null
    for (const key of keys) {
      try {
        const d = JSON.parse(webState.getItem(key) || 'null') as Draft
        if (paper && (d?.source === 'local' || (paper.publishBase?.gid
            ? d?.publishBase?.gid !== paper.publishBase.gid
            : d?.setId !== paper.id || Boolean(d?.publishBase?.gid)))) continue
        if (!d?.deletedAt && typeof d?.name === 'string' && Array.isArray(d.sheets) && (!latest || d.savedAt > latest.savedAt)) {
          latest = { ...d, key }
        }
      } catch { /* 一条损坏不影响其他组 */ }
    }
    return latest
  } catch {
    return null
  }
}

/** 草稿是否存在（给「本地草稿」入口用，不弹任何东西） */

export interface EditorDraftSummary { key: string; name: string; setId: number; sheetCount: number; questionCount: number; savedAt: number }
export function listEditorDrafts(): EditorDraftSummary[] {
  try {
    const prefix = draftPrefix()
    const result: EditorDraftSummary[] = []
    for (const key of webState.keys().filter(k=>k.startsWith(prefix))) {
      try {
        const d = JSON.parse(webState.getItem(key) || 'null') as Draft
        if (!d || d.deletedAt || d.source === 'local' || typeof d.name !== 'string' || !Array.isArray(d.sheets)) continue
        result.push({key,name:d.name,setId:d.setId,sheetCount:d.sheets.length,
          questionCount:d.sheets.reduce((n,s)=>n+(s.questions?.length??0),0),savedAt:d.savedAt})
      } catch { /* 其他草稿照常显示 */ }
    }
    return result.sort((a,b)=>b.savedAt-a.savedAt)
  } catch { return [] }
}
export async function restoreEditorDraft(key: string): Promise<boolean> {
  const owner = draftPrefix()
  if (!key.startsWith(owner)) return false
  const current = state.paper
  if (hasUnsavedLessonDrafts() && !await askConfirm('人工讲解尚未保存',
    '题目草稿会保留；是否仅放弃未保存的人工讲解？','仅放弃讲解修改')) return false
  if (owner !== draftPrefix() || current !== state.paper || (current?.draftOwner && current.draftOwner !== owner)) return false
  if (state.dirty) {
    flushDraft()
    if (ui.draftFailed) { toast('本机草稿保存失败，请先下载草稿','err'); return false }
  }
  try {
    const d = JSON.parse(webState.getItem(key) || 'null') as Draft
    if (!d || d.deletedAt || d.source === 'local' || !Array.isArray(d.sheets) || typeof d.name !== 'string') return false
    ++openSetGeneration
    clearAllLessonDrafts()
    window.clearTimeout(draftTimer)
    ui.draftFailed = false
    applyDraft({...d,key})
    void loadVersions()
    return true
  } catch { toast('草稿暂时无法读取，原件未删除','err'); return false }
}

export function hasDraft(): boolean {
  return readDraft() !== null
}

/**
 * 启动时问一句要不要接着上次改。
 *
 * 只在「上次退出时还有没发布的改动」时才有草稿；恢复出来的内容照旧按未发布处理，
 * 点「发布到题库」才算落库。草稿没有过期时间，隔几天回来一样能捡。
 */
export async function maybeRestoreDraft(paper?: EditorPaper): Promise<boolean> {
  const owner = draftPrefix(), current = state.paper
  const d = readDraft(paper)
  if (!d) return false
  // 本地试卷包模式已经删了：它留下的草稿没有落库对象，读到就丢掉
  if (d.source === 'local') return false
  const age = Date.now() - (d.savedAt ?? 0)
  const when = age > 24 * 3600_000
    ? `${formatTime(d.savedAt)}（${Math.floor(age / 86_400_000)} 天前）`
    : formatTime(d.savedAt)
  const ok = await askConfirm(
    d.key === LEGACY_DRAFT_KEY ? '旧版草稿未记录账号，确认是你的草稿？' : '接着上次改？',
    (d.key === LEGACY_DRAFT_KEY
      ? `本机有一份 ${when} 的旧版草稿。确认归属后会迁移到当前账号，取消将保留原件。`
      : `本地存着一份 ${when} 的未发布改动：「${d.name}」共 ${d.sheets.length} 卷。取消将保留草稿，之后可打开原组继续。`),
    '接着改',
  )
  if (!ok || owner !== draftPrefix() || current !== state.paper) return false
  applyDraft(d, paper?.id)
  return true
}

function applyDraft(d: Draft & { key: string }, currentSetId?: number): void {
  state.paper = {
    id: currentSetId ?? d.setId ?? 0,
    parentId: d.parentId,
    publishBase: d.publishBase,
    draftId: d.draftId ?? (d.key.startsWith(draftPrefix()) ? d.key.slice(draftPrefix().length) : undefined),
    draftOwner: draftPrefix(),
    name: d.name,
    sheets: d.sheets.map((s) => ({
      ...s,
      name: s.name,
      // 老数据里没有 optionLayout：补成 ''（单列），后面每题切换时才有初值可读
      questions: (s.questions ?? []).map((q) => ({
        ...q,
        optionLayout: q.optionLayout ?? '',
        disabled: q.disabled ?? false,
        _uid: nextUid(),
        _issues: null,
      })),
    })),
  }
  if (!state.paper?.sheets.length) {
    if (state.paper) state.paper.sheets = [{ name: '试卷', questions: [] }]
  }
  state.sheet = 0
  state.expanded = []
  state.focused = null
  state.dirty = true
  clearSelection()
  resetFilters()
  ui.draftSavedAt = d.savedAt ?? 0
  if (d.key === LEGACY_DRAFT_KEY) {
    saveDraftNow()
    if (!ui.draftFailed) {
      try { hideDraft(d.key) } catch { /* 保留旧副本 */ }
    }
  }
  refreshGroups()
}

/* ------------------------------------------------------------------ 思维导图（整份读、整份写） */

/**
 * 导图编辑器自己的状态。与题库编辑、背诵词库都独立：
 * 整份读出来在前端改，一次提交整份回去。
 *
 * 展开状态只活在内存里（编辑一下路径就会变，持久化反而错位）。
 */
export const mindmap = reactive({
  catalog: null as MindMapCatalog | null,
  loading: false,
  /** 有没保存的改动（保存成功后清掉） */
  dirty: false,
  /** 顶部板块筛选；'all' = 全部板块 */
  collection: null as string | null,
  section: 'all',
  /** 展开的主题 id */
  openTopics: [] as string[],
  /** 节点展开的覆盖：没点过的按深度决定。key = "主题id#路径" */
  openNodes: {} as Record<string, boolean>,
})

/** 默认摊开到第几层：0 中心主题 / 1 一级分支 / 2 分支的要点 */
export const MINDMAP_DEFAULT_OPEN_DEPTH = 2

export function markMindMapDirty() {
  mindmap.dirty = true
}

export async function loadMindMap(force = false): Promise<void> {
  if (mindmap.catalog && !force) return
  mindmap.loading = true
  try {
    const catalog = await api.mindmap()
    for (const section of catalog.sections) {
      for (const topic of section.topics) topic.pairs ??= []
    }
    mindmap.catalog = catalog
    if (!mindmap.catalog.sections.some(s => (s.collection ?? '') === mindmap.collection)) mindmap.collection = null
    mindmap.dirty = false
    mindmap.section = 'all'
    mindmap.openTopics = []
    mindmap.openNodes = {}
  } catch (e) {
    toast(e instanceof Error ? e.message : '读取导图失败', 'err')
  } finally {
    mindmap.loading = false
  }
}

/** 当前筛选下的板块（保留板块外壳，界面上要按板块分段显示） */
export const mindMapVisibleSections = computed<MindMapSection[]>(() => {
  const sections = (mindmap.catalog?.sections ?? []).filter(s =>
    mindmap.collection === null || (s.collection ?? '') === mindmap.collection)
  return mindmap.section === 'all' ? sections : sections.filter((s) => s.id === mindmap.section)
})

/** 命中搜索的节点数：用于「该主题下有 N 处命中」的提示 */
export function mindMapCount(nodes: MindMapNode[]): number {
  return nodes.reduce((n, x) => n + 1 + mindMapCount(x.children ?? []), 0)
}

/** 按索引链定位：返回所在兄弟数组与下标，越界一律 null */
export function mindMapLocate(
  nodes: MindMapNode[],
  path: number[],
): { list: MindMapNode[]; index: number } | null {
  if (!path.length) return null
  let list = nodes
  for (let i = 0; i < path.length - 1; i++) {
    const node = list[path[i]]
    if (!node) return null
    node.children = node.children ?? []
    list = node.children
  }
  const index = path[path.length - 1]
  if (!list[index]) return null
  return { list, index }
}

export function mindMapNodeAt(topic: MindMapTopic, path: number[]): MindMapNode | null {
  const found = mindMapLocate(topic.nodes, path)
  return found ? found.list[found.index] : null
}

export function mindMapTopicById(id: string): MindMapTopic | null {
  for (const s of mindmap.catalog?.sections ?? []) {
    const t = s.topics.find((x) => x.id === id)
    if (t) return t
  }
  return null
}

export function mindMapSectionOf(topicId: string): MindMapSection | null {
  return (mindmap.catalog?.sections ?? []).find((s) => s.topics.some((t) => t.id === topicId)) ?? null
}

/* ---------------- 展开 / 收起 ---------------- */

export function mindMapNodeKey(topicId: string, path: number[]): string {
  return `${topicId}#${path.join('.')}`
}

export function mindMapIsOpen(topicId: string, path: number[], depth: number): boolean {
  const v = mindmap.openNodes[mindMapNodeKey(topicId, path)]
  return v ?? depth < MINDMAP_DEFAULT_OPEN_DEPTH
}

export function toggleMindMapNode(topicId: string, path: number[], depth: number) {
  const key = mindMapNodeKey(topicId, path)
  const cur = mindmap.openNodes[key] ?? depth < MINDMAP_DEFAULT_OPEN_DEPTH
  mindmap.openNodes[key] = !cur
}

export function toggleMindMapTopic(id: string) {
  mindmap.openTopics = mindmap.openTopics.includes(id)
    ? mindmap.openTopics.filter((x) => x !== id)
    : [...mindmap.openTopics, id]
}

export function expandMindMapTopic(id: string, open: boolean) {
  const has = mindmap.openTopics.includes(id)
  if (open === has) return
  toggleMindMapTopic(id)
}

/* ---------------- 节点编辑 ---------------- */

export function updateMindMapNode(topicId: string, path: number[], text: string) {
  const topic = mindMapTopicById(topicId)
  if (!topic) return
  const found = mindMapLocate(topic.nodes, path)
  if (!found) return
  found.list[found.index].text = text
  markMindMapDirty()
}

/** 在某节点后面插一个同级空节点（同级最快；要更深就走「缩进」） */
export function addMindMapSibling(topicId: string, path: number[]): number[] | null {
  const topic = mindMapTopicById(topicId)
  if (!topic) return null
  const found = mindMapLocate(topic.nodes, path)
  if (!found) return null
  const at = found.index + 1
  found.list.splice(at, 0, { text: '' })
  markMindMapDirty()
  return [...path.slice(0, -1), at]
}

/** 给节点加一个子节点（挂在末尾） */
export function addMindMapChild(topicId: string, path: number[]): number[] | null {
  const topic = mindMapTopicById(topicId)
  if (!topic) return null
  const found = mindMapLocate(topic.nodes, path)
  if (!found) return null
  const node = found.list[found.index]
  node.children = node.children ?? []
  node.children.push({ text: '' })
  mindmap.openNodes[mindMapNodeKey(topicId, path)] = true
  markMindMapDirty()
  return [...path, node.children.length - 1]
}

/** 主题为空时也要能加第一个节点 */
export function addMindMapRoot(topicId: string): number[] | null {
  const topic = mindMapTopicById(topicId)
  if (!topic) return null
  topic.nodes.push({ text: '' })
  markMindMapDirty()
  return [topic.nodes.length - 1]
}

/** 删节点连同它下面整棵子树（内容不少，界面上要二次确认） */
export function removeMindMapNode(topicId: string, path: number[]) {
  const topic = mindMapTopicById(topicId)
  if (!topic) return
  const found = mindMapLocate(topic.nodes, path)
  if (!found) return
  found.list.splice(found.index, 1)
  markMindMapDirty()
}

/** 缩进：挂到前一个兄弟节点下（第一个兄弟没法缩进——上面没有可当父的） */
export function indentMindMapNode(topicId: string, path: number[]): number[] | null {
  const topic = mindMapTopicById(topicId)
  if (!topic) return null
  const found = mindMapLocate(topic.nodes, path)
  if (!found || found.index === 0) return null
  const [node] = found.list.splice(found.index, 1)
  const prev = found.list[found.index - 1]
  prev.children = prev.children ?? []
  prev.children.push(node)
  mindmap.openNodes[mindMapNodeKey(topicId, path.slice(0, -1).concat(found.index - 1))] = true
  markMindMapDirty()
  return [...path.slice(0, -1), found.index - 1, prev.children.length - 1]
}

/** 反缩进：升成父节点的兄弟，排在父节点后面 */
export function outdentMindMapNode(topicId: string, path: number[]): number[] | null {
  const topic = mindMapTopicById(topicId)
  if (!topic || path.length < 2) return null
  const parentPath = path.slice(0, -1)
  const parentFound = mindMapLocate(topic.nodes, parentPath)
  if (!parentFound) return null
  const selfFound = mindMapLocate(topic.nodes, path)
  if (!selfFound) return null
  const [node] = selfFound.list.splice(selfFound.index, 1)
  const at = parentFound.index + 1
  parentFound.list.splice(at, 0, node)
  markMindMapDirty()
  return [...parentPath.slice(0, -1), at]
}

/** 同级上移 / 下移：delta = -1 / +1 */
export function moveMindMapNode(topicId: string, path: number[], delta: number): number[] | null {
  const topic = mindMapTopicById(topicId)
  if (!topic) return null
  const found = mindMapLocate(topic.nodes, path)
  if (!found) return null
  const at = found.index + delta
  if (at < 0 || at >= found.list.length) return null
  const [node] = found.list.splice(found.index, 1)
  found.list.splice(at, 0, node)
  markMindMapDirty()
  return [...path.slice(0, -1), at]
}

/* ---------------- 主题编辑 ---------------- */

let mindMapSeq = 0

export function renameMindMapTopic(topicId: string, name: string) {
  const topic = mindMapTopicById(topicId)
  if (!topic) return
  topic.name = name
  markMindMapDirty()
}

export const namedCollections = computed(() => [...new Set(
  (mindmap.catalog?.sections ?? []).map(s => s.collection ?? '').filter(Boolean),
)])

export async function openCollection(name: string | null) {
  await openReciteSubject('mindmap')
  if (recite.subject !== 'mindmap') return
  mindmap.collection = name
  mindmap.section = 'all'
}

export async function editCollection(rename = false) {
  if (recite.subject !== 'mindmap') await openReciteSubject('mindmap')
  const cat = mindmap.catalog
  if (!cat || recite.subject !== 'mindmap') return
  const old = mindmap.collection
  const name = (await askText({ title: rename ? '重命名背诵集' : '新建背诵集',
    label: '背诵集名称', value: rename ? old ?? '' : '', rows: 1 }))?.trim()
  if (!name || (rename && old === name)) return
  if (['默认背诵集', '全部背诵集', '背诵集', '词库', '新增', '服务器', '大纲',
    ...recite.subjects.map(s => s.title), ...namedCollections.value].includes(name)) {
    toast('已有同名背诵集或导航入口', 'err')
    return
  }
  mindmap.collection = name
  if (rename) {
    for (const section of cat.sections) {
      if ((section.collection ?? '') === old) section.collection = name
    }
    mindmap.section = 'all'
    markMindMapDirty()
  } else {
    const id = 'section-' + Date.now().toString(36)
    cat.sections.unshift({ id, collection: name, name: '第一组', mode: 'list', topics: [] })
    mindmap.section = id
    addMindMapTopic(id)
  }
}

export function addMindMapTopic(sectionId: string): string | null {
  const section = mindmap.catalog?.sections.find((s) => s.id === sectionId)
  if (!section) return null
  mindMapSeq++
  const id = `web-${Date.now().toString(36)}-${mindMapSeq.toString(36)}`
  section.topics.push({
    id,
    label: '新主题',
    name: '新主题',
    nodes: [{ text: '' }],
    pairs: [],
  })
  mindmap.openTopics = [...mindmap.openTopics, id]
  markMindMapDirty()
  return id
}

export async function removeMindMapTopic(sectionId: string, topicId: string): Promise<void> {
  const section = mindmap.catalog?.sections.find((s) => s.id === sectionId)
  if (!section) return
  const topic = section.topics.find((t) => t.id === topicId)
  if (!topic) return
  const ok = await askConfirm(
    `删除主题「${topic.name}」？`,
    '这一页的整棵树都会删掉（保存后才真正落盘）。书页上的配对题也一起没。',
    '删除',
  )
  if (!ok) return
  section.topics = section.topics.filter((t) => t.id !== topicId)
  markMindMapDirty()
}

/* ---------------- 保存 / 重置 ---------------- */

/** 保存前的本地校验：和手机端落盘校验同一套口径，先在网页上兜住 */
export function mindMapIssue(cat: MindMapCatalog): string | null {
  if (!cat.sections.length) return '至少要保留一个分组'
  if (!cat.sections.some(s => s.topics.length)) return '背诵内容至少要有一个主题'
  for (const s of cat.sections) {
    if (!s.name.trim()) return '有板块没填名字'

    for (const t of s.topics) {
      if (!t.name.trim()) return '有主题没填名字'
      if (!t.nodes.length) return `主题「${t.name}」里至少要有一个节点`
      if (t.pairs?.some(p => !p.left.trim() || !p.right.trim())) return `「${t.name}」的配对题左右都要填写`
      if (t.questions?.some(q => !q.prompt.trim() || !q.answer.trim())) return `「${t.name}」的自测题须填写题干和答案`
      const walk = (nodes: MindMapNode[], depth = 1): string | null => {
        if (nodes.length && depth > 12) return `「${t.name}」超过安卓端支持的 12 层`
        for (const n of nodes) {
          if (!n.text.trim()) return `「${t.name}」里有空白节点，删掉或补上文字再保存`
          const deep = walk(n.children ?? [], depth + 1)
          if (deep) return deep
        }
        return null
      }
      const bad = walk(t.nodes)
      if (bad) return bad
    }
  }
  return null
}

export async function saveMindMap(): Promise<boolean> {
  const cat = mindmap.catalog
  if (!cat) return false
  const problem = mindMapIssue(cat)
  if (problem) { toast(problem, 'err'); return false }
  ui.busy = true
  try {
    const section = mindmap.section
    const result = await api.mindmapSave({ ...cat })
    mindmap.dirty = false
    await loadMindMap(true)
    if (mindmap.catalog?.sections.some(s => s.id === section)) mindmap.section = section
    const topics = (result as MindMapSaveResult).topicCount
    toast(
      `已保存背诵集 · ${topics ?? '?'} 个主题` + (loadServerSession() ? '，已同步到服务端' : '，回手机就能看'),
      'ok',
    )
    return true
  } catch (e) {
    await showErrors('保存没成功', e instanceof Error ? e.message : '保存失败')
    return false
  } finally {
    ui.busy = false
  }
}

/** 重置为 App 内置内容：删掉覆盖文件，网页上的改动就没了 */
export async function resetMindMap(): Promise<void> {
  const cat = mindmap.catalog
  if (!cat) return
  const ok = await askConfirm(
    '重置全部背诵集？',
    '将移除所有自定义背诵集、分组和内容，包括未保存的改动，并恢复内置导图。' +
      (cat.hasEdits ? '\n\n现在有覆盖版，重置后当前网页上的未保存改动也一并丢弃。' : ''),
    '重置',
  )
  if (!ok) return
  ui.busy = true
  try {
    const result = await api.mindmapReset()
    mindmap.dirty = false
    await loadMindMap(true)
    const wasReset = (result as MindMapSaveResult).reset
    toast(wasReset === false ? '本来就没有覆盖版，内置内容原样' : '已重置回内置导图', 'ok')
  } catch (e) {
    toast(e instanceof Error ? e.message : '重置失败', 'err')
  } finally {
    ui.busy = false
  }
}

/* ---------------- 配对题（书页上的「内涵连线」） ---------------- */

export function updateMindMapPair(topicId: string, index: number, side: 'left' | 'right', text: string) {
  const topic = mindMapTopicById(topicId)
  const pair = topic?.pairs[index]
  if (!pair) return
  pair[side] = text
  markMindMapDirty()
}

export function addMindMapPair(topicId: string) {
  const topic = mindMapTopicById(topicId)
  if (!topic) return
  topic.pairs.push({ left: '', right: '' })
  markMindMapDirty()
}

export function removeMindMapPair(topicId: string, index: number) {
  const topic = mindMapTopicById(topicId)
  if (!topic) return
  topic.pairs.splice(index, 1)
  markMindMapDirty()
}

export function renameMindMapLabel(topicId: string, label: string) {
  const topic = mindMapTopicById(topicId)
  if (!topic) return
  topic.label = label
  markMindMapDirty()
}

/* ------------------------------------------------------------------ 预览取值（背诵 / 导图右栏） */

/**
 * 预览栏显示哪一张？规则统一成「看最近展开的那张，没有就取当前筛选的第一张」——
 * 不用再维护一份「当前选中」状态，点开哪张卡片，右边就是哪张。
 */
export function recitePreviewCard(): ReciteCard | null {
  const cards = reciteVisibleCards.value
  if (!cards.length) return null
  for (let i = recite.expanded.length - 1; i >= 0; i--) {
    const hit = cards.find((c) => c.id === recite.expanded[i])
    if (hit) return hit
  }
  return cards[0]
}

/** 词库同理；词库列表分页，只在当前页里找（页外那张右栏看不到也没意义） */
export function wordPreviewItem(): WordItem | null {
  const page = Math.min(recite.wordPage, wordPageCount())
  const shown = recite.words.slice((page - 1) * recite.wordPageSize, page * recite.wordPageSize)
  if (!shown.length) return null
  for (let i = recite.wordExpanded.length - 1; i >= 0; i--) {
    const hit = shown.find((w) => w.id === recite.wordExpanded[i])
    if (hit) return hit
  }
  return shown[0]
}

/** 导图：最近展开的主题；一个都没展开就取当前板块的第一个 */
export function mindMapPreviewTopic(): MindMapTopic | null {
  for (let i = mindmap.openTopics.length - 1; i >= 0; i--) {
    const t = mindMapTopicById(mindmap.openTopics[i])
    if (t && mindMapVisibleSections.value.some(s => s.topics.includes(t))) return t
  }
  const sections = mindMapVisibleSections.value
  return sections.find(s => s.topics.length)?.topics[0] ?? null
}

/* ------------------------------------------------------------------ 政治理论大纲（统一库） */

/**
 * 大纲编辑器自己的状态。政治页在 App 里就是这一份库（`recite_library.json`），
 * 所以网页这边改的也是它——旧的卡片库（`recite_politics.json`）已经退场。
 *
 * 整份读、整份写。
 * 1400 多条一次全渲染会卡，按标签分段 + 每段先出 30 条，点「显示更多」再放。
 */
export const library = reactive({
  catalog: null as LibraryCatalog | null,
  loading: false,
  /** 有没保存的改动（保存成功后清掉） */
  dirty: false,
  query: '',
  /** 标签筛选：'all' = 全部 */
  tag: 'all' as string,
  /** 来源筛选：item.source 的原值，'all' = 全部 */
  source: 'all' as string,
  /** 正在展开编辑的条目 id */
  expanded: [] as string[],
  /** 每个标签当前渲染多少条（key = 标签 id 或 'all'） */
  limit: {} as Record<string, number>,
})

/** 每段先渲染这么多条：1400+ 条全铺出来，滚一下都掉帧 */
export const LIBRARY_PAGE = 30

/** 正文里的挖空标记，和 App 的 blankCount 同一个口径 */
export const LIBRARY_BLANK = '____'

/** 正文里 `____` 的个数 */
export function libraryBlankCount(text: string): number {
  return text.split(LIBRARY_BLANK).length - 1
}

let librarySeq = 0

export function markLibraryDirty() {
  library.dirty = true
}

export async function loadLibrary(force = false): Promise<void> {
  if (library.catalog && !force) return
  library.loading = true
  try {
    const catalog = await api.library()
    // 内置大纲的无挖空条目会省略 answers。
    for (const item of catalog.items) item.answers ??= []
    library.catalog = catalog
    library.dirty = false
    library.tag = 'all'
    library.source = 'all'
    library.query = ''
    library.expanded = []
    library.limit = {}
  } catch (e) {
    toast(e instanceof Error ? e.message : '读取政治大纲失败', 'err')
  } finally {
    library.loading = false
  }
}

/* ---------------- 取值 ---------------- */

export const libraryTopicTags = computed<LibraryTag[]>(
  () => (library.catalog?.tags ?? []).filter((t) => t.kind === 'topic'),
)

export const librarySourceTags = computed<LibraryTag[]>(
  () => (library.catalog?.tags ?? []).filter((t) => t.kind === 'source'),
)

const libraryTopicIds = computed(() => new Set(libraryTopicTags.value.map((t) => t.id)))

/** 条目挂在哪个内容标签下（第一个内容标签；没有就是空串） */
export function libraryMainTag(item: LibraryItem): string {
  return item.tags.find((t) => libraryTopicIds.value.has(t)) ?? ''
}

/** 来源（节名）清单，做筛选下拉用；按出现顺序排，读起来跟书一致 */
export const librarySources = computed<string[]>(() => {
  const seen: string[] = []
  for (const item of library.catalog?.items ?? []) {
    if (item.source && !seen.includes(item.source)) seen.push(item.source)
  }
  return seen
})

export const libraryVisibleItems = computed<LibraryItem[]>(() => {
  const items = library.catalog?.items ?? []
  const tag = library.tag
  const source = library.source
  const kw = library.query.trim().toLowerCase()
  return items.filter((item) => {
    if (tag !== 'all' && !item.tags.includes(tag)) return false
    if (source !== 'all' && item.source !== source) return false
    if (kw
      && !item.text.toLowerCase().includes(kw)
      && !item.source.toLowerCase().includes(kw)
      // 搜答案也命中：背到「2035」想找回原句很常见
      && !item.answers.some((a) => a.toLowerCase().includes(kw))) return false
    return true
  })
})

/** 按内容标签分段：`tag = null` 是没打上标签的一撮（「未归类」） */
export interface LibraryGroup {
  tag: LibraryTag | null
  items: LibraryItem[]
}

export const libraryGroups = computed<LibraryGroup[]>(() => {
  const items = libraryVisibleItems.value
  if (library.tag !== 'all') {
    const tag = libraryTopicTags.value.find((t) => t.id === library.tag) ?? null
    return [{ tag, items }]
  }
  const groups: LibraryGroup[] = []
  const byId = new Map<string, LibraryGroup>()
  for (const item of items) {
    const id = libraryMainTag(item)
    let group = byId.get(id)
    if (!group) {
      group = { tag: libraryTopicTags.value.find((t) => t.id === id) ?? null, items: [] }
      byId.set(id, group)
      groups.push(group)
    }
    group.items.push(item)
  }
  return groups
})

export function libraryLimitOf(key: string): number {
  return library.limit[key] ?? LIBRARY_PAGE
}

export function libraryShowMore(key: string) {
  library.limit[key] = libraryLimitOf(key) + LIBRARY_PAGE
}

/** 当前这一组里已经渲染的条目 */
export function libraryShown(group: LibraryGroup): LibraryItem[] {
  const key = group.tag?.id ?? '_none'
  return group.items.slice(0, libraryLimitOf(key))
}

/* ---------------- 编辑 ---------------- */

export function toggleLibraryItem(id: string) {
  library.expanded = library.expanded.includes(id)
    ? library.expanded.filter((x) => x !== id)
    : [...library.expanded, id]
}

export function libraryItemById(id: string): LibraryItem | null {
  return library.catalog?.items.find((x) => x.id === id) ?? null
}

export function addLibraryItem(tagId?: string): LibraryItem | null {
  const cat = library.catalog
  if (!cat) return null
  const tag = tagId || libraryTopicTags.value[0]?.id || ''
  if (!tag) { toast('先有至少一个内容标签才能加条目', 'err'); return null }
  const sourceTag = librarySourceTags.value[0]?.id
  librarySeq++
  const item: LibraryItem = {
    id: `web-${Date.now().toString(36)}-${librarySeq.toString(36)}`,
    kind: 'card',
    text: '',
    answers: [],
    source: library.source === 'all' ? '' : library.source,
    tags: sourceTag ? [tag, sourceTag] : [tag],
  }
  cat.items.unshift(item)
  library.expanded = [item.id]
  markLibraryDirty()
  return item
}

export function removeLibraryItem(id: string) {
  const cat = library.catalog
  if (!cat) return
  cat.items = cat.items.filter((x) => x.id !== id)
  library.expanded = library.expanded.filter((x) => x !== id)
  markLibraryDirty()
}

/**
 * 改正文，顺便把答案数组对齐挖空数：
 * 多出来的空补空串、少了就把尾部答案丢掉。不对齐的话保存会被服务端拦下来。
 */
export function updateLibraryItemText(id: string, text: string) {
  const item = libraryItemById(id)
  if (!item) return
  item.text = text
  const want = libraryBlankCount(text)
  while (item.answers.length < want) item.answers.push('')
  if (item.answers.length > want) item.answers = item.answers.slice(0, want)
  markLibraryDirty()
}

export function updateLibraryItemAnswer(id: string, index: number, value: string) {
  const item = libraryItemById(id)
  if (!item || index < 0 || index >= item.answers.length) return
  item.answers[index] = value
  markLibraryDirty()
}

export function updateLibraryItemSource(id: string, source: string) {
  const item = libraryItemById(id)
  if (!item) return
  item.source = source
  markLibraryDirty()
}

/** 换内容标签：内容标签放最前，来源标签原样留着 */
export function moveLibraryItemToTag(id: string, tagId: string) {
  const item = libraryItemById(id)
  if (!item || !tagId) return
  const rest = item.tags.filter((t) => !libraryTopicIds.value.has(t))
  item.tags = [tagId, ...rest]
  markLibraryDirty()
}

/* ---------------- 校验 ---------------- */

export function libraryItemIssue(item: LibraryItem): string | null {
  if (!item.text.trim()) return '正文是空的'
  const blanks = libraryBlankCount(item.text)
  if (blanks !== item.answers.length) {
    return `正文有 ${blanks} 个 ____，答案是 ${item.answers.length} 个`
  }
  if (!item.tags.some((t) => libraryTopicIds.value.has(t))) return '没挂到任何内容标签'
  return null
}

export function libraryIssueCount(): number {
  return (library.catalog?.items ?? []).reduce((n, item) => n + (libraryItemIssue(item) ? 1 : 0), 0)
}

/* ---------------- 保存 / 重置 ---------------- */

export async function saveLibrary(): Promise<boolean> {
  const cat = library.catalog
  if (!cat) return false
  const items = cat.items ?? []
  if (!items.length) { toast('大纲里一条内容都没有，先加一条', 'err'); return false }
  const bad = items.find((item) => libraryItemIssue(item))
  if (bad) {
    const why = libraryItemIssue(bad) ?? '内容不对'
    toast(`第「${bad.id}」条有问题：${why}`, 'err')
    return false
  }
  ui.busy = true
  try {
    const payload: LibraryCatalog = {
      ...cat,
      tags: cat.tags.map((t) => ({ id: t.id, name: t.name, kind: t.kind })),
      items: cat.items.map((x) => ({
        id: x.id,
        kind: x.kind,
        text: x.text,
        answers: [...x.answers],
        source: x.source,
        tags: [...x.tags],
      })),
    }
    const result = await api.librarySave(payload)
    library.dirty = false
    await loadLibrary(true)
    await loadReciteSubjects()
    const count = 'itemCount' in result ? result.itemCount : undefined
    toast(
      `已保存政治大纲 · ${count ?? '?'} 条内容` + (loadServerSession() ? '，已同步到服务端' : '，回手机大纲页就能看'),
      'ok',
    )
    return true
  } catch (e) {
    await showErrors('保存没成功', e instanceof Error ? e.message : '保存失败')
    return false
  } finally {
    ui.busy = false
  }
}

export async function resetLibrary(): Promise<void> {
  const cat = library.catalog
  if (!cat) return
  const ok = await askConfirm(
    '把政治大纲重置回 App 内置内容？',
    '会删掉网页 / AI 存过的那版大纲，回到 APK 里内置的重点背诵。' +
      (cat.hasEdits ? '\n\n现在有覆盖版，重置后当前网页上的未保存改动也一并丢弃。' : ''),
    '重置',
  )
  if (!ok) return
  ui.busy = true
  try {
    const result = await api.libraryReset()
    library.dirty = false
    await loadLibrary(true)
    await loadReciteSubjects()
    const wasReset = 'reset' in result ? result.reset : undefined
    toast(wasReset === false ? '本来就没有覆盖版，内置内容原样' : '已重置回内置大纲', 'ok')
  } catch (e) {
    toast(e instanceof Error ? e.message : '重置失败', 'err')
  } finally {
    ui.busy = false
  }
}

/* ---------------- 右栏预览取值 ---------------- */

/** 大纲：最近展开编辑的那条，一个都没展开就取当前筛选下第一条 */
export function libraryPreviewItem(): LibraryItem | null {
  const items = libraryVisibleItems.value
  if (!items.length) return null
  for (let i = library.expanded.length - 1; i >= 0; i--) {
    const hit = items.find((x) => x.id === library.expanded[i])
    if (hit) return hit
  }
  return items[0]
}
