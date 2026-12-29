import { computed, defineComponent, onMounted, onUnmounted, ref, type PropType } from 'vue'
import { editorIcon, type EditorIconName } from '../editor/EditorActionIcon'
import AiExplainDialog from '../grading/AiExplainDialog'
import { explainQuestion, loadAiSettings } from '../../shared/api/ai'
import type { Question } from '../../types'
import { renderMaterial, renderStem } from '../../shared/render/markdown'
import {
  addManualSlide,
  defaultStyle,
  effectiveSlide,
  generateLecture,
  lectureHref,
  moveSlide,
  optionKey,
  readLecture,
  readLectureSource,
  readPresentation,
  saveLecture,
  savePresentation,
  availableSources,
  checkOwner,
  type LectureDraft,
  type LectureSlide,
  type LectureSource,
  type LectureStyle,
} from '../../features/lesson/lecture-model'
import '../../features/lesson/lecture-studio.scss'
const icon =
  (name: EditorIconName, rotate = 0) =>
  ({ size = 18 }: { size?: number }) => (
    <span
      style={{
        display: 'inline-flex',
        width: size + 'px',
        height: size + 'px',
        transform: 'rotate(' + rotate + 'deg)',
      }}
    >
      {editorIcon(name)}
    </span>
  )
const ArrowLeft = icon('back'),
  ArrowUp = icon('down', 180),
  ArrowDown = icon('down'),
  BookOpen = icon('book'),
  ChevronLeft = ArrowLeft,
  ChevronRight = icon('next'),
  Download = icon('download'),
  Eye = icon('eye'),
  EyeOff = icon('collapse'),
  Maximize = icon('expand'),
  Pencil = icon('pen'),
  Eraser = icon('eraser'),
  RotateCcw = icon('sync'),
  Settings = icon('gear'),
  Trash2 = icon('trash'),
  Plus = icon('plus'),
  PanelLeft = icon('list'),
  PanelRight = icon('gear'),
  Undo2 = icon('undo'),
  Redo2 = icon('redo'),
  X = icon('close')
const ConfirmDialog = defineComponent({
  props: { open: Boolean },
  emits: ['openChange'],
  setup(p, { slots, emit }) {
    return () =>
      p.open ? (
        <dialog
          class="lc-dialog"
          ref={(el) => {
            if (el instanceof HTMLDialogElement && !el.open) el.showModal()
          }}
          onCancel={() => emit('openChange', false)}
        >
          {slots.default?.()}
        </dialog>
      ) : null
  },
})
const action = (I: any, label: string, run: () => void, disabled = false, active = false) => (
  <button
    type="button"
    class={['lc-icon', active && 'lc-active']}
    title={label}
    aria-label={label}
    disabled={disabled}
    aria-pressed={active || undefined}
    onClick={run}
  >
    <I size={18} />
  </button>
)
const button = (label: string, run: () => void, primary = false, disabled = false) => (
  <button type="button" class={['lc-btn', primary && 'lc-primary']} disabled={disabled} onClick={run}>
    {label}
  </button>
)
const select = (label: string, value: string, options: [string, string][], change: (v: string) => void) => (
  <label class="lc-field">
    <span>{label}</span>
    <select aria-label={label} value={value} onChange={(e: any) => change(e.target.value)}>
      {options.map(([v, t]) => (
        <option key={v} value={v}>
          {t}
        </option>
      ))}
    </select>
  </label>
)
const input = (label: string, v: string, change: (v: string) => void, multi = false) => (
  <label class="lc-field">
    <span>{label}</span>
    {multi ? (
      <textarea aria-label={label} value={v} onInput={(e: any) => change(e.target.value)} rows={4} />
    ) : (
      <input aria-label={label} value={v} onInput={(e: any) => change(e.target.value)} />
    )}
  </label>
)
const slider = (label: string, v: number, min: number, max: number, change: (v: number) => void) => (
  <label class="lc-field lc-range">
    <span>
      {label} <b>{v}</b>
    </span>
    <input
      aria-label={label}
      type="range"
      min={min}
      max={max}
      step={min === 75 ? 5 : 1}
      value={v}
      onInput={(e: any) => change(Number(e.target.value))}
    />
  </label>
)
const layoutOpts: [string, string][] = [
  ['split', '材料 / 题目分屏'],
  ['question', '题目单页'],
  ['material', '材料单页'],
  ['board', '白板'],
]
const answerOpts: [string, string][] = [
  ['manual', '点击揭示'],
  ['always', '始终显示'],
  ['hidden', '始终隐藏'],
]
const mode = (slide: LectureSlide) =>
  slide.kind === 'material' ? '材料' : slide.kind === 'manual' ? '补充' : '题目'
const table = (rows: string[][]) =>
  rows.length ? (
    <table class="lc-slide-table">
      <thead>
        <tr>
          {rows[0]!.map((v, i) => (
            <th scope="col" key={i}>
              {v}
            </th>
          ))}
        </tr>
      </thead>
      <tbody>
        {rows.slice(1).map((row, i) => (
          <tr key={i}>
            {row.map((v, j) => (
              <td key={j}>{v}</td>
            ))}
          </tr>
        ))}
      </tbody>
    </table>
  ) : null
export const LectureStage = defineComponent({
  name: 'FenbiLectureStage',
  props: {
    draft: { type: Object as PropType<LectureDraft>, required: true },
    slide: { type: Object as PropType<LectureSlide>, required: true },
    revealed: Boolean,
  },
  setup(p, { slots }) {
    return () => {
      const s = effectiveSlide(p.draft, p.slide),
        q = p.slide,
        show = s.answer === 'always' || (s.answer === 'manual' && p.revealed)
      const mat = (
        <div class="lc-slide-material">
          <h3>材料</h3>
          <div class="lc-rich" innerHTML={renderMaterial(q.kind === 'material' ? q.body : q.material || (q.table.length ? '' : '本页无共享材料'))} />
          {table(q.table)}
        </div>
      )
      const body = (
        <div class="lc-slide-question">
          <h2>{q.title}</h2>
          {q.body && <div class="lc-slide-body lc-rich" innerHTML={renderStem(q.body)} />}
          {q.options.length > 0 && (
            <div class="lc-slide-options">
              {q.options.map((o, i) => (
                <div key={i}>
                  <span
                    class={[
                      'lc-slide-letter',
                      show &&
                        q.answer.split(/[、,，\s]+/).includes(optionKey(q,i)) &&
                        'lc-answer-letter',
                    ]}
                  >
                    {optionKey(q,i)}
                  </span>
                  <div class="lc-rich" innerHTML={renderStem(o)} />
                </div>
              ))}
            </div>
          )}
          {q.answer && show && (
            <div class="lc-slide-answer">
              <b>答案 / 参考要点</b>
              <div class="lc-rich" innerHTML={renderStem(q.answer)} />
            </div>
          )}
        </div>
      )
      return (
        <section
          class={['lc-stage', 'lc-stage-' + s.theme, 'lc-stage-' + s.layout]}
          data-layout={s.layout}
          data-theme={s.theme}
          data-ratio={s.ratio}
          style={{ aspectRatio: s.ratio.replace(':', ' / '), '--lc-scale': String(s.font / 100) }}
          aria-label="讲解放映画面"
        >
          <div class="lc-slide-inner">
            <header>
              <span>Fenbi · 讲解课件</span>
              <span>{p.draft.name}</span>
            </header>
            <div class="lc-slide-main">
              {s.layout === 'board' ? (
                <div class="lc-slide-board">
                  <h2>{q.title || '白板'}</h2>
                  {q.body && <p>{q.body}</p>}
                </div>
              ) : s.layout === 'material' ? (
                <div class="lc-solo-material">
                  <h2>{q.title}</h2>
                  {mat}
                </div>
              ) : s.layout === 'question' ? (
                body
              ) : (
                <>
                  {mat}
                  {body}
                </>
              )}
            </div>
            {s.footer && (
              <footer>
                <span>讲解课件</span>
                <b>
                  {p.draft.slides.findIndex((x) => x.id === q.id) + 1} / {p.draft.slides.length}
                </b>
              </footer>
            )}
          </div>
          {slots.default?.()}
        </section>
      )
    }
  },
})
type Point = { x: number; y: number }
type Stroke = { highlight: boolean; points: Point[]; color: string; width: number }
export const LecturePlayer = defineComponent({
  name: 'FenbiIndependentLecturePlayer',
  props: {
    draft: { type: Object as PropType<LectureDraft>, required: true },
    start: { type: String, required: true },
  },
  setup(p) {
    const current = ref(
        Math.max(
          0,
          p.draft.slides.findIndex((s) => s.id === p.start),
        ),
      ),
      revealed = ref<Record<string, boolean>>({}),
      board = ref(false),
      pen = ref<'none' | 'highlight' | 'pen' | 'eraser'>('none'),
      active = ref<Stroke | null>(null),
      book = ref<Record<string, Stroke[]>>({}),
      redo = ref<Record<string, Stroke[]>>({}),
      clear = ref(false),
      notice = ref('')
    const slide = computed(() => p.draft.slides[current.value]!),
      key = computed(() => slide.value.id + (board.value ? ':board' : '')),
      strokes = computed(() => book.value[key.value] || []),
      present = computed(() =>
        board.value ? { ...slide.value, layout: 'board' as const, title: '白板', body: '' } : slide.value,
      )
    function step(diff: number) {
      active.value = null
      board.value = false
      current.value = Math.max(0, Math.min(p.draft.slides.length - 1, current.value + diff))
    }
    const reveal = () => {
      revealed.value[slide.value.id] = !revealed.value[slide.value.id]
    }
    const coord = (e: PointerEvent) => {
      const r = (e.currentTarget as SVGSVGElement).getBoundingClientRect()
      return {
        x: Math.max(0, Math.min(1000, ((e.clientX - r.left) / r.width) * 1000)),
        y: Math.max(0, Math.min(560, ((e.clientY - r.top) / r.height) * 560)),
      }
    }
    const down = (e: PointerEvent) => {
      if (pen.value === 'none') return
      ;(e.currentTarget as SVGSVGElement).setPointerCapture?.(e.pointerId)
      const pt = coord(e)
      if (pen.value === 'eraser') {
        const i = strokes.value.findIndex((s) => s.points.some((q) => Math.hypot(q.x - pt.x, q.y - pt.y) < 20))
        if (i >= 0) {
          redo.value[key.value] = [...(redo.value[key.value] || []), strokes.value[i]!]
          book.value[key.value] = strokes.value.filter((_, j) => j !== i)
        }
        return
      }
      active.value = {
        highlight: pen.value === 'highlight',
        points: [pt],
        color: p.draft.style.ink,
        width: p.draft.style.inkWidth,
      }
    }
    const move = (e: PointerEvent) => {
      if (active.value && active.value.points.length < 3000)
        active.value = { ...active.value, points: [...active.value.points, coord(e)] }
    }
    const end = () => {
      if (active.value) {
        book.value[key.value] = [...strokes.value, active.value].slice(-120)
        redo.value[key.value] = []
        active.value = null
      }
    }
    const undo = () => {
      const last = strokes.value.at(-1)
      if (last) {
        redo.value[key.value] = [...(redo.value[key.value] || []), last]
        book.value[key.value] = strokes.value.slice(0, -1)
      }
    }
    const redoOne = () => {
      const rs = redo.value[key.value] || [],
        last = rs.at(-1)
      if (last) {
        book.value[key.value] = [...strokes.value, last]
        redo.value[key.value] = rs.slice(0, -1)
      }
    }
    const svg = () => (
      <svg
        class={['lc-ink', pen.value === 'none' && 'lc-ink-off']}
        viewBox="0 0 1000 560"
        preserveAspectRatio="none"
        aria-label="放映批注画布"
        onPointerdown={down}
        onPointermove={move}
        onPointerup={end}
        onPointercancel={end}
      >
        {[...strokes.value, ...(active.value ? [active.value] : [])].map((s, i) => (
          <polyline
            key={i}
            points={s.points.map((q) => q.x + ',' + q.y).join(' ')}
            stroke={s.color}
            stroke-opacity={s.highlight ? 0.35 : 1}
            stroke-width={s.highlight ? s.width * 4 : s.width}
            fill="none"
            stroke-linecap="round"
            stroke-linejoin="round"
          />
        ))}
      </svg>
    )
    const keys = (e: KeyboardEvent) => {
      if (clear.value || (e.target as HTMLElement | null)?.matches('input,textarea,select,button')) return
      if (e.key === 'ArrowRight' || e.key === 'PageDown') {
        e.preventDefault()
        step(1)
      }
      if (e.key === 'ArrowLeft' || e.key === 'PageUp') {
        e.preventDefault()
        step(-1)
      }
      if (e.key === ' ') {
        e.preventDefault()
        if (effectiveSlide(p.draft, slide.value).answer === 'manual') reveal()
      }
      if (e.key === 'Escape') pen.value = 'none'
    }
    onMounted(() => window.addEventListener('keydown', keys))
    onUnmounted(() => window.removeEventListener('keydown', keys))
    const full = async () => {
      try {
        if (document.fullscreenElement) await document.exitFullscreen()
        else await document.documentElement.requestFullscreen()
      } catch {
        notice.value = '浏览器不支持或拒绝全屏，请使用窗口放映。'
      }
    }
    return () => (
      <main class="lc-player">
        <div class="lc-playerhead">
          <a href={'?tool=lecture&paper=' + encodeURIComponent(p.draft.paperId) + '&edit=1#lecture/fenbi'}>
            <ArrowLeft size={18} /> 讲解配置
          </a>
          <span>{p.draft.name} · 独立放映</span>
          <span class="lc-muted">独立快照 · 笔迹仅本次放映有效</span>
        </div>
        <div class="lc-playerstage">
          <LectureStage draft={p.draft} slide={present.value} revealed={revealed.value[slide.value.id]}>
            {{ default: svg }}
          </LectureStage>
        </div>
        <div class="lc-player-toolbar" role="toolbar" aria-label="放映工具">
          {action(ChevronLeft, '上一页', () => step(-1), current.value === 0)}
          <span>
            {current.value + 1}/{p.draft.slides.length}
          </span>
          {action(ChevronRight, '下一页', () => step(1), current.value === p.draft.slides.length - 1)}
          <i />
          {action(
            revealed.value[slide.value.id] ? EyeOff : Eye,
            '揭示 / 隐藏答案',
            reveal,
            !slide.value.answer || effectiveSlide(p.draft, slide.value).answer !== 'manual',
          )}
          {action(
            Pencil,
            '画笔',
            () => (pen.value = pen.value === 'pen' ? 'none' : 'pen'),
            false,
            pen.value === 'pen',
          )}
          {action(
            Pencil,
            '荧光笔',
            () => (pen.value = pen.value === 'highlight' ? 'none' : 'highlight'),
            false,
            pen.value === 'highlight',
          )}
          {action(
            Eraser,
            '橡皮',
            () => (pen.value = pen.value === 'eraser' ? 'none' : 'eraser'),
            false,
            pen.value === 'eraser',
          )}
          {action(Undo2, '撤销批注', undo, !strokes.value.length)}
          {action(Redo2, '重做批注', redoOne, !(redo.value[key.value] || []).length)}
          {action(Trash2, '清除本页批注', () => (clear.value = true), !strokes.value.length)}
          {action(
            PanelLeft,
            '切换白板',
            () => {
              board.value = !board.value
              active.value = null
            },
            false,
            board.value,
          )}
          {action(X, '退出标注', () => (pen.value = 'none'), pen.value === 'none')}
          {action(Maximize, '全屏放映', () => void full())}
        </div>
        {notice.value && (
          <p role="status" class="lc-status">
            {notice.value}
          </p>
        )}
        <ConfirmDialog open={clear.value} onOpenChange={(v) => (clear.value = v)}>
          <h3>清除本页批注？</h3>
          <p>仅移除当前放映页的临时批注。</p>
          <div class="lc-actions">
            {button('取消', () => (clear.value = false))}
            {button(
              '确认清除',
              () => {
                book.value[key.value] = []
                redo.value[key.value] = []
                clear.value = false
              },
              true,
            )}
          </div>
        </ConfirmDialog>
      </main>
    )
  },
})
export default defineComponent({
  name: 'FenbiLectureStudio',
  setup() {
    const params = new URLSearchParams(location.search),
      play = location.hash.endsWith('/play'),
      isEditor = params.get('source') === 'editor'
    const sources = play
      ? []
      : availableSources().map((s) => ({ id: s.id, title: s.name, questionType: s.id.startsWith('published-')?'已发布快照':'编辑快照' }))
    const requested = params.get('paper') || sources[0]?.id || ''
    const pickSource = (id: string) => (play ? null : readLectureSource(id))
    const initialSource = pickSource(requested),
      snapshot = play ? readPresentation(requested) : null
    const prior = initialSource ? readLecture(initialSource.id) : null
    const source = ref<LectureSource | null>(initialSource),
      draft = ref<LectureDraft | null>(initialSource ? prior || generateLecture(initialSource) : null)
    const selected = ref(draft.value?.slides[0]?.id || ''),
      reveal = ref(false),
      config = ref<'deck' | 'slide'>('slide'),
      notice = ref(
        prior && isEditor
          ? '已保留原课件草稿，点击重新生成可使用最新试卷快照。'
          : initialSource
            ? '已读取试卷题面；讲解课件与原卷独立。'
            : '没有可用的试卷来源',
      ),
      saved = ref(prior ? JSON.stringify(prior) : '')
    const confirm = ref<'regenerate' | 'switch' | 'remove' | 'reset' | null>(null),
      pendingId = ref(''),
      panels = ref(true)
    const slide = computed(
      () => draft.value?.slides.find((s) => s.id === selected.value) || draft.value?.slides[0],
    )
    const position = computed(() => draft.value?.slides.findIndex((s) => s.id === slide.value?.id) ?? 0)
    const dirty = computed(() => !!draft.value && JSON.stringify(draft.value) !== saved.value)
    const selectSlide = (id: string) => {
      selected.value = id
      reveal.value = false
    }
    const load = (id: string) => {
      const s = pickSource(id)
      if (!s) {
        notice.value = '未找到试卷内容'
        return
      }
      source.value = s
      const d = readLecture(id)
      draft.value = d || generateLecture(s)
      saved.value = d ? JSON.stringify(d) : ''
      selectSlide(draft.value.slides[0]!.id)
      notice.value = d ? '已恢复此卷的独立讲解配置' : '根据已有题面自动生成了讲解页'
    }
    const choose = (id: string) => {
      if (source.value?.id === id) return
      if (dirty.value) {
        pendingId.value = id
        confirm.value = 'switch'
      } else load(id)
    }
    const persist = () => {
      if (!draft.value) return false
      const ok = saveLecture(draft.value)
      if (ok) {
        saved.value = JSON.stringify(draft.value)
        notice.value = '讲解草稿已保存，仅保存在此浏览器。'
      } else notice.value = '保存失败：浏览器存储不可用或草稿格式无效。'
      return ok
    }
    const playNow = (e: MouseEvent) => {
      if (!draft.value || !slide.value || !persist()) {
        e.preventDefault()
        return
      }
      if (savePresentation(draft.value, slide.value.id)) {
        notice.value = '已生成独立放映快照；后续编辑不会改变已打开的放映页。'
      } else {
        e.preventDefault()
        notice.value = '无法保存放映快照'
      }
    }
    const regenerate = () => {
      if (source.value) {
        draft.value = generateLecture(source.value, draft.value?.style || defaultStyle)
        saved.value = ''
        selectSlide(draft.value.slides[0]!.id)
        notice.value = '已从当前来源重新生成，原试卷未变动。'
      }
    }
    const add = (kind: 'manual' | 'board' = 'manual') => {
      if (draft.value && draft.value.slides.length < 500) {
        const s = addManualSlide(draft.value, position.value, kind)
        selectSlide(s.id)
      }
    }
    const move = (d: number) => {
      if (draft.value && slide.value) moveSlide(draft.value, slide.value.id, d)
    }
    const confirmAction = () => {
      if (confirm.value === 'regenerate') regenerate()
      if (confirm.value === 'switch') load(pendingId.value)
      if (confirm.value === 'remove' && draft.value && draft.value.slides.length > 1) {
        draft.value.slides.splice(position.value, 1)
        selectSlide(draft.value.slides[Math.max(0, position.value - 1)]!.id)
      }
      if (confirm.value === 'reset' && draft.value) draft.value.style = { ...defaultStyle }
      confirm.value = null
    }
    const exportJson = () => {
      if (!draft.value) return
      const blob = new Blob([JSON.stringify(draft.value, null, 2)], { type: 'application/json' })
      const url = URL.createObjectURL(blob),
        a = document.createElement('a')
      a.href = url
      a.download = 'fenbi-lecture-' + draft.value.paperId + '.json'
      a.click()
      setTimeout(() => URL.revokeObjectURL(url), 1000)
    }
    const leave = (e: BeforeUnloadEvent) => {
      if (!play && dirty.value) {
        e.preventDefault()
        e.returnValue = ''
      }
    }
    onMounted(() => window.addEventListener('beforeunload', leave))
    onUnmounted(() => window.removeEventListener('beforeunload', leave))
    const keydown = (e: KeyboardEvent) => {
      if (!play && (e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') {
        e.preventDefault()
        persist()
      }
    }
    onMounted(() => window.addEventListener('keydown', keydown))
    onUnmounted(() => window.removeEventListener('keydown', keydown))
    const deckFields = (d: LectureDraft) => (
      <>
        <h3>全局放映配置</h3>
        {input('课件标题', d.name, (v) => (d.name = v))}
        {select(
          '画布主题',
          d.style.theme,
          [
            ['light', '雾白 · 明亮'],
            ['mist', '淡紫 · 雾白'],
            ['dark', '深色'],
          ],
          (v) => (d.style.theme = v as LectureStyle['theme']),
        )}
        {select(
          '画布比例',
          d.style.ratio,
          [
            ['16:9', '16:9 宽屏'],
            ['4:3', '4:3 标准'],
          ],
          (v) => (d.style.ratio = v as LectureStyle['ratio']),
        )}
        {select('默认版式', d.style.layout, layoutOpts, (v) => (d.style.layout = v as LectureStyle['layout']))}
        {slider('全局字号 %', d.style.font, 75, 150, (v) => (d.style.font = v))}
        {select('答案显示', d.style.answer, answerOpts, (v) => (d.style.answer = v as LectureStyle['answer']))}
        <label class="lc-toggle">
          <input
            type="checkbox"
            checked={d.style.footer}
            aria-label="显示页码"
            onChange={(e: any) => (d.style.footer = e.target.checked)}
          />{' '}
          显示页码与页脚
        </label>
        <label class="lc-field lc-color">
          <span>画笔颜色</span>
          <input
            type="color"
            aria-label="画笔颜色"
            value={d.style.ink}
            onInput={(e: any) => (d.style.ink = e.target.value)}
          />
        </label>
        {slider('画笔线宽', d.style.inkWidth, 2, 14, (v) => (d.style.inkWidth = v))}
        {button('恢复默认配置', () => (confirm.value = 'reset'))}
      </>
    )
    const aiSettings = ref(false)
    const questionFor = (s: LectureSlide) =>
      ({
        type: source.value?.questions.find((q) => q.id === s.sourceId)?.kind,
        stem: s.body,
        options: s.options.map((o, i) => ({ key: optionKey(s,i), text: o })),
        answer: s.answer,
        material: [s.material, ...s.table.map((r) => r.join(' | '))].join('\n'),
        analysis: '',
        knowledge: '',
      }) as Question
    const busy = ref(false),
      suggestion = ref<{ slide: LectureSlide; text: string } | null>(null)
    const generateNotes = async (s: LectureSlide) => {
      const q = source.value?.questions.find((q) => q.id === s.sourceId)
      if (!q || busy.value) return
      const ai = loadAiSettings()
      const target = ai.source === 'direct' ? ai.baseUrl + ' · ' + ai.model : '中心服务端配置的 AI 网关'
      if (!window.confirm('将本页题干、选项、答案及材料发送至' + target + '生成讲师备注。继续吗？')) return
      busy.value = true
      suggestion.value = null
      try {
        checkOwner()
        const question = questionFor(s)
        const text = await explainQuestion(
          question,
          [],
          '请为教师写一段课堂讲稿，包含解题步骤、易错点和一个互动问题。题面缺少信息时明确指出。',
        )
        checkOwner()
        suggestion.value = { slide: s, text }
        notice.value = '已生成讲稿，请核对后采纳。'
      } catch (e) {
        notice.value = e instanceof Error ? e.message : '讲稿生成失败'
      } finally {
        busy.value = false
      }
    }
    const slideFields = (d: LectureDraft, s: LectureSlide) => (
      <>
        <h3>
          第 {position.value + 1} 页 · {mode(s)}
        </h3>
        {input('当前页标题', s.title, (v) => (s.title = v))}
        {input('当前页内容', s.body, (v) => (s.body = v), true)}
        {s.kind === 'question' &&
          input('选项（每行一项）', s.options.join('\n'), (v) => (s.options = v.split('\n').slice(0, 12)), true)}
        {s.kind === 'question' && input('材料正文', s.material, (v) => (s.material = v), true)}
        {s.kind !== 'manual' &&
          input(
            '材料表格（每行以 | 分隔）',
            s.table.map((r) => r.join('|')).join('\n'),
            (v) =>
              (s.table = v
                ? v
                    .split('\n')
                    .slice(0, 40)
                    .map((r) => r.split('|').slice(0, 12))
                : []),
            true,
          )}
        {input('答案 / 参考要点', s.answer, (v) => (s.answer = v), true)}
        {input('讲师备注（不在放映页展示）', s.notes, (v) => (s.notes = v), true)}
        {s.kind === 'question' && button('AI 设置', () => (aiSettings.value = true), false, busy.value)}
        {aiSettings.value && (
          <AiExplainDialog settingsOnly question={questionFor(s)} onClose={() => (aiSettings.value = false)} />
        )}
        {s.kind === 'question' &&
          button(busy.value ? '生成中…' : 'AI 生成讲稿', () => void generateNotes(s), false, busy.value)}
        {suggestion.value?.slide === s && (
          <section class="lc-ai">
            <h4>AI 讲稿建议 · 请核对</h4>
            <p>{suggestion.value.text}</p>
            {button(
              '追加到讲师备注',
              () => {
                s.notes = [s.notes, suggestion.value!.text].filter(Boolean).join('\n')
                suggestion.value = null
              },
              true,
            )}
            {button('放弃', () => (suggestion.value = null))}
          </section>
        )}
        {select(
          '当前页版式',
          s.layout,
          [['inherit', '跟随全局'], ...layoutOpts],
          (v) => (s.layout = v as LectureSlide['layout']),
        )}
        {select(
          '当前页答案显示',
          s.answerMode,
          [['inherit', '跟随全局'], ...answerOpts],
          (v) => (s.answerMode = v as LectureSlide['answerMode']),
        )}
        <label class="lc-toggle">
          <input
            type="checkbox"
            checked={s.font !== null}
            aria-label="单独设置本页字号"
            onChange={(e: any) => (s.font = e.target.checked ? d.style.font : null)}
          />{' '}
          单独设置本页字号
        </label>
        {s.font !== null && slider('本页字号 %', s.font, 75, 150, (v) => (s.font = v))}
        {button('删除本页', () => (confirm.value = 'remove'), false, d.slides.length === 1)}
      </>
    )
    const dialogTitle = () =>
      confirm.value === 'switch'
        ? '切换试卷？'
        : confirm.value === 'remove'
          ? '移除当前讲解页？'
          : confirm.value === 'reset'
            ? '恢复全局配置？'
            : '重新生成讲解？'
    const dialogDesc = () =>
      confirm.value === 'switch'
        ? '当前人工调整未保存；继续切换将丢弃本次未保存的改动。'
        : confirm.value === 'remove'
          ? '仅从讲解草稿删除该页，不删除原试卷题目。'
          : confirm.value === 'reset'
            ? '恢复画布主题、字号、版式等全局设置；保留人工编辑的页内容。'
            : '将依据当前试卷来源重建讲解页，覆盖本次人工修改的页内容；原试卷不会改变。'
    if (play)
      return () =>
        snapshot ? (
          <LecturePlayer draft={snapshot.draft} start={snapshot.slideId} />
        ) : (
          <main class="lc-missing">
            <BookOpen size={34} />
            <h1>暂无放映快照</h1>
            <p>请先生成并保存课件，再从工作台打开独立放映。</p>
            <a
              class="lc-btn lc-primary"
              href={'?tool=lecture&paper=' + encodeURIComponent(requested) + '&edit=1#lecture/fenbi'}
            >
              进入讲解配置
            </a>
          </main>
        )
    const exporting = ref(false)
    const exportSlides = async () => {
      if (!draft.value || exporting.value) return
      exporting.value = true
      try {
        const snapshot: LectureDraft = JSON.parse(JSON.stringify(draft.value))
        const { lecturePpt } = await import('../../features/lesson/lecture-ppt')
        const { downloadPptBlob } = await import('../../features/annotation/ppt-export')
        const blob = await lecturePpt(snapshot)
        checkOwner()
        downloadPptBlob(blob, snapshot.name)
        notice.value = '已导出文字版 PPTX，手动揭示使用独立答案页，不含讲师备注。'
      } catch (e) {
        notice.value = e instanceof Error ? e.message : '导出失败'
      } finally {
        exporting.value = false
      }
    }
    return () => (
      <main class="lc-studio">
        <header class="lc-header">
          <a href="./" class="lc-back">
            <ArrowLeft size={18} /> 题库编辑
          </a>
          <div class="lc-heading">
            <h1>Fenbi · 独立讲解工作台</h1>
            <small>选卷生成 → 人工调整 → 独立放映</small>
          </div>
          <div class="lc-actions">
            {action(Settings, '显示 / 隐藏配置', () => (panels.value = !panels.value), false, panels.value)}
            {action(Download, '下载讲解配置 JSON', exportJson, !draft.value)}
            {button(
              exporting.value ? '导出中…' : '导出文字版 PPTX',
              () => void exportSlides(),
              false,
              !draft.value || exporting.value,
            )}
            {button('保存草稿', () => persist(), false, !dirty.value || !draft.value)}
            <a
              class="lc-btn lc-primary"
              href={draft.value ? lectureHref(draft.value.paperId, true) : '#'}
              target="_blank"
              rel="noopener"
              aria-disabled={!draft.value}
              onClick={playNow}
            >
              打开独立放映
            </a>
          </div>
        </header>
        <div class="lc-sourcebar">
          <label>
            <BookOpen size={18} />
            <span>来源试卷</span>
            <select
              aria-label="选择来源试卷"
              value={source.value?.id || ''}
              onChange={(e: any) => {
                choose(e.target.value)
                e.target.value = source.value?.id || ''
              }}
            >
              <option value="" disabled>
                请选择试卷
              </option>
              {source.value?.origin === 'editor' && (
                <option value={source.value.id}>{source.value.name} · {source.value.id.startsWith('published-')?'已发布快照':'编辑快照'}</option>
              )}
              {sources
                .filter((p) => source.value?.origin !== 'editor' || p.id !== source.value.id)
                .map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.title} · {p.questionType}
                  </option>
                ))}
            </select>
          </label>
          <div class="lc-source-count">
            {draft.value && (
              <>
                <b>
                  {draft.value.sourceCount} 题 · {draft.value.slides.length} 页
                </b>
                <small>
                  {source.value?.id.startsWith('published-') ? '已发布版本快照' : '编辑工作台快照'}
                  {draft.value.declaredCount !== draft.value.sourceCount
                    ? ' · 原卷 ' +
                      draft.value.declaredCount +
                      ' 题，仅生成已提供的 ' +
                      draft.value.sourceCount +
                      ' 道'
                    : ''}
                </small>
              </>
            )}
          </div>
          {action(RotateCcw, '重新生成课件', () => (confirm.value = 'regenerate'), !source.value)}
          <span class={['lc-save-state', dirty.value && 'lc-dirty']} role="status">
            {dirty.value ? '未保存调整' : '已保存'}
          </span>
        </div>
        {draft.value && slide.value ? (
          <div class={['lc-workspace', !panels.value && 'lc-no-config']}>
            <aside class="lc-pages">
              <div class="lc-panel-head">
                <b>讲解页目录</b>
                <div class="lc-actions">
                  {action(Plus, '新增讲解页', () => add(), draft.value.slides.length >= 500)}
                  {action(PanelRight, '新增白板页', () => add('board'), draft.value.slides.length >= 500)}
                </div>
              </div>
              <div class="lc-slide-list">
                {draft.value.slides.map((s, i) => (
                  <button
                    type="button"
                    class={['lc-slide-row', s.id === slide.value?.id && 'lc-selected']}
                    key={s.id}
                    aria-current={s.id === slide.value?.id ? 'true' : undefined}
                    aria-label={'选择第 ' + (i + 1) + ' 页 ' + s.title}
                    onClick={() => selectSlide(s.id)}
                  >
                    <span class="lc-slide-mini">
                      <small>{String(i + 1).padStart(2, '0')}</small>
                      <b>{mode(s)}</b>
                    </span>
                    <span>
                      <b>{s.title}</b>
                      <small>{s.body || '人工补充页'}</small>
                    </span>
                  </button>
                ))}
              </div>
            </aside>
            <section class="lc-canvas">
              <div class="lc-canvas-head">
                <b>
                  第 {position.value + 1} 页 / {draft.value.slides.length}
                </b>
                <div class="lc-actions">
                  {action(
                    ChevronLeft,
                    '上一页',
                    () => selectSlide(draft.value!.slides[position.value - 1]!.id),
                    position.value === 0,
                  )}
                  {action(
                    ChevronRight,
                    '下一页',
                    () => selectSlide(draft.value!.slides[position.value + 1]!.id),
                    position.value === draft.value.slides.length - 1,
                  )}
                  {action(ArrowUp, '上移当前页', () => move(-1), position.value === 0)}
                  {action(
                    ArrowDown,
                    '下移当前页',
                    () => move(1),
                    position.value === draft.value.slides.length - 1,
                  )}
                  {action(
                    reveal.value ? EyeOff : Eye,
                    '预览揭示答案',
                    () => (reveal.value = !reveal.value),
                    !slide.value.answer || effectiveSlide(draft.value, slide.value).answer !== 'manual',
                  )}
                </div>
              </div>
              <div class="lc-stagewrap">
                <LectureStage draft={draft.value} slide={slide.value} revealed={reveal.value} />
              </div>
              <div class="lc-caption">
                <span>
                  预览 · {effectiveSlide(draft.value, slide.value).ratio} ·{' '}
                  {effectiveSlide(draft.value, slide.value).font}% 字号
                </span>
                <span>讲师备注不会显示在放映画面</span>
              </div>
              <label class="lc-speaker">
                <span>讲师备注</span>
                <textarea
                  aria-label="快速编辑讲师备注"
                  value={slide.value.notes}
                  onInput={(e: any) => (slide.value!.notes = e.target.value)}
                />
              </label>
            </section>
            {panels.value && (
              <aside class="lc-config">
                <div class="lc-segments" role="group" aria-label="配置范围">
                  <button aria-pressed={config.value === 'deck'} onClick={() => (config.value = 'deck')}>
                    整卷配置
                  </button>
                  <button aria-pressed={config.value === 'slide'} onClick={() => (config.value = 'slide')}>
                    当前页配置
                  </button>
                </div>
                {config.value === 'deck' ? deckFields(draft.value) : slideFields(draft.value, slide.value)}
              </aside>
            )}
          </div>
        ) : (
          <div class="lc-empty">
            <BookOpen size={30} />
            <b>请选择有题目内容的试卷</b>
            <span>不凭空重建缺失题面。</span>
          </div>
        )}
        <footer class="lc-workbenchfoot">
          <span role="status">{notice.value}</span>
          <span>课件保存在当前浏览器，可导出 JSON 备份</span>
        </footer>
        <ConfirmDialog
          open={!!confirm.value}
          onOpenChange={(v) => {
            if (!v) confirm.value = null
          }}
        >
          <h3>{dialogTitle()}</h3>
          <p>{dialogDesc()}</p>
          <div class="lc-actions">
            {button('取消', () => (confirm.value = null))}
            {button('确认', confirmAction, true)}
          </div>
        </ConfirmDialog>
      </main>
    )
  },
})
