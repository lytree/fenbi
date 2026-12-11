import {
  computed, defineComponent, onBeforeUnmount, onMounted, ref,
} from 'vue'
import { loadSets, openClientSet, state } from '../paper-store'
import { serverMode } from '../api'
import type { Question } from '../types'
import type { SessionOverrides, SessionPreset } from '../session'
import { exam } from '../exam'
import { learningApi, type LearningRecordSummary } from '../learning-api'
import {
  learningRoute, openLearningLibrary, openLearningRecite, openLearningReport, openLearningStudy,
  readLearningRoute, writeLearningRoute,
} from '../learning-shell'
import { startLearningExam } from '../learning-session'
import { prepareRecordResume } from '../record-resume'
import LearningLibrary from './LearningLibrary'
import LearningStudy from './LearningStudy'
import LearningRecite from './LearningRecite'
import LearningExam from './LearningExam'
import LearningReport from './LearningReport'
import OfflineSyncBadge from './OfflineSyncBadge'
import FullView from './FullView'
import ServerLogin from './ServerLogin'
import { startOutboxAutoSync } from '../offline-sync'
import { offlineCapabilities, registerOfflineShell } from '../offline-sw'
import { loadServerSession } from '../server-api'
import { clearServerSession } from '../server-api'
import { initTheme, theme, toggleTheme } from '../theme'
import '../learning-center.scss'

/** 明暗切换：白天显示月亮（切到夜间），夜里显示太阳 */
const ThemeIcon = () => {
  const dark = theme.mode === 'dark'
  return (
    <svg viewBox="0 0 16 16" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.25" stroke-linecap="round" aria-hidden="true">
      {dark
        ? (
          <>
            <circle cx="8" cy="8" r="3.1" />
            <path d="M8 1.4v1.3M8 13.3v1.3M1.4 8h1.3M13.3 8h1.3M3.3 3.3l.9.9M11.8 11.8l.9.9M12.7 3.3l-.9.9M4.2 11.8l-.9.9" />
          </>
        )
        : <path d="M13.4 9.8A5.8 5.8 0 0 1 6.2 2.6a5.9 5.9 0 1 0 7.2 7.2Z" />}
    </svg>
  )
}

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
      sourceKey?: string
      paperGid?: string
      paperName?: string
      sheetKey?: string
      sessionId?: string
      resume?: boolean
    } = {}) => {
      startLearningExam(questions, title, {
        preset: options.preset,
        overrides: options.overrides,
        wrongOnly: options.wrongOnly,
        scope: options.scope,
        sourceKey: options.sourceKey,
        paperGid: options.paperGid || String(state.paper?.sheets[state.sheet]?.serverGid ?? ''),
        paperName: options.paperName || (state.paper?.name ?? ''),
        sheetKey: options.sheetKey || String(state.paper?.id ?? state.paper?.name ?? 'sheet'),
        sessionId: options.sessionId,
        resume: options.resume,
      })
      learningRoute.view = 'exam'
      writeLearningRoute()
    }

    const resumeRecord = async (record: LearningRecordSummary, mode: 'resume' | 'practice') => {
      const request = await prepareRecordResume(record, mode)
      const { loadQuestionSheetsForGids, toast } = await import('../paper-store')
      const { collectReviewQuestions } = await import('../review')
      const sheets = await loadQuestionSheetsForGids(request.gids)
      const collected = collectReviewQuestions(request.gids, sheets)
      if (!collected.questions.length) {
        toast('没有找到这份记录的题目；可能已删除、禁用或属于其他未同步题库', 'err')
        return
      }
      start(collected.questions, `${request.title} · ${collected.questions.length} 题`, {
        ...request.options,
        wrongOnly: request.options.preset === 'wrong_redo',
      })
      if (mode === 'resume' && request.needsFreshPractice) {
        toast('本机没有这场记录的答案草稿；现在按原题开始新练习，不会取得其他设备上的作答。', 'ok')
      }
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

    const stopAutoSync = ref<(() => void) | null>(null)
    const offlineNote = ref('')

    onMounted(() => {
      initTheme()
      window.addEventListener('popstate', onPopState)
      void prepare()
      stopAutoSync.value = startOutboxAutoSync()
      offlineNote.value = offlineCapabilities().reason
      void registerOfflineShell()
    })
    onBeforeUnmount(() => {
      window.removeEventListener('popstate', onPopState)
      stopAutoSync.value?.()
    })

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
      if (loadError.value && !state.paper
        && (learningRoute.view === 'library' || learningRoute.view === 'exam')) {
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
              <button class={(learningRoute.view === 'study' && learningRoute.studyTab !== 'records')
                || (learningRoute.view === 'library' && ['wrong', 'favorites', 'mastered'].includes(learningRoute.tab))
                ? 'on' : ''}
                onClick={() => openLearningStudy('overview')}>学习中心</button>
              <button class={learningRoute.view === 'recite' ? 'on' : ''}
                onClick={() => openLearningRecite('politics')}>背诵</button>
              <button class={learningRoute.view === 'report'
                || (learningRoute.view === 'library' && learningRoute.tab === 'records')
                || (learningRoute.view === 'study' && learningRoute.studyTab === 'records') ? 'on' : ''}
                onClick={() => openLearningStudy('records')}>成绩</button>
            </nav>
            <div class="la-user">
              <OfflineSyncBadge />
              <span>{loadServerSession()?.identifier || '本地学习者'}</span>
              <button
                class="theme-btn"
                title={theme.mode === 'dark' ? '切到白天' : '切到夜间'}
                aria-label={theme.mode === 'dark' ? '切到白天' : '切到夜间'}
                onClick={toggleTheme}
              >
                <ThemeIcon />
              </button>
              {loadServerSession() ? <button class="ghost sm" onClick={() => {
                clearServerSession()
                window.location.reload()
              }}>退出登录</button> : null}
            </div>
          </header>
          {loadError.value ? <div class="la-connection-warning" role="status">题库内容暂未刷新：{loadError.value}。仍可查看已加载记录或稍后重试。</div> : null}
          {offlineNote.value ? <div class="la-connection-warning" role="status">{offlineNote.value}</div> : null}
          <main class="la-main">
            {learningRoute.view === 'library' ? (
              <LearningLibrary
                initialTab={learningRoute.tab}
                onOpenRecord={(gid, position) => openLearningReport(gid, position ?? 0)}
                onStart={start}
                onResumeRecord={(record) => resumeRecord(record, 'resume')}
                onPracticeRecord={(record) => resumeRecord(record, 'practice')}
                onOpenPaper={() => {
                  classicQuery.value = { pane: 'answer', setId: 0, sheetId: 0, recordId: 0 }
                  classic.value = true
                  const url = new URL(window.location.href)
                  url.searchParams.set('view', 'classic')
                  window.history.pushState(null, '', url)
                }}
              />
            ) : null}
            {learningRoute.view === 'study' ? (
              <LearningStudy
                initialTab={learningRoute.studyTab}
                onStart={start}
                onOpenRecord={(gid, position) => openLearningReport(gid, position ?? 0)}
                onOpenLibrary={(tab) => openLearningLibrary(tab)}
                onResumeRecord={(record) => resumeRecord(record, 'resume')}
                onPracticeRecord={(record) => resumeRecord(record, 'practice')}
              />
            ) : null}
            {learningRoute.view === 'recite' ? (
              <LearningRecite
                initialDomain={learningRoute.reciteDomain}
                initialItem={learningRoute.reciteItem}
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
