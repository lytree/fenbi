import {
  computed, defineComponent, onBeforeUnmount, onMounted, ref,
} from 'vue'
import { loadSets, openClientSet, state } from '../paper-store'
import { serverMode } from '../api'
import type { Question } from '../types'
import type { SessionOverrides, SessionPreset } from '../session'
import { exam } from '../exam'
import { learningApi } from '../learning-api'
import {
  learningRoute, openLearningLibrary, openLearningReport, readLearningRoute, writeLearningRoute,
} from '../learning-shell'
import { startLearningExam } from '../learning-session'
import LearningLibrary from './LearningLibrary'
import LearningExam from './LearningExam'
import LearningReport from './LearningReport'
import FullView from './FullView'
import ServerLogin from './ServerLogin'
import { loadServerSession } from '../server-api'
import { clearServerSession } from '../server-api'

/**
 * /client/ 共用学习壳。
 * 新学习工作台是默认入口；旧 FullView 卷面/记录查看仍可通过 view=classic 打开，
 * 以便桌面端既有深链和本地会话继续可用。
 */
export default defineComponent({
  name: 'LearningApp',
  setup() {
    const ready = ref(false)
    const loadError = ref('')
    const classic = ref(new URLSearchParams(window.location.search).get('view') === 'classic')
    const classicQuery = ref(readClassicQuery())
    const resolvingRecord = ref(false)

    const hasSession = () => !!loadServerSession() || !serverMode()

    const prepare = async () => {
      if (!hasSession()) return
      ready.value = false
      loadError.value = ''
      try {
        await loadSets()
        if (state.sets.length && !state.paper) await openClientSet(state.sets[0].id)
        readLearningRoute()
        if (learningRoute.view === 'report' && !learningRoute.recordGid && learningRoute.numericRecordId) {
          resolvingRecord.value = true
          learningRoute.recordGid = await learningApi.resolveRecordGid(learningRoute.numericRecordId)
          writeLearningRoute(true)
        }
      } catch (e) {
        loadError.value = e instanceof Error ? e.message : '题库加载失败'
      } finally {
        resolvingRecord.value = false
        ready.value = true
      }
    }

    const start = (questions: Question[], title: string, options: {
      preset?: SessionPreset
      overrides?: SessionOverrides
      wrongOnly?: boolean
      scope?: string
    } = {}) => {
      startLearningExam(questions, title, {
        preset: options.preset,
        overrides: options.overrides,
        wrongOnly: options.wrongOnly,
        scope: options.scope,
        paperGid: String(state.paper?.sheets[state.sheet]?.serverGid ?? ''),
        paperName: state.paper?.name ?? '',
        sheetKey: String(state.paper?.id ?? state.paper?.name ?? 'sheet'),
      })
      learningRoute.view = 'exam'
      writeLearningRoute()
    }

    const onSubmitted = (gid: string) => {
      const position = exam.results.findIndex((r) => r.question._uid === exam.questions[exam.position]?._uid)
      exam.open = false
      openLearningReport(gid, Math.max(0, position))
    }

    const onPopState = () => {
      if (classic.value) {
        classicQuery.value = readClassicQuery()
        return
      }
      readLearningRoute()
    }

    onMounted(() => {
      window.addEventListener('popstate', onPopState)
      void prepare()
    })
    onBeforeUnmount(() => window.removeEventListener('popstate', onPopState))

    if (classic.value) {
      return () => <FullView query={classicQuery.value} client={true} />
    }

    if (!hasSession()) {
      return () => <ServerLogin productName="题库学习端" />
    }

    return () => {
      if (!ready.value || resolvingRecord.value) {
        return <div class="learning-loading" role="status">正在准备学习记录与试卷…</div>
      }
      if (loadError.value && !state.paper) {
        return <div class="learning-empty" role="alert"><h2>题库暂时无法加载</h2><p>{loadError.value}</p>
          <button class="primary" onClick={() => void prepare()}>重新连接</button></div>
      }
      return (
        <div class="learning-app">
          <header class="la-topbar">
            <button class="la-brand" onClick={() => openLearningLibrary('papers')} aria-label="返回学习首页">
              <span class="la-brand-mark" aria-hidden="true">Q</span>
              <span><b>题库学习</b><small>{serverMode() ? '中心 Server · 我的学习记录' : '本机学习空间'}</small></span>
            </button>
            <nav aria-label="主导航">
              <button class={learningRoute.view === 'library' && learningRoute.tab === 'papers' ? 'on' : ''}
                onClick={() => openLearningLibrary('papers')}>练习</button>
              <button class={learningRoute.view === 'report' || learningRoute.tab === 'records' ? 'on' : ''}
                onClick={() => openLearningLibrary('records')}>成绩</button>
              <button class={learningRoute.view === 'library' && learningRoute.tab === 'wrong' ? 'on' : ''}
                onClick={() => openLearningLibrary('wrong')}>错题</button>
              <button class={learningRoute.view === 'library' && learningRoute.tab === 'favorites' ? 'on' : ''}
                onClick={() => openLearningLibrary('favorites')}>收藏</button>
            </nav>
            <div class="la-user">
              <span>{loadServerSession()?.identifier || '本地学习者'}</span>
              {loadServerSession() ? <button class="ghost sm" onClick={() => {
                clearServerSession()
                window.location.reload()
              }}>退出登录</button> : null}
            </div>
          </header>
          {loadError.value ? <div class="la-connection-warning" role="status">题库内容暂未刷新：{loadError.value}。仍可查看已加载记录或稍后重试。</div> : null}
          <main class="la-main">
            {learningRoute.view === 'library' ? (
              <LearningLibrary
                initialTab={learningRoute.tab}
                onOpenRecord={(gid, position) => openLearningReport(gid, position ?? 0)}
                onStart={start}
                onOpenPaper={() => {
                  classicQuery.value = { pane: 'answer', setId: 0, sheetId: 0, recordId: 0 }
                  classic.value = true
                  const url = new URL(window.location.href)
                  url.searchParams.set('view', 'classic')
                  window.history.pushState(null, '', url)
                }}
              />
            ) : null}
            {learningRoute.view === 'report' ? (
              <LearningReport
                initialGid={learningRoute.recordGid}
                initialNumericId={learningRoute.numericRecordId}
                initialPosition={learningRoute.position}
                onBack={() => openLearningLibrary('records')}
                onPractice={(questions, title, wrongOnly) => start(questions, title, {
                  preset: wrongOnly ? 'wrong_redo' : 'paper_practice',
                  wrongOnly,
                })}
              />
            ) : null}
          </main>
          {learningRoute.view === 'exam' || exam.open ? (
            <LearningExam onExit={() => {
              exam.open = false
              openLearningLibrary('papers')
            }} onSubmitted={onSubmitted} />
          ) : null}
        </div>
      )
    }
  },
})

function readClassicQuery() {
  const params = new URLSearchParams(window.location.search)
  const pane = params.get('pane')
  return {
    pane: (['answer', 'review', 'records'].includes(pane ?? '') ? pane : 'answer') as
      'answer' | 'review' | 'records',
    setId: Number(params.get('setId') || 0),
    sheetId: Number(params.get('sheetId') || 0),
    recordId: Number(params.get('recordId') || 0),
  }
}
