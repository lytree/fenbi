import { defineComponent, ref } from 'vue'
import { closeTool, collectIssues, focusQuestion, resetFilters, setSearchScope, state, switchSheet } from '../../store'
import type { Issue } from '../../types'

/** 校验面板：把「发布时会被拦下 / 会被静默丢掉」的坑一次列出来，点一条跳到那道题。
 *  现在住在弹框里：跳过去之后顺手把弹框关掉，别挡着看题。 */
export default defineComponent({
  name: 'IssuePane',
  setup() {
    const scope=ref<'all'|'error'|'warn'>('all'),query=ref('')
    function download(issues:Issue[]){
      const report={paper:state.paper?.name??'',generatedAt:new Date().toISOString(),count:issues.length,issues:issues.map(it=>({...it,sheetName:state.paper?.sheets[it.sheet]?.name,questionGid:state.paper?.sheets[it.sheet]?.questions[it.index]?.serverGid}))}
      const url=URL.createObjectURL(new Blob([JSON.stringify(report,null,2)],{type:'application/json;charset=utf-8'}))
      const a=document.createElement('a');a.href=url;a.download='fenbi-issues-'+Date.now()+'.json';a.click();setTimeout(()=>URL.revokeObjectURL(url),1000)
    }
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
      const shown=issues.filter(i=>(scope.value==='all'||i.level===scope.value)&&[state.paper?.sheets[i.sheet]?.name,i.message,i.field].join(' ').includes(query.value.trim()))
      return (
        <>
          <div class="issue ok sum" style="cursor:default">
            共 {issues.length} 条 · {errors} 个错误（会拦下发布）· 点一条跳到那道题
          </div>
          <div class="wb-issue-tools"><select aria-label="问题严重性" value={scope.value} onChange={e=>scope.value=(e.target as HTMLSelectElement).value as typeof scope.value}><option value="all">全部问题</option><option value="error">仅错误</option><option value="warn">仅提醒</option></select><input aria-label="搜索检查结果" placeholder="搜索工作表 / 问题" value={query.value} onInput={e=>query.value=(e.target as HTMLInputElement).value}/><button onClick={()=>download(shown)}>导出当前结果</button><small>显示 {shown.length} / {issues.length}</small></div>
          {!shown.length&&<p>暂无匹配问题</p>}
          {shown.map((it, k) => (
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
