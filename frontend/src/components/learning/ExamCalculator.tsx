import { defineComponent, ref } from 'vue'
import type { PropType } from 'vue'
import { evaluateArithmetic } from '../../shared/domain/calculator'

const KEYS = [
  ['C', '(', ')', '÷'],
  ['7', '8', '9', '×'],
  ['4', '5', '6', '−'],
  ['1', '2', '3', '+'],
  ['0', '.', '⌫', '='],
] as const

/**
 * 数学卷计算器面板：只在卷配置 `calculator: true` 时由学习端挂载。
 * 纯本地四则运算，不联网、不写答案或草稿。
 */
export default defineComponent({
  name: 'ExamCalculator',
  props: {
    onClose: { type: Function as PropType<() => void>, required: true },
  },
  setup(props) {
    const expr = ref('')
    const output = ref('')
    const error = ref(false)

    const reset = () => {
      expr.value = ''
      output.value = ''
      error.value = false
    }

    const press = (key: string) => {
      if (key === 'C') { reset(); return }
      if (key === '⌫') {
        expr.value = expr.value.slice(0, -1)
        return
      }
      if (key === '=') {
        const result = evaluateArithmetic(expr.value)
        if (result.ok && result.value !== undefined) {
          output.value = String(result.value)
          error.value = false
        } else {
          output.value = result.error ?? '算式格式有误'
          error.value = true
        }
        return
      }
      const isOperator = key === '+' || key === '−' || key === '×' || key === '÷'
      if (isOperator && /[+−×÷]$/.test(expr.value)) {
        expr.value = expr.value.slice(0, -1) + key
        return
      }
      expr.value += key
    }

    return () => (
      <section class="le-calc" role="dialog" aria-label="计算器">
        <div class="le-calc-head">
          <b>计算器</b>
          <span class="mini-hint">仅本地演算，不进入答案</span>
          <button type="button" class="ghost sm le-calc-close" aria-label="关闭计算器" onClick={props.onClose}>关闭</button>
        </div>
        <input
          class="le-calc-expr"
          type="text"
          inputmode="text"
          aria-label="计算器算式"
          placeholder="输入算式，如 (12+8)×3"
          value={expr.value}
          onInput={(e) => {
            expr.value = (e.target as HTMLInputElement).value
            error.value = false
          }}
        />
        <output class={['le-calc-result', error.value && 'is-error']} role="status" aria-live="polite">
          {output.value || ' '}
        </output>
        <div class="le-calc-keys">
          {KEYS.flat().map((key) => (
            <button
              type="button"
              key={key}
              class={['le-calc-key', key === '=' && 'is-equal', (key === 'C' || key === '⌫') && 'is-clear']}
              aria-label={key === '⌫' ? '退格' : key === '=' ? '等于' : key}
              onClick={() => press(key)}
            >
              {key}
            </button>
          ))}
        </div>
      </section>
    )
  },
})
