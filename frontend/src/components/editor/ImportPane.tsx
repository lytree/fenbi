import { computed, defineComponent, onMounted, reactive, ref } from 'vue'
import {
  ServerRequestError, loadServerSession, serverCommitImport, serverImport, serverImportDuplicates,
  serverLibraries, serverPaper, serverPapers, serverSets, serverUploadImport, type ServerLibrary,
  type ServerPaperSummary, type ServerSession, type ServerSet,
} from '../../shared/api/server-api'
import type {
  ImportCandidateDto, ImportCandidateQuestionDto, ImportCommitQuestion, ImportCommitResultDto,
  ImportDuplicateMatch, ImportDuplicateStrategy, ImportIssueDto,
} from '../../shared/api/server-api'
import QTextField from '../common/QTextField'
import { beginEditorJob, updateEditorJob } from '../../features/editor/editor-jobs'

export const IMPORT_ACCEPT = '.xlsx,.docx,.csv,.tsv,.txt'
export const IMPORT_TYPE_OPTIONS: [string, string][] = [
  ['single', '单选题'], ['multi', '多选题'], ['uncertain', '不定项选择题'],
  ['judge', '判断题'], ['fill', '填空题'], ['numeric', '数值题'],
  ['subjective', '主观题 / 简答题'], ['match', '配对题'], ['order', '排序题'],
]
const TYPE_VALUES = new Set(IMPORT_TYPE_OPTIONS.map(([value]) => value))

export interface ImportOptionDraft {
  key: string
  text: string
}

export interface ImportQuestionDraft {
  cloze?: boolean
  tempId: string
  selected: boolean
  type: string
  stem: string
  material: string
  options: ImportOptionDraft[]
  optionsText: string
  answer: string
  analysis: string
  knowledge: string
  difficulty: string
  region: string
  subject: string
  source: string
  year: string
  score: string
  keywords: string
  position: number
  action: '' | 'new' | 'skip' | 'overwrite'
  duplicateOf: string
  choiceRequired: boolean
  baseRev: number
  duplicatePosition?: number
  issues: ImportIssueDto[]
}

export interface ImportIssueView {
  key: string
  tempId: string
  number: number
  field: string
  severity: 'error' | 'warning'
  message: string
}

export interface ImportResultView {
  created: number
  updated: number
  skipped: number
  invalid: number
  needsChoice: number
  issues: ImportIssueView[]
}

export function isImportType(value: string): boolean {
  return TYPE_VALUES.has(value)
}

/** 后端仍可能返回 truefalse/numeric 等别名；未知值保留给用户改，不静默丢弃。 */
export function normalizeImportType(raw: unknown): string {
  const value = String(raw ?? '').trim()
  const aliases: Record<string, string> = {
    单选题: 'single', 单项选择: 'single', 选择题: 'single', choice: 'single',
    多选题: 'multi', 多项选择: 'multi', multiple: 'multi', multiple_choice: 'multi',
    不定项: 'uncertain', 不定项选择: 'uncertain',
    判断题: 'judge', 判断: 'judge', truefalse: 'judge', true_false: 'judge',
    填空题: 'fill', 填空: 'fill', blank: 'fill', cloze: 'fill', 完形: 'fill', 完形填空: 'fill', 完形填空题: 'fill',
    数值题: 'numeric', 数字题: 'numeric', number: 'numeric',
    简答题: 'subjective', 论述题: 'subjective', 申论: 'subjective',
    配对题: 'match', 匹配题: 'match', matching: 'match',
    排序题: 'order', 排序: 'order', ordering: 'order',
  }
  return aliases[value] ?? value
}

function optionsOf(raw: ImportCandidateQuestionDto['options']): ImportOptionDraft[] {
  if (typeof raw === 'string') {
    return raw.split(/\r?\n/).map((line, index) => {
      const text = line.trim()
      const match = text.match(/^([A-Ha-h])\s*[.、．)）:：]\s*(.*)$/)
      return {
        key: match?.[1]?.toUpperCase() ?? String.fromCharCode(65 + index),
        text: match?.[2] ?? text,
      }
    }).filter((option) => option.text)
  }
  return (raw ?? []).map((option, index) => {
    if (typeof option === 'string') {
      return { key: String.fromCharCode(65 + index), text: option }
    }
    return {
      key: option.key || String.fromCharCode(65 + index),
      text: option.text ?? '',
    }
  }).filter((option) => option.text.trim())
}

function optionsTextOf(raw: ImportCandidateQuestionDto['options']): string {
  if (typeof raw === 'string') return raw
  return (raw ?? []).map((option, index) => {
    if (typeof option === 'string') return `${String.fromCharCode(65 + index)}. ${option}`
    return `${option.key || String.fromCharCode(65 + index)}. ${option.text ?? ''}`
  }).join('\n')
}

/** tempId 只在候选组内唯一；跨组选择时加组前缀，避免提交结果串题。 */
export function draftQuestions(candidate: ImportCandidateDto | null, candidateIndex = 0): ImportQuestionDraft[] {
  return (candidate?.questions ?? []).map((raw, index) => ({
    tempId: raw.tempId ? `${candidateIndex}:${raw.tempId}` : `${candidateIndex}:row-${index + 1}`,
    selected: true,
    type: normalizeImportType(raw.type || 'single'),
    cloze: raw.cloze === true || ['cloze', '完形', '完形填空', '完形填空题'].includes(String(raw.type ?? '')),
    stem: raw.stem ?? '',
    material: raw.material ?? '',
    options: optionsOf(raw.options),
    optionsText: optionsTextOf(raw.options),
    answer: raw.answer ?? '',
    analysis: raw.analysis ?? '',
    knowledge: raw.knowledge ?? '',
    difficulty: String(raw.difficulty ?? ''),
    region: raw.region ?? '',
    subject: raw.subject ?? '',
    source: raw.source ?? '',
    year: raw.year ?? '',
    score: String(raw.score ?? ''),
    keywords: raw.keywords ?? '',
    position: index,
    action: '',
    duplicateOf: '',
    choiceRequired: false,
    baseRev: -1,
    issues: [],
  }))
}

export function originalTempId(tempId: string): string {
  const split = tempId.indexOf(':')
  return split >= 0 ? tempId.slice(split + 1) : tempId
}

export function applyImportIssues(
  questions: ImportQuestionDraft[],
  issues: ImportIssueDto[] | undefined,
  candidateIndex = 0,
): void {
  const byTemp = new Map<string, ImportIssueDto[]>()
  for (const issue of issues ?? []) {
    if (!issue.tempId || issue.tempId === 't0') continue
    const key = `${candidateIndex}:${issue.tempId}`
    const list = byTemp.get(key) ?? []
    list.push(issue)
    byTemp.set(key, list)
  }
  for (const question of questions) question.issues = byTemp.get(question.tempId) ?? []
}

export function applyDuplicateMatches(
  questions: ImportQuestionDraft[],
  matches: ImportDuplicateMatch[],
  candidateIndex = 0,
): void {
  const byTemp = new Map(matches.map((match) => [`${candidateIndex}:${match.tempId}`, match]))
  for (const question of questions) {
    const match = byTemp.get(question.tempId)
    if (!match) continue
    question.duplicateOf = match.duplicateOf
    question.choiceRequired = false
    question.baseRev = match.baseRev
    question.duplicatePosition = match.position
    if (!question.action || question.action === 'new') question.action = ''
  }
}

/** 忽略全部空白，与后端 StemKey 同口径；用于覆盖任意候选组并取得最新 rev。 */
export function importStemKey(stem: string): string {
  return stem.replace(/\s/g, '')
}

export interface ExistingStemQuestion {
  gid: string
  rev: number
  position: number
  stem: string
}

export function applyExistingStemMatches(
  questions: ImportQuestionDraft[],
  existing: ExistingStemQuestion[],
): void {
  const byStem = new Map<string, ExistingStemQuestion>()
  for (const question of existing) {
    const key = importStemKey(question.stem ?? '')
    if (key && !byStem.has(key)) byStem.set(key, question)
  }
  for (const draft of questions) {
    const match = byStem.get(importStemKey(draft.stem))
    if (!match) {
      draft.duplicateOf = ''
      draft.choiceRequired = false
      draft.baseRev = -1
      draft.duplicatePosition = undefined
      if (draft.action === 'overwrite') draft.action = ''
      continue
    }
    if (draft.duplicateOf !== match.gid || draft.baseRev !== match.rev) draft.action = ''
    draft.duplicateOf = match.gid
    draft.choiceRequired = false
    draft.baseRev = match.rev
    draft.duplicatePosition = match.position
  }
}

export function duplicateChoiceNeeded(
  question: ImportQuestionDraft,
  strategy: ImportDuplicateStrategy,
  targetExisting = true,
): boolean {
  return targetExisting && question.selected && (!!question.duplicateOf || question.choiceRequired)
    && strategy === 'ask' && !question.action
}

export function pendingDuplicateChoices(
  questions: ImportQuestionDraft[],
  strategy: ImportDuplicateStrategy,
  targetExisting = true,
): ImportQuestionDraft[] {
  return questions.filter((question) => duplicateChoiceNeeded(question, strategy, targetExisting))
}

export function canCommitImport(
  questions: ImportQuestionDraft[],
  strategy: ImportDuplicateStrategy,
  targetExisting = true,
): { ok: boolean; reason: string } {
  const selected = questions.filter((question) => question.selected)
  if (!selected.length) return { ok: false, reason: '至少选择一道要导入的题' }
  if (selected.some((question) => !question.stem.trim() && !question.material.trim())) {
    return { ok: false, reason: '选中的题不能同时缺少题干和材料' }
  }
  if (selected.some((question) => question.score.trim() !== ''
    && (!Number.isFinite(Number(question.score)) || Number(question.score) < 0 || Number(question.score) > 10000))) {
    return { ok: false, reason: '分值必须是 0–10000 之间的数字' }
  }
  const pending = pendingDuplicateChoices(selected, strategy, targetExisting)
  if (pending.length) return { ok: false, reason: `还有 ${pending.length} 道重复题需要逐题选择处理方式` }
  if (targetExisting && strategy === 'overwrite' && selected.some((q) =>
    (q.duplicateOf || q.choiceRequired) && (!q.duplicateOf || q.baseRev < 0))) {
    return { ok: false, reason: '部分重复题缺少目标题标识或版本号，不能覆盖；请刷新目标卷，或改用跳过 / 新建' }
  }
  if (targetExisting && strategy === 'ask' && selected.some((q) => q.action === 'overwrite'
    && (!q.duplicateOf || q.baseRev < 0))) {
    return { ok: false, reason: '覆盖原题需要 duplicateOf 和有效的 baseRev' }
  }
  return { ok: true, reason: '' }
}

export function commitQuestions(
  questions: ImportQuestionDraft[],
  strategy: ImportDuplicateStrategy,
  targetExisting = true,
): ImportCommitQuestion[] {
  return questions.map((question) => {
    const duplicateOf = targetExisting ? question.duplicateOf : ''
    const knownDuplicate = duplicateOf || question.choiceRequired
    // 已有卷中未匹配到重复的题必须省略 action：后端要据此再查一次同题干，
    // 若显式传 new 会绕过 ask/skip/overwrite。新卷则可直接 new。
    const action = !question.selected
      ? 'skip'
      : !targetExisting
        ? 'new'
        : knownDuplicate && strategy !== 'ask'
          ? strategy
          : knownDuplicate && question.action
            ? question.action
            : undefined
    return {
      tempId: originalTempId(question.tempId),
      selected: question.selected,
      type: question.type,
      ...(question.type === 'fill' && question.cloze ? { cloze: true } : {}),
      stem: question.stem,
      material: question.material,
      options: question.options.map((option) => ({ key: option.key, text: option.text })),
      answer: question.answer,
      analysis: question.analysis,
      knowledge: question.knowledge,
      difficulty: question.difficulty,
      region: question.region,
      subject: question.subject,
      source: question.source,
      year: question.year,
      score: question.score,
      keywords: question.keywords,
      position: targetExisting ? -1 : question.position,
      ...(action ? { action } : {}),
      ...(duplicateOf && action ? {
        duplicateOf,
        ...(action === 'overwrite' ? { baseRev: question.baseRev } : {}),
      } : {}),
    }
  })
}

export function errorMessage(error: unknown): string {
  return error instanceof Error && error.message ? error.message : '请求失败，请稍后重试'
}

function severityOf(issue: ImportIssueDto): 'error' | 'warning' {
  return issue.severity === 'error' || issue.level === 'error' ? 'error' : 'warning'
}

function fieldLabel(field?: string): string {
  const labels: Record<string, string> = {
    stem: '题干', material: '材料', type: '题型', options: '选项', answer: '答案',
    analysis: '解析', score: '分值', keywords: '评分要点', knowledge: '知识点',
    responseJson: '作答规格', gradingJson: '评分规格', duplicateOf: '重复题',
  }
  return field ? labels[field] ?? field : ''
}

export function summarizeIssues(
  results: ImportCommitResultDto[] | undefined,
  questions: ImportQuestionDraft[],
  fallbackIssues: ImportIssueDto[] = [],
): ImportResultView {
  const byTemp = new Map(questions.map((question) => [originalTempId(question.tempId), question]))
  const issues: ImportIssueView[] = []
  const counts = { created: 0, updated: 0, skipped: 0, invalid: 0, needsChoice: 0 }
  for (const result of results ?? []) {
    const action = result.action ?? ''
    if (action === 'created') counts.created += 1
    else if (action === 'updated') counts.updated += 1
    else if (action === 'skipped') counts.skipped += 1
    else if (action === 'invalid') counts.invalid += 1
    else if (action === 'needs_choice') counts.needsChoice += 1
    const question = byTemp.get(result.tempId ?? '')
    ;(result.issues ?? []).forEach((issue, index) => {
      issues.push({
        key: `${result.tempId ?? 'result'}-${issue.code ?? index}`,
        tempId: result.tempId ?? '',
        number: question?.position ?? -1,
        field: fieldLabel(issue.field),
        severity: severityOf(issue),
        message: issue.message || issue.code || '这一题需要检查',
      })
    })
  }
  if (!results?.length) {
    fallbackIssues.filter((issue) => issue.tempId && issue.tempId !== 't0').forEach((issue, index) => {
      const question = byTemp.get(issue.tempId ?? '')
      issues.push({
        key: `fallback-${issue.tempId}-${issue.code ?? index}`,
        tempId: issue.tempId ?? '',
        number: question?.position ?? -1,
        field: fieldLabel(issue.field),
        severity: severityOf(issue),
        message: issue.message || issue.code || '这一题需要检查',
      })
    })
  }
  return { ...counts, issues }
}

export function fileAccepted(name: string): boolean {
  return /\.(xlsx|docx|csv|tsv|txt)$/i.test(name)
}

type TargetMode = 'new' | 'existing'
type ImportPhase = 'upload' | 'edit' | 'success'

export default defineComponent({
  name: 'ImportPane',
  emits:['opened'],
  setup(_, {emit}) {
    const session = ref<ServerSession | null>(loadServerSession())
    const fileInput = ref<HTMLInputElement | null>(null)
    const phase = ref<ImportPhase>('upload')
    const busy = ref(false)
    const loadingTargets = ref(false)
    const error = ref('')
    const notice = ref('')
    const revisionConflict = ref(false)
    const importId = ref('')
    const fileName = ref('')
    const importIssues = ref<ImportIssueDto[]>([])
    const batchIssues = computed(() => {
      const candidateTempIds = new Set(candidates.value.flatMap((candidate) =>
        (candidate.questions ?? []).map((question) => question.tempId).filter(Boolean)))
      return importIssues.value.filter((issue) =>
        !issue.tempId || issue.tempId === 't0' || !candidateTempIds.has(issue.tempId))
    })
    const candidates = ref<ImportCandidateDto[]>([])
    const candidateIndex = ref(0)
    const questions = ref<ImportQuestionDraft[]>([])
    const draftsByCandidate = new Map<number, ImportQuestionDraft[]>()
    const reactiveDrafts = (rows: ImportQuestionDraft[]) => rows.map((row) => reactive(row))
    const expanded = ref<string[]>([])
    const onlyIssues = ref(false)
    const targetMode = ref<TargetMode>('new')
    const newPaperName = ref('')
    const libraries = ref<ServerLibrary[]>([])
    const sets = ref<ServerSet[]>([])
    const papers = ref<ServerPaperSummary[]>([])
    const existingQuestions = ref<ExistingStemQuestion[]>([])
    const libraryGid = ref('')
    const setGid = ref('')
    const paperGid = ref('')
    const duplicateStrategy = ref<ImportDuplicateStrategy>('ask')
    const result = ref<ImportResultView | null>(null)
    const committedGid = ref('')
    const committedName = ref('')
    const opening = ref(false)
    let job = ''

    const selectedCount = computed(() => questions.value.filter((q) => q.selected).length)
    const issueCount = computed(() => questions.value.filter((q) => q.issues.length).length)
    const duplicateCount = computed(() => questions.value.filter((q) => q.selected && q.duplicateOf).length)
    const estimate = computed(() => {
      const counts = { create: 0, overwrite: 0, skip: 0, verify: 0 }
      for (const q of questions.value) {
        if (!q.selected) counts.skip++
        else if (targetMode.value === 'new') counts.create++
        else if (q.duplicateOf || q.choiceRequired) {
          const action = duplicateStrategy.value === 'ask' ? q.action : duplicateStrategy.value
          if (action === 'overwrite') counts.overwrite++
          else if (action === 'skip') counts.skip++
          else if (action === 'new') counts.create++
          else counts.verify++
        } else counts.verify++
      }
      return counts
    })
    const pendingCount = computed(() => pendingDuplicateChoices(
      questions.value, duplicateStrategy.value, targetMode.value === 'existing',
    ).length)
    const visibleQuestions = computed(() => onlyIssues.value
      ? questions.value.filter((q) => q.selected && q.issues.length)
      : questions.value)
    const targetPaperName = computed(() => papers.value.find((p) => p.gid === paperGid.value)?.name ?? '')
    const canSubmit = computed(() => canCommitImport(
      questions.value, duplicateStrategy.value, targetMode.value === 'existing',
    ).ok
      && (targetMode.value === 'new' ? !!newPaperName.value.trim() : !!paperGid.value)
      && !revisionConflict.value
      && !busy.value)

    const fail = (e: unknown) => {
      if (e instanceof ServerRequestError && e.code === 'DUPLICATE_CHOICE_REQUIRED') {
        error.value = '仍有重复题未选择处理方式，请展开标为「重复」的题目逐项确认'
      } else if (e instanceof ServerRequestError && e.status === 409) {
        error.value = '目标卷或原题已被其他人修改，请先刷新重复题与版本号，再检查后提交'
      } else {
        error.value = errorMessage(e)
      }
      if (e instanceof ServerRequestError && e.status === 409) revisionConflict.value = true
    }

    const loadTargets = async (s: ServerSession) => {
      loadingTargets.value = true
      try {
        libraries.value = await serverLibraries(s)
        if (!libraryGid.value || !libraries.value.some((l) => l.gid === libraryGid.value)) {
          libraryGid.value = libraries.value[0]?.gid ?? ''
        }
        if (libraryGid.value) sets.value = await serverSets(s, libraryGid.value)
        else sets.value = []
        if (!setGid.value || !sets.value.some((x) => x.gid === setGid.value)) {
          setGid.value = sets.value[0]?.gid ?? ''
        }
        papers.value = setGid.value ? await serverPapers(s, setGid.value) : []
        if (paperGid.value && !papers.value.some((p) => p.gid === paperGid.value)) paperGid.value = ''
      } catch (e) {
        fail(e)
      } finally {
        loadingTargets.value = false
      }
    }

    onMounted(() => {
      if (session.value) void loadTargets(session.value)
    })

    const upload = async (file: File | undefined) => {
      const s = session.value
      if (!s || !file || busy.value) return
      if (!fileAccepted(file.name)) {
        error.value = '请选择 xlsx、docx、csv、tsv 或 txt 文件'
        return
      }
      busy.value = true
      error.value = ''
      notice.value = '正在上传并解析，大文件可能需要一些时间…'
      revisionConflict.value = false
      result.value = null
      if(job && phase.value==='edit') updateEditorJob(job,'cancelled','已切换文件；旧批次未提交')
      job=beginEditorJob('import','解析导入文件',file.name)
      try {
        const created = await serverUploadImport(s, file)
        importId.value = created.importId
        draftsByCandidate.clear()
        fileName.value = created.fileName || file.name
        if (created.status === 'failed') {
          error.value = created.error || '文件解析失败，请检查格式后重试'
          updateEditorJob(job,'failed',error.value)
          notice.value = ''
          return
        }
        const detail = await serverImport(s, created.importId)
        candidates.value = detail.candidates ?? []
        importIssues.value = detail.issues ?? []
        if (detail.status === 'failed' || !candidates.value.length) {
          error.value = detail.error || '没有解析到可导入的题目，请检查文件内容'
          updateEditorJob(job,'failed',error.value)
          notice.value = ''
          return
        }
        candidateIndex.value = 0
        selectCandidate(0)
        phase.value = 'edit'
        newPaperName.value = fileName.value.replace(/\.[^.]+$/, '')
        updateEditorJob(job,'pending','解析完成，请校对 '+questions.value.length+' 道题并确认目标卷')
        if (targetMode.value === 'existing' && paperGid.value) await refreshDuplicates()
      } catch (e) {
        fail(e)
        updateEditorJob(job,'failed',error.value)
      } finally {
        busy.value = false
        notice.value = ''
        if (fileInput.value) fileInput.value.value = ''
      }
    }

    function selectCandidate(index: number) {
      candidateIndex.value = index
      let next = draftsByCandidate.get(index)
      if (!next) {
        next = reactiveDrafts(draftQuestions(candidates.value[index] ?? null, index))
        applyImportIssues(next, importIssues.value, index)
        draftsByCandidate.set(index, next)
      }
      questions.value = next
      expanded.value = next.filter((q) => q.issues.some((i) => i.level === 'error' || i.severity === 'error'))
        .map((q) => q.tempId)
      onlyIssues.value = false
      result.value = null
      error.value = ''
      if (paperGid.value && targetMode.value === 'existing') {
        if (existingQuestions.value.length) applyExistingStemMatches(next, existingQuestions.value)
        else void refreshDuplicates()
      }
    }

    const changeCandidate = (index: number) => {
      if (busy.value || index === candidateIndex.value) return
      selectCandidate(index)
    }

    const changeLibrary = async (gid: string) => {
      libraryGid.value = gid
      setGid.value = ''
      paperGid.value = ''
      papers.value = []
      if (!session.value || !gid) return
      loadingTargets.value = true
      try {
        sets.value = await serverSets(session.value, gid)
        setGid.value = sets.value[0]?.gid ?? ''
        papers.value = setGid.value ? await serverPapers(session.value, setGid.value) : []
      } catch (e) {
        fail(e)
      } finally {
        loadingTargets.value = false
      }
    }

    const changeSet = async (gid: string) => {
      setGid.value = gid
      paperGid.value = ''
      papers.value = []
      if (!session.value || !gid) return
      loadingTargets.value = true
      try {
        papers.value = await serverPapers(session.value, gid)
      } catch (e) {
        fail(e)
      } finally {
        loadingTargets.value = false
      }
    }

    const refreshDuplicates = async () => {
      const s = session.value
      if (!s || !paperGid.value || targetMode.value !== 'existing') return
      loadingTargets.value = true
      try {
        // duplicates 端点只检查首个候选组；读取目标卷题目可对当前组同样取得 gid/rev。
        const duplicateRequest = importId.value
          ? serverImportDuplicates(s, importId.value, paperGid.value).then((data) => {
            if (candidateIndex.value === 0) {
              applyDuplicateMatches(questions.value, data.matches, 0)
            }
          })
          : Promise.resolve(null)
        const [detail] = await Promise.all([serverPaper(s, paperGid.value), duplicateRequest])
        existingQuestions.value = detail.questions.map((q) => ({
          gid: q.gid, rev: q.rev, position: q.position, stem: q.stem ?? '',
        }))
        for (const draft of draftsByCandidate.values()) applyExistingStemMatches(draft, existingQuestions.value)
        const count = questions.value.filter((q) => q.selected && q.duplicateOf).length
        notice.value = count ? `当前候选组发现 ${count} 道同题干重复题` : '当前候选组没有检测到同题干重复题'
      } catch (e) {
        fail(e)
      } finally {
        loadingTargets.value = false
      }
    }

    const changeTarget = async (mode: TargetMode) => {
      targetMode.value = mode
      error.value = ''
      revisionConflict.value = false
      result.value = null
      if (mode === 'new') {
        for (const group of draftsByCandidate.values()) {
          for (const q of group) {
            q.duplicateOf = ''
            q.choiceRequired = false
            q.baseRev = -1
            q.duplicatePosition = undefined
            q.action = ''
          }
        }
      } else if (paperGid.value) await refreshDuplicates()
    }

    const changePaper = async (gid: string) => {
      paperGid.value = gid
      revisionConflict.value = false
      error.value = ''
      for (const group of draftsByCandidate.values()) {
        for (const q of group) {
          q.duplicateOf = ''
          q.baseRev = -1
          q.duplicatePosition = undefined
          q.action = ''
        }
      }
      await refreshDuplicates()
    }

    const setAllSelected = (selected: boolean) => {
      for (const q of questions.value) q.selected = selected
    }

    const setAllScores = () => {
      const score = window.prompt('给所有选中的题设置分值（0–10000）', '2')
      if (score === null) return
      const value = score.trim()
      if (value && (!Number.isFinite(Number(value)) || Number(value) < 0 || Number(value) > 10000)) {
        error.value = '分值必须是 0–10000 之间的数字'
        return
      }
      for (const q of questions.value) if (q.selected) q.score = value
      error.value = ''
    }

    const toggleExpanded = (tempId: string) => {
      expanded.value = expanded.value.includes(tempId)
        ? expanded.value.filter((id) => id !== tempId)
        : [...expanded.value, tempId]
    }

    const showResultIssues = (results: ImportCommitResultDto[]) => {
      result.value = summarizeIssues(results, questions.value)
      for (const row of results) {
        if (!row.issues?.length) continue
        const local = questions.value.find((q) => originalTempId(q.tempId) === row.tempId)
        if (local) local.issues = row.issues
      }
      const first = result.value.issues[0]
      if (first) {
        const local = questions.value.find((q) => q.tempId.endsWith(`:${first.tempId}`))
        if (local && !expanded.value.includes(local.tempId)) expanded.value = [...expanded.value, local.tempId]
      }
    }

    const commit = async () => {
      const s = session.value
      if (!s || busy.value || !canSubmit.value) return
      const validation = canCommitImport(
        questions.value, duplicateStrategy.value, targetMode.value === 'existing',
      )
      if (!validation.ok) {
        error.value = validation.reason
        return
      }
      if (targetMode.value === 'new' && !newPaperName.value.trim()) {
        error.value = '请填写新试卷名称'
        return
      }
      if (estimate.value.overwrite && !window.confirm(`将覆盖「${targetPaperName.value}」中的 ${estimate.value.overwrite} 道原题，确认继续？`)) return
      const submittedExisting = targetMode.value === 'existing'
      const submittedGid = paperGid.value
      const submittedName = submittedExisting ? targetPaperName.value : newPaperName.value.trim()
      busy.value = true
      error.value = ''
      notice.value = '正在原子提交，请勿关闭窗口或重复点击…'
      if (job) updateEditorJob(job,'running','向 '+submittedName+' 提交选中题目')
      else job=beginEditorJob('import','提交导入批次',submittedName)
      try {
        const payload = {
          target: targetMode.value === 'new'
            ? { paperName: submittedName }
            : { paperGid: submittedGid },
          duplicateStrategy: duplicateStrategy.value,
          questions: commitQuestions(questions.value, duplicateStrategy.value, submittedExisting),
        } satisfies Parameters<typeof serverCommitImport>[2]
        const response = await serverCommitImport(s, importId.value, payload)
        result.value = summarizeIssues(response.results, questions.value)
        committedGid.value = response.targetPaperGid || (submittedExisting ? submittedGid : '')
        committedName.value = submittedName
        phase.value = 'success'
        updateEditorJob(job,'success','服务端已确认：新增 '+result.value.created+'、更新 '+result.value.updated+'、跳过 '+result.value.skipped)
        notice.value = ''
      } catch (e) {
        fail(e)
        updateEditorJob(job,'failed',error.value+'；请在导入工作区核对，避免重复提交')
        notice.value = ''
        if (e instanceof ServerRequestError) {
          const results = e.details?.results
          if (results?.length) showResultIssues(results)
          if (e.code === 'DUPLICATE_CHOICE_REQUIRED') {
            duplicateStrategy.value = 'ask'
            for (const row of results ?? []) {
              if (row.action !== 'needs_choice') continue
              const local = questions.value.find((q) => originalTempId(q.tempId) === row.tempId)
              if (!local) continue
              local.choiceRequired = true
              local.action = ''
              local.issues = row.issues ?? local.issues
              if (!expanded.value.includes(local.tempId)) expanded.value = [...expanded.value, local.tempId]
            }
          }
        }
      } finally {
        busy.value = false
      }
    }

    const refreshAfterConflict = async () => {
      error.value = ''
      await refreshDuplicates()
      if (!error.value) {
        revisionConflict.value = false
        notice.value = '已重新读取重复题版本；请检查覆盖动作后再次提交'
      }
    }

    const reset = () => {
      if (busy.value) return
      if (job && phase.value==='edit') updateEditorJob(job,'cancelled','已退出校对，未继续提交')
      job=''
      phase.value = 'upload'
      importId.value = ''
      candidates.value = []
      questions.value = []
      importIssues.value = []
      result.value = null
      committedGid.value = ''
      committedName.value = ''
      error.value = ''
      notice.value = ''
      revisionConflict.value = false
      paperGid.value = ''
      duplicateStrategy.value = 'ask'
    }

    const openPaper = async () => {
      if (!committedGid.value || opening.value) return
      opening.value = true
      error.value = ''
      try {
        const { idOfGid } = await import('../../shared/api/server-api')
        const { loadSets, openSet, state, closeTool, switchMode } = await import('../../store')
        await loadSets()
        const numericPaperId = idOfGid(committedGid.value)
        const targetSet = state.sets.find((set) => set.papers.some((paper) => paper.id === numericPaperId))
        if (!targetSet) throw new Error('试卷已入库，但题库列表还没刷新出目标卷；请稍后从左侧题库手动打开')
        const opened = await openSet(targetSet.id)
        if (!opened) return
        const index = state.paper?.sheets.findIndex((sheet) => sheet.serverGid === committedGid.value) ?? -1
        if (index < 0) throw new Error('试卷已入库，但当前题组中没有找到它；请刷新题库后手动打开')
        state.sheet = index
        await switchMode('paper')
        if(state.mode!=='paper')return
        const {showHome}=await import('../../shared/ui/home-view');showHome.value=false
        closeTool()
        emit('opened')
      } catch (e) {
        fail(e)
      } finally {
        opening.value = false
      }
    }

    const changeStem = (q: ImportQuestionDraft, stem: string) => {
      q.stem = stem
      if (targetMode.value === 'existing' && existingQuestions.value.length) {
        applyExistingStemMatches([q], existingQuestions.value)
      }
    }

    const issueText = (q: ImportQuestionDraft) => q.issues.map((issue) => issue.message).filter(Boolean).join('；')

    return () => {
      if (!session.value) {
        return (
          <div class="import-pane" data-import-pane>
            <div class="lesson-notice warn" role="status">
              请先在「服务器」工具登录 Server，再导入试卷。学习端不提供题库导入入口。
            </div>
          </div>
        )
      }

      if (phase.value === 'success' && result.value) {
        const r = result.value
        return (
          <div class="import-pane import-success" data-import-success>
            <div class="import-result-head">
              <b>导入完成</b>
              <span class="mini-hint">目标试卷：{committedName.value || committedGid.value || '已创建'}</span>
            </div>
            <div class="import-counts" aria-label="导入结果统计">
              <span class="ok">新建 <b>{r.created}</b></span>
              <span class="updated">更新 <b>{r.updated}</b></span>
              <span>跳过 <b>{r.skipped}</b></span>
              {r.invalid ? <span class="bad">失败 <b>{r.invalid}</b></span> : null}
            </div>
            {r.issues.length
              ? <div class="import-issues" role="status">
                {r.issues.map((issue) => (
                  <div class={['import-issue-line', issue.severity]}>
                    <b>{issue.number >= 0 ? `第 ${issue.number + 1} 题` : '批次问题'}</b>
                    {issue.field ? <span>[{issue.field}]</span> : null}
                    <span>{issue.message}</span>
                  </div>
                ))}
              </div>
              : <p class="mini-hint">没有逐题异常。缺答案、缺解析或评分要点的题可稍后在编辑器中补全。</p>}
            <div class="import-actions">
              {committedGid.value
                ? <button type="button" class="primary" disabled={opening.value} onClick={() => void openPaper()}>
                  {opening.value ? '正在打开…' : '打开试卷'}
                </button>
                : <span class="mini-hint">已记录导入结果，请在左侧题库中打开目标试卷。</span>}
              <button type="button" class="ghost" onClick={reset}>继续导入</button>
            </div>
            {error.value ? <div class="lesson-notice error" role="alert">{error.value}</div> : null}
          </div>
        )
      }

      if (phase.value === 'upload') {
        return (
          <div class="import-pane" data-import-pane>
            <section class="import-upload-card">
              <b>从文件解析题目</b>
              <p class="mini-hint">支持 xlsx / docx / csv / tsv / txt。解析阶段不会写入正式题库。</p>
              <input
                ref={fileInput}
                type="file"
                accept={IMPORT_ACCEPT}
                class="import-file-input"
                disabled={busy.value}
                onChange={(e) => void upload((e.target as HTMLInputElement).files?.[0])}
              />
              <div class="import-actions">
                <button type="button" class="primary" disabled={busy.value}
                  onClick={() => fileInput.value?.click()}>
                  {busy.value ? '解析中…' : '选择试卷文件'}
                </button>
                <span class="mini-hint">上传后可逐题修改、选择目标卷并处理重复题。</span>
              </div>
            </section>
            {notice.value ? <div class="lesson-notice" role="status">{notice.value}</div> : null}
            {error.value ? <div class="lesson-notice error" role="alert">{error.value}</div> : null}
          </div>
        )
      }

      return (
        <div class="import-pane import-wizard" data-import-pane>
          <div class="import-step-head">
            <div>
              <b>{fileName.value}</b>
              <span class="mini-hint">已选 {selectedCount.value} / {questions.value.length} 题</span>
            </div>
            <button type="button" class="ghost sm" disabled={busy.value} onClick={reset}>换文件</button>
          </div>

          {candidates.value.length > 1
            ? <label class="spec-field">
              <span>解析候选组（{candidates.value.length}）</span>
              <select class="field" value={candidateIndex.value}
                onChange={(e) => changeCandidate(Number((e.target as HTMLSelectElement).value))}>
                {candidates.value.map((candidate, index) => (
                  <option value={index}>
                    候选 {index + 1} · {candidate.questionCount ?? candidate.questions?.length ?? 0} 题
                    {candidate.strategy ? ` · ${candidate.strategy}` : ''}
                  </option>
                ))}
              </select>
            </label>
            : null}

          {batchIssues.value.length
            ? <details class="import-batch-issues" open={batchIssues.value.some((i) => i.level === 'error' || i.severity === 'error')}>
              <summary>文件级 / 未进入候选的问题 {batchIssues.value.length} 条</summary>
              {batchIssues.value.map((issue, index) => (
                <div class="import-issue-line" key={`${issue.code}-${index}`}>
                  <span>{issue.message || issue.code}</span>
                </div>
              ))}
            </details>
            : null}

          <section class="import-section">
            <div class="import-section-head">
              <b>1. 校对题目</b>
              <span class="mini-hint">{issueCount.value ? `${issueCount.value} 题带解析提示` : '暂无逐题提示'}</span>
            </div>
            <div class="import-toolbar">
              <button type="button" class="ghost sm" onClick={() => setAllSelected(true)}>全选</button>
              <button type="button" class="ghost sm" onClick={() => setAllSelected(false)}>全不选</button>
              <button type="button" class="ghost sm" onClick={setAllScores}>批量设分值</button>
              <label class="import-check"><input type="checkbox" checked={onlyIssues.value}
                onChange={(e) => { onlyIssues.value = (e.target as HTMLInputElement).checked }} />只看有问题</label>
            </div>
            <div class="import-question-list">
              {visibleQuestions.value.map((q) => {
                const open = expanded.value.includes(q.tempId)
                const duplicate = !!q.duplicateOf
                return (
                  <article key={q.tempId} class={['import-question', !q.selected && 'unselected', q.issues.some((i) => i.severity === 'error' || i.level === 'error') && 'has-error']}>
                    <div class="import-question-row">
                      <input type="checkbox" aria-label={`选择第 ${q.position + 1} 题`} checked={q.selected}
                        onChange={() => { q.selected = !q.selected }} />
                      <span class="import-q-no">{q.position + 1}</span>
                      <span class="import-q-stem" title={q.stem}>{q.stem || q.material || '（缺题干）'}</span>
                      {duplicate || q.choiceRequired ? <span class="import-tag warn">重复</span> : null}
                      {q.issues.length ? <span class="import-tag">{q.issues.length} 提示</span> : null}
                      <button type="button" class="ghost sm" aria-expanded={open}
                        onClick={() => toggleExpanded(q.tempId)}>{open ? '收起' : '编辑'}</button>
                    </div>
                    {q.issues.length ? <div class="import-q-issues">{issueText(q)}</div> : null}
                    {open
                      ? <div class="import-q-form">
                        <div class="spec-field import-span-2">
                          <span>题干</span>
                          <QTextField
                            modelValue={q.stem}
                            profile="block"
                            rows={3}
                            ariaLabel="题干"
                            onUpdate:modelValue={(value: string) => changeStem(q, value)}
                          />
                        </div>
                        <div class="spec-field import-span-2">
                          <span>材料（可选）</span>
                          <QTextField
                            modelValue={q.material}
                            profile="block"
                            rows={2}
                            ariaLabel="材料（可选）"
                            onUpdate:modelValue={(value: string) => { q.material = value }}
                          />
                        </div>
                        <label class="spec-field">
                          <span>题型</span>
                          <select class="field" value={q.type}
                            onChange={(e) => { q.type = (e.target as HTMLSelectElement).value }}>
                            {!isImportType(q.type) ? <option value={q.type}>{q.type}（未知）</option> : null}
                            {IMPORT_TYPE_OPTIONS.map(([value, label]) => <option value={value}>{label}</option>)}
                          </select>
                        </label>
                        <label class="spec-field">
                          <span>分值</span>
                          <input class="field" type="number" min="0" max="10000" step="0.5" value={q.score}
                            onInput={(e) => { q.score = (e.target as HTMLInputElement).value }} />
                        </label>
                        <label class="spec-field import-span-2">
                          <span>选项（每行一个，如 A. 选项内容；非选择题可留空）</span>
                          <textarea class="field" rows={Math.max(2, q.options.length)}
                            value={q.optionsText}
                            onInput={(e) => {
                              q.optionsText = (e.target as HTMLTextAreaElement).value
                              q.options = parseOptionText(q.optionsText)
                            }} />
                        </label>
                        <label class="spec-field">
                          <span>答案</span>
                          <input class="field" value={q.answer} placeholder="如 A、AC、正确或文本答案"
                            onInput={(e) => { q.answer = (e.target as HTMLInputElement).value }} />
                        </label>
                        <label class="spec-field">
                          <span>评分要点 / 知识点</span>
                          <input class="field" value={q.keywords}
                            onInput={(e) => { q.keywords = (e.target as HTMLInputElement).value }} />
                        </label>
                        <div class="spec-field import-span-2">
                          <span>解析</span>
                          <QTextField
                            modelValue={q.analysis}
                            profile="block"
                            rows={2}
                            ariaLabel="解析"
                            onUpdate:modelValue={(value: string) => { q.analysis = value }}
                          />
                        </div>
                        {duplicate || q.choiceRequired
                          ? <label class="spec-field import-span-2">
                            <span>重复题处理{q.duplicatePosition !== undefined ? `（目标卷第 ${q.duplicatePosition + 1} 题）` : ''}</span>
                            <select class="field" value={q.action}
                              onChange={(e) => { q.action = (e.target as HTMLSelectElement).value as ImportQuestionDraft['action'] }}>
                              <option value="">请选择：跳过 / 作为新题{q.duplicateOf ? ' / 覆盖原题' : ''}</option>
                              <option value="skip">跳过，不导入此题</option>
                              <option value="new">作为新题导入</option>
                              {q.duplicateOf
                                ? <option value="overwrite">覆盖原题（baseRev {q.baseRev}）</option>
                                : null}
                            </select>
                            {!q.duplicateOf ? <small class="mini-hint">服务器未返回目标题 gid；如需覆盖，请重新读取目标卷后再试。</small> : null}
                          </label>
                          : null}
                      </div>
                      : null}
                  </article>
                )
              })}
              {!visibleQuestions.value.length ? <div class="srv-empty">没有符合筛选条件的题目。</div> : null}
            </div>
          </section>

          <section class="import-section">
            <div class="import-section-head">
              <b>2. 目标试卷</b>
              <span class="mini-hint">新卷只填写名称，由服务端自动归入默认题库 / 题组。</span>
            </div>
            <div class="import-target-tabs" role="group" aria-label="新建或追加试卷">
              <button type="button" class={['ghost sm', targetMode.value === 'new' && 'on']}
                onClick={() => void changeTarget('new')}>新建试卷</button>
              <button type="button" class={['ghost sm', targetMode.value === 'existing' && 'on']}
                onClick={() => void changeTarget('existing')}>追加到已有试卷</button>
            </div>
            {targetMode.value === 'new'
              ? <div class="import-target-grid">
                <label class="spec-field import-span-2">
                  <span>新试卷名称</span>
                  <input class="field" value={newPaperName.value} maxlength={160}
                    onInput={(e) => { newPaperName.value = (e.target as HTMLInputElement).value }} />
                </label>
              </div>
              : <div class="import-target-grid">
                <label class="spec-field">
                  <span>题库</span>
                  <select class="field" value={libraryGid.value}
                    onChange={(e) => void changeLibrary((e.target as HTMLSelectElement).value)}>
                    {libraries.value.map((library) => <option value={library.gid}>{library.name}</option>)}
                  </select>
                </label>
                <label class="spec-field">
                  <span>题组</span>
                  <select class="field" value={setGid.value}
                    onChange={(e) => void changeSet((e.target as HTMLSelectElement).value)}>
                    {sets.value.map((set) => <option value={set.gid}>{set.title}</option>)}
                  </select>
                </label>
                <label class="spec-field import-span-2">
                  <span>已有试卷</span>
                  <select class="field" value={paperGid.value}
                    onChange={(e) => void changePaper((e.target as HTMLSelectElement).value)}>
                    <option value="">请选择试卷</option>
                    {papers.value.map((paper) => <option value={paper.gid}>{paper.name}（{paper.questionCount} 题）</option>)}
                  </select>
                </label>
              </div>}
            {loadingTargets.value ? <span class="mini-hint">正在读取题库 / 试卷…</span> : null}
          </section>

          <section class="import-section">
            <div class="import-section-head">
              <b>3. 重复题策略</b>
              <span class="mini-hint">{duplicateCount.value ? `当前卷匹配 ${duplicateCount.value} 道重复题` : '选择已有卷后检查同题干重复'}</span>
            </div>
            <div class="import-target-grid">
              <label class="spec-field import-span-2">
                <span>全局策略</span>
                <select class="field" value={duplicateStrategy.value}
                  onChange={(e) => {
                    duplicateStrategy.value = (e.target as HTMLSelectElement).value as ImportDuplicateStrategy
                    error.value = ''
                  }}>
                  <option value="ask">逐题询问（重复项必须显式选择）</option>
                  <option value="skip">自动跳过重复题</option>
                  <option value="new">全部作为新题导入</option>
                  <option value="overwrite">全部覆盖原题（校验 baseRev）</option>
                </select>
              </label>
            </div>
            <p class="mini-hint" role="status">预计新增 {estimate.value.create} · 覆盖 {estimate.value.overwrite} · 跳过 {estimate.value.skip} · 待确认或服务端复核 {estimate.value.verify}</p>
            {pendingCount.value
              ? <div class="lesson-notice warn" role="status">
                还有 {pendingCount.value} 道重复题未选择。请展开对应题目，选择跳过、新建或覆盖。
              </div>
              : null}
            {targetMode.value === 'existing' && paperGid.value
              ? <button type="button" class="ghost sm" disabled={busy.value} onClick={() => void refreshDuplicates()}>
                重新检查重复题
              </button>
              : null}
          </section>

          {result.value?.issues.length
            ? <div class="import-issues" role="alert">
              <b>服务器返回的逐题问题</b>
              {result.value.issues.map((issue) => (
                <div class={['import-issue-line', issue.severity]}>
                  <b>{issue.number >= 0 ? `第 ${issue.number + 1} 题` : '批次问题'}</b>
                  {issue.field ? <span>[{issue.field}]</span> : null}
                  <span>{issue.message}</span>
                </div>
              ))}
            </div>
            : null}
          {error.value
            ? <div class="lesson-notice error" role="alert">
              {error.value}
              {revisionConflict.value ? <button type="button" class="ghost sm" onClick={() => void refreshAfterConflict()}>刷新重复题版本</button> : null}
            </div>
            : null}
          {notice.value ? <div class="lesson-notice" role="status">{notice.value}</div> : null}

          <div class="import-submit-bar">
            <span class="mini-hint">
              {targetMode.value === 'new' ? '新卷只传试卷名，题组由服务端自动处理。' : '覆盖操作会携带 duplicateOf / baseRev。'}
            </span>
            <button type="button" class="primary" disabled={!canSubmit.value} onClick={() => void commit()}>
              {busy.value ? '提交中…' : `确认导入 ${selectedCount.value} 题`}
            </button>
          </div>
        </div>
      )
    }
  },
})

function parseOptionText(raw: string): ImportOptionDraft[] {
  return raw.split(/\r?\n/).map((line, index) => {
    const text = line.trim()
    const match = text.match(/^([A-Ha-h])\s*[.、．)）:：]\s*(.*)$/)
    return {
      key: match?.[1]?.toUpperCase() ?? String.fromCharCode(65 + index),
      text: match?.[2] ?? text,
    }
  }).filter((option) => option.text)
}
