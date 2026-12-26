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
  batch: vi.fn(),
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
    serverBatchQuestions: api.batch,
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
    api.batch.mockResolvedValue({ paperGid: 'p1', updated: [{ gid: 'q1', rev: 3, updatedAt: 1 }, { gid: 'q2', rev: 4, updatedAt: 1 }] })
  })

  it('全选当前筛选后携带每题 rev 批量设置分值，成功刷新完整度', async () => {
    const wrapper = mount(CompletenessPane, { props: { paperGid: 'p1' } })
    await flushPromises()

    const selectAll = wrapper.get('input[aria-label="全选当前筛选题目"]')
    await selectAll.setValue(true)
    expect(wrapper.text()).toContain('已选 2 题')
    const score = wrapper.get('.completeness-batch input[type="number"]')
    await score.setValue('4.5')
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
})
