import { computed, defineComponent, onMounted, ref } from 'vue'
import type { PropType } from 'vue'
import { currentQuestions, currentSheet, state } from '../../features/editor/paper-store'
import { fullUrl } from '../../shared/ui/fullview'
import { theme, toggleTheme } from '../../shared/ui/theme'
import { editorIcon, editorIconLabel } from './EditorActionIcon'
import PreviewPane from './PreviewPane'

/** Dedicated read-only current-paper reader, including unpublished edits. The editor
 * remains mounted underneath the native full-screen dialog; no reload or draft copy. */
export default defineComponent({
  name: 'PaperPreviewPage',
  props: { onClose: { type: Function as PropType<() => void>, required: true } },
  setup(props) {
    const dialog = ref<HTMLDialogElement>()
    const back = ref<HTMLButtonElement>()
    const split = ref(false)
    const visible = computed(() => currentQuestions().filter(q => !q.disabled).length)
    const hidden = computed(() => currentQuestions().length - visible.value)
    const sheet = computed(currentSheet)
    const publishedHref = computed(() => {
      const setId = state.paper?.id
      const sheetId = sheet.value?.id
      const gid = sheet.value?.serverGid
      const publication = state.paper?.publishBase?.papers.filter(p => p.gid === gid) ?? []
      // Drafts and unknown publication state have no formal published version to advertise.
      // A published locked paper remains available to its editor; learner visibility is server-owned.
      const isPublished = publication.length === 1 &&
        (publication[0].publication === 'locked' || publication[0].publication === 'download')
      return setId && setId > 0 && sheetId && sheetId > 0 && gid && isPublished
        ? fullUrl('preview', { setId, sheetId }) : ''
    })
    onMounted(() => {
      const el = dialog.value
      if (!el) return
      if (typeof el.showModal === 'function') el.showModal()
      else el.setAttribute('open', '')
      back.value?.focus({ preventScroll: true })
    })
    return () => (
      <dialog ref={dialog} class="paper-preview-page" aria-labelledby="whole-preview-title"
        onCancel={e => { e.preventDefault(); props.onClose() }}>
        <div class="full-root paper-theme">
          <header class="fullbar whole-preview-bar">
            <button ref={back} class="ghost sm v2-inline-action" onClick={props.onClose} aria-label="返回编辑器">
              {editorIcon('back')}返回编辑器
            </button>
            <div class="full-brand">
              <div class="full-brand-text">
                <b id="whole-preview-title">{sheet.value?.name || '未命名试卷'}</b>
                <span class="full-meta">整卷预览 · {state.dirty ? '本机草稿' : '当前卷面'} · {visible.value} 题{hidden.value ? ` · 已隐藏 ${hidden.value} 题` : ''}</span>
              </div>
            </div>
            <div class="full-actions">
              <div class="seg whole-preview-layout" role="group" aria-label="预览排版">
                <button class={['seg-btn', !split.value && 'on']} aria-pressed={!split.value} onClick={() => split.value = false}>单栏</button>
                <button class={['seg-btn', split.value && 'on']} aria-pressed={split.value} onClick={() => split.value = true}>材料分屏</button>
              </div>
              <button class="ghost sm ed-icon-only" title="切换主题" aria-label="切换主题" onClick={toggleTheme}>
                {editorIconLabel(theme.mode === 'dark' ? 'sun' : 'moon', '切换主题')}
              </button>
              {publishedHref.value && <a class="ghost sm v2-inline-action" href={publishedHref.value} target="_blank"
                rel="noopener noreferrer" title="新标签页查看已发布版，可打印／导出 PDF">{editorIcon('external')}正式版</a>}
            </div>
          </header>
          <main class="fullmain">
            <div class="fullsheet is-preview">
              <PreviewPane standalone linear={!split.value} />
            </div>
          </main>
        </div>
      </dialog>
    )
  },
})
