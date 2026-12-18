import { serverMode } from '../api'
import { openSet, loadSets } from '../store'
import { ref } from 'vue'
import { defineComponent } from 'vue'
import IssuePane from './IssuePane'
import VersionPane from './VersionPane'
import ResourcePane from './ResourcePane'
import DedupePane from './DedupePane'
import ServerPane from './ServerPane'
import ImportPane from './ImportPane'
import GradingPane from './GradingPane'
import CompletenessPane from './CompletenessPane'
import PaperStatsPane from './PaperStatsPane'
import { closeTool, currentQuestions, dedupeUi, editorUi, focusQuestion, issueCounts, state, toast } from '../store'

/**
 * 工具弹框：校验 / 版本 / 资源。
 *
 * 这三块以前是右栏的三个页签——把卷面预览 / 答案解析 / 记录挤成六选三，
 * 还容易被当成「无关紧要的辅助页」忽略掉。改成弹框后右栏只剩卷面三页，
 * 入口挂在页签条右端，带计数徽标：有错误时红底白字，扫一眼就知道能不能发布。
 *
 * 弹框比普通确认框宽（720px）：资源面板有缩略图、版本面板一行放得下操作按钮，
 * 窄了就得换行。Esc / 点遮罩 / 右上角 × 都能关。
 */

const TITLE = {
  issue: '校验',
  version: '版本',
  resource: '资源',
  dedupe: '查重',
  server: '服务器连接与整库迁移',
  import: '导入试卷',
  grading: '批改工作台',
  completeness: '答案与解析完整度',
  paperStats: '试卷情况统计',
} as const

const LocalStats = defineComponent({
  setup() {
    const query = ref('')
    const incomplete = ref(false)
    const error = ref('')
    async function run(id?: number) {
      error.value = ''
      try {
        if (id === undefined) await loadSets()
        else {
          await openSet(id)
          closeTool()
        }
      } catch (err) { error.value = String(err) }
    }
    return () => {
      const sets = state.sets.filter(s => !s.archived && s.id > 0)
      const sum = (key: 'questionCount' | 'paperCount' | 'missingAnswers') => sets.reduce((n,s) => n + s[key], 0)
      const total = sum('questionCount')
      const missing = sum('missingAnswers')
      const rows = sets.filter(s => s.title.includes(query.value.trim()) && (!incomplete.value || s.missingAnswers))
      return <section class="local-stats">
        <h3>本地题库 · 未归档套卷</h3>
        <div class="stats-metrics">{['试卷总数','题目总数','答案完整率','缺答案题数'].map((name,i) =>
          <button key={name} aria-pressed={i === 3 && incomplete.value} onClick={() => { incomplete.value = i === 3 && !incomplete.value; query.value = '' }}>
            {name}<strong>{[sum('paperCount'),total,total ? ((total-missing)*100/total).toFixed(1)+'%' : '—',missing][i]}</strong>
          </button>)}</div>
        <input class="field" type="search" placeholder="搜索套卷" value={query.value} onInput={ev => query.value = (ev.target as HTMLInputElement).value}/>
        <button class="ghost" onClick={() => run()}>刷新</button>
        {error.value && <p role="alert">{error.value}</p>}
        {!rows.length && <p>暂无匹配的套卷</p>}
        {rows.map(s => <button class="stats-set" key={s.id} onClick={() => run(s.id)}>
          <b>{s.title}</b><span>{s.paperCount} 卷 · {s.questionCount} 题</span>
          <progress max={s.questionCount || 1} value={s.questionCount-s.missingAnswers}/>
          <span>缺 {s.missingAnswers} 答案　→</span>
        </button>)}
      </section>
    }
  },
})

export default defineComponent({
  name: 'ToolDialog',
  setup() {
    const locate = (questionGid: string) => {
      const index = currentQuestions().findIndex(q => q.serverGid === questionGid)
      if (index < 0) {
        toast('这道题不在当前打开的卷中，请先打开对应试卷', 'err')
        return
      }
      closeTool()
      focusQuestion(index)
    }
    return () => {
      const tool = editorUi.tool
      if (!tool || state.mode !== 'paper') return null
      const counts = issueCounts()

      const badge = () => {
        if (tool === 'issue') {
          const n = counts.errors + counts.warns
          return n
            ? <span class={['tool-badge', counts.errors > 0 && 'hot']}>{n}</span>
            : <span class="tool-badge ok">✓</span>
        }
        if (tool === 'version') {
          return state.versions.length ? <span class="tool-badge">{state.versions.length}</span> : null
        }
        if (tool === 'dedupe') {
          const n = dedupeUi.result?.groups.length ?? 0
          return n ? <span class="tool-badge">{n}</span> : null
        }
        return tool === 'resource' && state.resources.length ? <span class="tool-badge">{state.resources.length}</span> : null
      }

      return (
        <div class="modal-mask tool-mask" onClick={(e) => { if (e.target === e.currentTarget) closeTool() }}>
          <div class={['modal', 'tool-dialog', tool === 'import' && 'tool-dialog-import', tool === 'grading' && 'tool-dialog-grading', (tool === 'completeness' || tool === 'paperStats') && 'tool-dialog-completeness']} data-tool={tool}>
            <h3 class="tool-head">
              <span class="tool-title">{TITLE[tool]}</span>
              {badge()}
              <button class="icon-btn tool-close" title="关闭（Esc）" onClick={closeTool}>{tool === 'paperStats' ? '进入编辑器 →' : '×'}</button>
            </h3>
            <div class="tool-body">
              {tool === 'issue'
                ? <IssuePane />
                : tool === 'version'
                  ? <VersionPane />
                  : tool === 'dedupe'
                    ? <DedupePane />
                    : tool === 'server'
                      ? <ServerPane />
                      : tool === 'import'
                        ? <ImportPane />
                        : tool === 'grading'
                          ? <GradingPane />
                          : tool === 'completeness'
                            ? <CompletenessPane paper-gid={(state.paper?.sheets?.[state.sheet]?.serverGid as string | undefined) || ''}
                                onLocate={locate} />
                            : tool === 'paperStats' ? (serverMode() ? <PaperStatsPane onLocate={locate} /> : <LocalStats />) : <ResourcePane />}
            </div>
          </div>
        </div>
      )
    }
  },
})
