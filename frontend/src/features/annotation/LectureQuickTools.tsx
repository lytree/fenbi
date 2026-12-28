import {webState} from '../../shared/api/web-state'
import { computed, defineComponent, onBeforeUnmount, onMounted, ref, type PropType } from 'vue'
import type { AnnotationTool } from './annotation-model'
import LectureStageIcon, { type StageIconName } from './LectureStageIcon'

export type LectureDock = 'bottom' | 'left' | 'right' | 'both'
export const LECTURE_DOCKS: Record<LectureDock, string> = {
  bottom: '仅底栏', left: '左侧', right: '右侧', both: '双侧',
}
const keys = Object.keys(LECTURE_DOCKS) as LectureDock[]
const storageKey = 'fenbi.lecture.dock.v2'
export function readLectureDock(): LectureDock {
  try {
    const value = webState.getItem(storageKey) as LectureDock
    if (keys.includes(value)) return value
  } catch { /* layout preference is optional */ }
  return 'bottom'
}
export function saveLectureDock(value: LectureDock) {
  if (!keys.includes(value)) return
  try { webState.setItem(storageKey, value) } catch { /* no annotation write */ }
}

const quickTools: { id: AnnotationTool; icon: StageIconName; label: string }[] = [
  { id: 'browse', icon: 'browse', label: '浏览' },
  { id: 'pen', icon: 'pen', label: '画笔' },
  { id: 'highlighter', icon: 'highlight', label: '荧光' },
  { id: 'eraser', icon: 'erase', label: '橡皮' },
  { id: 'select', icon: 'select', label: '选择' },
]

/** 两侧共享同一个授课状态；只是快捷入口，不创建新的批注文档。 */
export const LectureQuickTools = defineComponent({
  name: 'LectureQuickTools',
  props: {
    dock: { type: String as PropType<LectureDock>, required: true },
    tool: { type: String as PropType<AnnotationTool>, required: true },
    canPrev: Boolean, canNext: Boolean, lessonActive: Boolean, canUndo: Boolean, canRedo: Boolean,
    pagesOpen: Boolean, whiteboardOpen: Boolean, hasWhiteboard: Boolean, penSettingsOpen: Boolean,
  },
  emits: ['tool', 'prev', 'next', 'undo', 'redo', 'pages', 'board', 'pen-settings'],
  setup(props, { emit }) {
    const sides = computed(() => props.dock === 'bottom' ? [] : props.dock === 'both' ? ['left', 'right'] : [props.dock])
    const button = (icon: StageIconName, label: string, action: () => void, disabled = false, pressed?: boolean) =>
      <button type="button" class={['awb-quick-button', pressed && 'on']} title={label} aria-label={label}
        aria-pressed={pressed} disabled={disabled} onClick={action}><LectureStageIcon name={icon}/></button>
    return () => <>{sides.value.map(side =>
      <aside key={side} class={['awb-quick-rail', 'rail-' + side]} aria-label={side === 'left' ? '左侧授课快捷栏' : '右侧授课快捷栏'}>
        <div class="awb-quick-group">
          {quickTools.map(t => button(t.icon, t.label, () => emit('tool', t.id), false, props.tool === t.id))}
          {button('gear', '画笔设置', () => emit('pen-settings'), false, props.penSettingsOpen)}
        </div>
        <div class="awb-quick-group">
          {button('undo', '撤销', () => emit('undo'), !props.canUndo)}
          {button('redo', '重做', () => emit('redo'), !props.canRedo)}
        </div>
        <div class="awb-quick-group">
          {button('up', props.lessonActive ? '上一步' : '上一题', () => emit('prev'), !props.canPrev)}
          {button('pages', '题页总览', () => emit('pages'), false, props.pagesOpen)}
          {button('down', props.lessonActive ? '下一步' : '下一题', () => emit('next'), !props.canNext)}
          {props.hasWhiteboard && button('board', '试卷白板', () => emit('board'), false, props.whiteboardOpen)}
        </div>
      </aside>
    )}</>
  },
})

const pageSize = 30
/** 页览只读取题干摘要和当前序号，不生成试卷副本、不修改作答记录。 */
export const LecturePageOverview = defineComponent({
  name: 'LecturePageOverview',
  props: {
    summaries: { type: Array as PropType<string[]>, required: true },
    current: { type: Number, required: true },
  },
  emits: ['choose', 'close'],
  setup(props, { emit }) {
    const query = ref('')
    const search = ref<HTMLInputElement|null>(null)
    const dialog = ref<HTMLElement|null>(null)
    let returnFocus: HTMLElement|null = null
    onMounted(() => {
      returnFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null
      search.value?.focus()
    })
    onBeforeUnmount(() => { returnFocus?.focus() })
    const page = ref(Math.floor(props.current / pageSize))
    const filtered = computed(() => {
      const term = query.value.trim().toLowerCase()
      const number = /^#?\d+$/.test(term) ? Number(term.replace('#', '')) : null
      return props.summaries.map((text, index) => ({ text, index })).filter(item =>
        !term || (number !== null ? item.index + 1 === number : item.text.toLowerCase().includes(term)))
    })
    const pages = computed(() => Math.max(1, Math.ceil(filtered.value.length / pageSize)))
    const visible = computed(() => filtered.value.slice(page.value * pageSize, (page.value + 1) * pageSize))
    const onKeys = (event: KeyboardEvent) => {
      if(event.key==='Enter' && event.target===search.value && filtered.value.length===1){
        event.preventDefault();event.stopPropagation();emit('choose',filtered.value[0].index)
      }else if(event.key==='Tab'){
        const items=Array.from(dialog.value?.querySelectorAll<HTMLElement>('button:not(:disabled), input:not(:disabled)')??[])
        if(!items.length)return
        const first=items[0],last=items[items.length-1]
        if(event.shiftKey&&document.activeElement===first){event.preventDefault();last.focus()}
        else if(!event.shiftKey&&document.activeElement===last){event.preventDefault();first.focus()}
      }
    }
    return () => <div class="awb-page-overview-shade" onClick={() => emit('close')}>
      <section ref={dialog} onKeydown={onKeys} class="awb-page-overview" role="dialog" aria-modal="true" aria-label="题页总览" onClick={e=>e.stopPropagation()}>
        <header><div><b>题页总览</b><small>第 {props.current + 1} / {props.summaries.length} 题</small></div>
          <button class="ghost sm" type="button" onClick={() => emit('close')}>关闭</button></header>
        <label class="awb-overview-search">搜索题号或题干<input ref={search} aria-label="搜索题号或题干" placeholder="输入题号 / 关键词"
          value={query.value} onInput={e => { query.value = (e.target as HTMLInputElement).value; page.value = 0 }} /></label>
        <div class="awb-overview-grid">
          {visible.value.map(item => <button key={item.index} type="button"
            class={['awb-overview-card', item.index === props.current && 'on']} aria-current={item.index === props.current ? 'page' : undefined}
            onClick={() => emit('choose', item.index)}><b>{item.index + 1}</b><span>{item.text}</span></button>)}
          {!visible.value.length && <p class="awb-muted">未找到相关题目</p>}
        </div>
        <footer><span>{filtered.value.length} 道题</span>
          <button class="ghost sm" type="button" disabled={page.value === 0} onClick={() => page.value--}>上一组</button>
          <span>{page.value + 1} / {pages.value}</span>
          <button class="ghost sm" type="button" disabled={page.value + 1 >= pages.value} onClick={() => page.value++}>下一组</button>
        </footer>
      </section>
    </div>
  },
})
