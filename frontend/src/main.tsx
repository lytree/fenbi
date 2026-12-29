import { createApp } from 'vue'
import {initWebState} from './shared/api/web-state'
import FullView from './components/layout/FullView'
import { standalonePreview } from './components/workspace/WorkspacePage'
import { useWorkspaces } from './features/workspace/workspaces'
import { initTheme } from './shared/ui/theme'
import { initScale } from './shared/ui/scale'
import ServerLogin from './components/system/ServerLogin'
import { FULL_PANE_LABEL, readFullQuery } from './shared/ui/fullview'
import { bindCurrentService, loadServerSession } from './shared/api/server-api'
import { installFormulaRuntime } from './shared/render/formula-runtime'
import 'katex/dist/katex.min.css'
import './styles.scss'
import './features/editor/editor-v2.scss'
import './features/editor/workbench-unified.scss'
import './features/editor/editor-v3.scss'
import './shared/ui/ant-design.scss'


/**
 * 同一个 bundle 两个壳：
 * 地址上带 `?view=`（卷面预览 / 答案解析 / 记录）就挂整页只读视图，
 * 否则是编辑器本身。路由判断见 `fullview.ts`。
 *
 * 由中心服务端托管（/web）且还没有登录会话时，先挂登录页；
 * 登录成功会写入 localStorage 并整页刷新，之后才进编辑器。
 */
bindCurrentService()
installFormulaRuntime()

async function bootstrap(){
const signedIn = loadServerSession() !== null
const full = readFullQuery()
const params = new URLSearchParams(window.location.search)
const versionView = params.get('view') === 'version'

if(signedIn)await initWebState(loadServerSession()!,true)
if (!signedIn) {
  document.title = '登录 · 题库编辑器'
  createApp(ServerLogin).mount('#app')
} else if (params.get('tool') === 'lecture') {
  initTheme()
  document.title = '独立讲解 · 题库'
  const published=params.get('published')
  if(published){
    try {
      const {loadAnnotationPaper}=await import('./features/annotation/annotation-api')
      const {sourceFromPublished,writeLectureSource,lectureHref}=await import('./features/lesson/lecture-model')
      const paper=await loadAnnotationPaper(published)
      if(paper.gid!==published)throw new Error('返回的试卷与所选试卷不一致')
      const source=sourceFromPublished(paper)
      if(!writeLectureSource(source))throw new Error('请检查试卷是否有启用的题目以及本机存储空间')
      history.replaceState(null,'',lectureHref(source.id,false,true))
    }catch(e){
      const root=document.getElementById('app')!
      root.textContent=e instanceof Error?e.message:'无法读取已发布试卷'
      const back=document.createElement('a')
      back.href='./'
      back.textContent=' 返回题库'
      root.append(back)
      return
    }
  }
  const { default: Studio } = await import('./components/lesson/LectureStudio')
  createApp(Studio).mount('#app')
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
} else {
  const {default:App}=await import('./App')
  createApp(App).mount('#app')
}
}
void bootstrap()
