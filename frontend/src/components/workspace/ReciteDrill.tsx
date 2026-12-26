import { useActionMenu } from '../common/action-menu'
import { computed, defineComponent, nextTick, onMounted, onUnmounted, ref, shallowRef, type PropType } from 'vue'
import { renderRecite, renderRich } from '../../shared/render/markdown'
import type { ReciteRow } from '../learning/LearningRecite'

export default defineComponent({
  name: 'ReciteDrill',
  props: {
    rows: { type: Array as PropType<ReciteRow[]>, required: true },
    anchor: { type: String, required: true },
    favorite: { type: Function as PropType<(key: string) => boolean>, required: true },
  },
  emits: ['visit', 'mark', 'favorite', 'close'],
  setup(props, { emit }) {
    const menu = useActionMenu()
    // 会话冻结筛选结果，标记已背或取消收藏不会让下一条跳过。
    const scope = shallowRef(props.rows)
    const index = ref(scope.value.findIndex(r => r.key === props.anchor))
    const row = computed(() => scope.value[index.value])
    const heading = ref<HTMLElement>()
    const shown = ref(false)
    const peek = ref(false)
    const always = ref(false)
    const marks = ref(new Map<string, boolean>())
    const hard = computed(() => scope.value.filter(r => marks.value.get(r.key) === false))
    const mastered = computed(() => [...marks.value.values()].filter(Boolean).length)

    function go(i: number) {
      if (i < 0 || i > scope.value.length) return
      menu.close()
      index.value = i
      shown.value = peek.value = false
      if (row.value) emit('visit', row.value)
      void nextTick(() => heading.value?.focus())
    }
    function mark(done: boolean) {
      marks.value.set(row.value.key, done)
      emit('mark', row.value, done)
      go(index.value + 1)
    }
    function restart(rows: ReciteRow[]) {
      scope.value = rows
      marks.value.clear()
      go(0)
    }
    function key(e: KeyboardEvent) {
      if (e.altKey || e.ctrlKey || e.metaKey || (e.target as HTMLElement)?.tagName === 'SELECT') return
      if (e.key === 'Escape') emit('close')
      else if (row.value && e.key === 'ArrowLeft') go(index.value - 1)
      else if (row.value && e.key === 'ArrowRight') go(index.value + 1)
      else return
      e.preventDefault()
    }
    let timer: ReturnType<typeof setTimeout>
    let start: { x: number; y: number } | undefined
    let suppressClick = false
    function cancel() {
      clearTimeout(timer)
      start = undefined
      peek.value = false
    }
    function down(e: PointerEvent) {
      if (e.button !== 0 || !e.isPrimary) return
      suppressClick = false
      start = { x: e.clientX, y: e.clientY }
      const card = e.currentTarget as HTMLElement
      card.setPointerCapture?.(e.pointerId)
      timer = setTimeout(() => { peek.value = suppressClick = true }, 380)
    }
    function move(e: PointerEvent) {
      if (start && Math.hypot(e.clientX - start.x, e.clientY - start.y) > 12) {
        clearTimeout(timer)
        suppressClick = true
      }
    }
    function up(e: PointerEvent) {
      if (!start) return
      const dx = e.clientX - start.x
      if (Math.abs(dx) > 55 && Math.abs(dx) > Math.abs(e.clientY - start.y) * 1.5) {
        suppressClick = true
        go(index.value + (dx < 0 ? 1 : -1))
      }
      cancel()
    }
    onMounted(() => {
      window.addEventListener('keydown', key)
      go(index.value)
    })
    onUnmounted(() => { cancel(); window.removeEventListener('keydown', key) })

    return () => {
      const r = row.value
      if (!r) return (
        <section key="summary" class="lrc-focus">
          <h2 ref={heading} tabindex={-1}>本轮小结</h2>
          <p>共 {scope.value.length} 条 · 背会了 {mastered.value} · 还不熟 {hard.value.length} · 未评价 {scope.value.length - marks.value.size}</p>
          <nav class="lrc-focus-nav">
            {hard.value.length > 0 && <button class="primary" onClick={() => restart(hard.value)}>只练还不熟</button>}
            <button class="ghost" onClick={() => restart(props.rows)}>再背一遍</button>
            <button class="ghost" onClick={() => emit('close')}>返回列表</button>
          </nav>
        </section>
      )
      const visible = shown.value || peek.value || always.value
      const hasAnswer = !!(r.word || r.answers.length || r.card?.note)
      return (
        <section key={r.key} class="lrc-focus" aria-label="聚焦背诵">
          {menu.render()}
          <header class="lrc-focus-head">
            <div>
              <span class="lrc-kicker">第 {index.value + 1} / {scope.value.length} 条</span>
              <h2 ref={heading} tabindex={-1}>{r.item?.context?.name || r.item?.source || r.subtitle || '聚焦背诵'}</h2>
              {r.item && <small>{r.tags.join(' · ')}</small>}
            </div>
            <button class="ghost sm" onClick={() => emit('close')}>退出聚焦</button>
          </header>
          <progress max={scope.value.length} value={index.value + 1} aria-label="本轮进度" />
          <div class="lrc-focus-body" role="button" tabindex={0}
            onPointerdown={down} onPointermove={move} onPointerup={up} onPointercancel={cancel}
            onContextmenu={e => {
              if (start || peek.value) return e.preventDefault()
              menu.open(e, [
                {label:visible ? '隐藏答案' : '显示答案', disabled:!hasAnswer || always.value, run:() => { shown.value = !shown.value }},
                {label:props.favorite(r.key) ? '取消收藏' : '收藏', run:() => emit('favorite', r)},
                {label:'还不熟', run:() => mark(false)},
                {label:'背会了', run:() => mark(true)},
              ])
            }}
            onClick={e => { if (!always.value && (!suppressClick || !e.detail)) shown.value = !shown.value }}
            onKeydown={e => {
              if (e.key === 'Enter' || e.key === ' ') {
                e.preventDefault()
                if (!always.value) shown.value = !shown.value
              }
            }}>
            {r.word ? (
              <div class="lrc-word">
                <b>{r.word.text}</b>
                <span>{r.word.pinyin}</span>
                {visible && <div class="lrc-rich" innerHTML={renderRich(r.word.meaning || '暂无释义', 'lrc-p')} />}
                {visible && r.word.example && <p class="lrc-example">例句：{r.word.example}</p>}
              </div>
            ) : (
              <div class="lrc-card-body" innerHTML={renderRecite(r.text, r.answers, visible)} />
            )}
            {visible && r.card?.note && <p class="lrc-note">{r.card.note}</p>}
            {hasAnswer && !always.value && <p class="lrc-hint">轻点{visible ? '收起' : '揭示'} · 长按偷看 · 左右滑动切换</p>}
          </div>
          <nav class="lrc-focus-nav">
            <button class="ghost" disabled={!index.value} onClick={() => go(index.value - 1)}>‹ 上一条</button>
            {hasAnswer && !always.value && <button class="ghost" onClick={() => { shown.value = !shown.value }}>{visible ? '隐藏答案' : '显示答案'}</button>}
            <button class="ghost" aria-pressed={always.value} onClick={() => { always.value = !always.value; shown.value = false }}>{always.value ? '切换自测' : '常显答案'}</button>
            <button class="ghost" aria-pressed={props.favorite(r.key)} onClick={() => emit('favorite', r)}>{props.favorite(r.key) ? '已收藏' : '收藏'}</button>
            <button class="ghost" onClick={() => go(index.value + 1)}>{index.value + 1 === scope.value.length ? '查看小结' : '下一条 ›'}</button>
          </nav>
          <div class="lrc-decisions">
            <button class="ghost" onClick={() => mark(false)}>还不熟</button>
            <button class="primary" onClick={() => mark(true)}>背会了</button>
          </div>
        </section>
      )
    }
  },
})
