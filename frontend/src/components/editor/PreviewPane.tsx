import { hasScoringBasis } from '../../shared/domain/spec'
import {
  computed, defineComponent, nextTick, onBeforeUnmount, onBeforeUpdate, onMounted, onUpdated, ref, watch,
} from 'vue'
import type { Question } from '../../types'
import { currentQuestions, currentSheet, focusQuestion, groupsOf, state, TYPE_LABEL, editorDisplayType } from '../../features/editor/paper-store'
import { plain, renderStem } from '../../shared/render/markdown'
import { chapterHtml, chaptersOf, optionListHtml, writeZoneHtml } from '../../shared/render/qview'
import { useSplitGroup } from '../../shared/ui/splitpane'
import { paperRows } from './paper-rows'
import PaperDock from '../exam/PaperDock'
import PaperExportDialog, { currentPaperGid, openPaperExport } from './PaperExportDialog'
import { loadServerSession } from '../../shared/api/server-api'

// 将题面依赖留在子组件里，输入时只更新这一张卡片。
const PreviewCard = ({ q, index, idPrefix = "q" }: { q: Question; index: number; idPrefix?: string }) => (
  <article class="pv-q" data-uid={q._uid} id={`${idPrefix}-${index + 1}`}>
    <div class="pv-tagrow">
      <span class="pv-no">{index + 1}.</span>
      <span class="pv-tag">{TYPE_LABEL[editorDisplayType(q.type)] || q.type}</span>
    </div>
    <div class="pv-stem" innerHTML={renderStem(q.stem) || '<span class="pv-ph">（题干为空）</span>'} />
    <div innerHTML={optionListHtml(q) || writeZoneHtml(q.type)} />
  </article>
)

const previewCard = (q: Question, index: number) => <PreviewCard key={q._uid} q={q} index={index} />

export default defineComponent({
  name: 'PreviewPane',
  props: { embedded: Boolean, standalone: Boolean, linear: Boolean },
  setup(props) {
    const pane = ref<HTMLElement | null>(null)
    const split = useSplitGroup(pane)
    // 独立校样的题号与焦点只能改变预览自身，不能改变编辑的当前题或选择。
    const previewFocus = ref<number | null>(null)
    const focused = () => props.standalone ? previewFocus.value : state.focused
    const pickQuestion = (index: number) => {
      const q = visible.value[index]
      if (!q) return
      if (props.standalone) previewFocus.value = q._uid
      else focusQuestion(currentQuestions().findIndex(row => row._uid === q._uid))
    }
    const visible = computed(() => currentQuestions().filter(q => !q.disabled))
    const chapters = computed(() => chaptersOf(visible.value))
    // Only the standalone whole-paper split view offers material navigation.
    // Use the exact same enabled questions and chapter-local grouping as paperRows.
    const materialIndex = computed(() => {
      if (!props.standalone || props.embedded || props.linear) return []
      return chapters.value.flatMap(ch => groupsOf(visible.value.slice(ch.start, ch.end + 1)).map(g => ({
        start: ch.start + g.start, end: ch.start + g.end, chapter: ch.name, snippet: plain(g.material, 64),
      })))
    })
    const indexLayout = ref<HTMLElement>()
    const indexToggle = ref<HTMLButtonElement>()
    const indexOpen = ref(false)
    const indexWidth = ref(0)
    const wideIndex = computed(() => indexWidth.value >= 1120)
    let indexObserver: ResizeObserver | undefined
    const syncIndexWidth = () => { indexWidth.value = indexLayout.value?.clientWidth ?? 0 }
    watch(() => props.linear, () => { indexOpen.value = false })
    const marks = computed(() => visible.value.map(q => hasScoringBasis(q) ? '' : 'miss'))
    const content = computed(() => {
      const qs = visible.value
      if (!qs.length) return <div class="pv-empty">这份卷还没有启用的题目</div>
      const nodes = []
      for (const ch of chapters.value) {
        nodes.push(<div key={`chapter-${qs[ch.start]._uid}`} innerHTML={chapterHtml(ch.name, ch.end - ch.start + 1)} />)
        nodes.push(...paperRows(qs, ch.start, ch.end, !props.embedded && !props.linear,
          props.standalone ? (q, index) => <PreviewCard key={q._uid} q={q} index={index} idPrefix="whole-preview-q" /> : previewCard))
      }
      return nodes
    })

    const markFocus = () => {
      pane.value?.querySelector('.pv-q.focus')?.classList.remove('focus')
      pane.value?.querySelector(`.pv-q[data-uid="${focused()}"]`)?.classList.add('focus')
    }

    const scrollToFocused = (smooth: boolean) => {
      const id = focused(); if (id === null) return
      split.scrollToCard(id, smooth)
    }

    const pickMaterial = (start: number) => {
      const q = visible.value[start]
      if (!q || !materialIndex.value.some(g => g.start === start)) return
      const same = previewFocus.value === q._uid
      pickQuestion(start)
      if (!wideIndex.value) {
        indexOpen.value = false
        void nextTick(() => indexToggle.value?.focus({ preventScroll: true }))
      }
      // The existing focus watcher handles the first jump. A repeated click
      // still returns to the group's first question after manual scrolling.
      if (same) void nextTick(() => scrollToFocused(true))
    }
    const previewIndex = computed(() => visible.value.findIndex(q => q._uid === previewFocus.value))
    const activeMaterial = (start: number, end: number) => previewIndex.value >= start && previewIndex.value <= end

    watch(focused, () => {
      markFocus()
      void nextTick(() => scrollToFocused(true))
    })

    const onClick = (e: MouseEvent) => {
      // 题号页签：只滚右栏，不换左栏选中
      if (split.onClick(e)) return
      const fold = (e.target as HTMLElement).closest('.mfold')
      if (fold) {
        fold.closest('.pv-mat')?.classList.toggle('collapsed')
        return
      }
      const hit = (e.target as HTMLElement).closest('.pv-q') as HTMLElement | null
      if (!hit) return
      const uid = Number(hit.dataset.uid)
      const index = visible.value.findIndex((q) => q._uid === uid)
      if (index >= 0) pickQuestion(index)
    }

    // 增删题或调整分组后恢复材料栏的位置。
    onBeforeUpdate(() => split.remember())

    onUpdated(() => {
      split.restore()
      markFocus()
    })

    const onScrollCapture = (e: Event) => split.onScrollCapture(e)

    onMounted(() => {
      pane.value?.addEventListener('scroll', onScrollCapture, true)
      if (props.standalone && indexLayout.value) {
        syncIndexWidth()
        if (typeof ResizeObserver !== 'undefined') {
          indexObserver = new ResizeObserver(syncIndexWidth)
          indexObserver.observe(indexLayout.value)
        }
        window.addEventListener('resize', syncIndexWidth)
      }
      markFocus()
      void nextTick(() => {
        scrollToFocused(false)
        split.applyWidths()
        split.syncAll()
      })
    })
    onBeforeUnmount(() => {
      pane.value?.removeEventListener('scroll', onScrollCapture, true)
      indexObserver?.disconnect()
      window.removeEventListener('resize', syncIndexWidth)
    })

    const paperPane = () => (
      <div key="paper-pane" class="ppane paper" ref={pane}
        onClick={onClick} onPointerdown={split.onPointerDown}>{content.value}</div>
    )
    const materialNavigation = () => (
      <nav class="preview-material-index" aria-label="材料目录">
        {wideIndex.value
          ? <h2>{'材料目录'} <small>{materialIndex.value.length}</small></h2>
          : <button class="preview-material-index-toggle" ref={indexToggle} type="button"
              aria-expanded={indexOpen.value} onClick={() => indexOpen.value = !indexOpen.value}>
              {'材料目录'} ({materialIndex.value.length})
            </button>}
        {(wideIndex.value || indexOpen.value) && <ol class="preview-material-index-list">
          {materialIndex.value.map((g, i) => (
            <li key={visible.value[g.start]._uid}>
              <button type="button" class={['preview-material-index-item', activeMaterial(g.start, g.end) && 'active']}
                aria-current={activeMaterial(g.start, g.end) ? 'true' : undefined}
                onClick={() => pickMaterial(g.start)}>
                <b>{'材料'} {i + 1} · {g.start === g.end ? '第 ' + (g.start + 1) + ' 题' : '第 ' + (g.start + 1) + '–' + (g.end + 1) + ' 题'}</b>
                <small>{g.chapter}</small>
                <span>{g.snippet}</span>
              </button>
            </li>
          ))}
        </ol>}
      </nav>
    )

    return () => (
      <>
        {!props.standalone && loadServerSession() && (currentPaperGid() ? (
          <div class="paper-print-entry">
            <button class="ghost sm" onClick={() => openPaperExport(currentPaperGid(), currentSheet()?.name || state.paper?.name || '整卷')}>
              A4 打印 / PDF（已发布版）
            </button>
            {state.dirty && <span role="status">打印不含未发布的修改</span>}
          </div>
        ) : <div class="paper-print-entry">发布此卷后即可打印或导出 PDF</div>)}
        {props.standalone
          ? <div ref={indexLayout} class={['preview-material-layout', materialIndex.value.length > 0 && wideIndex.value && 'is-wide-index']}>
              {materialIndex.value.length > 0 && materialNavigation()}
              {paperPane()}
            </div>
          : paperPane()}
        {!props.embedded && <PaperDock groups={chapters.value} marks={marks.value}
          current={visible.value.findIndex(q => q._uid === focused())}
          progress={!props.standalone} label={props.standalone ? "题号导航" : undefined}
          pick={pickQuestion} />}
        {!props.standalone && <PaperExportDialog />}
      </>
    )
  },
})
