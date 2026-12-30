import { createApp } from 'vue'
import {initWebState} from './shared/api/web-state'
import ServerLogin from './components/system/ServerLogin'
import { bindCurrentService, loadServerSession } from './shared/api/server-api'
import { ensureClientSession } from './shared/api/local-session'
import { installFormulaRuntime } from './shared/render/formula-runtime'
import { markClientEnd } from './shared/core/platform'
import { initTheme } from './shared/ui/theme'
import 'katex/dist/katex.min.css'
import './styles.scss'
import './features/learning/learning.scss'
import './features/learning/learning-redesign.scss'

bindCurrentService()
installFormulaRuntime()
// 学习端（桌面端壳与远程 /client/ 共用）：讲解只留在 Server 端编辑器，这里先关掉。
markClientEnd()

/**
 * /client 非编辑学习端：与 /web 编辑器共享试卷组件、判分、记录和复习模块。
 * 本机 QBank.Web/Desktop 先尝试回环自动登录；中心 Server 显示账号登录。
 */
async function bootstrap() {
  if('serviceWorker' in navigator){
    const worker=await navigator.serviceWorker.getRegistration().catch(()=>undefined)
    if(worker && worker.active?.scriptURL===worker.scope+'sw.js')await worker.unregister().catch(()=>false)
  }
  const session = await ensureClientSession()
  if (!session && !loadServerSession()) {
    initTheme()
    document.title = '登录 · 题库学习端'
    createApp(ServerLogin, { productName: '题库学习端' }).mount('#app')
    return
  }

  await initWebState(session||loadServerSession()!,false)
  const {default:LearningApp}=await import('./components/learning/LearningApp')
  initTheme()
  document.title = '题库学习端 · 练习、报告与错题'
  createApp(LearningApp).mount('#app')
}

void bootstrap()
