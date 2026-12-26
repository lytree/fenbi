import { vi } from 'vitest'

/** jsdom lacks Web Animations; keep the real rendered target and options observable. */
export function probeQuestionMotion(reducedMotion = false) {
  const original = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'animate')
  const originalMedia = Object.getOwnPropertyDescriptor(window, 'matchMedia')
  const calls: { target: HTMLElement; frames: Keyframe[]; options: KeyframeAnimationOptions; cancel: ReturnType<typeof vi.fn> }[] = []
  Object.defineProperty(HTMLElement.prototype, 'animate', {
    configurable: true,
    value: function (this: HTMLElement, frames: Keyframe[], options: KeyframeAnimationOptions) {
      const cancel = vi.fn()
      calls.push({ target: this, frames, options, cancel })
      return { cancel, onfinish: null }
    },
  })
  Object.defineProperty(window, 'matchMedia', {
    configurable: true, value: () => ({ matches: reducedMotion }),
  })
  const restore = () => {
    if (original) Object.defineProperty(HTMLElement.prototype, 'animate', original)
    else Reflect.deleteProperty(HTMLElement.prototype, 'animate')
    if (originalMedia) Object.defineProperty(window, 'matchMedia', originalMedia)
    else Reflect.deleteProperty(window, 'matchMedia')
  }
  return { calls, restore }
}