import { useActionMenu, nativeEditing, suppressContext, type Action } from './components/common/action-menu'
import { editorIconLabel } from './components/editor/EditorActionIcon'
import { defineComponent, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { EditorHeader, PaperContext, EditorActions, PaperLibrary, reviewPaperPublish, reviewWorkspacePublish } from './components/editor/EditorV2Header'
import FocusedQuestionEditor from './components/editor/FocusedQuestionEditor'
import TaskCenter from './components/system/TaskCenter'
import WorkspacePage from './components/workspace/WorkspacePage'
import { useWorkspaces, type WorkspaceActions } from './features/workspace/workspaces'
import Sidebar from './components/layout/Sidebar'
import { showHome } from './shared/ui/home-view'
import QuestionList from './components/editor/QuestionList'
import GroupBoard from './components/editor/GroupBoard'
import AnswerPane from './components/editor/AnswerPane'
import PreviewPane from './components/editor/PreviewPane'
import PaperPreviewPage from './components/editor/PaperPreviewPage'
import RecordsPane from './components/records/RecordsPane'
import ToolDialog from './components/layout/ToolDialog'
import ModalHost from './components/layout/ModalHost'
import Toast from './components/common/Toast'
import SearchResults from './components/library/SearchResults'
import LessonPlayer from './components/lesson/LessonPlayer'
import AnnotationWorkbench from './features/annotation/AnnotationWorkbench'
import { readAnnotationQuery } from './features/annotation/annotation-route'
import {
  DIFFICULTY_LEVELS, TYPE_SHORT, addQuestion, addQuestionToGroup, bankOverview, closeModal, closeTool,
  currentQuestions, currentSheet, difficultyCounts, filtersActive, flushDraft,
  handleImportFiles, library, level1Options, level2Options, loadSets, maybeRestoreDraft, openPasteDialog, undoLastPaste,
  mindmap, openSet, openTool, publish, recite, resetFilters,
  moveQuestion, duplicateQuestion, disableQuestion, selectMany, toggleSelected, isSelected, setQuestionVisibility, disableSelected, scheduleSearch, searchUi, setSearchScope, showErrors, startDraftAutoSave, state,
  stopDraftAutoSave, switchMode, switchSheet, toast, typeCounts, ui, visibleIndexes, updateQuestion,
} from './store'
import { isFullPane, openFullPage } from './shared/ui/fullview'
import type { FullPane } from './shared/ui/fullview'
import type { QuestionType } from './types'
import { handleFileInput } from './shared/render/images'
import { initTheme } from './shared/ui/theme'
import { initScale, resetScale, scalePercent, zoomIn, zoomOut } from './shared/ui/scale'
import { hasUnsavedLessonDrafts } from './features/lesson/lesson-draft'
import {
  editorNavigationOwner, isPaperNavigation, navigableSet, paperIdentity, readNavigation,
  selectedQuestion, selectedSheetIndex, stableIdentity, writeNavigation, type PaperNavigation,
} from './features/editor/editor-navigation'

export default defineComponent({
  name: 'App',
  setup() {
    // 旧独立选择页已取消：历史裸入口恢复到题库，不进入讲题工作台。
    const entryParams = new URLSearchParams(window.location.search)
    if (entryParams.get('annotation') === '1' && !readAnnotationQuery()) {
      window.history.replaceState(window.history.state, '', '/web/')
    }
    const navigationOwner = editorNavigationOwner()
    let navigationReady = false
    const workspaces = useWorkspaces()
    const context = useActionMenu()
    function questionMenu(e: MouseEvent) {
      if (nativeEditing(e) || e.defaultPrevented) return
      const target = e.target as Element
      const row = target.closest<HTMLElement>('[data-uid]')
      if (ui.busy || searchUi.scope !== 'paper') return
      const group = target.closest<HTMLElement>('[data-material-start]')
      if (!row && !group && !target.closest('[data-batch-menu]')) return
      const qs = currentQuestions()
      if (group && !row) {
        const g = state.groups.find(g => g.start === Number(group.dataset.materialStart))
        if (!g) return
        const ids = visibleIndexes().filter(i => i >= g.start && i <= g.end).map(i => qs[i]._uid)
        return context.open(e, [
          {label:'添加小题', run:() => addQuestionToGroup(g.start)},
          {label:'选择组内可见题目', disabled:!ids.length || (ids.length === state.selected.length && ids.every(isSelected)), run:() => selectMany(ids)},
        ])
      }
      const index = qs.findIndex(q => q._uid === Number(row?.dataset.uid))
      const q = qs[index]
      const items: Action[] = []
      if (q) items.push(
        {label:'上移', disabled:index === 0, run:() => moveQuestion(q._uid,-1)},
        {label:'下移', disabled:index === qs.length-1, run:() => moveQuestion(q._uid,1)},
        {label:'复制本题', run:() => duplicateQuestion(q._uid)},
        {label:'在下方插入一题', run:() => addQuestion(index)},
        {label:q.disabled ? '显示' : '隐藏', run:() => setQuestionVisibility([q._uid], !!q.disabled)})
      if (q) {
        if (!q.id) items.push({label:'删除本题', danger:true, run:() => {
          if (confirm('永久删除这道未发布的新题？')) disableQuestion(q._uid)
        }})
        return context.open(e, items)
      }
      if (row) return
      const selected = new Set(state.selected)
      const chosen = visibleIndexes().map(i => qs[i]).filter(q => selected.has(q._uid))
      const ids = chosen.map(q => q._uid)
      if (chosen.some(q => q.disabled)) items.push({label:'批量显示', run:() => setQuestionVisibility(ids,true)})
      if (chosen.some(q => !q.disabled)) items.push({label:'批量隐藏', run:() => setQuestionVisibility(ids,false)})
      if (chosen.some(q => !q.id)) items.push(
        {label:`批量删除（${ids.length}）`, danger:true, run:() => {
          if (!confirm(`删除选中的 ${ids.length} 题？新题会移除，已发布题会停用并保留记录。`)) return
          selectMany(ids)
          disableSelected()
        }})
      context.open(e, items)
    }
    const workspacePage = ref<{ canLeave: () => boolean, title?: string, saveLocal: () => boolean, collapsed: boolean, focusEditor: () => void, home: () => void, actions: WorkspaceActions }>()
    watch(() => state.mode, mode => {
      if (mode === 'recite') void workspaces.refresh()
    }, { immediate: true })
    /** 低于这个宽度默认收起预览，把地方让给编辑区；手动开合后按手动来 */
    const NARROW_PREVIEW = 1023
    const tableMode = ref(false)
    const filterDialog=ref<HTMLDialogElement>()
    const mobileEditorTools=ref(false)
    const taskActive=ref(false)
    const statsActive=ref(false)
    const openStats=()=>{flushDraft();taskActive.value=false;statsActive.value=true;showHome.value=true;setPreviewHidden(true)}
    watch(showHome,v=>{if(!v)statsActive.value=false})
    const taskCenter=ref<{select:(id:"import"|"grading"|"records")=>void}>()
    const continuousMode = ref(false)
    // 用 <= 和样式里的 @media (max-width: 1180px) 对齐：正好 1180 时那边会把预览变成浮层，
    // 不如这里先收起来，免得一进页面就被浮层盖住半个编辑区
    const wholePreviewOpen = ref(false)
    let wholePreviewTrigger: HTMLElement | null = null
    const openWholePreview = () => {
      if (!currentSheet()) return
      wholePreviewTrigger = document.activeElement instanceof HTMLElement ? document.activeElement : null
      wholePreviewOpen.value = true
    }
    const closeWholePreview = () => {
      wholePreviewOpen.value = false
      void nextTick(() => { wholePreviewTrigger?.focus({ preventScroll: true }); wholePreviewTrigger = null })
    }
    const previewHidden = ref(true)
    const previewSize=ref('auto')
    let previewManual: boolean | null = true

    let desktop = window.innerWidth >= 1280
    const setsOpen = ref(!showHome.value && window.innerWidth >= 1280)
    watch(showHome, home => {
      if (home) setsOpen.value = false
    })
    const toggleSets = () => {
      if (showHome.value) {
        showHome.value = false
        state.pane = 'answer'
        setsOpen.value = true
      } else setsOpen.value = !setsOpen.value
    }
    const closeSets = () => {
      if (window.innerWidth < 1280) setsOpen.value = false
    }

    const syncViewport = () => {
      if (desktop !== (window.innerWidth >= 1280)) {
        desktop = window.innerWidth >= 1280
        setsOpen.value = !showHome.value && desktop
        if (workspacePage.value) workspacePage.value.collapsed = !desktop
      }
      const narrow = window.innerWidth <= NARROW_PREVIEW
      previewHidden.value = previewManual ?? narrow
    }

    /**
     * 手机软键盘弹起会缩可视区，但不会自动把输入框带回视野。
     * 只在焦点是表单控件时滚一次，避免打断阅读位置。
     */
    const keepFocusedVisible = () => {
      const el = document.activeElement
      if (!(el instanceof HTMLElement)) return
      if (!/^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName)) return
      requestAnimationFrame(() => el.scrollIntoView({ block: 'center', inline: 'nearest' }))
    }

    const setPreviewHidden = (hidden: boolean) => {
      previewManual = hidden
      previewHidden.value = hidden
    }

    const paneWide = () => state.mode === 'paper' && state.pane === 'records'

    /** 左侧导航轨切视图：窄屏收起过右栏的，也一并拉出来 */
    const onRailPane = (pane: 'answer' | 'records') => {
      showHome.value = false
      state.pane = pane
      setsOpen.value = false
      setPreviewHidden(false)
    }

    /** 拖过左侧分隔条后按像素记住预览宽度；没拖过就交给 CSS 的 clamp 自适应 */
    const PREVIEW_MIN = 280
    const previewW = ref<number | null>(null)

    const onSplitDown = (e: PointerEvent) => {
      if (e.button !== 0) return
      e.preventDefault()
      const pane = (e.currentTarget as HTMLElement).parentElement as HTMLElement | null
      if (!pane) return
      const startX = e.clientX
      const startW = pane.getBoundingClientRect().width || previewW.value || 360

      const onMove = (ev: PointerEvent) => {
        // 左边侧栏宽度是随窗口伸缩的，拖的时候按它实际占位算，别把编辑区挤没
        const sidebar = document.querySelector('.layout > .sidebar') as HTMLElement | null
        const max = Math.max(PREVIEW_MIN, window.innerWidth - (sidebar?.offsetWidth ?? 0) - 360)
        previewW.value = Math.min(Math.max(Math.round(startW + (startX - ev.clientX)), PREVIEW_MIN), max)
      }
      const onUp = () => {
        window.removeEventListener('pointermove', onMove)
        window.removeEventListener('pointerup', onUp)
        window.removeEventListener('pointercancel', onUp)
        document.body.classList.remove('pane-dragging')
      }
      document.body.classList.add('pane-dragging')
      window.addEventListener('pointermove', onMove)
      window.addEventListener('pointerup', onUp)
      window.addEventListener('pointercancel', onUp)
    }

    onMounted(async () => {
      // 独立批注台不加载题库草稿/同步轮询，避免与正在编辑的内容互相干扰。
      initTheme()
      if (readAnnotationQuery()) return
      initScale()
      window.addEventListener('keydown', onKeydown)
      window.addEventListener('beforeunload', onBeforeUnload)
      window.addEventListener('pagehide', persistNavigation)
      window.addEventListener('resize', syncViewport)
      window.addEventListener('resize', keepFocusedVisible)
      window.visualViewport?.addEventListener('resize', keepFocusedVisible)
      document.addEventListener('visibilitychange', onVisibility)
      syncViewport()
      // 停手 700ms 存一次之外，每 30 秒再兜一次底；关页面时立刻落盘
      startDraftAutoSave()
      let freshCatalog = false
      try {
        freshCatalog = await loadSets()
      } catch {
        showErrors(
          '连不上题库',
          '由中心服务端托管（/web）时：先点工具条「服务器」登录，登录成功后会自动刷新。\n\n' +
            '旧的局域网调试模式：确认手机上的编辑器还开着，再用它显示的地址打开。',
        )
        return
      }
      try {
        const saved = readNavigation<PaperNavigation>(navigationOwner, 'paper')
        if (isPaperNavigation(saved)) {
          // Only hints; first reload the authoritative suite, then resolve stable sheet/question IDs.
          showHome.value = true
          if (!freshCatalog) {
            toast('暂时无法确认上次打开的试卷，请联网后刷新恢复', 'err')
            return
          }
          const target = navigableSet(state.sets, saved.set)
          if (target && await openSet(target.id, { force: true, onlineOnly: true, canApply: () => editorNavigationOwner() === navigationOwner })) {
            if (!saved.home && state.paper) await maybeRestoreDraft(state.paper)
            const sheet = state.paper ? selectedSheetIndex(state.paper, saved) : -1
            if (sheet >= 0) {
              switchSheet(sheet)
              state.view = saved.view
              tableMode.value = !!saved.table
              continuousMode.value = !!saved.continuous
              state.filter = saved.filter
              state.typeFilter = saved.typeFilter === 'all' || Object.prototype.hasOwnProperty.call(TYPE_SHORT, saved.typeFilter) ? saved.typeFilter : 'all'
              state.subjectFilter = saved.subjectFilter
              state.subTopicFilter = saved.subTopicFilter
              state.visibilityFilter = saved.visibilityFilter
              state.difficultyFilter = saved.difficultyFilter
              state.query = queryInput.value = saved.query
              const focused = selectedQuestion(currentSheet(), saved)
              state.focused = focused?._uid ?? null
              state.expanded = focused ? [focused._uid] : []
              if (saved.question && !focused && !saved.home) toast('上次选中的题目已不可用，已清除原定位', 'err')
              searchUi.type = saved.searchType
              searchUi.missing = saved.searchMissing
              searchUi.includeDisabled = !!saved.searchDisabled
              setSearchScope(saved.scope)
              scheduleSearch(0)
              showHome.value = saved.home
            } else {
              // Do not leave the first unrelated sheet silently selected behind the catalogue.
              // A user-confirmed local draft must remain available and must not be discarded.
              if (!state.dirty) {
                state.paper = null
                state.sheet = 0
                state.focused = null
                state.expanded = []
                state.selected = []
                state.groups = []
              }
              if (!saved.home) toast('上次打开的工作表已不可用，请重新选择', 'err')
            }
          } else if (!saved.home && saved.set) toast('上次打开的套卷已不可用，请重新选择', 'err')
          else if (!saved.home && !saved.set && await maybeRestoreDraft()) showHome.value = false
          return
        }
        // No navigation hint: retain the existing startup/draft-confirmation flow.
        const restored = await maybeRestoreDraft()
        if (restored) return
        const first = state.sets.find((s) => s.id > 0 && !s.archived)
        if (first) await openSet(first.id, { force: true })
      } catch (e) {
        // 这里也可能是「这组太大，超过单卷上限」这类业务错误，别一律说成连不上
        const msg = e instanceof Error ? e.message : '加载失败'
        toast(`打不开题库：${msg}`, 'err')
        showErrors(
          '打不开题库',
          `${msg}\n\n如果是连不上：确认服务端已登录，或手机上的局域网编辑器还开着。`,
        )
      } finally {
        navigationReady = freshCatalog
      }
    })

    onBeforeUnmount(() => {
      window.removeEventListener('keydown', onKeydown)
      window.removeEventListener('beforeunload', onBeforeUnload)
      window.removeEventListener('resize', syncViewport)
      window.removeEventListener('resize', keepFocusedVisible)
      window.visualViewport?.removeEventListener('resize', keepFocusedVisible)
      document.removeEventListener('visibilitychange', onVisibility)
      stopDraftAutoSave()
      window.removeEventListener('pagehide', persistNavigation)
      window.clearTimeout(queryTimer)
    })

    const onVisibility = () => {
      // 切到后台（合盖子、切标签页）时手机可能被系统杀掉，先把草稿落地
      if (document.visibilityState === 'hidden') { persistNavigation(); flushDraft() }
    }

    const onBeforeUnload = (e: BeforeUnloadEvent) => {
      persistNavigation()
      if (!state.dirty && !recite.dirty && !mindmap.dirty && !library.dirty && !hasUnsavedLessonDrafts()) return
      // 背诵词库 / 讲解脚本的改动没有题目草稿兜底，只能靠浏览器自己的离开确认提醒一句
      flushDraft()
      e.preventDefault()
      e.returnValue = ''
    }

    const onKeydown = (e: KeyboardEvent) => {
      const mod = e.ctrlKey || e.metaKey
      // 原生模态阻止背景点击，但 window 快捷键仍会收到事件；防止校样时误新增/保存题目。
      if (wholePreviewOpen.value) {
        if (mod && (e.key.toLowerCase() === 's' || e.shiftKey && e.key.toLowerCase() === 'n')) e.preventDefault()
        return
      }
      if (taskActive.value && mod && ['s','n'].includes(e.key.toLowerCase())) { e.preventDefault(); return }
      if (mod && e.key.toLowerCase() === 's') {
        e.preventDefault()
        if (state.mode === 'recite') {
          if (workspaces.data.value) {
            if (!document.querySelector('dialog[open]')&&!ui.modal) {const saved=workspacePage.value?.saveLocal();if(saved)toast('本机草稿已保存，发布需另行确认','ok')}
            return
          }
          return
        }
        else if(!ui.modal) {flushDraft();if(!ui.draftFailed)toast('本机草稿已保存，发布需另行确认','ok')}
        return
      }
      if (mod && e.shiftKey && e.key.toLowerCase() === 'n') {
        e.preventDefault()
        if (state.paper && !ui.modal?.qtext) addQuestion()
        return
      }
      if (e.key === 'Escape' && ui.modal?.qtext && ui.tool === 'resource') {
        e.preventDefault()
        closeTool()
        return
      }
      if (e.key === 'Escape' && ui.modal) {
        closeModal(ui.modal.kind === 'confirm' ? false : null)
      }
      if (e.key === 'Escape' && ui.tool) {
        e.preventDefault()
        closeTool()
      }
      if (e.key === 'Escape' && setsOpen.value) {
        e.preventDefault()
        setsOpen.value = false
        return
      }
      // 界面缩放：Ctrl +/− 逐档、Ctrl 0 回 100%（截下来别让浏览器自己缩页面）
      if (mod && (e.key === '=' || e.key === '+')) {
        e.preventDefault()
        zoomIn()
        toast(`界面缩放 ${scalePercent()}`, 'ok')
        return
      }
      if (mod && e.key === '-') {
        e.preventDefault()
        zoomOut()
        toast(`界面缩放 ${scalePercent()}`, 'ok')
        return
      }
      if (mod && e.key === '0') {
        e.preventDefault()
        resetScale()
        toast('界面缩放 100%', 'ok')
      }
    }

    // 搜索防抖：过滤一次要扫整卷（逐题算校验），按字实时过滤在千题规模下会明显掉帧
    const queryInput = ref(state.query)
    let queryTimer: number | undefined
    // Programmatic scope changes (such as creating a blank question) must clear the displayed search as well.
    watch(()=>state.query,v=>{
      if(v===queryInput.value)return
      window.clearTimeout(queryTimer)
      queryInput.value=v
    })
    const navigationSnapshot = (): PaperNavigation => ({
      home: showHome.value,
      set: paperIdentity(state.paper, state.sets),
      sheet: stableIdentity(currentSheet()),
      question: stableIdentity(currentQuestions().find(q => q._uid === state.focused)),
      query: queryInput.value, filter: state.filter, typeFilter: state.typeFilter,
      subjectFilter: state.subjectFilter, subTopicFilter: state.subTopicFilter,
      visibilityFilter: state.visibilityFilter, difficultyFilter: state.difficultyFilter,
      view: state.view, table: tableMode.value, continuous: continuousMode.value,
      scope: searchUi.scope, searchType: searchUi.type, searchMissing: searchUi.missing,
      searchDisabled: searchUi.includeDisabled,
    })
    const persistNavigation = () => {
      if (navigationReady && state.mode === 'paper' && !readAnnotationQuery())
        writeNavigation(navigationOwner, 'paper', navigationSnapshot())
    }
    watch(navigationSnapshot, persistNavigation, { flush: 'post' })
    const onQueryInput = (e: Event) => {
      const v = (e.target as HTMLInputElement).value
      queryInput.value = v
      window.clearTimeout(queryTimer)
      queryTimer = window.setTimeout(() => {
        state.query = v
        // 本组 / 全库检索在手机 SQL 里做，跟着输入做防抖请求
        scheduleSearch(300)
      }, 150)
    }

    return () => {
      if (readAnnotationQuery()) return <AnnotationWorkbench />
      if (state.mode === 'recite' && !workspaces.data.value)
        return <div class="app-root v2-workbench wb-shell" data-module={taskActive.value?"tasks":"recite"} onContextmenu={suppressContext}><EditorHeader statsActive={false} onStats={openStats} taskActive={taskActive.value} onTask={v=>taskActive.value=v}/><TaskCenter key="tasks" ref={taskCenter} active={taskActive.value} onReturnEditor={()=>taskActive.value=false}/>
          <section class="editor"><p role="status">{workspaces.warning.value || '正在连接工作集，请确认账号已完成迁移。'}</p>
            <button onClick={() => workspaces.refresh()}>重新加载</button></section><ToolDialog/></div>
      if (state.mode === 'recite')
        return <div class="app-root v2-workbench wb-shell" data-module={taskActive.value?"tasks":"recite"} onContextmenu={suppressContext}>
          <EditorHeader statsActive={false} onStats={openStats} taskActive={taskActive.value} onTask={v=>taskActive.value=v} workspaceTitle={workspacePage.value?.title} canLeaveWorkspace={() => workspacePage.value?.canLeave() ?? true}
             onWorkspaceHome={()=>workspacePage.value?.home()} onRecords={()=>onRailPane('records')}/>
          <TaskCenter key="tasks" ref={taskCenter} active={taskActive.value} onReturnEditor={()=>taskActive.value=false}/>
          <WorkspacePage editorV2 ref={workspacePage} store={workspaces} hidePreview={previewHidden.value}
            onSplitDown={onSplitDown} onTogglePreview={setPreviewHidden}
            style={previewW.value === null ? undefined : { '--preview-w': String(previewW.value)+'px' }} />

          <ModalHost/><ToolDialog/><Toast/><LessonPlayer/>
        </div>
      const visibleIds = visibleIndexes().map(i => currentQuestions()[i]._uid)
      const selection = new Set(state.selected)
      const chosen = visibleIds.filter(id => selection.has(id))
      const overview = bankOverview()
      const home = showHome.value && state.mode === 'paper'
      const sidebarOpen = false
      const diffCounts = difficultyCounts()
      return (
      <div class="app-root v2-workbench wb-shell" data-module={taskActive.value?"tasks":"paper"} onContextmenu={suppressContext}>
        <EditorHeader statsActive={statsActive.value&&showHome.value&&!taskActive.value} onStats={openStats} taskActive={taskActive.value} onTask={v=>{taskActive.value=v;if(v)flushDraft()}} onPaperHome={()=>{statsActive.value=false;showHome.value=true;setsOpen.value=false;setPreviewHidden(true)}} onRecords={()=>onRailPane("records")}/>
        <TaskCenter key="tasks" ref={taskCenter} active={taskActive.value} onReturnEditor={()=>taskActive.value=false}/>
        {!home&&<PaperContext onBack={()=>{flushDraft();statsActive.value=false;showHome.value=true;setsOpen.value=false;setPreviewHidden(true)}} onPreview={()=>{state.pane="preview";setPreviewHidden(false)}} onWholePreview={openWholePreview}/>}

        <main
          class={[
            'layout v2-layout',
            home && 'wb-catalog-layout',
            !showHome.value && paneWide() && 'pane-wide',
            previewHidden.value && !paneWide() && 'no-preview',
            sidebarOpen && 'sets-open',
          ]}
          style={previewW.value === null ? undefined : { '--preview-w': `${previewW.value}px` }}
        >
          {/* 套卷抽屉打开时，下面垫一层可点的雾面遮罩 */}
          {sidebarOpen
            ? <button class="drawer-mask" aria-label="关闭套卷列表" onClick={closeSets}></button>
            : null}



          {showHome.value ? <section class="editor home-editor"><PaperLibrary statsActive={statsActive.value} onBackStats={()=>statsActive.value=false} onTasks={()=>{taskActive.value=true;taskCenter.value?.select("import");flushDraft()}}/></section> : (
              <section class="editor" onContextmenu={questionMenu} onClick={e => {
                if ((e.target as Element).closest('[data-question-menu],[data-batch-menu]')) questionMenu(e)
              }}>
                {context.render()}
                <div class="editor-body">


                  <div class="editor-main">
                    <div class={["toolbar wb-workbar",mobileEditorTools.value&&"v4-tools-expanded"]}>
                      {/* 上行：视图切换 + 搜索 + 动作；下行：四档筛选。分两行，窄窗口才不会挤成乱码 */}
                      <div class="tb-row">
                        <div class="seg v4-secondary-tools" title="编辑视图：按题平铺 / 按材料成块">
                          <button
                            class={['seg-btn', state.view === 'list' && !tableMode.value && !continuousMode.value && 'on']}
                            data-view="list"
                            onClick={() => { tableMode.value = false; continuousMode.value = false; state.view = 'list' }}
                          >
                            题目 {currentQuestions().length}
                          </button>
                          <button class={['seg-btn', state.view === 'list' && tableMode.value && 'on']}
                            data-view="table" onClick={() => { state.view = 'list'; tableMode.value = true; continuousMode.value=false }}>表格</button>
                          <button
                            class={['seg-btn', state.view === 'material' && 'on']}
                            data-view="material"
                            onClick={() => { state.view = 'material' }}
                          >
                            材料 {state.groups.length}
                          </button>
                          <button
                            class={['seg-btn', state.view === 'board' && 'on']}
                            data-view="board"
                            title="拖拽题目分配材料组"
                            onClick={() => { state.view = 'board' }}
                          >
                            分组 {state.groups.length}
                          </button>
                        </div>
                        <input
                          class="search"
                          value={queryInput.value}
                          spellcheck={false}
                          placeholder="搜索题干 / 答案…"
                          onInput={onQueryInput}
                        />
                        <select
                          class="select search-scope v4-secondary-tools"
                          title="检索范围：本卷只做本地过滤；本组 / 全库走服务端检索"
                          value={searchUi.scope}
                          disabled={!state.paper}
                          onChange={(e) => setSearchScope((e.target as HTMLSelectElement).value as typeof searchUi.scope)}
                        >
                          <option value="paper">本卷</option>
                          <option value="set">本组</option>
                          <option value="all">全库</option>
                        </select>
                        <button type="button" class="ghost sm v4-tools-toggle" aria-expanded={mobileEditorTools.value} onClick={()=>mobileEditorTools.value=!mobileEditorTools.value}>{mobileEditorTools.value?"收起工具":"工具 ⋯"}</button>
                        <button class={["ghost sm wb-filter-trigger ed-icon-only",filtersActive()&&"on"]} title={filtersActive()?"筛选条件 · 已启用":"筛选条件"} aria-label={filtersActive()?"筛选条件 · 已启用":"筛选条件"} aria-pressed={filtersActive()} onClick={()=>filterDialog.value?.showModal()}>{editorIconLabel("filter",filtersActive()?"筛选条件 · 已启用":"筛选条件")}</button>
                        <button class="ghost sm v4-secondary-tools ed-icon-only" title="题目工具" aria-label="题目工具" onClick={e=>context.open(e,[
                          {label:continuousMode.value?"单题编辑":"连续编辑",run:()=>{state.view="list";tableMode.value=false;continuousMode.value=!continuousMode.value}},
                          {label:"批量粘贴",disabled:!state.paper,run:openPasteDialog},
                          {label:"撤销上次批量粘贴",disabled:!state.paper,run:()=>void undoLastPaste()},
                          {label:"导入文件",disabled:!state.paper,run:()=>{(document.getElementById("file-import") as HTMLInputElement|null)?.click()}},
                          {label:"查重",disabled:!state.paper,run:()=>openTool("dedupe")}
                        ])}>{editorIconLabel("more","更多 ⋯")}</button>
                        <button class="primary sm v4-secondary-tools" disabled={!state.paper} onClick={()=>addQuestion()}>＋ 新题</button>
                    {searchUi.scope === 'paper' && state.paper && <div class={["ws-line wb-inline-batch",!chosen.length&&"v4-secondary-tools"]}>
                      <select aria-label="题目显示状态" v-model={state.visibilityFilter}>
                        <option value="all">全部状态</option><option value="shown">显示中</option><option value="hidden">已隐藏</option>
                      </select>
                      <button class="ghost sm" disabled={!visibleIds.length} onClick={() => selectMany(visibleIds)}>全选当前筛选</button>
                      {!!chosen.length && <>
                        <button class="ghost sm" onClick={() => selectMany([])}>取消选择 · {chosen.length}</button>
                        <button class="ghost sm" data-batch-menu>批量操作 ⋯</button>
                        <small>发布后同步</small>
                      </>}
                    </div>}
                        <EditorActions mode="paper"/>
                      </div>
                      <dialog ref={filterDialog} class="wb-filter-dialog v2-link-dialog" aria-label="筛选题目"><h2>筛选题目</h2><div class="tb-row tb-filters">
                        <span class="tb-label">筛选</span>
                        <select
                          class="select"
                          title="按状态筛"
                          value={state.filter}
                          onChange={(e) => { state.filter = (e.target as HTMLSelectElement).value as typeof state.filter }}
                        >
                          <option value="all">全部题目</option>
                          <option value="issue">只看有问题</option>
                          <option value="noanswer">只看缺答案</option>
                          <option value="noanalysis">只看缺解析</option>
                          <option value="noknowledge">只看缺知识点</option>
                          <option value="image">只看带图</option>
                          <option value="group">只看材料组</option>
                        </select>
                        <select
                          class="select"
                          title="按题型筛"
                          value={state.typeFilter}
                          onChange={(e) => { state.typeFilter = (e.target as HTMLSelectElement).value as typeof state.typeFilter }}
                        >
                          <option value="all">全部题型</option>
                          {(Object.keys(TYPE_SHORT) as QuestionType[]).map((t) => {
                            const n = typeCounts()[t] ?? 0
                            return (
                              <option key={t} value={t} disabled={!n}>
                                {TYPE_SHORT[t]}（{n}）
                              </option>
                            )
                          })}
                        </select>
                        <select
                          class="select"
                          title="按一级题型筛（科目归一后的大类）"
                          value={state.subjectFilter}
                          onChange={(e) => {
                            state.subjectFilter = (e.target as HTMLSelectElement).value
                            // 换一级后二级的候选跟着变，留着上一级的二级只会筛出空列表
                            state.subTopicFilter = 'all'
                          }}
                        >
                          <option value="all">全部一级题型</option>
                          {level1Options().map((o) => (
                            <option key={o.value} value={o.value}>{o.label}（{o.count}）</option>
                          ))}
                        </select>
                        <select
                          class="select"
                          title="按二级题型筛（知识点，跟一级联动）"
                          value={state.subTopicFilter}
                          onChange={(e) => { state.subTopicFilter = (e.target as HTMLSelectElement).value }}
                        >
                          <option value="all">全部二级题型</option>
                          {level2Options().map((o) => (
                            <option key={o.value} value={o.value}>{o.label}（{o.count}）</option>
                          ))}
                        </select>
                        <select
                          class="select"
                          title="按难度筛（易 / 中 / 难 / 未标）"
                          value={state.difficultyFilter}
                          onChange={(e) => {
                            state.difficultyFilter = (e.target as HTMLSelectElement).value as typeof state.difficultyFilter
                          }}
                        >
                          <option value="all">全部难度</option>
                          {DIFFICULTY_LEVELS.map((d) => {
                            const n = diffCounts[d.value]
                            return (
                              <option key={d.value} value={d.value} disabled={!n}>
                                {d.label}（{n}）
                              </option>
                            )
                          })}
                        </select>
                        {filtersActive()
                          ? (
                            <>
                              <span class="filter-info">
                                筛出 {visibleIndexes().length} / {currentQuestions().length} 题
                              </span>
                              <button class="ghost sm" onClick={resetFilters}>清除筛选</button>
                            </>
                          )
                          : null}
                      </div>

                      {/* 题库概览：难度分布与缺项一眼可见，点一项直接套上对应筛选 */}
                      <div class="tb-row tb-overview">
                        <span class="tb-label">概览</span>
                        <div class="bank-overview">
                          <span class="ov-total">共 {overview.total} 题</span>
                          {overview.difficulty.map((d) => (
                            <button
                              class={['ov-chip', state.difficultyFilter === d.value && 'on']}
                              title={`只看难度「${d.label}」的题`}
                              disabled={!d.count}
                              onClick={() => {
                                state.difficultyFilter = state.difficultyFilter === d.value ? 'all' : d.value
                              }}
                            >
                              {d.label} {d.count}
                            </button>
                          ))}
                          <button
                            class={['ov-chip', state.filter === 'noanswer' && 'on']}
                            title="只看还没填标准答案的题"
                            disabled={!overview.missingAnswer}
                            onClick={() => {
                              state.filter = state.filter === 'noanswer' ? 'all' : 'noanswer'
                            }}
                          >
                            缺答案 {overview.missingAnswer}
                          </button>
                          <button
                            class={['ov-chip', state.filter === 'noanalysis' && 'on']}
                            title="只看还没写解析的题"
                            disabled={!overview.missingAnalysis}
                            onClick={() => {
                              state.filter = state.filter === 'noanalysis' ? 'all' : 'noanalysis'
                            }}
                          >
                            缺解析 {overview.missingAnalysis}
                          </button>
                          <button
                            class={['ov-chip', state.filter === 'noknowledge' ? 'on' : '']}
                            title="只看还没填知识点的题"
                            disabled={!overview.missingKnowledge}
                            onClick={() => {
                              state.filter = state.filter === 'noknowledge' ? 'all' : 'noknowledge'
                            }}
                          >
                            缺知识点 {overview.missingKnowledge}
                          </button>
                        </div>
                      </div>

                        <div class="v2-line"><div class="v2-spacer"/><button class="primary" onClick={()=>filterDialog.value?.close()}>完成</button></div>
                      </dialog>
                    </div>
                    <div class="qlist">
                      {searchUi.scope !== 'paper'
                        ? <SearchResults />
                        : state.view === 'material'
                          ? <FocusedQuestionEditor key="material-workbench" materials/>
                          : state.view === 'board'
                            ? <GroupBoard />
                            : tableMode.value ? <table class="question-grid">
                              <thead><tr>{['题号','题型','题干','答案','解析'].map(label => <th key={label}>{label}</th>)}</tr></thead>
                              <tbody>{visibleIndexes().map(i => {
                                const q = currentQuestions()[i]
                                const select = () => { state.focused = q._uid }
                                return <tr key={q._uid} data-uid={q._uid} class={{ active: state.focused === q._uid }}
                                  onFocusin={select} onClick={select}>
                                  <td><input type="checkbox" aria-label={`选择第${i+1}题`} checked={isSelected(q._uid)} onChange={() => toggleSelected(q._uid)}/>{i+1}{q.disabled && ' 已隐藏'}<button data-question-menu aria-label={`第${i+1}题操作`}>⋯</button></td><td>{TYPE_SHORT[q.type]}</td>
                                  {(['stem','answer','analysis'] as const).map(field =>
                                    <td key={field}><textarea rows={2} value={q[field]}
                                      aria-label={`第${i+1}题${field === 'stem' ? '题干' : field === 'answer' ? '答案' : '解析'}`}
                                      placeholder={field === 'answer' ? '缺答案' : '待填写'}
                                      onInput={ev => updateQuestion(q,field,(ev.target as HTMLTextAreaElement).value)} /></td>)}
                                </tr>
                              })}</tbody>
                            </table> : continuousMode.value ? <QuestionList /> : <FocusedQuestionEditor key="question-workbench"/>}
                    </div>
                  </div>
                </div>

                {!state.paper
                  ? (
                    <div class="empty-state">
                      <div class="empty-card">
                        <h2>点左侧「套卷」选一组，或者新建一组</h2>
                        <p>
                          「一组」就是 App 首页最上面那一层标题，组里的每份卷对应工作表列表里的一项。
                          改完点<strong>发布到题库</strong>，题目直接入库，手机上就能刷。
                        </p>
                      </div>
                    </div>
                  )
                  : null}
              </section>
            )}



          {state.mode === 'paper' && !showHome.value && (!previewHidden.value || paneWide())
            ? (
              <aside class={['preview', paneWide() && 'workspace', previewSize.value!=='auto'&&!paneWide()&&'wb-preview-size']} style={previewSize.value!=='auto'&&!paneWide()?{'--wb-preview-target':previewSize.value+'px'}:undefined}>
                {paneWide()
                  ? null
                  : <div class="pane-split" title="拖动调整预览宽度" onPointerdown={onSplitDown}></div>}
                <div class="ptabs-wrap">
                  <div class="ptabs">
                    <button
                      class={['ptab', state.pane === 'answer' && 'active']}
                      onClick={() => { state.pane = 'answer' }}
                    >
                      答案解析
                    </button>
                    <button
                      class={['ptab', state.pane === 'preview' && 'active']}
                      onClick={() => { state.pane = 'preview' }}
                    >
                      卷面预览
                    </button>
                  </div>
                  {!paneWide()&&<div class="wb-preview-controls"><span>{state.dirty?'本机草稿':'当前卷面'}</span><select aria-label="预览容器宽度" value={previewSize.value} onChange={e=>previewSize.value=(e.target as HTMLSelectElement).value}>{['auto','320','390','768','1024','1440'].map(n=><option value={n}>{n==='auto'?'自动宽度':n+' px'}</option>)}</select></div>}
                  {/* 窄栏里整卷过一遍太憋屈：这三页都能整页铺开看（新标签页，只读） */}
                  {isFullPane(state.pane)
                    ? (
                      <button
                        class="icon-btn pane-full"
                        data-pane-full={state.pane}
                        title={state.dirty ? '新页面只显示已发布的版本' : '在新页面查看（整页铺开，只读）'}
                        onClick={() => openFullPage(state.pane as FullPane, {
                          setId: state.paper?.id ?? 0,
                          sheetId: currentSheet()?.id ?? 0,
                        })}
                      >
                        正式版 ↗
                      </button>
                    )
                    : null}
                  {/* 宽幅工作区没有「收起来」这回事：点左侧「编辑」回三栏即可 */}
                  <button class="icon-btn pane-collapse" title="关闭预览" onClick={() => {state.pane="answer";setPreviewHidden(true)}}>×</button>
                </div>
                {state.pane === 'answer'
                  ? <AnswerPane />
                  : state.pane === 'preview' ? <PreviewPane embedded />
                  : state.pane === 'records' ? <RecordsPane /> : null}
              </aside>
            )
            : null}

          {(state.mode === 'paper' && !showHome.value) && previewHidden.value && !paneWide()
            ? <span/>
            : null}
        </main>


        <ModalHost />
        <ToolDialog />
        <Toast />
        <LessonPlayer />

        {wholePreviewOpen.value && <PaperPreviewPage onClose={closeWholePreview} />}
        <input
          id="file-image"
          type="file"
          accept="image/*"
          multiple
          style="display:none"
          onChange={(e) => handleFileInput((e.target as HTMLInputElement).files)}
        />

        <input
          id="file-import"
          type="file"
          accept=".xlsx"
          style="display:none"
          onChange={(e) => { void handleImportFiles((e.target as HTMLInputElement).files) }}
        />
      </div>
      )
    }
  },
})
