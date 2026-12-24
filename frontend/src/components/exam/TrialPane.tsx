import { computed, defineComponent, ref, watch, type PropType } from 'vue'
import { isAnswered, judgeOne, newResponse } from '../../features/exam/exam'
import { renderMaterial, renderRich, renderStem } from '../../shared/render/markdown'
import { currentQuestions, focusQuestion, state, TYPE_LABEL } from '../../features/editor/paper-store'
import { answerText } from '../../shared/render/qview'
import type { Question } from '../../types'
import { useAnswerBlock } from './AnswerBlock'

const TrialAnswer = defineComponent({
  props: { question: { type: Object as PropType<Question>, required: true } },
  setup(props) {
    const q = props.question
    // 规格正在输入时空数可能暂时很大，按需展开后面的输入框。
    const response = ref(newResponse(q, 100))
    const checked = ref(false)
    const AnswerBlock = useAnswerBlock(() => response.value)
    watch(response, () => { checked.value = false }, { deep: true })
    const result = computed(() => checked.value ? judgeOne(q, response.value) : null)
    return () => {
      const r = result.value
      const verdict = !r ? '' : r.pending ? '待补答案' : r.pendingReview ? '待人工评分'
        : r.correct ? '回答正确' : r.partial ? '部分正确' : '回答错误'
      return (
        <>
          <AnswerBlock q={q} />
          <div class="trial-actions">
            <button class="primary" disabled={!isAnswered(q, response.value)}
              onClick={() => { checked.value = true }}>检查答案</button>
          </div>
          {r && (
            <section class="trial-result" role="status">
              <strong>{verdict}{!r.pending && !r.pendingReview && r.full > 0
                ? ` · ${Number(r.earned.toFixed(2))} / ${r.full} 分` : ''}</strong>
              {q.answer && <div>参考答案{q.type === 'subjective'
                ? <div innerHTML={renderRich(q.answer)} />
                : <div>{answerText(q.type, q.answer)}</div>}</div>}
              {q.analysis && <div>解析<div innerHTML={renderRich(q.analysis)} /></div>}
            </section>
          )}
        </>
      )
    }
  },
})

export default defineComponent({
  name: 'TrialPane',
  props: { wide: Boolean },
  emits: { width: (_wide: boolean) => true },
  setup(props, { emit }) {
    const questions = computed(() => currentQuestions().filter(q => !q.disabled))
    const index = computed(() => {
      const i = questions.value.findIndex(q => q._uid === state.focused)
      return i < 0 && state.focused == null ? 0 : i
    })
    const current = computed(() => questions.value[index.value])
    const revision = ref(0)
    const jump = (i: number) => {
      const q = questions.value[i]
      if (q) focusQuestion(currentQuestions().indexOf(q))
    }
    // 作答规格和选项变更会使旧配对、空格或选项键失效。
    watch(() => {
      const q = current.value
      return q && [q._uid, q.type, q.material, q.stem, q.options, q.answer, q.responseSpec, q.responseJson, q.gradingSpec, q.gradingJson]
    }, () => { revision.value++ }, { deep: true })
    return () => {
      const q = current.value
      const i = index.value
      return (
        <>
          <div class="trial-tools">
            <button class="ghost sm" disabled={i <= 0} onClick={() => jump(i - 1)}>上一题</button>
            <span>{q ? i + 1 : 0} / {questions.value.length}</span>
            <button class="ghost sm" disabled={i + 1 >= questions.value.length} onClick={() => jump(i + 1)}>下一题</button>
            <div class="seg">
              <button class={['seg-btn', !props.wide && 'on']} aria-pressed={!props.wide} onClick={() => emit('width', false)}>窄屏</button>
              <button class={['seg-btn', props.wide && 'on']} aria-pressed={props.wide} onClick={() => emit('width', true)}>宽屏</button>
            </div>
          </div>
          <div class={['ppane', 'paper', 'trial-pane', props.wide && 'wide']} key={q?._uid}>
            {q ? (
              <article class="pv-q">
                <div class="pv-tagrow">
                  <span class="pv-no">{i + 1}.</span><span class="pv-tag">{TYPE_LABEL[q.type]}</span>
                  <button class="ghost sm" onClick={() => { revision.value++ }}>重做</button>
                </div>
                {q.material && <details open><summary>共用材料</summary><div innerHTML={renderMaterial(q.material)} /></details>}
                <div class="pv-stem" innerHTML={renderStem(q.stem) || '请先填写题干'} />
                <TrialAnswer key={revision.value} question={q} />
                <p class="mini-hint">仅按 Web 练习规则试答，切题后清空，不写入学习记录。</p>
              </article>
            ) : <p class="pv-empty">{questions.value.length ? '当前题已禁用，可切换到下一题' : '没有可试答的题目'}</p>}
          </div>
        </>
      )
    }
  },
})
