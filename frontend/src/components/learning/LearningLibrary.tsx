import {
  computed, defineComponent, h, nextTick, onBeforeUnmount, onMounted, onUnmounted, ref, watch,
} from 'vue'
import type { PropType } from 'vue'
import { reviewTasksEnabled } from '../../shared/core/platform'
import { paperCatalogTree } from '../../features/editor/paper-catalog-tree'
import type { Question, Sheet } from '../../types'
import { askConfirm, openClientSet, loadQuestionSheetsForGids, state, toast } from '../../features/editor/paper-store'
import {
  cancelDownload, downloadTaskOf, enqueueGroupDownload, enqueuePaperDownload,
  installedPackages, offlineDownloads, removeDownloadedPaper, removalImpact, retryDownload,
} from '../../features/learning/offline-content'
import { currentOfflineOwner, packageId } from '../../features/learning/offline-db'
import type { OfflinePackage } from '../../features/learning/offline-db'
import { hasContentUpdate } from '@fenbi/contracts/offline'
import type { SessionPreset } from '../../features/exam/session'
import {
  appendManualAction, collectReviewQuestions, loadReviewData, projectReviewStates,
  queryReview, refreshReviewUi, reviewUi, saveReviewData, setFavoriteByGid,
  syncReviewFromServer,
} from '../../features/learning/review'
import { learningApi, type DeleteLearningRecordOptions, type LearningRecordSummary } from '../../features/learning/learning-api'
import { serverMode } from '../../shared/api/api'
import LearningRecordsPanel from './LearningRecordsPanel'

type LibraryTab = 'papers' | 'records' | 'wrong' | 'favorites' | 'mastered'
const libraryViews=new Map<string,{search:string;paperFilter:string;typeFilter:string;mastery:string;time:string;pending:boolean;paperSearch:string;paperStatus:string;scroll:number;setId:number|undefined}>()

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
    onOpenRecord: { type: Function as PropType<(gid: string, position?: number) => void>, required: true },
    onStart: {
      type: Function as PropType<(questions: Question[], title: string, options: {
        preset?: SessionPreset
        wrongOnly?: boolean
        scope?: string
        sourceKey?: string
        paperGid?: string
        paperName?: string
        sheetKey?: string
        sessionId?: string
        resume?: boolean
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
    const records = ref<LearningRecordSummary[]>([])
    const loading = ref(false)
    const error = ref('')
    const incomplete = ref(false)
    const search = ref('')
    const paperFilter = ref('all')
    const typeFilter = ref('all')
    const masteryFilter = ref('open')
    const timeFilter = ref('all')
    const pendingOnly = ref(false)
    const filterOpen=ref(false), paperView=ref<"list"|"card">("list"), paperStatus=ref("all")
    try{if(localStorage.getItem("fenbi.paper.view")==="card")paperView.value="card"}catch{}
    const setPaperView=(value:"list"|"card")=>{paperView.value=value;try{localStorage.setItem("fenbi.paper.view",value)}catch{}}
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
    const paperRecord=(sheet:Sheet)=>sheet.serverGid?records.value.filter(r=>r.paperGid===sheet.serverGid&&(r.status==="ongoing"||r.status==="done")).sort((a,b)=>(a.status==="ongoing"?0:1)-(b.status==="ongoing"?0:1)||b.updatedAt-a.updatedAt)[0]:undefined
    const practiceSheets=computed(()=>sheets.value.map((sheet,index)=>({sheet,index})).filter(({sheet})=>sheet.name.toLocaleLowerCase().includes(paperSearch.value.trim().toLocaleLowerCase())&&(paperStatus.value==="all"||paperStatus.value==="local"&&installedOf(sheet)?.status==="downloaded"||paperStatus.value===paperRecord(sheet)?.status)))
    function toggleGroup(id:number){const next=new Set(groupCollapsed.value);next.has(id)?next.delete(id):next.add(id);groupCollapsed.value=next}
    function openGroups(){groupQuery.value='';groupDialog.value?.showModal()}
    async function changeSet(id:number){
      if(switching.value)return
      if(state.paper?.id===id){groupDialog.value?.close();return}
      switching.value=true
      try{if(await openClientSet(id)){paperSearch.value='';offlineMsg.value='';groupDialog.value?.close()}}
      catch(error){toast(error instanceof Error?error.message:'题库切换失败','err')}
      finally{switching.value=false}
    }

    /* ------------------------------------------------------------ 离线试卷下载 */
    const installed = ref<Record<string, OfflinePackage>>({})
    const offlineMsg = ref('')

    const offlineTaskOf = (sheet: Sheet) => {
      if (!sheet.serverGid) return undefined
      return downloadTaskOf(packageId(currentOfflineOwner(), 'paper', sheet.serverGid))
    }
    const installedOf = (sheet: Sheet) =>
      sheet.serverGid ? installed.value[sheet.serverGid] : undefined
    const updateAvailable = (sheet: Sheet) => {
      const pkg = installedOf(sheet)
      return !!pkg && hasContentUpdate(
        { contentRev: Number(sheet.contentRev || 0) },
        { contentRev: pkg.manifest.contentRev },
      )
    }
    const loadInstalled = async () => {
      if (!serverMode()) { installed.value = {}; return }
      try {
        const list = await installedPackages()
        installed.value = Object.fromEntries(
          list.filter((pkg) => pkg.scope === 'paper').map((pkg) => [pkg.gid, pkg]),
        )
      } catch {
        // 离线库不可用不应阻塞在线练习
      }
    }
    const downloadPaper = async (sheet: Sheet) => {
      if (!sheet.serverGid) { toast('这份卷来自本地文件，无需下载', 'err'); return }
      try {
        await enqueuePaperDownload(sheet.serverGid, {
          setId: sheet.id,
          setTitle: state.paper?.name,
          title: sheet.name,
          force: updateAvailable(sheet),
        })
        offlineMsg.value = `已加入「${sheet.name}」的离线下载队列`
      } catch (e) {
        offlineMsg.value = e instanceof Error ? e.message : '下载失败'
      }
    }
    const downloadGroup = async () => {
      const papers = sheets.value.filter((sheet) => sheet.serverGid)
        .map((sheet) => ({
          gid: sheet.serverGid!,
          title: sheet.name,
          version: { contentRev: Number(sheet.contentRev || 0) },
        }))
      if (!papers.length) { toast('当前分组没有可下载的服务端试卷', 'err'); return }
      try {
        await enqueueGroupDownload(papers, {
          setId: sheets.value[0]?.id,
          setTitle: state.paper?.name,
        })
        offlineMsg.value = `已加入 ${papers.length} 份试卷的下载队列`
      } catch (e) {
        offlineMsg.value = e instanceof Error ? e.message : '下载失败'
      }
    }
    const cancelPaper = (sheet: Sheet) => {
      const task = offlineTaskOf(sheet)
      if (task) cancelDownload(task.key)
    }
    const retryPaper = async (sheet: Sheet) => {
      const task = offlineTaskOf(sheet)
      if (task) await retryDownload(task.key)
    }
    const deletePaper = async (sheet: Sheet) => {
      if (!sheet.serverGid) return
      try {
        const impact = await removalImpact(sheet.serverGid)
        const hint = impact.pendingOutbox > 0
          ? `本卷有 ${impact.pendingOutbox} 项未同步学习数据；只删除下载内容不会删除它们。`
          : '成绩、草稿、收藏和复习记录都会保留。'
        const ok = await askConfirm(`删除「${sheet.name}」的离线内容？`, hint, '删除离线内容')
        if (!ok) return
        const { pendingOutbox } = await removeDownloadedPaper(sheet.serverGid)
        await loadInstalled()
        offlineMsg.value = pendingOutbox > 0
          ? `已删除下载内容；${pendingOutbox} 项未同步学习数据仍保留`
          : '已删除下载内容，学习记录仍保留'
      } catch (e) {
        offlineMsg.value = e instanceof Error ? e.message : '删除失败'
      }
    }
    const offlineBusy = (sheet: Sheet) => {
      const task = offlineTaskOf(sheet)
      return !!task && ['queued', 'downloading', 'verifying', 'installing'].includes(task.status)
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
    const visibleReviewCount = computed(() => showingPending.value ? pendingRows.value.length : reviewRows.value.length)

    const paperNames = computed(() => [...new Set(reviewRows.value.map((r) => r.meta?.paperName).filter(Boolean))])
    const pendingPaperNames = computed(() => [...new Set(pendingQuestions.value.map((r) => r.paperName).filter(Boolean))])

    const loadRecords = async () => {
      loading.value = true
      error.value = ''
      try {
        const rows = await learningApi.records()
        records.value = [...rows]
        incomplete.value = !!rows.incomplete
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
      libraryViews.set(memoryKey(tab.value),{search:search.value,paperFilter:paperFilter.value,typeFilter:typeFilter.value,mastery:masteryFilter.value,time:timeFilter.value,pending:pendingOnly.value,paperSearch:paperSearch.value,paperStatus:paperStatus.value,scroll:window.scrollY,setId:state.paper?.id})
    }
    function restoreView(){
      if(!props.embeddedNavigation)return
      const saved=libraryViews.get(memoryKey(tab.value));if(!saved)return
      search.value=saved.search;paperFilter.value=saved.paperFilter;typeFilter.value=saved.typeFilter;masteryFilter.value=saved.mastery;timeFilter.value=saved.time;pendingOnly.value=saved.pending
      if(saved.setId===state.paper?.id){paperSearch.value=saved.paperSearch;paperStatus.value=saved.paperStatus}
      if(saved.scroll>0)void nextTick(()=>window.scrollTo(0,saved.scroll))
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

    const startPaper = (index: number, preset: 'paper_practice' | 'paper_exam') => {
      const sheet = sheets.value[index]
      const questions = sheet.questions.filter(q => !q.disabled)
      if (!questions.length) return
      state.sheet = index
      props.onStart(questions, `${sheet.name} · ${preset === 'paper_exam' ? '考试' : '练习'}`, {
        preset, paperGid: sheet.serverGid, paperName: sheet.name, sheetKey: String(sheet.id ?? sheet.serverGid ?? sheet.name),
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
      restoreView()
      refreshReviewUi()
      void refreshReview()
      void loadInstalled()
      window.addEventListener('qbank:review-changed', onReviewChanged)
      window.addEventListener('qbank:records-changed', onRecordsChanged)
    })

    onUnmounted(() => {
      reviewRequestSeq += 1
      window.removeEventListener('qbank:review-changed', onReviewChanged)
      window.removeEventListener('qbank:records-changed', onRecordsChanged)
    })

    watch(pendingOnly, (enabled) => {
      pendingQuestions.value = []
      if (enabled) void refreshReview()
    })

    watch(() => state.paper, () => void loadInstalled())

    // 下载完成/失败后刷新已安装列表；只观察状态字符串，避免任务进度频繁触发。
    watch(
      () => offlineDownloads.tasks.map((task) => `${task.key}:${task.status}`).join('|'),
      () => {
        if (offlineDownloads.tasks.some((task) => task.status === 'downloaded')) {
          void loadInstalled()
        }
      },
    )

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

    return () => (
      <div class="learning-library ll-redesign">
        {tab.value==='papers'&&<header class="ll-page-head"><div><h1>练习</h1><p>按套卷组织试卷，选择练习或模拟考试。</p></div></header>}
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
              <div class="ll-group-current"><span class="ll-kicker">当前套卷</span><h2>{state.paper?.name||'请选择套卷'}</h2><p>{sheets.value.length} 份试卷 · {availableQuestions.value.length} 道当前可作答题</p></div>
              <div class="ll-section-actions">
                {serverMode()?<button class="ghost" disabled={!sheets.value.length} onClick={()=>void downloadGroup()}>下载本组</button>:null}
                <button class="ll-group-trigger" aria-label="选择题库组" disabled={!state.sets.length||switching.value} onClick={openGroups}>{switching.value?'切换中…':'选择套卷'} ▾</button>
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
            <div class="ll-paper-tools"><b>试卷列表 <small>{practiceSheets.value.length} / {sheets.value.length}</small></b><input type="search" aria-label="搜索当前套卷试卷" placeholder="搜索本组试卷名称" v-model={paperSearch.value}/><select aria-label="按练习状态筛选" v-model={paperStatus.value}><option value="all">全部状态</option><option value="ongoing">进行中</option><option value="done">已完成</option><option value="local">已离线</option></select><button class="ghost" aria-pressed={paperView.value==="card"} onClick={()=>setPaperView(paperView.value==="card"?"list":"card")}>{paperView.value==="card"?"切换列表":"切换卡片"}</button></div>
            {offlineMsg.value ? <div class="ll-offline-note" role="status">{offlineMsg.value}</div> : null}
            {!sheets.value.length ? <div class="learning-empty">这个题库组还没有试卷，请在题库管理中导入或发布。</div> : null}
            {sheets.value.length&&!practiceSheets.value.length?<div class="learning-empty small">未找到符合搜索条件的试卷。</div>:null}
            <div class={["ll-paper-grid",paperView.value==="list"&&"v4-paper-list"]}>
              {practiceSheets.value.map(({sheet,index:i}) => {
                const count = sheet.questions.filter((q) => !q.disabled).length
                const record=paperRecord(sheet)
                const ongoing=record?.status==="ongoing"
                return (
                  <article class="ll-paper-card" key={`${sheet.id}-${i}`}>
                    <div><span class="ll-kicker">试卷 {i + 1}</span><h2>{sheet.name}</h2>
                      <p>{count} 题{sheet.durationMin ? ` · 建议 ${sheet.durationMin} 分钟` : ''}{sheet.totalScore ? ` · ${sheet.totalScore} 分` : ''}{record?" · "+(ongoing?"进行中 "+record.answered+"/"+record.total:"已完成"):""}</p></div>
                    <div class="ll-paper-actions">
                      <button class="primary" disabled={!count} onClick={() => ongoing&&record&&props.onResumeRecord?void props.onResumeRecord(record):startPaper(i, 'paper_practice')}>{ongoing&&props.onResumeRecord?"继续作答":"开始练习"}</button>
                      <button class="ghost" disabled={!count} onClick={() => startPaper(i, 'paper_exam')}>模拟考试</button>
                      {serverMode() && sheet.serverGid ? (() => {
                        const task = offlineTaskOf(sheet)
                        const pkg = installedOf(sheet)
                        if (offlineBusy(sheet) && task) {
                          const percent = task.total > 0 ? Math.round((task.loaded / task.total) * 100) : 0
                          return (
                            <span class="ll-offline-state" role="status">
                              {task.status === 'queued' ? '排队中' : task.status === 'installing' ? '安装中' : `下载中 ${percent}%`}
                              <button class="ghost sm" onClick={() => cancelPaper(sheet)}>取消</button>
                            </span>
                          )
                        }
                        if (task?.status === 'failed') {
                          return (
                            <span class="ll-offline-state is-error">
                              {task.error || '下载失败'}
                              <button class="ghost sm" onClick={() => void retryPaper(sheet)}>重试</button>
                            </span>
                          )
                        }
                        if (pkg?.status === 'downloaded') {
                          return updateAvailable(sheet) ? (
                            <span class="ll-offline-state is-update">
                              已下载 v{pkg.manifest.contentRev} · 有新版本
                              <button class="ghost sm" onClick={() => void downloadPaper(sheet)}>更新</button>
                              <button class="ghost sm" onClick={() => void deletePaper(sheet)}>删除</button>
                            </span>
                          ) : (
                            <span class="ll-offline-state is-ok">
                              已离线 v{pkg.manifest.contentRev}
                              <button class="ghost sm" onClick={() => void deletePaper(sheet)}>删除</button>
                            </span>
                          )
                        }
                        return <button class="ghost" onClick={() => void downloadPaper(sheet)}>离线下载</button>
                      })() : null}
                    </div>
                  </article>
                )
              })}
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
                onClick={() => void startReview(reviewRows.value.map((r) => r.gid))}>
                {startingGids.value ? '读取题目…' : `全部重做（${reviewRows.value.length}）`}
              </button> : null}
            </header>
            <FilterBar showMastery={!showingPending.value} />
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
                    <button class="primary sm" onClick={() => props.onOpenRecord(row.recordGid, row.position)}>查看报告</button>
                  </div>
                </article>
              )) : reviewRows.value.map((row, index) => (
                <article class="ll-review-card" key={row.gid}>
                  <button class="ll-review-main" onClick={() => void startReview([row.gid], row.gid)}>
                    <span class="ll-review-no">{index + 1}</span>
                    <span class="ll-review-content">
                      <b>{row.meta?.stem || '题干摘要暂未同步，点重做读取题目'}</b>
                      <small>{[row.meta?.paperName, row.meta?.knowledge, row.state?.lastOutcome === 'wrong' ? '答错' : row.state?.lastOutcome === 'partial' ? '部分分' : row.state?.status === 'mastered' ? '已掌握' : ''].filter(Boolean).join(' · ')}</small>
                    </span>
                  </button>
                  <div class="ll-review-actions">
                    <button class="primary sm" disabled={startingGids.value} onClick={() => void startReview([row.gid], row.gid)}>重做</button>
                    {tab.value === 'favorites' ? <button class="ghost sm" onClick={() => removeFavorite(row.gid)}>取消收藏</button> : null}
                    {row.state?.status === 'mastered' || tab.value === 'mastered'
                      ? <button class="ghost sm" onClick={() => master(row.gid, false, row.state?.recordGid)}>恢复错题</button>
                      : <button class="ghost sm" onClick={() => master(row.gid, true, row.state?.recordGid)}>已掌握</button>}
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
