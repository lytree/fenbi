import { hasScoringBasis } from '../../shared/domain/spec'
import {
  computed, defineComponent, nextTick, onBeforeUnmount, onBeforeUpdate, onMounted, onUpdated, ref, watch,
} from 'vue'
import type { Question } from '../../types'
import { currentQuestions, currentSheet, focusQuestion, state, TYPE_LABEL, editorDisplayType } from '../../features/editor/paper-store'
import { renderStem } from '../../shared/render/markdown'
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
        {!props.standalone && loadServerSession() && (currentPaperGid() ? (
          <div class="paper-print-entry">
            <button class="ghost sm" onClick={() => openPaperExport(currentPaperGid(), currentSheet()?.name || state.paper?.name || '整卷')}>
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
          current={visible.value.findIndex(q => q._uid === focused())}
          progress={!props.standalone} label={props.standalone ? "题号导航" : undefined}
          pick={pickQuestion} />}
        {!props.standalone && <PaperExportDialog />}
      </>
    )
  },
})
