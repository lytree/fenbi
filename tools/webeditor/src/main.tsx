import { createApp } from 'vue'
import App from './App'
import FullView from './components/FullView'
import PortalApp from './portal'
import PortalLogin from './portal-login'
import { FULL_PANE_LABEL, readFullQuery } from './fullview'
import { clearServerSession } from './server-api'
import { portalSession } from './portal-api'
import 'katex/dist/katex.min.css'
import './styles.scss'
import './portal.css'

/**
 * 同一个 bundle 三个入口：
 * - 默认：教师 / 管理员工作台（#/records、#/people、#/library、#/system）
 * - #/editor：旧题库编辑器，保留全部解析、编辑与发布能力
 * - ?view=preview|answer|records：原整页只读视图
 *
 * 会话继续使用 qbank-server-session，旧编辑器与只读页无需重新登录。
 */
const hostedOnServer = window.location.pathname.startsWith('/web')
let session = portalSession()
const studentSession = session?.role === 'student'
if (studentSession) {
  clearServerSession()
  session = null
}
const signedIn = session !== null
const full = readFullQuery()
const editorRoute = /^#\/editor(?:[/?]|$)/.test(window.location.hash)

// 两个壳各自持有大量状态，跨入口时整页重载最稳妥；普通工作台 tab 的 hash 变化不重载。
window.addEventListener('hashchange', () => {
  const nextEditor = /^#\/editor(?:[/?]|$)/.test(window.location.hash)
  if (nextEditor !== editorRoute) window.location.reload()
})

if (hostedOnServer && !signedIn) {
  document.title = '登录 · QBank 教学工作台'
  createApp(PortalLogin, {
    reloadOnSuccess: true,
    notice: studentSession ? '学生账号请使用 Android 学生端。' : '',
  }).mount('#app')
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
