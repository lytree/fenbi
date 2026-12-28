import {webState} from '../../shared/api/web-state'
import { computed, defineComponent, nextTick, onBeforeUnmount, onMounted, reactive, ref, toRaw, watch } from 'vue'
import AnnotationCanvas from './annotation-canvas'
import TeachingAids from './TeachingAids'
import LectureStageIcon, { StageAction, type StageIconName } from './LectureStageIcon'
import DesktopLectureButton from '../../components/editor/DesktopLectureButton'
import { LectureQuickTools, LecturePageOverview, LECTURE_DOCKS, readLectureDock, saveLectureDock, type LectureDock } from './LectureQuickTools'
import BoardRegionSelector, { type BoardRegion } from './BoardRegionSelector'
import { downloadQuestionPng, mapQuestionRegion, visibleQuestionArea, type QuestionCaptureArea } from './question-export'
import { downloadWhiteboardPng } from './whiteboard-export'
import { verifiedHistorySnapshot } from './history-snapshot'
import {
  conflictDetails, errorMessage, isConflict, loadAnnotation, loadAnnotationContext,
  loadAnnotationPaper, loadAnnotationRecord, loadAnnotationScript, saveAnnotation,
  type AnnotationContext, type AnnotationQuestion, type AnnotationRecordDetail,
} from './annotation-api'
import {
  ANNOTATION_COLORS, ANNOTATION_LIMITS, cloneDoc, createId, docJson, emptyDoc,
  fallbackFingerprint, parseAnnotationDoc, scopeKey, strokeNearPoint, paperWhiteboardScope, recordWhiteboardScope, WHITEBOARD_HEIGHT, WHITEBOARD_PAGES, boardBackground, type BoardBackground,
  type AnnotationDoc, type AnnotationPoint, type AnnotationScope, type AnnotationTextNote,
  type AnnotationTool,
} from './annotation-model'
import { readAnnotationQuery, updateAnnotationQuery } from './annotation-route'
import { askConfirm, TYPE_LABEL } from '../editor/paper-store'
import type { LessonStep } from '../lesson/lesson'
import { defaultLessonSteps, visibleSteps } from '../lesson/lesson'
import { renderMaterial, renderStem, plain } from '../../shared/render/markdown'
import { answerText, optionListHtml } from '../../shared/render/qview'
import { loadServerSession } from '../../shared/api/server-api'
import './annotation-workbench.scss'

type ViewMode = 'question' | 'answer' | 'analysis'
type SaveStatus = 'loading' | 'ready' | 'unsaved' | 'saving' | 'saved' | 'error' | 'conflict'
type WorkbenchQuestion = AnnotationQuestion & { keywords?: string; snapshotFingerprint?: string; historyVerified?: boolean; historyLegacy?: boolean; historyAnswer?: string; historyScore?: string }

interface PageState {
  scope: AnnotationScope
  doc: AnnotationDoc
  rev: number
  status: SaveStatus
  message: string
  loaded: boolean
  saving: boolean
  dirty: boolean
  conflictServer: unknown
  history: AnnotationDoc[]
  redo: AnnotationDoc[]
  timer?: number
  retryTimer?: number
  savedJson?: string
}

interface ScriptState {
  status: 'loading' | 'ready' | 'error'
  steps: LessonStep[]
  message?: string
}

const TOOL_LABELS: Record<AnnotationTool, string> = {
  browse: '浏览',
  select: '选择',
  pen: '画笔',
  highlighter: '荧光',
  eraser: '橡皮',
  line: '直线',
  arrow: '箭头',
  rectangle: '矩形',
  ellipse: '椭圆',
  triangle: '三角形',
  diamond: '菱形',
  text: '文字',
}

const VIEW_LABELS: Record<ViewMode, string> = {
  question: '题干与选项',
  answer: '参考答案',
  analysis: '解析',
}

function normalizeOptions(options: WorkbenchQuestion['options']): { key: string; text: string }[] {
  return (options ?? []).map((raw, index) => {
    if (typeof raw === 'string') return { key: String.fromCharCode(65 + index), text: raw }
    return {
      key: raw.key ?? raw.k ?? String.fromCharCode(65 + index),
      text: raw.text ?? raw.t ?? '',
    }
  })
}

function questionFromRecord(answer: AnnotationRecordDetail['answers'][number], fingerprint: string|null): WorkbenchQuestion {
  const verified=!!fingerprint
  return {
    gid: answer.questionGid, paperGid: '', position: answer.position,
    type: verified?answer.type:"",
    stem: verified?answer.stem:"历史题面快照缺失或校验失败，本页不读取当前题库内容。",
    material: verified?answer.material:"",
    options: verified?answer.options:[],
    answer: verified?answer.answer:"",
    analysis: verified?answer.analysis:"",
    knowledge: verified?answer.knowledge:"",
    keywords: verified?answer.keywords:"",
    snapshotFingerprint: fingerprint||undefined,
    score: answer.full, historyVerified: verified, historyLegacy: verified&&fingerprint!==answer.snapshotFingerprint,
    historyAnswer: answer.userAnswer || "未作答",
    historyScore: answer.pendingReview || answer.reviewStatus==="pending" ? "待人工批改" : answer.pending ? "待确认" : (answer.earned??0)+" / "+(answer.full??0)+" 分",
  }
}
/**
 * Server 管理端独立讲解工作台。与 /client 学习入口完全分开：
 * 所有数据来自 /v1/editor 或既有管理读取 API，批注只保存在当前账号下。
 */
export default defineComponent({
  name: 'AnnotationWorkbench',
  setup() {
    const route = readAnnotationQuery()!
    const session = loadServerSession()
    const accountKey = session?.identifier || 'account'
    const accountMatches = () => {
      const now = loadServerSession()
      return !!session && !!now && now.baseUrl === session.baseUrl && now.identifier === session.identifier
    }
    const loading = ref(true)
    const loadError = ref('')
    const questions = ref<WorkbenchQuestion[]>([])
    const catalogSummaries = computed(() => questions.value.map(item => plain(item.stem, 160) || '题干为空'))
    const record = ref<AnnotationRecordDetail | null>(null)
    const context = ref<AnnotationContext | null>(null)
    const paperName = ref('')
    const qIndex = ref(0)
    const stepIndex = ref(-1)
    const sequence = ref<'questions' | 'lesson'>('questions')
    const view = ref<ViewMode>('question')
    const catalogOpen = ref(false)
    const pagesOpen = ref(false)
    const menuOpen = ref(false)
    const aidsRequest = ref(0)
    const aidsMenuOpen = ref(false)
    const penSettingsOpen = ref(false)
    const dock = ref<LectureDock>(readLectureDock())
    const focusMode = ref(true)
    const blackout = ref(false)
    const blackoutRestore = ref<HTMLButtonElement | null>(null)
    let beforeBlackout: HTMLElement | null = null
    const whiteboardOpen = ref(false)
    const boardPage = ref(1)
    const boardRegionOpen=ref(false)
    const questionRegion=ref<QuestionCaptureArea|null>(null)
    const questionExportBusy=ref(false)
    const exportStatus=ref('')
    let questionExportController:AbortController|null=null
    let previousTool: AnnotationTool = 'browse'
    const tool = ref<AnnotationTool>('browse')
    const toggleTools = () => {
      tool.value = tool.value === 'browse' ? 'pen' : 'browse'
      textEditor.value = null
    }
    const color = ref<string>(ANNOTATION_COLORS[0])
    const strokeWidth = ref(3)
    const zoom = ref(1)
    const fitMode = ref(true)
    const slideHeight = 563
    const pageHeight = ref(slideHeight)
    const viewport = ref<HTMLElement | null>(null)
    const pageSurface = ref<HTMLElement | null>(null)
    const root = ref<HTMLElement | null>(null)
    const textEditor = ref<{ id?: string; x: number; y: number; text: string } | null>(null)
    const globalMessage = ref('')

    const pages = reactive(new Map<string, PageState>())
    const activePage = ref<PageState | null>(null)
    const scripts = reactive(new Map<string, ScriptState>())
    const lastLessonStep = Number.MAX_SAFE_INTEGER
    let viewportObserver: ResizeObserver | null = null
    let surfaceObserver: ResizeObserver | null = null
    let touchStart: { x: number; y: number; id: number } | null = null

    const currentQuestion = computed(() => questions.value[qIndex.value] ?? null)
    const activeScript = computed(() => scripts.get(currentQuestion.value?.gid ?? '') ?? null)
    const lessonPending = computed(() => sequence.value === 'lesson' && (!activeScript.value || activeScript.value.status === 'loading'))
    const currentSteps = computed<LessonStep[]>(() => {
      if (!currentQuestion.value || currentQuestion.value.historyVerified===false || lessonPending.value) return []
      return activeScript.value?.steps ?? []
    })
    const currentStep = computed(() => sequence.value === 'lesson' ? currentSteps.value[stepIndex.value] ?? null : null)
    const totalQuestions = computed(() => questions.value.length)
    const canPrevPage = computed(() => !lessonPending.value && (qIndex.value > 0 || (sequence.value === 'lesson' && stepIndex.value > 0)))
    const canNextPage = computed(() => !lessonPending.value && (qIndex.value < totalQuestions.value - 1 || (sequence.value === 'lesson' && stepIndex.value < currentSteps.value.length - 1)))
    const statusText = computed(() => {
      const state = activePage.value
      if (!state) return '尚未加载'
      switch (state.status) {
        case 'loading': return '正在读取本页批注…'
        case 'saving': return '正在保存…'
        case 'saved': return '已自动保存'
        case 'unsaved': return '有未同步批注'
        case 'error': return state.message || '保存失败，将自动重试'
        case 'conflict': return '服务器版本已更新，请处理冲突'
        default: return state.dirty ? '等待保存' : '本页无批注'
      }
    })
    const canUndo = computed(() => !!activePage.value?.history.length)
    const canRedo = computed(() => !!activePage.value?.redo.length)
    const progressText = computed(() => {
      if (lessonPending.value) return `第 ${qIndex.value+1}/${totalQuestions.value} 题 · 读取讲稿…`
      if (sequence.value === 'lesson') {
        return `第 ${qIndex.value + 1}/${totalQuestions.value} 题 · 步骤 ${Math.max(0, stepIndex.value + 1)}/${currentSteps.value.length || 1}`
      }
      return `第 ${qIndex.value + 1} / ${totalQuestions.value} 页`
    })

    const fingerprintFor = (q: WorkbenchQuestion): string => {
      if (record.value) {
        return q.snapshotFingerprint || context.value?.snapshotFingerprints[q.gid] ||
          context.value?.itemFingerprints[q.gid] ||
          q.snapshotFingerprint ||
          fallbackFingerprint({ ...q, recordGid: record.value.gid })
      }
      return context.value?.fingerprints[q.gid] || fallbackFingerprint(q)
    }

    const scopeFor = (q: WorkbenchQuestion, step: LessonStep | null, index: number): AnnotationScope => {
      const stepPart = sequence.value === 'lesson' && step ? step.stepId : `page-${view.value}`
      return {
        paperGid: record.value?.paperGid || context.value?.paperGid || q.paperGid || '',
        recordGid: record.value?.gid || '',
        questionGid: q.gid,
        pageKey: `${q.gid}:${stepPart}`,
        lessonStep: sequence.value === 'lesson' ? index : -1,
        contentFingerprint: fingerprintFor(q),
      }
    }

    const questionScope = computed<AnnotationScope | null>(() => {
      const q = currentQuestion.value
      if (!q || q.historyVerified===false || lessonPending.value || (sequence.value==='lesson'&&!currentStep.value)) return null
      return scopeFor(q, currentStep.value, stepIndex.value)
    })

    const whiteboardScope = computed(() => record.value ? recordWhiteboardScope(record.value.paperGid || '',record.value.gid,boardPage.value) : paperWhiteboardScope(context.value?.paperGid || '', boardPage.value))
    const currentScope = computed(() => whiteboardOpen.value ? whiteboardScope.value : questionScope.value)
    const isWhiteboardScope = (scope: AnnotationScope) => !scope.questionGid && (scope.recordGid ? /^record-whiteboard:v1(?::\d+)?$/.test(scope.pageKey) : /^paper-whiteboard:v1(?::\d+)?$/.test(scope.pageKey))
    const surfaceHeight = (scope: AnnotationScope) => isWhiteboardScope(scope) ? WHITEBOARD_HEIGHT : pageHeight.value
    const draftKey = (scope: AnnotationScope) => {
      // 保留旧题页草稿键；试卷白板额外绑定服务器地址，避免同名跨服务器账号串稿。
      const owner = isWhiteboardScope(scope) ? `${session?.baseUrl || ''}|${accountKey}` : accountKey
      return `qbank-annotation-pending:${encodeURIComponent(owner)}:${scopeKey(scope)}`
    }

    const readLocalDraft = (scope: AnnotationScope): { doc: AnnotationDoc; baseRev: number; savedAt: number } | null => {
      try {
        const raw = webState.getItem(draftKey(scope))
        if (!raw) return null
        const value = JSON.parse(raw) as { doc?: unknown; baseRev?: number; savedAt?: number }
        return {
          doc: parseAnnotationDoc(value.doc),
          baseRev: Number.isInteger(value.baseRev) ? Number(value.baseRev) : 0,
          savedAt: Number(value.savedAt) || 0,
        }
      } catch {
        return null
      }
    }

    const writeLocalDraft = (state: PageState): boolean => {
      try {
        webState.setItem(draftKey(state.scope), JSON.stringify({
          doc: state.doc,
          baseRev: state.rev,
          savedAt: Date.now(),
          dirty: state.dirty,
        }))
        return true
      } catch {
        globalMessage.value = '浏览器本机副本空间不足；请立即手动保存，不要关闭页面。'
        return false
      }
    }

    const clearLocalDraft = (state: PageState) => {
      try { webState.removeItem(draftKey(state.scope)) } catch { /* ignore */ }
    }

    const newPageState = (scope: AnnotationScope, rev = 0, doc = emptyDoc(surfaceHeight(scope))): PageState => ({
      scope,
      doc,
      rev,
      status: 'loading',
      message: '',
      loaded: false,
      saving: false,
      dirty: false,
      conflictServer: null,
      history: [],
      redo: [],
    })

    const stopTimers = (state: PageState) => {
      if (state.timer !== undefined) window.clearTimeout(state.timer)
      if (state.retryTimer !== undefined) window.clearTimeout(state.retryTimer)
      state.timer = undefined
      state.retryTimer = undefined
    }

    const scheduleSave = (state: PageState, delay: number = ANNOTATION_LIMITS.autoSaveMs) => {
      if (state.status === 'conflict' || state.status === 'loading') return
      if (state.timer !== undefined) window.clearTimeout(state.timer)
      state.timer = window.setTimeout(() => {
        state.timer = undefined
        void savePage(state)
      }, delay)
    }

    const scheduleRetry = (state: PageState) => {
      if (state.retryTimer !== undefined || state.status === 'conflict') return
      state.retryTimer = window.setTimeout(() => {
        state.retryTimer = undefined
        void savePage(state)
      }, ANNOTATION_LIMITS.retryMs)
    }

    const savePage = async (state: PageState, options: { overwrite?: boolean; manual?: boolean } = {}) => {
      if (!state.loaded || state.saving || state.status === 'conflict' || !state.dirty) return
      if (!accountMatches()) {
        state.status = 'error'
        state.message = '当前账号已变化；请重新登录原账号恢复本机副本。'
        writeLocalDraft(state)
        return
      }
      if (state.retryTimer !== undefined) {
        window.clearTimeout(state.retryTimer)
        state.retryTimer = undefined
      }
      const json = docJson(state.doc)
      if (json.length > ANNOTATION_LIMITS.requestBytes * 0.9) {
        state.status = 'error'
        state.message = '批注接近 1MB 上限，请拆分或删除部分笔迹'
        return
      }
      state.saving = true
      state.status = 'saving'
      state.message = ''
      const baseRev = state.rev
      try {
        const result = await saveAnnotation(state.scope, state.doc, baseRev, { overwrite: options.overwrite })
        state.rev = result.rev
        state.saving = false
        state.conflictServer = null
        state.savedJson = json
        if (docJson(state.doc) === json) {
          state.dirty = false
          state.status = 'saved'
          clearLocalDraft(state)
        } else {
          // 请求期间又有新笔画：rev 已推进，保留本机新版本并继续下一轮，不能用旧 rev 再 PUT。
          state.dirty = true
          state.status = 'unsaved'
          writeLocalDraft(state)
          scheduleSave(state, 300)
        }
      } catch (error) {
        state.saving = false
        if (isConflict(error)) {
          const details = conflictDetails(error)
          state.status = 'conflict'
          state.dirty = true
          state.conflictServer = details?.server ?? details?.annotation ?? null
          if (details?.currentRev !== undefined) state.rev = baseRev
          state.message = '其他标签页已保存不同内容；请选择保留本地、采用服务器或备份本地副本。'
          writeLocalDraft(state)
          return
        }
        state.status = 'error'
        state.message = errorMessage(error)
        state.dirty = true
        writeLocalDraft(state)
        scheduleRetry(state)
        if (options.manual) globalMessage.value = `保存失败：${state.message}`
      }
    }

    const saveActiveNow = () => {
      const state = activePage.value
      if (!state) return
      if (state.status === 'conflict') {
        globalMessage.value = '请先处理保存冲突'
        return
      }
      if (state.timer !== undefined) {
        window.clearTimeout(state.timer)
        state.timer = undefined
      }
      void savePage(state, { manual: true })
    }

    const loadPage = async (scope: AnnotationScope, activate = true) => {
      const key = scopeKey(scope)
      const existing = pages.get(key)
      if (existing) {
        if (activate) activePage.value = existing
        if (existing.dirty && existing.status === 'ready') scheduleSave(existing)
        return
      }
      // 所有异步加载/保存都直接修改 state，因此它本身必须是响应式代理；
      // 只把 raw 对象放进 reactive Map/ref 不会让后续 state.status 变化触发渲染。
      const state = reactive(newPageState(scope))
      pages.set(key, state)
      if (activate) activePage.value = state
      const local = readLocalDraft(scope)
      try {
        if (!accountMatches()) throw new Error('当前账号已变化，请重新打开工作台')
        const result = await loadAnnotation(scope)
        // 快速切页或打开白板期间原页仍需完成加载，只拒绝已被替换的请求状态。
        if (toRaw(pages.get(key)) !== toRaw(state)) return
        const serverDoc = result.annotation?.payload ? parseAnnotationDoc(result.annotation.payload) : emptyDoc(surfaceHeight(scope))
        const serverRev = result.rev ?? result.annotation?.rev ?? 0
        state.rev = serverRev
        state.loaded = true
        if (local && docJson(local.doc) !== docJson(serverDoc)) {
          state.doc = local.doc
          state.dirty = true
          if (local.baseRev === serverRev) {
            state.status = 'unsaved'
            writeLocalDraft(state)
            scheduleSave(state, 300)
          } else {
            state.status = 'conflict'
            state.conflictServer = result.annotation
            state.message = '本机有未同步副本，且服务器版本已经变化。'
          }
        } else {
          state.doc = serverDoc
          state.status = 'ready'
          if (local) clearLocalDraft(state)
        }
        state.savedJson = docJson(serverDoc)
      } catch (error) {
        if (toRaw(pages.get(key)) !== toRaw(state)) return
        state.loaded = true
        state.status = 'error'
        state.message = errorMessage(error)
        if (local) {
          state.doc = local.doc
          state.rev = local.baseRev
          state.dirty = true
          state.status = 'unsaved'
          scheduleRetry(state)
        }
        // 没有服务器副本也没有本机草稿时保持只读错误态，绝不能把读取失败当成空白页覆盖。
      }
    }

    const ensureActivePage = () => {
      const scope = currentScope.value
      if (!scope) { activePage.value=null; return }
      void loadPage(scope)
      // 白板展开时仍读取卷内题页，但题页只读，由白板独占画笔。
      const question = questionScope.value
      if (whiteboardOpen.value && question) void loadPage(question, false)
    }

    const toggleWhiteboard = () => {
      if (!whiteboardScope.value) return
      const state = activePage.value
      if (state?.dirty) writeLocalDraft(state)
      textEditor.value = null
      if (!whiteboardOpen.value) {
        previousTool = tool.value
        whiteboardOpen.value = true
        tool.value = 'pen'
      } else {
        whiteboardOpen.value = false
        tool.value = previousTool
      }
      ensureActivePage()
    }

    const switchBoardPage = (page: number) => {
      if (!whiteboardOpen.value || !Number.isInteger(page) || page < 1 || page > WHITEBOARD_PAGES || page === boardPage.value) return
      const state = activePage.value
      if (state?.dirty) { writeLocalDraft(state); void savePage(state) }
      textEditor.value = null
      boardPage.value = page
      ensureActivePage()
    }

    const rememberHistory = (state: PageState) => {
      try {
        state.history.push(cloneDoc(state.doc))
        if (state.history.length > ANNOTATION_LIMITS.history) state.history.shift()
        state.redo = []
      } catch {
        // 极端大页的历史快照失败时不影响当前书写；撤销只保留更早的可用快照。
      }
    }

    const markChanged = (final?: boolean | Event) => {
      const state = activePage.value
      if (!state || !state.loaded || state.status === 'conflict' ||
        (state.status === 'error' && !state.dirty)) return
      // Canvas 明确传 false=移动/起笔、true=抬笔或离散编辑；原生 Event 不视为完成。
      const isFinal = final === true
      state.dirty = true
      state.status = 'unsaved'
      if (isFinal || state.timer === undefined) {
        writeLocalDraft(state)
        scheduleSave(state)
      }
    }

    const beforeEdit = () => {
      const state = activePage.value
      if (state) {
        rememberHistory(state)
        state.doc.canvas.height = surfaceHeight(state.scope)
      }
    }

    const eraseAt = (point: AnnotationPoint) => {
      const state = activePage.value
      if (!state) return
      const before = state.doc.strokes.length
      state.doc.strokes = state.doc.strokes.filter(stroke =>
        !strokeNearPoint(stroke, point, surfaceHeight(state.scope), 22 + stroke.width * 2))
      if (state.doc.strokes.length !== before) markChanged(false)
    }

    const undo = () => {
      const state = activePage.value
      if (!state?.history.length || state.status === 'conflict') return
      state.redo.push(cloneDoc(state.doc))
      state.doc = state.history.pop()!
      markChanged(true)
    }

    const redo = () => {
      const state = activePage.value
      if (!state?.redo.length || state.status === 'conflict') return
      state.history.push(cloneDoc(state.doc))
      state.doc = state.redo.pop()!
      markChanged(true)
    }

    const clearPage = async () => {
      const state = activePage.value
      if (!state || state.status === 'conflict') return
      const board = isWhiteboardScope(state.scope)
      const ok = await askConfirm(
        board ? '清空当前板书页？' : '清空当前页？',
        board ? '清空当前板书页的笔迹与文字，不影响其他板书或题页批注。此操作可撤销，清空后自动保存。' : '确定清空当前页的全部笔迹和文字吗？此操作可撤销，清空后会自动保存。',
        '清空',
      )
      if (!ok || toRaw(activePage.value) !== toRaw(state)) return
      rememberHistory(state)
      const background = boardBackground(state.doc)
      state.doc = emptyDoc(surfaceHeight(state.scope))
      if (board) state.doc.boardBackground = background
      markChanged(true)
    }

    const setBoardBackground = (background: BoardBackground) => {
      const state = activePage.value
      if (!state?.loaded || !isWhiteboardScope(state.scope) || state.status === 'conflict' || (state.status === 'error' && !state.dirty)) return
      if (boardBackground(state.doc) === background) return
      beforeEdit()
      state.doc.boardBackground = background
      markChanged(true)
    }

    const cancelQuestionCapture = () => {
      questionRegion.value=null
      questionExportController?.abort()
    }
    const beginCapture=()=>{
      if(questionExportBusy.value)return
      if(lessonPending.value&&!whiteboardOpen.value){globalMessage.value='题面尚未加载完成';return}
      textEditor.value=null;menuOpen.value=false;penSettingsOpen.value=false;globalMessage.value=""
      if(whiteboardOpen.value){if(activePage.value?.loaded)boardRegionOpen.value=true;return}
      const page=pageSurface.value,box=viewport.value
      if(!page||!box||page.querySelector('.awb-page-loading')){globalMessage.value='题面尚未加载完成';return}
      const area=visibleQuestionArea(page,box)
      if(!area){globalMessage.value='没有可见的题面区域，请先调整缩放';return}
      questionRegion.value=area
    }
    const exportQuestion=async(region?:BoardRegion)=>{
      if(questionExportBusy.value)return
      const page=pageSurface.value
      if(!page||page.querySelector('.awb-page-loading')){globalMessage.value='题面尚未加载完成';return}
      const controller=new AbortController()
      questionExportController=controller;questionExportBusy.value=true;exportStatus.value='正在生成题面 PNG';questionRegion.value=null;textEditor.value=null;menuOpen.value=false;globalMessage.value=""
      const filename=(paperName.value||'试卷')+' - 第'+(qIndex.value+1)+'题'+(region?' - 选区':'')
      let timedOut=false
      const timeout=window.setTimeout(()=>{timedOut=true;controller.abort()},45_000)
      try{
        await nextTick()
        if(!controller.signal.aborted)await downloadQuestionPng(page,filename,region,controller.signal)
        if(!controller.signal.aborted)globalMessage.value='题面 PNG 已导出'
      }catch(error){if(timedOut)globalMessage.value='题面截图超时，请缩小截图范围或逐步讲稿导出';else if(!controller.signal.aborted)globalMessage.value=errorMessage(error)}
      finally{window.clearTimeout(timeout);if(questionExportController===controller){questionExportController=null;questionExportBusy.value=false}}
    }
    const exportPpt=async(mode:'current'|'paper'|'teacher')=>{
      if(questionExportBusy.value||lessonPending.value||!root.value||!pageSurface.value)return
      if(mode!=='current'&&record.value){globalMessage.value='历史快照仅支持导出当前可见页';return}
      const controller=new AbortController(),page=pageSurface.value,host=root.value
      questionExportController=controller;questionExportBusy.value=true;exportStatus.value='正在准备 PPT';questionRegion.value=null;textEditor.value=null;menuOpen.value=false;globalMessage.value=''
      const title=paperName.value||'试卷'
      try{
        await nextTick()
        const ppt=await import('./ppt-export')
        if(mode==='current')await ppt.exportCurrentPpt(page,title+' - 第'+(qIndex.value+1)+'题',controller.signal)
        else await ppt.exportPaperPpt(host,questions.value,title+(mode==='teacher'?' - 教师讲解':' - 题面'),mode==='teacher',controller.signal,(n,total)=>{exportStatus.value='正在生成 PPT · '+n+'/'+total+' 题'})
        if(!controller.signal.aborted)globalMessage.value='PPTX 已导出'
      }catch(error){if(!controller.signal.aborted)globalMessage.value=errorMessage(error)}
      finally{if(questionExportController===controller){questionExportController=null;questionExportBusy.value=false}}
    }
    const exportCurrent=()=>{
      if(lessonPending.value&&!whiteboardOpen.value){globalMessage.value='题面尚未加载完成';return}
      if(whiteboardOpen.value)void exportBoard();else void exportQuestion()
    }
    const exportBoard = async (region?: BoardRegion) => {
      const state = activePage.value
      const canvas = root.value?.querySelector<HTMLCanvasElement>('.awb-whiteboard canvas')
      if (!state?.loaded || !canvas || !isWhiteboardScope(state.scope)) return
      try { await downloadWhiteboardPng(canvas, state.doc, (paperName.value || '试卷') + ' - 白板' + boardPage.value + (region?' - 选区':''),region) }
      catch (error) { globalMessage.value = errorMessage(error) }
    }

    const saveLocalBackup = (name: string, doc: unknown) => {
      const blob = new Blob([JSON.stringify(doc, null, 2)], { type: 'application/json' })
      const url = URL.createObjectURL(blob)
      const link = document.createElement('a')
      link.href = url
      link.download = `annotation-${name}-${new Date().toISOString().replace(/[:.]/g, '-')}.json`
      link.click()
      window.setTimeout(() => URL.revokeObjectURL(url), 1000)
    }

    const useServerCopy = () => {
      const state = activePage.value
      const server = state?.conflictServer as { payload?: unknown; rev?: number } | null
      if (!state || !server?.payload) return
      try {
        state.doc = parseAnnotationDoc(server.payload)
        state.rev = server.rev ?? state.rev
        state.dirty = false
        state.status = 'saved'
        state.conflictServer = null
        state.history = []
        state.redo = []
        clearLocalDraft(state)
        globalMessage.value = '已采用服务器版本'
      } catch {
        globalMessage.value = '服务器版本格式不受支持，仍可先下载本机备份。'
      }
    }

    const overwriteWithLocal = () => {
      const state = activePage.value
      if (!state) return
      const server = state.conflictServer as { rev?: number; currentRev?: number } | null
      const latest = server?.rev ?? (conflictDetails(null) as never)
      void latest
      // conflictServer 是完整 annotation；409 details.currentRev 另存在 message 中不可靠，
      // 因此优先用服务端 DTO rev，缺失时先重新读取，避免拿旧 rev 再次冲突。
      if (typeof server?.rev === 'number') state.rev = server.rev
      state.status = 'unsaved'
      state.dirty = true
      void savePage(state, { overwrite: true, manual: true })
    }

    const retryLoad = () => {
      const scope = currentScope.value
      if (!scope) return
      const key = scopeKey(scope)
      const state = pages.get(key)
      if (state) {
        stopTimers(state)
        pages.delete(key)
      }
      void loadPage(scope)
    }

    // Resolve against the actual visible steps, never against a guessed default length.
    const settleLessonStep = (q: WorkbenchQuestion, state: ScriptState) => {
      if (currentQuestion.value?.gid !== q.gid || sequence.value !== 'lesson' || state.status === 'loading') return
      if (stepIndex.value === lastLessonStep) stepIndex.value = state.steps.length - 1
      if (stepIndex.value < 0 || stepIndex.value >= state.steps.length) {
        sequence.value = 'questions'
        stepIndex.value = -1
        view.value = 'question'
        globalMessage.value = state.steps.length ? '请求的讲稿步骤不存在，已保留整题模式。' : '没有可见讲稿步骤，已保留整题模式。'
      }
    }

    const ensureScript = async (q: WorkbenchQuestion) => {
      const old = scripts.get(q.gid)
      if (old) { settleLessonStep(q, old); return }
      const state = reactive<ScriptState>({ status: 'loading', steps: [] })
      scripts.set(q.gid, state)
      try {
        if (record.value) {
          state.steps = q.historyVerified===false?[]:defaultLessonSteps(q)
          state.status = 'ready'
        } else {
          const result = await loadAnnotationScript(q.gid)
          const fingerprint=context.value?.fingerprints?.[q.gid]
          if(result.script&&(!fingerprint||result.script.contentVersion!==fingerprint||result.currentContentVersion!==fingerprint||result.invalidOptionRefs?.length)){
            state.steps=defaultLessonSteps(q);state.status='error';state.message='保存的讲稿已失效，使用当前题目的默认步骤'
          }else {
            state.steps=result.script?visibleSteps(result.script):defaultLessonSteps(q)
            state.status='ready'
          }
        }
      } catch (error) {
        state.steps = defaultLessonSteps(q)
        state.status = 'error'
        state.message = errorMessage(error)
      }
      settleLessonStep(q, state)
    }

    const selectQuestion = (index: number, step = 0) => {
      if (index < 0 || index >= questions.value.length) return
      qIndex.value = index
      // As on WPF, a new question opens its stem, not the preceding answer/analysis tab.
      view.value = 'question'
      stepIndex.value = sequence.value === 'lesson' ? step : -1
      textEditor.value = null
      if (sequence.value === 'lesson') void ensureScript(questions.value[index])
      updateQuery()
    }

    const next = () => {
      if (!currentQuestion.value || !canNextPage.value) return
      if (sequence.value === 'lesson' && currentStep.value && stepIndex.value < currentSteps.value.length - 1) {
        stepIndex.value += 1
        textEditor.value = null
        updateQuery()
        return
      }
      if (qIndex.value < questions.value.length - 1) selectQuestion(qIndex.value + 1)
    }

    const prev = () => {
      if (!currentQuestion.value || !canPrevPage.value) return
      if (sequence.value === 'lesson' && stepIndex.value > 0) {
        stepIndex.value -= 1
        textEditor.value = null
        updateQuery()
        return
      }
      if (qIndex.value > 0) selectQuestion(qIndex.value - 1, sequence.value === 'lesson' ? lastLessonStep : 0)
    }

    const jumpStep = (index: number) => {
      if (lessonPending.value || index < 0 || index >= currentSteps.value.length) return
      stepIndex.value = index
      textEditor.value = null
      updateQuery()
    }

    const setSequence = (mode: 'questions' | 'lesson') => {
      sequence.value = mode
      if (mode === 'lesson') {
        view.value='question'
        stepIndex.value = 0
        if (currentQuestion.value) void ensureScript(currentQuestion.value)
      } else {
        view.value = 'question'
        stepIndex.value = -1
      }
      textEditor.value = null
      updateQuery()
    }

    const setView = (nextView: ViewMode) => {
      sequence.value='questions';stepIndex.value=-1
      view.value = nextView
      textEditor.value = null;updateQuery()
    }

    const updateQuery = () => {
      const q = currentQuestion.value
      if (!q || lessonPending.value) return
      updateAnnotationQuery({
        paperGid: context.value?.paperGid || q.paperGid,
        recordGid: record.value?.gid,
        questionGid: q.gid,
        step: sequence.value === 'lesson' ? stepIndex.value : -1,
      })
    }

    const openTextEditor = (point: AnnotationPoint, note?: AnnotationTextNote) => {
      if (!activePage.value || activePage.value.status === 'conflict') return
      textEditor.value = {
        id: note?.id,
        x: note?.x ?? point[0],
        y: note?.y ?? point[1],
        text: note?.text ?? '',
      }
    }

    const saveText = () => {
      const state = activePage.value
      const editor = textEditor.value
      if (!state || !editor) return
      const text = editor.text.trim()
      if (!text) return
      if (text.length > ANNOTATION_LIMITS.textCharsPerNote) {
        globalMessage.value = `单条文字不能超过 ${ANNOTATION_LIMITS.textCharsPerNote} 字`
        return
      }
      beforeEdit()
      const existing = state.doc.textNotes.find(note => note.id === editor.id)
      if (existing) {
        existing.text = text
      } else {
        if (state.doc.textNotes.length >= ANNOTATION_LIMITS.textNotes) {
          globalMessage.value = `每页最多 ${ANNOTATION_LIMITS.textNotes} 条文字`
          return
        }
        state.doc.textNotes.push({
          id: createId('text'), x: editor.x, y: editor.y, text, color: color.value, fontSize: 22,
        })
      }
      textEditor.value = null
      markChanged(true)
    }

    const deleteText = () => {
      const state = activePage.value
      const editor = textEditor.value
      if (!state || !editor?.id) {
        textEditor.value = null
        return
      }
      beforeEdit()
      state.doc.textNotes = state.doc.textNotes.filter(note => note.id !== editor.id)
      textEditor.value = null
      markChanged(true)
    }

    const fitSlide = () => {
      const box = viewport.value
      if (!box?.clientWidth || !box.clientHeight) return
      // 长材料按一屏宽度展示，保留纵向滚动，避免整题被缩成小字。
      zoom.value = Math.max(0.1, Math.min((box.clientWidth - 32) / 1000,
        (box.clientHeight - 32) / Math.min(pageHeight.value, 760)))
      fitMode.value = true
    }

    const jumpToContent = (selector: string) => {
      const target = pageSurface.value?.querySelector<HTMLElement>(selector)
      const box = viewport.value
      if (!target || !box) return
      box.scrollTop += target.getBoundingClientRect().top - box.getBoundingClientRect().top - 16
    }

    const changeZoom = (delta: number) => {
      fitMode.value = false
      zoom.value = Math.min(3, Math.max(0.3, Math.round((zoom.value + delta) * 100) / 100))
    }

    const actualSize = () => {
      fitMode.value = false
      zoom.value = 1
    }

    const toggleFullscreen = async () => {
      try {
        if (document.fullscreenElement) await document.exitFullscreen()
        else await root.value?.requestFullscreen()
      } catch {
        focusMode.value = !focusMode.value
      }
    }

    const toggleBlackout = async () => {
      if (blackout.value) {
        blackout.value = false
        await nextTick()
        if (beforeBlackout?.isConnected && !beforeBlackout.closest('[inert]')) beforeBlackout.focus()
        else root.value?.querySelector<HTMLButtonElement>('.awb-blackout-trigger')?.focus()
        beforeBlackout = null
        return
      }
      if (!currentQuestion.value || loading.value || loadError.value) return
      beforeBlackout = document.activeElement instanceof HTMLElement ? document.activeElement : null
      touchStart = null
      boardRegionOpen.value = false
      cancelQuestionCapture()
      menuOpen.value = false
      blackout.value = true
      await nextTick()
      blackoutRestore.value?.focus()
    }

    const onKeydown = (event: KeyboardEvent) => {
      // Pause is display-only, not a change to the selected question, timer, or ink.
      const plainKey = !event.altKey && !event.ctrlKey && !event.metaKey && !event.shiftKey
      if (blackout.value) {
        if (plainKey && (event.key === 'F8' || event.key === 'Escape')) {
          event.preventDefault()
          if (!event.repeat) void toggleBlackout()
        } else if (event.key !== 'Tab' && event.key !== 'Enter' && event.key !== ' ') {
          event.preventDefault()
        }
        return
      }
      if (plainKey && event.key === 'F8' && !event.defaultPrevented) {
        const target = event.target instanceof HTMLElement ? event.target : null
        if (target?.closest('input, textarea, select, [contenteditable="true"]')) return
        event.preventDefault()
        if (!event.repeat) void toggleBlackout()
        return
      }
      if(boardRegionOpen.value||questionRegion.value){if(event.key==='Escape'){event.preventDefault();boardRegionOpen.value=false;questionRegion.value=null}return}
      if (event.defaultPrevented || event.altKey) return
      if (pagesOpen.value) { if (event.key === 'Escape') { event.preventDefault(); pagesOpen.value = false }; return }
      if (menuOpen.value && event.key === 'Escape') { event.preventDefault(); menuOpen.value = false; return }
      if (penSettingsOpen.value && event.key === 'Escape') { event.preventDefault(); penSettingsOpen.value = false; return }
      const target = event.target instanceof HTMLElement ? event.target : null
      const typing = !!target?.closest('input, textarea, select, [contenteditable="true"]')
      const mod = event.ctrlKey || event.metaKey
      if(mod&&event.shiftKey&&event.key.toLowerCase()==='s'&&!typing){event.preventDefault();beginCapture();return}
      if (mod && event.key.toLowerCase() === 's') {
        event.preventDefault()
        saveActiveNow()
        return
      }
      if (mod && event.key.toLowerCase() === 'z' && !typing) {
        event.preventDefault()
        if (event.shiftKey) redo()
        else undo()
        return
      }
      if (mod && event.key.toLowerCase() === 'y' && !typing) {
        event.preventDefault()
        redo()
        return
      }
      if (typing && event.key !== 'Escape') return
      if (event.key === 'ArrowLeft' || event.key === 'PageUp') {
        event.preventDefault(); prev()
      } else if (event.key === 'ArrowRight' || event.key === 'PageDown' || event.key === ' ') {
        if (event.key === ' ' && target?.closest('button, a, summary')) return
        event.preventDefault(); next()
      } else if (event.key === 'Home' && questions.value.length) {
        event.preventDefault(); selectQuestion(0, 0)
      } else if (event.key === 'End' && questions.value.length) {
        event.preventDefault(); selectQuestion(questions.value.length - 1)
      } else if (event.key === 'Escape') {
        if (textEditor.value) textEditor.value = null
        else if (whiteboardOpen.value) toggleWhiteboard()
        else if (tool.value !== 'browse') toggleTools()
        else if (catalogOpen.value) catalogOpen.value = false
        else if (focusMode.value) focusMode.value = false
      }
    }

    const onTouchStart = (event: TouchEvent) => {
      touchStart = null
      if (blackout.value || tool.value !== 'browse' || boardRegionOpen.value || questionRegion.value || questionExportBusy.value || event.touches.length !== 1) return
      const target = event.target as HTMLElement | null
      if (target?.closest('button, a, input, textarea, select, .awb-text-note, summary, .awb-whiteboard, .awb-teaching-overlay, .awb-teaching-dock')) return
      touchStart = { x: event.touches[0].clientX, y: event.touches[0].clientY, id: event.touches[0].identifier }
    }
    const onTouchEnd = (event: TouchEvent) => {
      if (!touchStart) return
      const touch = Array.from(event.changedTouches).find(item => item.identifier === touchStart?.id)
      if (!touch) return
      const dx = touch.clientX - touchStart.x
      const dy = touch.clientY - touchStart.y
      touchStart = null
      if (Math.abs(dx) > 64 && Math.abs(dx) > Math.abs(dy) * 1.35) {
        if (dx < 0) next()
        else prev()
      }
    }

    const flushAll = () => {
      for (const state of pages.values()) {
        if (state.dirty && state.loaded) {
          writeLocalDraft(state)
          if (document.visibilityState === 'hidden' && state.timer !== undefined) {
            window.clearTimeout(state.timer)
            state.timer = undefined
          }
          if (state.timer === undefined && !state.saving && state.status !== 'conflict') void savePage(state)
        }
      }
    }

    const onOnline = () => {
      for (const state of pages.values()) {
        if (state.dirty && state.status === 'error') void savePage(state)
      }
    }

    const beforeUnload = (event: BeforeUnloadEvent) => {
      if (!Array.from(pages.values()).some(state => state.dirty)) return
      event.preventDefault()
      event.returnValue = ''
    }

    const initialize = async () => {
      loading.value = true
      loadError.value = ''
      try {
        if (!route.paperGid && !route.recordGid && !route.questionGid) {
          loading.value = false
          return
        }
        const ctx = await loadAnnotationContext({
          paperGid: route.paperGid,
          recordGid: route.recordGid,
          questionGid: route.recordGid?undefined:route.questionGid,
        })
        context.value = ctx
        if (route.recordGid) {
          const detail = await loadAnnotationRecord(route.recordGid)
          if(detail.gid!==route.recordGid||ctx.recordGid!==detail.gid)throw new Error("历史记录定位与授权不一致")
            if(ctx.paperGid&&detail.paperGid&&ctx.paperGid!==detail.paperGid)throw new Error("历史记录试卷范围不一致")
            if(detail.status&&["draft","in_progress","active","ongoing","paused"].includes(detail.status))throw new Error("该记录尚未提交")
            const ordered=[...detail.answers].sort((a,b)=>a.position-b.position)
            if(new Set(ordered.map(a=>a.questionGid)).size!==ordered.length)throw new Error("历史记录题目清单重复")
            const historyQuestions:WorkbenchQuestion[]=[]
            for(let i=0;i<ordered.length;i+=32){
              const chunk=ordered.slice(i,i+32)
              const verified=await Promise.all(chunk.map(a=>verifiedHistorySnapshot(a,ctx.snapshotFingerprints?.[a.questionGid])))
              historyQuestions.push(...chunk.map((a,j)=>questionFromRecord(a,verified[j])))
            }
            record.value=detail
            questions.value=historyQuestions
            paperName.value=detail.paperName||ctx.paperName||"历史记录讲解"
        } else {
          const paperGid = ctx.paperGid || route.paperGid
          if (!paperGid) throw new Error('无法确定试卷，请从试卷重新进入')
          const paper = await loadAnnotationPaper(paperGid)
          questions.value = [...paper.questions].sort((a, b) => a.position - b.position)
          paperName.value = paper.name || ctx.paperName
        }
        if (!questions.value.length) throw new Error('这份试卷或记录没有题目')
        const requested = route.questionGid
        const found = requested ? questions.value.findIndex(q => q.gid === requested) : 0
        if (record.value && requested && found<0) throw new Error('历史记录不包含定位题目')
          qIndex.value = found >= 0 ? found : 0
        stepIndex.value = route.lessonStep >= 0 ? route.lessonStep : -1
        if (route.lessonStep >= 0) {
          sequence.value = 'lesson'
          await ensureScript(questions.value[qIndex.value])
            if(stepIndex.value>=currentSteps.value.length){sequence.value='questions';stepIndex.value=-1;globalMessage.value='请求的讲稿步骤不存在，已保留整题模式。'}
        }
        updateQuery()
        await nextTick()
        ensureActivePage()
      } catch (error) {
        loadError.value = errorMessage(error)
      } finally {
        loading.value = false
      }
    }

    watch([whiteboardOpen,boardPage,qIndex,stepIndex,sequence,view,tool,context],()=>{boardRegionOpen.value=false;cancelQuestionCapture()})
    watch(zoom,cancelQuestionCapture)
    watch([qIndex, stepIndex, sequence, view, lessonPending], () => {
      if (loading.value || !questions.value.length) return
      if (viewport.value) {
        viewport.value.scrollTop = 0
        viewport.value.scrollLeft = 0
      }
      updateQuery()
      ensureActivePage()
    })

    watch(pageSurface, (element) => {
      surfaceObserver?.disconnect()
      if (!element) return
      const measure = () => {
        if(questionRegion.value)questionRegion.value=null
        pageHeight.value = Math.max(slideHeight, element.offsetHeight)
        if (fitMode.value) fitSlide()
      }
      surfaceObserver = new ResizeObserver(measure)
      surfaceObserver.observe(element)
      measure()
    })

    watch(viewport, box => {
      viewportObserver?.disconnect()
      if (!box) return
      viewportObserver = new ResizeObserver(() => { if(questionRegion.value)questionRegion.value=null; if (fitMode.value) fitSlide() })
      viewportObserver.observe(box)
      fitSlide()
    })

    onMounted(async () => {
      window.addEventListener('keydown', onKeydown)
      window.addEventListener('online', onOnline)
      window.addEventListener('beforeunload', beforeUnload)
      document.addEventListener('visibilitychange', flushAll)
      await initialize()
    })

    onBeforeUnmount(() => {
      cancelQuestionCapture()
      window.removeEventListener('keydown', onKeydown)
      window.removeEventListener('online', onOnline)
      window.removeEventListener('beforeunload', beforeUnload)
      document.removeEventListener('visibilitychange', flushAll)
      viewportObserver?.disconnect()
      surfaceObserver?.disconnect()
      flushAll()
      for (const state of pages.values()) stopTimers(state)
    })


    const renderAnnotationLayers = (state: PageState | null | undefined, height: number, surfaceTool: AnnotationTool, interactive: boolean, board: boolean) => (
      <>
                    <div class="awb-text-layer">
                      {state?.doc.textNotes.map(note => (
                        <button
                          type="button"
                          key={note.id}
                          class="awb-text-note"
                          style={{
                            left: `${note.x * 100}%`,
                            top: `${note.y * 100}%`,
                            color: note.color,
                            '--awb-note-ink':note.color,
                            fontSize: board ? `${note.fontSize / 10}cqw` : `${note.fontSize}px`,
                          }}
                          onClick={(event) => {
                            event.stopPropagation()
                            if (interactive && surfaceTool === 'text') openTextEditor([note.x, note.y], note)
                          }}
                        >{note.text}</button>
                      ))}
                    </div>

                    {state?.loaded
                      ? (
                        <AnnotationCanvas
                          key={scopeKey(state.scope)}
                          doc={state.doc}
                          suspended={blackout.value}
                          tool={!interactive || state.status === 'conflict' || (state.status === 'error' && !state.dirty) ? 'browse' : surfaceTool}
                          color={color.value}
                          width={strokeWidth.value}
                          pageHeight={height}
                          zoom={board ? 1 : zoom.value}
                          onBefore-edit={beforeEdit}
                          onChange={markChanged}
                          onErase={eraseAt}
                          onText={(point) => openTextEditor(point)}
                        />
                      )
                      : <div class="awb-page-loading">{board ? '正在读取试卷白板…' : '正在读取本页私有批注…'}</div>}

                    {interactive && textEditor.value
                      ? (
                        <section class="awb-text-editor" role="dialog" aria-label="文字批注">
                          <textarea
                            autofocus
                            maxlength={ANNOTATION_LIMITS.textCharsPerNote}
                            value={textEditor.value.text}
                            placeholder="输入仅自己可见的讲解文字…"
                            onInput={(event) => {
                              textEditor.value = { ...textEditor.value!, text: (event.target as HTMLTextAreaElement).value }
                            }}
                          />
                          <div class="awb-text-editor-actions">
                            {textEditor.value.id
                              ? <button type="button" class="ghost sm danger" onClick={deleteText}>删除</button> : null}
                            <button type="button" class="ghost sm" onClick={() => { textEditor.value = null }}>取消</button>
                            <button type="button" class="primary sm" onClick={saveText}>确定</button>
                          </div>
                        </section>
                      )
                      : null}
      </>
    )

    return () => {
      if (loading.value) {
        return <div class="awb-root awb-center" role="status">正在打开私有讲解工作台…</div>
      }
      if (loadError.value) {
        return (
          <div class="awb-root awb-center">
            <section class="awb-error-card" role="alert">
              <h1>讲解工作台暂时打不开</h1>
              <p>{loadError.value}</p>
              <div class="awb-error-actions">
                <button class="primary" onClick={() => void initialize()}>重试</button>
                <a class="ghost" href="/web/">返回题库</a>
              </div>
            </section>
          </div>
        )
      }
      if (!questions.value.length) return <div class="awb-root awb-center"><a class="ghost" href="/web/">返回题库并选择试卷</a></div>

      const q = currentQuestion.value!
      const state = activePage.value
      const qScope = questionScope.value
      const questionState = qScope ? pages.get(scopeKey(qScope)) : null
      const pageState = qScope ? (whiteboardOpen.value ? questionState : state) : null
      const pageTool = lessonPending.value||whiteboardOpen.value||questionRegion.value||questionExportBusy.value||q.historyVerified===false ? 'browse' : tool.value
      const steps = currentSteps.value
      const step = currentStep.value
      const options = normalizeOptions(q.options)
      const body = q.historyVerified===false?q.stem:view.value === 'answer'
        ? answerText(q.type, q.answer || '待补')
        : view.value === 'analysis'
          ? q.analysis || '暂无解析'
          : q.stem || '（题干为空）'
      let stepBody = ""
        if(step){
          const own=step.text||""
          if(step.type==='ANSWER')stepBody=step.showAnswer?answerText(q.type,own||q.answer):"本步骤设置为隐藏答案"
          else if(step.type==='STEM')stepBody=own||q.stem
          else if(step.type==='OPTION'){
            const selected=options.find(o=>o.key===step.optionKey)
            stepBody=(selected?selected.key+". "+selected.text:"选项不可用")+(own&&own!==selected?.text?"\n\n"+own:"")
          }else if(step.type==='ANALYSIS')stepBody=own||(step.showAnswer?q.analysis:"本步骤未提供解析内容")
          else stepBody=own||"本步骤未填写内容"
        }
        const material = q.material
      const pageStyle = {
        width: '1000px',
        minHeight: `${Math.max(slideHeight, pageState?.doc.strokes.length || pageState?.doc.textNotes.length
          ? pageState.doc.canvas.height : 0)}px`,
        transform: `scale(${zoom.value})`,
      }
      const holderStyle = {
        width: `${1000 * zoom.value}px`,
        height: `${pageHeight.value * zoom.value}px`,
      }

      return (
        <div
          ref={root}
          class={['awb-root', 'awb-stage-root', focusMode.value && 'awb-focus']}
          onTouchstart={onTouchStart}
          onTouchend={onTouchEnd}
        >
          <header class="awb-topbar" inert={blackout.value ? true : undefined}>
            <a class="awb-back" href="/web/" title="返回题库编辑器">← 题库</a>
            <div class="awb-title">
              <b>{paperName.value || '私有讲解'}</b>
              <span>{record.value ? `作答记录 · ${record.value.name || record.value.gid}` : '整卷讲解'} · 仅当前账号可见</span>
            </div>
            <div class="awb-save" role="status" data-status={state?.status}>
              <span class="awb-save-dot" />
              <span title={state?.message}>{statusText.value}</span>
              {state?.status === 'error' || state?.status === 'unsaved'
                ? <button type="button" class="link-btn" onClick={saveActiveNow}>立即重试</button>
                : null}
            </div>
            <button type="button" class="primary sm" onClick={saveActiveNow}>保存</button>
          </header>

          <div class="awb-body" inert={blackout.value ? true : undefined}>
            {catalogOpen.value
              ? (
                <aside class="awb-catalog" aria-label="讲解目录">
                  <div class="awb-catalog-tabs">
                    <button class={sequence.value === 'questions' ? 'on' : ''}
                      onClick={() => setSequence('questions')}>题目页</button>
                    <button class={sequence.value === 'lesson' ? 'on' : ''}
                      onClick={() => setSequence('lesson')}>讲稿步骤</button>
                  </div>
                  <div class="awb-catalog-progress">{progressText.value}</div>
                  <div class="awb-catalog-list">
                    {questions.value.map((item, index) => (
                      <div key={item.gid} class={['awb-cat-card', index === qIndex.value && 'on']}>
                        <button
                          type="button"
                          title={catalogSummaries.value[index]}
                          class={['awb-cat-q', index === qIndex.value && 'on']}
                          aria-current={index === qIndex.value ? 'page' : undefined}
                          onClick={() => {
                            selectQuestion(index)
                            if (sequence.value === 'questions') catalogOpen.value = false
                          }}
                        >
                          <span class="n">{index + 1}</span>
                          <span class="awb-cat-summary">{catalogSummaries.value[index]}</span>
                        </button>
                        {index === qIndex.value && sequence.value === 'lesson'
                          ? (
                            <div class="awb-step-list">
                              {steps.map((itemStep, stepIdx) => (
                                <button
                                  type="button"
                                  key={itemStep.stepId}
                                  aria-current={stepIdx === stepIndex.value ? 'step' : undefined}
                                  class={stepIdx === stepIndex.value ? 'on' : ''}
                                  onClick={() => {
                                    jumpStep(stepIdx)
                                    catalogOpen.value = false
                                  }}
                                >
                                  {stepIdx + 1}. {itemStep.title || itemStep.type}
                                </button>
                              ))}
                              {activeScript.value?.status === 'loading'
                                ? <span class="awb-muted">读取已保存讲稿…</span> : null}
                              {activeScript.value?.status === 'error'
                                ? <span class="awb-muted">讲稿读取失败，已使用默认步骤。</span> : null}
                            </div>
                          )
                          : null}
                      </div>
                    ))}
                  </div>
                </aside>
              )
              : null}

            <main class={['awb-main', 'dock-' + dock.value]}>
              <LectureQuickTools dock={dock.value} tool={tool.value}
                canPrev={canPrevPage.value}
                canNext={canNextPage.value} lessonActive={sequence.value==='lesson'}
                canUndo={canUndo.value} canRedo={canRedo.value} pagesOpen={pagesOpen.value}
                hasWhiteboard={!!whiteboardScope.value} whiteboardOpen={whiteboardOpen.value} penSettingsOpen={penSettingsOpen.value}
                onTool={(value: AnnotationTool) => { tool.value = value; textEditor.value = null }}
                onPrev={prev} onNext={next} onUndo={undo} onRedo={redo}
                onPages={() => { pagesOpen.value = !pagesOpen.value; penSettingsOpen.value = false }} onBoard={toggleWhiteboard}
                onPen-settings={() => { penSettingsOpen.value = !penSettingsOpen.value }} />
              <TeachingAids embedded suspended={blackout.value} selectionOpen={boardRegionOpen.value||!!questionRegion.value} exportBusy={questionExportBusy.value} onCapture={beginCapture} onExport={exportCurrent} menuTrigger={aidsRequest.value} resetKey={[context.value?.paperGid,q.gid,view.value,stepIndex.value,whiteboardOpen.value,boardPage.value,tool.value,boardRegionOpen.value,!!questionRegion.value,questionExportBusy.value].join("|")} onMenu-change={(value: boolean)=>{aidsMenuOpen.value=value}} onZoom-in={()=>changeZoom(0.15)} onZoom-out={()=>changeZoom(-0.15)} onFit={fitSlide} />
              {tool.value !== 'browse' && <div class="awb-tools" role="toolbar" aria-label="批注工具">
                <div class="awb-tool-group">
                  {(Object.keys(TOOL_LABELS) as AnnotationTool[]).filter(item => item !== 'browse').map(item => (
                    <button
                      type="button"
                      class={['awb-tool awb-icon-only', tool.value === item && 'on']}
                      aria-pressed={tool.value === item}
                      title={TOOL_LABELS[item]} aria-label={TOOL_LABELS[item]}
                      onClick={() => { tool.value = item; textEditor.value = null }}
                    >
                      <StageAction name={(({highlighter:'highlight',eraser:'erase'} as Partial<Record<AnnotationTool,StageIconName>>)[item] ?? item) as StageIconName} label={TOOL_LABELS[item]}/>
                    </button>
                  ))}
                </div>
                <div class="awb-tool-group awb-colors" aria-label="批注颜色">
                  {ANNOTATION_COLORS.map(item => (
                    <button
                      type="button"
                      key={item}
                      class={['awb-color', color.value === item && 'on']}
                      style={{ '--ink-color': item } as Record<string, string>}
                      aria-label={`颜色 ${item}`}
                      aria-pressed={color.value === item}
                      onClick={() => { color.value = item; if (tool.value === 'eraser' || tool.value === 'browse') tool.value = 'pen' }}
                    />
                  ))}
                  <label class="awb-width">
                    粗细
                    <input
                      type="range"
                      min="1"
                      max="24"
                      step="1"
                      value={strokeWidth.value}
                      aria-label="画笔粗细"
                      onInput={(event) => { strokeWidth.value = Number((event.target as HTMLInputElement).value) }}
                    />
                    <span>{strokeWidth.value}</span>
                  </label>
                </div>
                <div class="awb-tool-group">
                  <button type="button" class="ghost sm" disabled={!canUndo.value} onClick={undo} title="撤销 Ctrl+Z" aria-label="撤销"><StageAction name="undo" label="撤销"/></button>
                  <button type="button" class="ghost sm" disabled={!canRedo.value} onClick={redo} title="重做 Ctrl+Shift+Z" aria-label="重做"><StageAction name="redo" label="重做"/></button>
                  <button type="button" class="ghost sm danger" onClick={clearPage}><LectureStageIcon name="trash"/>{whiteboardOpen.value ? '清空白板' : '清空本页'}</button>
                </div>
              </div>}

              {state?.status === 'conflict'
                ? (
                  <section class="awb-conflict" role="alert">
                    <div>
                      <b>这页批注存在两个版本</b>
                      <p>{state.message}</p>
                    </div>
                    <div class="awb-conflict-actions">
                      <button type="button" class="primary sm" onClick={overwriteWithLocal}>保留本地并覆盖</button>
                      <button type="button" class="ghost sm" onClick={useServerCopy}>采用服务器版本</button>
                      <button type="button" class="ghost sm"
                        onClick={() => saveLocalBackup('local', state.doc)}>下载本地备份</button>
                      {state.conflictServer
                        ? <button type="button" class="ghost sm"
                          onClick={() => saveLocalBackup('server', state.conflictServer)}>下载服务器备份</button>
                        : null}
                    </div>
                  </section>
                )
                : null}

              <div ref={viewport} class="awb-viewport" onScroll={()=>{if(questionRegion.value)questionRegion.value=null}}>
                <div class="awb-page-holder" style={holderStyle}>
                  <div
                    ref={pageSurface}
                    class={['awb-page', `view-${view.value}`, `tool-${pageTool}`, pageState?.status === 'loading' && 'is-loading',questionExportBusy.value&&'is-exporting']}
                    style={pageStyle}
                  >
                    <div class="awb-question-content">
                      <div class="awb-slide-head">
                        <span class="awb-q-no">{qIndex.value + 1}</span>
                        <span>{(TYPE_LABEL as Record<string, string>)[q.type] ?? q.type}</span>
                        {q.score ? <span>{q.score} 分</span> : null}
                        {q.historyVerified!==undefined&&<span>{q.historyVerified?(q.historyLegacy?"服务端冻结原文（旧格式）":"已校验历史快照"):"历史题面不可验证"}</span>}{step?.isKeyPoint ? <span class="awb-key">★ 重点</span> : null}
                      </div>
                      {!lessonPending.value && material && (step ? step.showMaterial : view.value === 'question')
                        ? <details class="awb-material" open><summary>材料</summary>
                          <div innerHTML={renderMaterial(material)} /></details>
                        : null}
                      {lessonPending.value ? <p class="awb-muted" role="status">正在读取讲稿步骤…</p> : sequence.value === 'lesson' && step
                        ? (
                          <div class="awb-step-body">
                            <h2>{step.title || step.type}</h2>
                            <div innerHTML={renderStem(stepBody)} />
                              {step.showAnswer&&step.type!=='ANSWER'&&q.answer?<div class="awb-body-html is-answer"><b>参考答案</b><div innerHTML={renderStem(answerText(q.type,q.answer))}/></div>:null}
                              {step.script ? <aside class="awb-script-note">{step.script}</aside> : null}
                          </div>
                        )
                        : (
                          <div class={['awb-body-html', view.value === 'answer' && 'is-answer']}
                            innerHTML={renderStem(body)} />
                        )}
                      {!lessonPending.value && view.value === 'question' && !step && options.length
                        ? <div class="awb-options" innerHTML={optionListHtml({ ...q, options })} />
                        : null}
                      {q.historyVerified!==undefined&&(q.historyVerified===false||view.value!=='question'||step?.showAnswer)&&<aside class='awb-script-note'>历史作答：{q.historyAnswer} · {q.historyScore}</aside>}
                        {view.value === 'answer' && q.analysis
                        ? <details class="awb-analysis-preview"><summary>查看解析</summary>
                          <div innerHTML={renderStem(q.analysis)} /></details>
                        : null}
                    </div>

                    {!lessonPending.value && renderAnnotationLayers(pageState, pageHeight.value, pageTool, !whiteboardOpen.value&&!questionRegion.value&&!questionExportBusy.value, false)}

                  </div>
                </div>
              </div>

              {questionRegion.value&&<BoardRegionSelector surfaceName="题面" class="awb-question-region" style={{position:'fixed',inset:'auto',left:questionRegion.value.left+'px',top:questionRegion.value.top+'px',width:questionRegion.value.width+'px',height:questionRegion.value.height+'px'}} onCancel={()=>{questionRegion.value=null}} onConfirm={(relative:BoardRegion)=>{const area=questionRegion.value;if(area)void exportQuestion(mapQuestionRegion(area.region,relative))}}/>}
              {questionExportBusy.value&&<div class="awb-question-export-status" role="status">{exportStatus.value}… <button type="button" class="ghost sm" onClick={cancelQuestionCapture}>取消</button></div>}
              {whiteboardScope.value && whiteboardOpen.value && (
                <section class="awb-whiteboard" aria-label="试卷白板" id="awb-paper-whiteboard">
                  <header class="awb-whiteboard-head">
                    <div><b>{record.value?"历史记录白板":"试卷白板"}</b><small>{record.value?"本记录独立批注 · 跨题切换":"本卷独立批注 · 不随题目切换"}</small></div>
                    <button type="button" class="ghost sm" aria-label="白板中切换上一题" disabled={qIndex.value===0} onClick={()=>selectQuestion(qIndex.value-1)}>← 上一题</button>
                    <small>第 {qIndex.value+1} / {questions.value.length} 题</small>
                    <button type="button" class="ghost sm" aria-label="白板中切换下一题" disabled={qIndex.value>=questions.value.length-1} onClick={()=>selectQuestion(qIndex.value+1)}>下一题 →</button>
                    <span class="awb-whiteboard-status" data-status={state?.status} role="status">{statusText.value}</span>
                    {state?.status === 'error' && !state.dirty
                      ? <button type="button" class="ghost sm" onClick={retryLoad}>重新读取</button>
                      : <button type="button" class="ghost sm" disabled={!state?.dirty || state.saving} onClick={saveActiveNow}>保存白板</button>}
                    <button type="button" class="ghost sm on" aria-expanded="true" aria-controls="awb-paper-whiteboard" onClick={toggleWhiteboard}>收起白板 ↑</button>
                  </header>
                  <div class="awb-board-controls" aria-label="板书页工具">
                    <button type="button" class="ghost sm" disabled={boardPage.value===1} onClick={()=>switchBoardPage(boardPage.value-1)}>上一板</button>
                    <label>板书页<select aria-label="板书页" value={boardPage.value} onChange={e=>switchBoardPage(Number((e.target as HTMLSelectElement).value))}>
                      {Array.from({length:WHITEBOARD_PAGES},(_,i)=><option key={i+1} value={i+1}>第 {i+1} 页</option>)}
                    </select></label>
                    <button type="button" class="ghost sm" disabled={boardPage.value===WHITEBOARD_PAGES} onClick={()=>switchBoardPage(boardPage.value+1)}>下一板</button>
                    <label>背景<select aria-label="白板背景" value={boardBackground(state?.doc)} disabled={!state?.loaded || state.status==='conflict'} onChange={e=>setBoardBackground((e.target as HTMLSelectElement).value as BoardBackground)}>
                      <option value="white">空白</option><option value="grid">方格</option><option value="lines">横线</option><option value="dots">点阵</option>
                    </select></label>
                    <button type="button" class="ghost sm awb-board-export" disabled={!state?.loaded} onClick={()=>void exportBoard()}>导出板书 PNG</button>
                    <button type="button" class="ghost sm" disabled={!state?.loaded} aria-pressed={boardRegionOpen.value} onClick={()=>{boardRegionOpen.value=!boardRegionOpen.value;textEditor.value=null}}>{boardRegionOpen.value?'取消框选':'框选 PNG'}</button>
                  </div>
                  <div class="awb-whiteboard-scroll">
                    <div class={['awb-whiteboard-surface', 'board-'+boardBackground(state?.doc), `tool-${tool.value}`]} aria-label="本卷白板画布">
                      {state?.loaded && !state.doc.strokes.length && !state.doc.textNotes.length &&
                        <p class="awb-whiteboard-placeholder">使用下方标记工具在这里书写、推导或添加文字</p>}
                      {renderAnnotationLayers(state, WHITEBOARD_HEIGHT, tool.value, !boardRegionOpen.value, true)}
                      {boardRegionOpen.value&&<BoardRegionSelector onCancel={()=>{boardRegionOpen.value=false}} onConfirm={(region:BoardRegion)=>{boardRegionOpen.value=false;void exportBoard(region)}}/>}
                    </div>
                  </div>
                </section>)}

              {penSettingsOpen.value && <section class="awb-pen-settings" aria-label="快捷画笔设置">
                <header><b>画笔设置</b><button class="ghost sm" type="button" onClick={() => {penSettingsOpen.value=false}}>关闭</button></header>
                <div class="awb-pen-mode">
                  {(['pen','highlighter','eraser'] as AnnotationTool[]).map(item =>
                    <button type="button" class={['ghost sm', tool.value===item && 'on']} aria-pressed={tool.value===item}
                      onClick={()=>{ tool.value=item; textEditor.value=null }}>{TOOL_LABELS[item]}</button>)}
                </div>
                <div class="awb-quick-colors" aria-label="快捷画笔颜色">
                  {ANNOTATION_COLORS.map(item => <button key={item} type="button" class={['awb-color',color.value===item && 'on']}
                    aria-label={'快捷颜色 '+item} aria-pressed={color.value===item} style={{'--ink-color':item}}
                    onClick={()=>{color.value=item;if(tool.value==='browse'||tool.value==='eraser')tool.value='pen'}} />)}
                </div>
                <label class="awb-width">笔粗<input type="range" min="1" max="30" step="1" aria-label="快捷画笔粗细"
                  value={strokeWidth.value} onInput={e=>{strokeWidth.value=Number((e.target as HTMLInputElement).value)}}/><span>{strokeWidth.value}px</span></label>
              </section>}
              {pagesOpen.value && <LecturePageOverview summaries={catalogSummaries.value} current={qIndex.value}
                onChoose={(index: number) => { selectQuestion(index); pagesOpen.value = false }}
                onClose={() => { pagesOpen.value = false }} />}
              {menuOpen.value && <section class="awb-stage-menu" role="group" aria-label="授课菜单">
                <header><b>{paperName.value}</b><button class="ghost sm" type="button" onClick={()=>{menuOpen.value=false}}>关闭</button></header>
                <div class="awb-stage-status" data-status={state?.status}><span class="awb-save-dot" />{statusText.value}
                  <button type="button" class="ghost sm" onClick={saveActiveNow}>保存批注</button></div>
                <div class="awb-tool-group awb-zoom">
                  <button type="button" class="ghost sm" onClick={() => changeZoom(-0.1)} aria-label="缩小">−</button>
                  <button type="button" class="ghost sm" onClick={actualSize} title="恢复原始大小">{Math.round(zoom.value * 100)}%</button>
                  <button type="button" class="ghost sm" onClick={() => changeZoom(0.1)} aria-label="放大">＋</button>
                  <button type="button" class="ghost sm" onClick={fitSlide}>适应</button>
                </div>
                <label class="awb-dock-setting">可选快捷栏<select aria-label="快捷栏布局" value={dock.value}
                  onChange={e=>{dock.value=(e.target as HTMLSelectElement).value as LectureDock;penSettingsOpen.value=false;saveLectureDock(dock.value)}}>
                  {Object.entries(LECTURE_DOCKS).map(([key,label]) => <option key={key} value={key}>{label}</option>)}
                </select></label>
                <button class="ghost sm" type="button" disabled={questionExportBusy.value||lessonPending.value} onClick={()=>void exportPpt('current')}>导出当前可见题页 PPT</button>
                {!record.value&&<><button class="ghost sm" type="button" disabled={questionExportBusy.value} onClick={()=>void exportPpt('paper')}>导出整卷 PPT（仅题面）</button>
                <button class="ghost sm" type="button" disabled={questionExportBusy.value} onClick={()=>void exportPpt('teacher')}>导出整卷 PPT（含答案解析）</button></>}
                {!lessonPending.value&&!record.value&&context.value?.paperGid&&<DesktopLectureButton paperGid={context.value.paperGid} questionGid={q.gid} lessonStep={sequence.value==='lesson'&&step?stepIndex.value:-1} currentDeck={async signal=>{const page=pageSurface.value;if(!page||lessonPending.value||page.querySelector('.awb-page-loading'))throw new Error('题面尚未加载完成');return (await import('./ppt-export')).buildCurrentPpt(page,(paperName.value||'试卷')+' - 第'+(qIndex.value+1)+'题',signal)}}/>}
                  <button class="ghost sm" type="button" onClick={()=>{menuOpen.value=false;void toggleFullscreen()}}>全屏 / 退出全屏</button>
                  <button class="ghost sm" type="button" onClick={()=>void toggleBlackout()}>黑屏 / 恢复（F8）</button>
              </section>}
              <footer class="awb-footer awb-stage-footer" aria-label="讲题操作栏">
                <div class="awb-stage-group awb-stage-management" aria-label="左侧管理">
                  <button type="button" class={['ghost sm',menuOpen.value&&'on']} title="菜单" aria-label="菜单" aria-expanded={menuOpen.value} onClick={()=>{menuOpen.value=!menuOpen.value}}><StageAction name="menu" label="菜单"/></button>
                  <button type="button" class="ghost sm awb-blackout-trigger" title="黑屏 / 恢复（F8）" aria-label="黑屏" onClick={()=>void toggleBlackout()}><StageAction name="blackout" label="黑屏"/></button>
                  <a class="ghost sm awb-exit" href="/web/" title="返回题库编辑器" aria-label="退出"><StageAction name="exit" label="退出"/></a>
                </div>
                <div class="awb-stage-group awb-stage-tools" aria-label="中央授课工具">
                  <button type="button" class={['ghost sm',tool.value==='browse'&&'on']} aria-pressed={tool.value==='browse'} title="浏览" aria-label="浏览"
                    onClick={()=>{tool.value='browse';textEditor.value=null}}><StageAction name="browse" label="浏览"/></button>
                  <button type="button" class={['ghost sm awb-mark', tool.value !== 'browse' && 'on']}
                    aria-expanded={tool.value !== 'browse'} title={tool.value==='browse'?'画笔标记':'结束标记'} aria-label={tool.value==='browse'?'画笔标记':'结束标记'} onClick={toggleTools}>
                    <StageAction name="pen" label={tool.value === 'browse' ? '画笔标记' : '结束标记'}/>
                  </button>
                  <button type="button" class={['ghost sm',tool.value==='highlighter'&&'on']} title="荧光" aria-label="荧光" aria-pressed={tool.value==='highlighter'} onClick={()=>{tool.value='highlighter';textEditor.value=null}}><StageAction name="highlight" label="荧光"/></button>
                  <button type="button" class={['ghost sm',tool.value==='eraser'&&'on']} title="橡皮" aria-label="橡皮" aria-pressed={tool.value==='eraser'} onClick={()=>{tool.value='eraser';textEditor.value=null}}><StageAction name="erase" label="橡皮"/></button>
                  <button type="button" class="ghost sm" title="撤销" aria-label="撤销" disabled={!canUndo.value} onClick={undo}><StageAction name="undo" label="撤销"/></button>
                  {whiteboardScope.value && <button type="button" class={['ghost sm awb-whiteboard-trigger',whiteboardOpen.value&&'on']}
                    title="试卷白板" aria-label="白板" aria-expanded={whiteboardOpen.value} aria-controls="awb-paper-whiteboard" onClick={toggleWhiteboard}><StageAction name="board" label="白板"/></button>}
                  <button type="button" class={['ghost sm awb-more-button',aidsMenuOpen.value&&'on']} title="更多授课工具" aria-label="更多" aria-expanded={aidsMenuOpen.value}
                    onClick={()=>{aidsRequest.value++;menuOpen.value=false}}><StageAction name="more" label="更多"/></button>
                  {material && (step ? step.showMaterial : view.value === 'question') &&
                    <div class="awb-tool-group awb-content-jump">
                      <button type="button" class="ghost sm" onClick={() => jumpToContent('.awb-material')}>材料</button>
                      <button type="button" class="ghost sm" onClick={() => jumpToContent('.awb-step-body, .awb-body-html')}>题目 ↓</button>
                    </div>}
                  <div class="awb-view-tabs"><div class="seg">
                    {(['question', 'answer', 'analysis'] as ViewMode[]).map(item => (
                      <button type="button" class={['seg-btn', view.value === item && 'on']}
                        aria-pressed={view.value === item} onClick={() => setView(item)}>{VIEW_LABELS[item]}</button>
                    ))}
                  </div></div>
                </div>
                <div class="awb-stage-group awb-stage-pages" aria-label="右侧翻页">
                  <button type="button" class="ghost sm" onClick={prev}
                    disabled={!canPrevPage.value} title="上一页" aria-label={sequence.value==='lesson'?'上一步':'上一题'}><StageAction name="prev" label={sequence.value==='lesson'?'上一步':'上一题'}/></button>
                  <button type="button" class="ghost sm" title="题页总览" aria-expanded={pagesOpen.value}
                    onClick={()=>{pagesOpen.value=!pagesOpen.value;catalogOpen.value=false}}>{progressText.value}</button>
                  <button type="button" class="primary sm" onClick={next} title="下一页"
                    disabled={!canNextPage.value} aria-label={sequence.value==='lesson'?'下一步':'下一题'}><StageAction name="next" label={sequence.value==='lesson'?'下一步':'下一题'}/></button>
                  <button type="button" class={['ghost sm',catalogOpen.value&&'on']} title="目录" aria-label="目录" aria-expanded={catalogOpen.value}
                    onClick={()=>{catalogOpen.value=!catalogOpen.value;pagesOpen.value=false}}><StageAction name="catalog" label="目录"/></button>
                  <button type="button" class="ghost sm" title="题页总览" aria-label="题页总览" aria-expanded={pagesOpen.value}
                    onClick={()=>{pagesOpen.value=!pagesOpen.value;catalogOpen.value=false}}><StageAction name="pages" label="题页总览"/></button>
                </div>
              </footer>
              <progress class="awb-progress" aria-label="讲解进度" max={totalQuestions.value} value={qIndex.value + 1} />
            </main>
          </div>
          {blackout.value && <section class="awb-blackout" role="dialog" aria-modal="true" aria-label="授课黑屏">
            <button ref={blackoutRestore} class="awb-blackout-restore" type="button" onClick={()=>void toggleBlackout()}>
              恢复授课 <span>F8 / Esc</span>
            </button>
          </section>}
          {!blackout.value && globalMessage.value
            ? <div class="awb-toast" role="status" onClick={() => { globalMessage.value = '' }}>{globalMessage.value}</div>
            : null}
        </div>
      )
    }
  },
})
