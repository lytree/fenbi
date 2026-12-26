import {webState} from '../../shared/api/web-state'
import { computed, defineComponent, onBeforeUnmount, onMounted, ref, watch } from 'vue'
// watch 用于记录页/首页在复习面板已打开时再次指定「错题本 / 收藏夹」。
import { clientApi as api, serverMode } from '../../shared/api/client-api'
import { askConfirm, loadQuestionSheetsForGids, state, toast } from '../../features/editor/paper-store'
import { startExam } from '../../features/exam/exam'
import type { SessionPreset } from '../../features/exam/session'
import type { Question } from '../../types'
import { formatTime } from '../../shared/core/util'
import {
  appendManualAction, clearFavorites, clearReviewStorage, collectReviewQuestions, favoriteQuestionGids,
  loadReviewData, nextDueDays, projectReviewStates, queryReview, refreshReviewUi, reviewUi,
  setFavoriteByGid, setIncludePartialWrong, syncReviewFromRecords, syncReviewFromServer,
  type ReviewData, type ReviewState, type ReviewView,
} from '../../features/learning/review'

/**
 * 右栏「复习」页：到期 / 薄弱 / 收藏 / 已掌握 / 不再复习。
 *
 * 只展示本地投影的数量与事实，不发送通知、不做每日任务或打卡。
 * Web 的事件来源有两路：Web 交卷时直接写；打开本页时从服务端记录补建（同一份事件口径）。
 * 开考时把当前列表固化成一份会话，之后的新结果不会增减当次题集。
 *
 * 版式与安卓「复习中心」一致：标题 + 说明 + 五档页签 + 主按钮 + 题目卡；
 * 右上角齿轮是复习设置，主要管理收藏题（搜索 / 单条取消 / 清空）与复习偏好。
 */

const VIEWS: { key: ReviewView; label: string }[] = [
  { key: 'due', label: '到期' },
  { key: 'weak', label: '薄弱' },
  { key: 'favorite', label: '收藏' },
  { key: 'mastered', label: '已掌握' },
  { key: 'suspended', label: '不再复习' },
]

const VIEW_HINT: Record<ReviewView, string> = {
  due: '今天没有到期题目。',
  weak: '没有需要重练的错题。',
  favorite: '还没有收藏题目，可在答案解析页点星标。',
  mastered: '还没有已掌握的错题；可在错题本里斩题。',
  suspended: '没有暂停复习的题。',
}

type CollectionMode = 'schedule' | 'wrong' | 'favorite'
type WrongFilter = 'open' | 'mastered'
type Scope = 'all' | 'paper'

const GearIcon = () => (
  <svg viewBox="0 0 20 20" width="17" height="17" fill="none" stroke="currentColor" stroke-width="1.4"
    stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
    <circle cx="10" cy="10" r="2.7" />
    <path d="M16.2 11.4a6.6 6.6 0 0 0 0-2.8l1.5-1.1-1.5-2.6-1.8.7a6.6 6.6 0 0 0-2.4-1.4L11.7 2.4H8.3l-.3 1.8a6.6 6.6 0 0 0-2.4 1.4l-1.8-.7-1.5 2.6 1.5 1.1a6.6 6.6 0 0 0 0 2.8l-1.5 1.1 1.5 2.6 1.8-.7a6.6 6.6 0 0 0 2.4 1.4l.3 1.8h3.4l.3-1.8a6.6 6.6 0 0 0 2.4-1.4l1.8.7 1.5-2.6-1.5-1.1Z" />
  </svg>
)

export default defineComponent({
  name: 'ReviewPane',
  setup() {
    const requested = reviewUi.requestedView
    const view = ref<ReviewView>(requested || 'due')
    reviewUi.requestedView = ''
    const data = ref<ReviewData>(loadReviewData())
    const loading = ref(false)
    const syncing = ref(false)
    const syncError = ref('')
    const settingsOpen = ref(false)
    const favQuery = ref('')
    const mode = ref<CollectionMode>(requested === 'favorite' ? 'favorite'
      : requested === 'weak' ? 'wrong' : requested === 'mastered' ? 'wrong' : 'schedule')
    const wrongFilter = ref<WrongFilter>(requested === 'mastered' ? 'mastered' : 'open')
    const scope = ref<Scope>('all')

    const reload = () => {
      refreshReviewUi()
      data.value = loadReviewData()
    }

    const states = computed(() => projectReviewStates(data.value))

    const blankRow = (gid: string): ReviewState => ({
      questionGid: gid,
      box: 0,
      dueAt: 0,
      status: 'active',
      lastOutcome: '',
      lastReviewedAt: 0,
      lastAnswerRev: 0,
      recordGid: '',
      sourceType: '',
      updatedAt: 0,
    })

    const favoriteRows = computed<ReviewState[]>(() =>
      favoriteQuestionGids(data.value).map((gid) => states.value.get(gid) ?? blankRow(gid)),
    )

    // 「当前试卷」按最近一次真实开考的题集记录，而不是编辑器里正在浏览的卷。
    const lastExamGids = ref<string[]>(loadLastExamGids())
    const paperGids = computed(() => new Set(lastExamGids.value))
    const inScope = (gid: string) => scope.value === 'all' || paperGids.value.has(gid)
    const scoped = <T extends { questionGid: string }>(list: T[]) => list.filter((row) => inScope(row.questionGid))

    function loadLastExamGids(): string[] {
      try {
        return JSON.parse(webState.getItem('qbank-last-exam-gids') || '[]') as string[]
      } catch {
        return []
      }
    }

    const activeView = computed<ReviewView>(() => view.value)
    const rows = computed<ReviewState[]>(() => scoped(
      activeView.value === 'favorite'
        ? favoriteRows.value
        : queryReview(data.value, activeView.value),
    ))

    const counts = computed<Record<ReviewView, number>>(() => ({
      due: scoped(queryReview(data.value, 'due')).length,
      weak: scoped(queryReview(data.value, 'weak')).length,
      favorite: scoped(favoriteRows.value).length,
      mastered: scoped(queryReview(data.value, 'mastered')).length,
      suspended: scoped(queryReview(data.value, 'suspended')).length,
    }))

    const weakTabLabel = computed(() => `薄弱 ${counts.value.weak}`)
    const favoriteTabLabel = computed(() => `收藏 ${counts.value.favorite}`)
    const currentPaperName = computed(() => examPaperName.value || '最近开考')
    const examPaperName = ref(webState.getItem('qbank-last-exam-name') || '')

    /**
     * 服务端模式优先拉复习事件（跨端权威）；服务端还没有事件时，
     * 退回从记录补建，兼容 Task 10 之前交的卷与局域网模式。
     */
    const syncAll = async (force: boolean) => {
      if (syncing.value) return
      syncing.value = true
      syncError.value = ''
      try {
        let usedServer = false
        if (serverMode()) {
          const remote = await syncReviewFromServer()
          usedServer = remote.usedServer
          if (remote.failed) syncError.value = '部分复习事件同步失败，可稍后点「刷新」重试。'
        }
        if (!usedServer) {
          const list = await api.records()
          const result = await syncReviewFromRecords(list.records, (id) => api.record(id), { force })
          if (result.failed) syncError.value = `${result.failed} 条记录读取失败，可稍后点「刷新」重试。`
        }
      } catch (e) {
        syncError.value = e instanceof Error ? e.message : '读取复习数据失败'
      } finally {
        syncing.value = false
        reload()
      }
    }

    const boot = async () => {
      loading.value = true
      try {
        await syncAll(false)
      } finally {
        loading.value = false
        reload()
      }
    }
    void boot()

    /** 当前组里能找到的题：复习列表只对能开考的题生效，找不到的明确提示。 */
    const findQuestion = (gid: string): Question | null => {
      for (const sheet of state.paper?.sheets ?? []) {
        for (const q of sheet.questions) {
          const own = q.serverGid || (q.id ? `local:${q.id}` : '')
          if (own === gid) return q
        }
      }
      return null
    }

    const presetOf = (): SessionPreset => {
      if (activeView.value === 'due') return 'review_due'
      if (activeView.value === 'favorite') return 'favorite_redo'
      return 'wrong_redo'
    }

    const startReview = async (gids: string[]) => {
      if (syncing.value) return
      syncing.value = true
      try {
        const sheets = await loadQuestionSheetsForGids(gids)
        const { questions, missing } = collectReviewQuestions(gids, sheets)
        if (!questions.length) {
          toast('没有找到可练习的题目；可能已删除或禁用', 'err')
          return
        }
        if (missing) toast(`${missing} 道题已删除或禁用，已跳过`, 'ok')
        startExam(questions, `${labelOf(activeView.value)} · ${questions.length} 题`, {
          preset: presetOf(),
          wrongOnly: activeView.value === 'weak',
        })
      } catch (e) {
        toast(e instanceof Error ? e.message : '读取题目失败', 'err')
      } finally {
        syncing.value = false
      }
    }

    const labelOf = (v: ReviewView): string => {
      if (v === 'weak') return '薄弱'
      if (mode.value === 'wrong') return wrongFilter.value === 'mastered' ? '已掌握错题' : '错题本'
      if (mode.value === 'favorite') return '收藏夹'
      return VIEWS.find((x) => x.key === v)?.label ?? '复习'
    }

    const metaOf = (gid: string): string => {
      const meta = data.value.metas[gid]
      if (!meta) return ''
      return [meta.paperName, meta.knowledge].filter(Boolean).join(' · ')
    }

    const stemOf = (gid: string): string => {
      const meta = data.value.metas[gid]
      if (meta?.stem) return meta.stem
      const q = findQuestion(gid)
      return q?.stem?.slice(0, 180) ?? '（题目不在当前组）'
    }

    /** 设置里的收藏列表：按题干与来源做简单过滤，空关键字显示全部。 */
    const favoriteMatches = computed<ReviewState[]>(() => {
      const q = favQuery.value.trim().toLowerCase()
      if (!q) return favoriteRows.value
      return favoriteRows.value.filter((row) =>
        `${stemOf(row.questionGid)} ${metaOf(row.questionGid)}`.toLowerCase().includes(q),
      )
    })

    const dueHint = (row: ReviewState): string => {
      if (view.value === 'due') {
        const days = nextDueDays(row.dueAt)
        return row.dueAt ? `已到期 · 原计划 ${formatTime(row.dueAt)}` : ''
      }
      if (view.value === 'suspended') return '已暂停复习'
      if (view.value === 'mastered') return '已掌握'
      if (view.value === 'favorite') return row.lastOutcome ? `最近结果：${outcomeLabel(row.lastOutcome)}` : '收藏'
      return row.lastOutcome ? `最近结果：${outcomeLabel(row.lastOutcome)}` : ''
    }

    const outcomeLabel = (outcome: string): string => {
      if (outcome === 'correct') return '答对'
      if (outcome === 'partial') return '部分正确'
      if (outcome === 'wrong') return '答错'
      return outcome
    }

    const toggleSuspend = (row: ReviewState) => {
      const restart = view.value === 'mastered'
      const action = view.value === 'suspended' || restart ? 'resume' : 'suspend'
      const stamp = Date.now()
      const random = Math.random().toString(36).slice(2)
      const resumed = appendManualAction(row.questionGid, action, `web:${stamp}:${random}:resume`)
      // 已掌握的题只 resume 仍会保留 box 5 / dueAt 0；再标记模糊，
      // 才会回到 box 0 并从明天重新排期。暂停题恢复时不能重置原进度。
      const restarted = !restart || appendManualAction(
        row.questionGid, 'manual_fuzzy', `web:${stamp}:${random}:fuzzy`,
      )
      if (resumed && restarted) {
        toast(restart ? '已重新加入复习，明天到期' : action === 'suspend' ? '已暂停这道题的复习' : '已恢复复习', 'ok')
        reload()
      } else {
        toast('这道题还没有复习记录，无法更改复习状态', 'err')
      }
    }

    const removeFavorite = (row: ReviewState) => {
      if (setFavoriteByGid(row.questionGid, false)) {
        toast('已取消收藏', 'ok')
        reload()
      }
    }

    const clearAllFavorites = async () => {
      const total = favoriteRows.value.length
      if (!total) return
      const ok = await askConfirm('清空收藏', `确定清空全部 ${total} 道收藏题？`, '清空全部')
      if (!ok) return
      const removed = clearFavorites()
      toast(removed ? `已清空 ${removed} 道收藏` : '没有可清空的收藏', 'ok')
      favQuery.value = ''
      reload()
    }

    const clearLocalData = async () => {
      const ok = await askConfirm(
        '清空本机复习数据',
        '只清空这台浏览器缓存的复习事件与收藏。服务端已有复习事件时，下次打开会重新拉取。',
        '清空',
      )
      if (!ok) return
      clearReviewStorage()
      data.value = loadReviewData()
      favQuery.value = ''
      toast('已清空本机复习数据', 'ok')
      reload()
    }

    const togglePartial = () => {
      setIncludePartialWrong(!reviewUi.includePartialWrong)
      reload()
    }

    const onRecordsChanged = () => { void syncAll(false) }
    const onReviewChanged = () => reload()
    window.addEventListener('qbank:records-changed', onRecordsChanged)
    window.addEventListener('qbank:review-changed', onReviewChanged)
    onBeforeUnmount(() => {
      window.removeEventListener('qbank:records-changed', onRecordsChanged)
      window.removeEventListener('qbank:review-changed', onReviewChanged)
    })

    const switchView = (next: ReviewView) => {
      view.value = next
      if (next === 'favorite') mode.value = 'favorite'
      else if (next === 'weak' || next === 'mastered') {
        mode.value = 'wrong'
        wrongFilter.value = next === 'mastered' ? 'mastered' : 'open'
      } else {
        mode.value = 'schedule'
      }
    }

    const masterRow = (row: ReviewState, mastered: boolean) => {
      const stamp = Date.now()
      const nonce = Math.random().toString(36).slice(2)
      const action = mastered ? 'master' : 'restore'
      const ok = appendManualAction(
        row.questionGid,
        action,
        `web:${stamp}:${nonce}:${action}`,
        row.recordGid,
      )
      if (!ok) {
        toast('状态没有变化，请刷新后重试', 'err')
        return
      }
      toast(mastered ? '已斩题；题目、记录和收藏仍保留，可在「已掌握」恢复' : '已恢复到错题练习', 'ok')
      reload()
    }

    watch(() => reviewUi.requestedView, (requested) => {
      if (!requested) return
      view.value = requested
      if (requested === 'favorite') mode.value = 'favorite'
      else if (requested === 'weak' || requested === 'mastered') {
        mode.value = 'wrong'
        wrongFilter.value = requested === 'mastered' ? 'mastered' : 'open'
      } else {
        mode.value = 'schedule'
      }
      reviewUi.requestedView = ''
    })

    return () => (
      <div class="ppane review-pane">
        <div class="pv-head">
          <span class="pv-head-t">复习中心</span>
          <div class="pv-head-ops">
            {syncing.value ? <span class="pv-head-n">同步记录…</span> : null}
            <button
              class={['icon-btn review-gear', settingsOpen.value && 'on']}
              title="复习设置：管理收藏题与复习偏好"
              aria-label="复习设置"
              aria-expanded={settingsOpen.value ? 'true' : 'false'}
              onClick={() => { settingsOpen.value = !settingsOpen.value }}
            >
              <GearIcon />
            </button>
            <button class="link-btn" onClick={() => void syncAll(true)} disabled={syncing.value}>
              刷新
            </button>
          </div>
        </div>
        <div class="review-hint">按固定阶梯安排到期题；未作答、待评和背题不会进入复习。</div>

        {settingsOpen.value
          ? (
            <section class="review-settings" aria-label="复习设置">
              <div class="rs-head">
                <span class="rs-head-t">复习设置</span>
                <button class="icon-btn rs-close" title="收起设置" onClick={() => { settingsOpen.value = false }}>×</button>
              </div>

              <div class="rs-block">
                <div class="rs-title">
                  收藏题管理
                  <span class="rs-count">{favoriteRows.value.length}</span>
                </div>
                <input
                  class="field rs-search"
                  value={favQuery.value}
                  spellcheck={false}
                  placeholder="搜索收藏题干 / 来源…"
                  onInput={(e) => { favQuery.value = (e.target as HTMLInputElement).value }}
                />
                {favoriteMatches.value.length
                  ? (
                    <div class="rs-favs">
                      {favoriteMatches.value.map((row) => (
                        <div class="rs-fav" key={row.questionGid}>
                          <div class="rs-fav-main">
                            <span class="rs-fav-stem">{stemOf(row.questionGid)}</span>
                            <span class="rs-fav-meta">{metaOf(row.questionGid) || '收藏'}</span>
                          </div>
                          <button class="link-btn rs-fav-act" onClick={() => removeFavorite(row)}>
                            取消收藏
                          </button>
                        </div>
                      ))}
                    </div>
                  )
                  : (
                    <div class="rs-empty">
                      {favoriteRows.value.length ? '没有匹配的收藏题。' : VIEW_HINT.favorite}
                    </div>
                  )}
                {favoriteRows.value.length
                  ? (
                    <button class="ghost rs-clear" onClick={() => void clearAllFavorites()}>
                      清空全部收藏
                    </button>
                  )
                  : null}
              </div>

              <div class="rs-block">
                <div class="rs-title">复习偏好</div>
                <button
                  class={['rs-row', reviewUi.includePartialWrong && 'on']}
                  role="switch"
                  aria-checked={reviewUi.includePartialWrong ? 'true' : 'false'}
                  onClick={togglePartial}
                >
                  <span class="rs-row-text">
                    薄弱题包含部分正确
                    <span class="rs-row-sub">关闭后只把答错的题算作薄弱题</span>
                  </span>
                  <span class="rs-switch" aria-hidden="true"></span>
                </button>
              </div>

              <div class="rs-block">
                <div class="rs-title">数据</div>
                <div class="rs-actions">
                  <button class="ghost sm" disabled={syncing.value} onClick={() => void syncAll(true)}>
                    立即同步
                  </button>
                  <button class="ghost sm" onClick={() => void clearLocalData()}>
                    清空本机复习数据
                  </button>
                </div>
                <div class="rs-hint">清空只影响这台浏览器；服务端有事件时会重新拉取。</div>
              </div>
            </section>
          )
          : null}

        <div class="seg review-tabs" aria-label="学习功能">
          {VIEWS.map((item) => (
            <button
              key={item.key}
              class={['seg-btn', view.value === item.key && 'on']}
              onClick={() => switchView(item.key)}
            >
              {item.key === 'weak' ? weakTabLabel.value
                : item.key === 'favorite' ? favoriteTabLabel.value
                  : `${item.label} ${counts.value[item.key]}`}
            </button>
          ))}
        </div>

        <div class="review-scope-row">
          <div class="seg review-scope" aria-label="题目范围">
            <button class={['seg-btn', scope.value === 'all' && 'on']} onClick={() => { scope.value = 'all' }}>
              全部题库
            </button>
            <button class={['seg-btn', scope.value === 'paper' && 'on']} onClick={() => { scope.value = 'paper' }}>
              {examPaperName.value ? `当前试卷：${currentPaperName.value}` : '当前试卷'}
            </button>
          </div>
          {mode.value === 'wrong'
            ? (
              <div class="seg review-wrong-filter" aria-label="错题状态">
                <button class={['seg-btn', wrongFilter.value === 'open' && 'on']}
                  onClick={() => switchView('weak')}>
                  未掌握 {counts.value.weak}
                </button>
                <button class={['seg-btn', wrongFilter.value === 'mastered' && 'on']}
                  onClick={() => switchView('mastered')}>
                  已掌握 {counts.value.mastered}
                </button>
              </div>
            )
            : null}
        </div>

        {activeView.value === 'due' || activeView.value === 'weak' || activeView.value === 'favorite'
          ? (
            <button
              class="primary review-start"
              disabled={!rows.value.length}
              onClick={() => startReview(rows.value.map((r) => r.questionGid))}
            >
              {activeView.value === 'favorite' ? '整组重练' : `开始${labelOf(activeView.value)}`}（{rows.value.length} 题）
            </button>
          )
          : null}

        {syncError.value ? <div class="pv-empty">{syncError.value}</div> : null}
        {loading.value ? <div class="pv-empty">读取复习数据…</div> : null}

        {!loading.value && !rows.value.length
          ? <div class="pv-empty">{VIEW_HINT[view.value]}</div>
          : null}

        <div class="review-list">
          {rows.value.map((row, index) => (
            <div class="review-row" key={row.questionGid}>
              <button class="review-row-main" onClick={() => startReview([row.questionGid])}>
                <span class="review-stem">{index + 1}. {stemOf(row.questionGid)}</span>
                <span class="review-meta">
                  {[dueHint(row), metaOf(row.questionGid)].filter(Boolean).join(' · ')}
                </span>
              </button>
              {activeView.value === 'favorite'
                ? (
                  <button class="link-btn review-act" onClick={() => removeFavorite(row)}>
                    取消收藏
                  </button>
                )
                : activeView.value === 'weak'
                  ? (
                    <span class="review-row-actions">
                      <button class="link-btn review-act" onClick={() => masterRow(row, true)}>斩题</button>
                      <button class="link-btn review-act" onClick={() => toggleSuspend(row)}>
                        {row.status === 'suspended' ? '恢复复习' : '不再复习'}
                      </button>
                    </span>
                  )
                  : activeView.value === 'mastered' && mode.value === 'wrong'
                    ? (
                    <span class="review-row-actions">
                      <button class="link-btn review-act" onClick={() => masterRow(row, false)}>恢复练习</button>
                      <button class="link-btn review-act" onClick={() => toggleSuspend(row)}>重新加入复习</button>
                    </span>
                  )
                  : (
                    <button class="link-btn review-act" onClick={() => toggleSuspend(row)}>
                      {activeView.value === 'suspended' ? '恢复复习' : '不再复习'}
                    </button>
                  )}
            </div>
          ))}
        </div>
      </div>
    )
  },
})
