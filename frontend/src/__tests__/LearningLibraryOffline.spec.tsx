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
  state: { sets: [{ id: 1, title: '甲',paperCount:2,questionCount:1 }, { id: 2, title: '乙',parentId:1,paperCount:1,questionCount:1 }], paper: { id: 1, name: '测试卷', sheets: mocks.sheets } },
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

  it('单卷下载只入队该卷，并带上本地卷 id 与版本', async () => {
    const wrapper = mountLibrary()
    await flushPromises()

    const button = wrapper.findAll('button').find((b) => b.text() === '离线下载')!
    await button.trigger('click')
    await flushPromises()

    expect(mocks.enqueuePaperDownload).toHaveBeenCalledWith('pg-1', expect.objectContaining({
      setId: 7,
      title: '行测卷',
    }))
    expect(wrapper.text()).toContain('已加入「行测卷」的离线下载队列')
    wrapper.unmount()
  })

  it('分组下载覆盖组内所有服务端试卷，而不是只下当前卷', async () => {
    const wrapper = mountLibrary()
    await flushPromises()

    await wrapper.findAll('button').find((b) => b.text() === '下载本组')!.trigger('click')
    await flushPromises()

    const [papers, opts] = mocks.enqueueGroupDownload.mock.calls[0]
    expect(papers.map((paper: { gid: string }) => paper.gid)).toEqual(['pg-1', 'pg-2'])
    expect(opts).toMatchObject({ setId: 7, setTitle: '测试卷' })
    expect(wrapper.text()).toContain('已加入 2 份试卷的下载队列')
    wrapper.unmount()
  })

  it('已下载的卷显示版本号；远端内容版本更高时提示更新', async () => {
    mocks.installedPackages.mockResolvedValue([{
      id: 'owner::paper::pg-1', owner: 'owner', scope: 'paper', gid: 'pg-1', title: '行测卷',
      manifest: { schemaVersion: 1, contractVersion: 1, owner: 'owner', scope: 'paper', gid: 'pg-1', contentRev: 1, resources: [], installedAt: 1 },
      status: 'downloaded', progress: { loaded: 1, total: 1 }, attempts: 1, createdAt: 1, updatedAt: 1,
    }])
    const wrapper = mountLibrary()
    await flushPromises()

    expect(wrapper.text()).toContain('已下载 v1 · 有新版本')
    expect(wrapper.text()).toContain('更新')
    expect(wrapper.text()).toContain('删除')
    wrapper.unmount()
  })
})
