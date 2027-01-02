import { LearnerIconLabel } from './LearnerIcon'
import {assertStudyRecovery,observeStudyGeneration} from '../../features/learning/study-recovery'
import {backendStorage} from '../../shared/api/web-state'
import {request,loadServerSession,type ServerSession} from '../../shared/api/server-api'
import { computed, defineComponent, nextTick, onBeforeUnmount, onMounted, ref, shallowRef } from 'vue'
import {
  CALCULATION_KINDS, CUSTOM_COUNT_MAX, CUSTOM_COUNT_MIN, DEFAULT_POWER_SPEC, DEFAULT_STANDARD_SPEC,
  EVALUATION_LABEL, KEYBOARD_LABEL, MAX_EXPORT, SESSION_SIZE_COUNT, clearCalcHistory, correctText,
  describeSpec, downloadCalcSheet, evaluateSession, formatHms, generateQuestions, judge,
  kindTitle, loadCalcHistory, timeTargetsOf,
} from '../../features/exam/calc'
import type {
  CalculationKind, CalculationKindId, CalcQuestion, CalcSessionRecord, CustomSpec,
  Evaluation, KeyboardMode, SessionSize,
} from '../../features/exam/calc'
import CalcCustomDialog from './CalcCustomDialog'
import CalcReplayReview from './CalcReplayReview'
import { openTrainingList, takePlanCalcQuantity } from '../../features/learning/learning-shell'
import { calcHistoryRow, freezeStudyItem, studyUuid, isDeleted, assertStudyPayload, validStudyGid, type CalcSessionPayload, type StudyItem } from '../../features/learning/study-contract'
import { deleteStudySession, listStudyQueue, listStudySessions, saveStudySession, type StudyRow } from '../../features/learning/study-db'
import { calcStudyActive, activeStudyRequest, isLocalStudySpace, studyOwner, studySessionIdentity, unverifiedStudyOwner } from '../../features/learning/study-space'
import { emitStudyChanged, studySyncState, syncStudy } from '../../features/learning/study-sync'
import {freezeCalcWrite,pendingCalcRun,keepCalcRun,dropCalcRun,pendingCalcDeletions,keepCalcDeletion,dropCalcDeletion,type CalcPendingRun,type CalcPendingDeletion,type FrozenCalcWrite} from '../../features/learning/calc-pending-memory'
import { reviewedRoots, createReplayBatches, replayQuestion, replayResult, replayStats, replayState, graded, overTarget, durationLabel, targetLabel, previewLegacyCalc, type ReplayBatch, type LegacyCalcPreview } from '../../features/learning/calc-replay-web'

const trimSeconds = (value: number) => value.toFixed(1).replace(/\.0$/, '')

const HISTORY_PAGE_SIZE=50
const nowMs = () => (typeof performance !== 'undefined' ? performance.now() : Date.now())

/**
 * 学习端「基础计算」：完成场次原子保存到当前学习空间，与只读旧历史分开。
 */
export default defineComponent({
  name: 'LearningCalc',
  props:{embeddedNavigation:Boolean},
  setup(props) {
    const screen = ref<'setup' | 'practice'>('setup')
    const kindId = ref<CalculationKindId | null>(null)
    const sessionSize = ref<SessionSize>('fast')
    const planQuantity=takePlanCalcQuantity()
    const customCount = ref(planQuantity||30)
    if(planQuantity)sessionSize.value='custom'
    const customSpec = ref<CustomSpec>(DEFAULT_STANDARD_SPEC)
    const customTitle = ref('')
    const keyboardMode = ref<KeyboardMode>('normal')

    const questions = ref<CalcQuestion[]>([])
    const answers = ref<{ display: string; userAnswer: string; correctAnswer: string; isCorrect: boolean; durationMs: number }[]>([])
    const index = ref(0)
    const input = ref('')
    const digitOrder = ref<number[]>([1, 2, 3, 4, 5, 6, 7, 8, 9])
    const timerText = ref('0:0:0')
    const elapsedForResult = ref(0)
    // 手写标注层：只覆盖题面区域，换题即清空，不写入历史
    const annotateOn = ref(false)

    const countOpen = ref(false)
    const countMode = ref<SessionSize>('fast')
    const countValue = ref(30)
    const customOpen = ref(false)
    const customInitial = ref<CustomSpec>(DEFAULT_STANDARD_SPEC)
    const historyOpen = ref(false)
    const historyRows = ref<CalcSessionRecord[]>([])
    const historyPage=ref(1)
    const historyPageCount=computed(()=>Math.max(1,Math.ceil(historyRows.value.length/HISTORY_PAGE_SIZE)))
    const currentHistoryPage=computed(()=>Math.min(historyPage.value,historyPageCount.value))
    const visibleHistoryRows=computed(()=>historyRows.value.slice((currentHistoryPage.value-1)*HISTORY_PAGE_SIZE,currentHistoryPage.value*HISTORY_PAGE_SIZE))
    const studyRows = ref<StudyRow[]>([])
    const studyRowsByGid=computed(()=>new Map(studyRows.value.map(row=>[row.gid,row])))
    const legacyCount=ref(0)
    const unverifiedCount=ref(0)
    const legacyMissing=ref(0)
    const legacyView=ref(false)
    const historyPending=ref(false)
    const replayEnabled=ref(false)
    const replayView=ref(false)
    const replayFilter=ref<'pending'|'wrong'|'over'|'met'|'unknown'|'all'>('pending')
    const replaySelected=ref<string[]>([])
    const legacyPreview=ref<LegacyCalcPreview>()
    const claiming=ref(false)
    const claimReport=ref('')
    const reviewRoots=computed(()=>reviewedRoots(studyRows.value))
    const filteredRoots=computed(()=>reviewRoots.value.filter(r=>replayFilter.value==='all'||(replayFilter.value==='pending'&&r.state==='pending')||(replayFilter.value==='met'&&r.state==='met')||(replayFilter.value==='unknown'&&r.state==='unknown')||(replayFilter.value==='wrong'&&graded(r.rootItem)&&!r.rootItem.correct)||(replayFilter.value==='over'&&overTarget(r.rootItem))))
    const replayQueue=ref<ReplayBatch[]>([])
    const replayTotal=ref(0)
    const activeReplay=ref<ReplayBatch>()
    const historyError=ref('')
    const issueList=ref<{gid:string;state:string;error?:string}[]>([])
    const historyOwner=studyOwner()
    const syncState=studySyncState(historyOwner)
    const pendingRun=shallowRef<CalcPendingRun>()
    const saving=computed(()=>pendingRun.value?.saving??false)
    const saveError=computed(()=>pendingRun.value?.error??'')
    const pendingDeletes=computed(()=>pendingCalcDeletions(historyOwner))
    let practiceGid=''
    let practiceOwner=''
    function releaseRun(){
      const run=pendingRun.value
      if(run)dropCalcRun(run.owner,run)
      pendingRun.value=undefined
    }
    let practiceEnqueue=false
    const frozenItems:StudyItem[]=[]
    let disposed=false
    const expanded = ref<string[]>([])
    const exportOpen = ref(false)
    const exitOpen = ref(false)
    const resultOpen = ref(false)
    const result = ref<{ correct: number; wrong: number; time: number; evaluation: Evaluation } | null>(null)
    const notice = ref('')
    const noticeError = ref(false)
    let noticeTimer: number | undefined

    let ticker: number | undefined
    let questionStartedAt = 0
    let accumulated = 0
    let canvasEl: HTMLCanvasElement | null = null
    let ctx: CanvasRenderingContext2D | null = null
    let drawing = false
    let lastPoint: { x: number; y: number } | null = null

    const kind = computed<CalculationKind | undefined>(() =>
      CALCULATION_KINDS.find((item) => item.id === kindId.value))
    const currentCount = computed(() =>
      sessionSize.value === 'custom' ? customCount.value : SESSION_SIZE_COUNT[sessionSize.value])
    const currentQuestion = computed(() => questions.value[index.value])
    const progressText = computed(() => `${index.value + 1}/${questions.value.length}`)
    const targetsText = computed(() => {
      const targets = currentQuestion.value?.targets
      if(activeReplay.value)return '本题冻结目标：'+targetLabel(activeReplay.value.items[index.value]?.targetMs??null)
      if (!targets || !questions.value.length) return ''
      const n = questions.value.length
      return `合格：${trimSeconds(targets.pass * n)}s  良好：${trimSeconds(targets.good * n)}s  优秀：${trimSeconds(targets.excellent * n)}s`
    })
    const sizeSummary = computed(() => {
      const label = sessionSize.value === 'fast' ? '快速' : sessionSize.value === 'normal' ? '正常' : '自定义'
      return `${label}(${currentCount.value}题)`
    })
    const exportMessage = computed(() => {
      if (!kind.value) return ''
      const over = currentCount.value > MAX_EXPORT ? `\n最多支持导出${MAX_EXPORT}题，多出的题量无效。` : ''
      return `题型：${kind.value.title}\n题量：${currentCount.value} 题${over}`
    })

    const showNotice = (message: string, isError = false) => {
      notice.value = message
      noticeError.value = isError
      if (noticeTimer) window.clearTimeout(noticeTimer)
      noticeTimer = window.setTimeout(() => { notice.value = '' }, 3200)
    }

    // ------------------------------------------------------------ 选择页

    const cycleKeyboard = () => {
      keyboardMode.value = keyboardMode.value === 'normal'
        ? 'reversed'
        : keyboardMode.value === 'reversed' ? 'random' : 'normal'
    }

    const openCount = () => {
      countMode.value = sessionSize.value
      countValue.value = customCount.value
      countOpen.value = true
    }

    const confirmCount = () => {
      if (countMode.value === 'custom') {
        const value = Math.trunc(Number(countValue.value))
        if (!Number.isFinite(value) || value < CUSTOM_COUNT_MIN || value > CUSTOM_COUNT_MAX) {
          showNotice(`请输入 ${CUSTOM_COUNT_MIN}-${CUSTOM_COUNT_MAX} 之间的题量`, true)
          return
        }
        customCount.value = value
        sessionSize.value = 'custom'
      } else {
        sessionSize.value = countMode.value
      }
      countOpen.value = false
    }

    const pickKind = (item: CalculationKind) => {
      if (!item.custom) {
        kindId.value = item.id
        return
      }
      customInitial.value = item.id === 'custom-power'
        ? (customSpec.value.type === 'power' ? customSpec.value : DEFAULT_POWER_SPEC)
        : (customSpec.value.type === 'standard' ? customSpec.value : DEFAULT_STANDARD_SPEC)
      customOpen.value = true
    }

    const onCustomConfirm = (spec: CustomSpec) => {
      customSpec.value = spec
      customTitle.value = describeSpec(spec)
      kindId.value = spec.type === 'standard' ? 'custom-standard' : 'custom-power'
      customOpen.value = false
    }

    type CalcFeatures={studyFeatures?:{scope?:string;schemaVersions?:number[];entities?:string[];calcReplay?:boolean}}
    const supportsCalc=(status:CalcFeatures|null)=>status?.studyFeatures?.scope==='study-v1'&&status.studyFeatures?.schemaVersions?.includes(1)&&status.studyFeatures?.entities?.includes('calc_session')
    async function readConfirmedRows(session:ServerSession,owner:string):Promise<StudyRow[]>{
      try{return await request<StudyRow[]>(session,'/v1/study/calculations')}
      catch(error){if((error as {status?:number})?.status!==404)throw error}
      // M1 已发布服务没有专用历史端点。它的未筛选学习流永远只含 calc_session。
      const map=new Map<string,StudyRow>();let cursor='0'
      for(let pageNo=0;pageNo<200;pageNo++){
        if(!activeStudyRequest(session,owner))throw Error('学习空间已切换')
        const page=await request<{changes:{entity:string;gid:string;rev:number;updatedAt:number;payload:unknown}[];nextCursor:string;hasMore:boolean}>(session,
          '/v1/sync/changes?scope=study-v1&expand=true&limit=200&cursor='+encodeURIComponent(cursor))
        if(!activeStudyRequest(session,owner))throw Error('学习空间已切换')
        if(!Array.isArray(page?.changes)||typeof page.nextCursor!=='string'||typeof page.hasMore!=='boolean'||(page.hasMore&&page.nextCursor===cursor))
          throw Error('旧服务历史分页确认不完整')
        for(const c of page.changes){
          if(c.entity!=='calc_session'||!validStudyGid(c.gid)||!Number.isSafeInteger(c.rev)||c.rev<1)throw Error('旧学习流返回未知实体')
          const payload=assertStudyPayload(c.payload)
          if((map.get(c.gid)?.rev??0)>=c.rev)continue
          map.set(c.gid,{id:c.gid,owner,gid:c.gid,rev:c.rev,updatedAt:Number(c.updatedAt)||0,payload,state:'synced'})
        }
        cursor=page.nextCursor
        if(!page.hasMore)return [...map.values()].filter(r=>!isDeleted(r.payload)).sort((a,b)=>(b.payload as CalcSessionPayload).finishedAt-(a.payload as CalcSessionPayload).finishedAt)
      }
      throw Error('旧服务历史尚未读取完整')
    }
    const writeSession=async(wire:FrozenCalcWrite)=>{
      const {payload,owner,key,body}=wire
      const session=loadServerSession()
      if(!session?.accountId||!activeStudyRequest(session,owner))throw new Error('学习空间已切换，结果保留在原页面')
      const status=await request<CalcFeatures>(session,'/v1/sync/status')
      if(!activeStudyRequest(session,owner))throw new Error('学习空间已切换，结果尚未上传')
      await assertStudyRecovery(session,status)
      if(!supportsCalc(status))throw Error('当前服务不支持速算同步；可导出保留本次结果')
      if((payload as CalcSessionPayload).mode==='replay'&&!status.studyFeatures?.calcReplay)throw Error('当前服务不支持原题重练；可导出保留本次结果')
      const result=await request<{results:{status:string;error?:{message:string}}[]}>(session,'/v1/sync/push',{
        method:'POST',headers:{'Content-Type':'application/json','Idempotency-Key':key},
        body
      })
      if(!activeStudyRequest(session,owner))throw new Error('学习空间已切换，保存尚未确认')
      if(result.results[0]?.status!=='applied')throw new Error(result.results[0]?.error?.message||'保存未确认')
    }
    const refreshHistory=async()=>{
      const owner=studyOwner()
      if(disposed||owner!==historyOwner||!historyOpen.value||legacyView.value)return
      try {
        if(backendStorage()){
          const session=loadServerSession()
          if(!session||!activeStudyRequest(session,owner))throw Error('请重新登录')
          const status=await request<CalcFeatures>(session,'/v1/sync/status')
          if(!activeStudyRequest(session,owner)||disposed)return
          observeStudyGeneration(session,status)
          replayEnabled.value=!!supportsCalc(status)&&status.studyFeatures?.calcReplay===true
          if(!supportsCalc(status))throw Error('当前服务版本不支持速算同步；原有旧历史不会清空')
          const rows=await readConfirmedRows(session,owner)
          if(disposed||!activeStudyRequest(session,owner))return
          studyRows.value=rows.map(row=>({...row,owner}))
          historyRows.value=rows.filter(row=>!isDeleted(row.payload)).map(row=>calcHistoryRow(row.gid,row.payload as CalcSessionPayload))
          replaySelected.value=replaySelected.value.filter(key=>reviewRoots.value.some(r=>r.rootKey===key))
          syncState.message='已从当前服务读取'
          return
        }
        const unverified=unverifiedStudyOwner()
        const [rows,queue,unknownRows]=await Promise.all([listStudySessions(owner),listStudyQueue(owner),unverified?listStudySessions(unverified):Promise.resolve([])])
        if(disposed||owner!==studyOwner()||legacyView.value||!historyOpen.value)return
        studyRows.value=rows;unverifiedCount.value=unknownRows.length
        historyRows.value=rows.filter(r=>!isDeleted(r.payload)).map(r=>calcHistoryRow(r.gid,r.payload as CalcSessionPayload))
        issueList.value=queue.filter(q=>q.state!=='pending').map(q=>({gid:q.gid,state:q.state,error:q.error}))
      }catch(error){historyError.value=error instanceof Error?error.message:'读取历史失败'}
    }
    const refreshHistoryAndSync=async(force=false)=>{
      historyPending.value=true;historyError.value=''
      try {await refreshHistory(); if(!backendStorage()){await syncStudy({force});await refreshHistory()}}
      finally {historyPending.value=false}
    }
    const openHistory = () => {
      const old=loadCalcHistory()
      legacyCount.value=old.length
      legacyMissing.value=old.filter(r=>!r.answers?.length||!Number.isFinite(Date.parse(r.finishedAt))).length
      historyPage.value=1;historyRows.value=[];studyRows.value=[];legacyView.value=false;replayView.value=false;legacyPreview.value=undefined;claimReport.value='';replaySelected.value=[]
      expanded.value=[];historyOpen.value=true
      void refreshHistoryAndSync()
    }
    const showLegacy=()=>{
      if(!isLocalStudySpace())return
      legacyView.value=true;historyPage.value=1;expanded.value=[];historyRows.value=loadCalcHistory().map(row=>({...row,answers:Array.isArray(row.answers)?row.answers:[]}))
    }
    const showSpaceHistory=()=>{historyPage.value=1;legacyView.value=false;replayView.value=false;legacyPreview.value=undefined;expanded.value=[];historyRows.value=[];void refreshHistoryAndSync()}
    const retryDelete=async(item:CalcPendingDeletion)=>{
      if(item.wire.owner!==historyOwner||studyOwner()!==historyOwner||item.saving)return
      item.saving=true;item.error='';historyError.value=''
      try{
        await writeSession(item.wire)
        dropCalcDeletion(item);emitStudyChanged()
        if(!disposed)await refreshHistoryAndSync(true)
      }catch(error){item.error=error instanceof Error?error.message:'删除确认失败';historyError.value=item.error}
      finally{item.saving=false}
    }
    const removeStudy=async(gid:string)=>{
      if(studyOwner()!==historyOwner)return
      const pending=pendingDeletes.value.find(x=>x.wire.gid===gid)
      if(pending){await retryDelete(pending);return}
      if(!window.confirm('删除此场练习？已同步记录的删除也会同步到同一学习空间。'))return
      try{
        if(backendStorage()){
          const row=studyRowsByGid.value.get(gid)
          if(!row)throw Error('记录版本不可用，请重试读取')
          await retryDelete(keepCalcDeletion(historyOwner,gid,row.rev))
        }else{await deleteStudySession(historyOwner,gid);await refreshHistoryAndSync(true)}
      }catch(error){historyError.value=error instanceof Error?error.message:'删除失败'}
    }
    function abandonDeletion(item:CalcPendingDeletion){
      if(item.saving||studyOwner()!==item.wire.owner)return
      if(window.confirm('删除结果尚未确认，服务端可能已经删除。放弃本页面的重试请求？'))dropCalcDeletion(item)
    }

    const scanLegacy=async()=>{
      const session=loadServerSession(),owner=historyOwner
      if(!session||!activeStudyRequest(session,owner)||claiming.value)return
      claiming.value=true;claimReport.value=''
      try{
        const scan=await previewLegacyCalc(session,studyRows.value)
        if(!disposed&&activeStudyRequest(session,owner))legacyPreview.value=scan
      }catch(error){claimReport.value=String(error)}
      finally{claiming.value=false}
    }
    const claimLegacy=async()=>{
      const session=loadServerSession(),owner=historyOwner,scan=legacyPreview.value
      if(!session||!scan?.claimable.length||claiming.value||!activeStudyRequest(session,owner))return
      if(!window.confirm('明确认领这 '+scan.claimable.length+' 个冻结速算场次至 '+session.identifier+'？旧数据不会删除，原完成日期不变。'))return
      claiming.value=true;claimReport.value=''
      let added=0,skipped=0
      try{
        await assertStudyRecovery(session)
        // 每场独立固定 gid；中断后重扫，已确认的 gid 自动跳过，不重写原始数据。
        for(const item of scan.claimable){
          if(!activeStudyRequest(session,owner))throw Error('学习空间已切换')
          const body=JSON.stringify({format:'qbank-learning-v1',items:[item]})
          const send=(apply:boolean)=>request<{added:number;skipped:number;committed:boolean}>(session,'/v1/learning-package?apply='+apply,{
            method:'POST',headers:{'Content-Type':'application/json'},body
          })
          const preview=await send(false)
          if(!activeStudyRequest(session,owner))throw Error('学习空间已切换')
          if(preview.added===0){skipped++;continue}
          const result=await send(true)
          if(!activeStudyRequest(session,owner)||!result.committed)throw Error('导入尚未确认')
          added+=result.added;skipped+=result.skipped
        }
        await refreshHistoryAndSync(true)
        if(activeStudyRequest(session,owner))legacyPreview.value=await previewLegacyCalc(session,studyRows.value)
        claimReport.value='已认领 '+added+' 场，跳过 '+skipped+' 场；原始历史保留'
        emitStudyChanged()
      }catch(error){claimReport.value='已确认 '+added+' 场，跳过 '+skipped+' 场；中断：'+String(error)+'。重新扫描可续导。'}
      finally{claiming.value=false}
    }

    const toggleReplay=(key:string,checked:boolean)=>{
      replaySelected.value=checked?[...new Set([...replaySelected.value,key])]:replaySelected.value.filter(x=>x!==key)
    }
    function setHistoryPage(page:number){
      if(!Number.isFinite(page))return
      historyPage.value=Math.max(1,Math.min(historyPageCount.value,Math.trunc(page)))
      expanded.value=[]
    }

    const toggleExpanded = (id: string) => {
      expanded.value = expanded.value.includes(id)
        ? expanded.value.filter((item) => item !== id)
        : [...expanded.value, id]
    }

    const clearHistory = () => {
      if(!legacyView.value||!window.confirm('只删除本浏览器尚未认领的旧记录，确定继续？'))return
      clearCalcHistory();legacyCount.value=0;legacyMissing.value=0;historyPage.value=1;historyRows.value=[]
    }

    const confirmExport = () => {
      if (!kind.value) {
        showNotice('请先选择题型', true)
        return
      }
      if (kind.value.custom) {
        showNotice('暂不支持导出自定义题型', true)
        return
      }
      const count = Math.min(currentCount.value, MAX_EXPORT)
      const fileName = downloadCalcSheet(kind.value.title, generateQuestions(kind.value.id, count))
      exportOpen.value = false
      showNotice(`已生成 ${fileName}`)
    }

    // ------------------------------------------------------------ 练习

    const resetKeypad = () => {
      const base = [1, 2, 3, 4, 5, 6, 7, 8, 9]
      if (keyboardMode.value === 'reversed') base.reverse()
      else if (keyboardMode.value === 'random') base.sort(() => Math.random() - 0.5)
      digitOrder.value = base
    }

    const startTicker = () => {
      stopTicker()
      ticker = window.setInterval(updateTimer, 250)
    }

    const stopTicker = () => {
      if (ticker) window.clearInterval(ticker)
      ticker = undefined
    }

    const updateTimer = () => {
      timerText.value = formatHms((accumulated + nowMs() - questionStartedAt) / 1000)
    }

    const startPractice = () => {
      if(pendingRun.value&&!pendingRun.value.confirmed)return
      releaseRun()
      activeReplay.value=undefined;replayQueue.value=[];replayTotal.value=0
      const item = kind.value
      if (!item) {
        showNotice('请先选择题型', true)
        return
      }
      stopTicker()
      resetAnnotation()
      practiceGid=studyUuid();practiceOwner=studyOwner();practiceEnqueue=!!studySessionIdentity()?.accountId
      frozenItems.length=0;calcStudyActive.value=true
      questions.value = generateQuestions(item.id, currentCount.value, customSpec.value).map(q=>({...q,id:studyUuid()}))
      beginPrepared()
    }
    function beginPrepared(){
      answers.value = []
      index.value = 0
      input.value = ''
      accumulated = 0
      elapsedForResult.value = 0
      questionStartedAt = nowMs()
      screen.value = 'practice'
      resetKeypad()
      void nextTick(prepareCanvas)
      startTicker()
      updateTimer()
    }

    function startReplayBatch(batch:ReplayBatch){
      if(pendingRun.value&&!pendingRun.value.confirmed)return
      releaseRun()
      historyOpen.value=false;resultOpen.value=false
      activeReplay.value=batch
      kindId.value=batch.kind
      stopTicker();resetAnnotation()
      practiceGid=studyUuid();practiceOwner=studyOwner();practiceEnqueue=!!studySessionIdentity()?.accountId
      frozenItems.length=0;calcStudyActive.value=true
      questions.value=batch.items.map(item=>replayQuestion(item,batch.kind))
      beginPrepared()
    }
    function launchReplay(){
      if(!replayEnabled.value||studyOwner()!==historyOwner)return
      const batches=createReplayBatches(studyRows.value,new Set(replaySelected.value))
      if(!batches.length){historyError.value='请选择原题和可用冻结记录';return}
      replayTotal.value=batches.length;replayQueue.value=batches.slice(1);startReplayBatch(batches[0])
    }
    function continueReplay(){
      if(saving.value||saveError.value||!replayQueue.value.length)return
      const next=replayQueue.value.shift()!
      startReplayBatch(next)
    }
    const appendKey = (key: string) => {
      if (key === '.' && input.value.includes('.')) return
      if (input.value.length >= 12) return
      input.value += key
    }

    const toggleSign = () => {
      input.value = input.value.startsWith('-') ? input.value.slice(1) : `-${input.value}`
    }

    const backspace = () => {
      input.value = input.value.slice(0, -1)
    }

    /** 整组作答：提交只记答案并进入下一题，对错留到本组结束统一公布 */
    const submit = () => {
      const question = currentQuestion.value
      if (!question||saving.value||resultOpen.value) return
      const duration = Math.max(0,Math.round(nowMs() - questionStartedAt))
      accumulated += duration
      const raw = input.value
      const original=activeReplay.value?.items[index.value]
      const frozen=original?replayResult(original,question.id,raw,judge(raw,question),duration):freezeStudyItem(question,raw,judge(raw,question),duration,correctText(question))
      frozenItems.push(frozen)
      answers.value = [
        ...answers.value,
        {
          display: question.display,
          userAnswer: raw || '未作答',
          correctAnswer: original?.parameters.correctAnswer??correctText(question),
          isCorrect: judge(raw, question),
          durationMs: duration,
        },
      ]
      if (index.value + 1 >= questions.value.length) {
        finish()
        return
      }
      index.value += 1
      input.value = ''
      questionStartedAt = nowMs()
      resetAnnotation()
      resetKeypad()
      updateTimer()
    }

    const finish = () => {
      stopTicker()
      const correct = answers.value.filter((item) => item.isCorrect).length
      const answered = frozenItems.filter(item=>item.input!==null).length
      const totalMs = answers.value.reduce((sum, item) => sum + item.durationMs, 0)
      const seconds = Math.floor(totalMs / 1000)
      const evaluation = activeReplay.value||answered!==frozenItems.length?'keep-going':evaluateSession(correct, answered, totalMs/1000, timeTargetsOf(kindId.value ?? 'two-digit-add-sub'))
      elapsedForResult.value = seconds
      result.value = { correct, wrong: answered - correct, time: seconds, evaluation }
      resultOpen.value = true

      const payload:CalcSessionPayload={schemaVersion:1,finishedAt:Date.now(),kind:activeReplay.value?.kind??kindId.value??'two-digit-add-sub',mode:activeReplay.value?'replay':sessionSize.value,ruleVersion:activeReplay.value?.ruleVersion??'calc-v1',sourceGid:activeReplay.value?.rootGid??null,items:JSON.parse(JSON.stringify(frozenItems))}
      pendingRun.value=keepCalcRun({owner:practiceOwner,gid:practiceGid,payload,wire:freezeCalcWrite(practiceOwner,practiceGid,payload),enqueue:practiceEnqueue,
        questions:questions.value,answers:answers.value,result:result.value,kind:kindId.value,size:sessionSize.value,customCount:customCount.value,
        customSpec:customSpec.value,customTitle:customTitle.value,keyboardMode:keyboardMode.value,
        activeReplay:activeReplay.value,replayQueue:replayQueue.value,replayTotal:replayTotal.value,saving:false,error:'',confirmed:false})
      void persistFinished()
    }

    const persistFinished=async()=>{
      const run=pendingRun.value
      if(!run||run.confirmed||run.saving)return
      if(studyOwner()!==run.owner){run.error='学习空间已切换；结果未上传，保留在原页面';return}
      run.saving=true;run.error=''
      try {
        if(backendStorage())await writeSession(run.wire)
        else await saveStudySession(run.owner,run.gid,run.payload,run.enqueue)
        run.confirmed=true;emitStudyChanged()
        if(studyOwner()===run.owner)calcStudyActive.value=false
        if(disposed&&!run.replayQueue.length)dropCalcRun(run.owner,run)
        if(!backendStorage()&&studyOwner()===run.owner){window.dispatchEvent(new Event('qbank:study-completed'));void syncStudy()}
      }catch(error){run.error=error instanceof Error?error.message:'未能保存，请重试'}
      finally{run.saving=false}
    }
    function downloadPending(data:unknown,name:string){
      const file=new Blob([JSON.stringify(data,null,2)],{type:'application/json'})
      const url=URL.createObjectURL(file),link=document.createElement('a')
      link.href=url;link.download=name;link.click()
      window.setTimeout(()=>URL.revokeObjectURL(url),60000)
    }
    function exportPendingReplay(){
      const run=pendingRun.value
      if(!run||run.confirmed||studyOwner()!==run.owner)return
      downloadPending({format:'qbank-learning-v1',items:[{entity:'calc_session',gid:run.gid,payload:run.payload}]},'qbank-calc-unconfirmed-'+run.gid+'.json')
    }
    function exportPendingDeletion(item:CalcPendingDeletion){
      if(studyOwner()!==item.wire.owner)return
      downloadPending({idempotencyKey:item.wire.key,body:item.wire.body},'qbank-calc-delete-unconfirmed-'+item.wire.gid+'.json')
    }
    function leaveUnconfirmed(){
      if(!window.confirm('结果尚未获得服务确认，离开后不会自动重试。建议先导出未确认结果；仍要离开吗？'))return
      releaseRun();resetToSetup()
    }
    const resetToSetup = () => {
      if(saving.value||saveError.value)return
      releaseRun()
      calcStudyActive.value=false
      activeReplay.value=undefined;replayQueue.value=[];replayTotal.value=0
      stopTicker()
      resetAnnotation()
      questions.value = []
      answers.value = []
      index.value = 0
      input.value = ''
      resultOpen.value = false
      result.value = null
      screen.value = 'setup'
    }

    const restart = () => {
      if(saving.value||saveError.value)return
      resultOpen.value = false
      if(activeReplay.value){startReplayBatch(activeReplay.value);return}
      startPractice()
    }

    const askExit = () => {
      if (!answers.value.length) {
        resetToSetup()
      } else {
        exitOpen.value = true
      }
    }

    // ------------------------------------------------------------ 手写标注

    const attachCanvas = (el: unknown) => {
      canvasEl = (el as HTMLCanvasElement | null) ?? null
    }

    /** 按题面区域实际尺寸铺画布，避免高分屏下笔迹发虚 */
    const prepareCanvas = () => {
      const canvas = canvasEl
      if (!canvas) return
      const rect = canvas.getBoundingClientRect()
      const ratio = Math.min(window.devicePixelRatio || 1, 2)
      canvas.width = Math.max(1, Math.round((rect.width || 1) * ratio))
      canvas.height = Math.max(1, Math.round((rect.height || 1) * ratio))
      const context = canvas.getContext('2d')
      if (!context) {
        ctx = null
        return
      }
      context.setTransform(ratio, 0, 0, ratio, 0, 0)
      const ink = window.getComputedStyle(document.documentElement).getPropertyValue('--ink-deep').trim()
      if (ink) context.strokeStyle = ink
      context.lineWidth = 2.5
      context.lineCap = 'round'
      context.lineJoin = 'round'
      ctx = context
    }

    const resetAnnotation = () => {
      drawing = false
      lastPoint = null
      annotateOn.value = false
      const canvas = canvasEl
      if (!canvas || !ctx) return
      ctx.save()
      ctx.setTransform(1, 0, 0, 1, 0, 0)
      ctx.clearRect(0, 0, canvas.width, canvas.height)
      ctx.restore()
    }

    const toggleAnnotate = () => {
      annotateOn.value = !annotateOn.value
      if (!annotateOn.value) {
        drawing = false
        lastPoint = null
        return
      }
      void nextTick(prepareCanvas)
    }

    const clearAnnotation = () => {
      const canvas = canvasEl
      if (!canvas || !ctx) return
      ctx.save()
      ctx.setTransform(1, 0, 0, 1, 0, 0)
      ctx.clearRect(0, 0, canvas.width, canvas.height)
      ctx.restore()
    }

    const pointOf = (event: PointerEvent) => {
      const canvas = canvasEl
      if (!canvas) return { x: 0, y: 0 }
      const rect = canvas.getBoundingClientRect()
      return { x: event.clientX - rect.left, y: event.clientY - rect.top }
    }

    const penDown = (event: PointerEvent) => {
      if (!annotateOn.value || !ctx || !canvasEl) return
      event.preventDefault()
      drawing = true
      lastPoint = pointOf(event)
      ctx.beginPath()
      ctx.moveTo(lastPoint.x, lastPoint.y)
      ctx.lineTo(lastPoint.x + 0.1, lastPoint.y + 0.1)
      ctx.stroke()
      canvasEl.setPointerCapture?.(event.pointerId)
    }

    const penMove = (event: PointerEvent) => {
      if (!drawing || !ctx || !lastPoint) return
      event.preventDefault()
      const point = pointOf(event)
      ctx.beginPath()
      ctx.moveTo(lastPoint.x, lastPoint.y)
      ctx.lineTo(point.x, point.y)
      ctx.stroke()
      lastPoint = point
    }

    const penUp = () => {
      drawing = false
      lastPoint = null
    }

    const onStudyChanged=()=>{void refreshHistory()}
    const beforeUnload=(event:BeforeUnloadEvent)=>{if(calcStudyActive.value){event.preventDefault();event.returnValue=''}}
    function restoreRun(){
      const run=pendingCalcRun(historyOwner)
      if(!run)return
      if(run.confirmed&&!run.replayQueue.length){dropCalcRun(historyOwner,run);return}
      pendingRun.value=run
      practiceGid=run.gid;practiceOwner=run.owner;practiceEnqueue=run.enqueue
      kindId.value=run.kind;sessionSize.value=run.size;customCount.value=run.customCount;customSpec.value=run.customSpec
      customTitle.value=run.customTitle;keyboardMode.value=run.keyboardMode
      questions.value=run.questions;answers.value=run.answers
      frozenItems.push(...run.payload.items)
      activeReplay.value=run.activeReplay;replayQueue.value=[...run.replayQueue];replayTotal.value=run.replayTotal
      index.value=Math.max(0,run.questions.length-1);input.value=''
      result.value=run.result;elapsedForResult.value=run.result.time;timerText.value=formatHms(run.result.time)
      screen.value='practice';resultOpen.value=true;calcStudyActive.value=!run.confirmed
    }
    onMounted(()=>{restoreRun();window.addEventListener('qbank:study-changed',onStudyChanged);window.addEventListener('beforeunload',beforeUnload)})
    onBeforeUnmount(() => {
      disposed=true;calcStudyActive.value=false
      const run=pendingRun.value
      if(run?.confirmed&&!run.replayQueue.length)dropCalcRun(run.owner,run)
      window.removeEventListener('qbank:study-changed',onStudyChanged);window.removeEventListener('beforeunload',beforeUnload)
      stopTicker()
      if (noticeTimer) window.clearTimeout(noticeTimer)
    })

    // ------------------------------------------------------------ 渲染

    const setupView = () => (
      <>
        <section class="lc-card">
          <div class="lc-card-head">
            <h2>训练偏好</h2>
            <span>键盘顺序只影响数字键排列</span>
          </div>
          <div class="lc-pref-row">
            <span>键盘顺序</span>
            <button class="lc-chip on" onClick={cycleKeyboard}>{KEYBOARD_LABEL[keyboardMode.value]}</button>
          </div>
        </section>

        <section class="lc-card">
          <div class="lc-card-head">
            <h2>题型</h2>
            <span>17 个预设 + 自定义标准 / 幂运算</span>
          </div>
          {(["加减法","乘法","除法","自定义"] as const).map(group=><div class="v4-calc-group" key={group}><h3>{group}</h3><div class="lc-kind-grid">
            {CALCULATION_KINDS.filter(item=>group==="自定义"?!!item.custom:group==="除法"?item.id.endsWith("-div"):group==="乘法"?!item.custom&&!item.id.endsWith("-div")&&(item.id.includes("-by-")||item.id==="multiply-estimate"):!item.custom&&!item.id.includes("-by-")&&item.id!=="multiply-estimate").map((item) => (
              <button
                class={['lc-kind', kindId.value === item.id && 'on']} aria-pressed={kindId.value===item.id}
                onClick={() => pickKind(item)}
              >{item.title}</button>
            ))}
          </div></div>)}
          {kind.value?.custom && customTitle.value ? <p class="lc-preview">{customTitle.value}</p> : null}
        </section>

        <section class="lc-card">
          <div class="lc-pref-row lc-clickable" role="button" tabindex="0" onClick={openCount}
            onKeydown={(e) => { if (e.key === 'Enter' || e.key === ' ') openCount() }}>
            <span>题量</span>
            <span class="lc-row-value">{sizeSummary.value} ›</span>
          </div>
          <div class="lc-actions">
            <button class="primary" onClick={startPractice}>开始练习</button>
            <button class="ghost" onClick={() => exportOpen.value = true}>导出题目</button>
            <button class="ghost learner-icon-button" title="历史记录" aria-label="历史记录" onClick={openHistory}><LearnerIconLabel name="clock" label="历史记录"/></button>
          </div>
        </section>

        <p class="lc-hint">
          数字键盘逐题作答，整组答完再统一判对错；可以在题面上手写打草稿。自定义题型不支持导出图片，完成记录先保存在当前学习空间，支持同一中心账号跨端回看；旧记录不自动认领。
        </p>
      </>
    )

    const keypadView = () => (
      <div class="lc-keypad">
        <div class="lc-key-row">
          <button class="lc-key lc-key-fn" onClick={toggleSign}>±</button>
          <button class="lc-key lc-key-fn" onClick={() => { input.value = '' }}>清空</button>
          <button class="lc-key lc-key-fn" onClick={backspace}>退格</button>
        </div>
        {[0, 1, 2].map((row) => (
          <div class="lc-key-row" key={row}>
            {digitOrder.value.slice(row * 3, row * 3 + 3).map((digit) => (
              <button class="lc-key" key={digit} onClick={() => appendKey(String(digit))}>{digit}</button>
            ))}
          </div>
        ))}
        <div class="lc-key-row">
          <button class="lc-key" onClick={() => appendKey('.')}>·</button>
          <button class="lc-key" onClick={() => appendKey('0')}>0</button>
          <button class="lc-key lc-key-primary" onClick={submit}>
            {index.value + 1 >= questions.value.length ? '提交本组' : '确定'}
          </button>
        </div>
      </div>
    )

    const practiceView = () => {
      const question = currentQuestion.value
      return (
        <>
          <section class="lc-card lc-practice-card">
            <div class="lc-practice-head">
              <span>{activeReplay.value?`原题重练 ${replayTotal.value-replayQueue.value.length}/${replayTotal.value} · `:''}{progressText.value}</span>
              <div class="lc-practice-tools">
                <button
                  class={['lc-annotate', annotateOn.value && 'on']}
                  aria-pressed={annotateOn.value}
                  onClick={toggleAnnotate}
                >{annotateOn.value ? '结束标注' : '标注'}</button>
                {annotateOn.value
                  ? <button class="lc-annotate-clear" onClick={clearAnnotation}>清空标注</button>
                  : null}
                <span class="lc-timer">{timerText.value}</span>
              </div>
            </div>
            <div class="lc-practice-body">
              {targetsText.value ? <p class="lc-targets">{targetsText.value}</p> : null}
              <p class="lc-prompt">{question?.display ?? ''}</p>
              <p class="lc-echo">{input.value || '\u00a0'}</p>
              {question?.percentInput
                ? <p class="lc-hint">按百分数输入，如 25 表示 0.25</p>
                : null}
              <canvas
                ref={attachCanvas}
                class={['lc-annotate-canvas', annotateOn.value && 'on']}
                onPointerdown={penDown}
                onPointermove={penMove}
                onPointerup={penUp}
                onPointercancel={penUp}
                onPointerleave={penUp}
              />
            </div>
          </section>
          {keypadView()}
          <p class="lc-hint">整组答完后统一判对错并写入历史；中途退出不会保存本次练习。</p>
        </>
      )
    }

    return () => (
      <div class="lc">
        <header class="lc-head">
          <div>
            {screen.value === 'setup' && !props.embeddedNavigation ? <button class="ghost sm" onClick={() => openTrainingList(true)}>‹ 返回专项训练</button> : null}
            <h1>计算练习</h1>
            <p>17 个预设题型 + 自定义，整组作答后统一判题；完成后先保存本机，再同步至当前学习空间。</p>
          </div>
          {screen.value === 'practice'
            ? <button class="ghost" onClick={askExit}>退出练习</button>
            : null}
        </header>

        {notice.value ? <div class={['lc-note', noticeError.value && 'is-error']} role="status">{notice.value}</div> : null}

        <main class={["lc-main",screen.value==="setup"&&"v4-calc-setup"]}>
          {screen.value === 'setup' ? setupView() : practiceView()}
        </main>

        {countOpen.value ? (
          <div class="lc-mask" role="presentation" onClick={(e) => { if (e.target === e.currentTarget) countOpen.value = false }}>
            <div class="lc-modal" role="dialog" aria-modal="true" aria-label="题量">
              <header class="lc-modal-head"><h2>题量</h2>
                <button class="lc-x" aria-label="关闭" onClick={() => { countOpen.value = false }}>×</button>
              </header>
              <div class="lc-modal-body">
                <div class="lc-chips">
                  <button class={['lc-chip', countMode.value === 'fast' && 'on']} onClick={() => { countMode.value = 'fast' }}>快速 10</button>
                  <button class={['lc-chip', countMode.value === 'normal' && 'on']} onClick={() => { countMode.value = 'normal' }}>正常 15</button>
                  <button class={['lc-chip', countMode.value === 'custom' && 'on']} onClick={() => { countMode.value = 'custom' }}>自定义</button>
                </div>
                {countMode.value === 'custom' ? (
                  <div class="lc-field">
                    <span class="lc-field-label">题目数量（5–100）</span>
                    <div class="lc-inline">
                      <input class="lc-input" type="number" min={CUSTOM_COUNT_MIN} max={CUSTOM_COUNT_MAX}
                        value={countValue.value}
                        onInput={(e) => { countValue.value = Number((e.target as HTMLInputElement).value) }} />
                      <span>题</span>
                    </div>
                  </div>
                ) : null}
              </div>
              <footer class="lc-modal-actions">
                <button class="ghost" onClick={() => { countOpen.value = false }}>取消</button>
                <button class="primary" onClick={confirmCount}>确定</button>
              </footer>
            </div>
          </div>
        ) : null}

        {customOpen.value ? (
          <CalcCustomDialog
            initial={customInitial.value}
            onClose={() => { customOpen.value = false }}
            onConfirm={onCustomConfirm}
          />
        ) : null}

        {exportOpen.value ? (
          <div class="lc-mask" role="presentation" onClick={(e) => { if (e.target === e.currentTarget) exportOpen.value = false }}>
            <div class="lc-modal" role="dialog" aria-modal="true" aria-label="导出题目">
              <header class="lc-modal-head"><h2>导出题目</h2>
                <button class="lc-x" aria-label="关闭" onClick={() => { exportOpen.value = false }}>×</button>
              </header>
              <div class="lc-modal-body">
                <p class="lc-prewrap">{kind.value ? exportMessage.value : '请先选择题型'}</p>
                <p class="lc-hint">生成 794×1123 的练习图片，含参考答案；最多 {MAX_EXPORT} 题。自定义题型不支持导出。</p>
              </div>
              <footer class="lc-modal-actions">
                <button class="ghost" onClick={() => { exportOpen.value = false }}>取消</button>
                <button class="primary" onClick={confirmExport}>导出</button>
              </footer>
            </div>
          </div>
        ) : null}

        {historyOpen.value ? (
          <div class="lc-mask" role="presentation" onClick={(e) => { if (e.target === e.currentTarget) historyOpen.value = false }}>
            <div class={['lc-modal', 'lc-modal-wide', replayView.value && 'lc-replay-modal']} role="dialog" aria-modal="true" aria-label={replayView.value ? '速算回放' : '历史记录'}>
              <header class="lc-modal-head">
                <h2>{replayView.value ? '速算回放' : '历史记录'}</h2>
                <div class="lc-modal-head-actions">
                  {legacyView.value&&historyRows.value.length&&!backendStorage() ? <button class="ghost sm" onClick={clearHistory}>清除旧记录</button> : null}
                  <button class="lc-x" aria-label="关闭" onClick={() => { historyOpen.value = false }}>×</button>
                </div>
              </header>
              <div class="lc-modal-body">
                {legacyView.value?<p role="status">未认领的旧历史（仅本机，不同步） <button class="ghost sm" onClick={showSpaceHistory}>返回当前空间</button></p>:<>
                  <p role="status">{isLocalStudySpace()?'仅本机学习空间':'中心账号学习空间'} · {syncState.busy?'同步中':syncState.message||'尚未同步完整'}{syncState.lastSyncAt?` · 最近同步 ${new Date(syncState.lastSyncAt).toLocaleTimeString()}`:''}{syncState.pending? ` · ${syncState.pending} 场待同步`:''}{syncState.conflicts+syncState.rejected? ` · ${syncState.conflicts+syncState.rejected} 场待处理`:''}</p>
                  <div class="lc-replay-tools"><button class="ghost sm" disabled={historyPending.value||syncState.busy} onClick={()=>void refreshHistoryAndSync(true)}>同步历史</button>
                  {replayEnabled.value?<button class="ghost sm" aria-pressed={replayView.value} onClick={()=>{replayView.value=!replayView.value;legacyPreview.value=undefined}}>{replayView.value?'返回场次历史':'错题与超时复盘'}</button>:null}
                  {replayEnabled.value?<button class="ghost sm" disabled={claiming.value||historyPending.value} onClick={()=>{replayView.value=false;void scanLegacy()}}>扫描旧速算历史</button>:null}</div>
                  {unverifiedCount.value?<p class="lc-hint">此前账号身份未确认时保存了 {unverifiedCount.value} 场本机记录，保留原分区，不自动认领或上传。</p>:null}
                  {legacyCount.value?<p class="lc-hint">本机旧历史 {legacyCount.value} 场（{legacyMissing.value} 场明细或日期缺失），不归属于当前账号，不自动导入。{isLocalStudySpace()?<button class="ghost sm" onClick={showLegacy}>查看旧历史</button>:null}</p>:null}
                  {issueList.value.length?<ul>{issueList.value.map(issue=><li key={issue.gid}>场次 {issue.gid.slice(-8)} · {issue.state==='conflict'?'冲突':'拒绝'} · {issue.error}</li>)}</ul>:null}
                </>}
                {!legacyView.value&&pendingDeletes.value.length?<section aria-label="待确认删除">
                  {pendingDeletes.value.map(item=><p key={item.wire.gid} role="status">删除尚未确认{item.error?'：'+item.error:''} <button class="ghost sm" disabled={item.saving} onClick={()=>void retryDelete(item)}>重试删除</button> <button class="ghost sm" onClick={()=>exportPendingDeletion(item)}>导出删除请求</button> <button class="ghost sm" disabled={item.saving} onClick={()=>abandonDeletion(item)}>放弃重试</button></p>)}
                </section>:null}
                {historyError.value?<p role="alert">{historyError.value} <button class="ghost sm" onClick={()=>void refreshHistoryAndSync(true)}>重试读取</button></p>:null}
                {legacyPreview.value?<section class="lc-legacy-preview" aria-label="旧速算认领预览">
                  <h3>旧速算记录预览</h3>
                  <p>可复盘 {legacyPreview.value.claimable.length} 场 · 仅回看 {legacyPreview.value.onlyReview.length} 场 · 不可解析 {legacyPreview.value.invalid} 场</p>
                  <p>已有 {legacyPreview.value.existing} · 冲突 {legacyPreview.value.conflict} · 删除 {legacyPreview.value.deleted} · 其他空间 {legacyPreview.value.foreign}（不导入）</p>
                  <p>目标账号：{loadServerSession()?.identifier}；精确冻结参数齐全的场次保留原日期和 ID 认领。旧汇总数据仅回看，不记入日计划。</p>
                  <ul>{legacyPreview.value.claimable.map(row=><li key={row.gid}>{new Date(row.payload.finishedAt).toLocaleString()} · {row.payload.kind} · {row.payload.items.length} 题 · {row.gid.slice(-8)}</li>)}</ul>
                  <details><summary>仅回看旧历史</summary><ul>{legacyPreview.value.onlyReview.map((raw,i)=>{
                    const row=raw as CalcSessionRecord
                    return <li key={i}>{row.title} · {row.finishedAt} · {row.answered} 题 · {row.correct} 正确
                      {Array.isArray(row.answers)?<ol>{row.answers.map((answer,n)=><li key={n}>{String(answer.display)} · 作答 {String(answer.userAnswer)} · 答案 {String(answer.correctAnswer)}</li>)}</ol>:null}
                    </li>
                  })}</ul></details>
                  <button class="primary" disabled={claiming.value||!legacyPreview.value.claimable.length} onClick={()=>void claimLegacy()}>{claiming.value?'正在处理…':'确认认领可复盘场次'}</button>
                  <button class="ghost sm" disabled={claiming.value} onClick={()=>legacyPreview.value=undefined}>关闭预览</button>
                  {claimReport.value?<p role="status">{claimReport.value}</p>:null}
                </section>:null}
                {replayView.value?<CalcReplayReview roots={filteredRoots.value} filter={replayFilter.value} selected={replaySelected.value}
                  batchCount={createReplayBatches(studyRows.value,new Set(replaySelected.value)).length} choose={toggleReplay} filterChange={v=>replayFilter.value=v} launch={launchReplay}/>:null}
                {!replayView.value&&!legacyPreview.value&&(historyRows.value.length ? visibleHistoryRows.value.map((row) => (
                  <article class="lc-history" key={row.id} data-study-gid={legacyView.value?undefined:row.id}>
                    <div class="lc-history-head">
                      <b>{row.title}</b>
                      <span class={['lc-eval', `is-${row.evaluation}`]}>{row.studyGradeAvailable===false?'未评级':EVALUATION_LABEL[row.evaluation]}</span>
                    </div>
                    {!legacyView.value?(()=>{
                      const p=studyRowsByGid.value.get(row.id)?.payload
                      if(!p||isDeleted(p))return null
                      const s=replayStats(p.items)
                      return <p>已判 {s.graded} · 超时 {s.over}/{s.timed} · {p.sourceGid?'原题重练':'原场'}{p.sourceGid?' · 来源 '+p.sourceGid.slice(-8):''}</p>
                    })():null}
                    <p>{row.finishedAt} · {row.studyTotal!==undefined&&row.studyTotal!==row.answered?`${row.answered}/${row.studyTotal}题已答`:`${row.answered}题`} · 正确率{row.studyGraded===0?'未评':`${row.accuracy}%`} · 用时{row.studyDurationKnown===false?'未知':formatHms(row.timeSeconds)}</p>
                    {!legacyView.value?<><span>{studyRowsByGid.value.get(row.id)?.state==='synced'?'已同步':studyRowsByGid.value.get(row.id)?.state==='local-only'?'仅本机':'待同步或确认'}</span> <button class="ghost sm" onClick={()=>void removeStudy(row.id)}>删除此场</button></>:null}
                    {row.answers.length ? (
                      <>
                        <button class="ghost sm" onClick={() => toggleExpanded(row.id)}>
                          {expanded.value.includes(row.id) ? '收起明细' : '展开明细'}
                        </button>
                        {expanded.value.includes(row.id) ? (
                          <ol class="lc-detail">
                            {row.answers.map((answer, answerIndex) => (
                              <li class={answer.studyResult==='unknown'||answer.studyResult==='unanswered'?'':answer.isCorrect ? 'is-right' : 'is-wrong'} key={`${row.id}-${answerIndex}`}>
                                <span>{answerIndex + 1}. {answer.display}</span>
                                <span>你的答案：{answer.userAnswer}</span>
                                <span>正确答案：{answer.correctAnswer}</span>
                                <span>{answer.studyResult==='unanswered'?'未作答':answer.studyResult==='unknown'?'未判定':answer.isCorrect ? '正确' : '错误'}</span>
                                {!legacyView.value?(()=>{
                                  const p=studyRowsByGid.value.get(row.id)?.payload
                                  if(!p||isDeleted(p))return null
                                  const item=p.items[answerIndex]
                                  return item?<span>{durationLabel(item.durationMs)} / 目标 {targetLabel(item.targetMs)}{overTarget(item)?' · 超时':''}</span>:null
                                })():null}
                              </li>
                            ))}
                          </ol>
                        ) : null}
                      </>
                    ) : <p class="lc-hint">明细已随记录过多自动清理</p>}
                  </article>
                )) : <p class="lc-empty">暂无数据</p>)}
              </div>
              <footer class="lc-modal-actions">
                {!replayView.value&&!legacyPreview.value&&historyRows.value.length?<nav class="lc-replay-tools" aria-label="历史分页">
                  <span>共 {historyRows.value.length} 场 · 第 {currentHistoryPage.value}/{historyPageCount.value} 页 · 每页 {HISTORY_PAGE_SIZE} 场</span>
                  <button class="ghost sm learner-icon-button" title="上一页" aria-label="上一页" disabled={currentHistoryPage.value<=1} onClick={()=>setHistoryPage(currentHistoryPage.value-1)}><LearnerIconLabel name="back" label="上一页"/></button>
                  <label>跳转 <input type="number" aria-label="历史页码" style={{width:'6ch'}} min="1" max={historyPageCount.value} value={currentHistoryPage.value}
                    onChange={e=>setHistoryPage(Number((e.target as HTMLInputElement).value))}/></label>
                  <button class="ghost sm learner-icon-button" title="下一页" aria-label="下一页" disabled={currentHistoryPage.value>=historyPageCount.value} onClick={()=>setHistoryPage(currentHistoryPage.value+1)}><LearnerIconLabel name="next" label="下一页"/></button>
                </nav>:null}
                <button class="ghost" onClick={() => { historyOpen.value = false }}>关闭</button>
              </footer>
            </div>
          </div>
        ) : null}

        {exitOpen.value ? (
          <div class="lc-mask" role="presentation">
            <div class="lc-modal" role="dialog" aria-modal="true" aria-label="退出练习">
              <header class="lc-modal-head"><h2>退出练习</h2></header>
              <div class="lc-modal-body"><p>退出后本次练习记录将丢失，确定退出吗？</p></div>
              <footer class="lc-modal-actions">
                <button class="ghost" onClick={() => { exitOpen.value = false }}>取消</button>
                <button class="primary" onClick={() => { exitOpen.value = false; resetToSetup() }}>退出</button>
              </footer>
            </div>
          </div>
        ) : null}

        {resultOpen.value && result.value ? (
          <div class="lc-mask" role="presentation">
            <div class="lc-modal" role="dialog" aria-modal="true" aria-label="练习结果">
              <header class="lc-modal-head">
                <h2>{activeReplay.value?'原题重练结果':'练习结果'}</h2>
                <span class={['lc-eval', `is-${result.value.evaluation}`]}>{activeReplay.value?`达标 ${frozenItems.filter(x=>replayState(x)==='met').length}/${frozenItems.length}`:EVALUATION_LABEL[result.value.evaluation]}</span>
              </header>
              <div class="lc-modal-body">
                <p class="lc-result-line">共答对了：<b>{result.value.correct}</b> 道题，共答错了：<b>{result.value.wrong}</b> 道题，总计用时：<b>{formatHms(elapsedForResult.value)}</b></p>
                {activeReplay.value?<p>未作答 {frozenItems.filter(x=>x.input===null).length} · 超时 {frozenItems.filter(overTarget).length} · 剩余来源批次 {replayQueue.value.length}</p>:null}
                {answers.value.length ? (
                  <ol class="lc-detail">
                    {answers.value.map((answer, answerIndex) => (
                      <li class={answer.isCorrect ? 'is-right' : 'is-wrong'} key={answerIndex}>
                        <span>{answerIndex + 1}. {answer.display}</span>
                        <span>你的答案：{answer.userAnswer}</span>
                        <span>正确答案：{answer.correctAnswer}</span>
                        <span>{frozenItems[answerIndex]?.input===null?'未作答':answer.isCorrect ? '正确' : '错误'}</span>
                        {activeReplay.value?<span>{durationLabel(frozenItems[answerIndex]?.durationMs??null)} / {targetLabel(frozenItems[answerIndex]?.targetMs??null)}</span>:null}
                      </li>
                    ))}
                  </ol>
                ) : null}
              </div>
              <footer class="lc-modal-actions">
                {saving.value?<p role="status">正在保存本机记录…</p>:saveError.value?<><p role="alert">保存尚未确认：{saveError.value}</p><p>本页内存保留原场次，站内切换可恢复；刷新或关闭前请先导出。</p><button class="primary" onClick={()=>void persistFinished()}>重试保存</button>
                <button class="ghost" onClick={exportPendingReplay}>导出未确认结果</button>
                <button class="ghost" onClick={leaveUnconfirmed}>结束未确认练习</button></>:<p role="status">已保存当前学习空间</p>}
                <button class="ghost" disabled={saving.value||!!saveError.value} onClick={()=>{if(!replayQueue.value.length||window.confirm('尚有 '+replayQueue.value.length+' 个来源批次未练习，结束本次重练？'))resetToSetup()}}>返回选择</button>
                {activeReplay.value&&replayQueue.value.length?<button class="primary" disabled={saving.value||!!saveError.value} onClick={continueReplay}>下一来源批次</button>:<button class="primary" disabled={saving.value||!!saveError.value} onClick={restart}>{activeReplay.value?'再次重练本组':'再来一组'}</button>}
              </footer>
            </div>
          </div>
        ) : null}
      </div>
    )
  },
})
