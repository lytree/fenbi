import { createApp } from 'vue'
import LearningApp from './components/learning/LearningApp'
import ServerLogin from './components/system/ServerLogin'
import { loadServerSession } from './shared/api/server-api'
import { ensureClientSession } from './shared/api/local-session'
import { detectDesktopStudySpace } from './features/learning/study-space'
import { installFormulaRuntime } from './shared/render/formula-runtime'
import { markClientEnd } from './shared/core/platform'
import { initTheme } from './shared/ui/theme'
import 'katex/dist/katex.min.css'
import './styles.scss'
import './features/learning/learning.scss'
import './features/learning/learning-redesign.scss'

installFormulaRuntime()
initTheme()
// 学习端（桌面端壳与远程 /client/ 共用）：讲解只留在 Server 端编辑器，这里先关掉。
markClientEnd()

/**
 * /client 非编辑学习端：与 /web 编辑器共享试卷组件、判分、记录和复习模块。
 * 本机 QBank.Web/Desktop 先尝试回环自动登录；中心 Server 显示账号登录。
 */
async function bootstrap() {
  await detectDesktopStudySpace()
  const session = await ensureClientSession()
  if (!session && !loadServerSession()) {
    document.title = '登录 · 题库学习端'
    createApp(ServerLogin, { productName: '题库学习端' }).mount('#app')
    return
  }

  document.title = '题库学习端 · 练习、报告与错题'
  createApp(LearningApp).mount('#app')
}

void bootstrap()
