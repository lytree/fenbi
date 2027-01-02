import { computed, defineComponent, h, onMounted, reactive, ref, watch } from 'vue'
import {
  ServerRequestError, loadServerSession, serverBatchQuestions, serverLibraries, serverPaper,
  serverPaperCompleteness, serverPapers, serverSaveQuestion, serverSets, serverQuestionBatchHistory, serverUndoQuestionBatch, serverPreviewQuestionBatch, type QuestionBatchHistory, type QuestionBatchResult,
  type CompletenessIssue, type CompletenessItem,
  type PaperCompleteness, type ServerLibrary, type ServerPaper, type ServerPaperSummary,
  type ServerQuestion, type ServerSession, type ServerSet,
} from '../../shared/api/server-api'
import QTextField from '../common/QTextField'

export type CompletenessFilter = 'all' | 'answer' | 'analysis' | 'rubric' | 'errors'

export const COMPLETENESS_FILTERS: { value: CompletenessFilter; label: string }[] = [
  { value: 'all', label: '全部' },
  { value: 'answer', label: '缺答案' },
  { value: 'analysis', label: '缺解析' },
  { value: 'rubric', label: '缺评分要点' },
  { value: 'errors', label: '结构错误' },
]

export function itemMatchesFilter(item: CompletenessItem, filter: CompletenessFilter): boolean {
  if (filter === 'answer') return !item.answerReady
  if (filter === 'analysis') return item.analysisMissing
  if (filter === 'rubric') return item.rubricMissing
  if (filter === 'errors') return item.issues.some((issue) => issue.severity === 'error')
  return true
}

export function filterCompletenessItems(
  items: CompletenessItem[] | undefined,
  filter: CompletenessFilter,
): CompletenessItem[] {
  return (items ?? []).filter((item) => itemMatchesFilter(item, filter))
}

export function filterCount(report: PaperCompleteness | null, filter: CompletenessFilter): number {
  if (!report) return 0
  if (filter === 'all') return report.total
  if (filter === 'answer') return report.items.filter((item) => !item.answerReady).length
  if (filter === 'analysis') return report.analysisMissing
  if (filter === 'rubric') return report.rubricMissing
  return report.items.filter((item) => itemMatchesFilter(item, 'errors')).length
}

export interface QuestionDraftChanges {
  answer: string
  analysis: string
  keywords: string
  score: string
}

/** PUT 是整题覆盖写：未在本面板编辑的字段也必须从服务端原题完整带回。 */
export function questionSavePayload(
  question: ServerQuestion,
  changes: QuestionDraftChanges,
  paperGid: string,
): Record<string, unknown> {
  return {
    paperGid: question.paperGid || paperGid,
    position: question.position,
    type: question.type,
    stem: question.stem,
    material: question.material,
    options: (question.options ?? []).map((option, index) => typeof option === 'string'
      ? { key: String.fromCharCode(65 + index), text: option }
      : {
        key: option.key ?? option.k ?? String.fromCharCode(65 + index),
        text: option.text ?? option.t ?? '',
      }),
    answer: changes.answer,
    analysis: changes.analysis,
    knowledge: question.knowledge ?? '',
    difficulty: question.difficulty ?? 0,
    region: question.region ?? '',
    subject: question.subject ?? '',
    source: question.source ?? '',
    year: question.year ?? '',
    score: Number(changes.score),
    keywords: changes.keywords,
    optionLayout: question.optionLayout ?? '',
    responseJson: question.responseJson ?? null,
    gradingJson: question.gradingJson ?? null,
    disabled: question.disabled === true,
  }
}

export function completenessIssuesFromError(error: unknown): CompletenessIssue[] {
  if (!(error instanceof ServerRequestError)) return []
  const issues = error.details?.issues
  return Array.isArray(issues) ? issues as CompletenessIssue[] : []
}

export function validateScore(score: string): string {
  if (score.trim() === '') return '请填写分值；0 表示不计分'
  const value = Number(score)
  if (!Number.isFinite(value) || value < 0 || value > 10000) return '分值必须是 0–10000 之间的数字'
  return ''
}

const FIELD_LABELS: Record<string, string> = {
  answer: '答案', analysis: '解析', keywords: '评分要点', score: '分值', stem: '题干',
  material: '材料', options: '选项', type: '题型', responseJson: '作答规格', gradingJson: '评分规格',
}

export function completenessFieldLabel(field?: string): string {
  return field ? FIELD_LABELS[field] ?? field : ''
}

const TYPE_LABELS: Record<string, string> = {
  single: '单选', multi: '多选', uncertain: '不定项', judge: '判断', fill: '填空',
  numeric: '数值', subjective: '主观题', essay: '申论', material: '材料题', match: '配对', order: '排序',
}

export default defineComponent({
  name: 'CompletenessPane',
  props: {
    /** 主代理接入时可传当前 Server 试卷 gid；不传则在面板内选择或输入。 */
    paperGid: { type: String, default: '' },
    initialLibraryGid: { type: String, default: '' },
    initialSetGid: { type: String, default: '' },
  },
  emits: {
    locate: (_questionGid: string) => true,
  },
  setup(props, { emit }) {
    const session = ref<ServerSession | null>(loadServerSession())
    const libraries = ref<ServerLibrary[]>([])
    const sets = ref<ServerSet[]>([])
    const papers = ref<ServerPaperSummary[]>([])
    const libraryGid = ref(props.initialLibraryGid)
    const setGid = ref(props.initialSetGid)
    const paperGid = ref(props.paperGid)
    const manualGid = ref(props.paperGid)
    const report = ref<PaperCompleteness | null>(null)
    const paperDetail = ref<ServerPaper | null>(null)
    const filter = ref<CompletenessFilter>('all')
    const loading = ref(false)
    const loadingTargets = ref(false)
    const error = ref('')
    const notice = ref('')
    const editingGid = ref('')
    const savingGid = ref('')
    const conflictGid = ref('')
    const saveIssues = ref<CompletenessIssue[]>([])
    const locatedGid = ref('')
    const selectedGids = ref<Set<string>>(new Set())
    const batchAction = ref<'set_score' | 'set_type'>('set_score')
    const batchScore = ref('0')
    const batchType = ref('subjective')
    const batchSaving = ref(false)
    const overrideManual = ref(false)
    const batchHistory = ref<QuestionBatchHistory[]>([])
    const batchProtectionAvailable = ref(false)
    const batchPreview = ref<QuestionBatchResult | null>(null)
    const previewSignature = ref('')
    watch([selectedGids, batchAction, batchScore, batchType, overrideManual, editingGid, savingGid], () => { batchPreview.value = null; previewSignature.value = '' })
    const draft = reactive<QuestionDraftChanges>({ answer: '', analysis: '', keywords: '', score: '0' })
    let loadSequence = 0

    const visibleItems = computed(() => filterCompletenessItems(report.value?.items, filter.value))
    const selectedItems = computed(() => (report.value?.items ?? [])
      .filter((item) => selectedGids.value.has(item.questionGid)))
    const allVisibleSelected = computed(() => visibleItems.value.length > 0
      && visibleItems.value.every((item) => selectedGids.value.has(item.questionGid)))
    const questionByGid = computed(() => new Map(
      (paperDetail.value?.questions ?? []).map((question) => [question.gid, question]),
    ))
    const batchPreviewText = computed(() => {
      const result = batchPreview.value
      if (!result) return ''
      const positions = result.skipped.map(gid => (questionByGid.value.get(gid)?.position ?? -1) + 1)
      return `预计更新 ${result.updated.length} 题 · 跳过 ${result.skipped.length} 题${positions.length ? `（第 ${positions.join('、')} 题）` : ''} · 预计总分 ${result.totalScore}`
    })
    const paperName = computed(() => paperDetail.value?.name
      || papers.value.find((paper) => paper.gid === paperGid.value)?.name
      || paperGid.value)
    const total = computed(() => report.value?.total ?? 0)
    const completePercent = computed(() => total.value
      ? Math.round(((report.value?.contentComplete ?? 0) / total.value) * 100)
      : 0)

    const fail = (e: unknown) => {
      error.value = e instanceof Error && e.message ? e.message : '请求失败，请稍后重试'
    }

    const checkSession = () => {
      session.value = loadServerSession()
      if (!session.value) return
      void loadCatalogs()
      if (paperGid.value || manualGid.value) void loadReport()
    }

    async function loadCatalogs() {
      const s = session.value
      if (!s) return
      loadingTargets.value = true
      try {
        libraries.value = await serverLibraries(s)
        if (!libraries.value.some((library) => library.gid === libraryGid.value)) {
          libraryGid.value = libraries.value[0]?.gid ?? ''
        }
        await loadSetsForLibrary(libraryGid.value, false)
      } catch (e) {
        fail(e)
      } finally {
        loadingTargets.value = false
      }
    }

    async function loadSetsForLibrary(gid: string, resetPaper = true) {
      const s = session.value
      sets.value = []
      papers.value = []
      if (resetPaper) {
        setGid.value = ''
        paperGid.value = ''
        manualGid.value = ''
      }
      if (!s || !gid) return
      sets.value = await serverSets(s, gid)
      if (!sets.value.some((set) => set.gid === setGid.value)) setGid.value = sets.value[0]?.gid ?? ''
      await loadPapersForSet(setGid.value, false)
    }

    async function loadPapersForSet(gid: string, resetPaper = true) {
      const s = session.value
      papers.value = []
      if (resetPaper) {
        paperGid.value = ''
        manualGid.value = ''
      }
      if (!s || !gid) return
      papers.value = await serverPapers(s, gid)
    }

    const clearReport = (keepConflict = false) => {
      report.value = null
      paperDetail.value = null
      selectedGids.value = new Set()
      editingGid.value = ''
      if (!keepConflict) conflictGid.value = ''
      saveIssues.value = []
    }

    const changeLibrary = async (gid: string) => {
      if (!session.value) return
      libraryGid.value = gid
      clearReport()
      loadingTargets.value = true
      error.value = ''
      try {
        await loadSetsForLibrary(gid)
      } catch (e) {
        fail(e)
      } finally {
        loadingTargets.value = false
      }
    }

    const changeSet = async (gid: string) => {
      if (!session.value) return
      setGid.value = gid
      clearReport()
      loadingTargets.value = true
      error.value = ''
      try {
        await loadPapersForSet(gid)
      } catch (e) {
        fail(e)
      } finally {
        loadingTargets.value = false
      }
    }

    const changePaper = async (gid: string) => {
      paperGid.value = gid
      manualGid.value = gid
      clearReport()
      if (gid) await loadReport()
    }

    async function loadReport(): Promise<boolean> {
      const s = session.value
      // 手动输入框是用户最近编辑的目标，优先于旧下拉选择。
      const gid = manualGid.value.trim() || paperGid.value.trim()
      if (!s) {
        error.value = '请先登录服务器'
        return false
      }
      if (!gid) {
        error.value = '请选择或输入试卷 gid'
        return false
      }
      paperGid.value = gid
      manualGid.value = gid
      clearReport(!!conflictGid.value)
      overrideManual.value = false
      batchHistory.value = []
      batchProtectionAvailable.value = false
      const sequence = ++loadSequence
      loading.value = true
      error.value = ''
      notice.value = ''
      try {
        const [nextReport, detail, history] = await Promise.all([
          serverPaperCompleteness(s, gid),
          serverPaper(s, gid),
          serverQuestionBatchHistory(s, gid).catch(() => null),
        ])
        if (sequence !== loadSequence) return false
        report.value = nextReport
        paperDetail.value = detail
        batchHistory.value = history?.batches ?? []
        batchProtectionAvailable.value = history !== null && Array.isArray(history.batches)
        if (conflictGid.value) {
          editingGid.value = ''
          conflictGid.value = ''
          saveIssues.value = []
          notice.value = '已载入最新题目版本，请重新打开该题编辑'
        }
        return true
      } catch (e) {
        if (sequence === loadSequence) fail(e)
        return false
      } finally {
        if (sequence === loadSequence) loading.value = false
      }
    }

    const locate = (item: CompletenessItem) => {
      locatedGid.value = item.questionGid
      emit('locate', item.questionGid)
    }

    const toggleSelected = (gid: string, checked: boolean) => {
      const next = new Set(selectedGids.value)
      if (checked) next.add(gid)
      else next.delete(gid)
      selectedGids.value = next
    }

    const toggleAllVisible = (checked: boolean) => {
      const next = new Set(selectedGids.value)
      for (const item of visibleItems.value) {
        if (checked) next.add(item.questionGid)
        else next.delete(item.questionGid)
      }
      selectedGids.value = next
    }

    const applyBatch = async (previewOnly = false) => {
      const s = session.value
      const targets = selectedItems.value
      if (!s || batchSaving.value || editingGid.value || savingGid.value || !targets.length || !batchProtectionAvailable.value) return
      const questions = targets.map((item) => questionByGid.value.get(item.questionGid))
      if (questions.some((q) => !q)) {
        error.value = '部分题目详情未载入，请刷新完整度后重试'
        return
      }
      if (batchAction.value === 'set_score') {
        const scoreError = validateScore(batchScore.value)
        if (scoreError) { error.value = scoreError; return }
      }
      batchSaving.value = true
      error.value = ''
      notice.value = ''
      try {
        const batchPaper = paperGid.value
        const input = {
          action: batchAction.value,
          ...(batchAction.value === 'set_score'
            ? { score: Number(batchScore.value) }
            : { type: batchType.value }),
          questions: questions.map((q) => ({ gid: q!.gid, baseRev: q!.rev })),
          ...(overrideManual.value ? { overrideManual: true } : {}),
        }
        const signature = JSON.stringify([batchPaper, input])
        if (previewOnly) {
          const result = await serverPreviewQuestionBatch(s, batchPaper, input)
          if (paperGid.value !== batchPaper) return
          batchPreview.value = result
          previewSignature.value = signature
          return
        }
        if (!batchPreview.value || previewSignature.value !== signature) {
          error.value = '请先预览本批修改、跳过项与预计总分'
          return
        }
        const result = await serverBatchQuestions(s, batchPaper, input)
        if (paperGid.value !== batchPaper) return
        notice.value = `已批量更新 ${result.updated.length} 题，正在刷新完整度…`
        selectedGids.value = new Set()
        await loadReport()
        notice.value = `已批量更新 ${result.updated.length} 题，跳过 ${result.skipped.length} 题，合计 ${result.totalScore} 分`
      } catch (e) {
        fail(e)
        if (e instanceof ServerRequestError && e.status === 409) {
          conflictGid.value = targets[0]?.questionGid ?? ''
          error.value = '部分题目版本已变化，整批未修改；请刷新完整度后重新选择'
        }
      } finally {
        if (!previewOnly) { overrideManual.value = false; batchPreview.value = null; previewSignature.value = '' }
        batchSaving.value = false
      }
    }

    const undoBatch = async (batch: QuestionBatchHistory) => {
      const s = session.value
      const gid = paperGid.value
      if (!s || !gid || batchSaving.value || editingGid.value || savingGid.value || !batchProtectionAvailable.value || batch.undoneAt) return
      batchSaving.value = true
      try {
        const result = await serverUndoQuestionBatch(s, gid, batch.batchId)
        if (paperGid.value !== gid) return
        await loadReport()
        notice.value = `已撤销 ${result.updated.length} 题，保留后来修改 ${result.skipped.length} 题，合计 ${result.totalScore} 分`
      } catch (e) { fail(e) }
      finally { batchSaving.value = false }
    }
    // A stable child render boundary avoids Vue 3.6 RC block-fragment reuse
    // between asynchronously previewed and applied batch configurations.
    const BatchControls = defineComponent({
      name: 'CompletenessBatchControls',
      setup: () => () => {
        const disabled = batchSaving.value || !!editingGid.value || !!savingGid.value || !selectedItems.value.length || loading.value || !batchProtectionAvailable.value
        const label = (title: string, field: ReturnType<typeof h>) => h('label', { class: 'spec-field' }, [h('span', title), field])
        return h('section', { class: 'completeness-batch', 'aria-label': '批量设置题目' }, [
          h('div', { class: 'srv-actions' }, [
            h('label', { class: 'batch-check' }, [
              h('input', { type: 'checkbox', 'aria-label': '全选当前筛选题目', checked: allVisibleSelected.value,
                onChange: (e: Event) => toggleAllVisible((e.target as HTMLInputElement).checked) }),
              '全选当前筛选',
            ]),
            h('span', { class: 'mini-hint' }, `已选 ${selectedItems.value.length} 题（切换筛选不会清空已选）`),
            label('批量操作', h('select', { class: 'field', value: batchAction.value,
              onChange: (e: Event) => { batchAction.value = (e.target as HTMLSelectElement).value as typeof batchAction.value } },
              [h('option', { value: 'set_score' }, '统一设置分值'), h('option', { value: 'set_type' }, '统一设置题型')])),
            batchAction.value === 'set_score'
              ? label('分值（0–10000）', h('input', { class: 'field', type: 'number', min: 0, max: 10000, step: 0.5,
                value: batchScore.value, onInput: (e: Event) => { batchScore.value = (e.target as HTMLInputElement).value } }))
              : label('题型', h('select', { class: 'field', value: batchType.value,
                onChange: (e: Event) => { batchType.value = (e.target as HTMLSelectElement).value } },
                [['single', '单选'], ['multi', '多选'], ['uncertain', '不定项'], ['judge', '判断'],
                 ['fill', '填空'], ['numeric', '数值'], ['subjective', '主观题'], ['match', '配对'], ['order', '排序']]
                  .map(([value, name]) => h('option', { value }, name)))),
            h('button', { type: 'button', 'data-action': 'preview-batch', disabled,
              onClick: () => void applyBatch(true) }, '预览批量修改'),
            h('button', { type: 'button', class: 'primary', 'data-action': 'apply-batch', disabled: disabled || !batchPreview.value,
              onClick: () => void applyBatch() }, batchSaving.value ? '整批保存中…' : `应用到已选 ${selectedItems.value.length} 题`),
          ]),
          h('p', { class: 'mini-hint', role: 'status', style: { display: batchPreview.value ? '' : 'none' } }, batchPreviewText.value),
          h('label', { class: 'batch-check' }, [
            h('input', { type: 'checkbox', 'aria-label': '本次主动覆盖单题设置', checked: overrideManual.value,
              disabled: !batchProtectionAvailable.value || batchSaving.value,
              onChange: (e: Event) => { overrideManual.value = (e.target as HTMLInputElement).checked } }),
            '本次主动覆盖单题设置（默认保护；下一批自动恢复）',
          ]),
          !batchProtectionAvailable.value ? h('p', { class: 'mini-hint' }, '当前服务端未确认支持单题保护与撤销，批量操作已停用。') : null,
          editingGid.value || savingGid.value ? h('p', { class: 'mini-hint' }, '请先保存或取消正在编辑的单题，再预览、修改或撤销批次。') : null,
          h('div', { class: 'srv-actions', 'aria-label': '批量校对历史' }, batchHistory.value.map(batch =>
            h('div', { key: batch.batchId, class: 'srv-actions' }, [
              h('span', { class: 'mini-hint' }, `${batch.action === 'set_score' ? '统一分值' : '统一题型'} ${batch.valueText} · ${new Date(batch.createdAt).toLocaleString()}`),
              h('button', { type: 'button', 'data-action': 'undo-batch', disabled: !!batch.undoneAt || batchSaving.value || !!editingGid.value || !!savingGid.value,
                onClick: () => void undoBatch(batch) }, batch.undoneAt ? '已撤销' : '撤销本批（保留后来修改）'),
            ]))),
          h('p', { class: 'mini-hint' }, '每题使用当前 baseRev；任一题版本冲突或改型后缺少必要选项/答案时，整批不保存。'),
        ])
      },
    })
    const startEdit = (item: CompletenessItem) => {
      if (batchSaving.value) return
      if (editingGid.value === item.questionGid) {
        editingGid.value = ''
        saveIssues.value = []
        return
      }
      const question = questionByGid.value.get(item.questionGid)
      if (!question) {
        error.value = '题目详情尚未载入，请刷新完整度后再编辑'
        return
      }
      error.value = ''
      notice.value = ''
      saveIssues.value = []
      editingGid.value = item.questionGid
      draft.answer = question.answer ?? ''
      draft.analysis = question.analysis ?? ''
      draft.keywords = question.keywords ?? ''
      draft.score = String(question.score ?? 0)
    }

    const save = async (item: CompletenessItem) => {
      const s = session.value
      const question = questionByGid.value.get(item.questionGid)
      if (!s || !question || savingGid.value) return
      const scoreError = validateScore(draft.score)
      if (scoreError) {
        error.value = scoreError
        return
      }
      savingGid.value = item.questionGid
      error.value = ''
      notice.value = ''
      saveIssues.value = []
      try {
        const result = await serverSaveQuestion(
          s,
          item.questionGid,
          question.rev,
          questionSavePayload(question, { ...draft }, paperGid.value),
        )
        editingGid.value = ''
        notice.value = `第 ${item.position + 1} 题已保存（rev ${result.rev}），正在刷新完整度…`
        const refreshed = await loadReport()
        if (refreshed) notice.value = `第 ${item.position + 1} 题已保存，完整度已刷新`
        else notice.value = `第 ${item.position + 1} 题已保存（rev ${result.rev}），但完整度刷新失败，请稍后重试`
      } catch (e) {
        fail(e)
        saveIssues.value = completenessIssuesFromError(e)
        if (e instanceof ServerRequestError && e.status === 409) {
          conflictGid.value = item.questionGid
          error.value = '这道题已被其他人修改，当前草稿未覆盖服务器版本；请刷新清单后重新打开编辑'
        }
      } finally {
        savingGid.value = ''
      }
    }

    const refreshAfterConflict = async () => {
      await loadReport()
    }

    const issueSeverity = (issue: CompletenessIssue) => issue.severity === 'error' ? '结构错误' : '提示'

    onMounted(() => {
      if (session.value) {
        void loadCatalogs()
        if (paperGid.value) void loadReport()
      }
    })

    watch(() => props.paperGid, (gid) => {
      if (!gid || gid === paperGid.value) return
      paperGid.value = gid
      manualGid.value = gid
      if (session.value) void loadReport()
    })

    const flex = { display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' } as const
    const grid = { display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(130px, 1fr))', gap: '8px' } as const

    return () => {
      if (!session.value) {
        return (
          <div class="completeness-pane server-pane" data-completeness-pane>
            <div class="lesson-notice warn" role="status">请先在「服务器」工具登录，再检查试卷完整度。</div>
            <div class="srv-actions">
              <button type="button" class="ghost" onClick={checkSession}>我已登录，重新检查</button>
            </div>
          </div>
        )
      }

      return (
        <div class="completeness-pane server-pane" data-completeness-pane>
          <section class="srv-paper" style={{ borderTop: 0, paddingTop: 0 }}>
            <div style={flex}>
              <b>试卷完整度</b>
              <span class="mini-hint">缺答案 / 解析可稍后补全；结构错误需修正后才能保存。</span>
            </div>
            <div class="srv-filters">
              <label class="spec-field">
                <span>题库</span>
                <select class="field" value={libraryGid.value} disabled={loadingTargets.value || !!savingGid.value}
                  onChange={(e) => void changeLibrary((e.target as HTMLSelectElement).value)}>
                  <option value="">{libraries.value.length ? '请选择题库' : '暂无题库，可在下方输入 gid'}</option>
                  {libraries.value.map((library) => <option value={library.gid}>{library.name}</option>)}
                </select>
              </label>
              <label class="spec-field">
                <span>题组</span>
                <select class="field" value={setGid.value} disabled={loadingTargets.value || !!savingGid.value}
                  onChange={(e) => void changeSet((e.target as HTMLSelectElement).value)}>
                  <option value="">{sets.value.length ? '请选择题组' : '暂无题组'}</option>
                  {sets.value.map((set) => <option value={set.gid}>{set.title}</option>)}
                </select>
              </label>
              <label class="spec-field">
                <span>试卷</span>
                <select class="field" value={paperGid.value} disabled={loadingTargets.value || loading.value || !!savingGid.value}
                  onChange={(e) => void changePaper((e.target as HTMLSelectElement).value)}>
                  <option value="">请选择试卷</option>
                  {papers.value.map((paper) => (
                    <option value={paper.gid}>{paper.name}（{paper.questionCount} 题）</option>
                  ))}
                </select>
              </label>
            </div>
            <div class="srv-actions">
              <label class="spec-field" style={{ flex: '1 1 280px' }}>
                <span>或直接输入 paperGid</span>
                <input class="field" value={manualGid.value} placeholder="试卷 gid"
                  disabled={loading.value || !!savingGid.value}
                  onInput={(e) => { manualGid.value = (e.target as HTMLInputElement).value }}
                  onKeydown={(e) => {
                    if (e.key === 'Enter' && !loading.value) void loadReport()
                  }} />
              </label>
              <button type="button" class="primary" disabled={loading.value || !!savingGid.value}
                onClick={() => void loadReport()}>
                {loading.value ? '读取中…' : '读取完整度'}
              </button>
            </div>
          </section>

          {error.value
            ? <div class="lesson-notice error" role="alert">
              {error.value}
              {conflictGid.value
                ? <button type="button" class="ghost sm" data-action="refresh-conflict"
                  onClick={() => void refreshAfterConflict()}>刷新该题版本</button>
                : null}
            </div>
            : null}
          {notice.value ? <div class="lesson-notice" role="status">{notice.value}</div> : null}

          {report.value
            ? <>
              <section class="srv-paper" data-completeness-summary>
                <div class="srv-paper-head">
                  <b>{paperName.value}</b>
                  <span class="mini-hint">共 {total.value} 题 · 内容完整 {completePercent.value}%</span>
                </div>
                <progress max={Math.max(1, total.value)} value={report.value.contentComplete}
                  aria-label="内容完整比例" style={{ width: '100%', accentColor: 'var(--primary)' }} />
                <div style={grid}>
                  {[
                    ['内容完整', report.value.contentComplete, 'ok'],
                    ['答案就绪', report.value.answerReady, ''],
                    ['可自动判分', report.value.autoGradable, ''],
                    ['缺解析', report.value.analysisMissing, 'warn'],
                    ['缺评分要点', report.value.rubricMissing, 'warn'],
                    ['结构错误', report.value.errors, report.value.errors ? 'bad' : ''],
                  ].map(([label, value, kind]) => (
                    <div class="srv-q" key={String(label)} style={{ padding: '8px 10px', gap: '2px' }}>
                      <span class="mini-hint">{label}</span>
                      <b class={kind === 'bad' ? 'import-tag warn' : kind === 'warn' ? 'import-tag warn' : ''}
                        style={{ fontSize: '18px' }}>{Number(value)}</b>
                    </div>
                  ))}
                </div>
                <div class="mini-hint">
                  错误 {report.value.errors} 条 · 警告 {report.value.warnings} 条
                  {` · 分值异常 ${report.value.items.filter((item) => !item.scoreValid).length} 题`}
                </div>
              </section>

              <div class="srv-actions" role="group" aria-label="完整度筛选">
                {COMPLETENESS_FILTERS.map((entry) => (
                  <button type="button"
                    class={filter.value === entry.value ? 'primary sm' : 'ghost sm'}
                    aria-pressed={filter.value === entry.value}
                    data-filter={entry.value}
                    onClick={() => { filter.value = entry.value }}>
                    {entry.label}（{filterCount(report.value, entry.value)}）
                  </button>
                ))}
                <span class="mini-hint">当前 {visibleItems.value.length} 题</span>
              </div>

              <BatchControls />

              <div class="srv-questions" style={{ maxHeight: '52vh' }}>
                {visibleItems.value.map((item) => {
                  const question = questionByGid.value.get(item.questionGid)
                  const editing = editingGid.value === item.questionGid
                  const saving = savingGid.value === item.questionGid
                  const issues = editing && saveIssues.value.length ? saveIssues.value : item.issues
                  return (
                    <article class={['srv-q', !item.contentComplete && 'has-error']}
                      key={item.questionGid} data-completeness-item={item.questionGid}>
                      <div class="srv-q-head" style={{ flexWrap: 'wrap' }}>
                        <input type="checkbox" aria-label={`选择第 ${item.position + 1} 题用于批量设置`}
                          checked={selectedGids.value.has(item.questionGid)}
                          onChange={(e) => toggleSelected(item.questionGid, (e.target as HTMLInputElement).checked)} />
                        <span class="srv-q-no">第 {item.position + 1} 题</span>
                        <span class="srv-q-type">{TYPE_LABELS[item.type] || item.type || '未设题型'}</span>
                        {!item.answerReady ? <span class="import-tag warn">缺答案</span> : null}
                        {item.analysisMissing ? <span class="import-tag warn">缺解析</span> : null}
                        {item.rubricMissing ? <span class="import-tag warn">缺评分要点</span> : null}
                        {!item.scoreValid ? <span class="import-tag warn">分值异常</span> : null}
                        {item.scoreManual ? <span class="import-tag" title="批量改分默认保护">分值单独设置</span> : null}
                        {item.typeManual ? <span class="import-tag" title="批量改题型默认保护">题型单独设置</span> : null}
                        <span style={{ marginLeft: 'auto', ...flex }}>
                          <button type="button" class="ghost sm" data-action={`locate-${item.questionGid}`}
                            onClick={() => locate(item)}>
                            {locatedGid.value === item.questionGid ? '已发送定位' : '定位题目'}
                          </button>
                          <button type="button" class="ghost sm" data-action={`edit-${item.questionGid}`}
                            disabled={batchSaving.value || !!savingGid.value || !!conflictGid.value}
                            onClick={() => startEdit(item)}>
                            {editing ? '收起' : '编辑答案 / 解析'}
                          </button>
                        </span>
                      </div>
                      <div class="srv-stem" style={{ display: '-webkit-box', WebkitLineClamp: 2, WebkitBoxOrient: 'vertical', overflow: 'hidden' }}>
                        {question?.stem || question?.material || `题目 ${item.questionGid}`}
                      </div>
                      {issues.length
                        ? <div class="import-issues" style={{ maxHeight: 'none' }} role="status">
                          {issues.map((issue, index) => (
                            <div class={['import-issue-line', issue.severity === 'error' ? 'error' : 'warning']}
                              key={`${issue.code ?? issue.field ?? index}`}>
                              <b>{issueSeverity(issue)}</b>
                              {issue.field ? <span>[{completenessFieldLabel(issue.field)}]</span> : null}
                              <span>{issue.message || issue.code || '需要检查'}</span>
                            </div>
                          ))}
                        </div>
                        : <div class="mini-hint">这一题没有完整度提示。</div>}

                      {editing
                        ? <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: '10px' }}>
                          <label class="spec-field">
                            <span>标准答案（可为空，但空答案不能自动判分）</span>
                            <textarea class="field" rows={3} data-field="answer" value={draft.answer}
                              onInput={(e) => { draft.answer = (e.target as HTMLTextAreaElement).value }} />
                          </label>
                          <label class="spec-field">
                            <span>分值（0–10000）</span>
                            <input class="field" type="number" min="0" max="10000" step="0.5" data-field="score"
                              value={draft.score}
                              onInput={(e) => { draft.score = (e.target as HTMLInputElement).value }} />
                          </label>
                          <div class="spec-field" style={{ gridColumn: '1 / -1' }}>
                            <span>解析</span>
                            <QTextField
                              modelValue={draft.analysis}
                              profile="block"
                              rows={4}
                              ariaLabel="解析"
                              dataField="analysis"
                              onUpdate:modelValue={(value: string) => { draft.analysis = value }}
                            />
                          </div>
                          <label class="spec-field" style={{ gridColumn: '1 / -1' }}>
                            <span>评分要点（主观题）</span>
                            <textarea class="field" rows={3} data-field="keywords" value={draft.keywords}
                              onInput={(e) => { draft.keywords = (e.target as HTMLTextAreaElement).value }} />
                          </label>
                          <div class="srv-actions" style={{ gridColumn: '1 / -1' }}>
                            <button type="button" class="primary" data-action={`save-${item.questionGid}`}
                              disabled={saving || !!conflictGid.value}
                              onClick={() => void save(item)}>
                              {saving ? '保存中…' : '保存本题'}
                            </button>
                            <button type="button" class="ghost" disabled={saving}
                              onClick={() => { editingGid.value = ''; saveIssues.value = [] }}>取消</button>
                            <span class="mini-hint">保存会提交原题完整载荷和 baseRev={question?.rev ?? '?'}；不会改动题干、选项或评分规格。</span>
                          </div>
                        </div>
                        : null}
                    </article>
                  )
                })}
                {!visibleItems.value.length
                  ? <div class="srv-empty">当前筛选下没有题目。可切换到「全部」查看其他完整度状态。</div>
                  : null}
              </div>
              <p class="mini-hint">批量操作只统一设置分值或题型，不会覆盖答案、解析、评分要点或题干；这些字段仍需逐题校对。</p>
            </>
            : !loading.value
              ? <div class="srv-empty">选择试卷或输入 paperGid 后读取完整度。</div>
              : null}
        </div>
      )
    }
  },
})
