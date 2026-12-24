import { defineComponent, nextTick, ref, watch } from 'vue'
import {
  autoNext, closeExamSetup, examSetup, setAutoNext, startConfiguredExam,
} from '../../features/exam/exam'
import { currentQuestions } from '../../features/editor/paper-store'
import type { SessionPreset } from '../../features/exam/session'

type SheetPreset = Extract<SessionPreset, 'paper_practice' | 'paper_exam' | 'recite'>
type FeedbackMode = 'immediate' | 'after_confirm'

/**
 * 当前整卷的开考配置。只提供 paper_practice / paper_exam / recite 三种来源；
 * 错题、收藏、到期复习仍从各自的动态入口直接开考，不经过这里。
 */
export default defineComponent({
  name: 'ExamSetupDialog',
  setup() {
    const preset = ref<SheetPreset>('paper_practice')
    const order = ref<'paper' | 'random'>('paper')
    const countMode = ref<'all' | 'custom'>('all')
    const customCount = ref(1)
    const feedback = ref<FeedbackMode>('immediate')
    const autoAdvance = ref(autoNext.value)
    const error = ref('')
    const dialogRef = ref<HTMLDivElement | null>(null)

    const availableCount = () => currentQuestions().filter((q) => !q.disabled).length

    watch(
      () => examSetup.open,
      async (open) => {
        if (!open) return
        // 每次从普通入口打开都回到默认：即时练习 / 原顺序 / 全部 / 立即判题。
        preset.value = 'paper_practice'
        order.value = 'paper'
        countMode.value = 'all'
        customCount.value = 1
        feedback.value = 'immediate'
        autoAdvance.value = autoNext.value
        error.value = ''
        await nextTick()
        dialogRef.value?.focus()
      },
    )

    const cancel = () => closeExamSetup()

    const start = () => {
      const total = availableCount()
      const count = countMode.value === 'all' ? 0 : Number(customCount.value)
      if (countMode.value === 'custom'
        && (!Number.isInteger(count) || count < 1 || count > total)) {
        error.value = `题量必须是 1–${total} 之间的整数`
        return
      }
      if (preset.value === 'paper_practice') setAutoNext(autoAdvance.value)
      const started = startConfiguredExam({
        preset: preset.value,
        order: order.value,
        count,
        feedback: feedback.value,
      })
      if (started) closeExamSetup()
    }

    const onKeydown = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return
      e.preventDefault()
      e.stopPropagation()
      cancel()
    }

    return () => {
      if (!examSetup.open) return null
      const total = availableCount()
      return (
        <div
          class="modal-mask exam-setup-mask"
          onPointerdown={(e) => { if (e.target === e.currentTarget) cancel() }}
        >
          <div
            ref={dialogRef}
            class="modal exam-setup-dialog"
            role="dialog"
            aria-modal="true"
            aria-labelledby="exam-setup-title"
            tabindex={-1}
            onKeydown={onKeydown}
          >
            <h3 class="exam-setup-head">
              <span id="exam-setup-title">开考设置</span>
              <button class="icon-btn" title="取消（Esc）" aria-label="关闭开考设置" onClick={cancel}>×</button>
            </h3>

            <div class="mbody exam-setup-body">
              <label class="exam-setup-field">
                <span class="k">模板</span>
                <select
                  class="field"
                  data-exam-setup-preset
                  value={preset.value}
                  onChange={(e) => { preset.value = (e.target as HTMLSelectElement).value as SheetPreset }}
                >
                  <option value="paper_practice">练习</option>
                  <option value="paper_exam">考试</option>
                  <option value="recite">背题</option>
                </select>
              </label>

              <div class="exam-setup-grid">
                <label class="exam-setup-field">
                  <span class="k">顺序</span>
                  <select
                    class="field"
                    data-exam-setup-order
                    value={order.value}
                    onChange={(e) => { order.value = (e.target as HTMLSelectElement).value as 'paper' | 'random' }}
                  >
                    <option value="paper">原顺序</option>
                    <option value="random">随机顺序</option>
                  </select>
                </label>
                <label class="exam-setup-field">
                  <span class="k">题量</span>
                  <select
                    class="field"
                    data-exam-setup-count-mode
                    value={countMode.value}
                    onChange={(e) => { countMode.value = (e.target as HTMLSelectElement).value as 'all' | 'custom' }}
                  >
                    <option value="all">全部（{total} 题）</option>
                    <option value="custom">指定题量</option>
                  </select>
                </label>
              </div>

              {countMode.value === 'custom'
                ? (
                  <label class="exam-setup-field exam-setup-count">
                    <span class="k">实际开考</span>
                    <span class="count-input">
                      <input
                        class="field"
                        data-exam-setup-count
                        type="number"
                        min={1}
                        max={total}
                        step={1}
                        value={customCount.value}
                        onInput={(e) => {
                          customCount.value = Number((e.target as HTMLInputElement).value)
                          error.value = ''
                        }}
                      />
                      <span>/ {total} 题（洗牌或排序后截取）</span>
                    </span>
                  </label>
                )
                : null}

              {preset.value === 'paper_practice'
                ? (
                  <div class="exam-setup-practice">
                    <label class="exam-setup-field">
                      <span class="k">判题方式</span>
                      <select
                        class="field"
                        data-exam-setup-feedback
                        value={feedback.value}
                        onChange={(e) => { feedback.value = (e.target as HTMLSelectElement).value as FeedbackMode }}
                      >
                        <option value="immediate">选择后立即判题</option>
                        <option value="after_confirm">点「确认本题」</option>
                      </select>
                      <span class="hint">立即判题仅适用于单选 / 判断；多选、填空等仍需确认。</span>
                    </label>
                    <label class="exam-setup-check">
                      <input
                        type="checkbox"
                        data-exam-setup-auto-next
                        checked={autoAdvance.value}
                        onChange={(e) => { autoAdvance.value = (e.target as HTMLInputElement).checked }}
                      />
                      <span>答对后自动下一题</span>
                    </label>
                  </div>
                )
                : null}

              <div class="hint exam-setup-note">
                {preset.value === 'paper_exam'
                  ? '考试交卷前不能查看答案或解析。'
                  : preset.value === 'recite'
                    ? '背题直接显示答案与解析，不写成绩或复习记录。'
                    : '练习会保存作答与成绩；随机顺序只影响本次题集，不会改动卷面。'}
              </div>
              {error.value ? <div class="exam-setup-error" role="alert">{error.value}</div> : null}
            </div>

            <div class="mfoot">
              <button class="ghost" onClick={cancel}>取消</button>
              <button class="primary" data-exam-setup-start onClick={start}>
                {preset.value === 'paper_exam' ? '开始考试' : preset.value === 'recite' ? '开始背题' : '开始练习'}
              </button>
            </div>
          </div>
        </div>
      )
    }
  },
})
