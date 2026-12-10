import { computed, defineComponent, nextTick, onMounted, onUnmounted, ref, watch } from 'vue'
import type { PropType } from 'vue'
import type { Question } from '../types'
import type { SessionPreset } from '../session'
import type { LearningRecordSummary } from '../learning-api'
import type { ReviewState } from '../review'
import { learningApi } from '../learning-api'
import { serverMode } from '../api'
import { loadQuestionSheetsForGids, toast } from '../paper-store'
import {
  appendManualAction, collectReviewQuestions, loadReviewData, queryReview,
  refreshReviewUi, syncReviewFromServer,
} from '../review'
import { downloadAttemptPackage } from '../attempt-package'
import { formatDuration } from '../learning-model'
import {
  computeLearningStats, filterRecordSummaries, formatPercent, paginate, recordPaperNames,
} from '../learning-stats'
import { openLearningStudy, type StudyTab } from '../learning-shell'

const PAGE_SIZE = 10

/**
 * 学习中心：今日概览、继续上次、成绩与复习。
 *
 * 统计只从 `learningApi.records()` 与现有复习投影计算；服务端没有删除记录端点时，
 * 删除入口通过 `onDeleteRecord` 适配函数接入，不伪造成功。离线包与 outbox 也只预留
 * `pendingSync / onRetrySync`，不 import 尚未稳定的离线模块。
 */
export default defineComponent({
  name: 'LearningStudy',
  props: {
    initialTab: { type: String as PropType<StudyTab>, default: 'overview' },
    onStart: {
      type: Function as PropType<(questions: Question[], title: string, options: {
        preset?: SessionPreset
        wrongOnly?: boolean
        scope?: string
      }) => void>,
      required: true,
    },
    onOpenRecord: { type: Function as PropType<(gid: string, position?: number) => void>, required: true },
    onOpenLibrary: { type: Function as PropType<(tab: 'records' | 'wrong' | 'favorites' | 'mastered') => void>, required: true },
    onDeleteRecord: { type: Function as PropType<(gid: string) => Promise<void> | void>, default: undefined },
    offlineLabel: { type: String, default: '' },
    pendingSync: { type: Number, default: 0 },
    onRetrySync: { type: Function as PropType<() => void>, default: undefined },
  },
  setup(props) {
    const tab = ref<StudyTab>(props.initialTab)
    const records = ref<LearningRecordSummary[]>([])
    const loading = ref(false)
    const error = ref('')
    const syncing = ref(false)
    const reviewSyncError = ref('')
    const reviewLoaded = ref(false)
    const reviewVersion = ref(0)
    const starting = ref(false)
    const exportingGid = ref('')
    const actionNote = ref('')
    const confirmDelete = ref<LearningRecordSummary | null>(null)
    const confirmHeading = ref<HTMLElement | null>(null)
    const deleting = ref(false)
    const page = ref(1)
    const search = ref('')
    const paperFilter = ref('all')
    const timeFilter = ref<'all' | '7d' | '30d'>('all')
    const pendingOnly = ref(false)
    const lastExam = ref(readLastExam())

    const stats = computed(() => {
      void reviewVersion.value
      return computeLearningStats(records.value, loadReviewData(), Date.now())
    })
    const dueRows = computed<ReviewState[]>(() => {
      void reviewVersion.value
      return queryReview(loadReviewData(), 'due')
    })
    const weakRows = computed<ReviewState[]>(() => {
      void reviewVersion.value
      return queryReview(loadReviewData(), 'weak')
    })
    const pendingRecords = computed(() => records.value
      .filter((r) => r.status === 'done' && (r.gradingStatus === 'pending_review' || r.pendingReview > 0 || r.pendingAnswer > 0))
      .sort((a, b) => (b.submittedAt || b.startedAt) - (a.submittedAt || a.startedAt)))
    const paperNames = computed(() => recordPaperNames(records.value))

    const filteredRecords = computed(() => filterRecordSummaries(records.value, {
      search: search.value,
      paper: paperFilter.value,
      time: timeFilter.value,
      pendingOnly: pendingOnly.value,
    }))
    const pagedRecords = computed(() => paginate(filteredRecords.value, page.value, PAGE_SIZE))

    watch([search, paperFilter, timeFilter, pendingOnly], () => { page.value = 1 })
    watch(confirmDelete, (value) => {
      if (value) void nextTick(() => confirmHeading.value?.focus())
    })

    const loadRecords = async () => {
      loading.value = true
      error.value = ''
      try {
        const rows = await learningApi.records()
        records.value = [...rows].sort((a, b) => (b.submittedAt || b.startedAt) - (a.submittedAt || a.startedAt))
      } catch (e) {
        error.value = e instanceof Error ? e.message : '读取学习记录失败'
      } finally {
        loading.value = false
      }
    }

    const syncReview = async () => {
      if (reviewLoaded.value || syncing.value) return
      syncing.value = true
      reviewSyncError.value = ''
      try {
        if (serverMode()) {
          const result = await syncReviewFromServer()
          if (result.failed) reviewSyncError.value = '复习事件暂未完全同步，当前先显示本机缓存；稍后可重试。'
        }
        reviewLoaded.value = true
        reviewVersion.value += 1
      } catch (e) {
        reviewSyncError.value = e instanceof Error ? e.message : '同步复习状态失败'
      } finally {
        syncing.value = false
      }
    }

    watch(() => props.initialTab, (value) => {
      tab.value = value
      if (value !== 'records') void syncReview()
    })

    const switchTab = (next: StudyTab) => {
      if (tab.value === next) return
      tab.value = next
      page.value = 1
      if (next !== 'records') void syncReview()
      openLearningStudy(next)
    }

    const startRows = async (gids: string[], title: string, preset: SessionPreset, singleGid?: string) => {
      if (starting.value || !gids.length) return
      starting.value = true
      try {
        const sheets = await loadQuestionSheetsForGids(gids)
        const collected = collectReviewQuestions(gids, sheets)
        if (!collected.questions.length) {
          toast('没有找到可练习的题目；题目可能已删除、禁用或属于其他未同步题库', 'err')
          return
        }
        if (collected.missing) toast(`${collected.missing} 道题已删除或禁用，已跳过`, 'ok')
        props.onStart(collected.questions, `${title} · ${collected.questions.length} 题`, {
          preset,
          wrongOnly: preset === 'wrong_redo',
          scope: singleGid,
        })
      } catch (e) {
        toast(e instanceof Error ? e.message : '读取题目失败', 'err')
      } finally {
        starting.value = false
      }
    }

    const continueLast = async () => {
      const gids = lastExam.value.gids
      if (!gids.length) return
      await startRows(gids, `${lastExam.value.name || '上次练习'} · 继续`, 'paper_practice')
    }

    const master = (gid: string, value: boolean, recordGid?: string) => {
      const nonce = Math.random().toString(36).slice(2)
      const ok = appendManualAction(gid, value ? 'master' : 'restore', `web:${Date.now()}:${nonce}`, recordGid)
      if (ok) {
        reviewVersion.value += 1
        actionNote.value = value ? '已标记掌握；历史记录仍保留' : '已恢复到待复习'
      } else {
        actionNote.value = '这道题还没有复习事件，请先完成一次有效作答'
      }
    }

    const exportRecord = async (record: LearningRecordSummary) => {
      if (exportingGid.value) return
      exportingGid.value = record.gid
      actionNote.value = ''
      try {
        const detail = await learningApi.record(record.gid)
        downloadAttemptPackage({
          ...detail,
          sessionMode: detail.mode,
          answers: detail.answers.map((a) => ({
            questionGid: a.gid,
            position: a.position,
            userAnswer: a.userAnswer,
            answerStateJson: a.answerState,
            snapshotFingerprint: a.snapshotFingerprint || a.contentFingerprint,
          })),
        })
        actionNote.value = '已导出结构化作答包'
      } catch (e) {
        actionNote.value = e instanceof Error ? e.message : '导出失败'
      } finally {
        exportingGid.value = ''
      }
    }

    const deleteRecord = async () => {
      const record = confirmDelete.value
      if (!record || deleting.value) return
      if (!props.onDeleteRecord) {
        actionNote.value = '记录删除接口尚未接入；本机只移除了列表项不会同步服务端，已取消操作。'
        confirmDelete.value = null
        return
      }
      deleting.value = true
      try {
        await props.onDeleteRecord(record.gid)
        records.value = records.value.filter((r) => r.gid !== record.gid)
        actionNote.value = '记录已删除'
      } catch (e) {
        actionNote.value = e instanceof Error ? e.message : '删除记录失败'
      } finally {
        deleting.value = false
        confirmDelete.value = null
      }
    }

    const recordStatus = (record: LearningRecordSummary) => {
      if (record.gradingStatus === 'pending_review' || record.pendingReview > 0) return '待人工评分'
      if (record.gradingStatus === 'complete') return '成绩已确认'
      return record.status === 'ongoing' ? '进行中' : record.gradingStatus || '已交卷'
    }

    const onReviewChanged = () => { reviewVersion.value += 1 }
    const onRecordsChanged = () => { void loadRecords() }
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && confirmDelete.value) {
        event.preventDefault()
        confirmDelete.value = null
      }
    }

    onMounted(() => {
      refreshReviewUi()
      void loadRecords()
      if (tab.value !== 'records') void syncReview()
      window.addEventListener('qbank:review-changed', onReviewChanged)
      window.addEventListener('qbank:records-changed', onRecordsChanged)
      window.addEventListener('keydown', onKey)
    })
    onUnmounted(() => {
      window.removeEventListener('qbank:review-changed', onReviewChanged)
      window.removeEventListener('qbank:records-changed', onRecordsChanged)
      window.removeEventListener('keydown', onKey)
    })

    const StatCard = ({ label, value, hint, accent }: {
      label: string; value: string; hint?: string; accent?: boolean
    }) => (
      <article class={['ls-stat', accent && 'is-accent']}>
        <span>{label}</span>
        <b>{value}</b>
        {hint ? <small>{hint}</small> : null}
      </article>
    )

    const QuickCard = ({ label, value, hint, onClick }: {
      label: string; value: number; hint: string; onClick: () => void
    }) => (
      <button class="ls-quick" onClick={onClick} aria-label={`${label} ${value}，${hint}`}>
        <span>{label}</span>
        <b>{value}</b>
        <small>{hint}</small>
      </button>
    )

    return () => {
      const s = stats.value
      const last = lastExam.value
      return (
        <div class="learning-study">
          <header class="ls-head">
            <div>
              <h1>学习中心</h1>
              <p aria-live="polite">
                累计 {s.doneSessions} 场 · {s.answeredTotal} 题
                {s.pendingRecords ? ` · ${s.pendingRecords} 份待评` : ''}
              </p>
            </div>
            <div class="ls-sync">
              {props.offlineLabel ? <span class="ls-offline">{props.offlineLabel}</span> : null}
              {props.pendingSync > 0
                ? <button class="ghost sm" onClick={props.onRetrySync}>待同步 {props.pendingSync}</button>
                : null}
              <button class="ghost sm" disabled={syncing.value || loading.value}
                onClick={() => { reviewLoaded.value = false; void loadRecords(); void syncReview() }}>
                {syncing.value || loading.value ? '同步中…' : '刷新'}
              </button>
            </div>
          </header>

          <nav class="ls-tabs" role="tablist" aria-label="学习中心栏目">
            {([['overview', '概览'], ['records', '成绩'], ['review', '复习']] as [StudyTab, string][]).map(([key, label]) => (
              <button key={key} role="tab" aria-selected={tab.value === key}
                class={tab.value === key ? 'on' : ''} onClick={() => switchTab(key)}>{label}</button>
            ))}
          </nav>

          {reviewSyncError.value ? <div class="la-connection-warning" role="status">{reviewSyncError.value}</div> : null}
          {actionNote.value ? <div class="ls-note" role="status">{actionNote.value}</div> : null}

          {tab.value === 'overview' ? (
            <section class="ls-overview" aria-label="今日概览">
              <div class="ls-stat-grid">
                <StatCard label="今日已练" value={String(s.todayAnswered)} hint="题" accent />
                <StatCard label="今日正确率" value={formatPercent(s.todayAccuracy)}
                  hint={s.todayGraded ? `${s.todayCorrect} / ${s.todayGraded} 道已判分` : '暂无已判分题'} />
                <StatCard label="连续学习" value={`${s.streakDays} 天`} hint="今天或昨天有记录才算连着" />
              </div>

              {last.gids.length ? (
                <article class="ls-continue">
                  <div>
                    <span class="ls-kicker">继续上次</span>
                    <h2>{last.name || '上次练习'}</h2>
                    <p>{last.gids.length} 道题 · 按上次题目重新进入；同一试卷会恢复本机草稿</p>
                  </div>
                  <button class="primary" disabled={starting.value} onClick={() => void continueLast()}>
                    <span hidden={starting.value}>继续学习</span>
                    <span hidden={!starting.value}>正在准备…</span>
                  </button>
                </article>
              ) : (
                <div class="learning-empty small">
                  <p>还没有“上次练习”。从练习页开始一份试卷后会出现在这里。</p>
                </div>
              )}

              <div class="ls-quick-grid">
                <QuickCard label="待复习" value={s.due} hint="到期题目" onClick={() => switchTab('review')} />
                <QuickCard label="错题" value={s.wrong} hint="未掌握" onClick={() => props.onOpenLibrary('wrong')} />
                <QuickCard label="收藏" value={s.favorites} hint="题卡" onClick={() => props.onOpenLibrary('favorites')} />
                <QuickCard label="待评" value={s.pendingRecords} hint="份记录" onClick={() => props.onOpenLibrary('records')} />
                <QuickCard label="已掌握" value={queryReview(loadReviewData(), 'mastered').length} hint="题卡"
                  onClick={() => props.onOpenLibrary('mastered')} />
              </div>
            </section>
          ) : null}

          {tab.value === 'records' ? (
            <section class="ls-records" aria-label="成绩记录">
              <div class="ls-filters">
                <input type="search" value={search.value} placeholder="搜索成绩或试卷" aria-label="搜索成绩记录"
                  onInput={(e) => { search.value = (e.target as HTMLInputElement).value }} />
                <select value={paperFilter.value} aria-label="按试卷筛选成绩"
                  onChange={(e) => { paperFilter.value = (e.target as HTMLSelectElement).value }}>
                  <option value="all">全部试卷</option>
                  {paperNames.value.map((name) => <option value={name}>{name}</option>)}
                </select>
                <select value={timeFilter.value} aria-label="按时间筛选成绩"
                  onChange={(e) => { timeFilter.value = (e.target as HTMLSelectElement).value as typeof timeFilter.value }}>
                  <option value="all">全部时间</option>
                  <option value="7d">近 7 天</option>
                  <option value="30d">近 30 天</option>
                </select>
                <label class="ls-check"><input type="checkbox" checked={pendingOnly.value}
                  onChange={(e) => { pendingOnly.value = (e.target as HTMLInputElement).checked }} />只看待评</label>
              </div>

              {error.value ? <div class="learning-empty" role="alert">{error.value}
                <button class="primary" onClick={() => void loadRecords()}>重试</button></div> : null}
              {!loading.value && !error.value && !filteredRecords.value.length ? (
                <div class="learning-empty">还没有符合条件的成绩记录。完成一次练习或考试后会出现在这里。</div>
              ) : null}

              <div class="ls-record-list">
                {pagedRecords.value.items.map((record) => (
                  <article class="ls-record" key={record.gid}>
                    <button class="ls-record-main" onClick={() => props.onOpenRecord(record.gid)}>
                      <span class="ls-record-title">{record.name || record.paperName}</span>
                      <small>{record.paperName} · {new Date(record.submittedAt || record.startedAt).toLocaleString()}
                        {record.durationSec ? ` · ${formatDuration(record.durationSec)}` : ''}</small>
                    </button>
                    <span class="ls-record-score"><b>{record.score}</b> / {record.fullScore}</span>
                    <span class="ls-record-stats">{record.correct} 对 · {record.partial} 部分 · {record.answered}/{record.total} 已答</span>
                    <span class={['ls-record-status', (record.gradingStatus === 'pending_review' || record.pendingReview > 0) && 'is-pending']}>
                      {recordStatus(record)}
                    </span>
                    <div class="ls-record-actions">
                      <button class="ghost sm" disabled={exportingGid.value === record.gid}
                        onClick={() => void exportRecord(record)}>
                        {exportingGid.value === record.gid ? '导出中…' : '导出'}
                      </button>
                      <button class="ghost sm danger" onClick={() => { confirmDelete.value = record }}>
                        删除
                      </button>
                    </div>
                  </article>
                ))}
              </div>

              {filteredRecords.value.length ? (
                <nav class="ls-pager" aria-label="成绩分页">
                  <button class="ghost sm" disabled={pagedRecords.value.page <= 1}
                    onClick={() => { page.value = Math.max(1, pagedRecords.value.page - 1) }}>‹ 上一页</button>
                  <span aria-live="polite">第 {pagedRecords.value.page} / {pagedRecords.value.pageCount} 页 · 共 {pagedRecords.value.total} 条</span>
                  <button class="ghost sm" disabled={pagedRecords.value.page >= pagedRecords.value.pageCount}
                    onClick={() => { page.value = Math.min(pagedRecords.value.pageCount, pagedRecords.value.page + 1) }}>下一页 ›</button>
                </nav>
              ) : null}

              {confirmDelete.value ? (
                <div class="ls-confirm" role="alertdialog" aria-modal="true" aria-labelledby="ls-delete-title">
                  <h2 id="ls-delete-title" ref={confirmHeading} tabindex={-1}>删除这条成绩记录？</h2>
                  <p>删除会同步到服务端并写入 tombstone；未同步记录需先确认。此操作不会删除题目和收藏。</p>
                  <div>
                    <button class="ghost" disabled={deleting.value} onClick={() => { confirmDelete.value = null }}>取消</button>
                    <button class="primary danger" disabled={deleting.value} onClick={() => void deleteRecord()}>
                      {deleting.value ? '删除中…' : '确认删除'}
                    </button>
                  </div>
                </div>
              ) : null}
            </section>
          ) : null}

          {tab.value === 'review' ? (
            <section class="ls-review" aria-label="复习">
              <header class="ls-review-head">
                <div>
                  <h2>复习</h2>
                  <p>{s.due} 道到期 · {s.wrong} 道错题/部分分 · 待评主观题不会提前计错</p>
                </div>
                <div class="ls-review-actions">
                  <button class="primary" disabled={starting.value || !dueRows.value.length}
                    onClick={() => void startRows(dueRows.value.map((r) => r.questionGid), '到期复习', 'review_due')}>
                    <span hidden={starting.value}>{`开始到期复习（${dueRows.value.length}）`}</span>
                    <span hidden={!starting.value}>读取题目…</span>
                  </button>
                  <button class="ghost" disabled={starting.value || !weakRows.value.length}
                    onClick={() => void startRows(weakRows.value.map((r) => r.questionGid), '错题重练', 'wrong_redo')}>
                    错题重练（{weakRows.value.length}）
                  </button>
                </div>
              </header>

              <div class="ls-review-grid">
                <section class="ls-review-col">
                  <h3>到期复习 <span>{dueRows.value.length}</span></h3>
                  {!dueRows.value.length ? <p class="ls-empty-inline">今天没有到期题目。</p> : null}
                  {dueRows.value.map((row) => (
                    <article class="ls-review-card" key={`due:${row.questionGid}`}>
                      <div>
                        <b>{metaStem(row, recordMeta(row))}</b>
                        <small>{row.lastOutcome === 'partial' ? '部分分' : '错题'} · 到期 {new Date(row.dueAt).toLocaleDateString()}</small>
                      </div>
                      <div class="ls-review-card-actions">
                        <button class="ghost sm" onClick={() => void startRows([row.questionGid], '到期复习', 'review_due', row.questionGid)}>重做</button>
                        {row.recordGid && !row.recordGid.startsWith('rec:') && row.recordGid !== 'manual'
                          ? <button class="ghost sm" onClick={() => props.onOpenRecord(row.recordGid)}>查看报告</button>
                          : null}
                      </div>
                    </article>
                  ))}
                </section>

                <section class="ls-review-col">
                  <h3>错题 / 部分分 <span>{weakRows.value.length}</span></h3>
                  {!weakRows.value.length ? <p class="ls-empty-inline">当前没有未掌握的错题。</p> : null}
                  {weakRows.value.map((row) => (
                    <article class="ls-review-card" key={`weak:${row.questionGid}`}>
                      <div>
                        <b>{metaStem(row, recordMeta(row))}</b>
                        <small>{row.lastOutcome === 'partial' ? '部分分' : '答错'} · 最近复习 {row.lastReviewedAt ? new Date(row.lastReviewedAt).toLocaleDateString() : '—'}</small>
                      </div>
                      <div class="ls-review-card-actions">
                        <button class="ghost sm" onClick={() => void startRows([row.questionGid], '错题重练', 'wrong_redo', row.questionGid)}>重做</button>
                        <button class="ghost sm" onClick={() => master(row.questionGid, true, row.recordGid)}>已掌握</button>
                      </div>
                    </article>
                  ))}
                </section>
              </div>

              <section class="ls-review-col ls-pending-col">
                <h3>待评记录 <span>{pendingRecords.value.length}</span></h3>
                {!pendingRecords.value.length ? <p class="ls-empty-inline">没有待人工评分的记录。</p> : null}
                {pendingRecords.value.map((record) => (
                  <article class="ls-review-card" key={`pending:${record.gid}`}>
                    <div>
                      <b>{record.name || record.paperName}</b>
                      <small>{record.paperName} · {record.pendingReview} 题待评 · {recordStatus(record)}</small>
                    </div>
                    <div class="ls-review-card-actions">
                      <button class="ghost sm" onClick={() => props.onOpenRecord(record.gid)}>查看报告</button>
                    </div>
                  </article>
                ))}
              </section>
            </section>
          ) : null}
        </div>
      )
    }

    function recordMeta(row: ReviewState): string {
      const data = loadReviewData()
      return data.metas[row.questionGid]?.stem ?? ''
    }

    function metaStem(row: ReviewState, stem: string): string {
      return stem || `题目 ${row.questionGid.slice(0, 12)} · 题干摘要暂未同步`
    }
  },
})

/** 继续上次只依赖上一次开考写入本机的 gid 列表；不伪造服务端会话。 */
function readLastExam(): { name: string; gids: string[] } {
  try {
    const gids = JSON.parse(localStorage.getItem('qbank-last-exam-gids') || '[]')
    const name = localStorage.getItem('qbank-last-exam-name') || ''
    return {
      name,
      gids: Array.isArray(gids) ? gids.filter((gid): gid is string => typeof gid === 'string' && !!gid) : [],
    }
  } catch {
    return { name: '', gids: [] }
  }
}
