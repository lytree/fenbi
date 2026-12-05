import { computed, defineComponent, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { api } from '../api'
import {
  LESSON_PREVIEW_LAYOUTS, LESSON_SCRIPT_MODES, defaultLessonSteps, lessonOptionText, lessonScriptText,
  visibleSteps,
} from '../lesson'
import type { LessonStep, LessonStepType } from '../lesson'
import { lessonPlayer, closeLesson } from '../lesson-player'
import type { LessonTarget } from '../lesson-player'
import { renderMaterial, renderStem } from '../markdown'
import { answerText } from '../qview'
import { esc } from '../util'

const STEP_LABEL: Record<LessonStepType, string> = {
  STEM: '题干',
  CONDITION: '条件',
  OPTION: '选项',
  ANSWER: '答案',
  ANALYSIS: '解析',
  KEY_POINT: '重点',
  FREE: '自由页',
}

const SCRIPT_MODE_LABEL: Record<string, string> = {
  full: '讲稿全文',
  key: '仅重点',
  none: '隐藏讲稿',
}

const LAYOUT_LABEL: Record<string, string> = {
  focus: '专注',
  original: '原文',
  teleprompter: '提词',
}

const optionFor = (target: LessonTarget, key: string): string => {
  const text = lessonOptionText(target, key)
  return text || key
}

/**
 * 讲解播放器：照 Android `LessonPlayerActivity` 的「PPT 式分步翻页」，
 * 只读服务端脚本；目录、重点跳步、讲稿三档与三种版式都在这里。
 */
export default defineComponent({
  name: 'LessonPlayer',
  setup() {
    const script = ref<ReturnType<typeof defaultLessonSteps> | null>(null)
    const loading = ref(false)
    const error = ref('')
    const index = ref(0)
    const scriptMode = ref<'full' | 'key' | 'none'>('full')
    const layout = ref<'focus' | 'original' | 'teleprompter'>('focus')
    const catalogOpen = ref(false)

    const target = computed(() => lessonPlayer.target)
    const steps = computed<LessonStep[]>(() => {
      if (script.value) return visibleSteps({ version: 1, questionId: 0, contentVersion: '', updatedAt: 0, steps: script.value })
      return target.value ? defaultLessonSteps(target.value) : []
    })
    const current = computed(() => steps.value[index.value] ?? null)

    const load = async (t: LessonTarget | null) => {
      index.value = 0
      error.value = ''
      script.value = null
      if (!t) return
      loading.value = true
      try {
        const res = t.gid
          ? await api.lessonScriptByGid(t.gid)
          : t.id
            ? await api.lessonScript(t.id)
            : { script: null }
        script.value = res.script?.steps ?? null
      } catch (e) {
        error.value = e instanceof Error ? e.message : '读取讲解脚本失败'
      } finally {
        loading.value = false
      }
    }

    watch(() => lessonPlayer.target, (t) => { void load(t) }, { immediate: true })
    watch(steps, () => {
      if (index.value >= steps.value.length) index.value = Math.max(0, steps.value.length - 1)
    })

    const stepText = (step: LessonStep): string => {
      const q = target.value
      if (!q) return step.text
      switch (step.type) {
        case 'STEM': return step.text || q.stem
        case 'CONDITION': return step.text
        case 'OPTION': return step.text || optionFor(q, step.optionKey)
        case 'ANSWER': return step.text || answerText(q.type, q.answer)
        case 'ANALYSIS': return step.text || q.analysis
        case 'KEY_POINT': return step.text || q.keywords || ''
        default: return step.text
      }
    }

    const stepHtml = (step: LessonStep): string => {
      const text = stepText(step)
      const body = step.type === 'OPTION' && !step.text
        ? esc(text)
        : renderStem(text) || '<span class="pv-ph">（这一步还没有内容）</span>'
      return body
    }

    const next = () => { if (index.value < steps.value.length - 1) index.value += 1 }
    const prev = () => { if (index.value > 0) index.value -= 1 }
    const jump = (i: number) => { index.value = i; catalogOpen.value = false }
    const nextKeyPoint = () => {
      const i = steps.value.findIndex((s, k) => k > index.value && s.isKeyPoint)
      if (i >= 0) index.value = i
    }
    const hasNextKeyPoint = computed(() => steps.value.some((s, k) => k > index.value && s.isKeyPoint))

    const onKey = (e: KeyboardEvent) => {
      if (!lessonPlayer.open) return
      if (e.key === 'Escape') { e.preventDefault(); closeLesson(); return }
      if (e.key === 'ArrowRight' || e.key === 'PageDown' || e.key === ' ') { e.preventDefault(); next() }
      if (e.key === 'ArrowLeft' || e.key === 'PageUp') { e.preventDefault(); prev() }
    }

    onMounted(() => window.addEventListener('keydown', onKey))
    onBeforeUnmount(() => window.removeEventListener('keydown', onKey))

    const hero = () => {
      const step = current.value
      const q = target.value
      if (!step || !q) return null
      return (
        <div class={['lp-stage', `layout-${layout.value}`]}>
          <div class="lp-slide">
            <div class="lp-slide-head">
              <span class="lp-step-type">{STEP_LABEL[step.type]}</span>
              <span class="lp-step-title">{step.title || `第 ${index.value + 1} 步`}</span>
              {step.isKeyPoint ? <span class="lp-key" title="重点步骤">★ 重点</span> : null}
              <span class="lp-page">{index.value + 1} / {steps.value.length}</span>
            </div>

            {step.showMaterial && q.material.trim()
              ? (
                <details class="lp-material" open>
                  <summary>材料</summary>
                  <div innerHTML={renderMaterial(q.material)}></div>
                </details>
              )
              : null}

            <div class={['lp-body', `is-${step.type.toLowerCase()}`]} innerHTML={stepHtml(step)}></div>

            {step.showAnswer && step.type !== 'ANSWER' && step.type !== 'ANALYSIS'
              ? (
                <div class="lp-answer">
                  <span class="k">参考答案</span>
                  <span class="v">{answerText(q.type, q.answer) || '待补'}</span>
                </div>
              )
              : null}

            {step.type === 'OPTION' && step.showAnswer
              ? <div class="lp-hint">这一页引用选项 {step.optionKey || '—'}，可对照题干判断。</div>
              : null}
          </div>

          {scriptMode.value !== 'none'
            ? (
              <aside class="lp-script">
                <div class="lp-script-h">
                  <span>{SCRIPT_MODE_LABEL[scriptMode.value]}</span>
                </div>
                <div class="lp-script-body" innerHTML={renderStem(lessonScriptText(step, scriptMode.value)) || '<span class="pv-ph">这一步还没有讲稿</span>'}></div>
              </aside>
            )
            : null}
        </div>
      )
    }

    return () => {
      if (!lessonPlayer.open || !target.value) return null
      const q = target.value
      return (
        <div class="lp-root" role="dialog" aria-modal="true" aria-label="单题讲解">
          <header class="lp-bar">
            <div class="lp-brand">
              <span class="lp-logo">讲</span>
              <div class="lp-brand-text">
                <b>单题人工讲解</b>
                <span>{q.stem.trim() ? `${q.stem.slice(0, 28)}${q.stem.length > 28 ? '…' : ''}` : '（题干为空）'}</span>
              </div>
            </div>

            <div class="lp-controls">
              <div class="seg">
                {LESSON_SCRIPT_MODES.map((m) => (
                  <button
                    class={['seg-btn', scriptMode.value === m && 'on']}
                    key={m}
                    onClick={() => { scriptMode.value = m }}
                  >
                    {SCRIPT_MODE_LABEL[m]}
                  </button>
                ))}
              </div>
              <div class="seg">
                {LESSON_PREVIEW_LAYOUTS.map((l) => (
                  <button
                    class={['seg-btn', layout.value === l && 'on']}
                    key={l}
                    onClick={() => { layout.value = l }}
                  >
                    {LAYOUT_LABEL[l]}
                  </button>
                ))}
              </div>
              <button
                class={['ghost sm', catalogOpen.value && 'on']}
                onClick={() => { catalogOpen.value = !catalogOpen.value }}
              >
                目录
              </button>
              <button class="ghost sm" onClick={closeLesson}>关闭</button>
            </div>
          </header>

          <main class="lp-main">
            {loading.value ? <div class="lp-empty">读取讲解脚本…</div> : null}
            {!loading.value && error.value ? <div class="lp-empty">{error.value}</div> : null}
            {!loading.value && !error.value && !steps.value.length
              ? <div class="lp-empty">这份讲解还没有可见步骤</div>
              : null}
            {!loading.value && !error.value ? hero() : null}

            {catalogOpen.value
              ? (
                <aside class="lp-catalog">
                  <div class="lp-catalog-h">讲解目录</div>
                  {steps.value.map((step, i) => (
                    <button
                      key={step.stepId}
                      class={['lp-cat-item', i === index.value && 'on']}
                      onClick={() => jump(i)}
                    >
                      <span class="n">{i + 1}</span>
                      <span class="t">{step.title || STEP_LABEL[step.type]}</span>
                      {step.isKeyPoint ? <span class="star">★</span> : null}
                    </button>
                  ))}
                </aside>
              )
              : null}
          </main>

          <footer class="lp-foot">
            <button class="ghost" disabled={index.value <= 0} onClick={prev}>← 上一步</button>
            <span class="lp-progress">
              {steps.value.map((s, i) => (
                <i
                  key={s.stepId}
                  class={[i === index.value && 'on', s.isKeyPoint && 'key']}
                  title={s.isKeyPoint ? '重点步骤' : `第 ${i + 1} 步`}
                  onClick={() => jump(i)}
                ></i>
              ))}
            </span>
            <button
              class="ghost"
              disabled={!hasNextKeyPoint.value}
              title={hasNextKeyPoint.value ? '跳到下一个重点步骤' : '后面没有重点步骤了'}
              onClick={nextKeyPoint}
            >
              下一重点
            </button>
            <button class="primary" disabled={index.value >= steps.value.length - 1} onClick={next}>下一步 →</button>
          </footer>
        </div>
      )
    }
  },
})
