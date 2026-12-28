import LectureStageIcon from './LectureStageIcon'
import { computed, defineComponent, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'

type Mode = 'none' | 'spotlight' | 'laser' | 'curtain' | 'magnifier'
const labels: Record<Mode, string> = { none: '关闭辅助', spotlight: '聚光灯', laser: '激光笔', curtain: '遮幕', magnifier: '放大镜' }

/** 授课辅助均为临时显示状态，不写入题库、试卷白板或批注。 */
export default defineComponent({
  name: 'TeachingAids',
  props: { embedded: Boolean, suspended: Boolean, menuTrigger: { type: Number, default: 0 }, resetKey: { type: String, default: "" }, selectionOpen: Boolean, exportBusy: Boolean },
  emits: ['zoom-in', 'zoom-out', 'fit', 'menu-change', 'capture', 'export'],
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
    const trajectory = ref<Array<{x:number;y:number;at:number;gesture:number}>>([])
    const trailNow = ref(0)
    let gesture = 0
    let activePointer: number | null = null
    let fade: number | undefined
    const customMinutes = ref('5')
    const timerError = ref('')
    function clearTrail() {
      if (fade !== undefined) window.clearInterval(fade)
      fade = undefined; activePointer = null; trajectory.value = []
    }
    function fadeTrail() {
      trailNow.value = Date.now()
      trajectory.value = trajectory.value.filter(p => trailNow.value - p.at < 850)
      if (!trajectory.value.length && fade !== undefined) { window.clearInterval(fade); fade = undefined }
    }
    function trailPoint() {
      const at = Date.now(); trailNow.value = at
      const last = trajectory.value.at(-1)
      if (!last || last.gesture !== gesture || Math.hypot(last.x-x.value,last.y-y.value)>.15)
        trajectory.value = [...trajectory.value.slice(-99), {x:x.value,y:y.value,at,gesture}]
      if (fade === undefined) fade = window.setInterval(fadeTrail, 40)
    }
    const trailSegments = computed(() => trajectory.value.slice(1).flatMap((p,i) => {
      const a=trajectory.value[i]
      return a.gesture===p.gesture?[{a,p,opacity:Math.max(0,1-(trailNow.value-a.at)/850)}]:[]
    }))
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
      remaining.value = Math.max(0, Math.ceil((endAt - performance.now()) / 1000))
      if (remaining.value === 0) stopTick()
    }
    function startPause() {
      if (running.value) { updateTimer(); stopTick(); return }
      if (!remaining.value) remaining.value = duration.value
      endAt = performance.now() + remaining.value * 1000
      running.value = true
      tick = window.setInterval(updateTimer, 100)
    }
    function hideTimer() {
      if (running.value) updateTimer()
      stopTick(); timerVisible.value = false
    }
    function resetTimer(seconds = duration.value) {
      stopTick()
      duration.value = seconds; customMinutes.value = String(seconds / 60); timerError.value = ""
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
    function closeMode() {
      resetLens(); clearTrail(); mode.value = 'none'; pointerVisible.value = false
    }
    watch(() => props.resetKey, () => { closeMode(); menu.value = false })
    function setMode(value: Mode) {
      clearTrail()
      resetLens()
      mode.value = mode.value === value ? 'none' : value
      pointerVisible.value = mode.value === 'spotlight'
      menu.value = false
    }
    function pointerDown(event: PointerEvent) {
      if (props.suspended || activePointer !== null || (event.pointerType === 'mouse' && event.button !== 0)) return
      activePointer = event.pointerId ?? 1; gesture++
      try { (event.currentTarget as HTMLElement).setPointerCapture?.(activePointer) } catch { /* synthetic or lost pointer */ }
      move(event)
    }
    function pointerUp(event: PointerEvent) {
      if (activePointer !== (event.pointerId ?? 1)) return
      if (event.type !== 'pointercancel') move(event)
      try { (event.currentTarget as HTMLElement).releasePointerCapture?.(activePointer) } catch { /* already released */ }
      activePointer = null
      if (mode.value === 'laser' && event.pointerType !== 'mouse') pointerVisible.value = false
    }
    function move(event: PointerEvent) {
      if (props.suspended) return
      const rect = (event.currentTarget as HTMLElement).getBoundingClientRect()
      if (rect.width <= 0 || rect.height <= 0) return
      x.value = Math.max(0, Math.min(100, (event.clientX - rect.left) / rect.width * 100))
      y.value = Math.max(0, Math.min(100, (event.clientY - rect.top) / rect.height * 100))
      pointerVisible.value = true
      if (activePointer !== null && activePointer === (event.pointerId ?? 1)) {
        if (mode.value === 'laser') trailPoint()
        if (mode.value === 'curtain') reveal.value = y.value
      }
      if (mode.value === 'magnifier') {
        const overlay = event.currentTarget as HTMLElement
        lastPoint = { x: event.clientX, y: event.clientY, overlay }
        if (lens.value) remagnify()
        else void nextTick(remagnify)
      }
    }
    function key(event: KeyboardEvent) {
      if (props.suspended || event.key !== 'Escape' || props.selectionOpen) return
      if (mode.value !== 'none') {
        closeMode()
        event.preventDefault(); event.stopImmediatePropagation()
      } else if (menu.value) {
        event.preventDefault(); event.stopImmediatePropagation(); menu.value = false
      } else if (timerVisible.value) {
        hideTimer(); event.preventDefault(); event.stopImmediatePropagation()
      }
    }
    onMounted(() => window.addEventListener('keydown', key, true))
    onBeforeUnmount(() => { window.removeEventListener('keydown', key, true); stopTick(); clearTrail() })
    return () => <>
      {mode.value !== 'none' && <div
        class={['awb-teaching-overlay', 'mode-' + mode.value]}
        aria-label={labels[mode.value] + '演示层（不写入批注）'}
        onPointermove={move} onPointerdown={pointerDown} onPointerup={pointerUp} onPointercancel={pointerUp} {...{ onLostpointercapture: () => { activePointer = null } }}
        onPointerleave={() => { if (mode.value === 'laser' && activePointer === null) pointerVisible.value = false }}
        style={{ '--aid-x': x.value + '%', '--aid-y': y.value + '%', '--aid-size': size.value + 'px' }}
      >
        {mode.value === 'spotlight' && <div class="awb-aid-spotlight" />}
        {mode.value === 'laser' && <svg class="awb-aid-laser-trail" viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">
          {trailSegments.value.map(({a,p,opacity},i)=><line key={i} x1={a.x} y1={a.y} x2={p.x} y2={p.y} opacity={opacity} vector-effect="non-scaling-stroke" stroke-width="5" stroke-linecap="round"/>)}
        </svg>}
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
          <button type="button" class="ghost sm" onClick={closeMode}>结束</button>
        </div>}
        {menu.value && <div class="awb-teaching-menu" role="group" aria-label="教学辅助工具">
          <button type="button" class={['ghost', mode.value === 'spotlight' && 'on']} onClick={() => setMode('spotlight')}><LectureStageIcon name="spotlight"/>聚光灯</button>
          <button type="button" class={['ghost', mode.value === 'laser' && 'on']} onClick={() => setMode('laser')}><LectureStageIcon name="laser"/>激光笔</button>
          <button type="button" class={['ghost', mode.value === 'magnifier' && 'on']} onClick={() => setMode('magnifier')}><LectureStageIcon name="magnifier"/>放大镜</button>
          <button type="button" class={['ghost', mode.value === 'curtain' && 'on']} onClick={() => setMode('curtain')}><LectureStageIcon name="curtain"/>遮幕</button>
          <button type="button" class="ghost" onClick={() => { if(timerVisible.value)hideTimer();else timerVisible.value=true; menu.value = false }}><LectureStageIcon name="clock"/>课堂计时</button>
          <button type="button" class="ghost" onClick={() => emit('zoom-in')}><LectureStageIcon name="plus"/>放大题面</button>
          <button type="button" class="ghost" onClick={() => emit('zoom-out')}>− 缩小题面</button>
          <button type="button" class="ghost" onClick={() => { emit('fit'); menu.value = false }}><LectureStageIcon name="fit"/>适应屏幕</button>
          <button type="button" class="ghost" disabled={props.exportBusy} onClick={()=>{closeMode();menu.value=false;emit('capture')}}><LectureStageIcon name="rectangle"/>区域截图 PNG</button>
          <button type="button" class="ghost" disabled={props.exportBusy} onClick={()=>{closeMode();menu.value=false;emit('export')}}><LectureStageIcon name="download"/>导出当前题面/白板 PNG</button>
        </div>}
        {timerVisible.value && <section class="awb-aid-timer" aria-label="课堂计时器">
          <header><b>课堂倒计时</b><button type="button" class="ghost sm" aria-label="关闭计时器" onClick={hideTimer}>×</button></header>
          <output aria-live="off" class={remaining.value === 0 ? 'done' : ''}>{format.value}</output>
          {remaining.value === 0 && <span role="status">时间到</span>}
          <div class="awb-timer-presets">{[60, 180, 300, 600].map(s => <button key={s} type="button" class={['ghost sm', duration.value === s && 'on']} onClick={() => resetTimer(s)}>{s / 60}分</button>)}</div>
          <div class="awb-timer-custom"><input aria-label="自定义分钟" type="number" min="1" max="120" step="1" value={customMinutes.value} onInput={e=>{customMinutes.value=(e.target as HTMLInputElement).value;timerError.value=''}}/>
            <button type="button" class="ghost sm" onClick={()=>{const m=Number(customMinutes.value);if(Number.isInteger(m)&&m>=1&&m<=120)resetTimer(m*60);else timerError.value='请输入 1–120 分钟'}}>设置分钟</button></div>
          {timerError.value&&<small role="status">{timerError.value}</small>}
          <div class="awb-timer-presets"><button type="button" class="primary sm" onClick={startPause}>{running.value ? '暂停' : '开始'}</button><button type="button" class="ghost sm" onClick={() => resetTimer()}>重置</button></div>
        </section>}
      </div>
    </>
  },
})