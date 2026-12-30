import { beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import { reactive } from 'vue'

const mocks = vi.hoisted(() => ({
  openClientSet: vi.fn(),
  enqueuePaperDownload: vi.fn(),
  enqueueGroupDownload: vi.fn(),
  installedPackages: vi.fn(),
  downloadTaskOf: vi.fn(),
  removeDownloadedPaper: vi.fn(),
  removalImpact: vi.fn(),
  retryDownload: vi.fn(),
  cancelDownload: vi.fn(),
  loadQuestionSheetsForGids: vi.fn(),
  toast: vi.fn(),
  serverMode: vi.fn(() => true),
  sheets: [
    { id: 7, name: '行测卷', serverGid: 'pg-1', contentRev: 3, questions: [] },
    { id: 8, name: '申论卷', serverGid: 'pg-2', contentRev: 1, questions: [{ disabled: false }, { disabled: true }] },
  ],
}))

vi.mock('../features/learning/learning-api', () => ({
  learningApi: { records: vi.fn().mockResolvedValue([]), record: vi.fn() },
}))
vi.mock('../shared/api/api', () => ({ serverMode: mocks.serverMode }))
vi.mock('../features/editor/paper-store', () => ({
  state: reactive({ sets: [{ id: 1, title: '甲',paperCount:2,questionCount:1 }, { id: 2, title: '乙',parentId:1,paperCount:1,questionCount:1 }], paper: { id: 1, name: '测试卷', sheets: mocks.sheets } }),
  openClientSet: mocks.openClientSet,
  loadQuestionSheetsForGids: mocks.loadQuestionSheetsForGids,
  toast: mocks.toast,
}))
vi.mock('../features/learning/offline-content', () => ({
  offlineDownloads: reactive({ tasks: [], running: false }),
  enqueuePaperDownload: mocks.enqueuePaperDownload,
  enqueueGroupDownload: mocks.enqueueGroupDownload,
  installedPackages: mocks.installedPackages,
  downloadTaskOf: mocks.downloadTaskOf,
  removeDownloadedPaper: mocks.removeDownloadedPaper,
  removalImpact: mocks.removalImpact,
  retryDownload: mocks.retryDownload,
  cancelDownload: mocks.cancelDownload,
}))

import LearningLibrary from '../components/learning/LearningLibrary'
import { state } from '../features/editor/paper-store'

if(!HTMLDialogElement.prototype.showModal){HTMLDialogElement.prototype.showModal=function(){this.open=true};HTMLDialogElement.prototype.close=function(){this.open=false}}
const mountLibrary = () => mount(LearningLibrary, {
  props: { initialTab: 'papers', onOpenRecord: vi.fn(), onStart: vi.fn() },
})

describe('LearningLibrary 离线试卷下载', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.installedPackages.mockResolvedValue([])
    mocks.downloadTaskOf.mockReturnValue(undefined)
    mocks.enqueuePaperDownload.mockResolvedValue([])
    mocks.enqueueGroupDownload.mockResolvedValue([])
  })
  it('只为已发布申论卷显示行内严格计时，普通卷按钮保持可用',async()=>{
    const onOpenEssay=vi.fn()
    const wrapper=mount(LearningLibrary,{props:{initialTab:'papers',onOpenRecord:vi.fn(),onStart:vi.fn(),essayPaperGids:new Set(['pg-2']),onOpenEssay}})
    await flushPromises()
    const row=wrapper.findAll('.ll-paper-card').find(r=>r.text().includes('申论卷'))!
    expect(row).toBeDefined()
    await row.get('button[aria-label="申论训练（严格计时）"]').trigger('click')
    expect(onOpenEssay).toHaveBeenCalledWith('pg-2')
    expect(wrapper.findAll('button[aria-label="申论训练（严格计时）"]')).toHaveLength(1)
    await wrapper.setProps({essayPaperGids:new Set()})
    expect(wrapper.find('button[aria-label="申论训练（严格计时）"]').exists()).toBe(false)
    wrapper.unmount()
  })
  it('可以切换题库组', async () => {
    const wrapper = mountLibrary()
    mocks.openClientSet.mockResolvedValue(true)
    await wrapper.get('button[aria-label="选择题库组"]').trigger('click')
    const dialog=wrapper.get('dialog[aria-label="选择题库组"]')
    expect(dialog.attributes('open')).toBeDefined()
    await dialog.get('[aria-label="收起 甲"]').trigger('click')
    expect(dialog.findAll('.ll-group-pick')).toHaveLength(1)
    await dialog.get('[aria-label="搜索套卷名称"]').setValue('乙')
    expect(dialog.findAll('.ll-group-pick')).toHaveLength(2)
    await dialog.findAll('.ll-group-pick')[1].trigger('click')
    expect(mocks.openClientSet).toHaveBeenCalledWith(2)
    wrapper.unmount()
  })

  it('按卷名临时展开、按题型筛选，跨套卷在重排后仍打开指定试卷', async()=>{
    const original=state.paper
    const group=state.sets[1]
    const papers=group.papers
    group.papers=[{id:42,serverGid:'target',name:'周练',questionCount:2,subjectiveCount:1,missingAnswers:0}]
    const wrapper=mountLibrary()
    try{
      await wrapper.get('#ll-set-1').trigger('click')
      expect(wrapper.findAll('.ll-paper-card')).toHaveLength(0)
      const search=wrapper.get('[aria-label="搜索套卷或试卷"]')
      await search.setValue('周练')
      expect(wrapper.findAll('.ll-paper-card')).toHaveLength(1)
      await search.setValue('')
      expect(wrapper.findAll('.ll-paper-card')).toHaveLength(0)
      await wrapper.get('[aria-label="按试卷题型筛选"]').setValue('混合题型')
      expect(wrapper.get('.ll-paper-card').text()).toContain('周练')
      expect(mocks.openClientSet).not.toHaveBeenCalled()
      mocks.openClientSet.mockImplementationOnce(async()=>{
        state.paper={id:2,name:'乙',sheets:[{name:'另一卷',questions:[]},{id:42,serverGid:'target',name:'周练',questions:original!.sheets[1].questions}]}
        return true
      })
      await wrapper.get('[aria-label="开始练习"]').trigger('click')
      await flushPromises()
      expect(wrapper.props('onStart')).toHaveBeenCalledWith(expect.any(Array),'周练 · 练习',expect.objectContaining({paperGid:'target',sheetKey:'42'}))
    }finally{wrapper.unmount();state.paper=original;group.papers=papers}
  })

  it('第二份卷的练习和模拟考试都使用该卷的标识', async () => {
    const wrapper = mountLibrary()
    await flushPromises()
    const card = wrapper.findAll('.ll-paper-card')[1]
    for (const label of ['开始练习', '模拟考试']) {
      await card.findAll('button').find(b => b.text() === label)!.trigger('click')
    }
    expect(card.text()).not.toContain('卷面预览')
    for (const preset of ['paper_practice', 'paper_exam']) {
      expect(wrapper.props('onStart')).toHaveBeenCalledWith([{ disabled: false }], expect.any(String), {
        preset, paperGid: 'pg-2', paperName: '申论卷', sheetKey: '8',
      })
    }
    wrapper.unmount()
  })

  it('学习端不显示浏览器离线下载，也不读取本机题包', async () => {
    const wrapper = mountLibrary()
    await flushPromises()
    expect(wrapper.text()).not.toMatch(/离线下载|下载本组|已离线|已下载/)
    expect(mocks.installedPackages).not.toHaveBeenCalled()
    expect(mocks.enqueuePaperDownload).not.toHaveBeenCalled()
    expect(mocks.enqueueGroupDownload).not.toHaveBeenCalled()
    wrapper.unmount()
  })
})
