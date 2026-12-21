import { nextTick, ref, shallowRef, Teleport, watch } from 'vue'

export type Action = { label: string; run: () => void; disabled?: boolean; danger?: boolean }

export function nativeEditing(e: MouseEvent) {
  return !!(e.target as Element).closest('input,textarea,select,[contenteditable]:not([contenteditable="false"])')
}

export function suppressContext(e: MouseEvent) {
  if (!nativeEditing(e)) e.preventDefault()
}

export function useActionMenu() {
  const panel = ref<HTMLElement>()
  const actions = shallowRef<Action[]>([])
  let anchor: HTMLElement
  function close() { actions.value = [] }
  function outside(e: Event) {
    if (!panel.value?.contains(e.target as Node)) close()
  }
  watch(() => !!actions.value.length, (active, _, cleanup) => {
    if (!active) return
    for (const event of ['pointerdown', 'focusin', 'scroll', 'contextmenu']) {
      document.addEventListener(event, outside, true)
      cleanup(() => document.removeEventListener(event, outside, true))
    }
    window.addEventListener('blur', close)
    window.addEventListener('resize', close)
    cleanup(() => {
      window.removeEventListener('blur', close)
      window.removeEventListener('resize', close)
    })
  })
  function open(e: MouseEvent, items: Action[]) {
    if (nativeEditing(e) || e.defaultPrevented) return
    e.preventDefault()
    e.stopPropagation()
    anchor = (e.target as HTMLElement).closest<HTMLElement>('button,[tabindex]') ?? e.currentTarget as HTMLElement
    const rect = anchor.getBoundingClientRect()
    const pointer = e.type === 'contextmenu' && (e.clientX || e.clientY)
    const x = pointer ? e.clientX : rect.left
    const y = pointer ? e.clientY : rect.bottom
    actions.value = items.filter(item => !item.disabled)
    if (!actions.value.length) return
    void nextTick(() => {
      const el = panel.value
      if (!el) return
      el.style.left = Math.max(4, Math.min(x, innerWidth - el.offsetWidth - 4)) + 'px'
      el.style.top = Math.max(4, Math.min(y, innerHeight - el.offsetHeight - 4)) + 'px'
      el.querySelector<HTMLButtonElement>('button:enabled')?.focus({preventScroll:true})
    })
  }
  function key(e: KeyboardEvent) {
    if (e.key === 'Escape') {
      e.stopPropagation()
      close()
      anchor.focus({preventScroll:true})
    } else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault()
      const buttons = [...panel.value!.querySelectorAll<HTMLButtonElement>('button:enabled')]
      const index = buttons.indexOf(document.activeElement as HTMLButtonElement)
      buttons[(index + (e.key === 'ArrowDown' ? 1 : -1) + buttons.length) % buttons.length]?.focus()
    }
  }
  const render = () => actions.value.length > 0 && <Teleport to="body">
    <div class="sheet-menu action-menu" ref={panel} role="menu" onKeydown={key} onContextmenu={e => e.preventDefault()}>
      {actions.value.map(item => <button role="menuitem" class={{danger:item.danger}}
        onClick={() => { close(); item.run() }}>{item.label}</button>)}
    </div>
  </Teleport>
  return { open, close, render }
}
