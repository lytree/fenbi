import { computed, defineComponent, h, onBeforeUnmount, onMounted, ref, shallowRef, triggerRef, watch,
  withDirectives, type ObjectDirective, type PropType, type VNode } from 'vue'
import type { Entry } from '../../features/workspace/workspaces'

const estimate = 84
const buffer = 6

export default defineComponent({
  props: {
    items: { type: Array as PropType<Entry[]>, required: true },
    pinned: String,
    viewport: Object as PropType<HTMLElement>,
  },
  setup(props, { slots }) {
    const root = ref<HTMLElement>()
    const top = ref(0), height = ref(900)
    const sizes = shallowRef(new Map<string, number>())
    const offsets = computed(() => {
      const result = [0]
      for (const item of props.items) result.push(result[result.length - 1] + (sizes.value.get(item.id) ?? estimate))
      return result
    })
    function indexAt(y: number) {
      const positions = offsets.value
      let low = 0, high = positions.length - 1
      while (low < high) {
        const mid = (low + high) >>> 1
        if (positions[mid + 1] <= y) low = mid + 1
        else high = mid
      }
      return low
    }
    const first = computed(() => Math.max(0, indexAt(top.value) - buffer))
    const end = computed(() => Math.min(props.items.length, indexAt(top.value + height.value) + buffer + 1))
    const pinned = computed(() => props.pinned == null ? -1 : props.items.findIndex(i => i.id === props.pinned))
    function measure() {
      const el = props.viewport
      if (!el || !root.value) return
      top.value = el.scrollTop - root.value.offsetTop
      height.value = el.clientHeight || 900
    }
    const observer = typeof ResizeObserver === 'undefined' ? undefined : new ResizeObserver(entries => {
      let changed = false
      for (const entry of entries) {
        const id = (entry.target as HTMLElement).dataset.entry
        const size = entry.contentRect.height
        if (id == null || !entry.target.isConnected || !size || sizes.value.get(id) === size) continue
        sizes.value.set(id, size)
        changed = true
      }
      if (changed) triggerRef(sizes)
      measure()
    })
    watch(() => props.viewport, (el, _, cleanup) => {
      if (!el) return
      el.addEventListener('scroll', measure, { passive: true })
      observer?.observe(el)
      measure()
      cleanup(() => {
        el.removeEventListener('scroll', measure)
        observer?.unobserve(el)
      })
    }, { immediate: true, flush: 'post' })
    onMounted(() => {
      observer?.observe(root.value!)
      measure()
    })
    onBeforeUnmount(() => observer?.disconnect())
    watch(() => props.pinned, (_, previous) => {
      // 展开高度不能用于已收起且离开视口的条目。
      if (previous != null && sizes.value.delete(previous)) triggerRef(sizes)
    })
    const measureRow: ObjectDirective<HTMLElement> = {
      mounted(el) { observer?.observe(el) },
      beforeUnmount(el) { observer?.unobserve(el) },
    }
    return () => {
      const nodes: VNode[] = []
      let cursor = 0
      function gap(to: number) {
        if (to > cursor) nodes.push(h('div', {
          'aria-hidden': 'true', style: { height: offsets.value[to] - offsets.value[cursor] + 'px' },
        }))
      }
      function row(index: number) {
        gap(index)
        const item = props.items[index]
        nodes.push(withDirectives(h('div', {
          key: item.id, 'data-entry': item.id, style: { display: 'flow-root' },
        }, slots.default?.({ item, index })), [[measureRow]]))
        cursor = index + 1
      }
      if (pinned.value >= 0 && pinned.value < first.value) row(pinned.value)
      for (let i = first.value; i < end.value; i++) row(i)
      if (pinned.value >= end.value) row(pinned.value)
      gap(props.items.length)
      return <div ref={root}>{nodes}</div>
    }
  },
})
