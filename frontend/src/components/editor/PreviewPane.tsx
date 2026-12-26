import { hasScoringBasis } from '../../shared/domain/spec'
import {
  computed, defineComponent, nextTick, onBeforeUnmount, onBeforeUpdate, onMounted, onUpdated, ref, watch,
} from 'vue'
import type { Question } from '../../types'
import { currentQuestions, focusQuestion, state, TYPE_LABEL } from '../../features/editor/paper-store'
import { renderStem } from '../../shared/render/markdown'
import { chapterHtml, chaptersOf, optionListHtml, writeZoneHtml } from '../../shared/render/qview'
import { useSplitGroup } from '../../shared/ui/splitpane'
import { paperRows } from './paper-rows'
import PaperDock from '../exam/PaperDock'
import PaperExportDialog, { currentPaperGid, openPaperExport } from './PaperExportDialog'
import { loadServerSession } from '../../shared/api/server-api'

// 将题面依赖留在子组件里，输入时只更新这一张卡片。
const PreviewCard = ({ q, index }: { q: Question; index: number }) => (
  <article class="pv-q" data-uid={q._uid} id={`q-${index + 1}`}>
    <div class="pv-tagrow">
      <span class="pv-no">{index + 1}.</span>
      <span class="pv-tag">{TYPE_LABEL[q.type] || q.type}</span>
    </div>
    <div class="pv-stem" innerHTML={renderStem(q.stem) || '<span class="pv-ph">（题干为空）</span>'} />
    <div innerHTML={optionListHtml(q) || writeZoneHtml(q.type)} />
  </article>
)

const previewCard = (q: Question, index: number) => <PreviewCard key={q._uid} q={q} index={index} />

export default defineComponent({
  name: 'PreviewPane',
  props: { embedded: Boolean },
  setup(props) {
    const pane = ref<HTMLElement | null>(null)
    const split = useSplitGroup(pane)
    const visible = computed(() => currentQuestions().filter(q => !q.disabled))
    const chapters = computed(() => chaptersOf(visible.value))
    const marks = computed(() => visible.value.map(q => hasScoringBasis(q) ? '' : 'miss'))
    const content = computed(() => {
      const qs = visible.value
      if (!qs.length) return <div class="pv-empty">这份卷还没有启用的题目</div>
      const nodes = []
      for (const ch of chapters.value) {
        nodes.push(<div key={`chapter-${qs[ch.start]._uid}`} innerHTML={chapterHtml(ch.name, ch.end - ch.start + 1)} />)
        nodes.push(...paperRows(qs, ch.start, ch.end, !props.embedded, previewCard))
      }
      return nodes
    })

    const markFocus = () => {
      pane.value?.querySelector('.pv-q.focus')?.classList.remove('focus')
      pane.value?.querySelector(`.pv-q[data-uid="${state.focused}"]`)?.classList.add('focus')
    }

    const scrollToFocused = (smooth: boolean) => {
      if (state.focused === null) return
      split.scrollToCard(state.focused, smooth)
    }

    watch(() => state.focused, () => {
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
      const index = currentQuestions().findIndex((q) => q._uid === uid)
      if (index >= 0) focusQuestion(index)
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
      markFocus()
      void nextTick(() => {
        scrollToFocused(false)
        split.applyWidths()
        split.syncAll()
      })
    })
    onBeforeUnmount(() => { pane.value?.removeEventListener('scroll', onScrollCapture, true) })

    return () => (
      <>
        {loadServerSession() && (currentPaperGid() ? (
          <div class="paper-print-entry">
            <button class="ghost sm" onClick={() => openPaperExport(currentPaperGid(), state.paper?.name || '整卷')}>
              A4 打印 / PDF（已发布版）
            </button>
            {state.dirty && <span role="status">打印不含未发布的修改</span>}
          </div>
        ) : <div class="paper-print-entry">发布此卷后即可打印或导出 PDF</div>)}
        <div
          class="ppane paper"
          ref={pane}
          onClick={onClick}
          onPointerdown={split.onPointerDown}
        >{content.value}</div>
        {!props.embedded && <PaperDock groups={chapters.value} marks={marks.value}
          current={visible.value.findIndex(q => q._uid === state.focused)}
          pick={i => focusQuestion(currentQuestions().findIndex(q => q._uid === visible.value[i]?._uid))} />}
        <PaperExportDialog />
      </>
    )
  },
})
