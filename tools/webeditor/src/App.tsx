import { defineComponent, onBeforeUnmount, onMounted, ref } from 'vue'
import TopBar from './components/TopBar'
import Rail from './components/Rail'
import Sidebar from './components/Sidebar'
import SheetBar from './components/SheetBar'
import QuestionList from './components/QuestionList'
import MaterialList from './components/MaterialList'
import GroupBoard from './components/GroupBoard'
import AnswerPane from './components/AnswerPane'
import RecordsPane from './components/RecordsPane'
import ReviewPane from './components/ReviewPane'
import ToolDialog from './components/ToolDialog'
import RecitePane from './components/RecitePane'
import LibraryPane from './components/LibraryPane'
import WordsPane from './components/WordsPane'
import MindMapPane from './components/MindMapPane'
import RecitePreview from './components/RecitePreview'
import ModalHost from './components/ModalHost'
import Toast from './components/Toast'
import SearchResults from './components/SearchResults'
import ExamOverlay from './components/ExamOverlay'
import LessonPlayer from './components/LessonPlayer'
import {
  DIFFICULTY_LEVELS, TYPE_SHORT, addQuestion, bankOverview, cancelWaiting, closeModal, closeTool,
  currentQuestions, currentSheet, difficultyCounts, filtersActive, flushDraft,
  handleImportFiles, library, level1Options, level2Options, loadSets, maybeRestoreDraft, openPasteDialog,
  openSet, openTool, publish, recite, resetFilters, saveLibrary,
  saveMindMap, saveRecite, scheduleSearch, searchUi, setSearchScope, showErrors, startDraftAutoSave, state,
  stopDraftAutoSave, switchMode, toast, typeCounts, ui, visibleIndexes,
} from './store'
import { isFullPane, openFullPage } from './fullview'
import type { FullPane } from './fullview'
import type { QuestionType } from './types'
import type { SessionPreset } from './session'
import { PRESET_LABEL } from './session'
import { startExamForCurrentSheet } from './exam'
import { refreshReviewUi, reviewUi } from './review'
import { handleFileInput } from './images'
import { initTheme } from './theme'
import { initScale, resetScale, scalePercent, zoomIn, zoomOut } from './scale'
import { hasUnsavedLessonDrafts } from './lesson-draft'

export default defineComponent({
  name: 'App',
  setup() {
    /** 低于这个宽度默认收起预览，把地方让给编辑区；手动开合后按手动来 */
    const NARROW_PREVIEW = 1180
    // 用 <= 和样式里的 @media (max-width: 1180px) 对齐：正好 1180 时那边会把预览变成浮层，
    // 不如这里先收起来，免得一进页面就被浮层盖住半个编辑区
    const previewHidden = ref(typeof window !== 'undefined' && window.innerWidth <= NARROW_PREVIEW)
    /** Web 开考模板：整卷考试 / 即时练习 / 背题；错题/收藏/复习走各自入口。 */
    const examPreset = ref<SessionPreset>('paper_practice')
    let previewManual: boolean | null = null

    /** 套卷列表改成左侧抽屉：默认收起，按导航轨的「套卷」拉出来 */
    const setsOpen = ref(false)
    const toggleSets = () => { setsOpen.value = !setsOpen.value }
    const closeSets = () => { setsOpen.value = false }

    const syncViewport = () => {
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

    /**
     * 记录 / 复习不再挤在 330px 的右栏里：切成宽幅工作区，
     * 编辑区让位，右栏铺满剩下的整块版面（.pane-wide）。
     */
    const paneWide = () => state.mode === 'paper' && state.pane !== 'answer'

    /** 左侧导航轨切视图：窄屏收起过右栏的，也一并拉出来 */
    const onRailPane = (pane: 'answer' | 'records' | 'review') => {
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
      initTheme()
      initScale()
      window.addEventListener('keydown', onKeydown)
      window.addEventListener('beforeunload', onBeforeUnload)
      window.addEventListener('resize', syncViewport)
      window.addEventListener('resize', keepFocusedVisible)
      window.visualViewport?.addEventListener('resize', keepFocusedVisible)
      document.addEventListener('visibilitychange', onVisibility)
      syncViewport()
      // 停手 700ms 存一次之外，每 30 秒再兜一次底；关页面时立刻落盘
      startDraftAutoSave()
      refreshReviewUi()
      window.addEventListener('qbank:review-changed', refreshReviewUi)
      window.addEventListener('qbank:records-changed', refreshReviewUi)
      try {
        await loadSets()
      } catch {
        showErrors(
          '连不上题库',
          '如果这个页面由中心服务端托管（/web）：先点工具条「服务器」登录，登录成功后会自动刷新。\n\n' +
            '如果是旧的局域网调试模式：确认手机上的编辑器还开着，再用它显示的地址打开。',
        )
        return
      }
      try {
        // 上次还有没发布的改动就问一句要不要接着改；不然就从手机上当前内容打开
        const restored = await maybeRestoreDraft()
        if (restored) return
        // 自动打开的「第一组」跳过归档的：归档组不在编辑列表里，打开它只会让人以为点错了
        const first = state.sets.find((s) => s.id > 0 && !s.archived)
        if (first) await openSet(first.id, { force: true })
      } catch (e) {
        // 这里也可能是「这组太大，超过单卷上限」这类业务错误，别一律说成连不上
        const msg = e instanceof Error ? e.message : '加载失败'
        toast(`打不开题库：${msg}`, 'err')
        showErrors(
          '打不开题库',
          `${msg}\n\n如果是连不上：确认手机上「局域网编辑器」还开着，再用它显示的地址重新打开这个页面。`,
        )
      }
    })

    onBeforeUnmount(() => {
      window.removeEventListener('keydown', onKeydown)
      window.removeEventListener('beforeunload', onBeforeUnload)
      window.removeEventListener('resize', syncViewport)
      window.removeEventListener('resize', keepFocusedVisible)
      window.visualViewport?.removeEventListener('resize', keepFocusedVisible)
      document.removeEventListener('visibilitychange', onVisibility)
      window.removeEventListener('qbank:review-changed', refreshReviewUi)
      window.removeEventListener('qbank:records-changed', refreshReviewUi)
      stopDraftAutoSave()
    })

    const onVisibility = () => {
      // 切到后台（合盖子、切标签页）时手机可能被系统杀掉，先把草稿落地
      if (document.visibilityState === 'hidden') flushDraft()
    }

    const onBeforeUnload = (e: BeforeUnloadEvent) => {
      if (!state.dirty && !recite.dirty && !library.dirty && !hasUnsavedLessonDrafts()) return
      // 背诵词库 / 讲解脚本的改动没有题目草稿兜底，只能靠浏览器自己的离开确认提醒一句
      flushDraft()
      e.preventDefault()
      e.returnValue = ''
    }

    const onKeydown = (e: KeyboardEvent) => {
      const mod = e.ctrlKey || e.metaKey
      if (mod && e.key.toLowerCase() === 's') {
        e.preventDefault()
        if (state.mode === 'recite') {
          if (recite.subject === 'library') void saveLibrary()
          else if (recite.subject === 'mindmap') void saveMindMap()
          else void saveRecite()
        }
        else publish()
        return
      }
      if (mod && e.shiftKey && e.key.toLowerCase() === 'n') {
        e.preventDefault()
        if (state.paper) addQuestion()
        return
      }
      if (e.key === 'Escape' && ui.modal) {
        // 等手机确认时按 Esc 等于撤回请求，别只是把弹窗关掉留个悬案
        if (ui.modal.kind === 'waiting') { void cancelWaiting(); return }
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
      const overview = bankOverview()
      const diffCounts = difficultyCounts()
      return (
      <div class="app-root">
        <TopBar />
        <Rail pickPane={onRailPane} toggleSets={toggleSets} setsOpen={setsOpen.value} />

        <main
          class={[
            'layout',
            state.mode === 'recite' && 'recite-layout',
            paneWide() && 'pane-wide',
            previewHidden.value && !paneWide() && 'no-preview',
            setsOpen.value && 'sets-open',
          ]}
          style={previewW.value === null ? undefined : { '--preview-w': `${previewW.value}px` }}
        >
          {/* 套卷抽屉打开时，下面垫一层可点的雾面遮罩 */}
          {setsOpen.value
            ? <button class="drawer-mask" aria-label="关闭套卷列表" onClick={closeSets}></button>
            : null}

          <Sidebar afterPick={closeSets} />

          {state.mode === 'recite'
            ? (
              // 背诵模式：单栏工作区（词库 / 政治 / 常识），不需要右栏预览
              <section class="editor recite-editor">
                {recite.subject === 'words'
                  ? <WordsPane />
                  : recite.subject === 'library'
                  ? <LibraryPane />
                  : recite.subject === 'mindmap' ? <MindMapPane /> : <RecitePane />}
              </section>
            )
            : (
              <section class="editor">
                <div class="editor-body">
                  <SheetBar />

                  <div class="editor-main">
                    <div class="toolbar">
                      {/* 上行：视图切换 + 搜索 + 动作；下行：四档筛选。分两行，窄窗口才不会挤成乱码 */}
                      <div class="tb-row">
                        <div class="seg" title="编辑视图：按题平铺 / 按材料成块">
                          <button
                            class={['seg-btn', state.view === 'list' && 'on']}
                            data-view="list"
                            onClick={() => { state.view = 'list' }}
                          >
                            题目 {currentQuestions().length}
                          </button>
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
                          class="select search-scope"
                          title="检索范围：本卷只做本地过滤；本组 / 全库走手机 SQL"
                          value={searchUi.scope}
                          disabled={!state.paper}
                          onChange={(e) => setSearchScope((e.target as HTMLSelectElement).value as typeof searchUi.scope)}
                        >
                          <option value="paper">本卷</option>
                          <option value="set">本组</option>
                          <option value="all">全库</option>
                        </select>
                        <div class="toolbar-actions">
                          <button class="ghost sm" disabled={!state.paper} onClick={openPasteDialog}>批量粘贴</button>
                          <button
                            class="ghost sm"
                            disabled={!state.paper}
                            title="导入 Excel（.xlsx）：题目表追加成题；只有题号/答案/解析的文件按答案后补匹配当前卷"
                            onClick={() => (document.getElementById('file-import') as HTMLInputElement | null)?.click()}
                          >
                            导入文件
                          </button>
                          <button
                            class="ghost sm"
                            disabled={!state.paper}
                            title="题干查重：只提示疑似重复，不自动合并"
                            onClick={() => openTool('dedupe')}
                          >
                            查重
                          </button>
                          <button
                            class="ghost sm"
                            title="只读浏览中心服务端题库"
                            onClick={() => openTool('server')}
                          >
                            服务器
                          </button>
                          <button class="primary sm" disabled={!state.paper} onClick={() => addQuestion()}>＋ 新题</button>
                        </div>
                      </div>

                      <div class="tb-row tb-filters">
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
                    </div>

                    <div class="qlist">
                      {searchUi.scope !== 'paper'
                        ? <SearchResults />
                        : state.view === 'material'
                          ? <MaterialList />
                          : state.view === 'board'
                            ? <GroupBoard />
                            : <QuestionList />}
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
                          改完点<strong>发布到 App</strong>，题目直接入库，手机上就能刷。
                        </p>
                      </div>
                    </div>
                  )
                  : null}
              </section>
            )}

          {state.mode === 'recite' && !previewHidden.value
            ? (
              // 背诵模式也有右栏：按 App 的样子预览当前这张卡 / 词条 / 导图主题
              <aside class="preview recite-preview">
                <div class="pane-split" title="拖动调整预览宽度" onPointerdown={onSplitDown}></div>
                <div class="ptabs-wrap">
                  <div class="ptabs">
                    <button class="ptab active">背诵预览</button>
                  </div>
                  <button class="icon-btn" title="收起预览" onClick={() => setPreviewHidden(true)}>⟩</button>
                </div>
                <RecitePreview />
              </aside>
            )
            : null}

          {state.mode === 'paper' && (!previewHidden.value || paneWide())
            ? (
              <aside class={['preview', paneWide() && 'workspace']}>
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
                      class={['ptab', state.pane === 'records' && 'active']}
                      onClick={() => { state.pane = 'records' }}
                    >
                      记录
                    </button>
                    <button
                      class={['ptab', state.pane === 'review' && 'active']}
                      title="到期 / 薄弱 / 收藏 / 已掌握 / 不再复习"
                      onClick={() => { state.pane = 'review' }}
                    >
                      复习{reviewUi.dueCount ? ` ${reviewUi.dueCount}` : ''}
                    </button>
                  </div>
                  {/* 校验 / 版本 / 资源已经挪到左侧导航轨的「工具」组；
                      这里只留开考与整页查看，页签条不再挂一排徽标 */}
                  <div class="tool-tabs">
                    <div class="exam-startbar">
                      <select
                        class="field"
                        value={examPreset.value}
                        onChange={(e) => { examPreset.value = (e.target as HTMLSelectElement).value as SessionPreset }}
                        title="选择开考模板"
                      >
                        {(Object.keys(PRESET_LABEL) as SessionPreset[]).map((p) => (
                          <option value={p}>{PRESET_LABEL[p]}</option>
                        ))}
                      </select>
                      <button
                        class="primary"
                        data-exam-start
                        onClick={() => startExamForCurrentSheet(examPreset.value)}
                      >
                        开考
                      </button>
                    </div>
                  </div>
                  {/* 窄栏里整卷过一遍太憋屈：这三页都能整页铺开看（新标签页，只读） */}
                  {isFullPane(state.pane)
                    ? (
                      <button
                        class="icon-btn pane-full"
                        data-pane-full={state.pane}
                        title="在新页面查看（整页铺开，只读）"
                        onClick={() => openFullPage(state.pane as FullPane, {
                          setId: state.paper?.id ?? 0,
                          sheetId: currentSheet()?.id ?? 0,
                        })}
                      >
                        ⤢
                      </button>
                    )
                    : null}
                  {/* 宽幅工作区没有「收起来」这回事：点左侧「编辑」回三栏即可 */}
                  {paneWide()
                    ? null
                    : <button class="icon-btn pane-collapse" title="收起预览" onClick={() => setPreviewHidden(true)}>⟩</button>}
                </div>
                {state.pane === 'answer'
                  ? <AnswerPane />
                  : state.pane === 'records' ? <RecordsPane /> : <ReviewPane />}
              </aside>
            )
            : null}

          {(state.mode === 'paper' || state.mode === 'recite') && previewHidden.value && !paneWide()
            ? <button class="preview-fab" title="展开预览" onClick={() => setPreviewHidden(false)}>⟨</button>
            : null}
        </main>

        <ModalHost />
        <ToolDialog />
        <Toast />
        <ExamOverlay />
        <LessonPlayer />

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
