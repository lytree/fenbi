import { defineComponent } from 'vue'
import IssuePane from './IssuePane'
import VersionPane from './VersionPane'
import ResourcePane from './ResourcePane'
import DedupePane from './DedupePane'
import ServerPane from './ServerPane'
import ImportPane from './ImportPane'
import GradingPane from './GradingPane'
import CompletenessPane from './CompletenessPane'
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
  server: '服务器连接与题库预览',
  import: '导入试卷',
  grading: '批改工作台',
  completeness: '答案与解析完整度',
} as const

export default defineComponent({
  name: 'ToolDialog',
  setup() {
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
        if (tool === 'server' || tool === 'import' || tool === 'grading' || tool === 'completeness') return null
        return state.resources.length ? <span class="tool-badge">{state.resources.length}</span> : null
      }

      return (
        <div class="modal-mask tool-mask" onClick={(e) => { if (e.target === e.currentTarget) closeTool() }}>
          <div class={['modal', 'tool-dialog', tool === 'import' && 'tool-dialog-import', tool === 'grading' && 'tool-dialog-grading', tool === 'completeness' && 'tool-dialog-completeness']} data-tool={tool}>
            <h3 class="tool-head">
              <span class="tool-title">{TITLE[tool]}</span>
              {badge()}
              <button class="icon-btn tool-close" title="关闭（Esc）" onClick={closeTool}>×</button>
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
                                onLocate={(questionGid: string) => {
                                  const qs = currentQuestions()
                                  const index = qs.findIndex((q) => q.serverGid === questionGid)
                                  if (index >= 0) {
                                    closeTool()
                                    focusQuestion(index)
                                  } else {
                                    toast('这道题不在当前打开的卷中；请在完整度面板切换到对应试卷', 'err')
                                  }
                                }} />
                            : <ResourcePane />}
            </div>
          </div>
        </div>
      )
    }
  },
})
