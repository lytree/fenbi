import { computed, defineComponent, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'

type Mode = 'none' | 'spotlight' | 'laser' | 'curtain' | 'magnifier'
const labels: Record<Mode, string> = { none: '关闭辅助', spotlight: '聚光灯', laser: '激光笔', curtain: '遮幕', magnifier: '放大镜' }

/** 授课辅助均为临时显示状态，不写入题库、试卷白板或批注。 */
export default defineComponent({
  name: 'TeachingAids',
  props: { embedded: Boolean, menuTrigger: { type: Number, default: 0 } },
  emits: ['zoom-in', 'zoom-out', 'fit', 'menu-change'],
  setup(props, { emit }) {
    const menu = ref(false)
    watch(() => props.menuTrigger, () => { if (props.embedded) menu.value = !menu.value })
    watch(menu, value => emit('menu-change', value))
    const mode = ref<Mode>('none')
    const x = ref(50), y = ref(50)
    const size = ref(140)
    const reveal = ref(40)
    const pointerVisible = ref(false)
    const magnification = ref(2)
    const lens = ref<HTMLElement|null>(null)
    let lensSource: HTMLElement|null = null
    let replica: HTMLElement|null = null
    let lastPoint: {x:number;y:number;overlay:HTMLElement}|null = null
    const timerVisible = ref(false)
    const duration = ref(300)
    const remaining = ref(300)
    const running = ref(false)
    let endAt = 0
    let tick: number | undefined
    const format = computed(() => {
      const s = remaining.value
      return Math.floor(s / 60).toString().padStart(2, '0') + ':' + (s % 60).toString().padStart(2, '0')
    })
    function stopTick() {
      if (tick !== undefined) window.clearInterval(tick)
      tick = undefined
      running.value = false
    }
    function updateTimer() {
      remaining.value = Math.max(0, Math.ceil((endAt - Date.now()) / 1000))
      if (remaining.value === 0) stopTick()
    }
    function startPause() {
      if (running.value) { updateTimer(); stopTick(); return }
      if (!remaining.value) remaining.value = duration.value
      endAt = Date.now() + remaining.value * 1000
      running.value = true
      tick = window.setInterval(updateTimer, 100)
    }
    function resetTimer(seconds = duration.value) {
      stopTick()
      duration.value = seconds
      remaining.value = seconds
    }
    function resetLens() {
      lensSource = null
      replica = null
      lastPoint = null
    }
    function magnify(clientX: number, clientY: number, overlay: HTMLElement) {
      const host = lens.value
      const main = overlay.parentElement
      if (!host || !main) return
      const board = main.querySelector<HTMLElement>('.awb-whiteboard .awb-whiteboard-surface')
      const boardRect = board?.getBoundingClientRect()
      const inBoard = boardRect && clientX >= boardRect.left && clientX <= boardRect.right &&
        clientY >= boardRect.top && clientY <= boardRect.bottom
      const source = (inBoard ? board : main.querySelector<HTMLElement>('.awb-viewport .awb-page')) ?? null
      if (!source) return
      const rect = source.getBoundingClientRect()
      if (!rect.width || !rect.height) return
      const sourceWidth = source.offsetWidth || rect.width
      const sourceHeight = source.offsetHeight || rect.height
      if (source !== lensSource || !replica || !host.contains(replica)) {
        host.replaceChildren()
        replica = source.cloneNode(true) as HTMLElement
        replica.removeAttribute('id')
        replica.querySelectorAll('[id]').forEach(el=>el.removeAttribute('id'))
        replica.setAttribute('aria-hidden', 'true')
        replica.inert = true
        replica.style.position = 'absolute'
        replica.style.margin = '0'
        replica.style.pointerEvents = 'none'
        replica.style.width = sourceWidth + 'px'
        replica.style.height = sourceHeight + 'px'
        replica.style.transformOrigin = '0 0'
        const originals = [...source.querySelectorAll('canvas')]
        replica.querySelectorAll('canvas').forEach((copy, i) => {
          const original = originals[i]
          if (!original) return
          copy.width = original.width; copy.height = original.height
          copy.getContext('2d')?.drawImage(original, 0, 0)
        })
        host.appendChild(replica)
        lensSource = source
      }
      if (!replica) return
      const area = overlay.getBoundingClientRect()
      const diameter = Math.min(size.value * 2, Math.max(120, area.width - 16), Math.max(120, area.height - 16))
      const radius = diameter / 2
      host.style.width = diameter + 'px'; host.style.height = diameter + 'px'
      host.style.left = Math.max(0, Math.min(area.width - diameter, clientX - area.left - radius)) + 'px'
      host.style.top = Math.max(0, Math.min(area.height - diameter, clientY - area.top - radius)) + 'px'
      const factor = magnification.value
      replica.style.transform = 'scale(' + (rect.width / sourceWidth * factor) + ')'
      replica.style.left = (radius - (clientX - rect.left) * factor) + 'px'
      replica.style.top = (radius - (clientY - rect.top) * factor) + 'px'
    }
    function remagnify() {
      if (lastPoint) magnify(lastPoint.x, lastPoint.y, lastPoint.overlay)
    }
    function setMode(value: Mode) {
      resetLens()
      mode.value = mode.value === value ? 'none' : value
      pointerVisible.value = mode.value === 'spotlight'
      menu.value = false
    }
    function move(event: PointerEvent) {
      const rect = (event.currentTarget as HTMLElement).getBoundingClientRect()
      if (rect.width <= 0 || rect.height <= 0) return
      x.value = Math.max(0, Math.min(100, (event.clientX - rect.left) / rect.width * 100))
      y.value = Math.max(0, Math.min(100, (event.clientY - rect.top) / rect.height * 100))
      pointerVisible.value = true
      if (mode.value === 'magnifier') {
        const overlay = event.currentTarget as HTMLElement
        lastPoint = { x: event.clientX, y: event.clientY, overlay }
        if (lens.value) remagnify()
        else void nextTick(remagnify)
      }
    }
    function key(event: KeyboardEvent) {
      if (event.key !== 'Escape') return
      if (mode.value !== 'none') {
        resetLens()
        event.preventDefault(); event.stopImmediatePropagation(); mode.value = 'none'
      } else if (menu.value) {
        event.preventDefault(); event.stopImmediatePropagation(); menu.value = false
      }
    }
    onMounted(() => window.addEventListener('keydown', key, true))
    onBeforeUnmount(() => { window.removeEventListener('keydown', key, true); stopTick() })
    return () => <>
      {mode.value !== 'none' && <div
        class={['awb-teaching-overlay', 'mode-' + mode.value]}
        aria-label={labels[mode.value] + '演示层（不写入批注）'}
        onPointermove={move} onPointerdown={move}
        onPointerleave={() => { if (mode.value === 'laser') pointerVisible.value = false }}
        style={{ '--aid-x': x.value + '%', '--aid-y': y.value + '%', '--aid-size': size.value + 'px' }}
      >
        {mode.value === 'spotlight' && <div class="awb-aid-spotlight" />}
        {mode.value === 'laser' && pointerVisible.value && <div class="awb-aid-laser" />}
        {mode.value === 'magnifier' && pointerVisible.value && <div ref={lens} class="awb-aid-magnifier" aria-hidden="true" />}
        {mode.value === 'curtain' && <div class="awb-aid-curtain" style={{ top: reveal.value + '%' }}><span>遮幕</span></div>}
      </div>}
      <div class={['awb-teaching-dock', props.embedded && 'is-stage']} aria-label="授课辅助" hidden={props.embedded && !menu.value && mode.value === 'none' && !timerVisible.value}>
        {!props.embedded && <button type="button" class={['ghost sm', menu.value && 'on']} aria-expanded={menu.value}
          onClick={() => { menu.value = !menu.value }}>授课工具 ⋯</button>}
        {mode.value !== 'none' && <div class="awb-aid-controls" role="group" aria-label="当前授课工具">
          <b>{labels[mode.value]}</b>
          {(mode.value === 'spotlight' || mode.value === 'magnifier') && <label>范围<input type="range" min="60" max="300" step="10"
            aria-label={mode.value=== 'spotlight' ? '聚光灯范围' : '放大镜范围'} value={size.value} onInput={e => { size.value = Number((e.target as HTMLInputElement).value); remagnify() }} /></label>}
          {mode.value === 'magnifier' && <label>倍率<select aria-label="放大镜倍率" value={magnification.value} onChange={e=>{magnification.value=Number((e.target as HTMLSelectElement).value);remagnify()}}><option value="1.5">1.5×</option><option value="2">2×</option><option value="3">3×</option></select></label>}
          {mode.value === 'curtain' && <label>揭示<input type="range" min="0" max="100" step="5"
            aria-label="遮幕揭示比例" value={reveal.value} onInput={e => { reveal.value = Number((e.target as HTMLInputElement).value) }} /></label>}
          <button type="button" class="ghost sm" onClick={() => { resetLens(); mode.value = 'none' }}>结束</button>
        </div>}
        {menu.value && <div class="awb-teaching-menu" role="group" aria-label="教学辅助工具">
          <button type="button" class={['ghost', mode.value === 'spotlight' && 'on']} onClick={() => setMode('spotlight')}>◉ 聚光灯</button>
          <button type="button" class={['ghost', mode.value === 'laser' && 'on']} onClick={() => setMode('laser')}>● 激光笔</button>
          <button type="button" class={['ghost', mode.value === 'magnifier' && 'on']} onClick={() => setMode('magnifier')}>⊕ 放大镜</button>
          <button type="button" class={['ghost', mode.value === 'curtain' && 'on']} onClick={() => setMode('curtain')}>▧ 遮幕</button>
          <button type="button" class="ghost" onClick={() => { timerVisible.value = !timerVisible.value; menu.value = false }}>◴ 课堂计时</button>
          <button type="button" class="ghost" onClick={() => emit('zoom-in')}>＋ 放大题面</button>
          <button type="button" class="ghost" onClick={() => emit('zoom-out')}>− 缩小题面</button>
          <button type="button" class="ghost" onClick={() => { emit('fit'); menu.value = false }}>适应屏幕</button>
        </div>}
        {timerVisible.value && <section class="awb-aid-timer" aria-label="课堂计时器">
          <header><b>课堂倒计时</b><button type="button" class="ghost sm" aria-label="关闭计时器" onClick={() => { stopTick(); timerVisible.value = false }}>×</button></header>
          <output aria-live="off" class={remaining.value === 0 ? 'done' : ''}>{format.value}</output>
          {remaining.value === 0 && <span role="status">时间到</span>}
          <div class="awb-timer-presets">{[60, 180, 300, 600].map(s => <button key={s} type="button" class={['ghost sm', duration.value === s && 'on']} onClick={() => resetTimer(s)}>{s / 60}分</button>)}</div>
          <div class="awb-timer-presets"><button type="button" class="primary sm" onClick={startPause}>{running.value ? '暂停' : '开始'}</button><button type="button" class="ghost sm" onClick={() => resetTimer()}>重置</button></div>
        </section>}
      </div>
    </>
  },
})