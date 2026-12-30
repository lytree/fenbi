import { nextTick, onBeforeUnmount, onMounted, watch, type Ref } from 'vue'

const selector = 'button,input:not([type="hidden"]),select,textarea,a[href],summary,[tabindex],[contenteditable="true"]'
function visible(element: HTMLElement): boolean {
  if (!element.isConnected || element.matches(':disabled') || element.closest('[hidden],[inert]')) return false
  for (let node: HTMLElement | null = element; node; node = node.parentElement) {
    const style = getComputedStyle(node)
    if (style.display === 'none' || style.visibility === 'hidden') return false
    if (node instanceof HTMLDetailsElement && !node.open && element !== node.querySelector('summary')) return false
  }
  return true
}

/** Modal drawer keyboard containment. A nested confirmation owns focus until it closes. */
export function usePanelFocus(panel: Ref<HTMLElement | null>, close: () => void, suspended: () => boolean, returnTo?: () => HTMLElement | null | undefined) {
  const origin = document.activeElement instanceof HTMLElement ? document.activeElement : null
  let lastInside: HTMLElement | null = null
  let mounted = false
  const choices = () => Array.from(panel.value?.querySelectorAll<HTMLElement>(selector) ?? []).filter(el => el.tabIndex >= 0 && visible(el))
  const focusInitial = () => {
    const target = lastInside && visible(lastInside) ? lastInside : panel.value?.querySelector<HTMLElement>('[data-panel-initial]') ?? choices()[0] ?? panel.value
    target?.focus({ preventScroll: true })
  }
  const focusIn = (event: FocusEvent) => {
    if (!mounted || !panel.value || suspended()) return
    const target = event.target
    if (target instanceof HTMLElement && panel.value.contains(target)) { lastInside = target; return }
    focusInitial()
  }
  const keydown = (event: KeyboardEvent) => {
    if (!mounted || !panel.value || suspended() || event.defaultPrevented) return
    if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); close(); return }
    if (event.key !== 'Tab') return
    const items = choices(), first = items[0], last = items.at(-1), active = document.activeElement
    if (!first || !last) { event.preventDefault(); panel.value.focus(); return }
    if (!panel.value.contains(active) || active === panel.value || event.shiftKey && active === first || !event.shiftKey && active === last) {
      event.preventDefault(); (event.shiftKey ? last : first).focus()
    }
  }
  onMounted(async () => {
    mounted = true
    document.addEventListener('focusin', focusIn, true)
    document.addEventListener('keydown', keydown)
    await nextTick()
    if (mounted && !suspended()) focusInitial()
  })
  watch(suspended, async blocked => {
    if (blocked) return
    await nextTick()
    if (mounted && panel.value && !panel.value.contains(document.activeElement)) focusInitial()
  })
  onBeforeUnmount(() => {
    mounted = false
    document.removeEventListener('focusin', focusIn, true)
    document.removeEventListener('keydown', keydown)
    const target = returnTo?.() ?? origin
    // Do not steal focus if another surface opened while this one was removed.
    if (target && visible(target) && (panel.value?.contains(document.activeElement) || document.activeElement === document.body)) target.focus({ preventScroll: true })
  })
}
