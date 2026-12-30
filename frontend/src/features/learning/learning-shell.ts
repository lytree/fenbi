import { reactive, shallowRef } from 'vue'
import type {Recommendation} from './daily-plan'
import type {ContrastRecommendation} from './contrast-study'
import { reviewTasksEnabled } from '../../shared/core/platform'

export type LearningView = 'library' | 'exam' | 'report' | 'study' | 'training' | 'recite' | 'calc' | 'contrast' | 'essay'
export type LearningTab = 'papers' | 'records' | 'wrong' | 'favorites' | 'mastered'
export type StudyTab = 'overview' | 'records' | 'review'
export function resolveStudyTab(tab: string | null): StudyTab {
  if (tab === 'records' || (reviewTasksEnabled && tab === 'review')) return tab
  return 'overview'
}
export type ReciteDomain = 'words' | 'politics' | 'common'

/** 地址栏只保存视图与记录定位；试卷 uid 不进 URL，刷新时从当前题库恢复。 */
export const learningRoute = reactive<{
  view: LearningView
  tab: LearningTab
  studyTab: StudyTab
  reciteDomain: ReciteDomain
  reciteDirectory: boolean
  reciteItem: string
  recordGid: string
  essayPaperGid: string
  numericRecordId: number
  position: number
}>({
  view: 'library',
  tab: 'papers',
  studyTab: 'overview',
  reciteDomain: 'politics',
  reciteDirectory: false,
  reciteItem: '',
  recordGid: '',
  essayPaperGid: '',
  numericRecordId: 0,
  position: 0,
})

function paramNumber(value: string | null): number {
  const n = Number(value)
  return Number.isInteger(n) && n > 0 ? n : 0
}

export function readLearningRoute(search = window.location.search): void {
  contrastRecommendation.value=undefined
  const params = new URLSearchParams(search)
  const view = params.get('view')
  const tab = params.get('tab')
  const studyTab = params.get('st')
  const subject = params.get('subject')
  learningRoute.tab = ['papers', 'records', 'wrong', 'favorites', 'mastered'].includes(tab ?? '')
    ? tab as LearningTab
    : 'papers'
  learningRoute.studyTab = resolveStudyTab(studyTab)
  learningRoute.reciteDomain = ['words', 'politics', 'common'].includes(subject ?? '')
    ? subject as ReciteDomain
    : 'politics'
  learningRoute.reciteDirectory = view === 'recite' && subject === 'directory'
  learningRoute.reciteItem = params.get('item') ?? ''
  learningRoute.recordGid = params.get('record') ?? params.get('gid') ?? ''
  learningRoute.essayPaperGid = view==='essay' ? params.get('paper') ?? '' : ''
  learningRoute.numericRecordId = paramNumber(params.get('recordId'))
  learningRoute.position = Math.max(0, paramNumber(params.get('q')) - 1)
  if (view === 'report' || (!view && (learningRoute.recordGid || learningRoute.numericRecordId))) {
    learningRoute.view = 'report'
    learningRoute.tab = 'records'
  } else if (view === 'exam' || params.get('exam') === '1') {
    learningRoute.view = 'exam'
  } else if (view === 'study') {
    learningRoute.view = 'study'
  } else if (view === 'training') {
    learningRoute.view = 'training'
  } else if (view === 'recite') {
    learningRoute.view = 'recite'
  } else if (view === 'essay') {
    learningRoute.view = 'essay'
  } else if (view === 'contrast') {
    learningRoute.view = 'contrast'
  } else if (view === 'calc') {
    learningRoute.view = 'calc'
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
  } else if (learningRoute.view === 'study') {
    params.set('view', 'study')
    if (learningRoute.studyTab !== 'overview') params.set('st', learningRoute.studyTab)
  } else if (learningRoute.view === 'training') {
    params.set('view', 'training')
  } else if (learningRoute.view === 'recite') {
    params.set('view', 'recite')
    params.set('subject', learningRoute.reciteDirectory?'directory':learningRoute.reciteDomain)
    if (learningRoute.reciteItem) params.set('item', learningRoute.reciteItem)
  } else if (learningRoute.view === 'essay') {
    params.set('view','essay')
    if(learningRoute.recordGid)params.set('record',learningRoute.recordGid)
    if(learningRoute.essayPaperGid)params.set('paper',learningRoute.essayPaperGid)
  } else if (learningRoute.view === 'contrast') {
    params.set('view','contrast')
  } else if (learningRoute.view === 'calc') {
    params.set('view', 'calc')
  } else if (learningRoute.view === 'library') {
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

export function openLearningLibrary(tab: LearningTab = 'records'): void {
  learningRoute.view = 'library'
  learningRoute.tab = tab
  learningRoute.recordGid = ''
  learningRoute.numericRecordId = 0
  writeLearningRoute()
}

export function openLearningStudy(tab: StudyTab = 'overview', replace = false): void {
  learningRoute.view = 'study'
  learningRoute.studyTab = resolveStudyTab(tab)
  learningRoute.recordGid = ''
  learningRoute.numericRecordId = 0
  writeLearningRoute(replace)
}

export function openTrainingList(replace = false): void {
  learningRoute.view = 'training'
  learningRoute.reciteItem = ''
  learningRoute.recordGid = ''
  learningRoute.numericRecordId = 0
  writeLearningRoute(replace)
}

export function openLearningRecite(
  domain: ReciteDomain = 'politics',
  item = '',
  replace = false,
): void {
  learningRoute.view = 'recite'
  learningRoute.reciteDomain = domain
  learningRoute.reciteDirectory = false
  learningRoute.reciteItem = item
  learningRoute.recordGid = ''
  learningRoute.numericRecordId = 0
  writeLearningRoute(replace)
}

export const contrastRecommendation=shallowRef<ContrastRecommendation>()
export function openLearningContrast(recommendation?:Recommendation){
  contrastRecommendation.value=recommendation?.groupGid&&recommendation.source&&Number.isSafeInteger(recommendation.contentRev)&&recommendation.contentHash&&
    Number.isSafeInteger(recommendation.quantity)&&recommendation.quantity!>0&&recommendation.contrastMode==='self-assessment'
    ? {groupGid:recommendation.groupGid,source:recommendation.source,contentRev:recommendation.contentRev!,contentHash:recommendation.contentHash,
      quantity:recommendation.quantity!,contrastMode:recommendation.contrastMode}
    : undefined
  learningRoute.view='contrast';learningRoute.recordGid='';learningRoute.numericRecordId=0;writeLearningRoute()
}
let planCalcQuantity=0
/** 仅当前页面的推荐量，不写业务存储；实际题型由学习者选择。 */
export function openPlanCalc(quantity:number):void{
  planCalcQuantity=Math.min(100,Math.max(1,Math.trunc(quantity)||1))
  openLearningCalc()
}
export function takePlanCalcQuantity():number{const q=planCalcQuantity;planCalcQuantity=0;return q}
/** 基础计算练习：不依赖题库，切视图时清掉记录定位。 */
export function openLearningCalc(replace = false): void {
  learningRoute.view = 'calc'
  learningRoute.recordGid = ''
  learningRoute.numericRecordId = 0
  writeLearningRoute(replace)
}

/** New single server-driven recitation directory; old subject deep links remain compatible. */
export function openLearningReciteDirectory(replace=false, workspaceId=''):void {
  learningRoute.view='recite'
  learningRoute.reciteDirectory=true
  learningRoute.reciteItem=workspaceId
  learningRoute.recordGid=''
  learningRoute.numericRecordId=0
  writeLearningRoute(replace)
}

export function openLearningEssay(recordGid='',replace=false,paperGid=''):void {
  learningRoute.view='essay'
  learningRoute.essayPaperGid=paperGid
  learningRoute.recordGid=recordGid
  learningRoute.numericRecordId=0
  writeLearningRoute(replace)
}
