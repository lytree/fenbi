import { computed, defineComponent, ref, watch } from 'vue'
import { clientApi as api, serverMode } from '../../shared/api/client-api'
import {
  defaultLessonSteps, lessonScriptText, visibleSteps,
  type LessonScript, type LessonStep,
} from '../../features/lesson/lesson'
import { lessonPlayer, closeLesson } from '../../features/lesson/lesson-player'
import { lessonStepText, questionNumber } from '../../features/lesson/lesson-deck'
import { renderMaterial, renderStem, plain } from '../../shared/render/markdown'
import { answerText, optionListHtml } from '../../shared/render/qview'
import SlideFrame from './SlideFrame'
import { annotationHref } from '../../features/annotation/annotation-route'
import { currentSheet } from '../../features/editor/paper-store'

const STEP_LABEL: Record<LessonStep['type'], string> = {
  STEM: '题干',
  CONDITION: '条件',
  OPTION: '选项',
  ANSWER: '答案',
  ANALYSIS: '解析',
  KEY_POINT: '重点',
  FREE: '自由页',
}

interface ScriptEntry {
  status: 'loading' | 'ready' | 'error'
  script: LessonScript | null
  error?: string
}

/**
 * 题目 PPT：按题读取已保存讲稿，没保存时用题干 / 选项 / 答案 / 解析生成大纲。
 * 支持单题与整套题；切题时保留本题已经到达的步骤，返回上一题可继续讲解。
 */
export default defineComponent({
  name: 'LessonPlayer',
  setup() {
    const index = ref(0)
    const scriptMode = ref<'full' | 'key' | 'none'>('full')
    const layout = ref<'focus' | 'original' | 'teleprompter'>('focus')
    const catalogOpen = ref(false)
    const entries = ref<Record<number, ScriptEntry>>({})
    const positions = new Map<number, number>()
    let session = 0

    const questionIndex = computed(() => lessonPlayer.questionIndex)
    const question = computed(() => lessonPlayer.questions[questionIndex.value] ?? null)
    const entry = computed(() => entries.value[questionIndex.value])
    const loading = computed(() => entry.value?.status === 'loading')
    const loadError = computed(() => entry.value?.status === 'error' ? entry.value.error || '读取讲解脚本失败' : '')

    const steps = computed<LessonStep[]>(() => {
      const q = question.value
      if (!q || !entry.value || entry.value.status === 'loading') return []
      if (entry.value.status === 'ready' && entry.value.script) return visibleSteps(entry.value.script)
      // 接口失败也不能让整道题无法讲解：退回本地题干 / 答案大纲，并在页内提示。
      return defaultLessonSteps(q)
    })
    const current = computed(() => steps.value[index.value] ?? null)
    const nextStep = computed(() => steps.value[index.value + 1] ?? null)
    const isLastStep = computed(() => index.value >= steps.value.length - 1)
    const hasNextQuestion = computed(() => questionIndex.value < lessonPlayer.questions.length - 1)
    const hasPrevQuestion = computed(() => questionIndex.value > 0)

    const clampIndex = () => {
      // 切题时可能故意请求「上一题最后一步」；等脚本与步骤就绪后再截断。
      if (loading.value) return
      const max = Math.max(0, steps.value.length - 1)
      if (index.value > max) index.value = max
      if (index.value < 0) index.value = 0
    }

    const loadQuestion = async (qIndex: number, force = false) => {
      const q = lessonPlayer.questions[qIndex]
      if (!q || !lessonPlayer.open) return
      const old = entries.value[qIndex]
      if (!force && (old?.status === 'loading' || old?.status === 'ready')) return
      const token = session
      entries.value = {
        ...entries.value,
        [qIndex]: { status: 'loading', script: null },
      }
      // 没有数字 id / gid 的新题不能请求脚本，直接使用当前题目内容生成大纲。
      if (!q.gid && !q.id) {
        entries.value = {
          ...entries.value,
          [qIndex]: { status: 'ready', script: null },
        }
        return
      }
      try {
        // 局域网模式下 gid 可能只是发布后的服务端身份，本机脚本仍挂在数字 id 上；
        // 中心服务端的记录详情则可能没有本地 id，必须优先用 gid。
        const res = serverMode()
          ? q.gid
            ? await api.lessonScriptByGid(q.gid)
            : q.id
              ? await api.lessonScript(q.id)
              : { script: null }
          : q.id
            ? await api.lessonScript(q.id)
            : q.gid
              ? await api.lessonScriptByGid(q.gid)
              : { script: null }
        if (token !== session || !lessonPlayer.open) return
        entries.value = {
          ...entries.value,
          [qIndex]: { status: 'ready', script: res.script ?? null },
        }
      } catch (e) {
        if (token !== session || !lessonPlayer.open) return
        entries.value = {
          ...entries.value,
          [qIndex]: {
            status: 'error',
            script: null,
            error: e instanceof Error ? e.message : '读取讲解脚本失败',
          },
        }
      }
    }

    watch(() => lessonPlayer.open, (open, wasOpen) => {
      if (open && !wasOpen) {
        session += 1
        entries.value = {}
        positions.clear()
        index.value = 0
        catalogOpen.value = false
        void loadQuestion(questionIndex.value)
      } else if (!open) {
        session += 1
      }
    }, { immediate: true })

    watch(questionIndex, (to, from) => {
      if (!lessonPlayer.open) return
      if (Number.isInteger(from)) positions.set(from, index.value)
      index.value = positions.get(to) ?? 0
      void loadQuestion(to)
    })

    watch(steps, clampIndex)
    watch(index, (value) => {
      if (lessonPlayer.open) positions.set(questionIndex.value, value)
    })

    const selectQuestion = (qIndex: number) => {
      if (qIndex === questionIndex.value) return
      positions.set(questionIndex.value, index.value)
      lessonPlayer.questionIndex = qIndex
    }

    const jump = (stepIndex: number) => {
      if (!steps.value.length) return
      index.value = Math.min(Math.max(stepIndex, 0), steps.value.length - 1)
      catalogOpen.value = false
    }

    const next = () => {
      if (loading.value) return
      if (index.value < steps.value.length - 1) {
        index.value += 1
        return
      }
      if (hasNextQuestion.value) selectQuestion(questionIndex.value + 1)
    }

    const prev = () => {
      if (loading.value) return
      if (index.value > 0) {
        index.value -= 1
        return
      }
      if (hasPrevQuestion.value) {
        // 从下一题第一页连续后退时，应落到上一题最后一步，而不是回到它的开头。
        positions.set(questionIndex.value - 1, Number.MAX_SAFE_INTEGER)
        selectQuestion(questionIndex.value - 1)
      }
    }

    const nextKeyPoint = () => {
      const hit = steps.value.findIndex((s, i) => i > index.value && s.isKeyPoint)
      if (hit >= 0) jump(hit)
    }
    const canNextKey = computed(() => steps.value.some((s, i) => i > index.value && s.isKeyPoint))

    const answerHtml = (step: LessonStep): string => {
      const q = question.value
      if (!q) return ''
      const raw = step.type === 'ANSWER' && (!step.text || step.text.trim() === q.answer.trim())
        ? answerText(q.type, q.answer)
        : lessonStepText(q, step)
      return renderStem(raw)
    }

    const stepBodyHtml = (step: LessonStep): string => {
      const q = question.value
      if (!q) return ''
      if (step.type === 'OPTION' && step.optionKey) {
        const option = q.options.find(o => o.key.toUpperCase() === step.optionKey.toUpperCase())
        if (option) {
          const optionHtml = optionListHtml({ ...q, options: [option] })
          const custom = step.text.trim() && step.text.trim() !== option.text.trim()
            ? `<div class="lp-option-explain">${renderStem(step.text)}</div>`
            : ''
          return `${optionHtml}${custom}`
        }
      }
      const text = step.type === 'ANSWER' ? answerHtml(step) : lessonStepText(q, step)
      const body = step.type === 'ANSWER' ? text : renderStem(text)
      return body || '<span class="pv-ph">（这一步还没有内容）</span>'
    }

    const questionSubtitle = computed(() => {
      const q = question.value
      if (!q) return ''
      const number = questionNumber(q, questionIndex.value)
      const type = q.typeLabel || q.knowledge || ''
      const stem = plain(q.stem, 42)
      return [`第 ${number} 题`, type, stem].filter(Boolean).join(' · ')
    })

    const scriptText = computed(() => {
      const step = current.value
      return step ? lessonScriptText(step, scriptMode.value) : ''
    })

    const nextScriptText = computed(() => {
      if (!nextStep.value || scriptMode.value === 'none') return ''
      return lessonScriptText(nextStep.value, scriptMode.value)
    })

    const retry = () => {
      void loadQuestion(questionIndex.value, true)
    }

    return () => {
      const q = question.value
      const step = current.value
      const qIndex = questionIndex.value
      const number = q ? questionNumber(q, qIndex) : qIndex + 1
      const totalQuestions = lessonPlayer.questions.length
      const totalSteps = steps.value.length
      const canNext = !loading.value && totalSteps > 0 &&
        (!isLastStep.value || hasNextQuestion.value)
      const canPrev = !loading.value && (index.value > 0 || hasPrevQuestion.value)
      const nextLabel = isLastStep.value && hasNextQuestion.value ? '下一题 →' : '下一步 →'
      const prevLabel = index.value === 0 && hasPrevQuestion.value ? '← 上一题' : '← 上一步'

      return (
        <SlideFrame
          open={lessonPlayer.open && !!q}
          title={lessonPlayer.title}
          subtitle={questionSubtitle.value}
          questionIndex={qIndex}
          questionCount={totalQuestions}
          stepIndex={index.value}
          stepCount={totalSteps}
          stepTitles={steps.value.map(s => s.title || STEP_LABEL[s.type])}
          scriptMode={scriptMode.value}
          layout={layout.value}
          catalogOpen={catalogOpen.value}
          loading={loading.value}
          canPrev={canPrev}
          canNext={canNext}
          canNextKey={canNextKey.value}
          nextLabel={nextLabel}
          prevLabel={prevLabel}
          annotationHref={q?.gid ? annotationHref({
            paperGid: currentSheet()?.serverGid,
            questionGid: q.gid,
            step: index.value,
          }) : ''}
          onClose={closeLesson}
          onPrev={prev}
          onNext={next}
          onPrev-question={() => selectQuestion(qIndex - 1)}
          onNext-question={() => selectQuestion(qIndex + 1)}
          onNext-key={nextKeyPoint}
          onJump={jump}
          onToggle-catalog={() => { catalogOpen.value = !catalogOpen.value }}
          onUpdate:scriptMode={(mode) => { scriptMode.value = mode }}
          onUpdate:layout={(value) => { layout.value = value }}
          v-slots={{
            slide: () => {
              if (!q) return null
              if (loading.value) {
                return <div class="lp-empty" role="status">正在读取本题讲解…</div>
              }
              if (!step) {
                return (
                  <div class="lp-empty">
                    <p>这道题没有可显示的讲解步骤。</p>
                    {loadError.value
                      ? (
                        <p class="lp-load-error" role="alert">
                          <span>{loadError.value}</span>
                          <button type="button" class="ghost sm" onClick={retry}>重试读取</button>
                        </p>
                      )
                      : null}
                    {hasNextQuestion.value
                      ? <button type="button" class="primary sm" onClick={next}>看下一题</button>
                      : null}
                  </div>
                )
              }
              return (
                <div class="lp-slide-inner" key={`${qIndex}-${step.stepId}-${index.value}`}>
                  <div class="lp-slide-head">
                    <span class="lp-question-no">第 {number} 题</span>
                    <span class="lp-step-type">{STEP_LABEL[step.type]}</span>
                    <span class="lp-step-title">{step.title || `第 ${index.value + 1} 步`}</span>
                    {step.isKeyPoint ? <span class="lp-key">★ 重点</span> : null}
                    <span class="lp-page">{index.value + 1} / {totalSteps}</span>
                  </div>

                  {loadError.value
                    ? (
                      <div class="lp-load-warning" role="status">
                        <span>已使用题目默认大纲；保存的讲稿暂未读取。</span>
                        <button type="button" class="link-btn" onClick={retry}>重试</button>
                      </div>
                    )
                    : null}

                  {step.showMaterial && q.material.trim()
                    ? (
                      <details class="lp-material" open={step.type === 'STEM'}>
                        <summary>本题材料</summary>
                        <div class="lp-material-body" innerHTML={renderMaterial(q.material)}></div>
                      </details>
                    )
                    : null}

                  <div
                    class={['lp-body', `is-${step.type.toLowerCase()}`, step.type === 'ANSWER' && 'lp-answer-body']}
                    innerHTML={stepBodyHtml(step)}
                  ></div>

                  {step.showAnswer && step.type !== 'ANSWER' && step.type !== 'ANALYSIS'
                    ? (
                      <div class="lp-answer">
                        <span class="k">参考答案</span>
                        <div class="v" innerHTML={renderStem(answerText(q.type, q.answer) || '待补')}></div>
                      </div>
                    )
                    : null}

                  {step.type === 'OPTION' && step.showAnswer
                    ? <div class="lp-hint">当前讲解引用选项 {step.optionKey || '—'}，可结合原题判断。</div>
                    : null}
                </div>
              )
            },
            original: () => q
              ? (
                <div class="lp-original-inner">
                  <div class="lp-original-head">
                    <span>第 {number} 题</span>
                    <span>{q.typeLabel || '原题'}</span>
                  </div>
                  {q.material.trim()
                    ? (
                      <section class="lp-original-section">
                        <h3>材料</h3>
                        <div innerHTML={renderMaterial(q.material)}></div>
                      </section>
                    )
                    : null}
                  <section class="lp-original-section">
                    <h3>题干</h3>
                    <div innerHTML={renderStem(q.stem) || '<span class="pv-ph">（题干为空）</span>'}></div>
                  </section>
                  {q.options.length
                    ? (
                      <section class="lp-original-section">
                        <h3>选项</h3>
                        <div innerHTML={optionListHtml(q)}></div>
                      </section>
                    )
                    : null}
                </div>
              )
              : null,
            script: () => (
              <div class="lp-script-inner">
                <div class="lp-script-eyebrow">
                  {step ? `${STEP_LABEL[step.type]} · ${step.title || `第 ${index.value + 1} 步`}` : '讲解提词'}
                </div>
                <div
                  class="lp-script-body"
                  innerHTML={renderStem(scriptText.value) ||
                    '<span class="pv-ph">这一步没有显示讲稿。可在顶部切换为「讲稿全文」。</span>'}
                ></div>
                {nextStep.value
                  ? (
                    <div class="lp-next-cue">
                      <span class="lp-next-label">下一步 · {nextStep.value.title || STEP_LABEL[nextStep.value.type]}</span>
                      {nextScriptText.value
                        ? <div innerHTML={renderStem(nextScriptText.value)}></div>
                        : <span class="pv-ph">下一步暂无讲稿</span>}
                    </div>
                  )
                  : hasNextQuestion.value
                    ? <div class="lp-next-cue"><span class="lp-next-label">下一题</span></div>
                    : null}
              </div>
            ),
            catalog: () => (
              <div class="lp-catalog-inner">
                <div class="lp-catalog-h">题目（{qIndex + 1} / {totalQuestions}）</div>
                {totalQuestions > 1
                  ? (
                    <select
                      class="field lp-catalog-select"
                      aria-label="切换要讲解的题目"
                      value={String(qIndex)}
                      onChange={(e) => selectQuestion(Number((e.target as HTMLSelectElement).value))}
                    >
                      {lessonPlayer.questions.map((item, i) => (
                        <option value={i}>
                          {`第 ${questionNumber(item, i)} 题 · ${plain(item.stem, 24) || '题干为空'}`}
                        </option>
                      ))}
                    </select>
                  )
                  : null}
                <div class="lp-catalog-h">本题步骤</div>
                {steps.value.map((item, i) => (
                  <button
                    type="button"
                    key={item.stepId}
                    class={['lp-cat-item', i === index.value && 'on']}
                    aria-current={i === index.value ? 'step' : undefined}
                    onClick={() => jump(i)}
                  >
                    <span class="n">{i + 1}</span>
                    <span class="t">{item.title || STEP_LABEL[item.type]}</span>
                    <span class="cat-type">{STEP_LABEL[item.type]}</span>
                    {item.isKeyPoint ? <span class="star" aria-label="重点">★</span> : null}
                  </button>
                ))}
                {!loading.value && !steps.value.length
                  ? <div class="lp-catalog-empty">本题暂无可显示步骤</div>
                  : null}
              </div>
            ),
          }}
        />
      )
    }
  },
})
