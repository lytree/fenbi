import { beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import CompletenessPane from '../components/editor/CompletenessPane'

const api = vi.hoisted(() => ({
  libraries: vi.fn(),
  sets: vi.fn(),
  papers: vi.fn(),
  completeness: vi.fn(),
  paper: vi.fn(),
  save: vi.fn(),
  batch: vi.fn(), history: vi.fn(), undo: vi.fn(), preview: vi.fn(),
}))

vi.mock('../shared/api/server-api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../shared/api/server-api')>()
  return {
    ...actual,
    loadServerSession: () => ({ baseUrl: 'http://localhost', token: 't', identifier: 'editor' }),
    serverLibraries: api.libraries,
    serverSets: api.sets,
    serverPapers: api.papers,
    serverPaperCompleteness: api.completeness,
    serverPaper: api.paper,
    serverSaveQuestion: api.save,
    serverBatchQuestions: api.batch, serverQuestionBatchHistory: api.history, serverUndoQuestionBatch: api.undo, serverPreviewQuestionBatch: api.preview,
  }
})

const questions = [
  {
    gid: 'q1', position: 0, type: 'single', stem: '第一题', material: '', options: [], answer: 'A',
    analysis: '', knowledge: '', difficulty: 0, subject: '', score: 5, keywords: '',
    responseJson: null, gradingJson: null, disabled: false, rev: 2,
  },
  {
    gid: 'q2', position: 1, type: 'subjective', stem: '第二题', material: '', options: [], answer: '要点',
    analysis: '解析', knowledge: '', difficulty: 0, subject: '', score: 5, keywords: '要点',
    responseJson: null, gradingJson: null, disabled: false, rev: 3,
  },
]

const report = {
  paperGid: 'p1', total: 2, contentComplete: 2, answerReady: 2, autoGradable: 1,
  analysisMissing: 1, rubricMissing: 0, errors: 0, warnings: 1,
  items: [
    { questionGid: 'q1', position: 0, type: 'single', contentComplete: true, answerReady: true, autoGradable: true, analysisMissing: true, rubricMissing: false, scoreValid: true, issues: [] },
    { questionGid: 'q2', position: 1, type: 'subjective', contentComplete: true, answerReady: true, autoGradable: false, analysisMissing: false, rubricMissing: false, scoreValid: true, issues: [] },
  ],
}

describe('CompletenessPane 批量分值', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    api.libraries.mockResolvedValue([])
    api.sets.mockResolvedValue([])
    api.papers.mockResolvedValue([])
    api.completeness.mockResolvedValue(report)
    api.paper.mockResolvedValue({ gid: 'p1', name: '试卷', questions, rev: 1 })
    api.history.mockResolvedValue({ batches: [] });
    api.preview.mockResolvedValue({ paperGid: 'p1', batchId: null, skipped: [], totalScore: 9, updated: [{gid:'q1', rev:2, updatedAt:0},{gid:'q2',rev:3,updatedAt:0}] })
    api.batch.mockResolvedValue({ paperGid: 'p1', batchId: 'b1', skipped: [], totalScore: 9, updated: [{ gid: 'q1', rev: 3, updatedAt: 1 }, { gid: 'q2', rev: 4, updatedAt: 1 }] })
  })

  it('全选当前筛选后携带每题 rev 批量设置分值，成功刷新完整度', async () => {
    const wrapper = mount(CompletenessPane, { props: { paperGid: 'p1' } })
    await flushPromises()

    const selectAll = wrapper.get('input[aria-label="全选当前筛选题目"]')
    await selectAll.setValue(true)
    expect(wrapper.text()).toContain('已选 2 题')
    const score = wrapper.get('.completeness-batch input[type="number"]')
    await score.setValue('4.5')
    await wrapper.get('[data-action="preview-batch"]').trigger('click')
    await flushPromises()
    expect(wrapper.text()).toContain('预计总分')
    await wrapper.get('[data-action="apply-batch"]').trigger('click')
    await flushPromises()

    expect(api.batch).toHaveBeenCalledWith(expect.anything(), 'p1', {
      action: 'set_score',
      score: 4.5,
      questions: [{ gid: 'q1', baseRev: 2 }, { gid: 'q2', baseRev: 3 }],
    })
    expect(api.completeness).toHaveBeenCalledTimes(2)
    expect(wrapper.text()).toContain('已批量更新 2 题')
  })
  it('主动覆盖仅本批，后续自动恢复并通过历史撤销', async () => {
    api.history.mockResolvedValue({ batches: [{ batchId: 'b1', action: 'set_score', valueText: '10', createdAt: 1, undoneAt: 0 }] })
    api.undo.mockResolvedValue({ paperGid: 'p1', batchId: 'b1', skipped: ['q2'], totalScore: 10, updated: [{ gid: 'q1', rev: 4, updatedAt: 2 }] })
    const wrapper = mount(CompletenessPane, { props: { paperGid: 'p1' } })
    await flushPromises()
    await wrapper.get('input[aria-label="全选当前筛选题目"]').setValue(true)
    const force = wrapper.get('input[aria-label="本次主动覆盖单题设置"]')
    await force.setValue(true)
    await wrapper.get('[data-action="preview-batch"]').trigger('click')
    await flushPromises()
    expect(wrapper.text()).toContain('预计总分')
    await wrapper.get('[data-action="apply-batch"]').trigger('click')
    await flushPromises()
    expect(api.batch.mock.calls.at(-1)?.[2].overrideManual).toBe(true)
    expect((wrapper.get('input[aria-label="本次主动覆盖单题设置"]').element as HTMLInputElement).checked).toBe(false)
    await wrapper.get('[data-action="undo-batch"]').trigger('click')
    await flushPromises()
    expect(api.undo).toHaveBeenCalledWith(expect.anything(), 'p1', 'b1')
    expect(wrapper.text()).toContain('保留后来修改 1 题')
    wrapper.unmount()
  })
  it('服务端保护标记可见，正在编辑的草稿阻止批量与撤销，取消后需重新预览', async () => {
    api.completeness.mockResolvedValue({...report, items: report.items.map((item,i)=>({...item,scoreManual:i===1,typeManual:i===0}))})
    api.history.mockResolvedValue({ batches: [{ batchId:'b1',action:'set_score',valueText:'10',createdAt:1,undoneAt:0 }] })
    const wrapper = mount(CompletenessPane, { props: { paperGid: 'p1' } })
    await flushPromises()
    expect(wrapper.get('[data-completeness-item="q1"]').text()).toContain('题型单独设置')
    expect(wrapper.get('[data-completeness-item="q2"]').text()).toContain('分值单独设置')
    await wrapper.get('input[aria-label="全选当前筛选题目"]').setValue(true)
    await wrapper.get('[data-action="preview-batch"]').trigger('click')
    await flushPromises()
    await wrapper.get('[data-action="edit-q1"]').trigger('click')
    expect(wrapper.get('[data-action="preview-batch"]').attributes('disabled')).toBeDefined()
    expect(wrapper.get('[data-action="apply-batch"]').attributes('disabled')).toBeDefined()
    expect(wrapper.get('[data-action="undo-batch"]').attributes('disabled')).toBeDefined()
    expect(wrapper.text()).toContain('请先保存或取消正在编辑的单题')
    await wrapper.get('[data-action="edit-q1"]').trigger('click')
    expect(wrapper.get('[data-action="apply-batch"]').attributes('disabled')).toBeDefined()
    await wrapper.get('[data-action="preview-batch"]').trigger('click')
    await flushPromises()
    expect(api.preview).toHaveBeenCalledTimes(2)
    expect(api.batch).not.toHaveBeenCalled()
    expect(api.undo).not.toHaveBeenCalled()
    wrapper.unmount()
  })

  it('旧服务缺保护能力时禁用批量修改', async () => {
    api.history.mockRejectedValue(new Error('404'))
    const wrapper = mount(CompletenessPane, { props: { paperGid: 'p1' } })
    await flushPromises()
    await wrapper.get('input[aria-label="全选当前筛选题目"]').setValue(true)
    expect(wrapper.get('[data-action="apply-batch"]').attributes('disabled')).toBeDefined()
    expect(wrapper.text()).toContain('批量操作已停用')
    wrapper.unmount()
  })
})
