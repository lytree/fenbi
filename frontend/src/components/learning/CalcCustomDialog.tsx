import { computed, defineComponent, ref } from 'vue'
import type { PropType } from 'vue'
import {
  CUSTOM_OPERATORS, DEFAULT_POWER_SPEC, DEFAULT_STANDARD_SPEC,
  describeSpec, loadCustomHistory, powerTitle, saveCustomHistory, standardTitle,
} from '../../features/exam/calc'
import type { CustomOperator, CustomSpec, PowerMode, SecondOperand } from '../../features/exam/calc'

type Tab = 'standard' | 'power'
type SecondMode = 'digits' | 'fixed' | 'range'
type BaseMode = 'digits' | 'range'

/**
 * 自定义题型弹层：标准运算 / 幂运算两页签，校验口径与小程序一致。
 * 确认后写入最近使用（最多 8 条，相同配置去重）。
 */
export default defineComponent({
  name: 'CalcCustomDialog',
  props: {
    initial: { type: Object as PropType<CustomSpec>, required: true },
    onClose: { type: Function as PropType<() => void>, required: true },
    onConfirm: { type: Function as PropType<(spec: CustomSpec) => void>, required: true },
  },
  setup(props) {
    const standard = props.initial.type === 'standard' ? props.initial : DEFAULT_STANDARD_SPEC
    const power = props.initial.type === 'power' ? props.initial : DEFAULT_POWER_SPEC

    const tab = ref<Tab>(props.initial.type)
    const firstDigits = ref(standard.type === 'standard' ? standard.firstDigits : 2)
    const operators = ref<CustomOperator[]>(standard.type === 'standard' ? [...standard.operators] : ['+'])
    const secondMode = ref<SecondMode>(standard.type === 'standard' ? standard.second.mode : 'digits')
    const secondDigits = ref(standard.type === 'standard' && standard.second.mode === 'digits' ? standard.second.digits : 2)
    const fixedText = ref(standard.type === 'standard' && standard.second.mode === 'fixed' ? String(standard.second.value) : '')
    const rangeMin = ref(standard.type === 'standard' && standard.second.mode === 'range' ? String(standard.second.min) : '')
    const rangeMax = ref(standard.type === 'standard' && standard.second.mode === 'range' ? String(standard.second.max) : '')

    const baseDigits = ref(power.type === 'power' ? power.baseDigits : 2)
    const baseMode = ref<BaseMode>(power.type === 'power' && (power.baseMin != null || power.baseMax != null) ? 'range' : 'digits')
    const baseMin = ref(power.type === 'power' ? (power.baseMin?.toString() ?? '') : '')
    const baseMax = ref(power.type === 'power' ? (power.baseMax?.toString() ?? '') : '')
    const powerModes = ref<PowerMode[]>(power.type === 'power' ? [...power.modes] : ['square'])

    const error = ref('')
    const standardHistory = ref(loadCustomHistory('standard'))
    const powerHistory = ref(loadCustomHistory('power'))
    const history = computed(() => tab.value === 'standard' ? standardHistory.value : powerHistory.value)

    const toggleOperator = (op: CustomOperator) => {
      if (operators.value.includes(op)) {
        if (operators.value.length <= 1) return
        operators.value = operators.value.filter((item) => item !== op)
      } else {
        operators.value = [...operators.value, op]
      }
      error.value = ''
    }

    const togglePowerMode = (mode: PowerMode) => {
      if (powerModes.value.includes(mode)) {
        if (powerModes.value.length <= 1) return
        powerModes.value = powerModes.value.filter((item) => item !== mode)
      } else {
        powerModes.value = [...powerModes.value, mode]
      }
      error.value = ''
    }

    const applySpec = (spec: CustomSpec) => {
      if (spec.type === 'standard') {
        tab.value = 'standard'
        firstDigits.value = spec.firstDigits
        operators.value = [...spec.operators]
        secondMode.value = spec.second.mode
        if (spec.second.mode === 'digits') secondDigits.value = spec.second.digits
        if (spec.second.mode === 'fixed') fixedText.value = String(spec.second.value)
        if (spec.second.mode === 'range') {
          rangeMin.value = String(spec.second.min)
          rangeMax.value = String(spec.second.max)
        }
      } else {
        tab.value = 'power'
        baseDigits.value = spec.baseDigits
        baseMode.value = spec.baseMin != null || spec.baseMax != null ? 'range' : 'digits'
        baseMin.value = spec.baseMin?.toString() ?? ''
        baseMax.value = spec.baseMax?.toString() ?? ''
        powerModes.value = [...spec.modes]
      }
      error.value = ''
    }

    const confirm = () => {
      error.value = ''
      if (tab.value === 'standard') {
        if (!operators.value.length) {
          error.value = '请至少选择一个运算符'
          return
        }
        let second: SecondOperand
        if (secondMode.value === 'digits') {
          second = { mode: 'digits', digits: secondDigits.value }
        } else if (secondMode.value === 'fixed') {
          const value = Number(fixedText.value)
          if (!Number.isInteger(value) || value < 1 || value > 999) {
            error.value = '请输入 1-999 之间的数字'
            return
          }
          second = { mode: 'fixed', value }
        } else {
          const min = Number(rangeMin.value)
          const max = Number(rangeMax.value)
          if (!Number.isInteger(min) || !Number.isInteger(max) || min < 10 || max > 9999 || min > max) {
            error.value = '请输入有效的 2-4 位数范围'
            return
          }
          second = { mode: 'range', min, max }
        }
        const spec: CustomSpec = {
          type: 'standard',
          firstDigits: firstDigits.value,
          operators: [...operators.value],
          second,
        }
        saveCustomHistory(spec)
        props.onConfirm(spec)
      } else {
        if (!powerModes.value.length) {
          error.value = '请至少选择一种幂次'
          return
        }
        let min: number | undefined
        let max: number | undefined
        if (baseMode.value === 'range') {
          const minText = baseMin.value.trim()
          const maxText = baseMax.value.trim()
          if (!minText && !maxText) {
            error.value = '请输入有效的底数范围'
            return
          }
          const minValue = minText ? Number(minText) : undefined
          const maxValue = maxText ? Number(maxText) : undefined
          const invalid = (value: number | undefined) => value != null && (!Number.isInteger(value) || value < 1 || value > 9999)
          if (invalid(minValue) || invalid(maxValue) || (minValue != null && maxValue != null && minValue > maxValue)) {
            error.value = '请输入有效的底数范围'
            return
          }
          min = minValue
          max = maxValue
        }
        const spec: CustomSpec = {
          type: 'power',
          baseDigits: baseDigits.value,
          baseMin: min,
          baseMax: max,
          modes: [...powerModes.value],
        }
        saveCustomHistory(spec)
        props.onConfirm(spec)
      }
    }

    return () => (
      <div class="lc-mask" role="presentation" onClick={(e) => {
        if (e.target === e.currentTarget) props.onClose()
      }}>
        <div class="lc-modal lc-modal-wide" role="dialog" aria-modal="true" aria-label="自定义题型">
          <header class="lc-modal-head">
            <h2>自定义题型</h2>
            <button class="lc-x" aria-label="关闭" onClick={() => props.onClose()}>×</button>
          </header>

          <div class="lc-tabs">
            <button class={tab.value === 'standard' ? 'on' : ''} onClick={() => { tab.value = 'standard'; error.value = '' }}>标准运算</button>
            <button class={tab.value === 'power' ? 'on' : ''} onClick={() => { tab.value = 'power'; error.value = '' }}>幂运算</button>
          </div>

          <div class="lc-modal-body">
            {tab.value === 'standard' ? (
              <>
                <div class="lc-field">
                  <span class="lc-field-label">第一个数</span>
                  <div class="lc-chips">
                    {[1, 2, 3, 4].map((digits) => (
                      <button
                        class={['lc-chip', firstDigits.value === digits && 'on']}
                        onClick={() => { firstDigits.value = digits }}
                      >{digits} 位数</button>
                    ))}
                  </div>
                </div>

                <div class="lc-field">
                  <span class="lc-field-label">运算符</span>
                  <div class="lc-chips">
                    {CUSTOM_OPERATORS.map((op) => (
                      <button
                        class={['lc-chip', operators.value.includes(op) && 'on']}
                        onClick={() => toggleOperator(op)}
                      >{op}</button>
                    ))}
                  </div>
                </div>

                <div class="lc-field">
                  <span class="lc-field-label">第二个数</span>
                  <div class="lc-chips">
                    <button class={['lc-chip', secondMode.value === 'digits' && 'on']} onClick={() => { secondMode.value = 'digits' }}>随机位数</button>
                    <button class={['lc-chip', secondMode.value === 'fixed' && 'on']} onClick={() => { secondMode.value = 'fixed' }}>固定数字</button>
                    <button class={['lc-chip', secondMode.value === 'range' && 'on']} onClick={() => { secondMode.value = 'range' }}>随机范围</button>
                  </div>
                </div>

                {secondMode.value === 'digits' ? (
                  <div class="lc-field">
                    <span class="lc-field-label">随机位数</span>
                    <div class="lc-chips">
                      {[1, 2, 3, 4].map((digits) => (
                        <button class={['lc-chip', secondDigits.value === digits && 'on']} onClick={() => { secondDigits.value = digits }}>{digits} 位数</button>
                      ))}
                    </div>
                  </div>
                ) : null}

                {secondMode.value === 'fixed' ? (
                  <label class="lc-field">
                    <span class="lc-field-label">固定数字</span>
                    <input
                      class="lc-input" type="number" min="1" max="999" placeholder="1-999 的整数"
                      value={fixedText.value} onInput={(e) => { fixedText.value = (e.target as HTMLInputElement).value }}
                    />
                  </label>
                ) : null}

                {secondMode.value === 'range' ? (
                  <div class="lc-field">
                    <span class="lc-field-label">随机范围</span>
                    <div class="lc-inline">
                      <input
                        class="lc-input" type="number" min="10" max="9999" placeholder="10"
                        value={rangeMin.value} onInput={(e) => { rangeMin.value = (e.target as HTMLInputElement).value }}
                      />
                      <span>~</span>
                      <input
                        class="lc-input" type="number" min="10" max="9999" placeholder="9999"
                        value={rangeMax.value} onInput={(e) => { rangeMax.value = (e.target as HTMLInputElement).value }}
                      />
                    </div>
                  </div>
                ) : null}

                <p class="lc-preview">{describeSpec({
                  type: 'standard',
                  firstDigits: firstDigits.value,
                  operators: operators.value,
                  second: secondMode.value === 'digits'
                    ? { mode: 'digits', digits: secondDigits.value }
                    : secondMode.value === 'fixed'
                      ? { mode: 'fixed', value: Number(fixedText.value) || 1 }
                      : { mode: 'range', min: Number(rangeMin.value) || 10, max: Number(rangeMax.value) || 99 },
                })}</p>
              </>
            ) : (
              <>
                <div class="lc-field">
                  <span class="lc-field-label">底数</span>
                  <div class="lc-chips">
                    <button class={['lc-chip', baseMode.value === 'digits' && 'on']} onClick={() => { baseMode.value = 'digits' }}>随机位数</button>
                    <button class={['lc-chip', baseMode.value === 'range' && 'on']} onClick={() => { baseMode.value = 'range' }}>随机范围</button>
                  </div>
                </div>

                {baseMode.value === 'digits' ? (
                  <div class="lc-field">
                    <span class="lc-field-label">随机位数</span>
                    <div class="lc-chips">
                      {[1, 2, 3, 4].map((digits) => (
                        <button class={['lc-chip', baseDigits.value === digits && 'on']} onClick={() => { baseDigits.value = digits }}>{digits} 位数</button>
                      ))}
                    </div>
                  </div>
                ) : (
                  <div class="lc-field">
                    <span class="lc-field-label">底数范围（可只填一端）</span>
                    <div class="lc-inline">
                      <input
                        class="lc-input" type="number" min="1" max="9999" placeholder="最小"
                        value={baseMin.value} onInput={(e) => { baseMin.value = (e.target as HTMLInputElement).value }}
                      />
                      <span>~</span>
                      <input
                        class="lc-input" type="number" min="1" max="9999" placeholder="最大"
                        value={baseMax.value} onInput={(e) => { baseMax.value = (e.target as HTMLInputElement).value }}
                      />
                    </div>
                  </div>
                )}

                <div class="lc-field">
                  <span class="lc-field-label">幂次</span>
                  <div class="lc-chips">
                    <button class={['lc-chip', powerModes.value.includes('square') && 'on']} onClick={() => togglePowerMode('square')}>平方</button>
                    <button class={['lc-chip', powerModes.value.includes('cube') && 'on']} onClick={() => togglePowerMode('cube')}>立方</button>
                  </div>
                </div>

                <p class="lc-preview">{powerTitle({
                  type: 'power',
                  baseDigits: baseDigits.value,
                  baseMin: baseMode.value === 'range' && baseMin.value ? Number(baseMin.value) : undefined,
                  baseMax: baseMode.value === 'range' && baseMax.value ? Number(baseMax.value) : undefined,
                  modes: powerModes.value,
                })}</p>
              </>
            )}

            {history.value.length ? (
              <div class="lc-field">
                <span class="lc-field-label">最近使用</span>
                <div class="lc-chips">
                  {history.value.map((spec) => (
                    <button class="lc-chip" onClick={() => applySpec(spec)}>{describeSpec(spec)}</button>
                  ))}
                </div>
              </div>
            ) : null}

            {error.value ? <p class="lc-error" role="alert">{error.value}</p> : null}
          </div>

          <footer class="lc-modal-actions">
            <button class="ghost" onClick={() => props.onClose()}>取消</button>
            <button class="primary" onClick={confirm}>确定</button>
          </footer>
        </div>
      </div>
    )
  },
})
