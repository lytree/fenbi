import { LearnerIconLabel } from './LearnerIcon'
import PrivateRecordTransferPanel from '../grading/PrivateRecordTransferPanel'
import {completedPrivateRecent} from '../../features/learning/private-answer-recent'
import {webState} from '../../shared/api/web-state'
import { computed, defineComponent, onMounted, onUnmounted, ref, watch } from 'vue'
import type { PropType } from 'vue'
import type { Question } from '../../types'
import type { SessionPreset, SessionOverrides } from '../../features/exam/session'
import type { LearningRecordSummary } from '../../features/learning/learning-api'
import type { ReviewState } from '../../features/learning/review'
import { learningApi } from '../../features/learning/learning-api'
import { serverMode } from '../../shared/api/api'
import { loadQuestionSheetsForGids, toast } from '../../features/editor/paper-store'
import {
  appendManualAction, collectReviewQuestions, loadReviewData, queryReview,
  refreshReviewUi, syncReviewFromServer,
} from '../../features/learning/review'
import { formatPercent, computeLearningStats } from '../../features/learning/learning-stats'
import { openLearningLibrary, openLearningStudy, resolveStudyTab, type StudyTab } from '../../features/learning/learning-shell'
import { reviewTasksEnabled } from '../../shared/core/platform'
import LearningRecordsPanel from './LearningRecordsPanel'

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
    embeddedNavigation: Boolean,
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
      }) => void>,
      required: true,
    },
    onOpenRecord: { type: Function as PropType<(gid: string, position?: number) => void>, required: true },
    onOpenLibrary: { type: Function as PropType<(tab: 'records' | 'wrong' | 'favorites' | 'mastered') => void>, required: true },
    onDeleteRecord: {
      type: Function as PropType<(gid: string, options?: { confirmUnsynced?: boolean }) => Promise<void> | void>,
      default: undefined,
    },
    onResumeRecord: {
      type: Function as PropType<(record: LearningRecordSummary) => void | Promise<void>>,
      default: undefined,
    },
    onPracticeRecord: {
      type: Function as PropType<(record: LearningRecordSummary) => void | Promise<void>>,
      default: undefined,
    },
    initialPendingOnly: { type: Boolean, default: false },
    offlineLabel: { type: String, default: '' },
    pendingSync: { type: Number, default: 0 },
    onRetrySync: { type: Function as PropType<() => void>, default: undefined },
  },
  setup(props) {
    const tabs: [StudyTab, string][] = [['overview', '概览'], ['records', '成绩']]
    if (reviewTasksEnabled) tabs.push(['review', '复习'])
    const tab = ref<StudyTab>(resolveStudyTab(props.initialTab))
    const records = ref<LearningRecordSummary[]>([])
    const loading = ref(false)
    const error = ref('')
    const incomplete = ref(false)
    const syncing = ref(false)
    const reviewSyncError = ref('')
    const reviewLoaded = ref(false)
    const reviewVersion = ref(0)
    const starting = ref(false)
    const actionNote = ref('')
    const pendingOnly = ref(props.initialPendingOnly)
    const lastExam = ref<{
      gids: string[]; name: string; preset?: SessionPreset; sessionId?: string; overrides?: SessionOverrides
      paperGid?: string; paperName?: string; sheetKey?: string; scope?: string; sourceKey?: string
    } | null>(readLocalLastExam())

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

    const loadRecords = async () => {
      loading.value = true
      error.value = ''
      try {
        const rows = await learningApi.records()
        records.value = [...rows].sort((a, b) => (b.submittedAt || b.startedAt) - (a.submittedAt || a.startedAt))
        incomplete.value = !!rows.incomplete
        const cleared=completedPrivateRecent(rows)
        if(cleared&&lastExam.value?.sessionId===cleared)lastExam.value=readLocalLastExam()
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
      tab.value = resolveStudyTab(value)
      if (value !== 'records') void syncReview()
    })
    watch(() => props.initialPendingOnly, (value) => { pendingOnly.value = value })

    const switchTab = (next: StudyTab) => {
      if (tab.value === next) return
      tab.value = next
      if (next !== 'records') void syncReview()
      openLearningStudy(next)
    }

    const openPendingRecords = () => {
      pendingOnly.value = true
      if (tab.value === 'records') return
      switchTab('records')
    }

    const startRows = async (
      gids: string[],
      title: string,
      preset: SessionPreset,
      options: {
        singleGid?: string
        sessionId?: string
        resume?: boolean
        paperGid?: string
        paperName?: string
        sheetKey?: string
        scope?: string
        sourceKey?: string
        overrides?: SessionOverrides
      } = {},
      savedQuestions?: Question[],
    ) => {
      if (starting.value || !gids.length) return
      starting.value = true
      try {
        const collected = savedQuestions
          ? { questions: savedQuestions, missing: gids.length - savedQuestions.length }
          : collectReviewQuestions(gids, await loadQuestionSheetsForGids(gids))
        if (!collected.questions.length) {
          toast('没有找到可练习的题目；题目可能已删除、禁用或属于其他未同步题库', 'err')
          return false
        }
        if (collected.missing) toast(`${collected.missing} 道题已删除或禁用，已跳过`, 'ok')
        props.onStart(collected.questions, `${title} · ${collected.questions.length} 题`, {
          preset,
          wrongOnly: preset === 'wrong_redo',
          scope: options.scope ?? options.singleGid,
          sourceKey: options.sourceKey ?? options.scope ?? options.singleGid,
          sessionId: options.sessionId,
          resume: options.resume,
          overrides: options.overrides,
          paperGid: options.paperGid,
          paperName: options.paperName,
          sheetKey: options.sheetKey,
        })
        return true
      } catch (e) {
        toast(e instanceof Error ? e.message : '读取题目失败', 'err')
        return false
      } finally {
        starting.value = false
      }
    }

    const continueLast = async () => {
      const last = lastExam.value
      if (!last?.gids.length) return
      const { readLastLearningSession } = await import('../../features/learning/learning-session')
      const saved = readLastLearningSession()
      if (saved) lastExam.value = saved
      await startRows(last.gids, `${last.name || '上次练习'} · 继续`, last.preset || 'paper_practice', {
        sessionId: last.sessionId || undefined,
        resume: true,
        overrides: last.overrides,
        paperGid: last.paperGid || undefined,
        paperName: last.paperName || undefined,
        sheetKey: last.sheetKey || undefined,
        scope: last.scope || undefined,
        sourceKey: last.sourceKey || undefined,
      })
    }

    const resumeRecord = async (record: LearningRecordSummary) => {
      const { prepareRecordResume } = await import('../../features/learning/record-resume')
      const request = await prepareRecordResume(record, 'resume')
      const started = await startRows(request.gids, request.title, request.options.preset || 'paper_practice', request.options, request.questions)
      if (started && request.needsFreshPractice) {
        toast('本机没有这场记录的答案草稿；现在按原题开始新练习，不会取得其他设备上的作答。', 'ok')
      }
    }

    const practiceRecord = async (record: LearningRecordSummary) => {
      const { prepareRecordResume } = await import('../../features/learning/record-resume')
      const request = await prepareRecordResume(record, 'practice')
      await startRows(request.gids, request.title, request.options.preset || 'paper_practice', request.options, request.questions)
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

    const deleteRecord = async (
      gid: string,
      options?: { confirmUnsynced?: boolean; clientSessionId?: string },
    ) => {
      const result = props.onDeleteRecord
        ? await props.onDeleteRecord(gid, options)
        : await learningApi.deleteRecord(gid, options)
      records.value = records.value.filter((r) => r.gid !== gid)
      return result
    }

    const recordStatus = (record: LearningRecordSummary) => {
      if (record.pendingAnswer > 0) return record.pendingReview > 0 ? '待补答案 · 待人工评分' : '待补答案'
      if (record.gradingStatus === 'pending_review' || record.pendingReview > 0) return '待人工评分'
      if (record.gradingStatus === 'complete') return '成绩已确认'
      return record.status === 'ongoing' ? '进行中' : record.gradingStatus || '已交卷'
    }

    const onReviewChanged = () => { reviewVersion.value += 1 }
    const onRecordsChanged = () => { void loadRecords() }

    onMounted(() => {
      refreshReviewUi()
      void loadRecords()
      if (tab.value !== 'records') void syncReview()
      window.addEventListener('qbank:review-changed', onReviewChanged)
      window.addEventListener('qbank:records-changed', onRecordsChanged)
    })
    onUnmounted(() => {
      window.removeEventListener('qbank:review-changed', onReviewChanged)
      window.removeEventListener('qbank:records-changed', onRecordsChanged)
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
        <div class="learning-study ls-redesign">
          <header class="ls-head">
            <div>
              <h1>{props.embeddedNavigation && tab.value==='records' ? '成绩' : props.embeddedNavigation && tab.value==='review' ? '复习中心' : '学习中心'}</h1>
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
              <button class="ghost sm learner-icon-button" title={syncing.value || loading.value ? '同步中…' : '刷新'} aria-label={syncing.value || loading.value ? '同步中…' : '刷新'} disabled={syncing.value || loading.value}
                onClick={() => { reviewLoaded.value = false; void loadRecords(); void syncReview() }}>
                <LearnerIconLabel name="sync" label={syncing.value || loading.value ? '同步中…' : '刷新'}/>
              </button>
            </div>
          </header>

          {!props.embeddedNavigation ? <nav class="ls-tabs" role="tablist" aria-label="学习中心栏目">
            {tabs.map(([key, label]) => (
              <button key={key} role="tab" aria-selected={tab.value === key}
                class={tab.value === key ? 'on' : ''} onClick={() => switchTab(key)}>{label}</button>
            ))}
          </nav> : null}

          {reviewSyncError.value ? <div class="la-connection-warning" role="status">{reviewSyncError.value}</div> : null}
          {actionNote.value ? <div class="ls-note" role="status">{actionNote.value}</div> : null}

          {tab.value === 'overview' ? (
            <section class="ls-overview" aria-label="今日概览">
              <div class="ls-section-label"><h2>今日学习</h2><span>{s.todayAnswered?"继续保持学习节奏":"开启今天的练习"}</span></div>
              <div class="ls-stat-grid">
                <StatCard label="今日已练" value={String(s.todayAnswered)} hint="题" accent />
                <StatCard label="今日正确率" value={s.todayGraded?formatPercent(s.todayAccuracy):"—"}
                  hint={s.todayGraded ? `${s.todayCorrect} / ${s.todayGraded} 道已判分` : '暂无已判分题'} />
                <StatCard label="连续学习" value={`${s.streakDays} 天`} hint="今天或昨天有记录才算连着" />
              </div>

              {last?.gids.length ? (
                <article class="ls-continue">
                  <div>
                    <span class="ls-kicker">最近练习</span>
                    <h2>{last.name || '上次练习'}</h2>
                    <p>{last.gids.length} 道题 · 优先恢复本机答案、位置和有效用时；草稿不匹配时按原题开始</p>
                  </div>
                  <button class="primary learner-icon-button" title={starting.value?"正在准备…":"继续学习"} aria-label={starting.value?"正在准备…":"继续学习"} disabled={starting.value} onClick={() => void continueLast()}>
                    <LearnerIconLabel name="play" label={starting.value?"正在准备…":"继续学习"}/>
                  </button>
                </article>
              ) : (
                <article class="ls-continue ls-start"><div><span class="ls-kicker">开始练习</span><h2>准备好今天的学习了吗？</h2><p>选择一份试卷开始；之后可以从这里恢复上次练习。</p></div><button class="primary learner-icon-button" title="前往练习" aria-label="前往练习" onClick={()=>openLearningLibrary("papers")}><LearnerIconLabel name="play" label="前往练习"/></button></article>
              )}

              <div class="ls-section-label ls-quick-label"><h2>学习入口</h2><span>随时回看个人学习记录</span></div>
              <div class="ls-quick-grid">
                {reviewTasksEnabled && <QuickCard label="待复习" value={s.due} hint="到期题目" onClick={() => switchTab('review')} />}
                <QuickCard label="错题" value={s.wrong} hint="未掌握" onClick={() => props.onOpenLibrary('wrong')} />
                <QuickCard label="收藏" value={s.favorites} hint="题卡" onClick={() => props.onOpenLibrary('favorites')} />
                <QuickCard label="待评" value={s.pendingRecords} hint="份记录" onClick={openPendingRecords} />
                <QuickCard label="已掌握" value={queryReview(loadReviewData(), 'mastered').length} hint="题卡"
                  onClick={() => props.onOpenLibrary('mastered')} />
              </div>
            </section>
          ) : null}

          {tab.value==='records'&&<PrivateRecordTransferPanel mode="import" onImported={()=>void loadRecords()}/>}
          {tab.value==='records'&&<PrivateRecordTransferPanel version={4} mode="import" onImported={()=>void loadRecords()}/>}
          {tab.value === 'records' ? (
            <LearningRecordsPanel retainView={props.embeddedNavigation}
              records={records.value}
              loading={loading.value}
              error={error.value}
              incomplete={incomplete.value}
              pendingOnly={pendingOnly.value}
              onOpenRecord={props.onOpenRecord}
              onResumeRecord={props.onResumeRecord || resumeRecord}
              onPracticeRecord={props.onPracticeRecord || practiceRecord}
              onDeleteRecord={deleteRecord}
              onRetry={() => void loadRecords()}
              onPractice={() => openLearningLibrary('papers')}
              onDeleted={(gid) => { records.value = records.value.filter((r) => r.gid !== gid) }}
              onPendingOnlyChange={(value) => { pendingOnly.value = value }}
            />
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
                        <button class="ghost sm learner-icon-button" title="重做" aria-label="重做" onClick={() => void startRows([row.questionGid], '到期复习', 'review_due', { singleGid: row.questionGid })}><LearnerIconLabel name="redo" label="重做"/></button>
                        {row.recordGid && !row.recordGid.startsWith('rec:') && row.recordGid !== 'manual'
                          ? <button class="ghost sm learner-icon-button" title="查看报告" aria-label="查看报告" onClick={() => props.onOpenRecord(row.recordGid)}><LearnerIconLabel name="eye" label="查看报告"/></button>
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
                        <button class="ghost sm learner-icon-button" title="重做" aria-label="重做" onClick={() => void startRows([row.questionGid], '错题重练', 'wrong_redo', { singleGid: row.questionGid })}><LearnerIconLabel name="redo" label="重做"/></button>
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
                      <button class="ghost sm learner-icon-button" title="查看报告" aria-label="查看报告" onClick={() => props.onOpenRecord(record.gid)}><LearnerIconLabel name="eye" label="查看报告"/></button>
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

/** 首屏只读取小尺寸 JSON；真正恢复会话时才加载答题模块。 */
function readLocalLastExam(): {
  gids: string[]; name: string; sessionId?: string; preset?: SessionPreset
  paperGid?: string; paperName?: string; sheetKey?: string; scope?: string; sourceKey?: string
} | null {
  try {
    const structured = JSON.parse(webState.getItem('qbank-last-learning-session') || 'null') as {
      gids?: unknown; name?: unknown; sessionId?: unknown; preset?: unknown
      paperGid?: unknown; paperName?: unknown; sheetKey?: unknown; scope?: unknown; sourceKey?: unknown
    } | null
    if (structured && Array.isArray(structured.gids)) {
      return {
        gids: structured.gids.filter((gid): gid is string => typeof gid === 'string' && !!gid),
        name: typeof structured.name === 'string' ? structured.name : '',
        sessionId: typeof structured.sessionId === 'string' ? structured.sessionId : '',
        preset: structured.preset as SessionPreset,
        paperGid: typeof structured.paperGid === 'string' ? structured.paperGid : '',
        paperName: typeof structured.paperName === 'string' ? structured.paperName : '',
        sheetKey: typeof structured.sheetKey === 'string' ? structured.sheetKey : '',
        scope: typeof structured.scope === 'string' ? structured.scope : '',
        sourceKey: typeof structured.sourceKey === 'string' ? structured.sourceKey : '',
      }
    }
    const gids = JSON.parse(webState.getItem('qbank-last-exam-gids') || '[]') as unknown
    if (!Array.isArray(gids)) return null
    const valid = gids.filter((gid): gid is string => typeof gid === 'string' && !!gid)
    return valid.length ? {
      gids: valid,
      name: webState.getItem('qbank-last-exam-name') || '',
    } : null
  } catch {
    return null
  }
}

