import { computed, defineComponent, onBeforeUnmount, onMounted, ref, watch, type PropType } from 'vue'
import {
  ANNOTATION_LIMITS, createId, normalizedPoint, shapePoints, strokeNearPoint, translateStrokePoints, type AnnotationDoc, type AnnotationPoint, type AnnotationTool,
} from './annotation-model'

/**
 * 整页批注画布。画布坐标使用归一化值，实际 backing store 跟随 CSS 像素和 DPR；
 * 缩放由外层 transform 完成，因此指针换算始终以当前 canvas 的 bounding rect 为准。
 */
export default defineComponent({
  name: 'AnnotationCanvas',
  props: {
    doc: { type: Object as PropType<AnnotationDoc>, required: true },
    suspended: Boolean,
    tool: { type: String as PropType<AnnotationTool>, required: true },
    color: { type: String, required: true },
    width: { type: Number, required: true },
    pageHeight: { type: Number, required: true },
    zoom: { type: Number, required: true },
  },
  emits: ['before-edit', 'change', 'text', 'erase'],
  setup(props, { emit }) {
    const canvas = ref<HTMLCanvasElement | null>(null)
    let observer: ResizeObserver | null = null
    let activePointer: number | null = null
    let drawing = false
    let currentStrokeId = ''
    let drawingTool: AnnotationTool = 'browse'
    const selectedId = ref('')
    const selected = computed(() => props.tool === 'select' ? props.doc.strokes.find(s => s.id === selectedId.value) : undefined)
    let dragOrigin: AnnotationPoint = [0, 0]
    let dragPoints: AnnotationPoint[] = []
    let dragChanged = false
    const bounds = computed(() => {
      const points = selected.value?.points
      if (!points?.length) return null
      const xs = points.map(p => p[0]), ys = points.map(p => p[1])
      return { left: Math.min(...xs) * 100 + '%', top: Math.min(...ys) * 100 + '%',
        width: (Math.max(...xs) - Math.min(...xs)) * 100 + '%', height: (Math.max(...ys) - Math.min(...ys)) * 100 + '%' }
    })
    const duplicate = () => {
      const stroke = selected.value
      if (props.suspended || !stroke || props.doc.strokes.length >= ANNOTATION_LIMITS.strokes ||
          props.doc.strokes.reduce((n, s) => n + s.points.length, 0) + stroke.points.length > ANNOTATION_LIMITS.totalPoints) return
      emit('before-edit')
      const id = createId('ink')
      const dx = Math.max(...stroke.points.map(p => p[0])) > .95 ? -.025 : .025
      const dy = Math.max(...stroke.points.map(p => p[1])) > .95 ? -.025 : .025
      props.doc.strokes.push({ ...stroke, id, points: translateStrokePoints(stroke.points, dx, dy) })
      selectedId.value = id
      emit('change', true)
    }
    const remove = () => {
      if (props.suspended || !selected.value) return
      emit('before-edit')
      props.doc.strokes = props.doc.strokes.filter(s => s.id !== selectedId.value)
      selectedId.value = ''
      emit('change', true)
    }

    const redraw = () => {
      const element = canvas.value
      if (!element) return
      const rect = element.getBoundingClientRect()
      const cssWidth = Math.max(1, rect.width)
      const cssHeight = Math.max(1, rect.height)
      const dpr = Math.min(window.devicePixelRatio || 1, 2.5)
      const targetWidth = Math.round(cssWidth * dpr)
      const targetHeight = Math.round(cssHeight * dpr)
      if (element.width !== targetWidth || element.height !== targetHeight) {
        element.width = targetWidth
        element.height = targetHeight
      }
      const context = element.getContext('2d')
      if (!context) return
      context.setTransform(dpr, 0, 0, dpr, 0, 0)
      context.clearRect(0, 0, cssWidth, cssHeight)
      // CSS 尺寸是设计尺寸 × zoom；直接按当前实际宽高绘制，线宽也随缩放自然变化。
      const scaleX = cssWidth / 1000
      const scaleY = cssHeight / Math.max(props.pageHeight, 1)
      for (const stroke of props.doc.strokes) {
        if (stroke.points.length === 0) continue
        context.save()
        context.strokeStyle = stroke.color
        context.fillStyle = stroke.color
        context.lineWidth = Math.max(0.6, stroke.width * scaleX)
        context.lineCap = 'round'
        context.lineJoin = 'round'
        if (stroke.tool === 'highlighter') {
          context.globalAlpha = 0.32
          context.lineWidth = Math.max(2, stroke.width * 2.4 * scaleX)
        }
        context.beginPath()
        const first = stroke.points[0]
        context.moveTo(first[0] * cssWidth, first[1] * cssHeight)
        if (stroke.points.length === 1) {
          context.arc(first[0] * cssWidth, first[1] * cssHeight,
            Math.max(0.6, stroke.width * scaleX / 2), 0, Math.PI * 2)
          context.fill()
        } else {
          for (let i = 1; i < stroke.points.length; i += 1) {
            const point = stroke.points[i]
            const previous = stroke.points[i - 1]
            const midX = (previous[0] + point[0]) / 2 * cssWidth
            const midY = (previous[1] + point[1]) / 2 * cssHeight
            context.quadraticCurveTo(previous[0] * cssWidth, previous[1] * cssHeight, midX, midY)
          }
          const last = stroke.points[stroke.points.length - 1]
          context.lineTo(last[0] * cssWidth, last[1] * cssHeight)
          context.stroke()
        }
        context.restore()
      }
      // 保持 scaleY 被引用，提醒后续维护者：若改为等比坐标，必须同时修改命中测试。
      void scaleY
    }

    const pointFromEvent = (event: PointerEvent): AnnotationPoint => {
      const rect = (event.currentTarget as HTMLElement).getBoundingClientRect()
      return normalizedPoint(event.clientX, event.clientY, rect)
    }

    const onPointerDown = (event: PointerEvent) => {
      if (props.suspended || event.button !== 0 || activePointer !== null) return
      if (props.tool === 'text') {
        event.preventDefault()
        emit('text', pointFromEvent(event))
        return
      }
      if (props.tool === 'browse') return
      if (props.tool === 'select') {
        event.preventDefault()
        event.stopPropagation()
        const point = pointFromEvent(event)
        const hit = [...props.doc.strokes].reverse().find(s => strokeNearPoint(s, point, props.pageHeight, 14 + s.width / 2))
        selectedId.value = hit?.id ?? ''
        if (!hit) return
        activePointer = event.pointerId
        drawingTool = 'select'
        drawing = true
        dragOrigin = point
        dragPoints = hit.points.map(p => [p[0], p[1]])
        dragChanged = false
        ;(event.currentTarget as HTMLElement).setPointerCapture(event.pointerId)
        return
      }
      event.preventDefault()
      event.stopPropagation()
      activePointer = event.pointerId
      drawingTool = props.tool
      ;(event.currentTarget as HTMLElement).setPointerCapture(event.pointerId)
      emit('before-edit')
      const point = pointFromEvent(event)
      if (props.tool === 'eraser') {
        drawing = true
        emit('erase', point)
        return
      }
      drawing = true
      currentStrokeId = createId('ink')
      props.doc.strokes.push({
        id: currentStrokeId,
        tool: props.tool === 'highlighter' ? 'highlighter' : 'pen',
        color: props.color,
        width: props.width,
        points: [point],
      })
      emit('change', false)
      redraw()
    }

    const onPointerMove = (event: PointerEvent) => {
      if (props.suspended || !drawing || event.pointerId !== activePointer) return
      event.preventDefault()
      event.stopPropagation()
      const point = pointFromEvent(event)
      if (drawingTool === 'select') {
        const stroke = selected.value
        if (!stroke) return
        const dx = point[0] - dragOrigin[0], dy = point[1] - dragOrigin[1]
        if (!dragChanged && Math.hypot(dx, dy) < .0005) return
        if (!dragChanged) { emit('before-edit'); dragChanged = true }
        stroke.points = translateStrokePoints(dragPoints, dx, dy)
        emit('change', false)
        redraw()
        return
      }
      if (drawingTool === 'eraser') {
        emit('erase', point)
        return
      }
      const stroke = props.doc.strokes.find(item => item.id === currentStrokeId)
      if (!stroke || stroke.points.length >= 4000) return
      if (drawingTool !== 'pen' && drawingTool !== 'highlighter') {
        stroke.points = shapePoints(drawingTool, stroke.points[0], point, props.pageHeight, stroke.width)
        emit('change', false)
        redraw()
        return
      }
      const last = stroke.points[stroke.points.length - 1]
      // 过滤亚像素级重复点，避免慢速触屏迅速耗尽单笔点数上限。
      if (Math.abs(last[0] - point[0]) < 0.00015 && Math.abs(last[1] - point[1]) < 0.00015) return
      stroke.points.push(point)
      emit('change', false)
      redraw()
    }

    const finish = (event: PointerEvent) => {
      if (drawing && event.type === 'pointerup' && drawingTool !== 'eraser') onPointerMove(event)
      if (event.pointerId !== activePointer) return
      finishCapturedPointer()
    }
    const finishCapturedPointer = () => {
      const pointer = activePointer
      if (pointer === null) return
      if (drawing && (drawingTool !== 'select' || dragChanged)) emit('change', true)
      drawing = false
      currentStrokeId = ''
      activePointer = null
      if (canvas.value?.hasPointerCapture?.(pointer)) canvas.value.releasePointerCapture(pointer)
    }

    watch(() => props.suspended, value => { if (value) finishCapturedPointer() })
    watch(() => props.doc, redraw, { deep: true })
    watch(() => props.tool, tool => { if (tool !== 'select') selectedId.value = '' })
    watch(() => [props.pageHeight, props.zoom, props.tool], () => requestAnimationFrame(redraw))

    onMounted(() => {
      const element = canvas.value
      if (!element) return
      observer = new ResizeObserver(() => redraw())
      observer.observe(element)
      requestAnimationFrame(redraw)
    })
    onBeforeUnmount(() => observer?.disconnect())

    return () => (
      <>
      <canvas
        ref={canvas}
        class={['awb-ink-canvas', `tool-${props.tool}`]}
        aria-label="批注画布；使用画笔、荧光笔或橡皮时可直接书写"
        onPointerdown={onPointerDown}
        onPointermove={onPointerMove}
        onPointerup={finish}
        onPointercancel={finish}
        {...{ onLostpointercapture: finish }}
      />
      {selected.value && bounds.value && <>
        <span class="awb-stroke-selection" style={bounds.value} aria-hidden="true" />
        <div class="awb-selection-actions" role="group" aria-label="选中笔迹操作">
          <button type="button" class="ghost sm" onClick={duplicate}>复制对象</button>
          <button type="button" class="ghost sm danger" onClick={remove}>删除对象</button>
        </div>
      </>}
      </>
    )
  },
})
