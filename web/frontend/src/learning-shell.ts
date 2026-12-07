import { reactive } from 'vue'

export type LearningView = 'library' | 'exam' | 'report'

/** 地址栏只保存视图与记录定位；试卷 uid 不进 URL，刷新时从当前题库恢复。 */
export const learningRoute = reactive<{
  view: LearningView
  tab: 'papers' | 'records' | 'wrong' | 'favorites' | 'mastered'
  recordGid: string
  numericRecordId: number
  position: number
}>({
  view: 'library',
  tab: 'papers',
  recordGid: '',
  numericRecordId: 0,
  position: 0,
})

function paramNumber(value: string | null): number {
  const n = Number(value)
  return Number.isInteger(n) && n > 0 ? n : 0
}

export function readLearningRoute(search = window.location.search): void {
  const params = new URLSearchParams(search)
  const view = params.get('view')
  const tab = params.get('tab')
  learningRoute.tab = ['papers', 'records', 'wrong', 'favorites', 'mastered'].includes(tab ?? '')
    ? tab as typeof learningRoute.tab
    : 'papers'
  learningRoute.recordGid = params.get('record') ?? params.get('gid') ?? ''
  learningRoute.numericRecordId = paramNumber(params.get('recordId'))
  learningRoute.position = Math.max(0, paramNumber(params.get('q')) - 1)
  if (view === 'report' || (!view && (learningRoute.recordGid || learningRoute.numericRecordId))) {
    learningRoute.view = 'report'
    learningRoute.tab = 'records'
  } else if (view === 'exam' || params.get('exam') === '1') {
    learningRoute.view = 'exam'
  } else {
    learningRoute.view = 'library'
  }
}

export function writeLearningRoute(replace = false): void {
  const params = new URLSearchParams()
  if (learningRoute.view === 'report') {
    params.set('view', 'report')
    params.set('tab', 'records')
    if (learningRoute.recordGid) params.set('record', learningRoute.recordGid)
    if (learningRoute.numericRecordId) params.set('recordId', String(learningRoute.numericRecordId))
    if (learningRoute.position > 0) params.set('q', String(learningRoute.position + 1))
  } else if (learningRoute.view === 'exam') {
    params.set('view', 'exam')
  } else if (learningRoute.tab !== 'papers') {
    params.set('tab', learningRoute.tab)
  }
  const search = params.toString()
  const url = `${window.location.pathname}${search ? `?${search}` : ''}${window.location.hash}`
  if (replace) window.history.replaceState(null, '', url)
  else window.history.pushState(null, '', url)
}

export function openLearningReport(gid: string, position = 0, numericId = 0): void {
  learningRoute.view = 'report'
  learningRoute.tab = 'records'
  learningRoute.recordGid = gid
  learningRoute.numericRecordId = numericId
  learningRoute.position = position
  writeLearningRoute()
}

export function openLearningLibrary(tab: typeof learningRoute.tab = 'records'): void {
  learningRoute.view = 'library'
  learningRoute.tab = tab
  learningRoute.recordGid = ''
  learningRoute.numericRecordId = 0
  writeLearningRoute()
}
