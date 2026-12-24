import { computed, defineComponent, ref } from 'vue'
import type { PropType } from 'vue'
import type { ImportPreview } from '../../store'
import { TYPE_SHORT } from '../../store'
import {
  hasBlockingIssues, reviewBackfill, reviewQuestions, type BackfillReview, type ImportIssue,
  type QuestionReview,
} from '../../features/editor/import-review'
import type { OptionItem, Question } from '../../types'
import QTextField from '../common/QTextField'

const HOW_LABEL = { stem: '按题干', no: '按题号', order: '按顺序' } as const
const CHOICE = new Set(['single', 'multi', 'uncertain'])

function formatOptions(q: Question): string {
  return q.options.map((o) => `${o.key}. ${o.text}`).join('\n')
}

/** 每行一个选项；没写字母的按顺序补 A/B/C，顺手把「A.」与正文拆开。 */
export function parseOptions(raw: string): OptionItem[] {
  return raw.split(/\r?\n/).flatMap((line, index) => {
    const trimmed = line.trim()
    if (!trimmed) return []
    const match = trimmed.match(/^([A-Ha-h])\s*[.、)．:：]?\s+(.+)$/)
      ?? trimmed.match(/^([A-Ha-h])\s*[.、)．:：]\s*(.*)$/)
    if (match) {
      return [{ key: match[1].toUpperCase(), text: match[2] ?? '' }]
    }
    return [{ key: String.fromCharCode(65 + index), text: trimmed }]
  })
}

function issueBadge(issue: ImportIssue) {
  return (
    <span class={['ir-issue', issue.severity === 'error' ? 'e' : 'w']} title={issue.message}>
      {issue.message}
    </span>
  )
}

/**
 * 导入预览工作台（docs/19 3.5）。
 *
 * 九类异常逐题可见；题干 / 选项 / 答案 / 解析都能就地改，也可以勾「跳过此题」。
 * 「撤销全部修改」回到刚解析出来的状态；真正的写入仍走 confirmImport + 发布确认。
 */
export default defineComponent({
  name: 'ImportReview',
  props: {
    p: { type: Object as PropType<ImportPreview>, required: true },
  },
  setup(props) {
    const onlyIssues = ref(false)

    const questionReviews = computed<QuestionReview[]>(() =>
      props.p.mode === 'questions' ? reviewQuestions(props.p.sheets) : [],
    )
    const backfillReviews = computed<BackfillReview[]>(() =>
      props.p.mode === 'backfill' ? reviewBackfill(props.p.plan) : [],
    )

    const skippedQuestions = () => props.p.skipQuestions ?? []
    const skippedEntries = () => props.p.skipEntries ?? []
    const isQuestionSkipped = (uid: number) => skippedQuestions().includes(uid)
    const isEntrySkipped = (line: number) => skippedEntries().includes(line)

    const toggleQuestion = (uid: number) => {
      props.p.skipQuestions = isQuestionSkipped(uid)
        ? skippedQuestions().filter((x) => x !== uid)
        : [...skippedQuestions(), uid]
    }
    const toggleEntry = (line: number) => {
      props.p.skipEntries = isEntrySkipped(line)
        ? skippedEntries().filter((x) => x !== line)
        : [...skippedEntries(), line]
    }

    // 原始快照：撤销 / 单题还原都回到解析出来的值
    const questionOriginals = new Map<number, string>()
    for (const sheet of props.p.sheets) {
      for (const q of sheet.questions) {
        questionOriginals.set(q._uid, JSON.stringify({
          stem: q.stem, options: q.options, answer: q.answer, analysis: q.analysis, type: q.type,
        }))
      }
    }
    const entryOriginals = new Map<number, { answer: string; analysis: string }>()
    for (const match of props.p.plan?.matches ?? []) {
      entryOriginals.set(match.entry.line, { answer: match.answer, analysis: match.analysis })
    }

    const restoreQuestion = (q: Question) => {
      const raw = questionOriginals.get(q._uid)
      if (!raw) return
      const saved = JSON.parse(raw) as Pick<Question, 'stem' | 'options' | 'answer' | 'analysis' | 'type'>
      q.stem = saved.stem
      q.options = saved.options
      q.answer = saved.answer
      q.analysis = saved.analysis
      q.type = saved.type
    }

    const undoAll = () => {
      for (const sheet of props.p.sheets) sheet.questions.forEach(restoreQuestion)
      for (const match of props.p.plan?.matches ?? []) {
        const saved = entryOriginals.get(match.entry.line)
        if (!saved) continue
        match.answer = saved.answer
        match.analysis = saved.analysis
      }
    }

    const visibleQuestions = computed(() => {
      const rows = questionReviews.value
      return onlyIssues.value ? rows.filter((r) => r.issues.length > 0) : rows
    })

    const visibleBackfill = computed(() => {
      const rows = backfillReviews.value
      return onlyIssues.value ? rows.filter((r) => r.issues.length > 0) : rows
    })

    const errorCount = computed(() => questionReviews.value.filter(
      (r) => !isQuestionSkipped(r.question._uid) && r.issues.some((i) => i.severity === 'error'),
    ).length)
    const warnCount = computed(() => questionReviews.value.filter(
      (r) => r.issues.some((i) => i.severity === 'warn'),
    ).length)
    const skippedCount = computed(() =>
      props.p.mode === 'questions' ? skippedQuestions().length : skippedEntries().length,
    )
    const blocked = computed(() =>
      props.p.mode === 'questions' && hasBlockingIssues(questionReviews.value, skippedQuestions()),
    )

    const questionRow = (review: QuestionReview, index: number) => {
      const q = review.question
      const skipped = isQuestionSkipped(q._uid)
      const hasError = review.issues.some((i) => i.severity === 'error')
      return (
        <details class={['ir-row', skipped && 'skipped', hasError && 'has-error']} open={hasError}>
          <summary>
            <span class="ir-no">{index + 1}</span>
            <span class="ir-type">{TYPE_SHORT[q.type] ?? q.type}</span>
            <span class="ir-sheet">{review.sheetName}</span>
            <span class="ir-preview">{q.stem.trim() || '（缺题干）'}</span>
            <span class="ir-flags">
              {review.issues.slice(0, 2).map(issueBadge)}
              {review.issues.length > 2 ? <span class="ir-more">+{review.issues.length - 2}</span> : null}
            </span>
            <label class="ir-skip" onClick={(e) => e.stopPropagation()}>
              <input
                type="checkbox"
                checked={skipped}
                onChange={() => toggleQuestion(q._uid)}
              />
              跳过
            </label>
          </summary>
          <div class="ir-edit">
            <div class="ir-field">
              <span>题干</span>
              <QTextField
                modelValue={q.stem}
                profile="block"
                rows={2}
                ariaLabel="导入题干"
                onUpdate:modelValue={(value: string) => { q.stem = value }}
              />
            </div>
            {CHOICE.has(q.type)
              ? (
                <label class="ir-field">
                  <span>选项（每行一个，如 A. 内容）</span>
                  <textarea
                    class="field"
                    rows={Math.max(3, q.options.length)}
                    value={formatOptions(q)}
                    onInput={(e) => { q.options = parseOptions((e.target as HTMLTextAreaElement).value) }}
                  />
                </label>
              )
              : null}
            <div class="ir-grid">
              <label class="ir-field">
                <span>答案</span>
                <input
                  class="field"
                  value={q.answer}
                  placeholder={q.type === 'truefalse' ? '正确 / 错误' : '如 A 或 AC'}
                  onInput={(e) => { q.answer = (e.target as HTMLInputElement).value }}
                />
              </label>
              <label class="ir-field">
                <span>题型</span>
                <select
                  class="field"
                  value={q.type}
                  onChange={(e) => { q.type = (e.target as HTMLSelectElement).value as Question['type'] }}
                >
                  {Object.entries(TYPE_SHORT).map(([key, label]) => (
                    <option value={key}>{label}</option>
                  ))}
                </select>
              </label>
            </div>
            <div class="ir-field">
              <span>解析</span>
              <QTextField
                modelValue={q.analysis}
                profile="block"
                rows={2}
                ariaLabel="导入解析"
                onUpdate:modelValue={(value: string) => { q.analysis = value }}
              />
            </div>
            {review.issues.length
              ? <div class="ir-issues">{review.issues.map(issueBadge)}</div>
              : <div class="mini-hint">这一题没有发现异常。</div>}
            <div class="ir-row-foot">
              <button type="button" class="ghost sm" onClick={() => restoreQuestion(q)}>撤销本题修改</button>
            </div>
          </div>
        </details>
      )
    }

    const backfillRow = (review: BackfillReview) => {
      const match = props.p.plan?.matches.find((m) => m.entry.line === review.line)
      if (!match) return null
      const skipped = isEntrySkipped(review.line)
      return (
        <div class={['ir-bf-row', skipped && 'skipped']}>
          <div class="ir-bf-head">
            <span class="ir-no">第 {review.line} 行</span>
            <span class="ir-type">{HOW_LABEL[review.how]}</span>
            <span class="ir-preview">{review.stem}</span>
            <label class="ir-skip">
              <input type="checkbox" checked={skipped} onChange={() => toggleEntry(review.line)} />
              跳过
            </label>
          </div>
          <div class="ir-grid">
            <label class="ir-field">
              <span>答案</span>
              <input
                class="field"
                value={match.answer}
                onInput={(e) => { match.answer = (e.target as HTMLInputElement).value }}
              />
            </label>
            <label class="ir-field">
              <span>解析</span>
              <input
                class="field"
                value={match.analysis}
                onInput={(e) => { match.analysis = (e.target as HTMLInputElement).value }}
              />
            </label>
          </div>
          {review.issues.length
            ? <div class="ir-issues">{review.issues.map(issueBadge)}</div>
            : <div class="mini-hint">这一条会按原值补入。</div>}
        </div>
      )
    }

    return () => {
      const isQuestions = props.p.mode === 'questions'
      const total = isQuestions
        ? questionReviews.value.length
        : backfillReviews.value.length
      return (
        <div class="import-review" data-import-review>
          <div class="ir-summary">
            <b>{props.p.fileName}</b>
            <span>{isQuestions ? `${total} 题` : `${total} 条匹配`}</span>
            {isQuestions
              ? (
                <>
                  <span class={errorCount.value ? 'ir-count bad' : 'ir-count'}>{errorCount.value} 题有错误</span>
                  <span class={warnCount.value ? 'ir-count warn' : 'ir-count'}>{warnCount.value} 题有提醒</span>
                </>
              )
              : (
                <span class="ir-count warn">
                  {backfillReviews.value.filter((r) => r.issues.length).length} 条有提醒
                </span>
              )}
            <span class="ir-count">已跳过 {skippedCount.value}</span>
            <span class="grow"></span>
            <label class="spec-check">
              <input
                type="checkbox"
                checked={onlyIssues.value}
                onChange={(e) => { onlyIssues.value = (e.target as HTMLInputElement).checked }}
              />
              <span>只看异常</span>
            </label>
            <button type="button" class="ghost sm" onClick={undoAll}>撤销全部修改</button>
          </div>

          {isQuestions && props.p.sheets.length === 1
            ? (
              <div class="ir-target">
                落到哪儿：
                <label>
                  <input
                    type="radio"
                    checked={props.p.target === 'current'}
                    onChange={() => { props.p.target = 'current' }}
                  />
                  追加到当前工作表
                </label>
                <label>
                  <input
                    type="radio"
                    checked={props.p.target === 'new'}
                    onChange={() => { props.p.target = 'new' }}
                  />
                  新建工作表
                </label>
                <span class="mini-hint">
                  {props.p.sheets[0].name} · {props.p.sheets[0].questions.length} 题
                  {props.p.sheets[0].dupSkipped ? ` · 重复跳过 ${props.p.sheets[0].dupSkipped}` : ''}
                </span>
              </div>
            )
            : null}
          {isQuestions && props.p.sheets.length > 1
            ? (
              <div class="ir-target hint">
                多份卷会各建一张工作表：
                {props.p.sheets.map((s) => `${s.name}（${s.questions.length} 题）`).join('、')}
              </div>
            )
            : null}

          {blocked.value
            ? (
              <div class="lesson-notice error" role="alert">
                还有 {errorCount.value} 题存在未修复的错误：改好字段或勾选「跳过」后才能导入。
              </div>
            )
            : null}

          {isQuestions
            ? (
              <div class="ir-list">
                {visibleQuestions.value.map(questionRow)}
                {!visibleQuestions.value.length
                  ? <div class="sr-empty">没有符合筛选条件的题目。</div>
                  : null}
              </div>
            )
            : (
              <div class="ir-list">
                {visibleBackfill.value.map(backfillRow)}
                {!visibleBackfill.value.length
                  ? <div class="sr-empty">没有符合筛选条件的条目。</div>
                  : null}
                {props.p.plan?.unmatched.length
                  ? (
                    <div class="ir-unmatched">
                      {props.p.plan.unmatched.length} 条没匹配上（忽略）：
                      {props.p.plan.unmatched.slice(0, 10).map((e) => `第 ${e.line} 行`).join('、')}
                      {props.p.plan.unmatched.length > 10 ? '…' : ''}
                    </div>
                  )
                  : null}
              </div>
            )}

          {props.p.notes.length
            ? (
              <details class="ir-notes">
                <summary>解析提示 {props.p.notes.length} 条</summary>
                <div class="hint">
                  {props.p.notes.map((n, i) => (
                    <div key={i} class={n.level === 'error' ? 'error-text' : ''}>
                      {n.level === 'error' ? '✕' : '！'} {n.message}
                    </div>
                  ))}
                </div>
              </details>
            )
            : null}

          <div class="hint">
            预览里的修改只作用于本次导入；跳过与撤销不会动已有题库。导入后仍需「发布到题库」。
          </div>
        </div>
      )
    }
  },
})
