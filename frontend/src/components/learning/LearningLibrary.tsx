import { LearnerGlyph, LearnerIconLabel } from './LearnerIcon'
import { CatalogPracticeProgress } from './CatalogPracticeProgress'
import { paperPracticeProgress, suitePracticeProgress } from '../../features/learning/catalog-practice-progress'
import '../../features/learning/learning-catalog.scss'
import {webState} from '../../shared/api/web-state'
import {
  computed, defineComponent, h, nextTick, onBeforeUnmount, onMounted, onUnmounted, ref, watch,
} from 'vue'
import type { PropType } from 'vue'
import { reviewTasksEnabled } from '../../shared/core/platform'
import { catalogPaperType, paperCatalogTree } from '../../features/editor/paper-catalog-tree'
import { PAPER_KINDS, PAPER_KIND_LABEL, type PaperKind, type Question, type SetPaperInfo } from '../../types'
import { askConfirm, groupsOf, openClientSet, loadQuestionSheetsForGids, state, toast } from '../../features/editor/paper-store'
import { chaptersOf } from '../../shared/render/qview'
import { currentOfflineOwner, ownerKey } from '../../features/learning/offline-db'
import type { SessionPreset } from '../../features/exam/session'
import {
  appendManualAction, collectReviewQuestions, loadReviewData, projectReviewStates,
  queryReview, refreshReviewUi, reviewUi, saveReviewData, setFavoriteByGid,
  syncReviewFromServer,
} from '../../features/learning/review'
import { learningApi, type DeleteLearningRecordOptions, type LearningRecordSummary } from '../../features/learning/learning-api'
import { serverMode } from '../../shared/api/api'
import LearningRecordsPanel from './LearningRecordsPanel'
import LearningGradeSettings from './LearningGradeSettings'
import {loadServerSession,privateAnswerStatus} from '../../shared/api/server-api'
import type {SessionOverrides} from '../../features/exam/session'

type LibraryTab = 'papers' | 'records' | 'wrong' | 'favorites' | 'mastered'
const libraryViews=new Map<string,{search:string;paperFilter:string;typeFilter:string;mastery:string;time:string;pending:boolean;paperSearch:string;paperStatus:string;paperType:string;source:string;folded:number[];scroll:number}>()

interface PendingQuestionRow {
  gid: string
  recordGid: string
  recordName: string
  paperName: string
  position: number
  stem: string
  type: string
  updatedAt: number
}

/** 学习端首页：试卷入口、成绩记录、错题/收藏/掌握共用一个外壳。 */
export default defineComponent({
  name: 'LearningLibrary',
  props: {
    initialTab: { type: String as PropType<LibraryTab>, default: 'papers' },
    embeddedNavigation: Boolean,
    paceAvailable:Boolean,
    essayPaperGids: { type: Object as PropType<ReadonlySet<string>>, default: () => new Set<string>() },
    onOpenEssay: Function as PropType<(paperGid:string)=>void>,
    onOpenRecord: { type: Function as PropType<(gid: string, position?: number) => void>, required: true },
    onStart: {
      type: Function as PropType<(questions: Question[], title: string, options: {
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
        paceRequested?:boolean
        durationMin?:number
      }) => void>,
      required: true,
    },
    onTabChange: Function as PropType<(tab: LibraryTab) => void>,
    onResumeRecord: {
      type: Function as PropType<(record: LearningRecordSummary) => void | Promise<void>>,
      default: undefined,
    },
    onPracticeRecord: {
      type: Function as PropType<(record: LearningRecordSummary) => void | Promise<void>>,
      default: undefined,
    },
  },
  setup(props) {
    const tab = ref<LibraryTab>(props.initialTab)
    const privatePracticeAvailable=ref(false)
    const records = ref<LearningRecordSummary[]>([])
    const loading = ref(false)
    const catalogRecordsKnown = ref(false)
    const error = ref('')
    const incomplete = ref(false)
    const search = ref('')
    const paperFilter = ref('all')
    const typeFilter = ref('all')
    const masteryFilter = ref('open')
    const timeFilter = ref('all')
    const pendingOnly = ref(false)
    const filterOpen=ref(false), paperView=ref<"list"|"card">("list"), paperStatus=ref("all")
    try{if(webState.getItem("fenbi.paper.view")==="card")paperView.value="card"}catch{}
    const setPaperView=(value:"list"|"card")=>{paperView.value=value;try{webState.setItem("fenbi.paper.view",value)}catch{}}
    const typeName:Record<string,string>={single:"单选",multi:"多选",uncertain:"不定项",truefalse:"判断",fill:"填空",subjective:"主观",match:"配对",order:"排序"}
    const clearReviewFilters=()=>{search.value="";paperFilter.value=typeFilter.value=timeFilter.value="all";masteryFilter.value="open";pendingOnly.value=false}
    const reviewVersion = ref(0)
    const startingGids = ref(false)
    const reviewSyncing = ref(false)
    const reviewSyncError = ref('')
    const pendingQuestions = ref<PendingQuestionRow[]>([])
    const loadingPending = ref(false)
    let reviewRequestSeq = 0

    const sheets = computed(() => state.paper?.sheets ?? [])
    const availableQuestions = computed(() => sheets.value.flatMap(s => s.questions.filter(q => !q.disabled)))
    const switching=ref(false),groupQuery=ref(''),groupCollapsed=ref(new Set<number>()),paperSearch=ref('')
    const groupDialog=ref<HTMLDialogElement>()
    const groupRows=computed(()=>paperCatalogTree(state.sets,false,groupQuery.value,groupCollapsed.value,true))
    const folded=ref(new Set<number>()),paperType=ref(''),source=ref('')
    const filtered=computed(()=>!!(paperSearch.value.trim()||paperType.value||source.value||paperStatus.value!=='all'))
    const latest=computed(()=>{
      const byPaper=new Map<string,LearningRecordSummary>()
      for(const r of records.value){
        if(!r.paperGid||(r.status!=='ongoing'&&r.status!=='done'))continue
        const prev=byPaper.get(r.paperGid)
        if(!prev||(r.status===prev.status?r.updatedAt>prev.updatedAt:r.status==='ongoing'))byPaper.set(r.paperGid,r)
      }
      return byPaper
    })
    const paperRecord=(p:SetPaperInfo)=>latest.value.get(p.serverGid||String(p.id))
    const catalogSets=computed(()=>state.sets.map(set=>{
        if(set.id!==state.paper?.id)return set
        const papers=sheets.value.flatMap((s,i)=>{
          if(!set.paperCount&&!s.questions.length&&s.id==null)return []
          const enabled=s.questions.filter(q=>!q.disabled)
          return [{id:s.id??-i-1,name:s.name,serverGid:s.serverGid,sourceKind:s.sourceKind,
            durationMin:s.durationMin,totalScore:s.totalScore,missingAnswers:0,questionCount:enabled.length,
            subjectiveCount:enabled.filter(q=>q.type==='subjective').length}]
        })
        return {...set,papers}
      }))
    const suiteProgress=computed(()=>suitePracticeProgress(catalogSets.value,paperRecord,catalogRecordsKnown.value))
    const catalog=computed(()=>{
      const filter=(p:SetPaperInfo)=>(!paperType.value||catalogPaperType(p)===paperType.value)
        &&(!source.value||source.value===p.sourceKind)
        &&(paperStatus.value==='all'||(paperRecord(p)?.status??'new')===paperStatus.value)
      return paperCatalogTree(catalogSets.value,false,paperSearch.value,folded.value,true,{
        filter:paperType.value||source.value||paperStatus.value!=='all'?filter:undefined,
      })
    })
    const sheetIndex=(p:SetPaperInfo)=>sheets.value.findIndex((s,i)=>p.serverGid?s.serverGid===p.serverGid:(s.id??-i-1)===p.id)
    const expandedPaper=ref('')
    async function openPaper(setId:number,p:SetPaperInfo,action:'details'|'practice'|'exam'|'pace'|'private'){
      if(switching.value)return
      const key=setId+'-'+p.id
      if(action==='details'&&expandedPaper.value===key){expandedPaper.value='';return}
      const owner=ownerKey(currentOfflineOwner())
      const active=()=>!disposed&&tab.value==='papers'&&owner===ownerKey(currentOfflineOwner())
      switching.value=true
      try{
        if(state.paper?.id!==setId&&!await openClientSet(setId,active))return
        if(!active())return
        const index=sheetIndex(p)
        if(state.paper?.id!==setId||index<0||!sheets.value[index].questions.some(q=>!q.disabled)){
          toast('试卷已更新或没有可作答题，请刷新目录','err')
          return
        }
        if(action==='details'){expandedPaper.value=key;return}
        startPaper(index,action==='exam'||action==='pace'?'paper_exam':'paper_practice',action==='pace',action==='private')
      }catch(e){toast(e instanceof Error?e.message:'读取试卷失败','err')}
      finally{switching.value=false}
    }
    let disposed=false
    function toggleGroup(id:number){const next=new Set(groupCollapsed.value);next.has(id)?next.delete(id):next.add(id);groupCollapsed.value=next}
    function openGroups(){groupQuery.value='';groupDialog.value?.showModal()}
    async function changeSet(id:number){
      if(switching.value)return
      if(state.paper?.id===id){revealGroup(id);return}
      switching.value=true
      try{if(await openClientSet(id)){revealGroup(id)}}
      catch(error){toast(error instanceof Error?error.message:'题库切换失败','err')}
      finally{switching.value=false}
    }

    const reviewRows = computed(() => {
      // 显式读取 reviewUi，收藏/手动动作后触发重算。
      void reviewUi.favoriteGids
      void reviewVersion.value
      const data = loadReviewData()
      const states = projectReviewStates(data)
      const metas = data.metas
      const favorites = new Set(data.favorites)
      let gids: string[] = []
      if (tab.value === 'favorites') gids = data.favorites
      else if (tab.value === 'mastered') gids = queryReview(data, 'mastered').map((s) => s.questionGid)
      else {
        gids = [...states.values()]
          .filter((s) => s.status !== 'suspended' && (masteryFilter.value === 'mastered'
            ? s.status === 'mastered'
            : masteryFilter.value === 'active'
              ? s.status === 'active'
              : s.status !== 'mastered'))
          .filter((s) => s.lastOutcome === 'wrong' || s.lastOutcome === 'partial')
          .map((s) => s.questionGid)
      }
      const now = Date.now()
      const cutoff = timeFilter.value === '7d' ? now - 7 * 86400_000
        : timeFilter.value === '30d' ? now - 30 * 86400_000 : 0
      return gids.map((gid) => ({
        gid,
        state: states.get(gid),
        meta: metas[gid],
        favorite: favorites.has(gid),
      })).filter((row) => {
        const meta = row.meta
        const haystack = `${meta?.stem ?? ''} ${meta?.knowledge ?? ''} ${meta?.paperName ?? ''}`.toLowerCase()
        if (search.value.trim() && !haystack.includes(search.value.trim().toLowerCase())) return false
        if (paperFilter.value !== 'all' && meta?.paperName !== paperFilter.value) return false
        if (typeFilter.value !== 'all' && meta?.type !== typeFilter.value) return false
        if (cutoff && Math.max(row.state?.updatedAt ?? 0, meta?.updatedAt ?? 0) < cutoff) return false
        return true
      }).sort((a, b) => (b.state?.updatedAt ?? b.meta?.updatedAt ?? 0) - (a.state?.updatedAt ?? a.meta?.updatedAt ?? 0))
    })

    const pendingRows = computed(() => {
      const now = Date.now()
      const cutoff = timeFilter.value === '7d' ? now - 7 * 86400_000
        : timeFilter.value === '30d' ? now - 30 * 86400_000 : 0
      return pendingQuestions.value.filter((row) => {
        const haystack = `${row.stem} ${row.paperName} ${row.recordName}`.toLowerCase()
        if (search.value.trim() && !haystack.includes(search.value.trim().toLowerCase())) return false
        if (paperFilter.value !== 'all' && row.paperName !== paperFilter.value) return false
        if (typeFilter.value !== 'all' && row.type !== typeFilter.value) return false
        if (cutoff && row.updatedAt < cutoff) return false
        return true
      })
    })
    const showingPending = computed(() => pendingOnly.value && tab.value !== 'records')
    const reviewPage = ref(0)
    const reviewSelection = ref(new Set<string>())
    const reviewPageCount = computed(()=>Math.max(1,Math.ceil(reviewRows.value.length/6)))
    const reviewSlice = computed(()=>reviewRows.value.slice(reviewPage.value*6,reviewPage.value*6+6))
    watch([tab,showingPending,search,typeFilter,paperFilter,masteryFilter,timeFilter],()=>{
      reviewPage.value=0
      reviewSelection.value.clear()
    })
    watch(reviewRows,rows=>{
      reviewPage.value=Math.min(reviewPage.value,reviewPageCount.value-1)
      const available=new Set(rows.map(r=>r.gid))
      for(const id of reviewSelection.value)if(!available.has(id))reviewSelection.value.delete(id)
    })
    const visibleReviewCount = computed(() => showingPending.value ? pendingRows.value.length : reviewRows.value.length)

    const paperNames = computed(() => [...new Set(reviewRows.value.map((r) => r.meta?.paperName).filter(Boolean))])
    const pendingPaperNames = computed(() => [...new Set(pendingQuestions.value.map((r) => r.paperName).filter(Boolean))])

    const loadRecords = async () => {
      loading.value = true
      catalogRecordsKnown.value = false
      error.value = ''
      try {
        const rows = await learningApi.records()
        records.value = [...rows]
        incomplete.value = !!rows.incomplete
        catalogRecordsKnown.value = !rows.incomplete
      } catch (e) {
        error.value = e instanceof Error ? e.message : '读取记录失败'
      } finally {
        loading.value = false
      }
    }

    const deleteRecord = async (gid: string, options?: DeleteLearningRecordOptions) => {
      const result = await learningApi.deleteRecord(gid, options)
      records.value = records.value.filter((r) => r.gid !== gid)
      return result
    }

    const fillMissingReviewMetadata = async (requestSeq: number) => {
      const data = loadReviewData()
      const missing = new Set(reviewRows.value
        .filter((row) => !row.meta?.stem && row.state?.questionGid)
        .map((row) => row.state!.questionGid))
      if (!missing.size) return
      const summaries = await learningApi.records()
      if (requestSeq !== reviewRequestSeq) return
      for (const summary of summaries.filter((r) => r.status === 'done').slice(0, 100)) {
        if (!missing.size) break
        if (requestSeq !== reviewRequestSeq) return
        const detail = await learningApi.record(summary.gid)
        if (requestSeq !== reviewRequestSeq) return
        for (const answer of detail.answers) {
          const gid = answer.gid
          if (!gid || !missing.has(gid)) continue
          data.metas[gid] = {
            questionGid: gid,
            stem: answer.stem.slice(0, 180),
            type: answer.type,
            knowledge: answer.knowledge ?? '',
            paperName: summary.paperName || summary.name,
            updatedAt: summary.submittedAt || summary.startedAt || Date.now(),
          }
          missing.delete(gid)
        }
      }
      saveReviewData(data)
      refreshReviewUi()
      reviewVersion.value += 1
    }

    const loadPendingQuestions = async (requestSeq: number) => {
      const summaries = tab.value === 'records'
        ? records.value
        : await learningApi.records()
      if (requestSeq !== reviewRequestSeq) return
      const targets = summaries.filter((r) => r.pendingAnswer > 0 || r.pendingReview > 0 || r.gradingStatus === 'pending_review')
      const details = await Promise.all(targets.map((r) => learningApi.record(r.gid)))
      if (requestSeq !== reviewRequestSeq) return
      pendingQuestions.value = details.flatMap((detail) => detail.answers
        .filter((a) => a.pendingReview || a.pending)
        .map((a) => ({
          gid: a.gid,
          recordGid: detail.gid,
          recordName: detail.name || detail.paperName,
          paperName: detail.paperName,
          position: a.position ?? Math.max(0, a.no - 1),
          stem: a.stem,
          type: a.type,
          updatedAt: a.gradedAt || detail.submittedAt || detail.updatedAt,
        })))
    }

    const refreshReview = async () => {
      if (tab.value === 'papers') {await loadRecords();return}
      const requestSeq = ++reviewRequestSeq
      reviewSyncing.value = true
      reviewSyncError.value = ''
      loadingPending.value = pendingOnly.value
      try {
        if (tab.value === 'records') await loadRecords()
        else if (serverMode()) {
          const result = await syncReviewFromServer()
          if (requestSeq !== reviewRequestSeq) return
          if (result.failed) reviewSyncError.value = '复习事件暂未完全同步，当前先显示本机缓存；请稍后刷新。'
        }
        if (requestSeq !== reviewRequestSeq) return
        reviewVersion.value += 1
        if (tab.value !== 'records' && !pendingOnly.value) await fillMissingReviewMetadata(requestSeq)
        if (requestSeq !== reviewRequestSeq) return
        if (pendingOnly.value) await loadPendingQuestions(requestSeq)
        else pendingQuestions.value = []
      } catch (e) {
        if (requestSeq === reviewRequestSeq) {
          reviewSyncError.value = e instanceof Error ? e.message : '同步学习记录失败'
        }
      } finally {
        if (requestSeq === reviewRequestSeq) {
          reviewSyncing.value = false
          loadingPending.value = false
        }
      }
    }

    const memoryKey=(t:LibraryTab)=>JSON.stringify([currentOfflineOwner(),t])
    function rememberView(){
      if(!props.embeddedNavigation)return
      libraryViews.set(memoryKey(tab.value),{search:search.value,paperFilter:paperFilter.value,typeFilter:typeFilter.value,mastery:masteryFilter.value,time:timeFilter.value,pending:pendingOnly.value,paperSearch:paperSearch.value,paperStatus:paperStatus.value,paperType:paperType.value,source:source.value,folded:[...folded.value],scroll:document.getElementById('app')?.scrollTop??window.scrollY})
    }
    function restoreView(){
      if(!props.embeddedNavigation)return
      const saved=libraryViews.get(memoryKey(tab.value));if(!saved)return
      search.value=saved.search;paperFilter.value=saved.paperFilter;typeFilter.value=saved.typeFilter;masteryFilter.value=saved.mastery;timeFilter.value=saved.time;pendingOnly.value=saved.pending
      paperSearch.value=saved.paperSearch;paperStatus.value=saved.paperStatus
      paperType.value=saved.paperType;source.value=saved.source;folded.value=new Set(saved.folded)
      void nextTick(()=>{
        const root=document.getElementById('app')
        if(root)root.scrollTop=saved.scroll
      })
    }
    onBeforeUnmount(rememberView)
    const switchTab = (next: LibraryTab) => {
      if (next === tab.value) return
      rememberView()
      tab.value = next
      if (next !== props.initialTab) props.onTabChange?.(next)
      search.value = ''
      paperFilter.value = 'all'
      typeFilter.value = 'all'
      masteryFilter.value = 'open'
      timeFilter.value = 'all'
      pendingOnly.value = false
      pendingQuestions.value = []
      restoreView()
      refreshReviewUi()
      void refreshReview()
    }
    watch(() => props.initialTab, switchTab)

    const startPaper = (index: number, preset: 'paper_practice' | 'paper_exam', paceRequested=false, privatePaper=false) => {
      const sheet = sheets.value[index]
      const questions = sheet.questions.filter(q => !q.disabled)
      if (!questions.length) return
      state.sheet = index
      props.onStart(questions, `${sheet.name} · ${preset === 'paper_exam' ? '考试' : '练习'}`, {
        preset, paperGid: sheet.serverGid, paperName: sheet.name, sheetKey: String(sheet.id ?? sheet.serverGid ?? sheet.name),
        ...(paceRequested?{paceRequested:true,durationMin:sheet.durationMin??0}:{}),
        ...(privatePaper?{sourceKey:'private-paper',scope:'private-paper',overrides:{timingEnabled:false,durationMin:0}}:{})
      })
    }

    const startReview = async (gids: string[], singleGid?: string) => {
      if (startingGids.value || !gids.length) return
      startingGids.value = true
      try {
        const sheets = await loadQuestionSheetsForGids(gids)
        const collected = collectReviewQuestions(gids, sheets)
        if (!collected.questions.length) {
          toast('没有找到可重做题；题目可能已删除、禁用或属于其他未同步题库', 'err')
          return
        }
        if (collected.missing) toast(`${collected.missing} 道题已删除或禁用，已跳过`, 'ok')
        const preset: SessionPreset = tab.value === 'favorites'
          ? 'favorite_redo'
          : tab.value === 'mastered' ? 'wrong_redo' : 'wrong_redo'
        props.onStart(collected.questions, `${tab.value === 'favorites' ? '收藏重做' : '错题重做'} · ${collected.questions.length} 题`, {
          preset,
          wrongOnly: preset === 'wrong_redo',
          scope: singleGid,
        })
      } catch (e) {
        toast(e instanceof Error ? e.message : '读取重练题目失败', 'err')
      } finally {
        startingGids.value = false
      }
    }

    const startRecordPractice = async (record: LearningRecordSummary, mode: 'resume' | 'practice') => {
      const { prepareRecordResume } = await import('../../features/learning/record-resume')
      const request = await prepareRecordResume(record, mode)
      startingGids.value = true
      try {
        const collected = request
        if (!collected.questions.length) {
          toast('没有找到这份记录的题目；可能已删除、禁用或属于其他未同步题库', 'err')
          return
        }
        props.onStart(collected.questions, `${request.title} · ${collected.questions.length} 题`, {
          ...request.options,
          wrongOnly: request.options.preset === 'wrong_redo',
        })
        if (mode === 'resume' && request.needsFreshPractice) {
          toast('本机没有这场记录的答案草稿；现在按原题开始新练习，不会取得其他设备上的作答。', 'ok')
        }
      } finally {
        startingGids.value = false
      }
    }

    const removeFavorite = (gid: string) => {
      if (setFavoriteByGid(gid, false)) { reviewVersion.value += 1; toast('已取消收藏，历史记录仍保留', 'ok') }
    }

    const master = (gid: string, value: boolean, recordGid?: string) => {
      const nonce = Math.random().toString(36).slice(2)
      const ok = appendManualAction(gid, value ? 'master' : 'restore', `web:${Date.now()}:${nonce}`, recordGid)
      if (ok) {
        reviewVersion.value += 1
        toast(value ? '已标记掌握；原记录与学习事件仍保留' : '已恢复到错题练习', 'ok')
      } else toast('这道题还没有复习事件，请先完成一次有效作答', 'err')
    }

    const onReviewChanged = () => { reviewVersion.value += 1 }
    const onRecordsChanged = () => { void refreshReview() }

    onMounted(() => {
      const auth=loadServerSession();if(auth)void privateAnswerStatus(auth).then(x=>privatePracticeAvailable.value=!!x.enabled&&x.sessionModes.includes('practice')).catch(()=>{})
      restoreView()
      refreshReviewUi()
      void refreshReview()
      window.addEventListener('qbank:review-changed', onReviewChanged)
      window.addEventListener('qbank:records-changed', onRecordsChanged)
    })

    onUnmounted(() => {
      disposed=true
      reviewRequestSeq += 1
      window.removeEventListener('qbank:review-changed', onReviewChanged)
      window.removeEventListener('qbank:records-changed', onRecordsChanged)
    })

    watch(pendingOnly, (enabled) => {
      pendingQuestions.value = []
      if (enabled) void refreshReview()
    })

    const FilterBar = ({ showMastery = false }: { showMastery?: boolean }) => (
      <div class={["ll-filters v4-learning-filter",filterOpen.value&&"v4-filter-open"]}>
        <input type="search" value={search.value} placeholder="搜索题干、知识点或试卷" aria-label="搜索题目或记录"
          onInput={(e) => { search.value = (e.target as HTMLInputElement).value }} />
        <button class="ghost v4-filter-toggle" aria-expanded={filterOpen.value} onClick={()=>filterOpen.value=!filterOpen.value}>筛选 {filterOpen.value?"▴":"▾"}</button>
        <button class="ghost v4-filter-clear" onClick={clearReviewFilters}>清除</button>
        <div class="v4-filter-fields"><select value={paperFilter.value} aria-label="按试卷筛选"
          onChange={(e) => { paperFilter.value = (e.target as HTMLSelectElement).value }}>
          <option value="all">全部试卷</option>
          {(showingPending.value ? pendingPaperNames.value : paperNames.value)
            .map((name) => <option value={name}>{name}</option>)}
        </select>
        {tab.value !== 'records' ? (
          <select value={typeFilter.value} aria-label="按题型筛选"
            onChange={(e) => { typeFilter.value = (e.target as HTMLSelectElement).value }}>
            <option value="all">全部题型</option>
            {['single', 'multi', 'uncertain', 'truefalse', 'fill', 'subjective', 'match', 'order'].map((type) => (
              <option value={type}>{typeName[type]||type}</option>
            ))}
          </select>
        ) : null}
        {showMastery && tab.value === 'wrong' ? (
          <select value={masteryFilter.value} aria-label="按掌握状态筛选"
            onChange={(e) => { masteryFilter.value = (e.target as HTMLSelectElement).value }}>
            <option value="open">未掌握 / 待巩固</option>
            {reviewTasksEnabled && <option value="active">复习中</option>}
            <option value="mastered">已掌握</option>
            <option value="all">全部掌握状态</option>
          </select>
        ) : null}
        <select value={timeFilter.value} aria-label="按时间筛选"
          onChange={(e) => { timeFilter.value = (e.target as HTMLSelectElement).value }}>
          <option value="all">全部时间</option>
          <option value="7d">近 7 天</option>
          <option value="30d">近 30 天</option>
        </select>
        <label class="ll-pending"><input type="checkbox" checked={pendingOnly.value}
          onChange={(e) => { pendingOnly.value = (e.target as HTMLInputElement).checked }} />只看待评</label></div>
      </div>
    )

    function clearCatalog(){
      paperSearch.value=paperType.value=source.value=''
      paperStatus.value='all'
    }
    function revealGroup(id:number){
      groupDialog.value?.close()
      clearCatalog()
      const visited=new Set<number>()
      let cursor:number|undefined=id
      while(cursor!=null&&!visited.has(cursor)){
        visited.add(cursor)
        folded.value.delete(cursor)
        cursor=state.sets.find(s=>s.id===cursor)?.parentId
      }
      void nextTick(()=>document.getElementById('ll-set-'+id)?.focus())
    }
    function structure(p:SetPaperInfo){
      const questions=sheets.value[sheetIndex(p)]?.questions.filter(q=>!q.disabled)??[]
      return <div class="ll-paper-outline">{chaptersOf(questions).map(ch=>
        <div key={ch.start}><b>{ch.name}</b> · {ch.end-ch.start+1} 题
          {groupsOf(questions.slice(ch.start,ch.end+1)).map((group,i)=>
            <p key={group.start}>材料 {i+1} · {group.end-group.start+1} 题</p>)}
        </div>)}</div>
    }
    function paperRow(setId:number,p:SetPaperInfo){
      const record=paperRecord(p)
      const progress=paperPracticeProgress(p,record,catalogRecordsKnown.value)
      const resume=record?.status==='ongoing'&&props.onResumeRecord
      const label=resume?'继续作答':'开始练习'
      const type=catalogPaperType(p)
      const meta=[type,p.sourceKind&&PAPER_KIND_LABEL[p.sourceKind as PaperKind],p.questionCount+' 题',
        p.durationMin&&p.durationMin+' 分钟',p.totalScore&&p.totalScore+' 分',
        record?.status==='ongoing'?'进行中':record?'已完成':''].filter(Boolean)
      const disabled=switching.value||!p.questionCount
      const expanded=state.paper?.id===setId&&expandedPaper.value===setId+'-'+p.id
      return <article class="ll-paper-card" key={setId+'-'+p.id}>
        <div class="ll-paper-heading"><h2><button class="ll-paper-name" disabled={disabled} aria-expanded={expanded}
          aria-label={(expanded?'收起 ':'展开 ')+p.name+'题目结构'} onClick={()=>void openPaper(setId,p,'details')}>
          <span class="ll-catalog-toggle is-child"><LearnerGlyph name={expanded?'up':'down'}/></span>{p.name}
        </button></h2><p class="ll-catalog-subtitle">{progress&&<CatalogPracticeProgress progress={progress} label={record?"最近作答":"暂无作答记录"}/>}<span>{meta.join(' · ')}</span></p></div>
        <div class="ll-paper-actions">
          <button class="primary learner-icon-button" title={label} aria-label={label} disabled={disabled}
            onClick={()=>resume&&record?void resume(record):void openPaper(setId,p,'practice')}><LearnerIconLabel name="play" label={label}/></button>
          <button class="ghost learner-icon-button" title="模拟考试" aria-label="模拟考试" disabled={disabled}
            onClick={()=>void openPaper(setId,p,'exam')}><LearnerIconLabel name="clock" label="模拟考试"/></button>
          {privatePracticeAvailable.value&&record?.status!=='ongoing'&&p.serverGid&&!!p.subjectiveCount&&
            <button class="ghost" disabled={disabled} onClick={()=>void openPaper(setId,p,'private')}>纸质答卷练习（不限时）</button>}
          {props.paceAvailable&&<button class="ghost" disabled={disabled} onClick={()=>void openPaper(setId,p,'pace')}>模块控时</button>}
          {p.serverGid&&props.essayPaperGids.has(p.serverGid)&&props.onOpenEssay&&<button class="ghost learner-icon-button" title="申论训练（严格计时）" aria-label="申论训练（严格计时）" disabled={disabled} onClick={()=>props.onOpenEssay?.(p.serverGid!)}><LearnerIconLabel name="clock" label="严格计时"/></button>}
        </div>
        {expanded&&structure(p)}
      </article>
    }
    return () => (
      <div class="learning-library ll-redesign">
        {!props.embeddedNavigation ? <nav class="ll-tabs" aria-label="学习栏目">
          {([
            ['papers', '试卷练习'], ['records', '成绩报告'], ['wrong', '错题本'],
            ['favorites', '收藏夹'], ['mastered', '已掌握'],
          ] as [LibraryTab, string][]).map(([key, label]) => (
            <button class={tab.value === key ? 'on' : ''} aria-current={tab.value === key ? 'page' : undefined}
              onClick={() => switchTab(key)}>{label}</button>
          ))}
        </nav> : null}

        {tab.value === 'papers' ? (
          <section class="ll-papers">
            <header class="ll-section-head ll-group-summary">
              <div class="ll-group-current"><h1>试卷目录</h1><p role="status">{catalog.value.total} 个套卷 · {catalog.value.paperTotal} 份试卷</p></div>
              <div class="ll-section-actions">
                <LearningGradeSettings subjects={availableQuestions.value.map(q=>q.subject)}/>

                <button class="ll-group-trigger learner-icon-button" title={switching.value?'切换中…':'选择套卷'} aria-label="选择题库组" disabled={!state.sets.length||switching.value} onClick={openGroups}><LearnerIconLabel name="folder" label={switching.value?'切换中…':'选择套卷'}/><LearnerGlyph name="down"/></button>
              </div>
            </header>
            <dialog ref={groupDialog} class="ll-group-dialog" aria-label="选择题库组">
              <header><div><h2>选择套卷</h2><p>按原有父子目录选择，不会改变试卷所属关系。</p></div><button class="ghost sm" onClick={()=>groupDialog.value?.close()}>关闭</button></header>
              <div class="ll-group-search"><input type="search" aria-label="搜索套卷名称" placeholder="搜索套卷名称" v-model={groupQuery.value}/><button class="ghost sm" disabled={!!groupQuery.value.trim()} onClick={()=>groupCollapsed.value=new Set()}>全部展开</button></div>
              <div class="ll-group-tree">{groupRows.value.rows.map(n=>h('div',{key:n.set.id,class:['ll-group-row',state.paper?.id===n.set.id&&'on'],style:{'--group-level':String(Math.min(n.level,10))}},[
                n.hasChildren?h('button',{class:'ll-group-toggle',disabled:!!groupQuery.value.trim(),'aria-expanded':n.expanded,'aria-label':(n.expanded?'收起 ':'展开 ')+n.set.title,onClick:()=>toggleGroup(n.set.id)},n.expanded?'▾':'▸'):h('span',{class:'ll-group-indent','aria-hidden':'true'}),
                h('button',{class:'ll-group-pick','aria-current':state.paper?.id===n.set.id?'true':undefined,disabled:switching.value||(!n.set.paperCount&&n.hasChildren),onClick:()=>void changeSet(n.set.id)},[h('b',n.set.title),h('small',(n.set.paperCount??0)+' 份试卷 · '+(n.set.questionCount??0)+' 题')])
              ]))}{!groupRows.value.rows.length&&<p class="ll-no-results">暂无匹配套卷</p>}</div>
            </dialog>
            <div class="ll-paper-tools">
              <input type="search" aria-label="搜索套卷或试卷" placeholder="搜索套卷或试卷" v-model={paperSearch.value}/>
              <select aria-label="按来源筛选" v-model={source.value}><option value="">全部来源</option>{PAPER_KINDS.map(k=><option value={k}>{PAPER_KIND_LABEL[k]}</option>)}</select>
              <select aria-label="按试卷题型筛选" v-model={paperType.value}><option value="">全部题型</option>{['客观题','主观题','混合题型'].map(t=><option value={t}>{t}</option>)}</select>
              <select aria-label="按练习状态筛选" v-model={paperStatus.value}><option value="all">全部状态</option><option value="new">未练习</option><option value="ongoing">进行中</option><option value="done">已完成</option></select>
              {filtered.value?<button class="ghost" onClick={clearCatalog}>清除筛选</button>:
                <button class="ghost" disabled={!catalog.value.branches.length} onClick={()=>folded.value=folded.value.size?new Set():new Set(catalog.value.branches)}>{folded.value.size?'全部展开':'全部收起'}</button>}
              <button class="ghost learner-icon-button" title={paperView.value==="card"?"切换列表":"切换卡片"} aria-label={paperView.value==="card"?"切换列表":"切换卡片"} aria-pressed={paperView.value==="card"} onClick={()=>setPaperView(paperView.value==="card"?"list":"card")}><LearnerIconLabel name={paperView.value==="card"?"list":"grid"} label={paperView.value==="card"?"切换列表":"切换卡片"}/></button>
            </div>
            {!catalog.value.total&&<div class="learning-empty">{filtered.value?'未找到符合筛选条件的试卷。':'暂无试卷，请在题库管理中导入或发布。'}</div>}
            <div class="ll-bank ll-catalog-tree" aria-busy={switching.value}>
              {catalog.value.rows.map(n=><section key={n.set.id} style={{'--depth':Math.min(n.level,6)}}>
                <button id={'ll-set-'+n.set.id} class="ll-bank-group" aria-expanded={n.hasChildren?n.expanded:undefined}
                  aria-disabled={filtered.value||!n.hasChildren}
                  onClick={()=>{
                    if(filtered.value||!n.hasChildren)return
                    if(n.expanded)folded.value.add(n.set.id)
                    else folded.value.delete(n.set.id)
                  }}>
                  <span class={['ll-catalog-toggle',n.level>0&&'is-child',!n.hasChildren&&'is-leaf']}><LearnerGlyph name={n.expanded?'up':'down'}/></span>
                  <span class="ll-catalog-heading"><b>{n.set.title}</b>
                    <span class="ll-catalog-subtitle">{suiteProgress.value.has(n.set.id)&&<CatalogPracticeProgress progress={suiteProgress.value.get(n.set.id)!} label="最近作答汇总"/>}<small>{n.recursivePaperCount} 份 · {n.recursiveQuestionCount} 题</small></span>
                  </span>
                </button>
                {!!n.papers.length&&<div class={['ll-paper-grid',paperView.value==='list'&&'v4-paper-list']}>
                  {n.papers.map(p=>paperRow(n.set.id,p))}
                </div>}
              </section>)}
            </div>
          </section>
        ) : null}

        {tab.value === 'records' ? (
          <section>
            <header class="ll-section-head"><div><h1>成绩报告</h1><p>待评成绩可在“只看待评”中查看；教师修订后重新打开即可同步。</p></div>
              <button class="ghost" disabled={loading.value || reviewSyncing.value} onClick={() => void refreshReview()}>{loading.value || reviewSyncing.value ? '同步中…' : '刷新'}</button></header>
            <LearningRecordsPanel retainView={props.embeddedNavigation}
              records={records.value}
              loading={loading.value}
              error={error.value}
              incomplete={incomplete.value}
              pendingOnly={pendingOnly.value}
              onOpenRecord={props.onOpenRecord}
              onResumeRecord={props.onResumeRecord || ((record) => startRecordPractice(record, 'resume'))}
              onPracticeRecord={props.onPracticeRecord || ((record) => startRecordPractice(record, 'practice'))}
              onDeleteRecord={deleteRecord}
              onRetry={() => void loadRecords()}
              onPractice={() => switchTab('papers')}
              onDeleted={(gid) => { records.value = records.value.filter((r) => r.gid !== gid) }}
              onPendingOnlyChange={(value) => { pendingOnly.value = value }}
            />
          </section>
        ) : null}

        {tab.value === 'wrong' || tab.value === 'favorites' || tab.value === 'mastered' ? (
          <section>
            <header class="ll-section-head">
              <div><h1>{showingPending.value ? '待人工评分' : tab.value === 'wrong' ? '错题本' : tab.value === 'favorites' ? '收藏夹' : '已掌握'}</h1>
                <p>{visibleReviewCount.value} 道题 · {showingPending.value ? '待评题不提前记为错误，确认后可回到报告查看最终结果。' : '重做会创建新记录，不删除历史和复习事件。'}</p></div>
              {!showingPending.value ? <button class="primary" disabled={!reviewRows.value.length || startingGids.value}
                onClick={() => void startReview(reviewRows.value.filter(r=>!reviewSelection.value.size||reviewSelection.value.has(r.gid)).map(r=>r.gid))}>
                {startingGids.value ? '读取题目…' : reviewSelection.value.size ? `重做所选（${reviewSelection.value.size}）` : `全部重做（${reviewRows.value.length}）`}
              </button> : null}
            </header>
            <FilterBar showMastery={!showingPending.value} />
            {!showingPending.value && (reviewPageCount.value>1 || reviewSelection.value.size>0) && <nav class="ls-pager" aria-label="复习分页">
              {!!reviewSelection.value.size&&<button class="ghost sm" onClick={()=>reviewSelection.value.clear()}>取消选择</button>}
              <button class="ghost sm" disabled={!reviewPage.value} onClick={()=>reviewPage.value--}>上一页</button>
              <span aria-live="polite">{reviewPage.value+1} / {reviewPageCount.value}</span>
              <button class="ghost sm" disabled={reviewPage.value+1>=reviewPageCount.value} onClick={()=>reviewPage.value++}>下一页</button>
            </nav>}
            {reviewSyncError.value ? <div class="la-connection-warning" role="status">{reviewSyncError.value}</div> : null}
            {showingPending.value && loadingPending.value ? <div class="learning-empty" role="status">正在读取待评题目…</div> : null}
            {showingPending.value && !loadingPending.value && !pendingRows.value.length ? <div class="learning-empty">当前筛选下没有待评题。待评主观题不会提前记为错误。</div> : null}
            {!showingPending.value && !reviewRows.value.length ? <div class="learning-empty">
              {tab.value === 'favorites' ? '还没有收藏题目。答题或复盘时点星标即可加入。' : tab.value === 'mastered' ? '还没有标记为已掌握的题。' : '当前筛选下没有错题；待评分主观题不会提前记为错误。'}
            </div> : null}
            <div class="ll-review-list">
              {showingPending.value ? pendingRows.value.map((row, index) => (
                <article class="ll-review-card" key={`${row.recordGid}:${row.gid}`}>
                  <button class="ll-review-main" onClick={() => props.onOpenRecord(row.recordGid, row.position)}>
                    <span class="ll-review-no">{index + 1}</span>
                    <span class="ll-review-content">
                      <b>{row.stem || '主观题作答'}</b>
                      <small>{[row.paperName, `第 ${row.position + 1} 题`, '待人工评分'].filter(Boolean).join(' · ')}</small>
                    </span>
                  </button>
                  <div class="ll-review-actions">
                    <button class="primary sm learner-icon-button" title="查看报告" aria-label="查看报告" onClick={() => props.onOpenRecord(row.recordGid, row.position)}><LearnerIconLabel name="eye" label="查看报告"/></button>
                  </div>
                </article>
              )) : reviewSlice.value.map((row, index) => (
                <article class="ll-review-card" key={row.gid}>
                  <button class="ll-review-main" onClick={() => void startReview([row.gid], row.gid)}>
                    <span class="ll-review-no">{reviewPage.value*6+index + 1}</span>
                    <span class="ll-review-content">
                      <b>{row.meta?.stem || '题干摘要暂未同步，点重做读取题目'}</b>
                      <small>{[row.meta?.paperName, row.meta?.knowledge, row.state?.lastOutcome === 'wrong' ? '答错' : row.state?.lastOutcome === 'partial' ? '部分分' : row.state?.status === 'mastered' ? '已掌握' : ''].filter(Boolean).join(' · ')}</small>
                    </span>
                  </button>
                  <div class="ll-review-actions">
                    <label class="ll-pick-review">
                      <input type="checkbox" aria-label={`选择第 ${reviewPage.value*6+index+1} 题重练`} checked={reviewSelection.value.has(row.gid)}
                        onChange={e=>(e.target as HTMLInputElement).checked?reviewSelection.value.add(row.gid):reviewSelection.value.delete(row.gid)}/>
                      选入重练
                    </label>
                    <button class="primary sm learner-icon-button" title="重做" aria-label="重做" disabled={startingGids.value} onClick={() => void startReview([row.gid], row.gid)}><LearnerIconLabel name="redo" label="重做"/></button>
                    {tab.value === 'favorites' ? <button class="ghost sm learner-icon-button" title="取消收藏" aria-label="取消收藏" onClick={() => removeFavorite(row.gid)}><LearnerIconLabel name="star" label="取消收藏"/></button> : null}
                    {row.state?.status === 'mastered' || tab.value === 'mastered'
                      ? <button class="ghost sm learner-icon-button" title="恢复错题" aria-label="恢复错题" onClick={() => master(row.gid, false, row.state?.recordGid)}><LearnerIconLabel name="redo" label="恢复错题"/></button>
                      : <button class="ghost sm learner-icon-button" title="标记已掌握" aria-label="标记已掌握" onClick={() => master(row.gid, true, row.state?.recordGid)}><LearnerIconLabel name="check" label="已掌握"/></button>}
                  </div>
                </article>
              ))}
            </div>
          </section>
        ) : null}
      </div>
    )
  },
})
