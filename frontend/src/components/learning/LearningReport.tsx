import {frozenWritingWordReview} from '../../shared/domain/longText'
import {frozenNumericReview} from '../../shared/domain/numeric-review'
import {frozenScratchReview} from '../../shared/domain/frozen-scratch-review'
import {readableTranslation,frozenTranslationRows} from '../../shared/domain/translation-sentences'
import {frozenStructuredLabels} from '../../shared/domain/frozen-structured-review'
import { LearnerGlyph, LearnerIconLabel } from './LearnerIcon'
import PrivateRecordTransferPanel from '../grading/PrivateRecordTransferPanel'
import {observeStudyGeneration} from '../../features/learning/study-recovery'
import {webState,flushWebState} from '../../shared/api/web-state'
import StudyExportPanel from './StudyExportPanel'
import {makeStudyExportRequest,type StudyExportRef} from '../../features/learning/study-export-client'
import {loadServerSession,request} from '../../shared/api/server-api'
import {activeStudyRequest,studyOwner} from '../../features/learning/study-space'
import PaceReportPanel from './PaceReportPanel'
import {loadPaceResult,type PaceResult,type PaceVersion} from '../../features/learning/pace-learning'
import {
  computed, defineComponent, nextTick, onBeforeUnmount, onMounted, ref, watch,
} from 'vue'
import AiExplainDialog from '../grading/AiExplainDialog'
import LearningGrading from './LearningGrading'
import LearningGradingBatch from './LearningGradingBatch'
import VisualImageReview from './VisualImageReview'
import VisualCubeReview from './VisualCubeReview'
import VisualMeshReview from './VisualMeshReview'
import MaterialEvidenceReview from './MaterialEvidenceReview'
import type { PropType } from 'vue'
import type { Question, QuestionType } from '../../types'
import { answerToQuestion } from '../../features/learning/learning-model'
import { createQuestionMotion } from '../../features/learning/question-motion'
import { referenceAnswerFallback } from '../../shared/domain/spec'
import { renderInline, renderMaterial, renderStem } from '../../shared/render/markdown'
import { theme, toggleTheme } from '../../shared/ui/theme'
import { answerText, normKeys, optionListHtml, questionLabel, hasChoiceOptions } from '../../shared/render/qview'
import { askText, toast, TYPE_LABEL } from '../../features/editor/paper-store'
import { api } from '../../shared/api/api'
import {
  appendManualAction, loadReviewData, projectReviewStates, questionGidOf, reviewUi,
  setFavoriteByGid,
} from '../../features/learning/review'
import { learningApi } from '../../features/learning/learning-api'
import { downloadAttemptPackage } from '../../features/exam/attempt-package'
import {
  ANSWER_STATUS_TEXT, answerStatus, filterReportAnswers, formatDuration,
  isHumanRevised, moduleStatistics, summarizeLearningRecord,
} from '../../features/learning/learning-model'
import type {
  AnswerFilter, LearningAnswer, LearningRecord,
} from '../../features/learning/learning-model'

/** 报告与逐题复盘：只读服务端有效成绩；待评/缺快照都明确区分，不显示成最终错误。 */
export default defineComponent({
  name: 'LearningReport',
  props: {
    initialGid: { type: String, default: '' },
    initialNumericId: { type: Number, default: 0 },
    initialPosition: { type: Number, default: 0 },
    onBack: { type: Function as PropType<() => void>, required: true },
    onPractice: {
      type: Function as PropType<(questions: Question[], title: string, wrongOnly: boolean) => void>,
      required: true,
    },
    onOpenRecord: { type: Function as PropType<(gid: string) => void>, default: () => {} },
  },
  setup(props) {
    const explain = ref<Question | null>(null)
    const record = ref<LearningRecord | null>(null)
    const loading = ref(false)
    const error = ref('')
    const filter = ref<AnswerFilter>('all')
    const position = ref(Math.max(0, props.initialPosition))
    const motion = createQuestionMotion()
    const onlyFilteredNavigation = ref(false)
    const listOpen = ref(false)
    const displayMode=ref<'single'|'multi'>('multi')
    const splitMaterial=ref(false)
    const readingSize=ref(15)
    const settingsOpen=ref(false)
    const imageZoom=ref('')
    const zoomClose=ref<HTMLElement|null>(null)
    let zoomReturn:HTMLElement|null=null
    const closeImage=()=>{imageZoom.value='';void nextTick(()=>zoomReturn?.focus())}
    const openImage=(e:MouseEvent)=>{const img=(e.target as HTMLElement).closest('img');if(img?.src){zoomReturn=document.activeElement instanceof HTMLElement?document.activeElement:null;imageZoom.value=img.src;void nextTick(()=>zoomClose.value?.focus())}}
    try { displayMode.value=webState.getItem('qbank.learning.report.reading')==='single'?'single':'multi'; const n=Number(webState.getItem('qbank.learning.report.font')); if([14,15,19].includes(n)) readingSize.value=n } catch { /* private storage */ }
    function setDisplay(mode:'single'|'multi') {motion.cancel();displayMode.value=mode;try{webState.setItem('qbank.learning.report.reading',mode)}catch{ /* private storage */ };void nextTick(()=>currentHeading.value?.scrollIntoView?.({block:'start'}))}
    function changeSize(n:number){readingSize.value=n;try{webState.setItem('qbank.learning.report.font',String(n))}catch{ /* private storage */ }}
    const syncing = ref(false)
    const lastSynced = ref(0)
    const noteSaving = ref(false)
    let timer: number | undefined
    let cursor = '0'

    const exportSupported=ref(false),exportOpen=ref(false),exportNotice=ref('')
    const exportSelection=ref<{reference:StudyExportRef;title:string}[]>([])
    const exportJobId=ref('')
    const exportSession=loadServerSession(),exportOwner=exportSession?studyOwner(exportSession):''
    const exportActive=()=>!!exportSession&&activeStudyRequest(exportSession,exportOwner)
    const exportRefs=computed(()=>exportSelection.value.map(x=>x.reference))
    async function initStudyExport(){
      if(!exportSession?.accountId)return
      try{
        const capabilities=await request<{studyFeatures?:{studyExports?:boolean}}>(exportSession,'/v1/sync/status')
        if(exportActive())observeStudyGeneration(exportSession,capabilities)
        if(!exportActive()||!capabilities.studyFeatures?.studyExports)return
        exportSupported.value=true
        const saved=JSON.parse(webState.getItem('study-export-selection-v1')||'[]')
        if(Array.isArray(saved)&&saved.length){
          const refs=makeStudyExportRequest('redo-paper',saved.map(x=>x.reference)).refs
          exportSelection.value=refs.map((reference,i)=>({reference,title:String(saved[i].title||reference.recordGid).slice(0,200)}))
        }
        exportJobId.value=webState.getItem('study-export-job-v1')||''
      }catch{
        exportNotice.value='选材尚未完整读取，请检查服务或重新打开报告。'
      }
    }
    async function persistStudyExport(){
      if(!exportSupported.value||!exportActive())return
      try{
        webState.setItem('study-export-selection-v1',JSON.stringify(exportSelection.value))
        if(exportJobId.value)webState.setItem('study-export-job-v1',exportJobId.value)
        else webState.removeItem('study-export-job-v1')
        await flushWebState()
        if(exportActive())exportNotice.value='选材与作业标识已确认保存。本次跨卷选材 '+exportSelection.value.length+' 项。'
      }catch{exportNotice.value='选材或作业标识尚未确认保存，离开页面前请重试。'}
    }
    function addStudyAnswers(answers:LearningAnswer[],allowFallback=false){
      const source=record.value;if(!source||!exportActive()||!exportSupported.value)return
      let added=0,missing=0
      for(const a of answers){
        if(exportSelection.value.length>=1000)break
        let contentRev=a.snapshotSourceQuestionRev,fingerprint=a.snapshotFingerprint,useCurrentIfMissing=false
        if(!a.hasSnapshot||contentRev===undefined||!fingerprint){
          if(!allowFallback||a.currentQuestionRev===undefined||!a.currentQuestionFingerprint){missing++;continue}
          if(!window.confirm('第 '+a.no+' 题无完整历史快照。明确使用当前题面（不保证与原卷相同）？')){missing++;continue}
          contentRev=a.currentQuestionRev;fingerprint=a.currentQuestionFingerprint;useCurrentIfMissing=true
        }
        const reference:StudyExportRef={recordGid:source.gid,recordRev:source.rev,position:a.position,
          questionGid:a.gid,contentRev,snapshotFingerprint:fingerprint,useCurrentIfMissing}
        try{makeStudyExportRequest('redo-paper',[reference])}catch{missing++;continue}
        const existing=exportSelection.value.findIndex(x=>x.reference.recordGid===reference.recordGid&&x.reference.position===reference.position)
        if(existing>=0){
          const old=exportSelection.value[existing]!.reference
          if(JSON.stringify(old)!==JSON.stringify(reference)&&window.confirm('该题次已有不同的选材版本。是否替换选材引用？不会修改原记录。'))exportSelection.value[existing]={reference,title:source.name||source.paperName}
          continue
        }
        exportSelection.value.push({reference,title:source.name||source.paperName});added++
      }
      exportNotice.value='已加入 '+added+' 项'+(missing?'，另 '+missing+' 项缺少可用历史快照，请逐题核对':'')
      exportOpen.value=true;void persistStudyExport()
    }

    const paceResult=ref<PaceVersion<PaceResult>|null>(null)
    const pacePending=ref('')
    async function refreshPace(gid:string){try{const result=await loadPaceResult(gid);if(record.value?.gid===gid){paceResult.value=result.result;pacePending.value=result.pending}}catch{/* ordinary report remains usable */}}
    const summary = computed(() => record.value ? summarizeLearningRecord(record.value) : null)
    const modules = computed(() => record.value ? moduleStatistics(record.value) : [])
    const favoriteSet = computed(() => new Set(reviewUi.favoriteGids))
    const filtered = computed(() => record.value
      ? filterReportAnswers(record.value.answers, filter.value, favoriteSet.value)
      : [])
    const current = computed(() => {
      if (!record.value?.answers.length) return null
      return record.value.answers[Math.min(position.value, record.value.answers.length - 1)] ?? null
    })
    const visibleAnswers = computed(() => {
      if (displayMode.value==='single') return current.value && filtered.value.some(a=>a.position===current.value?.position) ? [current.value] : []
      if (!splitMaterial.value || !current.value?.material.trim()) return filtered.value
      const material=current.value.material.trim()
      const answers=record.value?.answers??[]
      const at=answers.findIndex(a=>a.position===current.value?.position)
      let start=at,end=at
      while(start>0&&answers[start-1]?.material.trim()===material)start--
      while(end<answers.length-1&&answers[end+1]?.material.trim()===material)end++
      const allowed=new Set(answers.slice(start,end+1).map(a=>a.position))
      return filtered.value.filter(a=>allowed.has(a.position))
    })
    const currentIndex = computed(() => record.value?.answers.findIndex((a) => a.gid === current.value?.gid) ?? -1)
    const filteredPosition = computed(() => filtered.value.findIndex((a) => a.position === current.value?.position))
    const currentInFilter = computed(() => filteredPosition.value >= 0)
    const visiblePositions = computed(() => new Set(filtered.value.map(a => a.position)))
    const positionLabel = computed(() => filter.value === 'all'
      ? `第 ${currentIndex.value + 1} 题，共 ${record.value?.answers.length ?? 0} 题`
      : `筛选结果 ${currentInFilter.value ? filteredPosition.value + 1 : '—'} / ${filtered.value.length} · 全卷第 ${currentIndex.value + 1} 题`)
    const bottomLabel = computed(() => filtered.value.length
      ? `${Math.max(1, filteredPosition.value + 1)} / ${filtered.value.length}`
      : '无匹配题目')
    const currentHeading = ref<HTMLElement | null>(null)
    const questionGrid = ref<HTMLElement | null>(null)
    const showQuestionGrid = ref(false)

    const statusOf = (a: LearningAnswer) => answerStatus(a)
    const nextWrong = computed(() => {
      const candidates = filtered.value.filter(a => ['wrong', 'partial'].includes(statusOf(a)) && a.position !== position.value)
      return candidates.find(a => a.position > position.value) ?? candidates[0]
    })
    const reviewAt = (target: number) => {
      showQuestionGrid.value = false
      go(target)
      void nextTick(() => currentHeading.value?.scrollIntoView?.({ block: 'center' }))
    }
    const isFavorite = (a: LearningAnswer) => favoriteSet.value.has(a.gid)

    const load = async (gid = props.initialGid, numericId = props.initialNumericId) => {
      if (!gid && !numericId) return
      motion.cancel()
      loading.value = true
      error.value = ''
      try {
        const value = gid ? await learningApi.record(gid) : await learningApi.recordByNumericId(numericId)
        record.value = value
        paceResult.value=null;pacePending.value='';void refreshPace(value.gid)
        if (gid) cursor = String(value.rev > 0 ? 0 : 0)
        const wanted = Math.max(0, props.initialPosition)
        position.value = Math.min(wanted, Math.max(0, value.answers.length - 1))
        lastSynced.value = Date.now()
      } catch (e) {
        error.value = e instanceof Error ? e.message : '读取成绩报告失败'
      } finally {
        loading.value = false
      }
    }

    /** 增量只合并本记录相关修订；record 头汇总变化后仍重取，避免本地推导与权威总分不一致。 */
    const pollChanges = async () => {
      if (!record.value || syncing.value || !learningApi.serverMode()) return
      syncing.value = true
      try {
        const page = await learningApi.changes(cursor, 200)
        cursor = page.nextCursor
        const related = page.changes.some((c) => c.entity === 'record' && c.gid === record.value?.gid
          || c.entity === 'record_answer' && record.value?.answers.some((a) => a.gid === c.gid))
        if (related) {
          const latest = await learningApi.record(record.value.gid)
          record.value = latest
          void refreshPace(latest.gid)
          lastSynced.value = Date.now()
          window.dispatchEvent(new CustomEvent('qbank:review-changed'))
        }
        if(pacePending.value&&record.value)void refreshPace(record.value.gid)
        if (page.hasMore) window.setTimeout(() => { void pollChanges() }, 0)
      } catch {
        // 保留上次权威成绩；界面显示“待同步”，下个周期重试。
      } finally {
        syncing.value = false
      }
    }

    const refresh = async () => {
      if (!record.value) return
      await load(record.value.gid, Number(record.value.gid) || props.initialNumericId)
    }

    const exportPackage = () => {
      const value = record.value
      if (!value) return
      try {
        downloadAttemptPackage({
          gid: value.gid,
          clientSessionId: value.clientSessionId,
          submissionId: value.submissionId,
          paperGid: value.paperGid,
          paperName: value.paperName,
          status: value.status,
          sessionMode: value.mode,
          startedAt: value.startedAt,
          submittedAt: value.submittedAt,
          durationSec: value.durationSec,
          contentFingerprint: value.contentFingerprint,
          answers: value.answers.map((a) => ({
            questionGid: a.gid,
            position: a.position,
            userAnswer: a.userAnswer,
            answerStateJson: a.answerState,
            snapshotFingerprint: a.snapshotFingerprint || a.contentFingerprint,
          })),
        })
        toast('已导出结构化作答包，可交给 Server 导入批改', 'ok')
      } catch (e) {
        toast(e instanceof Error ? e.message : '导出作答包失败', 'err')
      }
    }

    const go = (index: number, focus = true) => {
      if (!record.value?.answers.length) return
      const next = Math.max(0, Math.min(record.value.answers.length - 1, index))
      const play = motion.prepare(position.value, next)
      position.value = next
      listOpen.value = false
      try {
        const url = new URL(window.location.href)
        url.searchParams.set('q', String(position.value + 1))
        window.history.replaceState(null, '', url)
      } catch { /* ignore */ }
      if (focus || play) void nextTick(() => {
        if (position.value !== next) return
        if (focus) currentHeading.value?.focus()
        const target = currentHeading.value?.closest<HTMLElement>('.lr-question[aria-current="step"]')
        play?.(target)
      })
    }

    const setFilter = (value: AnswerFilter) => {
      filter.value = value
      onlyFilteredNavigation.value = value !== 'all'
      const list = filtered.value
      if (current.value && list.some((a) => a.gid === current.value?.gid)) return
      const first = list[0]
      if (first) go(first.position)
    }

    const step = (delta: number) => {
      if (!record.value) return
      if (!onlyFilteredNavigation.value || !filtered.value.length) {
        go(position.value + delta)
        return
      }
      const list = filtered.value
      const at = list.findIndex((a) => a.position === current.value?.position)
      if (at < 0) {
        const next = delta < 0 ? list[list.length - 1] : list[0]
        if (next) go(next.position)
        return
      }
      const next = list[Math.max(0, Math.min(list.length - 1, at + delta))]
      if (next) go(next.position)
    }

    const toggleQuestionGrid = async () => {
      showQuestionGrid.value = !showQuestionGrid.value
      if (!showQuestionGrid.value) return
      await nextTick()
      const target = questionGrid.value?.querySelector<HTMLElement>('[aria-current="step"]') ?? questionGrid.value
      target?.scrollIntoView?.({ block: 'center' })
      target?.focus({ preventScroll: true })
    }

    const toggleFavorite = (a: LearningAnswer) => {
      if (!a.gid || a.gid.startsWith('local:')) { toast('旧记录缺少服务端题目标识，暂不能跨端收藏', 'err'); return }
      const on = !isFavorite(a)
      setFavoriteByGid(a.gid, on, {
        stem: a.stem.replace(/<[^>]+>/g, '').slice(0, 160),
        type: a.type,
        knowledge: a.knowledge,
        paperName: record.value?.paperName ?? '',
      })
      toast(on ? '已收藏，可在收藏夹重做' : '已取消收藏', 'ok')
    }

    const editNote = async (a: LearningAnswer) => {
      const text = await askText({
        title: `第 ${a.no} 题笔记`,
        label: '复盘页修改笔记不会改变原始答案或教师评语。',
        value: a.note,
        rows: 6,
        okText: '保存笔记',
      })
      if (text === null) return
      noteSaving.value = true
      try {
        await learningApi.saveNote(a.gid, text, a.localId)
        a.note = text
        toast(text ? '笔记已保存' : '笔记已清空', 'ok')
      } catch (e) {
        toast(e instanceof Error ? e.message : '保存笔记失败', 'err')
      } finally {
        noteSaving.value = false
      }
    }

    const master = (a: LearningAnswer, value: boolean) => {
      const nonce = Math.random().toString(36).slice(2)
      const ok = appendManualAction(
        a.gid,
        value ? 'master' : 'restore',
        `web:${Date.now()}:${nonce}:${value ? 'master' : 'restore'}`,
        record.value?.gid,
      )
      if (ok) toast(value ? '已掌握；历史记录仍保留，可在错题筛选中恢复' : '已恢复为待巩固', 'ok')
      else toast('这道题还没有复习事件，暂时无法更改掌握状态', 'err')
    }

    const retry = (onlyWrong: boolean) => {
      if (!record.value) return
      let answers = record.value.answers
      if (onlyWrong) answers = answers.filter((a) => ['wrong', 'partial', 'blank'].includes(statusOf(a)))
      const questions = answers.map(answerToQuestion)
      if (!questions.length) { toast('当前筛选下没有可重做的已判错题；待评分题不会提前记错', 'ok'); return }
      props.onPractice(questions, `${record.value.paperName || record.value.name} · ${onlyWrong ? '错题重做' : '全部重做'}`, onlyWrong)
    }

    const onKey = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement
      if (['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName) || target.isContentEditable) return
      if (e.key === 'ArrowLeft' && e.altKey) { e.preventDefault(); step(-1) }
      if (e.key === 'ArrowRight' && e.altKey) { e.preventDefault(); step(1) }
      if (e.key === 'Escape') { if(imageZoom.value) closeImage(); else if(settingsOpen.value) settingsOpen.value=false; else if (showQuestionGrid.value) showQuestionGrid.value=false; else if (listOpen.value) listOpen.value = false }
    }

    onMounted(() => {
      window.addEventListener('keydown', onKey)
      void initStudyExport()
      void load().then(() => pollChanges())
      timer = window.setInterval(() => { void pollChanges() }, 30_000)
    })
    onBeforeUnmount(() => {
      motion.cancel()
      window.removeEventListener('keydown', onKey)
      if (timer) window.clearInterval(timer)
    })
    watch(() => [props.initialGid, props.initialNumericId], () => { void load() })

    const statusBadge = (a: LearningAnswer) => {
      const status = statusOf(a)
      return <span class={['lr-status', `is-${status}`]}>{ANSWER_STATUS_TEXT[status]}</span>
    }

    const Comparison = ({ a }: { a: LearningAnswer }) => {
      const keys = normKeys(a.type, a.answer)
      const userKeys = normKeys(a.type, a.userAnswer)
      const choice = hasChoiceOptions(a.type)
      const wordReview=a.hasSnapshot?frozenWritingWordReview(a,a.userAnswer):null
      const numericReview=record.value&&record.value.submittedAt>0&&['done','submitted'].includes(record.value.status)?frozenNumericReview(a.type,a.responseJson,a.hasSnapshot):null
      const scratchReview=frozenScratchReview(record.value,a)
      const ordinaryCompleted=!!record.value&&record.value.submittedAt>0&&['done','submitted'].includes(record.value.status)&&['paper','scope','wrong','record_wrong','favorite','review_due','manual'].includes(record.value.scope)&&record.value.sourceKey!=='private-paper'&&!(a.privatePageCount??0)
      const structuredReview=ordinaryCompleted?frozenStructuredLabels(a):null
      const translationRows=ordinaryCompleted&&a.hasSnapshot?frozenTranslationRows(a,a.userAnswer):null
      return (
        <section class="lr-comparison" aria-label="答案对比" onClick={openImage}>
          <h3 class="lr-comparison-title">答案对比与评分</h3>
          {choice
            ? <><div class="lr-revealed-options" innerHTML={optionListHtml(answerToQuestion(a), { keys, userKeys })}></div><div class="lr-answer-grid learner-answer-line"><div class="is-right"><span>正确答案</span><strong>{answerText(a.type,a.answer)||'待补答案'}</strong></div><div class={['is-mine','is-'+statusOf(a)]}><span>你的答案</span><strong>{answerText(a.type,a.userAnswer)||'未作答'}</strong></div><div class="learner-answer-score"><span>得分</span><strong>{roundScore(a.earned)} / {roundScore(a.full)}</strong></div></div></>
            : (
              <div class="lr-answer-grid">
                <div class="is-right"><span>正确答案 / 参考答案</span><strong>{structuredReview?.reference??(answerText(a.type, a.answer) || referenceAnswerFallback(answerToQuestion(a)))}</strong></div>
                                <div class="is-mine"><span>你的答案</span>{translationRows?<ol class="lr-translation-concordance" aria-label="原句与译文对照">{translationRows.map(row=><li key={row.number}><b>第 {row.number} 句</b><div><small>原文</small><p>{row.source}</p></div><div><small>译文</small><p>{row.translation??'未作答'}</p></div></li>)}</ol>:<strong>{structuredReview?.user??structuredAnswer(a)}</strong>}</div>
              </div>
            )}
          {wordReview&&<div class="le-writing-hint lr-word-review" aria-label="冻结写作词数">{wordReview}</div>}
          {numericReview&&<div class="le-writing-hint lr-word-review" aria-label="冻结数值判分配置">{numericReview}</div>}
          {scratchReview&&<details class="lr-analysis lr-frozen-scratch" aria-label="交卷时草稿纸"><summary>草稿纸（不计分）</summary><pre>{scratchReview}</pre></details>}
          <div class="lr-score-line">
            {!choice && <span>得分 <b>{roundScore(a.earned)}</b> / {roundScore(a.full)}</span>}
            <span>{isHumanRevised(a) ? '人工已确认' : a.pendingReview ? '尚未最终评分' : a.reviewStatus === 'confirmed' ? '记录已确认' : '系统/记录结果'}</span>
            {a.gradedAt > 0 && <time>{new Date(a.gradedAt).toLocaleString()}</time>}
            {isHumanRevised(a) ? <span class="lr-revised">曾人工修订 · rev {a.rev}</span> : null}
          </div>
          {a.rubric.length ? (
            <div class="lr-rubric">
              <h4>评分要点</h4>
              <ul>{a.rubric.map((r) => (
                <li><span>{r.label}</span>{r.score !== undefined ? <b>{r.score}{r.full !== undefined ? ` / ${r.full}` : ''}</b> : null}</li>
              ))}</ul>
            </div>
          ) : null}
          {(a.pendingReview || a.aiSuggestion || a.reviewStatus === 'confirmed') && record.value && <LearningGrading key={record.value.gid+':'+a.gid} answer={a} recordGid={record.value.gid} onRefresh={async()=>{const pos=position.value;await refresh();position.value=pos}} onRetry={()=>props.onPractice([answerToQuestion(a)],'主观题订正重练',false)}/>}
          {a.comment ? (
            <blockquote class="lr-comment"><b>教师评语</b><p>{a.comment}</p></blockquote>
          ) : null}
          {a.analysis ? <details open class="lr-analysis"><summary>解析</summary><div innerHTML={renderMaterial(a.analysis)}></div></details> : null}
          {a.knowledge ? <div class="lr-knowledge">知识点：{a.knowledge}</div> : null}
        </section>
      )
    }

    return () => {
      if (loading.value && !record.value) return <div class="learning-loading" role="status">正在读取成绩与逐题快照…</div>
      if (error.value && !record.value) {
        return <div class="learning-empty" role="alert"><h2>报告暂时打不开</h2><p>{error.value}</p>
          <div><button class="primary" onClick={() => void refresh()}>重试</button><button class="ghost" onClick={props.onBack}>返回记录列表</button></div>
        </div>
      }
      const r = record.value
      const s = summary.value
      if (!r || !s) return null
      const c = current.value
      const statusLabel = s.final
        ? r.gradingSource === 'human' ? '最终成绩已由教师确认' : '最终成绩已确认'
        : s.pendingReview > 0 ? 'provisional · 成绩暂未最终确定' : 'provisional · 题目版本待核对'
      return (
        <div class={['learning-report',`report-${displayMode.value}`]} style={{'--le-reading-size':`${readingSize.value}px`} as Record<string,string>}>
          <header class="lr-topbar">
            <button class="ghost learner-icon-button" title="返回记录" aria-label="返回记录" onClick={props.onBack}><LearnerIconLabel name="back" label="返回记录"/></button>
            <div><h1>{r.name || r.paperName || '成绩报告'}</h1><span>{r.paperName} · {new Date(r.submittedAt || r.startedAt).toLocaleString()}</span></div>
            <div class="lr-report-actions">
              <button class="ghost sm learner-icon-button" title={splitMaterial.value?'退出分屏':'分屏'} aria-label={splitMaterial.value?'退出分屏':'分屏'} onClick={()=>{motion.cancel();splitMaterial.value=!splitMaterial.value;void nextTick(()=>currentHeading.value?.scrollIntoView?.({block:'start'}))}} aria-pressed={splitMaterial.value}><LearnerIconLabel name={splitMaterial.value?"stack":"split"} label={splitMaterial.value?'退出分屏':'分屏'}/></button>
              <button class="ghost sm learner-icon-button" title="导出作答包" aria-label="导出作答包" onClick={exportPackage}><LearnerIconLabel name="download" label="导出作答包"/></button>
                {exportSupported.value?<button class="ghost sm" onClick={()=>{exportOpen.value=true}}>学习导出{exportSelection.value.length?' ('+exportSelection.value.length+')':''}</button>:null}
              <div class="le-settings-wrap"><button class="ghost sm learner-icon-button" title="解析设置" aria-label="解析设置" aria-expanded={settingsOpen.value} onClick={()=>{settingsOpen.value=!settingsOpen.value}}><LearnerIconLabel name="gear" label="设置"/></button>
              {settingsOpen.value?<div class="le-settings" role="group" aria-label="解析设置">
                <div><b>字号</b><span>{[14,15,19].map(n=><button class={readingSize.value===n?'on':''} onClick={()=>changeSize(n)}>{n===14?'小':n===15?'中':'大'}</button>)}</span></div>
                <div><b>浏览</b><span><button class={displayMode.value==='single'?'on':''} onClick={()=>setDisplay('single')}>单题</button><button class={displayMode.value==='multi'?'on':''} onClick={()=>setDisplay('multi')}>多题</button></span></div>
                <div><b>显示模式</b><button onClick={toggleTheme}>{theme.mode==='dark'?'白天':'夜间'}</button></div>
              </div>:null}</div>
              <button class="ghost sm learner-icon-button" title={syncing.value ? '同步中…' : '刷新成绩'} aria-label={syncing.value ? '同步中…' : '刷新成绩'} disabled={syncing.value} onClick={() => void refresh()}><LearnerIconLabel name="sync" label={syncing.value ? '同步中…' : '刷新成绩'}/></button>
            </div>
          </header>

          <section class={['lr-hero', !s.final && 'is-provisional']}>
            <div class="lr-score">
              <span>{s.final ? '最终得分' : '当前可得的 provisional 分数'}</span>
              <strong>{roundScore(s.score)}<small>/ {roundScore(s.fullScore)}</small></strong>
              <em>{statusLabel}</em>
            </div>
            <div class="lr-rate"><span>正确率</span><b>{Math.round(s.correctRate * 100)}%</b><small>待评与未答不计入正确率分母</small></div>
            <div class="lr-time"><span>总用时</span><b>{formatDuration(r.durationSec)}</b></div>
            <div class="lr-counts">
              <div class="is-correct"><b>{s.correct}</b><span>答对</span></div>
              <div class="is-wrong"><b>{s.wrong}</b><span>答错</span></div>
              <div class="is-partial"><b>{s.partial}</b><span>部分分</span></div>
              <div class="is-blank"><b>{s.blank}</b><span>未答</span></div>
              <div class="is-pending"><b>{s.pendingReview}</b><span>待评</span></div>
              <div class="is-pending-key"><b>{s.pendingKey}</b><span>版本待核对</span></div>
            </div>
          </section>

          {s.pendingReview > 0 ? <div class="lr-notice" role="status">还有 {s.pendingReview} 道主观题待人工评分；这些题没有按错误或 0 分定案，教师确认后这里会自动更新。</div> : null}
          {s.pendingReview > 0 && <LearningGradingBatch key={r.gid} record={r} onRefresh={async()=>{const pos=position.value;await refresh();position.value=pos}}/>}
          {r.sourceKey==='private-paper'&&r.status==='done'&&<PrivateRecordTransferPanel key={'record-transfer:'+r.gid} mode="export" record={r}/>}
          {r.sourceKey==='private-paper'&&r.status==='done'&&<PrivateRecordTransferPanel key={'mixed-transfer:'+r.gid} version={4} mode="export" record={r} onGraded={(gid)=>void load(gid)}/>}
          {s.pendingKey > 0 ? <div class="lr-notice is-warning">有 {s.pendingKey} 道题缺少可用标准答案或题目版本快照；保留原答案与原客户端结果，需人工核对，未按新答案直接判错。</div> : null}
          {r.summaryStale ? <div class="lr-notice is-warning">逐题成绩已更新，记录汇总正在刷新；请稍后重新读取总分。</div> : null}

          {pacePending.value?<p class="lr-notice" role="status">{pacePending.value}</p>:null}
          {paceResult.value?<PaceReportPanel payload={paceResult.value.payload} record={r}/>:null}
          {modules.value.length > 1 ? (
            <section class="lr-modules">
              <h2>模块统计</h2>
              <div class="lr-module-grid">{modules.value.map((m) => (
                <article><h3>{m.name}</h3><p>{m.correct} 对 · {m.partial} 部分 · {m.wrong} 错{m.pending ? ` · ${m.pending} 待核` : ''}</p>
                  <span>{roundScore(m.earned)} / {roundScore(m.full)} 分</span></article>
              ))}</div>
            </section>
          ) : null}

          <section class="lr-review">
            <header class="lr-review-head">
              <div>
                <h2>逐题复盘</h2>
                <span class="lr-position" aria-live="polite">
                  {positionLabel.value}
                  {' · Alt+←→ 连续切换'}
                </span>
              </div>
              <div class="lr-filters" role="group" aria-label="复盘题目筛选">
                {([
                  ['all', '全部'], ['wrong', '错题 / 漏选'], ['favorite', '收藏'],
                  ['pending', '待评 / 待核'], ['correct', '已对'],
                ] as [AnswerFilter, string][]).map(([value, label]) => (
                  <button class={filter.value === value ? 'on' : ''} aria-pressed={filter.value === value}
                    onClick={() => setFilter(value)}>{label}</button>
                ))}
              </div>
            </header>

            <div class="lr-grid-toggle-row">
              <button class="ghost lr-grid-toggle" aria-expanded={showQuestionGrid.value}
                aria-controls="lr-question-grid" onClick={() => void toggleQuestionGrid()}>
                <span aria-hidden="true">▦</span>{showQuestionGrid.value ? '收起答题卡' : '展开答题卡'}
              </button>
              <div class="lr-card-actions" hidden={!showQuestionGrid.value || !currentInFilter.value}>
                <button class="ghost lr-next-wrong" hidden={!nextWrong.value}
                  onClick={() => { if (nextWrong.value) reviewAt(nextWrong.value.position) }}>下一错题</button>
                <button class="primary" onClick={() => reviewAt(position.value)}>继续解析</button>
              </div>
            </div>
            <div ref={questionGrid} id="lr-question-grid" class="lr-question-grid" aria-label="报告题号"
              tabindex={-1} hidden={!showQuestionGrid.value || !filtered.value.length}>
              {r.answers.map((a,i) => (<>
                {visiblePositions.value.has(a.position) && a.subject && !r.answers.slice(0,i).some(prev=>prev.subject===a.subject&&visiblePositions.value.has(prev.position))?<b class="lr-dock-chapter">{a.subject}</b>:null}
                <button key={a.position} hidden={!visiblePositions.value.has(a.position)}
                  class={[`is-${statusOf(a)}`, c?.position === a.position && 'is-current']}
                  aria-label={`第 ${a.no} 题，${ANSWER_STATUS_TEXT[statusOf(a)]}`}
                  aria-current={c?.position === a.position ? 'step' : undefined}
                  onClick={() => reviewAt(a.position)}>{a.no}</button></>
              ))}
            </div>

            <div class="learning-empty small lr-empty-filter" role="status" hidden={filtered.value.length !== 0}>
              <p>当前筛选下没有题目。</p>
              <button class="primary sm" onClick={() => setFilter('all')}>查看全部题目</button>
            </div>
            <div class={['lr-content-grid',splitMaterial.value&&current.value?.material.trim()?'lr-has-split':'']}>
            {splitMaterial.value && current.value?.material.trim() ? <aside class="lr-split-material" onClick={openImage}><header><b>材料</b><button class="ghost sm learner-icon-button" title="退出分屏" aria-label="退出分屏" onClick={()=>{motion.cancel();splitMaterial.value=false}}><LearnerIconLabel name="stack" label="退出分屏"/></button></header><div innerHTML={renderMaterial(current.value.material)}></div></aside>:null}
            <div class="lr-content-column">
            {visibleAnswers.value.map((c,idx) => (
              <article key={c.position} class={['lr-question', 'lr-' + statusOf(c)]}
                aria-current={c.position === position.value ? 'step' : undefined}>
                <header>
                  <h3 ref={el => { if (el instanceof HTMLElement && c.position === position.value) currentHeading.value = el }} tabindex={-1}>{c.no}. <span class="le-q-type">{questionLabel(answerToQuestion(c), TYPE_LABEL[c.type as QuestionType] ?? c.type)}</span>
                    {Number(c.full) > 0 ? <span>{roundScore(c.full)} 分</span> : null}
                  </h3>
                  <div class="lr-question-actions">
                    {statusBadge(c)}
                    <VisualImageReview record={r} answer={c} currentPosition={position.value} />
                    <VisualCubeReview record={r} answer={c} currentPosition={position.value} />
                    <VisualMeshReview record={r} answer={c} currentPosition={position.value} />
                    <button onClick={() => { explain.value = answerToQuestion(c) }}>AI 讲解与追问</button>
                    {isHumanRevised(c) ? <span class="lr-revised">人工修订</span> : null}
                    <button class={['learner-icon-button',isFavorite(c) ? 'on' : '']} title={isFavorite(c) ? "取消收藏" : "收藏"} aria-label={isFavorite(c) ? "取消收藏" : "收藏"} aria-pressed={isFavorite(c)} onClick={() => toggleFavorite(c)}>
                      <LearnerIconLabel name="star" label={isFavorite(c) ? '已收藏' : '收藏'}/>
                    </button>
                    <button class="learner-icon-button" title="编辑笔记" aria-label="编辑笔记" onClick={() => void editNote(c)} disabled={noteSaving.value}><LearnerIconLabel name="pen" label="笔记"/></button>
                    <button class="learner-icon-button" title="标记已掌握" aria-label="标记已掌握" onClick={() => master(c, true)}><LearnerIconLabel name="check" label="标记已掌握"/></button>
                    <button class="learner-icon-button" title="恢复错题" aria-label="恢复错题" onClick={() => master(c, false)}><LearnerIconLabel name="redo" label="恢复错题"/></button>
                  </div>
                </header>
                {!c.hasSnapshot ? (
                  <div class="lr-snapshot-warning" role="note">
                    本题没有历史快照，以下显示当前可读题目内容，题目版本可能已更新；答案与成绩以原记录为准。
                  </div>
                ) : c.snapshotFingerprint ? (
                  <div class="lr-snapshot-ok">已使用交卷时题目快照 · {c.snapshotFingerprint.slice(0, 12)}</div>
                ) : null}
                {c.material && (!splitMaterial.value || !current.value?.material.trim()) && (idx===0 || visibleAnswers.value[idx-1]?.material.trim()!==c.material.trim()) ? <details class="lr-material" open onClick={openImage}><summary>材料</summary>
                  <div innerHTML={renderMaterial(c.material)}></div></details> : null}
                <div class="lr-stem" innerHTML={renderStem(c.stem) || '（题干缺失）'} onClick={openImage}></div>
                <Comparison a={c} />
                <MaterialEvidenceReview key={c.position} material={c.material} grading={c.gradingJson} snapshot={c.hasSnapshot} />
                {c.note ? <div class="lr-note"><b>我的笔记</b><p>{c.note}</p></div> : null}
                <nav class="lr-pager" aria-label="复盘题目操作">
                  <div class="lr-pager-nav">
                    <button class="ghost" onClick={() => { position.value = c.position; step(-1) }}>‹ 上一题</button>
                    <button class="ghost" onClick={() => { position.value = c.position; step(1) }}>下一题 ›</button>
                  </div>
                  <div class="lr-pager-practice">
                    <button class="primary" onClick={() => retry(true)}>错题重做</button>
                    <button onClick={() => retry(false)}>全部重做（新记录）</button>
                  </div>
                </nav>
              </article>
            ))}</div></div>
            <nav class="lr-bottom-nav" aria-label="常驻复盘导航">
              <button class="ghost learner-icon-button" title="上一题" aria-label="上一题" onClick={() => step(-1)}><LearnerIconLabel name="back" label="上一题"/></button>
              <button class="lr-bottom-position" onClick={() => void toggleQuestionGrid()} aria-expanded={showQuestionGrid.value}
                aria-controls="lr-question-grid">
                <LearnerGlyph name="grid"/><b class="learner-icon-label">答题卡</b>
                <span>{bottomLabel.value}</span>
              </button>
              <button class="primary learner-icon-button" title="下一题" aria-label="下一题" onClick={() => step(1)}><LearnerIconLabel name="next" label="下一题"/></button>
            </nav>
            {exportOpen.value&&exportSupported.value&&exportActive()?<div class="le-zoom study-export-overlay" role="dialog" aria-modal="true" aria-label="学习导出选材">
              <section class="study-export-dialog">
                <div class="lr-report-actions"><button onClick={()=>addStudyAnswers(record.value?.answers.filter(a=>['wrong','partial'].includes(statusOf(a)))??[])}>加入本卷错题/部分分</button>
                  <button disabled={!current.value} onClick={()=>current.value&&addStudyAnswers([current.value],true)}>加入当前题</button>
                  <button disabled={!exportSelection.value.length} onClick={()=>{exportSelection.value=[];void persistStudyExport()}}>清空选材</button>
                  <button onClick={()=>void persistStudyExport()}>确认保存选材</button></div>
                <p>{exportNotice.value||'可在不同试卷的成绩报告加入题次，保持所选次序。'}</p>
                <ol>{exportSelection.value.map((x,i)=><li key={x.reference.recordGid+':'+x.reference.position}>
                  {x.title||x.reference.recordGid} · 第 {x.reference.position+1} 题{x.reference.useCurrentIfMissing?'（明确当前题）':''}
                  <button aria-label={'移除第 '+(i+1)+' 项'} onClick={()=>{exportSelection.value.splice(i,1);void persistStudyExport()}}>移除</button>
                </li>)}</ol>
                <StudyExportPanel enabled refs={exportRefs.value} resumeJobId={exportJobId.value} onJob={(id:string|null)=>{exportJobId.value=id||'';void persistStudyExport()}} onClose={()=>{exportOpen.value=false}}/>
              </section>
            </div>:null}

            {imageZoom.value ? <div class="le-zoom" role="dialog" aria-modal="true" aria-label="图片放大" onClick={e=>{if(e.target===e.currentTarget)closeImage()}}><button ref={zoomClose} class="icon-btn" aria-label="关闭图片放大" onClick={closeImage}>×</button><img src={imageZoom.value} alt="原图" /></div>:null}
            {explain.value && <AiExplainDialog question={explain.value} onClose={() => { explain.value = null }} />}
          </section>
        </div>
      )
    }
  },
})

/** 结构化答案优先使用冻结的作答状态；不重新判分，不从当前题目推断历史答案。 */
function structuredAnswer(a:LearningAnswer):string {
  const translation=a.hasSnapshot?readableTranslation(a,a.userAnswer):null
  if(translation!==null)return translation+((a.privatePageCount??0)>0?' · 私有答卷图片 '+a.privatePageCount+' 页':'')
  if(a.type==='subjective'&&(a.privatePageCount??0)>0)return (a.userAnswer.trim()?a.userAnswer+' · ':'')+'私有答卷图片 '+a.privatePageCount+' 页'
  let state=a.answerState
  if(typeof state==='string'){try{state=JSON.parse(state)}catch{/* old summary */}}
  if(state && typeof state==='object'){
    const r=state as {text?:unknown;blanks?:unknown;pairs?:unknown;order?:unknown}
    if(a.type==='fill' && Array.isArray(r.blanks) && r.blanks.some(x=>String(x??'').trim())) return r.blanks.map((x,i)=>`第 ${i+1} 空：${String(x??'').trim()||'未答'}`).join('\n')
    if(a.type==='match' && r.pairs && typeof r.pairs==='object'){
      const pairs=Array.isArray(r.pairs)?r.pairs.map(x=>[x?.leftId??'',x?.rightId??'']):Object.entries(r.pairs)
      if(pairs.length)return pairs.map(([l,v])=>`${l} → ${v}`).join('\n')
    }
    if(a.type==='order' && Array.isArray(r.order) && r.order.length)return r.order.join(' → ')
    if(typeof r.text==='string' && r.text.trim())return r.text
  }
  return a.userAnswer||'未作答'
}
function roundScore(n: number): string {
  return Number.isInteger(n) ? String(n) : n.toFixed(1)
}
