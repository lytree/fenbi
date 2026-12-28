import LectureStageIcon, { StageAction } from '../../features/annotation/LectureStageIcon'
import { computed, defineComponent, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import {
  LESSON_PREVIEW_LAYOUTS, LESSON_SCRIPT_MODES,
  type LessonPreviewLayout, type LessonScriptMode,
} from '../../features/lesson/lesson'

const SCRIPT_MODE_LABEL: Record<LessonScriptMode, string> = {
  full: '讲稿全文',
  key: '仅重点',
  none: '隐藏讲稿',
}

const LAYOUT_LABEL: Record<LessonPreviewLayout, string> = {
  focus: '专注',
  original: '原题',
  teleprompter: '提词',
}

const PREV_KEYS = new Set(['ArrowLeft', 'PageUp'])
const NEXT_KEYS = new Set(['ArrowRight', 'PageDown', ' '])

/**
 * 通用 PPT 播放外壳：受控的步骤下标 + 题目切换 + 目录插槽。
 * 不请求接口、不解释题目格式；默认插槽是当前幻灯片，original / script / catalog
 * 三个插槽分别对应原题栏、提词栏和目录。
 */
export default defineComponent({
  name: 'SlideFrame',
  props: {
    open: { type: Boolean, default: false },
    title: { type: String, default: '题目讲解' },
    subtitle: { type: String, default: '' },
    questionIndex: { type: Number, default: 0 },
    questionCount: { type: Number, default: 1 },
    stepIndex: { type: Number, default: 0 },
    stepCount: { type: Number, default: 0 },
    stepTitles: { type: Array as () => string[], default: () => [] },
    scriptMode: { type: String as () => LessonScriptMode, default: 'full' },
    layout: { type: String as () => LessonPreviewLayout, default: 'focus' },
    catalogOpen: { type: Boolean, default: false },
    loading: { type: Boolean, default: false },
    canPrev: { type: Boolean, default: false },
    canNext: { type: Boolean, default: false },
    canNextKey: { type: Boolean, default: false },
    prevLabel: { type: String, default: '← 上一步' },
    nextLabel: { type: String, default: '下一步 →' },
    /** 仅管理端传入；为空时不显示批注入口，学习端不会出现该按钮。 */
    annotationHref: { type: String, default: '' },
  },
  emits: [
    'close', 'prev', 'next', 'prev-question', 'next-question', 'next-key',
    'jump', 'toggle-catalog', 'update:scriptMode', 'update:layout',
  ],
  setup(props, { emit, slots }) {
    const root = ref<HTMLElement | null>(null)
    const fullscreen = ref(false)
    const fullscreenSupported = typeof document !== 'undefined' &&
      typeof document.documentElement.requestFullscreen === 'function'
    let previousFocus: HTMLElement | null = null
    let touchStart: { x: number; y: number; id: number } | null = null

    const questionText = computed(() => `${props.questionIndex + 1} / ${props.questionCount}`)
    const stepText = computed(() => `${props.stepIndex + 1} / ${Math.max(props.stepCount, 1)}`)

    const close = () => emit('close')
    const prev = () => { if (!props.loading && props.canPrev) emit('prev') }
    const next = () => { if (!props.loading && props.canNext) emit('next') }

    const toggleFullscreen = async () => {
      try {
        if (document.fullscreenElement) await document.exitFullscreen()
        else await root.value?.requestFullscreen()
      } catch {
        // 浏览器不允许全屏（例如嵌入页没有 allowfullscreen）时，保留普通播放模式。
      }
    }

    const onFullscreenChange = () => {
      fullscreen.value = !!document.fullscreenElement
    }

    const onKey = (e: KeyboardEvent) => {
      if (!props.open || e.defaultPrevented || e.altKey || e.ctrlKey || e.metaKey) return
      const target = e.target instanceof HTMLElement ? e.target : null
      if (target?.closest('input, textarea, select, [contenteditable="true"]') &&
        e.key !== 'Tab' && e.key !== 'Escape') return
      if (e.key === 'Escape') {
        e.preventDefault()
        if (document.fullscreenElement) void document.exitFullscreen().catch(() => undefined)
        else if (props.catalogOpen) emit('toggle-catalog')
        else close()
        return
      }
      if (e.key === 'Tab') {
        const focusable = Array.from(root.value?.querySelectorAll<HTMLElement>(
          'button:not([disabled]), select:not([disabled]), a[href], summary, [tabindex="0"]',
        ) ?? []).filter(node => !node.hasAttribute('hidden') && node.getAttribute('aria-hidden') !== 'true')
        if (!focusable.length) {
          e.preventDefault()
          root.value?.focus()
          return
        }
        const first = focusable[0]
        const last = focusable[focusable.length - 1]
        const active = document.activeElement
        if (e.shiftKey && (active === first || !root.value?.contains(active))) {
          e.preventDefault()
          last.focus()
        } else if (!e.shiftKey && (active === last || !root.value?.contains(active))) {
          e.preventDefault()
          first.focus()
        }
        return
      }
      if (e.key === 'f' || e.key === 'F') {
        e.preventDefault()
        void toggleFullscreen()
        return
      }
      if (e.key === ' ' && target?.closest('button, a, summary')) return
      if (PREV_KEYS.has(e.key)) {
        e.preventDefault()
        prev()
      } else if (NEXT_KEYS.has(e.key)) {
        e.preventDefault()
        next()
      } else if (e.key === 'Home' && props.stepCount) {
        e.preventDefault()
        emit('jump', 0)
      } else if (e.key === 'End' && props.stepCount) {
        e.preventDefault()
        emit('jump', props.stepCount - 1)
      }
    }

    const onPointerDown = (e: PointerEvent) => {
      if (e.pointerType === 'mouse') return
      const target = e.target as HTMLElement | null
      if (target?.closest('button, a, input, textarea, select, summary, .lp-original, .lp-script, .lp-catalog, table, pre')) {
        return
      }
      touchStart = { x: e.clientX, y: e.clientY, id: e.pointerId }
    }

    const onPointerUp = (e: PointerEvent) => {
      if (!touchStart || touchStart.id !== e.pointerId) return
      const start = touchStart
      touchStart = null
      const dx = e.clientX - start.x
      const dy = e.clientY - start.y
      if (Math.abs(dx) < 64 || Math.abs(dx) < Math.abs(dy) * 1.35) return
      if (dx < 0) next()
      else prev()
    }

    watch(() => props.open, async (open) => {
      if (open) {
        previousFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null
        await nextTick()
        root.value?.focus({ preventScroll: true })
      } else {
        touchStart = null
        previousFocus?.focus({ preventScroll: true })
        previousFocus = null
        if (document.fullscreenElement) void document.exitFullscreen().catch(() => undefined)
      }
    })

    onMounted(() => {
      window.addEventListener('keydown', onKey)
      document.addEventListener('fullscreenchange', onFullscreenChange)
    })
    onBeforeUnmount(() => {
      window.removeEventListener('keydown', onKey)
      document.removeEventListener('fullscreenchange', onFullscreenChange)
    })

    return () => {
      if (!props.open) return null
      return (
        <div
          ref={root}
          class="lp-root"
          role="dialog"
          aria-modal="true"
          aria-labelledby="lp-dialog-title"
          tabindex={-1}
          onPointerdown={onPointerDown}
          onPointerup={onPointerUp}
          onPointercancel={() => { touchStart = null }}
        >
          <header class="lp-bar">
            <div class="lp-brand">
              <span class="lp-logo" aria-hidden="true">讲</span>
              <div class="lp-brand-text">
                <b id="lp-dialog-title">{props.title}</b>
                <span title={props.subtitle}>{props.subtitle || '使用方向键或左右滑动翻页'}</span>
              </div>
            </div>

            {props.questionCount > 1
              ? (
                <div class="lp-question-nav" aria-label="题目切换">
                  <button
                    type="button"
                    class="lp-icon-btn"
                    aria-label="上一题"
                    title="上一题"
                    disabled={props.questionIndex <= 0 || props.loading}
                    onClick={() => emit('prev-question')}
                  ><LectureStageIcon name="prev"/></button>
                  <span class="lp-question-count">第 {questionText.value} 题</span>
                  <button
                    type="button"
                    class="lp-icon-btn"
                    aria-label="下一题"
                    title="下一题"
                    disabled={props.questionIndex >= props.questionCount - 1 || props.loading}
                    onClick={() => emit('next-question')}
                  ><LectureStageIcon name="next"/></button>
                </div>
              )
              : null}

            <div class="lp-controls">
              {props.layout === 'teleprompter'
                ? (
                  <div class="seg" aria-label="讲稿显示方式">
                    {LESSON_SCRIPT_MODES.map((mode) => (
                      <button
                        type="button"
                        class={['seg-btn', props.scriptMode === mode && 'on']}
                        aria-pressed={props.scriptMode === mode}
                        key={mode}
                        onClick={() => emit('update:scriptMode', mode)}
                      >
                        {SCRIPT_MODE_LABEL[mode]}
                      </button>
                    ))}
                  </div>
                )
                : null}
              <div class="seg" aria-label="讲解版式">
                {LESSON_PREVIEW_LAYOUTS.map((mode) => (
                  <button
                    type="button"
                    class={['seg-btn', props.layout === mode && 'on']}
                    aria-pressed={props.layout === mode}
                    key={mode}
                    onClick={() => emit('update:layout', mode)}
                  >
                    {LAYOUT_LABEL[mode]}
                  </button>
                ))}
              </div>
              <button
                type="button"
                class={['ghost sm', props.catalogOpen && 'on']}
                aria-expanded={props.catalogOpen} title="目录" aria-label="目录"
                onClick={() => emit('toggle-catalog')}
              ><StageAction name="catalog" label="目录"/></button>
              {fullscreenSupported
                ? (
                  <button
                    type="button"
                    class="ghost sm lp-fullscreen-btn"
                    aria-label={fullscreen.value ? '退出全屏' : '全屏播放'}
                    title={fullscreen.value ? '退出全屏（F / Esc）' : '全屏播放（F）'}
                    onClick={() => void toggleFullscreen()}
                  ><StageAction name="fit" label={fullscreen.value ? '退出全屏' : '全屏'}/></button>
                )
                : null}
              {props.annotationHref
                ? <a class="ghost sm lp-annotation-link" href={props.annotationHref}
                  title="在独立工作台使用画笔、文字和私有批注"><LectureStageIcon name="pen"/>批注工作台</a>
                : null}
              <button type="button" class="ghost sm" title="关闭讲解" aria-label="关闭讲解" onClick={close}><StageAction name="close" label="关闭"/></button>
            </div>
          </header>

          <main class="lp-main">
            <div class={['lp-stage', `layout-${props.layout}`]}>
              <section class="lp-slide" aria-live="polite" aria-atomic="false">
                {slots.slide?.()}
              </section>
              {props.layout === 'original'
                ? <aside class="lp-original" aria-label="原题">{slots.original?.()}</aside>
                : null}
              {props.layout === 'teleprompter'
                ? <aside class="lp-script" aria-label="讲解提词">{slots.script?.()}</aside>
                : null}
            </div>
            {props.catalogOpen
              ? <aside class="lp-catalog" aria-label="讲解目录">{slots.catalog?.()}</aside>
              : null}
          </main>

          <footer class="lp-foot">
            <button type="button" class="ghost lp-prev" title={props.prevLabel} aria-label={props.prevLabel} disabled={!props.canPrev || props.loading} onClick={prev}>
              <StageAction name="prev" label={props.prevLabel}/>
            </button>
            <div class="lp-progress-wrap">
              <span class="lp-progress-label">{stepText.value}</span>
              <div class="lp-progress" aria-label="当前题步骤">
                {props.stepTitles.map((title, i) => (
                  <button
                    type="button"
                    key={i}
                    class={['lp-dot', i === props.stepIndex && 'on']}
                    aria-label={`跳到第 ${i + 1} 步：${title}`}
                    aria-current={i === props.stepIndex ? 'step' : undefined}
                    onClick={() => emit('jump', i)}
                  ><span /></button>
                ))}
              </div>
            </div>
            <button
              type="button"
              class="ghost lp-key-btn"
              disabled={!props.canNextKey || props.loading}
              title={props.canNextKey ? '跳到当前题的下一个重点步骤' : '后面没有重点步骤了'}
              onClick={() => emit('next-key')}
            >下一重点</button>
            <button type="button" class="primary lp-next" title={props.nextLabel} aria-label={props.nextLabel} disabled={!props.canNext || props.loading} onClick={next}>
              <StageAction name="next" label={props.nextLabel}/>
            </button>
          </footer>
        </div>
      )
    }
  },
})
