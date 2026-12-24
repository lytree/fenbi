import { computed, defineComponent, onMounted, ref, watch } from 'vue'
import {
  errorMessage, formatDateTime, formatDuration, mergeGradedAnswers, portalApi,
  type ClassRoom, type RecordAnswer, type RecordDetail, type RecordSummary, type Student,
} from './portal-api'
import { renderStem } from '../../shared/render/markdown'
import {
  answerText, Badge, Empty, ErrorNotice, Field, Icon, Loading, Modal, PageHead, portalNotify,
} from './portal-ui'

interface AnswerDraft {
  questionGid: string
  position: number
  earned: number | string
  correct: boolean
  pendingReview: boolean
  teacherComment: string
}

export default defineComponent({
  name: 'PortalRecordsPage',
  props: {
    initialGid: { type: String, default: '' },
    canGrade: { type: Boolean, default: true },
  },
  setup(props) {
    const classes = ref<ClassRoom[]>([])
    const students = ref<Student[]>([])
    const records = ref<RecordSummary[]>([])
    const classId = ref('')
    const studentId = ref('')
    const keyword = ref('')
    const pendingOnly = ref(false)
    const loading = ref(true)
    const loadingMore = ref(false)
    const error = ref('')
    const nextCursor = ref<string | number | undefined>(undefined)
    const hasMore = ref(false)
    let requestSeq = 0

    const selectedGid = ref(props.initialGid)
    const detail = ref<RecordDetail | null>(null)
    const detailLoading = ref(false)
    const detailError = ref('')
    const drafts = ref<AnswerDraft[]>([])
    const overallComment = ref('')
    const saving = ref(false)
    const actionError = ref('')
    const actionSuccess = ref('')
    const confirmOpen = ref(false)

    const filteredStudents = computed(() => classId.value
      ? students.value.filter((student) => student.classId === classId.value)
      : students.value)

    const pendingDraftCount = computed(() => drafts.value.filter((answer) => answer.pendingReview).length)
    const scoreSum = computed(() => drafts.value.reduce((sum, answer) => sum + (Number(answer.earned) || 0), 0))
    const fullSum = computed(() => {
      if (!detail.value) return 0
      return detail.value.answers.reduce((sum, answer) => sum + (Number(answer.full) || 0), 0)
    })

    const loadMeta = async () => {
      try {
        const [classRows, studentRows] = await Promise.all([portalApi.classes(), portalApi.students()])
        classes.value = classRows
        students.value = studentRows
      } catch {
        // 筛选元数据失败不阻断记录列表；列表自身会给出可重试错误。
      }
    }

    const loadRecords = async (append = false) => {
      const seq = ++requestSeq
      if (append) loadingMore.value = true
      else loading.value = true
      error.value = ''
      try {
        const data = await portalApi.records({
          classId: classId.value,
          studentId: studentId.value,
          query: keyword.value,
          pendingReview: pendingOnly.value,
          cursor: append ? nextCursor.value : undefined,
          limit: 40,
        })
        if (seq !== requestSeq) return
        records.value = append ? [...records.value, ...(data.records ?? [])] : (data.records ?? [])
        nextCursor.value = data.nextCursor
        hasMore.value = !!data.hasMore
      } catch (e) {
        if (seq === requestSeq) error.value = errorMessage(e)
      } finally {
        if (seq === requestSeq) {
          loading.value = false
          loadingMore.value = false
        }
      }
    }

    const applyFilters = () => { void loadRecords(false) }
    const resetFilters = () => {
      classId.value = ''
      studentId.value = ''
      keyword.value = ''
      pendingOnly.value = false
      void loadRecords(false)
    }

    const toDrafts = (answers: RecordAnswer[]): AnswerDraft[] => answers.map((answer, index) => ({
      questionGid: answer.questionGid,
      position: answer.position || index + 1,
      earned: Number.isFinite(Number(answer.earned)) ? Number(answer.earned) : 0,
      correct: !!answer.correct,
      pendingReview: !!answer.pendingReview || answer.reviewStatus === 'pending',
      teacherComment: answer.teacherComment || '',
    }))

    const openRecord = async (gid: string) => {
      selectedGid.value = gid
      try { window.history.replaceState(null, '', `#/records/${encodeURIComponent(gid)}`) } catch { /* 忽略 */ }
      detailLoading.value = true
      detailError.value = ''
      actionError.value = ''
      actionSuccess.value = ''
      detail.value = null
      try {
        const data = await portalApi.record(gid)
        detail.value = data
        overallComment.value = data.record.teacherComment || ''
        drafts.value = toDrafts(data.answers)
      } catch (e) {
        detailError.value = errorMessage(e)
      } finally {
        detailLoading.value = false
      }
    }

    const backToList = () => {
      selectedGid.value = ''
      detail.value = null
      confirmOpen.value = false
      try { window.history.replaceState(null, '', '#/records') } catch { /* 忽略 */ }
      void loadRecords(false)
    }

    watch(() => props.initialGid, (gid) => {
      if (gid && gid !== selectedGid.value) void openRecord(gid)
      else if (!gid && selectedGid.value) backToList()
    })

    const performSave = async (finalize: boolean) => {
      if (!detail.value || saving.value) return
      for (const draft of drafts.value) {
        const earned = Number(draft.earned)
        const full = detail.value.answers.find((a) => a.questionGid === draft.questionGid)?.full
          ?? Number.MAX_SAFE_INTEGER
        if (draft.earned === '' || !Number.isFinite(earned)) {
          actionError.value = `第 ${draft.position} 题请输入有效得分`
          return
        }
        if (earned < 0 || earned > full) {
          actionError.value = `第 ${draft.position} 题得分应在 0–${full} 之间`
          return
        }
      }
      saving.value = true
      actionError.value = ''
      actionSuccess.value = ''
      try {
        const result = await portalApi.grade(detail.value.record.gid, {
          comment: overallComment.value,
          finalize,
          answers: drafts.value.map((draft) => ({
            questionGid: draft.questionGid,
            earned: Number(draft.earned),
            correct: draft.correct,
            pendingReview: finalize ? false : draft.pendingReview,
            reviewStatus: finalize ? 'reviewed' : draft.pendingReview ? 'pending' : 'reviewed',
            teacherComment: draft.teacherComment,
          })),
        })
        detail.value.record = { ...detail.value.record, ...result.record }
        const merged = mergeGradedAnswers(detail.value.answers, result.answers ?? [])
        detail.value.answers = merged
        drafts.value = toDrafts(merged)
        confirmOpen.value = false
        actionSuccess.value = finalize ? '批改已确认完成，成绩与评语已保存。' : '草稿已保存，可稍后继续批改。'
        portalNotify(actionSuccess.value)
      } catch (e) {
        actionError.value = errorMessage(e)
        portalNotify(actionError.value, 'bad')
      } finally {
        saving.value = false
      }
    }

    const requestFinalize = () => {
      if (pendingDraftCount.value > 0) confirmOpen.value = true
      else void performSave(true)
    }

    const questionStem = (answer: RecordAnswer): string =>
      answer.question?.stem ?? answer.stem ?? ''
    const questionMaterial = (answer: RecordAnswer): string =>
      answer.question?.material ?? answer.material ?? ''
    const referenceAnswer = (answer: RecordAnswer): string =>
      answer.question?.answer ?? answer.answer ?? ''
    const analysis = (answer: RecordAnswer): string =>
      answer.question?.analysis ?? answer.analysis ?? ''
    const options = (answer: RecordAnswer) =>
      answer.question?.options ?? answer.options ?? []
    const questionType = (answer: RecordAnswer): string =>
      answer.question?.type ?? answer.type ?? ''

    const listView = () => (
      <>
        <PageHead eyebrow="RECORDS & GRADING" title="作答记录"
          description="按班级和学生查找作答，逐题给分、复核并留下评语。">
          <button type="button" class="portal-btn" onClick={resetFilters} disabled={loading.value}>
            <Icon name="refresh" size={16} />重置筛选
          </button>
        </PageHead>

        <section class="portal-panel portal-filter-panel">
          <div class="portal-filters portal-filters-4">
            <Field label="班级">
              <select class="portal-input portal-touch" value={classId.value}
                onChange={(event) => { classId.value = (event.target as HTMLSelectElement).value; studentId.value = '' }}>
                <option value="">全部班级</option>
                {classes.value.map((item) => <option value={item.id}>{item.name}</option>)}
              </select>
            </Field>
            <Field label="学生">
              <select class="portal-input portal-touch" value={studentId.value}
                onChange={(event) => { studentId.value = (event.target as HTMLSelectElement).value }}>
                <option value="">全部学生</option>
                {filteredStudents.value.map((student) => (
                  <option value={student.accountId}>{student.name}（{student.studentNo}）</option>
                ))}
              </select>
            </Field>
            <Field label="学号 / 姓名关键字">
              <input class="portal-input portal-touch" value={keyword.value} placeholder="输入后查询"
                onInput={(event) => { keyword.value = (event.target as HTMLInputElement).value }}
                onKeydown={(event) => { if (event.key === 'Enter') applyFilters() }} />
            </Field>
            <div class="portal-filter-submit">
              <button type="button" class="portal-btn portal-btn-primary portal-touch" onClick={applyFilters}
                disabled={loading.value}>
                <Icon name="search" size={17} />查询
              </button>
            </div>
          </div>
          <div class="portal-filter-bottom">
            <div class="portal-segmented" role="group" aria-label="待批改筛选">
              <button type="button" class={[pendingOnly.value && 'is-active']} aria-pressed={pendingOnly.value}
                onClick={() => { pendingOnly.value = true; void loadRecords(false) }}>
                待批改
              </button>
              <button type="button" class={[!pendingOnly.value && 'is-active']} aria-pressed={!pendingOnly.value}
                onClick={() => { pendingOnly.value = false; void loadRecords(false) }}>
                全部记录
              </button>
            </div>
            <span class="portal-muted">共载入 {records.value.length} 条</span>
          </div>
        </section>

        {error.value ? <ErrorNotice message={error.value} retry={() => void loadRecords(false)} /> : null}
        {loading.value ? <Loading text="正在查询作答记录…" /> : records.value.length ? (
          <section class="portal-panel portal-table-panel">
            <div class="portal-table-scroll">
              <table class="portal-table portal-record-table">
                <thead>
                  <tr>
                    <th>学生 / 班级</th>
                    <th>试卷</th>
                    <th>提交时间</th>
                    <th>得分</th>
                    <th>待批</th>
                    <th>状态</th>
                    <th><span class="portal-sr-only">操作</span></th>
                  </tr>
                </thead>
                <tbody>
                  {records.value.map((record) => (
                    <tr key={record.gid}>
                      <td>
                        <div class="portal-person-cell">
                          <span class="portal-avatar">{(record.studentName || '学').slice(0, 1)}</span>
                          <span><b>{record.studentName || record.studentNo || '未知学生'}</b>
                            <small>{record.className || '未分班'} · {record.studentNo || '无学号'}</small></span>
                        </div>
                      </td>
                      <td><b class="portal-table-primary">{record.paperName || '未命名试卷'}</b>
                        <small class="portal-table-sub">用时 {formatDuration(record.durationSec)}</small></td>
                      <td><span class="portal-numeric">{formatDateTime(record.submittedAt)}</span></td>
                      <td><span class="portal-score">{Number(record.score || 0)}<small> / {Number(record.fullScore || 0)}</small></span></td>
                      <td>{record.pendingReviewCount > 0
                        ? <Badge tone="warn" text={`${record.pendingReviewCount} 题`} />
                        : <span class="portal-muted">无</span>}</td>
                      <td><Badge status={record.gradingStatus || (record.pendingReviewCount ? 'pending' : record.status)} /></td>
                      <td><button type="button" class="portal-btn is-small portal-row-action"
                        onClick={() => void openRecord(record.gid)}>
                        {props.canGrade ? '批改' : '查看'}<Icon name="arrow" size={15} />
                      </button></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            {hasMore.value ? (
              <footer class="portal-table-footer">
                <button type="button" class="portal-btn" disabled={loadingMore.value}
                  onClick={() => void loadRecords(true)}>
                  {loadingMore.value ? '正在加载…' : '加载更多'}
                </button>
              </footer>
            ) : null}
          </section>
        ) : !error.value ? (
          <section class="portal-panel"><Empty title="没有符合条件的作答"
            hint="可切换到“全部记录”，或调整班级、学生和关键字后重新查询。" /></section>
        ) : null}
      </>
    )

    const detailView = () => (
      <>
        <PageHead eyebrow="GRADING WORKSPACE" title={detail.value?.record.paperName || '作答详情'}
          description={detail.value
            ? `${detail.value.record.studentName || detail.value.record.studentNo} · ${detail.value.record.className || '未分班'} · 提交于 ${formatDateTime(detail.value.record.submittedAt)}`
            : '正在载入学生作答…'}>
          <button type="button" class="portal-btn" onClick={backToList}>
            <Icon name="back" size={16} />返回记录
          </button>
        </PageHead>

        {detailLoading.value ? <Loading text="正在读取题目与学生答案…" /> : null}
        {detailError.value ? <ErrorNotice message={detailError.value} retry={() => void openRecord(selectedGid.value)} /> : null}

        {detail.value && !detailLoading.value ? (
          <div class="portal-grading-layout">
            <div class="portal-grading-main">
              <section class="portal-record-summary">
                <div><span>当前得分</span><strong>{scoreSum.value}<small> / {fullSum.value || detail.value.record.fullScore || 0}</small></strong></div>
                <div><span>待复核</span><strong>{pendingDraftCount.value}<small> 题</small></strong></div>
                <div><span>正确率</span><strong>{Math.round(Number(detail.value.record.correctRate || 0) * 100)}<small>%</small></strong></div>
                <div class="portal-record-summary-status">
                  <span>批改状态</span>
                  <Badge status={detail.value.record.gradingStatus || (pendingDraftCount.value ? 'pending' : detail.value.record.status)} />
                </div>
              </section>

              {actionError.value ? <ErrorNotice message={actionError.value} /> : null}
              {actionSuccess.value ? <div class="portal-notice is-success" role="status"><Icon name="check" size={17} />{actionSuccess.value}</div> : null}

              <div class="portal-answer-list">
                {detail.value.answers.map((answer, index) => {
                  const draft = drafts.value[index]
                  if (!draft) return null
                  const stem = questionStem(answer)
                  const material = questionMaterial(answer)
                  const reference = referenceAnswer(answer)
                  const explanation = analysis(answer)
                  const optionRows = options(answer)
                  return (
                    <article class={['portal-answer-card', draft.pendingReview && 'is-pending']}
                      key={answer.questionGid || index}>
                      <header class="portal-answer-head">
                        <span class="portal-question-no">{String(draft.position).padStart(2, '0')}</span>
                        <div class="portal-answer-title">
                          <b>第 {draft.position} 题</b>
                          <small>{questionType(answer) || '题目'} · 满分 {answer.full ?? '—'}</small>
                        </div>
                        <div class="portal-answer-state">
                          {draft.pendingReview ? <Badge tone="warn" text="待复核" /> : <Badge tone={draft.correct ? 'ok' : 'neutral'} text={draft.correct ? '正确' : '未判对'} />}
                        </div>
                      </header>

                      {material ? <div class="portal-question-material portal-rich" innerHTML={renderStem(material)} /> : null}
                      <div class="portal-question-stem portal-rich"
                        innerHTML={stem ? renderStem(stem) : '<p>服务端未提供题目快照。</p>'} />
                      {!stem ? <small class="portal-muted">题目编号：{answer.questionGid}</small> : null}

                      {optionRows.length ? (
                        <ol class="portal-options">
                          {optionRows.map((option, optionIndex) => (
                            <li key={`${option.key ?? option.k ?? optionIndex}`}>
                              <b>{option.key ?? option.k ?? String.fromCharCode(65 + optionIndex)}</b>
                              <span>{option.text ?? option.t ?? ''}</span>
                            </li>
                          ))}
                        </ol>
                      ) : null}

                      <div class="portal-answer-grid">
                        <div class="portal-answer-box is-student">
                          <span>学生答案</span>
                          <div>{answerText(answer.userAnswer) || '（未作答）'}</div>
                        </div>
                        <div class="portal-answer-box is-reference">
                          <span>参考答案</span>
                          <div>{answerText(reference) || '（暂无参考答案）'}</div>
                        </div>
                      </div>
                      {explanation ? (
                        <details class="portal-analysis">
                          <summary>查看解析</summary>
                          <div class="portal-rich" innerHTML={renderStem(explanation)} />
                        </details>
                      ) : null}

                      {props.canGrade ? (
                        <div class="portal-grading-controls">
                          <label class="portal-score-field">
                            <span>得分</span>
                            <input class="portal-input portal-touch" type="number" min="0" max={answer.full}
                              step="0.5" inputmode="decimal" value={draft.earned}
                              onInput={(event) => { draft.earned = (event.target as HTMLInputElement).value }} />
                            <small>/ {answer.full}</small>
                          </label>
                          <label class="portal-check portal-touch">
                            <input type="checkbox" checked={draft.correct}
                              onChange={(event) => { draft.correct = (event.target as HTMLInputElement).checked }} />
                            <span>回答正确</span>
                          </label>
                          <label class="portal-check portal-touch">
                            <input type="checkbox" checked={draft.pendingReview}
                              onChange={(event) => { draft.pendingReview = (event.target as HTMLInputElement).checked }} />
                            <span>仍需复核</span>
                          </label>
                          <label class="portal-comment-field">
                            <span>本题评语</span>
                            <input class="portal-input portal-touch" value={draft.teacherComment}
                              placeholder="可选：指出问题或鼓励学生"
                              onInput={(event) => { draft.teacherComment = (event.target as HTMLInputElement).value }} />
                          </label>
                        </div>
                      ) : null}
                    </article>
                  )
                })}
                {!detail.value.answers.length ? (
                  <section class="portal-panel"><Empty title="这条记录没有逐题答案" hint="仍可填写总评语并保存。" /></section>
                ) : null}
              </div>
            </div>

            <aside class="portal-grade-aside">
              <section class="portal-panel portal-grade-savebox">
                <div class="portal-eyebrow">FEEDBACK</div>
                <h2>总评语</h2>
                <p>保存后会同步到学生的作答结果。</p>
                <textarea class="portal-input portal-textarea" rows={6} value={overallComment.value}
                  placeholder="写下本次练习的整体评价与建议…"
                  onInput={(event) => { overallComment.value = (event.target as HTMLTextAreaElement).value }} />
                {props.canGrade ? (
                  <div class="portal-grade-actions">
                    <button type="button" class="portal-btn portal-touch" disabled={saving.value}
                      onClick={() => void performSave(false)}>
                      {saving.value ? '保存中…' : '保存草稿'}
                    </button>
                    <button type="button" class="portal-btn portal-btn-primary portal-touch" disabled={saving.value}
                      onClick={requestFinalize}>
                      <Icon name="check" size={17} />{saving.value ? '处理中…' : '确认完成'}
                    </button>
                  </div>
                ) : null}
                <div class="portal-save-hint">
                  {pendingDraftCount.value
                    ? `还有 ${pendingDraftCount.value} 题标记为待复核；确认完成时会再次提示。`
                    : '当前没有待复核题目，可直接确认完成。'}
                </div>
              </section>
              <section class="portal-panel portal-grade-meta">
                <h3>记录信息</h3>
                <dl>
                  <div><dt>学号</dt><dd>{detail.value.record.studentNo || '—'}</dd></div>
                  <div><dt>用时</dt><dd>{formatDuration(detail.value.record.durationSec)}</dd></div>
                  <div><dt>提交</dt><dd>{formatDateTime(detail.value.record.submittedAt)}</dd></div>
                  <div><dt>更新</dt><dd>{formatDateTime(detail.value.record.updatedAt)}</dd></div>
                </dl>
              </section>
            </aside>
          </div>
        ) : null}

        {confirmOpen.value ? (
          <Modal title="仍有题目待复核" busy={saving.value}
            subtitle={`还有 ${pendingDraftCount.value} 题标记为“仍需复核”。确认完成后，服务端会将未批题目标记为已复核并结束本次批改。`}
            onClose={() => { if (!saving.value) confirmOpen.value = false }}>
            {actionError.value ? <ErrorNotice message={actionError.value} /> : null}
            <div class="portal-modal-actions">
              <button type="button" class="portal-btn portal-touch" disabled={saving.value}
                onClick={() => { confirmOpen.value = false }}>返回检查</button>
              <button type="button" class="portal-btn portal-btn-primary portal-touch" disabled={saving.value}
                onClick={() => void performSave(true)}>
                {saving.value ? '提交中…' : '仍要确认完成'}
              </button>
            </div>
          </Modal>
        ) : null}
      </>
    )

    void loadMeta()
    if (props.initialGid) void openRecord(props.initialGid)
    else void loadRecords(false)

    return () => <div class="portal-page">{selectedGid.value ? detailView() : listView()}</div>
  },
})
