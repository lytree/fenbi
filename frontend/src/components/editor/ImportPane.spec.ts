import { describe, expect, it, vi } from 'vitest'
import {
  applyDuplicateMatches, applyExistingStemMatches, applyImportIssues, canCommitImport,
  commitQuestions, draftQuestions, normalizeImportType, pendingDuplicateChoices, summarizeIssues,
} from './ImportPane'
import { ServerRequestError, request } from '../../shared/api/server-api'
import type { ImportCandidateDto, ImportCommitResultDto } from '../../shared/api/server-api'

const candidate: ImportCandidateDto = {
  questionCount: 2,
  questions: [
    {
      tempId: 't1', type: '单选题', stem: '第一题', score: '5',
      options: [{ key: 'A', text: '甲' }, { key: 'B', text: '乙' }], answer: 'A',
    },
    { tempId: 't2', type: '简答', stem: '第二题', answer: '要点' },
  ],
}

function questions() {
  return draftQuestions(candidate, 0)
}

describe('Server 导入候选映射', () => {
  it('将候选数组映射成可编辑草稿，保留 tempId、选项和字符串分值', () => {
    const rows = questions()
    expect(rows).toHaveLength(2)
    expect(rows[0]).toMatchObject({
      tempId: '0:t1', position: 0, selected: true, type: 'single', score: '5', answer: 'A',
    })
    expect(rows[0].options).toEqual([{ key: 'A', text: '甲' }, { key: 'B', text: '乙' }])
    expect(normalizeImportType('truefalse')).toBe('judge')
  })

  it('按 tempId 绑定解析问题，t0 文件级问题不挂到题目', () => {
    const rows = questions()
    applyImportIssues(rows, [
      { tempId: 't1', level: 'error', field: 'answer', message: '答案超出选项' },
      { tempId: 't0', level: 'error', message: '表头无法识别' },
    ])
    expect(rows[0].issues).toHaveLength(1)
    expect(rows[1].issues).toHaveLength(0)
  })
})

describe('导入重复策略与提交载荷', () => {
  it('ask 时每道重复题都必须显式选择，选择后携带 duplicateOf/baseRev/action', () => {
    const rows = questions()
    applyDuplicateMatches(rows, [
      { tempId: 't1', duplicateOf: 'q1', baseRev: 4, position: 2 },
    ])
    expect(pendingDuplicateChoices(rows, 'ask')).toHaveLength(1)
    expect(canCommitImport(rows, 'ask', true).ok).toBe(false)

    rows[0].action = 'overwrite'
    expect(canCommitImport(rows, 'ask', true).ok).toBe(true)
    const payload = commitQuestions(rows, 'ask', true)
    expect(payload[0]).toMatchObject({
      tempId: 't1', action: 'overwrite', duplicateOf: 'q1', baseRev: 4, selected: true,
    })
    expect(payload[0].position).toBe(-1)
    expect(payload[1].duplicateOf).toBeUndefined()
  })

  it('全局 skip/new/overwrite 映射到每个已知重复项，取消勾选固定为 skip', () => {
    for (const strategy of ['skip', 'new', 'overwrite'] as const) {
      const rows = questions()
      applyDuplicateMatches(rows, [{ tempId: 't1', duplicateOf: 'q1', baseRev: 3 }])
      const payload = commitQuestions(rows, strategy, true)
      expect(payload[0]).toMatchObject({ action: strategy, duplicateOf: 'q1' })
      if (strategy === 'overwrite') {
        expect(payload[0].baseRev).toBe(3)
      } else {
        expect(payload[0].baseRev).toBeUndefined()
      }
    }
    const rows = questions()
    rows[0].selected = false
    expect(commitQuestions(rows, 'ask', true)[0]).toMatchObject({ selected: false, action: 'skip' })
  })

  it('新卷清除旧卷重复信息，使用候选顺序而不是追加位置', () => {
    const rows = questions()
    applyDuplicateMatches(rows, [{ tempId: 't1', duplicateOf: 'q1', baseRev: 3 }])
    const payload = commitQuestions(rows, 'overwrite', false)
    expect(payload[0]).toMatchObject({ action: 'new', position: 0 })
    expect(payload[0].duplicateOf).toBeUndefined()
    expect(payload[0].baseRev).toBeUndefined()
  })

  it('未知重复省略 action，让后端按全局策略自动检测；空白题干匹配目标卷并刷新 rev', () => {
    const rows = questions()
    expect(commitQuestions(rows, 'ask', true)[0].action).toBeUndefined()
    applyExistingStemMatches(rows, [{ gid: 'q9', rev: 7, position: 4, stem: '第 一 题' }])
    expect(rows[0]).toMatchObject({ duplicateOf: 'q9', baseRev: 7, duplicatePosition: 4 })
    rows[0].action = 'overwrite'
    const payload = commitQuestions(rows, 'ask', true)[0]
    expect(payload).toMatchObject({ action: 'overwrite', duplicateOf: 'q9', baseRev: 7 })
  })

  it('阻止空选择、非法分值和缺题干/材料', () => {
    const rows = questions()
    rows.forEach((q) => { q.selected = false })
    expect(canCommitImport(rows, 'new', false).reason).toContain('至少选择')
    rows[0].selected = true
    rows[0].score = '-1'
    expect(canCommitImport(rows, 'new', false).reason).toContain('分值')
    rows[0].score = '2'
    rows[0].stem = ' '
    rows[0].material = ''
    expect(canCommitImport(rows, 'new', false).reason).toContain('题干')

    rows[0].stem = '第一题'
    rows[0].choiceRequired = true
    rows[0].action = 'overwrite'
    expect(canCommitImport(rows, 'ask', true).ok).toBe(false)
    expect(canCommitImport(rows, 'skip', true).ok).toBe(true)
  })
})

describe('导入错误汇总', () => {
  it('统计新建/更新/跳过/失败，并把结果问题定位到题号和字段', () => {
    const rows = questions()
    const results: ImportCommitResultDto[] = [
      { tempId: 't1', action: 'created' },
      { tempId: 't2', action: 'invalid', issues: [
        { field: 'answer', severity: 'error', message: '答案引用了不存在的选项' },
        { field: 'analysis', severity: 'warning', message: '缺少解析' },
      ] },
      { tempId: 't1', action: 'skipped' },
    ]
    const view = summarizeIssues(results, rows)
    expect(view).toMatchObject({ created: 1, updated: 0, skipped: 1, invalid: 1, needsChoice: 0 })
    expect(view.issues).toHaveLength(2)
    expect(view.issues[0]).toMatchObject({ number: 1, field: '答案', severity: 'error' })
    expect(view.issues[1]).toMatchObject({ field: '解析', severity: 'warning' })
  })

  it('没有 results 时才回退到解析批次问题，避免重复展示', () => {
    const rows = questions()
    applyImportIssues(rows, [{ tempId: 't1', level: 'warn', message: '缺答案' }])
    const fallback = summarizeIssues([], rows, [{ tempId: 't1', level: 'warn', message: '缺答案' }])
    expect(fallback.issues).toHaveLength(1)
    const withResults = summarizeIssues(
      [{ tempId: 't1', action: 'created', issues: [] }],
      rows,
      [{ tempId: 't1', level: 'warn', message: '缺答案' }],
    )
    expect(withResults.issues).toHaveLength(0)
  })

  it('request 保留 400/409 的 error.details.results 供向导逐题展示', async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response(JSON.stringify({
      error: {
        code: 'IMPORT_COMMIT_INVALID',
        message: '请先修正错误',
        details: { results: [{ tempId: 't1', action: 'invalid' }] },
      },
    }), { status: 400, headers: { 'content-type': 'application/json' } }))
    vi.stubGlobal('fetch', fetchMock)
    try {
      await expect(request({ baseUrl: 'http://server', identifier: '', token: 't', expiresAt: 0 }, '/v1/imports/x/commit'))
        .rejects.toMatchObject({
          name: 'ServerRequestError', status: 400, code: 'IMPORT_COMMIT_INVALID',
          details: { results: [{ tempId: 't1', action: 'invalid' }] },
        } satisfies Partial<ServerRequestError>)
    } finally {
      vi.unstubAllGlobals()
    }
  })
})

it('preserves the cloze marker when the server candidate becomes a commit', () => {
  const drafts = draftQuestions({ questions: [{ tempId: 'tcloze', type: 'fill', cloze: true, stem: '完形' }] })
  expect(drafts[0]).toMatchObject({ type: 'fill', cloze: true })
  expect(commitQuestions(drafts, 'new', false)[0]).toMatchObject({ type: 'fill', cloze: true })
})