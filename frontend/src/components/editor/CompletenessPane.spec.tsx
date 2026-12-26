import { beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import CompletenessPane, {
  filterCompletenessItems, filterCount, questionSavePayload, validateScore,
} from './CompletenessPane'
import { saveServerSession, type ServerPaper, type ServerQuestion } from '../../shared/api/server-api'
import type { CompletenessItem, PaperCompleteness } from '../../shared/api/server-api'

const session = { baseUrl: 'http://server.test', identifier: 'admin', token: 'token', expiresAt: Date.now() + 60_000 }

function item(overrides: Partial<CompletenessItem> = {}): CompletenessItem {
  return {
    questionGid: 'q1', position: 0, type: 'single', contentComplete: true,
    answerReady: true, autoGradable: true, analysisMissing: false, rubricMissing: false,
    scoreValid: true, issues: [], ...overrides,
  }
}

const report: PaperCompleteness = {
  paperGid: 'p1', total: 4, contentComplete: 3, answerReady: 3, autoGradable: 2,
  analysisMissing: 2, rubricMissing: 1, errors: 1, warnings: 3,
  items: [
    item(),
    item({ questionGid: 'q2', position: 1, answerReady: false, contentComplete: false,
      issues: [{ field: 'answer', severity: 'warning', message: '缺少标准答案' }] }),
    item({ questionGid: 'q3', position: 2, analysisMissing: true, answerReady: false,
      issues: [{ field: 'analysis', severity: 'warning', message: '缺少解析' }] }),
    item({ questionGid: 'q4', position: 3, rubricMissing: true, type: 'subjective',
      issues: [{ field: 'keywords', severity: 'warning', message: '缺少评分要点' }] }),
  ],
}

function question(overrides: Partial<ServerQuestion> = {}): ServerQuestion {
  return {
    gid: 'q2', paperGid: 'p1', position: 1, type: 'single', stem: '题干', material: '材料',
    options: [{ key: 'A', text: '甲' }, { key: 'B', text: '乙' }], answer: '', analysis: '',
    knowledge: '知识点', difficulty: 2, region: '华东', subject: '判断', source: '真题', year: '2026',
    score: 3, keywords: '', optionLayout: 'horizontal', responseJson: { type: 'choice' },
    gradingJson: null, disabled: false, rev: 7, ...overrides,
  }
}

const paper: ServerPaper = {
  gid: 'p1', setGid: 's1', name: '2026 模拟卷', profile: 'GENERAL', durationMin: 120,
  totalScore: 100, rev: 4, questionCount: 1, missingAnswers: 1, description: '',
  questions: [question()],
}

function jsonResponse(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status, headers: { 'content-type': 'application/json' },
  })
}

describe('完整度筛选与保存模型', () => {
  it('按缺答案、缺解析、缺评分要点和结构错误筛选并计数', () => {
    expect(filterCompletenessItems(report.items, 'all')).toHaveLength(4)
    expect(filterCompletenessItems(report.items, 'answer').map((i) => i.questionGid)).toEqual(['q2', 'q3'])
    expect(filterCompletenessItems(report.items, 'analysis').map((i) => i.questionGid)).toEqual(['q3'])
    expect(filterCompletenessItems(report.items, 'rubric').map((i) => i.questionGid)).toEqual(['q4'])
    expect(filterCompletenessItems(report.items, 'errors')).toEqual([])
    expect(filterCount(report, 'answer')).toBe(2)
    expect(filterCount(report, 'analysis')).toBe(2)
    expect(filterCount(report, 'rubric')).toBe(1)

    report.items[1].issues.push({ field: 'options', severity: 'error', message: '选项不足' })
    report.items[1].contentComplete = false
    expect(filterCompletenessItems(report.items, 'errors').map((i) => i.questionGid)).toEqual(['q2'])
  })

  it('整题保存保留未编辑字段，仅替换答案/解析/评分要点/分值', () => {
    const payload = questionSavePayload(question(), {
      answer: 'A', analysis: '解析内容', keywords: '要点', score: '5.5',
    }, 'p1')
    expect(payload).toMatchObject({
      paperGid: 'p1', position: 1, type: 'single', stem: '题干', material: '材料',
      answer: 'A', analysis: '解析内容', keywords: '要点', score: 5.5,
      knowledge: '知识点', difficulty: 2, region: '华东', source: '真题', year: '2026',
      optionLayout: 'horizontal', responseJson: { type: 'choice' }, disabled: false,
    })
    expect(payload.options).toEqual([{ key: 'A', text: '甲' }, { key: 'B', text: '乙' }])
    const legacy = question({ options: [{ k: 'A', t: '旧字段' }] })
    expect(questionSavePayload(legacy, {
      answer: 'A', analysis: '解析内容', keywords: '要点', score: '5.5',
    }, 'p1').options).toEqual([{ key: 'A', text: '旧字段' }])
  })

  it('校验分值，拒绝空值、非数字、负数和超过 10000', () => {
    expect(validateScore('0')).toBe('')
    expect(validateScore('10000')).toBe('')
    expect(validateScore('')).toContain('请填写')
    expect(validateScore('-1')).toContain('0–10000')
    expect(validateScore('10001')).toContain('0–10000')
    expect(validateScore('abc')).toContain('数字')
  })
})

describe('CompletenessPane 交互', () => {
  beforeEach(() => {
    localStorage.clear()
    saveServerSession(session)
    vi.restoreAllMocks()
  })

  it('载入清单并发出 locate(questionGid)，不依赖 store', async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input)
      if (url.endsWith('/completeness')) return jsonResponse(report)
      if (url.endsWith('/v1/editor/papers/p1')) return jsonResponse(paper)
      if (url.endsWith('/v1/editor/libraries')) return jsonResponse({ libraries: [] })
      throw new Error(`unexpected ${url}`)
    })
    vi.stubGlobal('fetch', fetchMock)
    const wrapper = mount(CompletenessPane, { props: { paperGid: 'p1' } })
    await flushPromises()

    expect(wrapper.text()).toContain('2026 模拟卷')
    expect(wrapper.text()).toContain('共 4 题')
    await wrapper.get('[data-action="locate-q2"]').trigger('click')
    expect(wrapper.emitted('locate')?.[0]).toEqual(['q2'])
    vi.unstubAllGlobals()
  })

  it('编辑并 PUT 正确的 baseRev/payload，成功后刷新；409 不覆盖且提示', async () => {
    let conflict = false
    let paperLoads = 0
    const freshPaper: ServerPaper = {
      ...paper,
      questions: [{ ...question(), rev: 8, answer: 'A' }],
    }
    const putBodies: { baseRev: number; payload: Record<string, unknown> }[] = []
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)
      const method = init?.method ?? 'GET'
      if (method === 'PUT' && url.endsWith('/v1/questions/q2')) {
        putBodies.push(JSON.parse(String(init?.body)))
        if (!conflict) {
          conflict = true
          return jsonResponse({ error: { code: 'REVISION_CONFLICT', message: '版本冲突', details: { serverRev: 8 } } }, 409)
        }
        return jsonResponse({ gid: 'q2', rev: 8 })
      }
      if (url.endsWith('/completeness')) return jsonResponse(report)
      if (url.endsWith('/v1/editor/papers/p1')) {
        paperLoads += 1
        return jsonResponse(paperLoads > 1 ? freshPaper : paper)
      }
      if (url.endsWith('/v1/editor/libraries')) return jsonResponse({ libraries: [] })
      throw new Error(`unexpected ${method} ${url}`)
    })
    vi.stubGlobal('fetch', fetchMock)
    const wrapper = mount(CompletenessPane, { props: { paperGid: 'p1' } })
    await flushPromises()

    await wrapper.get('[data-filter="answer"]').trigger('click')
    await flushPromises()
    await wrapper.get('[data-action="edit-q2"]').trigger('click')
    await wrapper.get('[data-field="answer"]').setValue('B')
    await wrapper.get('[data-field="analysis"]').setValue('新增解析')
    await wrapper.get('[data-field="keywords"]').setValue('评分点')
    await wrapper.get('[data-field="score"]').setValue('4')
    await wrapper.get('[data-action="save-q2"]').trigger('click')
    await flushPromises()

    expect(putBodies).toHaveLength(1)
    expect(putBodies[0].baseRev).toBe(7)
    expect(putBodies[0].payload).toMatchObject({
      answer: 'B', analysis: '新增解析', keywords: '评分点', score: 4,
      stem: '题干', responseJson: { type: 'choice' },
    })
    expect(wrapper.text()).toContain('已被其他人修改')

    await wrapper.get('[data-action="refresh-conflict"]').trigger('click')
    await flushPromises()
    expect(paperLoads).toBe(2)
    expect(putBodies).toHaveLength(1)

    await wrapper.get('[data-action="edit-q2"]').trigger('click')
    await wrapper.get('[data-field="answer"]').setValue('A')
    await wrapper.get('[data-action="save-q2"]').trigger('click')
    await flushPromises()
    expect(putBodies).toHaveLength(2)
    expect(putBodies[1].baseRev).toBe(8)
    expect(wrapper.text()).toContain('完整度已刷新')
    vi.unstubAllGlobals()
  })
})
