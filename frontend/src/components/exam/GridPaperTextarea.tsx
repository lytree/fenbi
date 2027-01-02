import { computed, defineComponent, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import type { PropType } from 'vue'
import { gridPaperCellSize, gridPaperLayout, insertParagraphIndent } from '../../shared/domain/gridPaper'

/**
 * 作文格纸写作区。
 *
 * 默认按每行 `cols` 格渲染：单元格尺寸随容器宽度自适应，中文全角占 1 格、ASCII 半格，
 * 文字对齐到格线；提供「段首缩进两格」与「切换普通输入」以便长按/读屏/输入法兼容。
 */
export default defineComponent({
  name: 'GridPaperTextarea',
  props: {
    modelValue: { type: String, default: '' },
    cols: { type: Number, default: 20 },
    disabled: { type: Boolean, default: false },
    ariaLabel: { type: String, default: '作文格纸作答' },
    placeholder: { type: String, default: '在格纸中作答' },
    plainClass: { type: String, default: '' },
    inputAttrs: { type: Object as PropType<Record<string, string>>, default: () => ({}) },
    minRows: { type: Number, default: 12 },
    onInput: { type: Function as PropType<(value: string, el: HTMLTextAreaElement) => void>, required: true },
    onBlur: { type: Function as PropType<() => void>, default: undefined },
  },
  setup(props) {
    const wrap = ref<HTMLElement | null>(null)
    const area = ref<HTMLTextAreaElement | null>(null)
    const gridOn = ref(true)
    const cell = ref(16)
    const containerWidth = ref(0)
    let observer: ResizeObserver | null = null

    const measure = () => {
      const width = wrap.value?.clientWidth ?? 0
      containerWidth.value = width
      if (width > 0) cell.value = gridPaperCellSize(width, props.cols)
    }
    onMounted(() => {
      measure()
      if (typeof ResizeObserver !== 'undefined' && wrap.value) {
        observer = new ResizeObserver(measure)
        observer.observe(wrap.value)
      }
    })
    onBeforeUnmount(() => { observer?.disconnect() })
    watch(() => props.cols, measure)

    const layout = computed(() => gridPaperLayout(props.modelValue, props.cols))
    const rows = computed(() => Math.max(props.minRows, layout.value.lines + 2))
    const gridWidth = computed(() => gridPaperCellSize(Math.max(containerWidth.value, 0), props.cols) * props.cols)
    const horizontallyScrollable = computed(() =>
      gridOn.value && containerWidth.value > 0 && gridWidth.value + 2 > containerWidth.value + 0.5)
    const meta = computed(() => {
      if (!gridOn.value) return '普通输入'
      const text = `已占 ${layout.value.lines} 行`
      // 窄屏保持每行正式格数时，格纸在框内横向滚动；屏幕可视行与稿纸行仍一一对应。
      return horizontallyScrollable.value ? `${text} · 窄屏可左右滑动查看整行` : text
    })
    const gridStyle = computed<Record<string, string>>(() => ({
      '--grid-cols': String(props.cols),
      '--grid-cell': `${cell.value}px`,
      '--grid-rows': String(rows.value),
    }))

    const handleInput = (e: Event) => {
      const el = e.target as HTMLTextAreaElement
      props.onInput(el.value, el)
    }

    const indent = () => {
      if (props.disabled) return
      const el = area.value
      const caret = el?.selectionStart ?? props.modelValue.length
      const next = insertParagraphIndent(props.modelValue, caret)
      if (next.text === props.modelValue) return
      props.onInput(next.text, el as HTMLTextAreaElement)
      void nextTick(() => {
        const target = area.value
        if (!target) return
        target.focus()
        target.setSelectionRange(next.caret, next.caret)
      })
    }

    return () => (
      <div class={['grid-paper', !gridOn.value && 'is-plain']} ref={wrap}>
        <div class="grid-paper-bar">
          <span class="grid-paper-title">作文格纸 · 每行 {props.cols} 格</span>
          <span class="grid-paper-meta">{meta.value}</span>
          <button
            type="button"
            class="ghost sm grid-paper-indent"
            style={{ display: gridOn.value ? '' : 'none' }}
            disabled={props.disabled}
            onClick={indent}
          >段首缩进两格</button>
          <button
            type="button"
            class="ghost sm grid-paper-toggle"
            aria-pressed={gridOn.value}
            disabled={props.disabled}
            onClick={() => { gridOn.value = !gridOn.value }}
          >{gridOn.value ? '切换普通输入' : '切换作文格纸'}</button>
        </div>
        <div class={['grid-paper-scroll', horizontallyScrollable.value && 'is-scrollable']} data-grid-scroll>
          <textarea
            ref={area}
            class={gridOn.value ? 'grid-paper-input' : ['grid-paper-plain', props.plainClass].filter(Boolean).join(' ')}
            style={gridOn.value ? gridStyle.value : undefined}
            rows={gridOn.value ? rows.value : Math.max(6, props.minRows)}
            value={props.modelValue}
            disabled={props.disabled}
            spellcheck={false}
            aria-label={props.ariaLabel}
            placeholder={props.placeholder}
            {...props.inputAttrs}
            onInput={handleInput}
            onBlur={() => props.onBlur?.()}
          ></textarea>
        </div>
      </div>
    )
  },
})
