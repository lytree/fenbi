import { defineComponent, onBeforeUnmount, onMounted, ref, watch, type PropType } from 'vue'
import {
  createId, normalizedPoint, shapePoints, type AnnotationDoc, type AnnotationPoint, type AnnotationTool,
} from './annotation-model'

/**
 * 整页批注画布。画布坐标使用归一化值，实际 backing store 跟随 CSS 像素和 DPR；
 * 缩放由外层 transform 完成，因此指针换算始终以当前 canvas 的 bounding rect 为准。
 */
export default defineComponent({
  name: 'AnnotationCanvas',
  props: {
    doc: { type: Object as PropType<AnnotationDoc>, required: true },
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
      if (event.button !== 0 || activePointer !== null) return
      if (props.tool === 'text') {
        event.preventDefault()
        emit('text', pointFromEvent(event))
        return
      }
      if (props.tool === 'browse') return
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
      if (!drawing || event.pointerId !== activePointer) return
      event.preventDefault()
      event.stopPropagation()
      const point = pointFromEvent(event)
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
      if (drawing) emit('change', true)
      drawing = false
      currentStrokeId = ''
      activePointer = null
      if ((event.currentTarget as HTMLElement).hasPointerCapture?.(event.pointerId)) {
        ;(event.currentTarget as HTMLElement).releasePointerCapture(event.pointerId)
      }
    }

    watch(() => props.doc, redraw, { deep: true })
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
      <canvas
        ref={canvas}
        class={['awb-ink-canvas', `tool-${props.tool}`]}
        aria-label="批注画布；使用画笔、荧光笔或橡皮时可直接书写"
        onPointerdown={onPointerDown}
        onPointermove={onPointerMove}
        onPointerup={finish}
        onPointercancel={finish}
      />
    )
  },
})
