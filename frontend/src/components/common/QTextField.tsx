import { computed, defineComponent, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import type { PropType } from 'vue'
import { openTool } from '../../store'
import { serverMode } from '../../shared/api/api'
import { grow } from '../../shared/core/util'
import { pickImage, uploadPastedImage } from '../../shared/render/images'
import { qtextDiagnostics, renderQTextField } from '../../shared/render/markdown'
import type { QTextProfile } from '@fenbi/contracts/qtext'

type EditMode = 'edit' | 'split' | 'preview'

interface Snapshot {
  start: number
  end: number
}

export interface QTextFieldHandle {
  textarea: () => HTMLTextAreaElement | null
  selection: () => Snapshot
  replaceSelection: (text: string, caret?: number) => void
  focus: () => void
}

/**
 * 题目正文统一编辑字段。只编辑原始 qtext 字符串，不做富文本 HTML 双向绑定。
 * block/reference 提供完整块级工具；inline 只提供行内工具。
 */
export default defineComponent({
  name: 'QTextField',
  props: {
    modelValue: { type: String, default: '' },
    profile: { type: String as PropType<QTextProfile>, default: 'block' },
    placeholder: { type: String, default: '' },
    rows: { type: Number, default: 2 },
    maxHeight: { type: Number, default: 520 },
    disabled: { type: Boolean, default: false },
    ariaLabel: { type: String, default: '' },
    dataField: { type: String, default: undefined },
    inputClass: { type: String, default: '' },
    previewClass: { type: String, default: '' },
    legacyPreviewToggle: { type: Boolean, default: false },
    compact: { type: Boolean, default: false },
    showToolbar: { type: Boolean, default: true },
    responsiveToolbar:Boolean,
    showDiagnostics: { type: Boolean, default: true },
    paraClass: { type: String, default: '' },
    extraTools: { type: Function as PropType<(api: QTextFieldHandle) => any[]>, default: undefined },
  },
  emits: ['update:modelValue', 'blur'],
  setup(props, { emit, expose }) {
    const area = ref<HTMLTextAreaElement | null>(null)
    const mode = ref<EditMode>('edit')
    const responsiveOpen=ref(false)
    const uploading = ref(false)
    const snapshot = ref<Snapshot | null>(null)
    const previewValue = ref(props.modelValue)
    let previewTimer: number | undefined
    let resizeObserver: ResizeObserver | undefined

    const inline = computed(() => props.profile === 'inline')
    const diagnostics = computed(() => qtextDiagnostics(previewValue.value, props.profile))
    const previewHtml = computed(() => renderQTextField(previewValue.value, props.profile, props.paraClass))
    const showPreview = computed(() => mode.value !== 'edit')
    const isSplit = computed(() => mode.value === 'split')

    const resize = () => {
      const el = area.value
      if (!el || mode.value === 'preview') return
      el.style.height = 'auto'
      el.style.height = `${Math.min(el.scrollHeight + 2, props.maxHeight)}px`
    }

    onMounted(() => {
      resize()
      if (typeof ResizeObserver !== 'undefined' && area.value) {
        resizeObserver = new ResizeObserver(resize)
        resizeObserver.observe(area.value)
      }
    })

    onBeforeUnmount(() => {
      window.clearTimeout(previewTimer)
      resizeObserver?.disconnect()
    })

    watch(() => props.modelValue, (value) => {
      window.clearTimeout(previewTimer)
      previewTimer = window.setTimeout(() => { previewValue.value = value }, 120)
      void nextTick(resize)
    })

    watch(mode, async () => {
      if (showPreview.value) {
        window.clearTimeout(previewTimer)
        previewValue.value = props.modelValue
      }
      if (mode.value !== 'preview') {
        await nextTick()
        resize()
        restoreSelection()
      }
    })

    function update(value: string) {
      previewValue.value = value
      emit('update:modelValue', value)
      void nextTick(resize)
    }

    function rememberSelection() {
      const el = area.value
      if (!el) return
      snapshot.value = { start: el.selectionStart ?? el.value.length, end: el.selectionEnd ?? el.value.length }
    }

    function restoreSelection() {
      const el = area.value
      const saved = snapshot.value
      if (!el || !saved) return
      el.focus({ preventScroll: true })
      el.setSelectionRange(saved.start, saved.end)
    }

    function replaceRange(before: string, after = '', placeholder = '文字') {
      const el = area.value
      if (!el || props.disabled) return
      const start = el.selectionStart ?? snapshot.value?.start ?? el.value.length
      const end = el.selectionEnd ?? snapshot.value?.end ?? start
      const selected = props.modelValue.slice(start, end)
      const inner = selected || placeholder
      const prefix = before
      const next = props.modelValue.slice(0, start) + prefix + inner + after + props.modelValue.slice(end)
      update(next)
      snapshot.value = {
        start: start + prefix.length,
        end: start + prefix.length + inner.length,
      }
      void nextTick(() => {
        restoreSelection()
        resize()
      })
    }

    function insertSnippet(snippet: string, selectOffset?: [number, number]) {
      const el = area.value
      if (!el || props.disabled) return
      const start = el.selectionStart ?? snapshot.value?.start ?? props.modelValue.length
      const end = el.selectionEnd ?? snapshot.value?.end ?? start
      const next = props.modelValue.slice(0, start) + snippet + props.modelValue.slice(end)
      update(next)
      const base = start + (selectOffset?.[0] ?? snippet.length)
      snapshot.value = { start: base, end: start + (selectOffset?.[1] ?? snippet.length) }
      void nextTick(() => { restoreSelection(); resize() })
    }

    async function pasteImage(event: ClipboardEvent) {
      if (props.disabled) return
      const file = Array.from(event.clipboardData?.items ?? [])
        .find((item) => item.kind === 'file' && item.type.startsWith('image/'))?.getAsFile()
      if (!file) return
      event.preventDefault()
      rememberSelection()
      uploading.value = true
      try {
        const path = await uploadPastedImage(file)
        if (path) insertSnippet(`![](${path})`)
      } finally {
        uploading.value = false
      }
    }

    async function chooseImage() {
      rememberSelection()
      pickImage(async (path) => {
        if (path) insertSnippet(`![](${path})`)
      })
    }

    const handle: QTextFieldHandle = {
      textarea: () => area.value,
      selection: () => {
        const el = area.value
        return {
          start: el?.selectionStart ?? snapshot.value?.start ?? props.modelValue.length,
          end: el?.selectionEnd ?? snapshot.value?.end ?? el?.selectionStart ?? props.modelValue.length,
        }
      },
      replaceSelection: (text, caret) => {
        const range = handle.selection()
        const next = props.modelValue.slice(0, range.start) + text + props.modelValue.slice(range.end)
        update(next)
        const position = range.start + (caret ?? text.length)
        snapshot.value = { start: position, end: position }
        void nextTick(() => { restoreSelection(); resize() })
      },
      focus: () => {
        mode.value = 'edit'
        void nextTick(() => area.value?.focus())
      },
    }
    expose(handle)

    const tools = computed(() => {
      const items: Array<{ label: string; title: string; run: () => void }> = [
        { label: 'B', title: '粗体', run: () => replaceRange('**', '**', '加粗文字') },
        { label: '~~S~~', title: '删除线', run: () => replaceRange('~~', '~~', '删除文字') },
        { label: '</>', title: '行内代码', run: () => replaceRange('`', '`', '代码') },
        { label: 'x²', title: '行内公式', run: () => replaceRange('$', '$', 'x_1') },
        { label: '图', title: '插入或上传图片', run: () => void chooseImage() },
      ]
      if (serverMode()) items.push({
        label: '图库', title: '从图片资源库插入', run: () => {
          rememberSelection()
          openTool('resource', path => insertSnippet(`![](${path})`))
        },
      })
      if (!inline.value) {
        items.splice(3, 0,
          { label: 'H2', title: '二级标题', run: () => insertSnippetAtLine('## ') },
          { label: '列表', title: '无序列表', run: () => insertSnippetAtLine('- ') },
          { label: '引用', title: '引用', run: () => insertSnippetAtLine('> ') },
          { label: '表格', title: '插入表格', run: () => insertBlock('\n| 列1 | 列2 |\n| --- | --- |\n|  |  |\n') },
          { label: '$$', title: '块级公式', run: () => replaceRange('\n$$\n', '\n$$\n', 'x^2') },
          { label: '—', title: '分隔线', run: () => insertBlock('\n---\n') },
        )
      }
      return items
    })

    function insertSnippetAtLine(prefix: string) {
      const el = area.value
      if (!el) return
      const start = el.selectionStart ?? props.modelValue.length
      const lineBegin = props.modelValue.lastIndexOf('\n', start - 1) + 1
      const next = props.modelValue.slice(0, lineBegin) + prefix + props.modelValue.slice(lineBegin)
      update(next)
      const caret = start + prefix.length
      snapshot.value = { start: caret, end: caret }
      void nextTick(() => { restoreSelection(); resize() })
    }

    function insertBlock(block: string) {
      const el = area.value
      if (!el) return
      const start = el.selectionStart ?? props.modelValue.length
      const before = start > 0 && props.modelValue[start - 1] !== '\n' ? `\n${block}` : block
      insertSnippet(before)
    }

    return () => (
      <div class={['qtext-field', props.compact && 'compact', props.disabled && 'disabled',props.responsiveToolbar&&'v4-responsive-qtext',responsiveOpen.value&&'v4-qtext-open']}
        data-qfield={props.dataField} tabindex={mode.value === 'preview' ? -1 : undefined}
        onFocus={() => { if (mode.value === 'preview') handle.focus() }}>
        {props.responsiveToolbar&&props.showToolbar&&<button type="button" class="v4-qtext-toggle" aria-label={props.ariaLabel+" 富文本工具"} aria-expanded={responsiveOpen.value} onClick={()=>responsiveOpen.value=!responsiveOpen.value}>{responsiveOpen.value?"收起富文本工具":"富文本工具 ⋯"}</button>}
        {props.showToolbar
          ? (
            <div class="qtext-tools" aria-label="题目文本工具">
              {tools.value.map((tool) => (
                <button
                  type="button"
                  class="qtext-tool"
                  title={tool.title}
                  aria-label={tool.title}
                  disabled={props.disabled || uploading.value}
                  onMousedown={(e: MouseEvent) => e.preventDefault()}
                  onClick={tool.run}
                >{tool.label}</button>
              ))}
              {props.extraTools?.(handle)}
              <span class="grow" />
              {props.legacyPreviewToggle
                ? (
                  <button
                    type="button"
                    class="ghost sm qtext-legacy-preview"
                    onClick={() => { mode.value = showPreview.value ? 'edit' : 'split' }}
                  >{showPreview.value ? '收起预览' : '排版预览'}</button>
                )
                : null}
              {uploading.value ? <span class="qtext-status">上传中…</span> : null}
              <button
                type="button"
                class={['qtext-mode', mode.value === 'edit' && 'on']}
                aria-pressed={mode.value === 'edit'}
                onClick={() => { mode.value = 'edit' }}
              >编辑</button>
              <button
                type="button"
                class={['qtext-mode', mode.value === 'split' && 'on']}
                aria-pressed={mode.value === 'split'}
                onClick={() => { mode.value = 'split' }}
              >分屏</button>
              <button
                type="button"
                class={['qtext-mode', mode.value === 'preview' && 'on']}
                aria-pressed={mode.value === 'preview'}
                onClick={() => { mode.value = 'preview' }}
              >预览</button>
            </div>
          )
          : null}
        <div class={['qtext-editor', `mode-${mode.value}`, isSplit.value && 'split']}>
          {mode.value !== 'preview'
            ? (
              <textarea
                ref={area}
                class={['field', 'qtext-input', props.inputClass]}
                rows={props.rows}
                spellcheck={false}
                disabled={props.disabled}
                aria-label={props.ariaLabel || undefined}
                data-field={props.dataField}
                placeholder={props.placeholder}
                value={props.modelValue}
                onInput={(e: Event) => update((e.target as HTMLTextAreaElement).value)}
                onPaste={(e: ClipboardEvent) => void pasteImage(e)}
                onSelect={rememberSelection}
                onBlur={() => { rememberSelection(); emit('blur') }}
              />
            )
            : null}
          {showPreview.value
            ? (
              <div
                class={['qtext-preview', 'pv-rich', props.previewClass, props.compact && 'compact']}
                aria-label="题目文本预览"
                innerHTML={previewHtml.value || '<span class="ph">（暂无内容）</span>'}
              />
            )
            : null}
        </div>
        {props.showDiagnostics && diagnostics.value.length
          ? (
            <div class="qtext-diagnostics" aria-live="polite">
              {diagnostics.value.slice(0, 3).map((item) => (
                <span class={['qtext-diagnostic', item.code === 'TABLE_CELL_COUNT' && 'warn']}>
                  {item.message}
                </span>
              ))}
            </div>
          )
          : null}
      </div>
    )
  },
})
