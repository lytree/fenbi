import { computed, defineComponent, onBeforeUnmount, onMounted, ref } from 'vue'
import { api, serverMode } from '../api'
import { askConfirm, state, toast } from '../store'
import { startExam } from '../exam'
import type { SessionPreset } from '../session'
import type { Question } from '../types'
import { formatTime } from '../util'
import {
  appendManualAction, clearFavorites, clearReviewStorage, collectReviewQuestions, favoriteQuestionGids,
  loadReviewData, nextDueDays, projectReviewStates, queryReview, refreshReviewUi, reviewUi,
  setFavoriteByGid, setIncludePartialWrong, syncReviewFromRecords, syncReviewFromServer,
  type ReviewData, type ReviewState, type ReviewView,
} from '../review'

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
  mastered: '还没有标记为已掌握的题。',
  suspended: '没有暂停复习的题。',
}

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
    const view = ref<ReviewView>(reviewUi.requestedView || 'due')
    reviewUi.requestedView = ''
    const data = ref<ReviewData>(loadReviewData())
    const loading = ref(false)
    const syncing = ref(false)
    const syncError = ref('')
    const settingsOpen = ref(false)
    const favQuery = ref('')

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

    const rows = computed<ReviewState[]>(() =>
      view.value === 'favorite' ? favoriteRows.value : queryReview(data.value, view.value),
    )

    const counts = computed<Record<ReviewView, number>>(() => ({
      due: queryReview(data.value, 'due').length,
      weak: queryReview(data.value, 'weak').length,
      favorite: favoriteRows.value.length,
      mastered: queryReview(data.value, 'mastered').length,
      suspended: queryReview(data.value, 'suspended').length,
    }))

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
      if (view.value === 'due') return 'review_due'
      if (view.value === 'favorite') return 'favorite_redo'
      return 'wrong_redo'
    }

    const startReview = (gids: string[]) => {
      const { questions, missing } = collectReviewQuestions(gids, state.paper?.sheets ?? [])
      if (!questions.length) {
        toast('这些题不在当前打开的组里：先打开对应题库再复习', 'err')
        return
      }
      if (missing) toast(`${missing} 道题不在当前组，已跳过`, 'ok')
      startExam(questions, `${labelOf(view.value)} · ${questions.length} 题`, {
        preset: presetOf(),
        wrongOnly: view.value === 'weak',
      })
    }

    const labelOf = (v: ReviewView): string => VIEWS.find((x) => x.key === v)?.label ?? '复习'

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
    }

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

        <div class="seg review-tabs">
          {VIEWS.map((item) => (
            <button
              class={['seg-btn', view.value === item.key && 'on']}
              onClick={() => switchView(item.key)}
            >
              {item.label} {counts.value[item.key]}
            </button>
          ))}
        </div>

        {view.value === 'due' || view.value === 'weak' || view.value === 'favorite'
          ? (
            <button
              class="primary review-start"
              disabled={!rows.value.length}
              onClick={() => startReview(rows.value.map((r) => r.questionGid))}
            >
              开始{labelOf(view.value)}（{rows.value.length} 题）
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
              {view.value === 'favorite'
                ? (
                  <button class="link-btn review-act" onClick={() => removeFavorite(row)}>
                    取消收藏
                  </button>
                )
                : (
                  <button class="link-btn review-act" onClick={() => toggleSuspend(row)}>
                    {view.value === 'mastered'
                      ? '重新加入复习'
                      : view.value === 'suspended' ? '恢复复习' : '不再复习'}
                  </button>
                )}
            </div>
          ))}
        </div>
      </div>
    )
  },
})
