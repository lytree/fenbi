import { computed, defineComponent, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import {
  activeExamQuestions, autoNext, batchQuestions, canShowAnswer, closeExam, confirmBatch,
  confirmQuestion, exam, expectedBlankCount, isAnswered, isAutoJudgedChoice, isBatchConfirmed,
  judgeChoiceImmediately, markExamPosition,
  matchItems, needsBatchConfirmation, needsQuestionConfirmation, orderItems, persistExamDraft,
  resolveDraftConflict, responseOf, responseSpec, restoreExamDraft, retryWrongFromResults, scoreOf,
  setAutoNext, slashQuestion, submitExam, toggleBatchMode,
} from '../exam'
import { askConfirm, toast, TYPE_LABEL } from '../paper-store'
import { PRESET_LABEL } from '../session'
import { renderInline, renderMaterial, renderStem } from '../markdown'
import PaperDock from './PaperDock'
import { answerText, chapterHtml, chaptersOf, gridHtml, isBlank, normKeys, optionListHtml } from '../qview'
import type { Question } from '../types'
import { openLesson, openLessonDeck } from '../lesson-player'
import { questionToLessonTarget } from '../lesson-deck'
import { clientEnd } from '../platform'
import {
  appendManualAction, questionGidOf, reviewUi, setFavorite,
} from '../review'
import AiExplainDialog from './AiExplainDialog'

const fmtDuration = (sec: number): string => {
  const h = Math.floor(sec / 3600)
  const m = Math.floor((sec % 3600) / 60)
  const s = sec % 60
  const p = (n: number) => String(n).padStart(2, '0')
  return h > 0 ? `${h}:${p(m)}:${p(s)}` : `${p(m)}:${p(s)}`
}

const isMulti = (t: string): boolean => t === 'multi' || t === 'uncertain'

/**
 * Web 练习页：全屏盖住编辑器，按卷面顺序作答 → 交卷 → 当场出报告。
 *
 * 与 App 同一套题型渲染（`.pv-*`）：选择点选、多空逐空输入、配对点左点右、
 * 排序上下移、主观题带字数提示；交卷后记录走 `/v1/sync/push` 上行，
 * 报告里的「讲解」直接打开只读讲解播放器。
 */
export default defineComponent({
  name: 'ExamOverlay',
  setup() {
    const now = ref(Date.now())
    let timer: number | undefined
    let draftTimer: number | undefined
    let autoNextTimer: number | undefined
    let stopDraftWatch: (() => void) | undefined
    const visibleQuestions = computed(activeExamQuestions)
    const chapters = computed(() => chaptersOf(visibleQuestions.value))
    const chapterStarts = computed(() => new Map(chapters.value.map(ch => [ch.start, ch])))
    const selectedLeft = ref<Record<number, string>>({})
    const aiQuestion = ref<Question | null>(null)
    const compact = ref(localStorage.getItem('qbank-exam-compact') === '1')

    const toggleCompact = () => {
      compact.value = !compact.value
      localStorage.setItem('qbank-exam-compact', compact.value ? '1' : '0')
    }

    const isFavorite = (q: Question) => {
      const gid = questionGidOf(q)
      return !!gid && reviewUi.favoriteGids.includes(gid)
    }

    const toggleFavorite = (q: Question) => {
      const gid = questionGidOf(q)
      if (!gid) {
        toast('题目尚未保存，暂不能收藏', 'err')
        return
      }
      const on = !isFavorite(q)
      setFavorite(q, on, {
        stem: q.stem.replace(/<[^>]+>/g, '').slice(0, 160),
        type: q.type,
        knowledge: q.knowledge,
        paperName: exam.paperName,
      })
      toast(on ? '已收藏' : '已取消收藏', 'ok')
    }

    const slash = (q: Question) => {
      if (!exam.confirmed[q._uid] && !exam.submitted) {
        // 未作答也允许斩题，但先给一次明确确认，避免误移出本次练习。
        void askConfirm('斩掉这道题？', '它只会移出本次练习；答题记录和收藏仍保留，可在错题本「已掌握」恢复。', '斩题')
          .then((ok) => { if (ok) doSlash(q) })
        return
      }
      doSlash(q)
    }

    const doSlash = (q: Question) => {
      const gid = questionGidOf(q)
      if (gid) {
        appendManualAction(gid, 'master', `web:slash:${Date.now()}:${q._uid}`, exam.recordGid)
      }
      slashQuestion(q)
      toast('已斩题，可在错题本「已掌握」恢复', 'ok')
    }

    const tick = () => { now.value = Date.now() }
    const scheduleDraftSave = () => {
      if (!exam.open || exam.submitted) return
      if (draftTimer) window.clearTimeout(draftTimer)
      // 300–800ms 防抖：连续输入不每键写 IndexedDB。
      draftTimer = window.setTimeout(() => { void persistExamDraft() }, 500)
    }
    const scrollToSaved = () => {
      const q = activeExamQuestions()[exam.position]
      if (q) document.getElementById(`exam-q-${q._uid}`)?.scrollIntoView({ block: 'start' })
    }
    const onExamScroll = (event: Event) => {
      if (!exam.open || exam.submitted) return
      const blocks = visibleQuestions.value
        .map((q) => document.getElementById(`exam-q-${q._uid}`))
        .filter((el): el is HTMLElement => !!el)
      if (!blocks.length) return
      const main = event.currentTarget as HTMLElement
      const top = main.getBoundingClientRect().top + 20
      if (main.scrollTop > 0 && main.scrollTop + main.clientHeight >= main.scrollHeight - 1) {
        markExamPosition(blocks.length - 1)
        return
      }
      let nearest = 0
      let distance = Number.POSITIVE_INFINITY
      blocks.forEach((el, i) => {
        const d = Math.abs(el.getBoundingClientRect().top - top)
        if (d < distance) { distance = d; nearest = i }
      })
      markExamPosition(nearest)
    }
    onMounted(() => {
      timer = window.setInterval(tick, 1000)
      void restoreExamDraft().then((restored) => { if (restored) scrollToSaved() })
      stopDraftWatch = watch(() => exam.answers, scheduleDraftSave, { deep: true })
    })
    onBeforeUnmount(() => {
      if (timer) window.clearInterval(timer)
      if (draftTimer) window.clearTimeout(draftTimer)
      cancelAutoNext()
      stopDraftWatch?.()
    })

    const elapsed = computed(() => {
      const started = exam.startedAt || now.value
      return Math.max(0, Math.round((now.value - started) / 1000))
    })

    const marks = computed(() => visibleQuestions.value.map(q => isAnswered(q, responseOf(q)) ? 'done' : ''))
    const answeredCount = computed(() => marks.value.filter(Boolean).length)
    const visibleCount = computed(() => visibleQuestions.value.length)

    const quit = async () => {
      if (exam.submitted) { closeExam(); return }
      const ok = await askConfirm('退出这次练习？', '已经作答的内容不会保存，确定退出吗？', '退出')
      if (ok) closeExam()
    }

    const doSubmit = async () => {
      const blank = visibleCount.value - answeredCount.value
      if (blank > 0) {
        const ok = await askConfirm('还有题目没作答', `还有 ${blank} 题没有作答，交卷后不能修改答案。确定交卷吗？`, '仍然交卷')
        if (!ok) return
      }
      await submitExam()
    }

    /* ---------------------------------------------------------- 作答交互 */

    const cancelAutoNext = () => {
      if (autoNextTimer !== undefined) {
        window.clearTimeout(autoNextTimer)
        autoNextTimer = undefined
      }
    }

    // 交卷、退出或另开一份卷时，旧会话的延时滚动不能影响新会话。
    watch(() => exam.submitted, (submitted) => { if (submitted) cancelAutoNext() })
    watch(() => exam.open, (open) => { if (!open) cancelAutoNext() })
    watch(() => exam.startedAt, cancelAutoNext)

    const scheduleAutoNext = (q: Question, result: { correct: boolean } | null) => {
      cancelAutoNext()
      if (!result?.correct || !autoNext.value || exam.submitted) return
      const questions = activeExamQuestions()
      const index = questions.findIndex((x) => x._uid === q._uid)
      // 最后一题不滚；找不到题目或已被斩掉也不设置定时器。
      if (index < 0 || index >= questions.length - 1) return
      const sessionId = exam.sessionId
      autoNextTimer = window.setTimeout(() => {
        autoNextTimer = undefined
        if (!exam.open || exam.submitted || exam.sessionId !== sessionId || !autoNext.value) return
        const currentQuestions = activeExamQuestions()
        const currentIndex = currentQuestions.findIndex((x) => x._uid === q._uid)
        if (currentIndex < 0 || currentIndex >= currentQuestions.length - 1) return
        const next = document.getElementById(`exam-q-${currentQuestions[currentIndex + 1]._uid}`)
        next?.scrollIntoView({ behavior: 'smooth', block: 'start' })
        markExamPosition(currentIndex + 1)
      }, 650)
    }

    const confirmCurrent = (q: Question) => {
      const result = confirmQuestion(q)
      scheduleAutoNext(q, result)
    }

    const pickOption = (q: Question, key: string) => {
      // 已判题的单选 / 判断不能改答案；多选确认前仍可自由增减。
      if (exam.confirmed[q._uid] && isAutoJudgedChoice(q)) return
      const r = responseOf(q)
      if (isMulti(q.type)) {
        const set = new Set(r.text ? r.text.split(',').filter(Boolean) : [])
        if (set.has(key)) set.delete(key)
        else set.add(key)
        r.text = [...set].sort().join(',')
      } else {
        r.text = key
        if (isAutoJudgedChoice(q)) {
          const result = judgeChoiceImmediately(q)
          scheduleAutoNext(q, result)
        }
      }
    }

    const setBlank = (q: Question, i: number, value: string) => {
      const r = responseOf(q)
      while (r.blanks.length < expectedBlankCount(q)) r.blanks.push('')
      r.blanks[i] = value
      r.text = r.blanks.join('||')
    }

    const togglePair = (q: Question, left: string) => {
      selectedLeft.value = { ...selectedLeft.value, [q._uid]: selectedLeft.value[q._uid] === left ? '' : left }
    }

    const pairRight = (q: Question, right: string) => {
      const left = selectedLeft.value[q._uid]
      if (!left) {
        toast('先点左边的项，再点右边的项来配对', '')
        return
      }
      const r = responseOf(q)
      for (const [l, value] of Object.entries(r.pairs)) {
        if (value === right) delete r.pairs[l]
      }
      r.pairs[left] = right
      selectedLeft.value = { ...selectedLeft.value, [q._uid]: '' }
    }

    const clearPair = (q: Question, left: string) => {
      const r = responseOf(q)
      delete r.pairs[left]
    }

    const moveOrder = (q: Question, i: number, delta: number) => {
      const r = responseOf(q)
      const to = i + delta
      if (to < 0 || to >= r.order.length) return
      const next = r.order.slice()
      const [item] = next.splice(i, 1)
      next.splice(to, 0, item)
      r.order = next
    }

    const resetOrder = (q: Question) => {
      responseOf(q).order = orderItems(q).map((x) => x.id)
    }

    const jumpTo = (i: number) => {
      markExamPosition(i)
      const uid = visibleQuestions.value[i]._uid
      document.getElementById(`exam-q-${uid}`)?.scrollIntoView({ behavior: 'smooth', block: 'start' })
    }

    /** 讲解只在 Server 端编辑器提供，学习端连入口带调用一起关掉。 */
    const lessonOf = (q: Question) => {
      if (clientEnd.value) return
      const index = activeExamQuestions().findIndex(item => item._uid === q._uid)
      openLesson(questionToLessonTarget(q, index + 1))
    }

    const lessonDeck = (start?: Question) => {
      if (clientEnd.value) return
      const questions = exam.submitted ? exam.results.map((r) => r.question) : activeExamQuestions()
      if (!questions.length) return
      const startIndex = Math.max(0, questions.findIndex(item => item._uid === start?._uid))
      openLessonDeck(questions.map((item, i) => questionToLessonTarget(item, i + 1)), {
        title: `${exam.title || '练习'} · 题目讲解`,
        startIndex,
      })
    }

    const isTF = (q: Question) => q.type === 'truefalse'
    const glyph = (q: Question, key: string): string => {
      if (!isTF(q)) return key
      return key === 'A' ? '✓' : key === 'B' ? '✗' : key
    }

    /* ---------------------------------------------------------- 作答视图 */

    const ChoiceBlock = ({ q }: { q: Question }) => {
      const r = responseOf(q)
      const selected = new Set(r.text.split(',').filter(Boolean).map((x) => x.toUpperCase()))
      const opts = q.options.filter((o) => o.text.trim())
      return (
        <div class={['pv-opts', isMulti(q.type) && 'multi', isTF(q) && 'tf', q.optionLayout === '2x2' && !isTF(q) && 'two'].filter(Boolean).join(' ')}>
          {opts.map((o) => (
            <button
              type="button"
              key={o.key}
              class={['pv-opt', 'exam-opt', selected.has(o.key.toUpperCase()) && 'on']}
              aria-pressed={selected.has(o.key.toUpperCase())}
              disabled={exam.confirmed[q._uid] && isAutoJudgedChoice(q)}
              onClick={() => pickOption(q, o.key.toUpperCase())}
            >
              <span class="pv-key">{glyph(q, o.key.toUpperCase())}</span>
              <span class="pv-text" innerHTML={renderInline(o.text)}></span>
            </button>
          ))}
        </div>
      )
    }

    const FillBlock = ({ q }: { q: Question }) => {
      const r = responseOf(q)
      const count = expectedBlankCount(q)
      const spec = responseSpec(q)
      const numeric = spec.kind === 'number' || !!spec.number
      if (count <= 1) {
        return (
          <input
            class="exam-input"
            type="text"
            inputmode={numeric ? 'decimal' : undefined}
            value={r.blanks[0] ?? ''}
            placeholder={numeric ? '输入数值（可带单位）' : '输入答案'}
            onInput={(e) => setBlank(q, 0, (e.target as HTMLInputElement).value)}
          />
        )
      }
      return (
        <div class="exam-blanks">
          {Array.from({ length: count }, (_, i) => (
            <label class="exam-blank" key={i}>
              <span class="k">第 {i + 1} 空</span>
              <input
                class="exam-input"
                type="text"
                inputmode={numeric ? 'decimal' : undefined}
                value={r.blanks[i] ?? ''}
                onInput={(e) => setBlank(q, i, (e.target as HTMLInputElement).value)}
              />
            </label>
          ))}
        </div>
      )
    }

    const SubjectiveBlock = ({ q }: { q: Question }) => {
      const r = responseOf(q)
      const spec = responseSpec(q)
      const min = Number(spec.minChars)
      const max = Number(spec.maxChars)
      const recommended = Number(spec.recommendedChars)
      const chars = r.text.trim().length
      return (
        <>
          <textarea
            class="exam-textarea"
            rows={6}
            value={r.text}
            placeholder="在这里作答；交卷后主观题由本人评分"
            onInput={(e) => { r.text = (e.target as HTMLTextAreaElement).value }}
          ></textarea>
          <div class="exam-hint">
            已写 {chars} 字
            {Number.isFinite(min) && min > 0 ? ` · 至少 ${min}` : ''}
            {Number.isFinite(max) && max > 0 ? ` · 最多 ${max}` : ''}
            {Number.isFinite(recommended) && recommended > 0 ? ` · 建议 ${recommended}` : ''}
          </div>
        </>
      )
    }

    const MatchBlock = ({ q }: { q: Question }) => {
      const r = responseOf(q)
      const items = matchItems(q)
      if (!items.lefts.length || !items.rights.length) {
        return (
          <textarea
            class="exam-textarea"
            rows={4}
            value={r.text}
            placeholder="每行一组：左项=右项"
            onInput={(e) => { r.text = (e.target as HTMLTextAreaElement).value }}
          ></textarea>
        )
      }
      const used = new Set(Object.values(r.pairs))
      const selected = selectedLeft.value[q._uid] ?? ''
      return (
        <div class="exam-match">
          <div class="exam-match-col">
            {items.lefts.map((left) => (
              <button
                type="button"
                key={left.id}
                class={['exam-match-left', selected === left.id && 'on', r.pairs[left.id] && 'paired']}
                onClick={() => togglePair(q, left.id)}
              >
                <span class="lt" innerHTML={renderInline(left.text)}></span>
                <span class="rt">{r.pairs[left.id] ? `→ ${r.pairs[left.id]}` : '未配对'}</span>
              </button>
            ))}
          </div>
          <div class="exam-match-col">
            {items.rights.map((right) => (
              <button
                type="button"
                key={right.id}
                class="exam-match-right"
                disabled={used.has(right.id)}
                onClick={() => pairRight(q, right.id)}
              >
                <span innerHTML={renderInline(right.text)}></span>
                <i>{right.id}</i>
              </button>
            ))}
          </div>
          {Object.keys(r.pairs).length
            ? (
              <button
                class="link-btn"
                onClick={() => {
                  for (const left of Object.keys(r.pairs)) clearPair(q, left)
                }}
              >
                全部清除
              </button>
            )
            : null}
        </div>
      )
    }

    const OrderBlock = ({ q }: { q: Question }) => {
      const r = responseOf(q)
      const items = orderItems(q)
      if (!items.length) {
        return (
          <textarea
            class="exam-textarea"
            rows={4}
            value={r.text}
            placeholder="按顺序填写片段 id，用逗号分隔"
            onInput={(e) => { r.text = (e.target as HTMLTextAreaElement).value }}
          ></textarea>
        )
      }
      const labels = new Map(items.map((x) => [x.id, x.text]))
      if (!r.order.length) r.order = items.map((x) => x.id)
      return (
        <div class="exam-order">
          {r.order.map((id, i) => (
            <div class="exam-order-row" key={id}>
              <span class="n">{i + 1}</span>
              <span class="t">{labels.get(id) || id}</span>
              <button class="ghost sm" disabled={i === 0} onClick={() => moveOrder(q, i, -1)}>↑</button>
              <button class="ghost sm" disabled={i === r.order.length - 1} onClick={() => moveOrder(q, i, 1)}>↓</button>
            </div>
          ))}
          <button class="link-btn" onClick={() => resetOrder(q)}>恢复题面顺序</button>
        </div>
      )
    }

    const AnswerBlock = ({ q }: { q: Question }) => {
      if (q.type === 'single' || q.type === 'multi' || q.type === 'uncertain' || q.type === 'truefalse') {
        return <ChoiceBlock q={q} />
      }
      if (q.type === 'fill') return <FillBlock q={q} />
      if (q.type === 'subjective') return <SubjectiveBlock q={q} />
      if (q.type === 'match') return <MatchBlock q={q} />
      if (q.type === 'order') return <OrderBlock q={q} />
      return <SubjectiveBlock q={q} />
    }

    /* ---------------------------------------------------------- 报告视图 */

    const resultCls = (q: Question): string => {
      const hit = exam.results.find((r) => r.question._uid === q._uid)
      if (!hit) return 'none'
      if (hit.pending) return 'pend'
      if (!isAnswered(q, hit.response)) return 'none'
      if (hit.pendingReview) return 'pend'
      if (hit.partial) return 'part'
      return hit.correct ? 'ok' : 'no'
    }

    const resultLabel = (q: Question): string => {
      const hit = exam.results.find((r) => r.question._uid === q._uid)
      if (!hit) return '未判'
      if (hit.pending) return '缺答案'
      if (!isAnswered(q, hit.response)) return '未作答'
      if (hit.pendingReview) return '待人工评分'
      if (hit.partial) return '部分正确'
      return hit.correct ? '答对' : '答错'
    }

    const yourAnswer = (q: Question): string => {
      const hit = exam.results.find((r) => r.question._uid === q._uid)
      if (!hit) return ''
      const r = hit.response
      if (q.type === 'fill') return r.blanks.filter((x) => x.trim()).join(' / ')
      if (q.type === 'match') return Object.entries(r.pairs).map(([l, v]) => `${l}→${v}`).join('；')
      if (q.type === 'order') return r.order.join(' → ')
      return r.text
    }

    const ReportQuestion = ({ q, index }: { q: Question; index: number }) => {
      const cls = resultCls(q)
      const hit = exam.results.find((r) => r.question._uid === q._uid)
      return (
        <article class={['pv-q', 'static', `r-${cls}`]} key={q._uid}>
          <div class="pv-tagrow">
            <span class="pv-no">{index + 1}.</span>
            <span class="pv-tag">{TYPE_LABEL[q.type]}</span>
            <span class={['rec-result', cls]}>{resultLabel(q)}</span>
            {hit && hit.full > 0 ? <span class="rec-score">{hit.earned}/{hit.full} 分</span> : null}
            <span class="pv-acts">
              <button class="link-btn" title="AI 解析与追问" onClick={() => { aiQuestion.value = q }}>AI</button>
              {clientEnd.value ? null : <button class="link-btn" title="打开单题讲解" onClick={() => lessonOf(q)}>讲解</button>}
            </span>
          </div>
          <div class="pv-stem" innerHTML={renderStem(q.stem) || '<span class="pv-ph">（题干为空）</span>'}></div>
          {q.options.some((o) => o.text.trim())
            ? (
              <div innerHTML={optionListHtml(q, {
                keys: normKeys(q.type, q.answer),
                userKeys: normKeys(q.type, yourAnswer(q)),
              })}></div>
            )
            : null}
          <div innerHTML={gridHtml([
            { k: '你的答案', v: escOrPlaceholder(yourAnswer(q)), cls: cls === 'ok' ? 'g' : cls === 'no' ? 'r' : 'b', long: isBlank(q.type) },
            { k: '参考答案', v: answerText(q.type, q.answer) || '待补', cls: 'g', long: isBlank(q.type) },
          ])}></div>
          {q.analysis.trim()
            ? (
              <div class="sol-box">
                <div class="sol-h"><span class="bar"></span><span class="t">解析</span></div>
                <div class="sol-body" innerHTML={renderStem(q.analysis)}></div>
              </div>
            )
            : null}
        </article>
      )
    }

    const escOrPlaceholder = (text: string): string =>
      text.trim() ? escText(text) : '<span class="pv-ph">未作答</span>'

    /** 练习/复习确认后、背题始终显示；考试永远不进入这里。 */
    const reveal = (q: Question) => {
      const r = exam.confirmedResults[q._uid]
      return (
        <div class="exam-reveal">
          <div innerHTML={gridHtml([
            {
              k: '参考答案',
              v: answerText(q.type, q.answer) || '待补',
              cls: 'g',
              long: isBlank(q.type),
            },
          ])}></div>
          {q.analysis.trim()
            ? (
              <div class="sol-box">
                <div class="sol-h"><span class="bar"></span><span class="t">解析</span></div>
                <div class="sol-body" innerHTML={renderStem(q.analysis)}></div>
              </div>
            )
            : null}
          {r ? (
            <div class={['exam-note', r.correct ? 'ok' : r.pendingReview ? '' : 'err']}>
              {r.pendingReview
                ? '主观题已记录，待人工评分'
                : r.correct ? '本题答对' : r.partial ? '部分正确' : '本题答错'}
            </div>
          ) : null}
        </div>
      )
    }

    /* ---------------------------------------------------------- 壳 */

    const report = () => {
      const s = exam.summary
      if (!s) return null
      return (
        <main class="exam-main exam-report">
          <section class="exam-hero">
            <div class="exam-hero-head">
              <h2>{exam.title}</h2>
              <span class="exam-chip">已交卷</span>
            </div>
            <div class="exam-score-line">
              {s.fullScore > 0
                ? <span class="score"><b>{round1(s.score)}</b><i>/{round1(s.fullScore)}</i></span>
                : <span class="score"><b>{Math.round(s.correctRate * 100)}%</b><i>正确率</i></span>}
              <span class="time"><b>{fmtDuration(exam.durationSec)}</b>总用时</span>
            </div>
            <div class="exam-stats">
              {[
                { k: '一共', v: s.total, u: '题', c: 'c-primary' },
                { k: '答对', v: s.correct, u: '题', c: 'c-ok' },
                { k: '答错', v: s.wrong, u: '题', c: 'c-no' },
                { k: '未答', v: s.blank, u: '题', c: 'c-none' },
                { k: '正确率', v: Math.round(s.correctRate * 100), u: '%', c: 'c-primary' },
              ].map((cell) => (
                <div class="stat" key={cell.k}>
                  <div class="k">{cell.k}</div>
                  <div class={['v', cell.c]}>{cell.v}<i>{cell.u}</i></div>
                </div>
              ))}
            </div>
            {s.pendingReview > 0 ? <div class="exam-note">{s.pendingReview} 道主观题待人工评分，当前分数不含这些题。</div> : null}
            {s.pending > 0 ? <div class="exam-note">{s.pending} 道题缺标准答案，未参与判分。</div> : null}
            {exam.saveError ? <div class="exam-note err">{exam.saveError}</div> : null}
            {exam.saved ? <div class="exam-note ok">成绩已写入服务端记录。</div> : null}
            <div class="exam-hero-ops">
              <button class="ghost" onClick={() => closeExam(false)}>结束练习</button>
              {clientEnd.value ? null : <button class="ghost" onClick={() => lessonDeck()}>整套 PPT 讲解</button>}
              <button class="primary" onClick={retryWrongFromResults}>错题重练</button>
            </div>
          </section>

          <section class="exam-report-list">
            {exam.results.map((r, i) => <ReportQuestion q={r.question} index={i} key={r.question._uid} />)}
          </section>
        </main>
      )
    }

    const taking = () => (
      <>
        <main class="exam-main paper" onScroll={onExamScroll}>
          {visibleQuestions.value.map((q, i) => {
            const chapter = chapterStarts.value.get(i)
            const prev = visibleQuestions.value[i - 1]
            const showMaterial = q.material.trim() && (!prev || prev.material !== q.material)
            return (
              <section key={q._uid} id={`exam-q-${q._uid}`} class={['exam-block', compact.value && 'compact']}>
                {chapter && <div innerHTML={chapterHtml(chapter.name, chapter.end - i + 1)} />}
                {showMaterial
                  ? (
                    <div class="exam-material">
                      <div class="exam-material-h">材料</div>
                      <div class="exam-material-body" innerHTML={renderMaterial(q.material)}></div>
                    </div>
                  )
                  : null}
                <article class="pv-q static exam-q">
                  <div class="pv-tagrow">
                    <span class="pv-no">{i + 1}.</span>
                    <span class="pv-tag">{TYPE_LABEL[q.type]}</span>
                    {scoreOf(q) > 0 ? <span class="exam-full">{scoreOf(q)} 分</span> : null}
                    <span class="pv-acts">
                      <button class={['link-btn', 'exam-fav', isFavorite(q) && 'on']}
                        title={isFavorite(q) ? '取消收藏' : '收藏本题'}
                        onClick={() => toggleFavorite(q)}>
                        {isFavorite(q) ? '★ 已藏' : '☆ 收藏'}
                      </button>
                      {!exam.submitted && exam.settings.mode !== 'exam'
                        ? <button class="link-btn" title="斩题并移出本次练习" onClick={() => slash(q)}>斩题</button>
                        : null}
                      <button class="link-btn" title="AI 解析与追问" onClick={() => { aiQuestion.value = q }}>AI</button>
                      {clientEnd.value ? null : <button class="link-btn" title="打开单题讲解" onClick={() => lessonOf(q)}>讲解</button>}
                    </span>
                  </div>
                  <div class="pv-stem" innerHTML={renderStem(q.stem) || '<span class="pv-ph">（题干为空）</span>'}></div>
                  <AnswerBlock q={q} />
                  {!exam.submitted && needsBatchConfirmation(q)
                    ? (
                      <div class="exam-confirm-row exam-batch-row">
                        <button class="primary" onClick={() => confirmBatch(q)}>
                          确认本组 {batchQuestions(q).length} 题
                        </button>
                        <span class="mini-hint">每 5 题一组，整组确认后统一判分并显示解析。</span>
                      </div>
                    )
                    : null}
                  {exam.batchMode && isBatchConfirmed(q) &&
                    (i % exam.batchSize === exam.batchSize - 1 || i === visibleCount.value - 1)
                    ? <div class="exam-batch-done">
                      {i === visibleCount.value - 1 ? '本组已统一判分' : '本组已统一判分，可继续下一组'}
                    </div>
                    : null}
                  {!exam.submitted && needsQuestionConfirmation(q)
                    ? (
                      <div class="exam-confirm-row">
                        <button class="primary" onClick={() => confirmCurrent(q)}>确认本题</button>
                        <span class="mini-hint">
                          {exam.settings.feedback === 'immediate'
                            ? '多选题及其他题型确认后显示答案与解析。'
                            : '确认后显示答案与解析；多选题需点完选项再确认。'}
                        </span>
                      </div>
                    )
                    : null}
                  {canShowAnswer(q) ? reveal(q) : null}
                </article>
              </section>
            )
          })}
        </main>

        <PaperDock
          hint={false}
          answered={answeredCount.value}
          current={exam.position}
          groups={chapters.value}
          marks={marks.value}
          pick={jumpTo}
        />
      </>
    )

    return () => {
      if (!exam.open) return null
      return (
        <div class="exam-root paper-theme" role="dialog" aria-modal="true" aria-label="在线练习">
          <header class="exambar">
            <div class="exam-back">
              <button class="link-btn" onClick={() => void quit()}>← {exam.submitted ? '结束' : '退出'}</button>
              <div class="exam-timer" title="本次练习用时">
                {exam.submitted ? '已交卷' : exam.settings.mode === 'recite' ? '浏览' : '用时'}
                <b>{fmtDuration(exam.submitted ? exam.durationSec : elapsed.value)}</b>
              </div>
            </div>
            <div class="exam-brand-text">
              <b>{exam.paperName || exam.title}</b>
              <span>{exam.title} · {visibleCount.value} 题 · {PRESET_LABEL[exam.preset]}{exam.wrongOnly ? ' · 错题重练' : ''}</span>
            </div>
            <div class="exam-actions">
              <details class="exam-options"
                onFocusout={e => {
                  const menu = e.currentTarget as HTMLDetailsElement
                  if (!menu.contains(e.relatedTarget as Node | null)) menu.open = false
                }}
                onKeydown={e => {
                  if (e.key !== 'Escape') return
                  const menu = e.currentTarget as HTMLDetailsElement
                  menu.open = false
                  menu.querySelector('summary')?.focus()
                }}>
                <summary>设置</summary>
                <div class="exam-options-menu">
                  <button class={['ghost', 'exam-setting-btn', exam.batchMode && 'on']}
                    disabled={exam.submitted || exam.settings.mode === 'exam' || exam.settings.mode === 'recite'}
                    title="每 5 题一组，整组确认后统一判分；切换会清空本次已揭晓状态"
                    onClick={() => toggleBatchMode(!exam.batchMode)}>
                    批量判分
                  </button>
                  <button class={['ghost', 'exam-setting-btn', compact.value && 'on']}
                    title="收紧题干行距和选项留白" onClick={toggleCompact}>
                    紧凑
                  </button>
                  {!exam.submitted && (exam.settings.mode === 'practice' || exam.settings.mode === 'review')
                    ? (
                      <label class="exam-auto-next" title="单选 / 判断答对，或手动确认后答对时，自动平滑滚动到下一题">
                        <input
                          type="checkbox"
                          checked={autoNext.value}
                          onChange={(e) => {
                            const checked = (e.target as HTMLInputElement).checked
                            setAutoNext(checked)
                            if (!checked) cancelAutoNext()
                          }}
                        />
                        <span>答对自动下一题</span>
                      </label>
                    )
                    : null}
                </div>
              </details>
              {!exam.submitted && exam.settings.createsRecord
                ? <button class="primary" onClick={() => void doSubmit()}>交卷</button>
                : null}
            </div>
          </header>
          {exam.draftError ? <div class="exam-note err exam-draft-err">{exam.draftError}</div> : null}
          {exam.remoteNote ? <div class="exam-note exam-draft-err">{exam.remoteNote}</div> : null}
          {aiQuestion.value
            ? <AiExplainDialog question={aiQuestion.value} onClose={() => { aiQuestion.value = null }} />
            : null}
          {(() => {
            const uid = Number(Object.keys(exam.draftConflicts)[0] ?? Number.NaN)
            if (!Number.isFinite(uid)) return null
            const idx = exam.questions.findIndex((q) => q._uid === uid)
            return (
              <div class="exam-note exam-conflict">
                <span>第 {idx + 1} 题的云端草稿有更新，保留本机还是使用云端？</span>
                <button class="ghost sm" onClick={() => void resolveDraftConflict(uid, false)}>保留本机</button>
                <button class="ghost sm" onClick={() => void resolveDraftConflict(uid, true)}>使用云端</button>
              </div>
            )
          })()}
          {exam.submitted ? report() : taking()}
        </div>
      )
    }
  },
})

function round1(n: number): string {
  return Number.isInteger(n) ? String(n) : n.toFixed(1)
}

function escText(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
}
