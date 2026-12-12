import { defineComponent } from 'vue'
import { closeTool, collectIssues, focusQuestion, resetFilters, setSearchScope, state, switchSheet } from '../store'
import type { Issue } from '../types'

/** 校验面板：把「发布时会被拦下 / 会被静默丢掉」的坑一次列出来，点一条跳到那道题。
 *  现在住在弹框里：跳过去之后顺手把弹框关掉，别挡着看题。 */
export default defineComponent({
  name: 'IssuePane',
  setup() {
    const jump = ({ sheet, index, field }: Issue) => {
      setSearchScope('paper')
      state.query = ''
      if (state.view === 'board') state.view = 'list'
      if (state.pane === 'records' || state.pane === 'review') state.pane = 'answer'
      if (sheet !== state.sheet) switchSheet(sheet)
      else resetFilters()
      focusQuestion(index, field)
      closeTool()
    }
    return () => {
      if (!state.paper) return <div class="pv-empty">还没有打开任何一组</div>
      const issues = collectIssues()
      if (!issues.length) {
        return (
          <div class="issue ok" style="cursor:default">
            没发现结构性问题，可以发布了
          </div>
        )
      }
      const errors = issues.filter((i) => i.level === 'error').length
      return (
        <>
          <div class="issue ok sum" style="cursor:default">
            共 {issues.length} 条 · {errors} 个错误（会拦下发布）· 点一条跳到那道题
          </div>
          {issues.map((it, k) => (
            <div
              key={k}
              class={['issue', it.level === 'error' ? 'e' : 'w']}
              role="button" tabindex={0}
              onClick={() => jump(it)}
              onKeydown={e => {
                if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); jump(it) }
              }}
            >
              <span class="lv">{it.level === 'error' ? '!' : '·'}</span>
              <span class="msg">{state.paper?.sheets[it.sheet].name} · {it.message}</span>
            </div>
          ))}
        </>
      )
    }
  },
})
