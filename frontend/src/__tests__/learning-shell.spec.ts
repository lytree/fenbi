import { beforeEach, describe, expect, it } from 'vitest'
import {
  learningRoute, openLearningCalc, openLearningLibrary, openLearningRecite, openLearningReport,
  openLearningStudy, readLearningRoute, writeLearningRoute, openLearningEssay,
} from '../features/learning/learning-shell'

function reset() {
  window.history.replaceState(null, '', '/client/')
  Object.assign(learningRoute, {
    view: 'library', tab: 'papers', studyTab: 'overview', reciteDomain: 'politics',
    reciteItem: '', recordGid: '', numericRecordId: 0, position: 0,
  })
}

describe('学习端路由', () => {
  beforeEach(reset)

  it('严格计时从题卷行进入，刷新保留准确卷标识且普通列表不带该参数',()=>{
    openLearningEssay('',false,'paper-2')
    expect(window.location.search).toBe('?view=essay&paper=paper-2')
    readLearningRoute(window.location.search)
    expect(learningRoute.essayPaperGid).toBe('paper-2')
    openLearningEssay('attempt-1',false,learningRoute.essayPaperGid)
    expect(window.location.search).toBe('?view=essay&record=attempt-1&paper=paper-2')
    openLearningLibrary('papers')
    expect(window.location.search).toBe('?tab=papers')
    readLearningRoute('?view=essay')
    expect(learningRoute.essayPaperGid).toBe('')
  })
  it('解析学习中心与背诵深链', () => {
    readLearningRoute('?view=study&st=review')
    expect(learningRoute.view).toBe('study')
    expect(learningRoute.studyTab).toBe('overview')
    openLearningStudy('review')
    expect(window.location.search).toBe('?view=study')

    readLearningRoute('?view=recite&subject=words&item=words%3A12')
    expect(learningRoute.view).toBe('recite')
    expect(learningRoute.reciteDomain).toBe('words')
    expect(learningRoute.reciteItem).toBe('words:12')
  })

  it('保留旧 tab 深链与报告定位', () => {
    readLearningRoute('?tab=wrong')
    expect(learningRoute.view).toBe('library')
    expect(learningRoute.tab).toBe('wrong')

    readLearningRoute('?view=report&record=web-1&q=3')
    expect(learningRoute.view).toBe('report')
    expect(learningRoute.tab).toBe('records')
    expect(learningRoute.recordGid).toBe('web-1')
    expect(learningRoute.position).toBe(2)
  })

  it('非法 study / subject 回退到安全默认值', () => {
    readLearningRoute('?view=study&st=nope')
    expect(learningRoute.studyTab).toBe('overview')
    readLearningRoute('?view=recite&subject=unknown&item=x')
    expect(learningRoute.reciteDomain).toBe('politics')
  })

  it('写入 URL 时只保留当前视图需要的参数', () => {
    openLearningStudy('records')
    expect(window.location.search).toBe('?view=study&st=records')

    openLearningRecite('words', 'words:9')
    expect(window.location.search).toContain('view=recite')
    expect(window.location.search).toContain('subject=words')
    expect(window.location.search).toContain('item=words%3A9')

    openLearningLibrary('favorites')
    expect(window.location.search).toBe('?tab=favorites')
    expect(learningRoute.recordGid).toBe('')
  })

  it('打开报告会清空背诵定位并写入记录参数', () => {
    learningRoute.reciteItem = 'words:9'
    openLearningReport('web-2', 3, 7)
    expect(learningRoute.view).toBe('report')
    expect(window.location.search).toContain('view=report')
    expect(window.location.search).toContain('record=web-2')
    expect(window.location.search).toContain('recordId=7')
    expect(window.location.search).toContain('q=4')
  })

  it('基础计算视图可深链且只写 view=calc', () => {
    readLearningRoute('?view=calc&record=web-9')
    expect(learningRoute.view).toBe('calc')
    readLearningRoute('?view=calc')
    expect(learningRoute.view).toBe('calc')

    learningRoute.reciteItem = 'words:9'
    learningRoute.recordGid = 'web-9'
    openLearningCalc()
    expect(window.location.search).toBe('?view=calc')
    expect(learningRoute.recordGid).toBe('')
    expect(learningRoute.numericRecordId).toBe(0)
  })

  it('study 默认概览不写 st 参数', () => {
    openLearningStudy('overview')
    expect(window.location.search).toBe('?view=study')
    learningRoute.studyTab = 'overview'
    learningRoute.view = 'study'
    writeLearningRoute(true)
    expect(window.location.search).toBe('?view=study')
  })
})

it('默认首页展示试卷目录，练习链接刷新时仍停留在练习',()=>{
 reset()
 readLearningRoute('')
 expect(learningRoute.view).toBe('library')
 expect(learningRoute.tab).toBe('papers')
 openLearningLibrary('papers')
 expect(window.location.search).toBe('?tab=papers')
 readLearningRoute(window.location.search)
 expect(learningRoute.view).toBe('library')
 expect(learningRoute.tab).toBe('papers')
})
