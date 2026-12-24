import { createApp } from 'vue'
import App from './App'
import FullView from './components/layout/FullView'
import { standalonePreview } from './components/workspace/WorkspacePage'
import { useWorkspaces } from './features/workspace/workspaces'
import { initTheme } from './shared/ui/theme'
import { initScale } from './shared/ui/scale'
import PortalApp from './features/teaching/portal'
import PortalLogin from './features/teaching/portal-login'
import { portalSession } from './features/teaching/portal-api'
import './features/teaching/portal.css'
import { FULL_PANE_LABEL, readFullQuery } from './shared/ui/fullview'
import { clearServerSession } from './shared/api/server-api'
import { installFormulaRuntime } from './shared/render/formula-runtime'
import 'katex/dist/katex.min.css'
import './styles.scss'
import './features/editor/editor-v2.scss'
import './features/editor/workbench-unified.scss'
import './features/editor/editor-v3.scss'


/**
 * 同一个 bundle 三个入口：
 * - 默认：教师 / 管理员工作台（#/records、#/people、#/library、#/system）
 * - #/editor：旧题库编辑器，保留全部解析、编辑与发布能力
 * - ?view=preview|answer|records：原整页只读视图
 *
 * 会话继续使用 qbank-server-session，旧编辑器与只读页无需重新登录。
 */
installFormulaRuntime()

const hostedOnServer = window.location.pathname.startsWith('/web')
let session = portalSession()
const studentSession = session?.role === 'student'
if (studentSession) {
  clearServerSession()
  session = null
}
const signedIn = session !== null
const full = readFullQuery()
const params = new URLSearchParams(window.location.search)
const versionView = params.get('view') === 'version'
const editorRoute = /^#\/editor(?:[/?]|$)/.test(window.location.hash)
window.addEventListener('hashchange', () => {
  const nextEditor = /^#\/editor(?:[/?]|$)/.test(window.location.hash)
  if (nextEditor !== editorRoute) window.location.reload()
})

if ((hostedOnServer || versionView) && !signedIn) {
  document.title = '登录 · 题库编辑器'
  createApp(PortalLogin, {reloadOnSuccess: true, notice: studentSession ? '学生账号请使用 Android 学生端。' : ''}).mount('#app')
} else if (params.get('view') === 'recite-preview') {
  initTheme()
  initScale()
  document.title = '学习预览 · 背诵'
  createApp(standalonePreview(useWorkspaces().progressKey)).mount('#app')
} else if (versionView) {
  document.title = '历史版本 · 题库'
  void import('./components/system/VersionView').then(({ default: VersionView }) => {
    createApp(VersionView, { gid: params.get('paper') ?? '', id: params.get('version') ?? '' }).mount('#app')
  })
} else if (full) {
  document.title = `${FULL_PANE_LABEL[full.pane]} · 题库`
  createApp(FullView, { query: full }).mount('#app')
} else if (editorRoute) {
  document.title = '高级题库编辑器 · QBank'
  createApp(App).mount('#app')
} else {
  document.title = 'QBank 教学工作台'
  createApp(PortalApp).mount('#app')
}
