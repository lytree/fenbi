import { computed, defineComponent, onBeforeUnmount, onMounted, ref } from 'vue'
import { api, serverMode } from '../api'
import { currentSheet, state, toast } from '../store'
import { startExam } from '../exam'
import type { SessionPreset } from '../session'
import type { Question } from '../types'
import { formatTime } from '../util'
import {
  appendManualAction, collectReviewQuestions, favoriteQuestionGids, loadReviewData, nextDueDays,
  projectReviewStates, queryReview, refreshReviewUi, reviewUi, setFavoriteByGid,
  setIncludePartialWrong, syncReviewFromRecords, syncReviewFromServer,
  type ReviewData, type ReviewState, type ReviewView,
} from '../review'

/**
 * 右栏「复习」页：到期 / 薄弱 / 收藏 / 已掌握 / 不再复习。
 *
 * 只展示本地投影的数量与事实，不发送通知、不做每日任务或打卡。
 * Web 的事件来源有两路：Web 交卷时直接写；打开本页时从服务端记录补建（同一份事件口径）。
 * 开考时把当前列表固化成一份会话，之后的新结果不会增减当次题集。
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

export default defineComponent({
  name: 'ReviewPane',
  setup() {
    const view = ref<ReviewView>('due')
    const data = ref<ReviewData>(loadReviewData())
    const loading = ref(false)
    const syncing = ref(false)
    const syncError = ref('')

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
      const action = view.value === 'suspended' ? 'resume' : 'suspend'
      if (appendManualAction(row.questionGid, action, `web:${Date.now()}:${Math.random()}`)) {
        toast(action === 'suspend' ? '已暂停这道题的复习' : '已恢复复习', 'ok')
        reload()
      } else {
        toast('这道题还没有复习记录，无法暂停', 'err')
      }
    }

    const removeFavorite = (row: ReviewState) => {
      if (setFavoriteByGid(row.questionGid, false)) {
        toast('已取消收藏', 'ok')
        reload()
      }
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
            <button class="link-btn" onClick={() => void syncAll(true)} disabled={syncing.value}>
              刷新
            </button>
          </div>
        </div>
        <div class="review-hint">按固定阶梯安排到期题；未作答、待评和背题不会进入复习。</div>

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

        {view.value === 'weak'
          ? (
            <button
              class="review-toggle"
              onClick={() => {
                setIncludePartialWrong(!reviewUi.includePartialWrong)
                reload()
              }}
            >
              包含部分正确：{reviewUi.includePartialWrong ? '开' : '关'}
            </button>
          )
          : null}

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
              : view.value === 'mastered'
              ? null
              : (
                <button class="link-btn review-act" onClick={() => toggleSuspend(row)}>
                  {view.value === 'suspended' ? '恢复复习' : '不再复习'}
                </button>
              )}
          </div>
        ))}
      </div>
    )
  },
})
