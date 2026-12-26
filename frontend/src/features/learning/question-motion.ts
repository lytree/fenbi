/**
 * Directional entrance effect for explicit question navigation. The selected
 * card keeps its normal DOM identity and flow; no outgoing clone, focus lock or
 * transition delay. A generation invalidates obsolete nextTick callbacks.
 */
export function createQuestionMotion() {
  let generation = 0
  let active: Animation | null = null

  const cancel = () => {
    generation++
    active?.cancel()
    active = null
  }

  const prepare = (from: number, to: number) => {
    if (from === to) return undefined
    cancel()
    const ticket = generation
    const offset = to > from ? 12 : -12
    return (target: HTMLElement | null | undefined) => {
      if (ticket !== generation || !target?.animate
        || window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) return
      active = target.animate([
        { transform: 'translateX(' + offset + 'px)', opacity: 0.65 },
        { transform: 'translateX(0)', opacity: 1 },
      ], { duration: 200, easing: 'ease-out' })
      const animation = active
      animation.onfinish = () => { if (active === animation) active = null }
    }
  }

  return { prepare, cancel }
}