import {useConfirmationFocus} from '../../shared/ui/confirmation-focus'
import { defineComponent, nextTick, ref, watch } from 'vue'
import { closeModal, ui } from '../../features/editor/paper-store'

/** 学习端只需要文本笔记、确认与错误提示，不加载导入预览和编辑器等待队列。 */
export default defineComponent({
  name: 'ClientModalHost',
  setup() {
    const draft = ref('')
    const dialogRef=ref<HTMLElement|null>(null)
    const trapConfirmation=useConfirmationFocus(dialogRef,()=>ui.modal?.kind==='confirm')
    const inputRef = ref<HTMLInputElement | null>(null)
    const areaRef = ref<HTMLTextAreaElement | null>(null)

    watch(
      () => ui.modal,
      async (m) => {
        if (!m) return
        draft.value = m.value ?? ''
        await nextTick()
        if ((m.rows ?? 1) > 3) areaRef.value?.focus()
        else inputRef.value?.focus()
      },
      { immediate: true },
    )

    const cancel = () => closeModal(ui.modal?.kind === 'confirm' ? false : null)
    const ok = () => {
      const m = ui.modal
      if (!m) return
      if (m.kind === 'confirm') closeModal(true)
      else if (m.kind === 'errors') closeModal()
      else closeModal(draft.value)
    }

    const onKeydown = (e: KeyboardEvent) => {
      if(trapConfirmation(e))return
      if (!ui.modal) return
      if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); cancel(); return }
      const target = e.target as HTMLElement | null
      // Native buttons handle Enter/Space themselves. Never let a focused
      // cancel button fall through to the dialog-level Enter shortcut.
      if (target?.closest('button')) return
      if (e.key === 'Enter' && ui.modal.kind!=='confirm' && ((ui.modal.rows ?? 1) <= 1 || e.ctrlKey || e.metaKey)) {
        e.preventDefault()
        ok()
      }
    }

    return () => {
      const m = ui.modal
      if (!m) return <div class="modal-mask hidden"></div>
      return (
        <div class="modal-mask" onClick={(e) => { if (e.target === e.currentTarget) cancel() }}>
          <div ref={dialogRef} class="modal" role="dialog" aria-modal="true" aria-label={m.title} aria-describedby={m.kind==="confirm"?"client-confirm-message":undefined} onKeydown={onKeydown}>
            <h3>{m.title}</h3>
            <div class="mbody">
              {m.label ? <div class="hint" style="margin:0 0 8px">{m.label}</div> : null}
              {m.kind === 'confirm'
                ? <div id="client-confirm-message" class="confirm-text" tabindex={0}>{m.message}</div>
                : m.kind === 'errors'
                  ? <div class="error-text">{m.message}</div>
                  : (m.rows ?? 1) > 3
                    ? (
                      <textarea
                        ref={areaRef}
                        class="field"
                        rows={m.rows}
                        value={draft.value}
                        onInput={(e) => { draft.value = (e.target as HTMLTextAreaElement).value }}
                      />
                    )
                    : (
                      <input
                        ref={inputRef}
                        class="field"
                        value={draft.value}
                        onInput={(e) => { draft.value = (e.target as HTMLInputElement).value }}
                      />
                    )}
            </div>
            <div class="mfoot">
              {m.kind === 'errors'
                ? <button class="primary" onClick={ok}>知道了</button>
                : (
                  <>
                    <button class="ghost" data-confirm-cancel={m.kind==="confirm"?"":undefined} onClick={cancel}>取消</button>
                    <button class="primary" onClick={ok}>{m.okText ?? '确定'}</button>
                  </>
                )}
            </div>
          </div>
        </div>
      )
    }
  },
})
