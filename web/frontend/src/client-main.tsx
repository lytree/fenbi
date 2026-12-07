import { createApp } from 'vue'
import FullView from './components/FullView'
import ServerLogin from './components/ServerLogin'
import { FULL_PANE_LABEL, readFullQuery } from './fullview'
import { loadServerSession } from './server-api'
import { ensureClientSession } from './local-session'
import { installFormulaRuntime } from './formula-runtime'
import { markClientEnd } from './platform'
import 'katex/dist/katex.min.css'
import './styles.scss'

installFormulaRuntime()
// 学习端（桌面端壳与远程 /client/ 共用）：讲解只留在 Server 端编辑器，这里先关掉。
markClientEnd()

/**
 * /client 非编辑学习端：与 /web 编辑器共享试卷组件、判分、记录和复习模块。
 * 本机 QBank.Web/Desktop 先尝试回环自动登录；中心 Server 显示账号登录。
 */
async function bootstrap() {
  const session = await ensureClientSession()
  if (!session && !loadServerSession()) {
    document.title = '登录 · 题库学习端'
    createApp(ServerLogin, { productName: '题库学习端' }).mount('#app')
    return
  }

  const query = readFullQuery(window.location.search, true) ?? {
    pane: 'answer' as const,
    setId: 0,
    sheetId: 0,
    recordId: 0,
  }
  document.title = `${FULL_PANE_LABEL[query.pane]} · 题库学习端`
  createApp(FullView, { query, client: true }).mount('#app')
}

void bootstrap()
