import ControlledStudyRecovery from './ControlledStudyRecovery'
import {studyRecoveryMessage,STUDY_RESTORE_PAUSED} from '../../features/learning/study-recovery'
import {studySyncState} from '../../features/learning/study-sync'
import LearningTransfer from '../system/LearningTransfer'
import {
  computed, defineComponent, onBeforeUnmount, onMounted, ref,
} from 'vue'
import { loadSets, openClientSet, state } from '../../features/editor/paper-store'
import {setTree} from '../../features/editor/suite-tree'
import { serverMode } from '../../shared/api/api'
import type { Question } from '../../types'
import type { SessionOverrides, SessionPreset } from '../../features/exam/session'
import { exam } from '../../features/exam/exam'
import { readFullQuery } from '../../shared/ui/fullview'
import { learningApi, type LearningRecordSummary } from '../../features/learning/learning-api'
import {
  learningRoute, openLearningLibrary, openLearningReport,
  openLearningStudy, readLearningRoute, writeLearningRoute, openLearningReciteDirectory, openTrainingList, contrastRecommendation, openLearningEssay,
} from '../../features/learning/learning-shell'
import { startLearningExam, readLastLearningSession, type LearningStartOptions } from '../../features/learning/learning-session'
import {newSessionId,loadDraft,writeDraftPointer} from '../../features/exam/exam-draft'
import PaceSetup from './PaceSetup'
import {beginPace,paceCapability,releasePace,retryPaceResults,checkpointPace,type PaceInitial} from '../../features/learning/pace-learning'
import { prepareRecordResume } from '../../features/learning/record-resume'
import LearningLibrary from './LearningLibrary'
import LearningStudy from './LearningStudy'
import TrainingList from '../exam/TrainingList'
import LearningRecite from './LearningRecite'
import LearningCalc from './LearningCalc'
import ContrastStudy from './ContrastStudy'
import {contrastApi,sameOriginSession,supportsContrast} from '../../features/learning/contrast-study'
import LearningExam from './LearningExam'
import EssayCatalogPreview from '../editor/EssayCatalogPreview'
import {essayCapability,essayPublishedPaperIds} from '../../features/learning/essay-client'
import LearningReport from './LearningReport'
import MathTimedWorkspace from './MathTimedWorkspace'
import {mathCapability,sameMathSession} from '../../features/learning/math-receipt'

import FullView from '../layout/FullView'
import ClientModalHost from '../layout/ClientModalHost'
import ServerLogin from '../system/ServerLogin'


import { loadServerSession } from '../../shared/api/server-api'
import { registerLearningClient } from '../../features/learning/learning-client'
import { clearServerSession } from '../../shared/api/server-api'





import { initTheme, theme, toggleTheme } from '../../shared/ui/theme'
import { reviewTasksEnabled } from '../../shared/core/platform'
import '../../features/learning/learning-center.scss'

/** 明暗切换：白天显示月亮（切到夜间），夜里显示太阳 */
const ThemeIcon = () => {
  const dark = theme.mode === 'dark'
  return (
    <svg viewBox="0 0 16 16" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.25" stroke-linecap="round" aria-hidden="true">
      {dark
        ? (
          <>
            <circle cx="8" cy="8" r="3.1" />
            <path d="M8 1.4v1.3M8 13.3v1.3M1.4 8h1.3M13.3 8h1.3M3.3 3.3l.9.9M11.8 11.8l.9.9M12.7 3.3l-.9.9M4.2 11.8l-.9.9" />
          </>
        )
        : <path d="M13.4 9.8A5.8 5.8 0 0 1 6.2 2.6a5.9 5.9 0 1 0 7.2 7.2Z" />}
    </svg>
  )
}

/**
 * /client/ 共用学习壳。
 * 学习工作台为默认入口，保留旧版解析、记录与复习链接，
 * 以便桌面端既有深链和本地会话继续可用。
 */
export default defineComponent({
  name: 'LearningApp',
  setup() {
    const recoveryNotice=ref(''),controlledRecoveryOpen=ref(false)
    function refreshRecovery(){const session=loadServerSession();recoveryNotice.value=session?(studyRecoveryMessage(session)||(studySyncState().message===STUDY_RESTORE_PAUSED?STUDY_RESTORE_PAUSED:'')):''}
    const ready = ref(false)
    const loadError = ref('')
    const catalogReady = ref(false)
    const classicQuery = ref(readClassicQuery())
    const resolvingRecord = ref(false)
    const paceEnabled=ref(false)
    const contrastEnabled=ref(false),contrastChecked=ref(false)
    const essayEnabled=ref(false),essayChecked=ref(false)
    const mathEnabled=ref(false),mathOpen=ref(false)
    const essayPapers=ref<Set<string>>(new Set())
    let essayRequestGeneration=0
    const paceSetup=ref<{questions:Question[];title:string;options:LearningStartOptions&{paceRequested?:boolean;durationMin?:number}}>()
    let paceRetryTimer:number|undefined

    const hasSession = () => !!loadServerSession() || !serverMode()

    const prepare = async () => {
      if (!hasSession()) return
      refreshRecovery()
      const namedSession = loadServerSession()
      mathEnabled.value=false;mathOpen.value=false
      if(namedSession)void mathCapability(namedSession).then(ok=>{if(sameMathSession(namedSession))mathEnabled.value=ok})
      if (namedSession) {void registerLearningClient(namedSession).catch(() => {});void paceCapability(namedSession).then(supported=>paceEnabled.value=supported)}
      essayEnabled.value=false;essayChecked.value=false;essayPapers.value=new Set()
      const essayGeneration=++essayRequestGeneration
      const currentEssaySession=()=>{const current=loadServerSession();return essayGeneration===essayRequestGeneration&&current?.token===namedSession?.token&&current?.baseUrl===namedSession?.baseUrl&&current?.accountId===namedSession?.accountId}
      if(namedSession)void essayCapability(namedSession).then(async c=>{
        if(!currentEssaySession())return
        essayEnabled.value=!!c
        if(c){const ids=await essayPublishedPaperIds(namedSession);if(currentEssaySession())essayPapers.value=ids}
      }).finally(()=>{if(currentEssaySession())essayChecked.value=true})
      else essayChecked.value=true
      contrastEnabled.value=false;contrastChecked.value=false
      const contrastSession=sameOriginSession()
      if(contrastSession)void contrastApi(contrastSession).capabilities().then(c=>contrastEnabled.value=supportsContrast(c)).catch(()=>{}).finally(()=>contrastChecked.value=true)
      else contrastChecked.value=true
      ready.value = false
      catalogReady.value = false
      loadError.value = ''
      try {
        readLearningRoute()
        await loadSets()
        catalogReady.value = true
        if (state.sets.length && !state.paper) {
          const visible = setTree(state.sets)
          const firstPlayable=(nodes:typeof visible):number|undefined=>{for(const n of nodes){if(n.set.paperCount>0)return n.set.id;const child=firstPlayable(n.children);if(child!==undefined)return child}}
          const first=firstPlayable(visible)??visible[0]?.set.id
          if(first!==undefined)await openClientSet(first)
        }
        if(learningRoute.view==='exam'&&!exam.open){
          // 重载后的真实题序来自后端确认草稿，不重新抽题或用当前卷替代旧题面。
          const last=readLastLearningSession()
          const draft=last?.sessionId?await loadDraft(last.sessionId):null
          if(last&&draft?.questions?.length&&draft.paperGid===last.paperGid&&draft.sheetKey===last.sheetKey){
            startLearningExam(draft.questions,last.name,{preset:last.preset,overrides:last.overrides,sessionId:last.sessionId,resume:true,
              paperGid:last.paperGid,paperName:last.paperName,sheetKey:last.sheetKey,scope:last.scope,sourceKey:last.sourceKey})
          }else{
            loadError.value='未找到已确认考试草稿，不能猜测原作答。'
            openLearningStudy('overview',true)
          }
        }
        if (learningRoute.view === 'report' && !learningRoute.recordGid && learningRoute.numericRecordId) {
          resolvingRecord.value = true
          learningRoute.recordGid = await learningApi.resolveRecordGid(learningRoute.numericRecordId)
          writeLearningRoute(true)
        }
      } catch (e) {
        loadError.value = e instanceof Error ? e.message : '题库加载失败'
      } finally {
        resolvingRecord.value = false
        ready.value = true
      }
    }

    const startNow = (questions: Question[], title: string, options: {
      preset?: SessionPreset
      overrides?: SessionOverrides
      wrongOnly?: boolean
      scope?: string
      sourceKey?: string
      paperGid?: string
      paperName?: string
      sheetKey?: string
      sessionId?: string
      resume?: boolean
    } = {}) => {
      startLearningExam(questions, title, {
        preset: options.preset,
        overrides: options.overrides,
        wrongOnly: options.wrongOnly,
        scope: options.scope,
        sourceKey: options.sourceKey,
        paperGid: options.paperGid || String(state.paper?.sheets[state.sheet]?.serverGid ?? ''),
        paperName: options.paperName || (state.paper?.name ?? ''),
        sheetKey: options.sheetKey || String(state.paper?.id ?? state.paper?.name ?? 'sheet'),
        sessionId: options.sessionId,
        resume: options.resume,
      })
      learningRoute.view = 'exam'
      writeLearningRoute()
    }

    const start=(questions:Question[],title:string,options:LearningStartOptions&{paceRequested?:boolean;durationMin?:number}={})=>{
      if(options.paceRequested&&paceEnabled.value){paceSetup.value={questions,title,options};return}
      releasePace()
      startNow(questions,title,options)
    }
    const launchPace=async(value:PaceInitial)=>{
      const picked=paceSetup.value
      if(!picked)throw Error('没有已选试卷')
      const id=newSessionId()
      await beginPace(id,value)
      paceSetup.value=undefined
      startNow(picked.questions,picked.title+' · 模块控时',{...picked.options,sessionId:id,overrides:{
        ...picked.options.overrides,timingEnabled:true,durationMin:picked.options.durationMin??0
      }})
      writeDraftPointer(exam.paperGid,exam.sheetKey,id)
      await (await import('../../features/exam/exam')).persistExamDraft()
      await checkpointPace()
    }
    const resumeRecord = async (record: LearningRecordSummary, mode: 'resume' | 'practice') => {
      const request = await prepareRecordResume(record, mode)
      const { toast } = await import('../../features/editor/paper-store')
      const collected = request
      if (!collected.questions.length) {
        toast('没有找到这份记录的题目；可能已删除、禁用或属于其他未同步题库', 'err')
        return
      }
      start(collected.questions, `${request.title} · ${collected.questions.length} 题`, {
        ...request.options,
        wrongOnly: request.options.preset === 'wrong_redo',
      })
      if (mode === 'resume' && request.needsFreshPractice) {
        toast('本机没有这场记录的答案草稿；现在按原题开始新练习，不会取得其他设备上的作答。', 'ok')
      }
    }

    const onSubmitted = (gid: string) => {
      const position = exam.results.findIndex((r) => r.question._uid === exam.questions[exam.position]?._uid)
      exam.open = false
      openLearningReport(gid, Math.max(0, position))
    }

    const onPopState = () => {
      classicQuery.value = readClassicQuery()
      if (classicQuery.value) return
      if (!ready.value) void prepare()
      else readLearningRoute()
    }

    const logout=async()=>{
      if(!window.confirm('确认退出当前服务？'))return
      clearServerSession();window.location.reload()
    }
    const onOtherSession=(event:StorageEvent)=>{
      if(event.key==='qbank-server-session'&&event.oldValue!==event.newValue)window.location.reload()
      if(event.key?.startsWith('qbank-study-recovery-v1:'))refreshRecovery()
    }

    onMounted(() => {
      initTheme()
      window.addEventListener('popstate', onPopState)
      if (!classicQuery.value) void prepare()


      window.addEventListener('qbank:study-recovery-paused',refreshRecovery)
      window.addEventListener('qbank:study-changed',refreshRecovery)
      window.addEventListener('storage',onOtherSession)
      window.addEventListener('online',retryPaceResults)
      window.addEventListener('focus',retryPaceResults)
      paceRetryTimer=window.setInterval(()=>void retryPaceResults(),30000)
      void retryPaceResults()


    })
    onBeforeUnmount(() => {
      window.removeEventListener('popstate', onPopState)
      window.removeEventListener('qbank:study-recovery-paused',refreshRecovery)
      window.removeEventListener('qbank:study-changed',refreshRecovery)
      window.removeEventListener('storage',onOtherSession)
      window.removeEventListener('online',retryPaceResults)
      window.removeEventListener('focus',retryPaceResults)
      if(paceRetryTimer)window.clearInterval(paceRetryTimer)


    })

    if (!hasSession()) {
      return () => <ServerLogin productName="题库学习端" />
    }

    const mainSection = computed(() => {
      if (learningRoute.view === 'report' || learningRoute.view === 'study' && learningRoute.studyTab === 'records' || learningRoute.view === 'library' && learningRoute.tab === 'records') return 'records'
      if (learningRoute.view === 'study' && learningRoute.studyTab === 'review' || learningRoute.view === 'library' && ['wrong','favorites','mastered'].includes(learningRoute.tab)) return 'review'
      if (['library','training','recite','calc','contrast','exam','essay'].includes(learningRoute.view)) return 'practice'
      return 'study'
    })
    const isPractice = computed(() => mainSection.value === 'practice' && learningRoute.view !== 'exam')
    const isReview = computed(() => mainSection.value === 'review')
    return () => {
      if(mathOpen.value)return <MathTimedWorkspace onBack={()=>mathOpen.value=false}/>
      if (classicQuery.value) {
        return <FullView query={classicQuery.value} client onReturnToLibrary={() => {
          classicQuery.value = null
          openLearningLibrary('papers')
          if (!ready.value) void prepare()
        }} />
      }
      if (!ready.value || resolvingRecord.value) {
        return <div class="learning-loading" role="status">正在准备学习记录与试卷…</div>
      }
      if (loadError.value && !state.paper
        && (learningRoute.view === 'exam' || (learningRoute.view === 'library' && !catalogReady.value))) {
        return <div class="learning-empty" role="alert"><h2>题库暂时无法加载</h2><p>{loadError.value}</p>
          <button class="primary" onClick={() => void prepare()}>重新连接</button></div>
      }
      return (
        <div class="learning-app learning-home-v2" data-view={learningRoute.view}>
          <header class="la-topbar">
            <button class="la-brand" onClick={() => openLearningLibrary('papers')} aria-label="返回学习首页">
              <span class="la-brand-mark" aria-hidden="true">Q</span>
              <span><b>题库学习</b><small>{'当前服务'}</small></span>
            </button>
            <nav aria-label="主导航">
              <button class={mainSection.value === 'study' ? 'on' : ''} aria-current={mainSection.value === 'study'?'page':undefined} onClick={() => openLearningStudy('overview')}>学习中心</button>
              <button class={mainSection.value === 'practice' ? 'on' : ''} aria-current={mainSection.value === 'practice'?'page':undefined} onClick={() => openLearningLibrary('papers')}>练习</button>
              <button class={mainSection.value === 'review' ? 'on' : ''} aria-current={mainSection.value === 'review'?'page':undefined} onClick={() => openLearningLibrary('wrong')}>复习</button>
              <button class={mainSection.value === 'records' ? 'on' : ''} aria-current={mainSection.value === 'records'?'page':undefined} onClick={() => openLearningStudy('records')}>成绩</button>
            </nav>
            <div class="la-user">
              <LearningTransfer />
              {mathEnabled.value&&!exam.open?<button class="ghost sm" title="数学限时正式作答" onClick={()=>mathOpen.value=true}>数学限时</button>:null}

              <span>{loadServerSession()?.identifier || '本地学习者'}</span>
              <button
                class="theme-btn"
                title={theme.mode === 'dark' ? '切到白天' : '切到夜间'}
                aria-label={theme.mode === 'dark' ? '切到白天' : '切到夜间'}
                onClick={toggleTheme}
              >
                <ThemeIcon />
              </button>


              {loadServerSession() ? <button class="ghost sm" onClick={()=>void logout()}>退出登录</button> : null}
            </div>
          </header>
          {recoveryNotice.value?<div class="la-connection-warning" role="alert">{recoveryNotice.value} <button onClick={()=>controlledRecoveryOpen.value=true}>受控恢复</button></div>:null}
          {controlledRecoveryOpen.value?<ControlledStudyRecovery onClose={()=>controlledRecoveryOpen.value=false} onRecovered={()=>{refreshRecovery();window.location.reload()}}/>:null}
          {loadError.value ? <div class="la-connection-warning" role="status">题库内容暂未刷新：{loadError.value}。仍可查看已加载记录或稍后重试。</div> : null}


          <main class="la-main">
            {isPractice.value ? <nav class="la-context-nav" aria-label="练习栏目">
              <button class={learningRoute.view === 'library' && learningRoute.tab === 'papers' ? 'on' : ''} onClick={()=>openLearningLibrary('papers')}>试卷练习</button>
              <button class={['training','recite','calc','contrast'].includes(learningRoute.view) ? 'on' : ''} onClick={()=>openTrainingList()}>专项训练</button>
            </nav> : null}
            {isReview.value ? <nav class="la-context-nav" aria-label="复习栏目">
              <button class={learningRoute.view === 'library' && learningRoute.tab === 'wrong' ? 'on' : ''} onClick={()=>openLearningLibrary('wrong')}>错题</button>
              {reviewTasksEnabled ? <button class={learningRoute.view === 'study' && learningRoute.studyTab === 'review' ? 'on' : ''} onClick={()=>openLearningStudy('review')}>到期复习</button> : null}
              <button class={learningRoute.view === 'library' && learningRoute.tab === 'favorites' ? 'on' : ''} onClick={()=>openLearningLibrary('favorites')}>收藏</button>
              <button class={learningRoute.view === 'library' && learningRoute.tab === 'mastered' ? 'on' : ''} onClick={()=>openLearningLibrary('mastered')}>已掌握</button>
            </nav> : null}
            {learningRoute.view === 'library' ? (
              <LearningLibrary
                initialTab={learningRoute.tab}
                embeddedNavigation
                onOpenRecord={(gid, position) => openLearningReport(gid, position ?? 0)}
                onStart={start}
                onResumeRecord={(record) => resumeRecord(record, 'resume')}
                onPracticeRecord={(record) => resumeRecord(record, 'practice')}
                paceAvailable={paceEnabled.value}
                essayPaperGids={essayPapers.value}
                onOpenEssay={(paperGid:string)=>openLearningEssay("",false,paperGid)}
                onTabChange={openLearningLibrary}
              />
            ) : null}
            {learningRoute.view === 'study' ? (
              <LearningStudy
                initialTab={learningRoute.studyTab}
                embeddedNavigation
                onStart={start}
                onOpenRecord={(gid, position) => openLearningReport(gid, position ?? 0)}
                onOpenLibrary={(tab) => openLearningLibrary(tab)}
                onResumeRecord={(record) => resumeRecord(record, 'resume')}
                onPracticeRecord={(record) => resumeRecord(record, 'practice')}
              />
            ) : null}
            {learningRoute.view === 'training' ? <TrainingList contrastAvailable={contrastEnabled.value} /> : null}
            {learningRoute.view === 'recite' ? (
              <LearningRecite key={learningRoute.reciteDirectory?"workspace-directory:"+learningRoute.reciteItem:"legacy-recitation"}
                directoryOnly={learningRoute.reciteDirectory}
                contrastAvailable={contrastEnabled.value}
                embeddedNavigation
                initialDomain={learningRoute.reciteDomain}
                initialItem={learningRoute.reciteItem}
              />
            ) : null}
            {learningRoute.view==='contrast'?(contrastEnabled.value?<ContrastStudy enabled={true} recommendation={contrastRecommendation.value}/>:<div class="learning-empty" role="status"><h2>{contrastChecked.value?'当前服务尚未开放实词辨析':'正在检查服务能力'}</h2><button class="ghost" onClick={()=>openLearningReciteDirectory()}>返回背诵目录</button></div>):null}
            {learningRoute.view==='essay'?(essayEnabled.value?<EssayCatalogPreview access="client" initialRecordGid={learningRoute.recordGid} initialPaperGid={learningRoute.essayPaperGid} onRecordChange={(id:string)=>openLearningEssay(id,false,learningRoute.essayPaperGid)}/>:<div class="learning-empty" role="status"><h2>{essayChecked.value?'当前服务尚未开放申论训练':'正在检查申论服务能力'}</h2><button class="ghost" onClick={()=>openLearningLibrary('papers')}>返回练习</button></div>):null}
            {learningRoute.view === 'calc' ? (
              <LearningCalc embeddedNavigation />
            ) : null}
            {learningRoute.view === 'report' ? (
              <LearningReport
                initialGid={learningRoute.recordGid}
                initialNumericId={learningRoute.numericRecordId}
                initialPosition={learningRoute.position}
                onBack={() => openLearningLibrary('records')}
                onPractice={(questions, title, wrongOnly) => start(questions, title, {
                  preset: wrongOnly ? 'wrong_redo' : 'paper_practice',
                  wrongOnly,
                })}
              />
            ) : null}
          </main>
          <ClientModalHost />
          {paceSetup.value?<PaceSetup questions={paceSetup.value.questions} title={paceSetup.value.title} durationMin={paceSetup.value.options.durationMin} onStart={launchPace} onCancel={()=>paceSetup.value=undefined}/>:null}

          {learningRoute.view === 'exam' || exam.open ? (
            <LearningExam onExit={() => {
              exam.open = false
              openLearningLibrary('papers')
            }} onSubmitted={onSubmitted} />
          ) : null}
        </div>
      )
    }
  },
})

function readClassicQuery() {
  const view = new URLSearchParams(window.location.search).get('view')
  return view === 'classic' ? readFullQuery(undefined, true) : null
}
