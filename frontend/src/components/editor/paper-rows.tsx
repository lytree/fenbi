import type { JSX } from 'vue-jsx'
import { renderMaterial } from '../../shared/render/markdown'
import { groupsOf } from '../../features/editor/paper-store'
import { materialHeadHtml } from '../../shared/render/qview'
import { splitTabsHtml } from '../../shared/ui/splitpane'
import type { Question } from '../../types'

const MaterialBody = ({ text }: { text: string }) => (
  <div class="pp-mat-body" innerHTML={renderMaterial(text)} />
)

// 章节边界由调用方确定，材料组不能跨出给定的题目区间。
export function paperRows(
  questions: Question[], start: number, end: number, split: boolean,
  card: (q: Question, index: number) => JSX.Element,
) {
  const rows: JSX.Element[] = []
  let i = start
  for (const g of groupsOf(questions.slice(start, end + 1))) {
    const first = start + g.start
    while (i < first) {
      rows.push(card(questions[i], i))
      i++
    }
    const group = questions.slice(first, start + g.end + 1)
    const uid = group[0]._uid
    const key = `group-${uid}`
    const cards = group.map((q, k) => card(q, first + k))
    if (split) {
      const tabs = group.map((q, k) => ({ id: q._uid, label: `${first + k + 1}题` }))
      rows.push(
        <div class="pp-split" key={key} data-g={uid}>
          <div class="pp-mat">
            <span class="pv-mat-tag">材料</span>
            <MaterialBody text={g.material} />
          </div>
          <div class="pp-grip" title="拖动调整材料宽度" />
          <div class="pp-qs">
            <div class="pv-tabs" innerHTML={splitTabsHtml(tabs, uid)} />
            <div class="pp-qs-body">{cards}</div>
          </div>
        </div>,
      )
    } else {
      rows.push(
        <div class="pv-group" key={key}>
          <div class="pv-mat">
            <div innerHTML={materialHeadHtml(first + 1, group.length)} />
            <div class="mbody" innerHTML={renderMaterial(g.material)} />
          </div>
          <div class="pv-subs">{cards}</div>
        </div>,
      )
    }
    i = start + g.end + 1
  }
  while (i <= end) {
    rows.push(card(questions[i], i))
    i++
  }
  return rows
}
