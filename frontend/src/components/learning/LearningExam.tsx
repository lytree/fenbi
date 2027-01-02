import {materialReadingKey,getChineseMaterialReadingPosition,saveChineseMaterialReadingPosition} from '../../shared/domain/chinese-material-reading'
import {loadServerSession} from '../../shared/api/server-api'
import {poemProjection} from '../../shared/domain/poem-inline'
import PoemInlineControl from '../exam/PoemInlineControl'
import {clozeChoices,compatibleClozeValues} from '../../shared/domain/cloze-choices'
import {fillResponseBlanks} from '../../features/exam/exam'
import ClozeChoiceControl from '../exam/ClozeChoiceControl'
import TranslationSentenceControl, {canTranslateBySentence} from '../exam/TranslationSentenceControl'
import { LearnerGlyph, LearnerIconLabel } from './LearnerIcon'
import {webState} from '../../shared/api/web-state'
import {
  computed, defineComponent, h, nextTick, onBeforeUnmount, onMounted, ref, watch,
} from 'vue'
import type { PropType, VNode } from 'vue'
import {
  activeExamQuestions, autoNext, canShowAnswer, clozeStatusText, confirmQuestion, currentExamElapsedSec, exam,
  expectedBlankCount, incompleteMessage, isComplete, isAnswered as isTextAnswered, isAutoJudgedChoice, isClozeQuestion, judgeChoiceImmediately, markExamPosition,
  matchItems, gapScratchFor, updateGapScratch, needsQuestionConfirmation, fillAnswerText, persistExamDraft, responseOf, responseSpec,
  setAutoNext,
} from '../../features/exam/exam'
import type { Question } from '../../types'
import { askConfirm, askText, toast, TYPE_LABEL } from '../../features/editor/paper-store'
import { PRESET_LABEL } from '../../features/exam/session'
import { referenceAnswerFallback, isLongTextKind } from '../../shared/domain/spec'
import {
  acceptsLongTextEdit, longTextBasis, longTextHint, longTextLimitsText, longTextRulesFor, longTextStatus,
  longTextUnit, longTextWarning,
} from '../../shared/domain/longText'
import {
  englishBlankPlaceholder, englishInputAttrs, englishJudgeHint, englishWritingPlaceholder, isEnglishQuestion,
} from '../../shared/domain/englishInput'
import { numberInputMode, numberInputPlaceholder } from '../../shared/domain/numberInput'
import GridPaperTextarea from '../exam/GridPaperTextarea'
import OrderAnswerControl from '../exam/OrderAnswerControl'
import SevenGapAnswerControl from '../exam/SevenGapAnswerControl'
import {assignOrdinaryPair,clearOrdinaryPair,matchedLabel,occupiedBy,ordinaryMatchCompatible} from '../../shared/domain/ordinary-match'
import { sevenGapProjection } from '../../features/exam/seven-gaps'
import { renderInline, renderMaterial, renderStem } from '../../shared/render/markdown'
import { answerText, chapterHtml, chaptersOf, normKeys, optionListHtml, questionLabel, hasChoiceOptions, isJudgeQuestionType } from '../../shared/render/qview'
import { api } from '../../shared/api/api'
import { learningApi } from '../../features/learning/learning-api'
import {
  questionGidOf, reviewUi, setFavorite,
} from '../../features/learning/review'
import { formatDuration } from '../../features/learning/learning-model'
import {privatePractice,privatePageCount,privatePageSession,refreshPrivatePageSession} from '../../features/learning/private-answer-session'
import PrivatePageUploader from './PrivatePageUploader'
import ExamCalculator from './ExamCalculator'
import { defaultMaterialMode } from '../../shared/domain/paperTools'
import { createQuestionMotion } from '../../features/learning/question-motion'
import { theme, toggleTheme } from '../../shared/ui/theme'
import {paceRuntime,restorePace,paceBlocksAnswers,transitionPace,checkpointPace,tickPace,takeoverPace,releasePace,readConfirmedPaceDraft} from '../../features/learning/pace-learning'
import {
  leaveLearningExam, loadSessionExtras, saveSessionExtras, submitLearningExam,
  learningSubmit,
} from '../../features/learning/learning-session'

/**
 * 粉笔式单题答题壳。所有题型状态和判分仍来自 exam.ts；本组件只改变导航与布局，
 * 不复制答案规则，也不在考试交卷前请求答案/解析接口。
 */
export default defineComponent({
  name: 'LearningExam',
  props: {
    onExit: { type: Function as PropType<() => void>, required: true },
    onSubmitted: { type: Function as PropType<(gid: string) => void>, required: true },
  },
  setup(props) {
    const now = ref(Date.now())
    const dockOpen = ref(false)
    const paceKnown=!!webState.getItem('pace:'+exam.sessionId)
    const loadingPace=ref(true)
    const pacePaused=ref(false)
    const paceSubmitting=ref(false)
    const isAnswered=(q:Question,r:ReturnType<typeof responseOf>)=>isTextAnswered(q,r)||privatePractice()&&privatePageCount(q)>0
    const complete = (q: Question) => isComplete(q, responseOf(q)) || privatePractice() && privatePageCount(q) > 0
    const blocked=()=>loadingPace.value||paceBlocksAnswers()
    const deadlineReached=()=>exam.settings.timingEnabled&&exam.settings.durationMin>0&&(Date.now()-(exam.activeStartedAt||exam.startedAt))>=Math.max(0,(exam.settings.durationMin*60-exam.elapsedSec)*1000)
    const editsLocked=()=>blocked()||learningSubmit.frozen||paceSubmitting.value||deadlineReached()
    let paceInterval:number|undefined
    let paceTickInterval:number|undefined
    const readingMode = ref<'single'|'multi'>('multi')
    const fontSize = ref(15)
    const settingsOpen = ref(false)
    try { readingMode.value = webState.getItem('qbank.learning.exam.reading') === 'single' ? 'single' : 'multi'; const size = Number(webState.getItem('qbank.learning.exam.font')); if ([14,15,19].includes(size)) fontSize.value = size } catch { /* private storage */ }
    const materialOpen = ref(false)
    const zoomSrc = ref('')
    const dockModule = ref('all')
    const dockFilter = ref<'all' | 'answered' | 'unanswered' | 'marked' | 'pending'>('all')
    const dockGrid = ref<HTMLElement | null>(null)
    const selectedLeft = ref<Record<number, string>>({})
    const blankFocus = ref<Record<number, number>>({})
    const blankRefs = new Map<number, (HTMLInputElement | null)[]>()
    const setBlankRef = (q: Question, i: number, el: HTMLInputElement | null) => {
      const list = blankRefs.get(q._uid) ?? []
      list[i] = el
      blankRefs.set(q._uid, list)
    }
    const focusBlank = (q: Question, i: number) => {
      const target = blankRefs.get(q._uid)?.[i]
      if (!target) return
      blankFocus.value = { ...blankFocus.value, [q._uid]: i }
      target.focus()
    }
    const marked = ref<number[]>([])
    const materialMode = ref<'split' | 'stack'>('split')
    const materialWidth = ref(42)
    const scratchOpenUid = ref<number | null>(null)
    const calcOpen = ref(false)
    const saveState = ref<'saved' | 'saving' | 'error' | 'offline'>('saved')
    const lastSavedAt = ref(0)
    const column = ref<HTMLElement | null>(null)
    const motion = createQuestionMotion()
    const heading = (i: number) => column.value?.querySelector<HTMLElement>(`[data-position="${i}"] h2`)
    let frame = 0
    // scrollIntoView can be clamped near the end of a short material group.
    // Its resulting scroll event must not replace the explicit target with an
    // earlier visible card (which also interrupts rapid next/previous presses).
    let programmaticScrollUntil = 0
    const allowUserScroll = () => { programmaticScrollUntil = 0 }
    const prepareQuestionScroll = () => {
      cancelAnimationFrame(frame)
      programmaticScrollUntil = performance.now() + 300
    }
    function trackScroll() {
      cancelAnimationFrame(frame)
      frame = requestAnimationFrame(() => {
        const el = column.value
        if (!el || performance.now() < programmaticScrollUntil || document.activeElement?.matches('input,textarea')) return
        const top = el.getBoundingClientRect().top + 70
        const card = Array.from(el.querySelectorAll<HTMLElement>('[data-position]')).find(c => c.getBoundingClientRect().bottom > top)
        if (card && Number(card.dataset.position) !== index.value) {
          motion.cancel()
          markExamPosition(Number(card.dataset.position))
        }
      })
    }
    const dockPanel = ref<HTMLElement | null>(null)
    const materialPanel = ref<HTMLElement | null>(null)
    let openMaterialReadingKey = ""
    const zoomPanel = ref<HTMLElement | null>(null)
    const zoomClose = ref<HTMLElement | null>(null)
    const returnFocus = ref<HTMLElement | null>(null)
    const zoomReturnFocus = ref<HTMLElement | null>(null)
    const noteSaving = ref(false)
    let clock: number | undefined
    let deadlineTimer:number|undefined
    let draftTimer: number | undefined
    let saveGeneration = 0
    let stopWatch: (() => void) | undefined
    let autoSubmitted = false

    const questions = () => activeExamQuestions()
    const index = computed(() => Math.min(exam.position, Math.max(0, questions().length - 1)))
    const question = computed(() => questions()[index.value] ?? null)
    const chapters = computed(() => chaptersOf(questions()))
    const response = computed(() => question.value ? responseOf(question.value) : null)
    const shownQuestions = computed(() => {
      const list = questions().map((q,i)=>({q,i}))
      if (readingMode.value === 'single') return list.filter(row=>row.i===index.value)
      if (materialMode.value !== 'split' || !question.value?.material.trim()) return list
      const material = question.value.material.trim()
      let start=index.value, end=index.value
      while (start>0 && list[start-1]?.q.material.trim()===material) start--
      while (end<list.length-1 && list[end+1]?.q.material.trim()===material) end++
      return list.slice(start,end+1)
    })
    function setReadingMode(mode:'single'|'multi') {
      motion.cancel()
      prepareQuestionScroll()
      readingMode.value=mode
      try { webState.setItem('qbank.learning.exam.reading',mode) } catch { /* private storage */ }
      void nextTick(()=>heading(index.value)?.scrollIntoView?.({block:'start'}))
    }
    function setFontSize(size:number) {
      fontSize.value=size
      try { webState.setItem('qbank.learning.exam.font',String(size)) } catch { /* private storage */ }
    }

    const modules = computed(() => {
      const values = new Set<string>()
      questions().forEach((q) => {
        const name = q.subject || q.knowledge
        if (name) values.add(name)
      })
      return [...values]
    })

    const pendingUids = computed(() => new Set([
      ...exam.results.filter((r) => r.pendingReview).map((r) => r.question._uid),
      ...questions().filter((q) => q.type === 'subjective' && exam.confirmed[q._uid]).map((q) => q._uid),
    ]))

    const filteredIndices = computed(() => questions()
      .map((q, i) => ({ q, i }))
      .filter(({ q }) => dockModule.value === 'all'
        || (q.subject || q.knowledge || '未分类') === dockModule.value)
      .filter(({ q }) => {
        if (dockFilter.value === 'answered') return complete(q)
        if (dockFilter.value === 'unanswered') return !complete(q)
        if (dockFilter.value === 'marked') return isMarked(q)
        if (dockFilter.value === 'pending') return pendingUids.value.has(q._uid)
        return true
      })
      .map(({ i }) => i))

    const answeredCount = computed(() => questions().filter(complete).length)
    const nextBlank = computed(() => {
      const list = questions()
      for (let offset = 1; offset < list.length; offset++) {
        const target = (index.value + offset) % list.length
        if (!complete(list[target])) return target
      }
      return -1
    })
    const pendingCount = computed(() => questions().filter((q) => {
      const result = exam.results.find((r) => r.question._uid === q._uid)
      return result?.pendingReview || (q.type === 'subjective' && exam.confirmed[q._uid])
    }).length)

    const elapsedSec = computed(() => currentExamElapsedSec(now.value))
    const remaining = computed(() => exam.settings.durationMin > 0
      ? Math.max(0, Math.ceil(exam.settings.durationMin * 60 - elapsedSec.value))
      : null)
    const clockText = computed(() => remaining.value === null
      ? formatDuration(exam.submitted ? exam.durationSec : elapsedSec.value)
      : formatDuration(remaining.value))
    const timeUrgent = computed(() => remaining.value !== null && remaining.value <= 60)

    const isMarked = (q: Question) => marked.value.includes(q._uid)
    const isFavoriteQuestion = (q: Question) => {
      const gid = questionGidOf(q)
      return !!gid && reviewUi.favoriteGids.includes(gid)
    }

    const persistExtras = () => saveSessionExtras({
      marked: marked.value,
      materialMode: materialMode.value,
      materialWidth: materialWidth.value,
    })

    const scheduleSave = () => {
      if(editsLocked())return
      if (!exam.open || exam.submitted) return
      saveGeneration++
      saveState.value = 'saving'
      if (draftTimer) window.clearTimeout(draftTimer)
      draftTimer = window.setTimeout(() => { draftTimer = undefined; void saveNow() }, 450)
    }

    const saveNow = async () => {
      if(editsLocked())return
      if (draftTimer) { window.clearTimeout(draftTimer); draftTimer = undefined }
      if (!exam.open || exam.submitted) return
      const generation = ++saveGeneration
      saveState.value = 'saving'
      const saved = await persistExamDraft()
      if (generation !== saveGeneration) return
      if (saved) lastSavedAt.value = Date.now()
      saveState.value = saved ? navigator.onLine ? 'saved' : 'offline' : 'error'
      persistExtras()
      if(paceRuntime.enabled&&!learningSubmit.frozen)void checkpointPace()
    }

    function currentMaterialReadingKey():string {
      const q=question.value
      if(!q)return ""
      const owner=loadServerSession()
      const identity=owner?JSON.stringify([owner.baseUrl,owner.accountId||owner.identifier]):location.origin+":local"
      return materialReadingKey(identity,exam.sessionId,questionGidOf(q)||String(q._uid),q.material,exam.paperProfile,q.subject??"")
    }
    function rememberMaterialReading(){
      if(!materialOpen.value||!openMaterialReadingKey||openMaterialReadingKey!==currentMaterialReadingKey())return
      const body=materialPanel.value?.querySelector<HTMLElement>(".le-material-body")
      if(body){try{saveChineseMaterialReadingPosition(localStorage,openMaterialReadingKey,body.scrollTop)}catch{/* optional local storage */}}
    }
    const go = (target: number, focus = true) => {
      if(editsLocked())return
      const count = questions().length
      if (!count) return
      const next = Math.max(0, Math.min(count - 1, target))
      const play = motion.prepare(index.value, next)
      if (focus) prepareQuestionScroll()
      rememberMaterialReading()
      markExamPosition(next)
      dockOpen.value = false
      materialOpen.value = false
      void saveNow()
      if (focus || play) {
        void nextTick(() => {
          if (index.value !== next) return
          const target = heading(next)
          if (focus) {
            prepareQuestionScroll()
            target?.focus({ preventScroll: true })
            target?.scrollIntoView?.({ block: 'start' })
          }
          play?.(target?.closest<HTMLElement>('.le-question'))
        })
      }
    }

    const openOverlay = (kind: 'dock' | 'material') => {
      returnFocus.value = document.activeElement instanceof HTMLElement ? document.activeElement : null
      if (kind === 'dock') {
        dockFilter.value = 'all'
        dockModule.value = 'all'
        dockOpen.value = true
      }
      else {openMaterialReadingKey=currentMaterialReadingKey();materialOpen.value = true}
      void nextTick(() => {
        const panel = kind === 'dock' ? dockPanel.value : materialPanel.value
        const current = kind === 'dock'
          ? dockGrid.value?.querySelector<HTMLElement>('[aria-current="step"]')
          : null
        if (current) {
          current.scrollIntoView?.({ block: 'center', behavior: 'instant' })
          current.focus({ preventScroll: true })
        } else {
          panel?.querySelector<HTMLElement>('button, [href], input, select, textarea, [tabindex]:not([tabindex="-1"])')?.focus()
        }
        if(kind==="material"&&materialOpen.value&&openMaterialReadingKey&&openMaterialReadingKey===currentMaterialReadingKey()){
          const body=materialPanel.value?.querySelector<HTMLElement>(".le-material-body")
          if(body){try{body.scrollTop=getChineseMaterialReadingPosition(localStorage,openMaterialReadingKey)}catch{/* optional local storage */}}
        }
      })
    }

    const closeZoom = (restoreFocus = true) => {
      zoomSrc.value = ''
      if (restoreFocus) void nextTick(() => zoomReturnFocus.value?.focus())
    }

    const closeOverlays = () => {
      rememberMaterialReading()
      dockOpen.value = false
      materialOpen.value = false
      closeZoom(false)
      void nextTick(() => returnFocus.value?.focus())
    }

    const toggleMark = (q: Question) => {
      marked.value = isMarked(q) ? marked.value.filter((uid) => uid !== q._uid) : [...marked.value, q._uid]
      persistExtras()
      toast(isMarked(q) ? '已标记本题' : '已取消标记', 'ok')
    }

    const toggleFavorite = (q: Question) => {
      const gid = questionGidOf(q)
      if (!gid) { toast('题目尚未保存，暂时不能收藏', 'err'); return }
      const on = !isFavoriteQuestion(q)
      setFavorite(q, on, {
        stem: q.stem.replace(/<[^>]+>/g, '').slice(0, 160),
        type: q.type,
        knowledge: q.knowledge,
        paperName: exam.paperName,
      })
      toast(on ? '已收藏，可在收藏夹重做' : '已取消收藏', 'ok')
    }

    const editNote = async (q: Question) => {
      if (noteSaving.value) return
      const text = await askText({
        title: '本题笔记',
        label: '笔记按题目保存，原作答和成绩不会因修改笔记而改变。',
        value: q.note ?? '',
        rows: 6,
        okText: '保存笔记',
      })
      if (text === null) return
      noteSaving.value = true
      try {
        await learningApi.saveNote(String(q.serverGid ?? ''), text, q.id)
        q.note = text
        toast(text ? '笔记已保存' : '笔记已清空', 'ok')
      } catch (e) {
        toast(e instanceof Error ? e.message : '保存笔记失败', 'err')
      } finally {
        noteSaving.value = false
      }
    }

    const pickOption = (q: Question, key: string) => {
      if (editsLocked()||exam.submitted || (!isClozeQuestion(q)&&exam.confirmed[q._uid])) return
      const r = responseOf(q)
      if (q.type === 'multi' || q.type === 'uncertain') {
        const keys = new Set(r.text.split(',').filter(Boolean))
        if (keys.has(key)) keys.delete(key)
        else keys.add(key)
        r.text = [...keys].sort().join(',')
      } else {
        r.text = key
        if (isAutoJudgedChoice(q)) {
          const result = judgeChoiceImmediately(q)
          const isSplit = () => materialMode.value === 'split' && !!q.material.trim()
          if (result?.correct && autoNext.value && !isSplit()) {
            window.setTimeout(() => {
              if (!isSplit() && question.value?._uid === q._uid && exam.open && !exam.submitted && exam.position < questions().length - 1) go(exam.position + 1)
            }, 450)
          }
        }
      }
      void saveNow()
    }

    const setBlank = (q: Question, i: number, value: string) => {
      const r = responseOf(q)
      while (r.blanks.length < expectedBlankCount(q)) r.blanks.push('')
      r.blanks[i] = value
      r.text = fillAnswerText(r.blanks)
      scheduleSave()
    }

    const pairLocked=(q:Question)=>editsLocked()||pacePaused.value||exam.submitted||(!isClozeQuestion(q)&&!!exam.confirmed[q._uid])
    const clearPairs = (q: Question, left?:string) => {
      if(pairLocked(q)||!clearOrdinaryPair(matchItems(q),responseOf(q),left))return
      selectedLeft.value={...selectedLeft.value,[q._uid]:''};void saveNow()
    }
    const togglePair = (q: Question, left: string) => {
      if(pairLocked(q))return
      selectedLeft.value = {
        ...selectedLeft.value,
        [q._uid]: selectedLeft.value[q._uid] === left ? '' : left,
      }
    }

    const pairRight = (q: Question, right: string) => {
      if(pairLocked(q))return
      const left = selectedLeft.value[q._uid]
      if (!left) { toast('先选择左侧项目，再选择右侧项目', ''); return }
      if(!assignOrdinaryPair(matchItems(q),responseOf(q),left,right))return
      selectedLeft.value = { ...selectedLeft.value, [q._uid]: '' }
      void saveNow()
    }

    const doConfirm = (q: Question) => {
      confirmQuestion(q)
      void saveNow()
    }

    const doSubmit = async (automatic = false) => {
      if (blocked()||privatePageSession.busy||paceSubmitting.value||learningSubmit.busy || (learningSubmit.saved && learningSubmit.recordGid)) return
      automatic=automatic||deadlineReached()
      if(privatePractice()&&!exam.submitted&&!learningSubmit.frozen){privatePageSession.busy=true;try{await refreshPrivatePageSession()}catch(e){learningSubmit.error=e instanceof Error?e.message:'原稿未核对';return}finally{privatePageSession.busy=false}}
      if (!exam.submitted && !learningSubmit.frozen && !automatic) {
        const unfinished = questions().filter(q => !complete(q))
        if (unfinished.length > 0) {
          const ok = await askConfirm(
            incompleteMessage(unfinished),
            '已填写的部分答案会保留，未答题目会按未作答记录。交卷后不能再修改答案；主观题将进入待人工评分。',
            '仍然交卷',
          )
          if (!ok) return
        }
      }
      paceSubmitting.value=true
      if(paceRuntime.enabled)transitionPace(null)
      let gid=''
      try{gid=await submitLearningExam(marked.value)}finally{paceSubmitting.value=false}
      if (gid) props.onSubmitted(gid)
      else if(paceRuntime.enabled&&!exam.submitted&&!learningSubmit.frozen)updatePaceTarget()
    }

    const exit = async () => {
      if(privatePageSession.busy){learningSubmit.error='正在收取私有原稿，请等待确认再退出';return}
      if(blocked()){props.onExit();return}
      if(learningSubmit.frozen&&!learningSubmit.saved){learningSubmit.error='交卷快照已冻结，请重试提交原成绩';return}
      if (!exam.submitted) {
        const ok = await askConfirm('退出并保存草稿？', '答案、标记、当前题和计时起点会保留；下次从同一试卷入口继续。', '保存并退出')
        if (!ok) return
        if(paceRuntime.enabled)transitionPace(null)
        if (!await leaveLearningExam()) { saveState.value = 'error';updatePaceTarget();return }
        if(paceRuntime.enabled&&!await checkpointPace()){saveState.value='error';updatePaceTarget();return}
      }
      persistExtras()
      props.onExit()
    }

    const onKeydown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        if (settingsOpen.value) { settingsOpen.value=false; return }
        if (zoomSrc.value) { e.preventDefault(); e.stopPropagation(); closeZoom(); return }
        if (dockOpen.value || materialOpen.value) { e.preventDefault(); closeOverlays(); return }
      }
      if (e.key === 'Tab' && zoomSrc.value && zoomPanel.value) {
        e.preventDefault()
        zoomClose.value?.focus()
        return
      }
      const panel = dockOpen.value ? dockPanel.value : materialOpen.value ? materialPanel.value : null
      if (e.key === 'Tab' && panel) {
        const focusable = [...panel.querySelectorAll<HTMLElement>(
          'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])',
        )].filter((el) => el.offsetParent !== null)
        if (!focusable.length) return
        const first = focusable[0]
        const last = focusable[focusable.length - 1]
        if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus() }
        else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus() }
      }
      if (e.altKey && (e.key === 'ArrowLeft' || e.key === 'ArrowRight') && !panel) {
        e.preventDefault()
        go(index.value + (e.key === 'ArrowLeft' ? -1 : 1))
      }
    }

    function updatePaceTarget(){
      if(!paceRuntime.enabled||blocked())return
      transitionPace(document.visibilityState==='hidden'||pacePaused.value||paceSubmitting.value||learningSubmit.frozen||exam.submitted?null:dockOpen.value?'navigation':index.value)
      tickPace(index.value)
    }
    function togglePacePause(){pacePaused.value=!pacePaused.value;updatePaceTarget();void saveNow()}
    async function takePace(){
      if(!window.confirm('接管本场考试并读取服务端最新确认草稿？其他页面将失去控时写入权限，未确认本页编辑不会自动合并。'))return
      loadingPace.value=true
      try{
        const draft=await takeoverPace()
        if(draft&&await (await import('../../features/learning/learning-session')).restoreLearningDraft(draft)){
          loadingPace.value=false;go(exam.position,false);updatePaceTarget()
        }
      }finally{loadingPace.value=false;updatePaceTarget()}
    }
    const onOnline = () => { if (!exam.submitted) scheduleSave();if(paceRuntime.enabled&&!learningSubmit.frozen)void checkpointPace() }
    const onVisibility = () => {
      if(document.visibilityState==='hidden')rememberMaterialReading()
      if(paceRuntime.enabled&&!learningSubmit.frozen){updatePaceTarget();void checkpointPace()}
      if (document.visibilityState === 'hidden' && !exam.submitted&&!learningSubmit.frozen) void saveNow()
    }
    const onBeforeUnload = (event: BeforeUnloadEvent) => {
      rememberMaterialReading()
      if(paceRuntime.enabled&&!exam.submitted&&!learningSubmit.frozen){transitionPace(null);void checkpointPace()}
      if (exam.open && !exam.submitted && exam.settings.createsRecord &&
          (saveState.value === 'saving' || saveState.value === 'error' || !!draftTimer || (paceRuntime.enabled&&paceRuntime.status==='unconfirmed'))) {
        event.preventDefault()
        event.returnValue = ''
      }
    }

    onMounted(async () => {
      const extras = loadSessionExtras(exam.sessionId, defaultMaterialMode(exam.paperTools))
      marked.value = extras.marked.filter((uid) => exam.questions.some((q) => q._uid === uid))
      materialMode.value = extras.materialMode
      materialWidth.value = extras.materialWidth
      if (index.value) void nextTick(() => heading(index.value)?.scrollIntoView?.({ block: 'start' }))
      clock = window.setInterval(() => {
        now.value = Date.now()
        if (deadlineReached() && !autoSubmitted && !exam.submitted&&!blocked()) {
          autoSubmitted = true
          void doSubmit(true)
        }
      }, 1000)
      window.addEventListener('keydown', onKeydown)
      window.addEventListener('online', onOnline)
      document.addEventListener('visibilitychange', onVisibility)
      window.addEventListener('beforeunload', onBeforeUnload)
      let restored=false
      try{
        const controlled=await restorePace(exam.sessionId,questions().map(questionGidOf),paceKnown)
        const {restoreLearningDraft}=await import('../../features/learning/learning-session')
        if(controlled){
          const draft=await readConfirmedPaceDraft()
          if(draft)restored=await restoreLearningDraft(draft)
        }else restored=await restoreLearningDraft()
      }finally{loadingPace.value=false}
      if (restored&&!blocked()) go(exam.position, false)
      updatePaceTarget()
      if(exam.settings.timingEnabled&&exam.settings.durationMin>0&&!learningSubmit.frozen){
        const ms=Math.max(0,(exam.settings.durationMin*60-exam.elapsedSec)*1000-(Date.now()-(exam.activeStartedAt||exam.startedAt)))
        deadlineTimer=window.setTimeout(()=>{if(!blocked()&&!exam.submitted&&!autoSubmitted){autoSubmitted=true;void doSubmit(true)}},ms)
      }
      if(paceRuntime.enabled){
        paceInterval=window.setInterval(()=>{if(document.visibilityState!=='hidden'&&!editsLocked()&&!exam.submitted)void saveNow()},5000)
        paceTickInterval=window.setInterval(updatePaceTarget,250)
      }
    })

    onBeforeUnmount(() => {
      rememberMaterialReading()
      if(paceInterval)window.clearInterval(paceInterval)
      if(paceTickInterval)window.clearInterval(paceTickInterval)
      if(paceRuntime.enabled){transitionPace(null);releasePace()}
      if(deadlineTimer!==undefined)window.clearTimeout(deadlineTimer)
      if (clock) window.clearInterval(clock)
      if (draftTimer) window.clearTimeout(draftTimer)
      stopWatch?.()
      cancelAnimationFrame(frame)
      motion.cancel()
      window.removeEventListener('keydown', onKeydown)
      window.removeEventListener('online', onOnline)
      document.removeEventListener('visibilitychange', onVisibility)
      window.removeEventListener('beforeunload', onBeforeUnload)
    })

    watch(() => exam.answers, scheduleSave, { deep: true })
    watch(() => exam.position, () => {if(!blocked())persistExtras()})
    watch([index,dockOpen],()=>{updatePaceTarget();if(paceRuntime.enabled&&!learningSubmit.frozen)void checkpointPace()},{flush:'sync'})

    const glyph = (q: Question, key: string) => isJudgeQuestionType(q.type)
      ? key === 'A' ? '✓' : key === 'B' ? '✗' : key
      : key

    const longTextBlock = (
      q: Question,
      current: string,
      setValue: (value: string) => void,
      locked: boolean,
      opts: {
        ariaLabel?: string
        labelBase?: string
        placeholder?: string
        minRows?: number
        withPrivateUpload?: boolean
        className?: string
      } = {},
    ) => {
      const rules = longTextRulesFor(q, exam.paperTextConfig)
      const status = longTextStatus(rules, current)
      const limits = longTextLimitsText(rules)
      const hint = longTextHint(rules)
      const warning = longTextWarning(rules, status)
      const english = isEnglishQuestion(q, exam.paperProfile)
      const unit = longTextUnit(rules)
      const attrs = englishInputAttrs(english)
      const placeholder = english
        ? englishWritingPlaceholder()
        : opts.placeholder ?? (rules.mathTask
          ? '请填写解答或证明步骤，交卷后待人工评分。'
          : `请填写${questionLabel(q, TYPE_LABEL[q.type])}答案，交卷后待人工评分。`)
      const ariaLabel = opts.ariaLabel
        ?? `${opts.labelBase ?? questionLabel(q, TYPE_LABEL[q.type])}答案 ${limits || hint}`.trim()
      const commit = (candidate: string, el?: HTMLTextAreaElement | null) => {
        if (!locked && !acceptsLongTextEdit(current, candidate, rules)) {
          toast(`已达字数上限 ${rules.maxChars} ${unit}，本次输入未写入；请先精简`, '')
          if (el) el.value = current
          return
        }
        setValue(candidate)
        scheduleSave()
      }
      return (
        <div class={['le-subjective', opts.className].filter(Boolean).join(' ')}>
          <div class="le-writing-hint">{hint}</div>
          {limits && <div class="le-writing-limits">{limits}</div>}
          {rules.gridPaper
            ? (
              <GridPaperTextarea
                modelValue={current}
                cols={rules.gridCols}
                disabled={locked}
                ariaLabel={ariaLabel}
                placeholder={placeholder}
                plainClass="le-textarea"
                inputAttrs={attrs}
                minRows={Math.max(8, opts.minRows ?? 12)}
                onInput={(value: string, el: HTMLTextAreaElement) => commit(value, el)}
                onBlur={() => void saveNow()}
              />
            )
            : (
              <textarea
                {...attrs}
                class="le-textarea"
                aria-label={ariaLabel}
                rows={opts.minRows ?? (rules.mathTask ? 6 : 9)}
                value={current}
                disabled={locked}
                placeholder={placeholder}
                onInput={(e) => commit((e.target as HTMLTextAreaElement).value, e.target as HTMLTextAreaElement)}
                onBlur={() => void saveNow()}
              ></textarea>
            )}
          <div class="le-count-row">
            <span class="le-count" aria-live="polite">{status.count} {unit}</span>
            <span class="le-count-basis">{longTextBasis(rules)}</span>
          </div>
          {warning ? <div class="le-writing-warning" role="status">{warning}</div> : null}
          {opts.withPrivateUpload && q.type === 'subjective' && privatePractice()
            && <PrivatePageUploader key={q.serverGid} question={q} disabled={locked} />}
        </div>
      )
    }

    const AnswerInput = ({ q }: { q: Question }) => {
      const r = responseOf(q)
      const locked = editsLocked()||pacePaused.value||exam.submitted || (!isClozeQuestion(q)&&!!exam.confirmed[q._uid])
      if (hasChoiceOptions(q.type)) {
        const selected = new Set(r.text.split(',').filter(Boolean))
        const multi = q.type === 'multi' || q.type === 'uncertain'
        return (
          <div class={['le-options', multi && 'is-multi', q.optionLayout === '2x2' && 'is-two']} role={multi ? 'group' : 'radiogroup'} aria-label="作答选项">
            {q.options.filter((o) => o.text.trim()).map((o) => {
              const key = o.key.toUpperCase()
              const on = selected.has(key)
              return (
                <button
                  type="button"
                  class={['le-option', on && 'is-selected']}
                  role={multi ? 'checkbox' : 'radio'}
                  aria-checked={on}
                  disabled={locked}
                  onClick={() => pickOption(q, key)}
                >
                  <span class="le-option-key" aria-hidden="true">{glyph(q, key)}</span>
                  <span class="le-option-text" innerHTML={renderInline(o.text)}></span>
                </button>
              )
            })}
          </div>
        )
      }
      if (q.type === 'fill') {
        const count = expectedBlankCount(q)
        const spec = responseSpec(q)
        const projection=clozeChoices(spec,q),values=fillResponseBlanks(r)
        const poem=poemProjection(spec,q);if(poem&&!exam.submitted)return <PoemInlineControl key={q._uid} projection={poem} values={values} locked={locked} onPick={(i,value)=>{if(editsLocked()||exam.submitted||pacePaused.value)return;r.blanks=values.slice();while(r.blanks.length<poem.ids.length)r.blanks.push("");setBlank(q,i,value)}}/>
        if(projection&&compatibleClozeValues(projection,values)&&!exam.submitted)return <ClozeChoiceControl key={q._uid} projection={projection} values={values} locked={locked} onPick={(i,value)=>{if(editsLocked()||exam.submitted||pacePaused.value)return;r.blanks=values.slice();setBlank(q,i,value)}}/>
        if (isLongTextKind(spec.kind)) {
          return longTextBlock(q, r.blanks[0] ?? r.text, (value) => setBlank(q, 0, value), locked, {
            ariaLabel: '长文填空',
            placeholder: '在此输入作答内容',
            minRows: 6,
          })
        }
        const numeric = spec.kind === 'number' || !!spec.number
        const english = isEnglishQuestion(q, exam.paperProfile)
        const judgeHint = english ? englishJudgeHint(spec) : ''
        const activeBlank = Math.min(Math.max(blankFocus.value[q._uid] ?? 0, 0), Math.max(count - 1, 0))
        return (
          <div class={['le-blanks', count > 1 && 'is-multi']}>
            {Array.from({ length: count }, (_, i) => (
              <label class="le-blank">
                {count > 1 ? <span>第 {i + 1} 空</span> : null}
                <input
                  class="le-input"
                  {...englishInputAttrs(english)}
                  value={r.blanks[i] ?? ''}
                  disabled={locked}
                  inputmode={numeric ? numberInputMode(spec) : undefined}
                  enterkeyhint={count > 1 ? (i < count - 1 ? 'next' : 'done') : undefined}
                  aria-label={count > 1 ? `第 ${i + 1} 空答案` : '填空答案'}
                  placeholder={numeric
                    ? numberInputPlaceholder(spec)
                    : english ? englishBlankPlaceholder(numeric) : '输入答案'}
                  ref={(el: HTMLInputElement | null) => setBlankRef(q, i, el)}
                  onFocus={() => { blankFocus.value = { ...blankFocus.value, [q._uid]: i } }}
                  onKeydown={(e) => {
                    if (e.key === 'Enter' && count > 1 && i < count - 1) {
                      e.preventDefault()
                      focusBlank(q, i + 1)
                    }
                  }}
                  onInput={(e) => setBlank(q, i, (e.target as HTMLInputElement).value)} onBlur={() => void saveNow()}
                />
              </label>
            ))}
            {count > 1 ? (
              <div class="le-blank-nav" role="group" aria-label="空位切换">
                <button type="button" class="ghost le-blank-prev" disabled={locked || activeBlank <= 0}
                  onClick={() => focusBlank(q, activeBlank - 1)}>上一空</button>
                <button type="button" class="ghost le-blank-next" disabled={locked || activeBlank >= count - 1}
                  onClick={() => focusBlank(q, activeBlank + 1)}>下一空</button>
              </div>
            ) : null}
            {english && judgeHint ? <div class="le-input-hint">{judgeHint}</div> : null}
          </div>
        )
      }
      if (q.type === 'match') {
        const scratch=gapScratchFor(q);if(scratch&&!locked)return <SevenGapAnswerControl question={q} response={r} scratch={scratch} locked={locked} onScratch={v=>{updateGapScratch(q,v);scheduleSave()}} onAnswer={()=>void saveNow()}/>
        const items = matchItems(q)
        if (!ordinaryMatchCompatible(items,r)) {
          return <textarea class="le-textarea" aria-label="配对文字作答" rows={5} value={r.text||Object.entries(r.pairs).map(([l,v])=>l+"="+v).join(";")} disabled={locked}
            placeholder="每行输入一组：左项=右项"
            onInput={(e) => { r.pairs={};r.text = (e.target as HTMLTextAreaElement).value; scheduleSave() }} onBlur={() => void saveNow()} />
        }
        return (
          <div class="le-match">
            <div class="le-match-col">
              {items.lefts.map((left) => (
                <button type="button" key={left.id} class={[selectedLeft.value[q._uid] === left.id && 'on', r.pairs[left.id] && 'paired']} aria-pressed={selectedLeft.value[q._uid] === left.id}
                  disabled={locked} onClick={() => togglePair(q, left.id)}>
                  <span innerHTML={renderInline(left.text)}></span>
                  <small>{r.pairs[left.id] ? `已配 ${matchedLabel(items.rights,r.pairs[left.id])}` : '选择右项'}</small>
                </button>
              ))}
            </div>
            <div class="le-match-col">
              {items.rights.map((right) => {
                const owner=occupiedBy(r,right.id)
                return <button type="button" key={right.id} class={owner&&'is-used'} disabled={locked} onClick={() => pairRight(q, right.id)}>
                  <span innerHTML={renderInline(right.text)}></span>
                  {owner&&<small>已用于 {matchedLabel(items.lefts,owner)}{locked?'':'，可改配'}</small>}
                </button>
              })}
            </div>
                        <div class="le-match-footer">
              <button type="button" class="ghost le-unpair" disabled={locked||!r.pairs[selectedLeft.value[q._uid]??'']} onClick={()=>{const left=selectedLeft.value[q._uid];if(left)clearPairs(q,left)}}>解除选中配对</button>
              <button type="button" class="ghost le-clear-pairs" disabled={locked || !Object.keys(r.pairs).length} onClick={()=>clearPairs(q)}>清除配对</button>
            </div>
          </div>
        )
      }
      if(q.type==='order') return <OrderAnswerControl question={q} response={r} locked={locked} onChange={instant=>{if(instant)void saveNow();else scheduleSave()}}/>
      if(canTranslateBySentence(q,r.text))return <div class="le-subjective"><TranslationSentenceControl question={q} value={r.text} config={exam.paperTextConfig} locked={locked} onInput={value=>{if(!locked){r.text=value;scheduleSave()}}} onBlur={()=>void saveNow()}/>{q.type==='subjective'&&privatePractice()&&<PrivatePageUploader key={q.serverGid} question={q} disabled={locked}/>}</div>
      return longTextBlock(q, r.text, (value) => { r.text = value }, locked, {
        labelBase: questionLabel(q, TYPE_LABEL[q.type]),
        withPrivateUpload: true,
      })
    }

    const ScratchPad = ({ q }: { q: Question }) => {
      const r = responseOf(q)
      const locked = editsLocked() || pacePaused.value || exam.submitted || (!isClozeQuestion(q)&&!!exam.confirmed[q._uid])
      return (
        <div class="le-scratch">
          <div class="le-scratch-head">
            <b>草稿纸</b>
            <span class="mini-hint">只用于演算，不计分、不进入答案</span>
            <button type="button" class="ghost sm le-scratch-clear" disabled={locked || !(r.scratch ?? '').trim()}
              onClick={() => { r.scratch = ''; void saveNow() }}>清空</button>
          </div>
          <textarea
            class="le-textarea le-scratch-input"
            rows={4}
            aria-label="草稿纸"
            value={r.scratch ?? ''}
            disabled={locked}
            placeholder="在这里写演算过程，随本题保存"
            onInput={(e) => { r.scratch = (e.target as HTMLTextAreaElement).value; scheduleSave() }}
            onBlur={() => void saveNow()}
          ></textarea>
        </div>
      )
    }

    const Solution = ({ q }: { q: Question }) => {
      const result = exam.results.find((r) => r.question._uid === q._uid) ?? exam.confirmedResults[q._uid]
      const r = responseOf(q)
      const keys = normKeys(q.type, q.answer)
      const userKeys = normKeys(q.type, r.text)
      return (
        <section class="le-solution" aria-label="答案与解析">
          <div class={['le-result', result?.pendingReview || result?.pending ? 'is-pending' : result?.correct ? 'is-correct' : result?.partial ? 'is-partial' : !result || !isAnswered(q,r) ? 'is-neutral' : 'is-wrong']}>
            <b>{result?.pendingReview ? '待人工评分' : result?.pending ? '待补答案' : !result ? '参考答案' : !isAnswered(q,r) ? '未作答' : result.correct ? '回答正确' : result.partial ? '部分正确' : '回答错误'}</b>
            {result ? <span>得分 {Number(result.earned.toFixed(2))} / {Number(result.full.toFixed(2))}</span> : null}
          </div>
          {hasChoiceOptions(q.type)
            ? <><div class="le-revealed-options" innerHTML={optionListHtml(q, { keys, userKeys })}></div><div class="le-answer-grid learner-answer-line"><div class="is-right"><span>正确答案</span><strong>{answerText(q.type,q.answer)||'待补答案'}</strong></div><div class={['is-mine',result?.correct&&'is-correct',result?.partial&&'is-partial',result&&!result.correct&&!result.partial&&!result.pending&&!result.pendingReview&&isAnswered(q,r)&&'is-wrong']}><span>你的答案</span><strong>{answerText(q.type,r.text)||'未作答'}</strong></div></div></>
            : (
              <div class="le-answer-grid">
                <div><span>你的答案</span><strong>{q.type === 'match' ? Object.entries(r.pairs).map(([l,v])=>`${l} → ${v}`).join('；') || r.text || '未作答' : q.type === 'order' ? r.order.join('、') || r.text || '未作答' : q.type === 'fill' ? (isAnswered(q,r) ? r.blanks.map((b,i)=>`第 ${i+1} 空：${b||'未答'}`).join('；') || r.text : '未作答') : r.text || '未作答'}</strong></div>
                <div><span>{q.type === 'subjective' ? '评分依据 / 参考答案' : '正确答案'}</span><strong>{answerText(q.type, q.answer) || referenceAnswerFallback(q)}</strong></div>
              </div>
            )}
          {q.analysis.trim() ? <details open class="le-analysis"><summary>解析</summary><div innerHTML={renderMaterial(q.analysis)}></div></details> : null}
          {q.knowledge.trim() ? <div class="le-knowledge">知识点：{q.knowledge}</div> : null}
        </section>
      )
    }

    const visibleMaterial = (q: Question) => {
      if (exam.submitted || canShowAnswer(q)) return q.material
      const projection=sevenGapProjection(q), scratch=gapScratchFor(q)
      return projection&&scratch?.mode==='paragraph' ? projection.paragraphs[projection.paragraphByGap[scratch.gap]] : q.material
    }
    const Material = ({ q, popup = false }: { q: Question; popup?: boolean }) => (
      <div class={['le-material', popup && 'is-popup']}>
        <div class="le-material-head">
          <b>材料</b>
          <span>材料与子题联动</span>
          {!popup
            ? <button class="ghost sm learner-icon-button" title="放大 / 弹出材料" aria-label="放大 / 弹出材料" onClick={() => openOverlay('material')}><LearnerIconLabel name="expand" label="放大 / 弹出"/></button>
            : <button class="icon-btn" aria-label="关闭材料" onClick={closeOverlays}>×</button>}
        </div>
        <div class="le-material-body" innerHTML={renderMaterial(visibleMaterial(q))}
          onClick={(e) => {
            const img = (e.target as HTMLElement).closest('img')
            if (img?.getAttribute('src')) {
              zoomReturnFocus.value = document.activeElement instanceof HTMLElement ? document.activeElement : null
              zoomSrc.value = img.getAttribute('src') ?? ''
              void nextTick(() => zoomClose.value?.focus())
            }
          }}></div>
      </div>
    )

    return () => {
      if (!exam.open || !question.value) return null
      const q = question.value
      const i = index.value
      const saveText = saveState.value === 'saving'
        ? '正在保存…'
        : saveState.value === 'error'
          ? '草稿保存失败'
          : saveState.value === 'offline'
            ? '离线，答案已暂存本机'
            : lastSavedAt.value ? '草稿已保存到本机' : '答案自动保存'
      const view = (
        <div class={['learning-exam paper-theme', `reading-${readingMode.value}`]} style={{'--le-reading-size':`${fontSize.value}px`} as Record<string,string>} role="dialog" aria-modal="true" aria-label={exam.title}>
          <header class="le-header">
            <div class="le-head-left">
              <button class="le-exit learner-icon-button" onClick={() => void exit()} title="退出并保存草稿" aria-label="退出并保存草稿">
                <LearnerIconLabel name="back" label="退出"/>
              </button>
              <div class="le-title">
                <b>{exam.paperName || exam.title}</b>
                <span>{PRESET_LABEL[exam.preset]} · 第 {i + 1} / {questions().length} 题</span>
              </div>
            </div>
            <div class={['le-timer', timeUrgent.value && 'is-urgent']} aria-live={timeUrgent.value ? 'assertive' : 'off'}>
              <span>{remaining.value === null ? '用时' : '剩余'}</span>
              <b>{clockText.value}</b>
            </div>
            <div class="le-head-actions">
              <span class={['le-save', `is-${saveState.value}`]} title={exam.draftError || saveText}>
                <i aria-hidden="true"></i>{saveText}
              </span>
              <button class="ghost le-top-card learner-icon-button" onClick={()=>openOverlay('dock')} title="打开答题卡" aria-label="打开答题卡"><LearnerIconLabel name="grid" label="答题卡"/></button>
              <div class="le-settings-wrap">
                <button class="ghost le-settings-btn learner-icon-button" aria-expanded={settingsOpen.value} title="显示设置" aria-label="显示设置" onClick={()=>{settingsOpen.value=!settingsOpen.value}}><LearnerIconLabel name="gear" label="显示设置"/></button>
                {settingsOpen.value ? <div class="le-settings" role="group" aria-label="答题设置">
                <div><b>阅读字号</b><span>{[14,15,19].map(size=><button class={fontSize.value===size?'on':''} onClick={()=>setFontSize(size)}>{size===14?'小':size===15?'中':'大'}</button>)}</span></div>
                <div><b>浏览方式</b><span><button class={readingMode.value==='single'?'on':''} onClick={()=>setReadingMode('single')}>单题</button><button class={readingMode.value==='multi'?'on':''} onClick={()=>setReadingMode('multi')}>多题</button></span></div>
                <div><b>显示模式</b><button onClick={toggleTheme}>{theme.mode==='dark'?'白天':'夜间'}</button></div>
              <label class="le-auto-next" title="答对后自动进入下一题">
                <input type="checkbox" checked={autoNext.value}
                  onChange={(e) => setAutoNext((e.target as HTMLInputElement).checked)} />
                <span>自动下一题</span>
              </label></div> : null}</div>
              <button class="primary le-submit" disabled={learningSubmit.busy}
                onClick={() => void doSubmit()}>
                {learningSubmit.busy ? '提交中…' : exam.submitted ? '重新提交' : '交卷'}
              </button>
            </div>
          </header>
          {paceRuntime.enabled?<section class="pace-live" aria-label="模块控时">
            <span><b>{paceRuntime.sectionName||'控时'}</b> · 剩余 {paceRuntime.remainingMs<0?'−':''}{formatDuration(Math.ceil(Math.abs(paceRuntime.remainingMs)/1000))}</span>
            <span>有效 {(paceRuntime.activeMs/1000).toFixed(1)} 秒 · 导航 {(paceRuntime.navigationMs/1000).toFixed(1)} 秒</span>
            <button class="ghost sm" disabled={blocked()} onClick={togglePacePause}>{pacePaused.value?'恢复控时':'暂停控时'}</button>
            {paceRuntime.warning?<span role="status">{paceRuntime.warning}</span>:null}
            {paceRuntime.error?<span role="alert">{paceRuntime.error}</span>:null}
            {blocked()?<div class="pace-blocker" role="alertdialog" aria-label="控时接管">
              <p>{loadingPace.value?'正在读取已确认控时检查点':'本页没有控时写入权限，请接管或返回题库。'}</p>
              <button disabled={loadingPace.value} onClick={()=>void takePace()}>接管此场考试</button>
              <button onClick={props.onExit}>返回题库</button>
            </div>:null}
          </section>:null}

          {h('div',{class:'le-alert is-error',role:'alert',style:{display:exam.draftError||learningSubmit.error?undefined:'none'}},[
            h('span',learningSubmit.error||exam.draftError),
            h('button',{class:'ghost sm',disabled:learningSubmit.busy,onClick:()=>void ((exam.submitted||learningSubmit.frozen)?doSubmit():saveNow())},(exam.submitted||learningSubmit.frozen)?'重试提交':'重试保存')
          ])}
          {h('div',{class:'le-alert',role:'status',style:{display:exam.submitted&&!learningSubmit.error?undefined:'none'}},'已交卷。'+(exam.summary?.pendingReview?`${exam.summary.pendingReview} 题待人工评分，当前成绩为 provisional。`:'正在打开成绩报告…'))}
          <div class={['le-body', q.material.trim() && 'has-material', `material-${materialMode.value}`]}
            style={{ '--le-material-width': `${materialWidth.value}%` } as Record<string, string>}>
            <main class="le-question-column" ref={column} onScroll={trackScroll}
              onPointerdown={allowUserScroll} onWheel={allowUserScroll}
              onKeydown={e => {
                if (!e.altKey && ['ArrowUp', 'ArrowDown', 'PageUp', 'PageDown', 'Home', 'End', ' '].includes(e.key)) allowUserScroll()
              }}>
              {shownQuestions.value.map(({q, i}) => {
                const chapter = chapters.value.find(ch => ch.start === i)
                const activate = () => {
                  if (index.value !== i) {
                    motion.cancel()
                    markExamPosition(i)
                  }
                }
                return <section class="le-block" key={q._uid} data-position={i}
                  onPointerdown={activate} onFocusin={activate}>
                  {chapter && chapter.name !== '未分章' &&
                    <div class="le-chapter" innerHTML={chapterHtml(chapter.name, chapter.end - chapter.start + 1)} />}
                  {q.material.trim() && (materialMode.value === 'stack' || readingMode.value === 'single') && (readingMode.value === 'single' || i===0 || questions()[i-1]?.material.trim()!==q.material.trim()) ? <div class="le-inline-material"><Material q={q} /></div> : null}
                  <article class="le-question">
                <div class="le-question-head">
                  <h2 tabindex={-1}>
                    <span class="le-q-no">{i + 1}.</span>
                    <span class="le-q-type">{questionLabel(q, TYPE_LABEL[q.type])}</span>
                    {Number(q.score) > 0 ? <span class="le-q-score">{q.score} 分</span> : null}
                  </h2>
                  <div class="le-q-actions">
                    <button class={['le-tool learner-icon-button', isMarked(q) && 'is-on']} aria-pressed={isMarked(q)}
                      title={isMarked(q) ? "取消标记本题" : "标记本题"} aria-label={isMarked(q) ? "取消标记本题" : "标记本题"} onClick={() => toggleMark(q)}>
                      <LearnerIconLabel name="pin" label={isMarked(q) ? '已标记' : '标记'}/>
                    </button>
                    <button class={['le-tool learner-icon-button', isFavoriteQuestion(q) && 'is-on']} aria-pressed={isFavoriteQuestion(q)}
                      title={isFavoriteQuestion(q) ? "取消收藏本题" : "收藏本题"} aria-label={isFavoriteQuestion(q) ? "取消收藏本题" : "收藏本题"} onClick={() => toggleFavorite(q)}>
                      <LearnerIconLabel name="star" label={isFavoriteQuestion(q) ? '已收藏' : '收藏'}/>
                    </button>
                    <button class="le-tool learner-icon-button" title="编辑本题笔记" aria-label="编辑本题笔记" onClick={() => void editNote(q)}>
                      <LearnerIconLabel name="pen" label="笔记"/>
                    </button>
                    {q.material.trim() ? <button class="le-tool le-material-toggle learner-icon-button" title={materialMode.value === "split" ? "材料置顶" : "材料分屏"} aria-label={materialMode.value === "split" ? "材料置顶" : "材料分屏"}
                      onClick={() => {
                        motion.cancel()
                        const next = materialMode.value === 'split' ? 'stack' : 'split'
                        materialMode.value = next
                        persistExtras()
                      }}>
                      <LearnerIconLabel name={materialMode.value === 'split' ? "stack" : "split"} label={materialMode.value === 'split' ? '材料置顶' : '材料分屏'}/>
                    </button> : null}
                    {exam.paperTools.scratch ? <button class={['le-tool le-scratch-toggle learner-icon-button', scratchOpenUid.value === q._uid && 'is-on']}
                      aria-pressed={scratchOpenUid.value === q._uid} title="草稿纸（不计分）" aria-label="草稿纸"
                      onClick={() => { scratchOpenUid.value = scratchOpenUid.value === q._uid ? null : q._uid }}>
                      <span>草稿</span>
                    </button> : null}
                    {exam.paperTools.calculator ? <button class={['le-tool le-calc-toggle learner-icon-button', calcOpen.value && 'is-on']}
                      aria-pressed={calcOpen.value} title="计算器" aria-label="计算器"
                      onClick={() => { calcOpen.value = !calcOpen.value }}>
                      <span>计算</span>
                    </button> : null}
                  </div>
                </div>
                {!exam.submitted&&poemProjection(responseSpec(q),q)?null:<div class="le-stem" innerHTML={renderStem(q.stem) || '<span class="pv-ph">（题干为空）</span>'} onClick={e=>{const img=(e.target as HTMLElement).closest('img'); if(img?.getAttribute('src')){zoomReturnFocus.value=document.activeElement instanceof HTMLElement?document.activeElement:null;zoomSrc.value=img.getAttribute('src')??'';void nextTick(()=>zoomClose.value?.focus())}}}></div>}
                {h('div',{style:{display:'contents'}},!((exam.submitted || canShowAnswer(q)) && hasChoiceOptions(q.type))?[h(AnswerInput,{q})]:[])}
                {isClozeQuestion(q) && !exam.submitted
                  ? <div class="le-cloze-status" role="status">{clozeStatusText(q, responseOf(q))}</div>
                  : null}
                {exam.paperTools.scratch && scratchOpenUid.value === q._uid ? h(ScratchPad, { q }) : null}
                {q.note ? <div class="le-note"><b>我的笔记</b><p>{q.note}</p></div> : null}
                {!exam.submitted && !(privatePractice()&&q.type==='subjective') && needsQuestionConfirmation(q)
                  ? <div class="le-confirm">
                      <button class="primary" onClick={() => doConfirm(q)}>确认本题</button>
                      <span>确认后显示答案与解析；考试模式不显示此操作。</span>
                    </div>
                  : null}
                {h('div',{style:{display:'contents'}},exam.submitted||canShowAnswer(q)?[h(Solution,{q})]:[])}
              </article>
                </section>
              })}
              <nav class="le-pager" aria-label="题目导航">
                <button class="ghost" disabled={i === 0} onClick={() => go(i - 1)}>上一题</button>
                <span>{i + 1} / {questions().length} · 已答 {answeredCount.value}</span>
                {i === questions().length - 1
                  ? <button class="primary" disabled={learningSubmit.busy} onClick={() => void doSubmit()}>交卷</button>
                  : <button class="primary" onClick={() => go(i + 1)}>下一题</button>}
              </nav>
            </main>

            {q.material.trim() && materialMode.value === 'split'
              ? <aside class="le-material-column" aria-label="材料栏">
                  <Material q={q} />
                  <label class="le-split-resize">材料宽度
                    <input type="range" min={28} max={60} value={materialWidth.value}
                      onInput={(e) => {
                        materialWidth.value = Number((e.target as HTMLInputElement).value)
                        persistExtras()
                      }} />
                  </label>
                </aside>
              : null}
          </div>

          <footer class="le-footer le-bottom-nav" aria-label="答题快捷导航">
            <button class="ghost le-footer-prev learner-icon-button" disabled={i === 0} onClick={() => go(i - 1)} title="上一题（Alt + 左方向键）"
              aria-label="上一题（Alt + 左方向键）">
              <LearnerIconLabel name="back" label="上一题"/>
            </button>
            <div class="le-footer-center">
              <div class="le-footer-buttons">
                {q.material.trim() ? (
                  <button class="le-sheet-button le-mobile-material learner-icon-button" onClick={() => openOverlay('material')}
                    title="打开材料" aria-label="打开材料" aria-haspopup="dialog">
                    <LearnerIconLabel name="book" label="材料"/>
                  </button>
                ) : null}
                <button class="le-sheet-button le-dock-open" onClick={() => openOverlay('dock')} aria-haspopup="dialog"
                  aria-label={`打开答题卡，当前第 ${i + 1} 题，已答 ${answeredCount.value} 题`}>
                  <LearnerGlyph name="grid"/><span class="le-sheet-label learner-icon-label">答题卡</span>
                  <b>{isClozeQuestion(q) ? `第${i + 1}题` : `${i + 1}/${questions().length}`}</b><LearnerGlyph name="up"/>
                </button>
              </div>
              <div class="le-legend" aria-label="答题卡图例">
                <span><i class="is-current"></i>当前</span>
                <span><i class="is-answered"></i>已答</span>
                <span><i class="is-blank"></i>未答</span>
                <span><i class="is-marked"></i>标记</span>
                <span><i class="is-pending"></i>待评</span>
              </div>
            </div>
            {i === questions().length - 1 ? (
              <button class="primary le-footer-next" disabled={learningSubmit.busy} onClick={() => void doSubmit()}>
                {learningSubmit.busy ? '提交中…' : '交卷'}
              </button>
            ) : (
              <button class="primary le-footer-next learner-icon-button" onClick={() => go(i + 1)} title="下一题（Alt + 右方向键）"
                aria-label={`下一题（Alt + 右方向键）`}>
                <LearnerIconLabel name="next" label="下一题"/>
              </button>
            )}
          </footer>

          {dockOpen.value ? (
            <div class="le-overlay-mask" onPointerdown={(e) => { if (e.target === e.currentTarget) closeOverlays() }}>
              <section ref={dockPanel} class="le-sheet-panel" role="dialog" aria-modal="true" aria-label="答题卡">
                <header><h3>答题卡</h3><button class="icon-btn" aria-label="关闭答题卡" onClick={closeOverlays}>×</button></header>
                <div class="le-dock-tools">
                  <div class="le-quick-filters" role="group" aria-label="按作答状态筛选答题卡">
                    {([
                      ['all', '全部', questions().length], ['answered', '已答', answeredCount.value],
                      ['unanswered', '未答', questions().length - answeredCount.value],
                      ['marked', '标记', marked.value.length], ['pending', '待评', pendingCount.value],
                    ] as const).map(([value, label, count]) => (
                      <button type="button" class={dockFilter.value === value ? 'on' : ''}
                        data-count={count} aria-label={`${label} ${count} 题`}
                        aria-pressed={dockFilter.value === value}
                        onClick={() => { dockFilter.value = value }}>{label}</button>
                    ))}
                  </div>
                  {modules.value.length > 1 ? (
                    <label class="le-module-filter">模块
                      <select value={dockModule.value} onChange={(e) => { dockModule.value = (e.target as HTMLSelectElement).value }}>
                        <option value="all">全部模块</option>
                        {modules.value.map((m) => <option value={m}>{m}</option>)}
                      </select>
                    </label>
                  ) : null}
                </div>
                {filteredIndices.value.length === 0 ? (
                  <div class="le-dock-empty" role="status">
                    <p>当前筛选下没有题目。</p>
                    <button class="ghost sm" onClick={() => { dockFilter.value = 'all'; dockModule.value = 'all' }}>清除筛选</button>
                  </div>
                ) : null}
                <div ref={dockGrid} class="le-sheet-grid" aria-live="polite">
                  {filteredIndices.value.map((actual) => {
                    const item = questions()[actual]
                    const answered = complete(item)
                    const partial = !answered && isClozeQuestion(item) && isTextAnswered(item, responseOf(item))
                    const isPending = exam.results.some((r) => r.question._uid === item._uid && r.pendingReview)
                      || (item.type === 'subjective' && exam.confirmed[item._uid])
                    const isMark = isMarked(item)
                    const chapter=chapters.value.find(ch=>ch.start<=actual && ch.end>=actual)
                    const previous=filteredIndices.value[filteredIndices.value.indexOf(actual)-1]
                    return (<>
                      {chapter && chapter.name!=='未分章' && (previous===undefined || previous<chapter.start) ? <h4 class="le-dock-chapter">{chapter.name}</h4>:null}
                      <button
                        key={item._uid}
                        class={['le-cell', answered ? 'is-answered' : 'is-blank',
                          actual === i && 'is-current', isMark && 'is-marked', isPending && 'is-pending']}
                        aria-label={`第 ${actual + 1} 题，${isPending ? '待评分' : partial ? '部分完成' : answered ? '已作答' : '未作答'}${isMark ? '，已标记' : ''}${actual === i ? '，当前题' : ''}`}
                        aria-current={actual === i ? 'step' : undefined}
                        onClick={() => go(actual)}
                      >
                        <span>{actual + 1}</span>
                        {isMark ? <small>标</small> : isPending ? <small>待</small> : partial ? <small>缺</small> : null}
                      </button></>
                    )
                  })}
                </div>
                <div class="le-sheet-legend">
                  <span><i class="is-current"></i>当前题</span>
                  <span><i class="is-answered"></i>已作答</span>
                  <span><i class="is-blank"></i>未作答</span>
                  <span><i class="is-marked"></i>标记（角标“标”）</span>
                  <span><i class="is-pending"></i>待评分（角标“待”）</span>
                </div>
                <footer>
                  {nextBlank.value >= 0
                    ? <button class="ghost le-next-blank" title="在全卷中查找下一道未答题" onClick={() => go(nextBlank.value)}>下一未答</button>
                    : <button class="ghost" onClick={closeOverlays}>继续作答</button>}
                  <button class="primary" disabled={learningSubmit.busy} onClick={() => void doSubmit()}>
                    {learningSubmit.busy ? '提交中…' : `交卷（${questions().length - answeredCount.value} 题未答）`}
                  </button>
                </footer>
              </section>
            </div>
          ) : null}

          {materialOpen.value && q.material.trim() ? (
            <div class="le-overlay-mask" onPointerdown={(e) => { if (e.target === e.currentTarget) closeOverlays() }}>
              <section ref={materialPanel} class="le-material-dialog" role="dialog" aria-modal="true" aria-label="材料">
                <Material q={q} popup />
              </section>
            </div>
          ) : null}

          {calcOpen.value ? <ExamCalculator onClose={() => { calcOpen.value = false }} /> : null}

          {zoomSrc.value ? (
            <div ref={zoomPanel} class="le-zoom" role="dialog" aria-modal="true" aria-label="图片放大"
              onPointerdown={(e) => { if (e.target === e.currentTarget) closeZoom() }}>
              <button ref={zoomClose} class="icon-btn" aria-label="关闭放大图片" onClick={() => closeZoom()}>×</button>
              <img src={api.imgUrl(zoomSrc.value)} alt="材料图片放大" />
            </div>
          ) : null}
        </div>
      )
      // A frozen submission changes several conditional fragments together. Disable
      // block-child shortcuts for this terminal state so Vue diffs the actual DOM anchors.
      if(learningSubmit.frozen||exam.submitted){const vnode=view as unknown as VNode & {dynamicChildren:VNode[]|null};vnode.patchFlag=-2;vnode.dynamicChildren=null}
      return view
    }
  },
})
