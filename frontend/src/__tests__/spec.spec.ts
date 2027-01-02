import { describe, expect, it } from 'vitest'
import {
  RESPONSE_KINDS,
  answerBlankCount,
  isLongTextKind,
  joinAnswerBlanks,
  gradingSpecIssues,
  itemsToSpec,
  patchGradingSpec,
  patchResponseSpec,
  responseSpecIssues,
  specItems,
  specObject,
  specSyntaxError,
  splitAnswerBlanks,
} from '../shared/domain/spec'

const fill = { type: 'fill' as const, answer: '甲||乙' }

describe('spec parsing', () => {
  it('accepts objects, JSON strings and blank values', () => {
    expect(specObject({ kind: 'match' })).toEqual({ kind: 'match' })
    expect(specObject('{"kind":"number"}')).toEqual({ kind: 'number' })
    expect(specObject('')).toEqual({})
    expect(specObject('[]')).toBeNull()
    expect(specObject('{oops')).toBeNull()
    expect(specSyntaxError('{oops')).toContain('JSON 格式有误')
  })

  it('patches known keys while keeping unknown fields', () => {
    const next = patchResponseSpec({ kind: 'blanks', future: { a: 1 } }, { expectedCount: 2 })
    expect(next).toEqual({ kind: 'blanks', expectedCount: 2, future: { a: 1 } })
    expect(patchResponseSpec({ kind: 'blanks' }, { expectedCount: undefined })).toEqual({ kind: 'blanks' })
  })

  it('round-trips match/order items', () => {
    const items = specItems([{ id: 'L1', text: '甲' }, '乙', { id: '', text: '' }])
    expect(items).toEqual([{ id: 'L1', text: '甲' }, { id: '乙', text: '乙' }])
    expect(itemsToSpec([{ id: ' L1 ', text: '甲' }, { id: '', text: '' }]))
      .toEqual([{ id: 'L1', text: '甲' }])
  })
})

describe('blank answers', () => {
  it('keeps alternatives within a blank and supports legacy separators', () => {
    expect(splitAnswerBlanks('甲|乙||丙')).toEqual(['甲|乙', '丙'])
    expect(joinAnswerBlanks(['甲|乙', '丙'])).toBe('甲|乙||丙')
    expect(splitAnswerBlanks('甲;乙；丙\n丁')).toEqual(['甲', '乙', '丙', '丁'])
    expect(answerBlankCount('甲|乙||丙')).toBe(2)
    expect(answerBlankCount('')).toBe(0)
  })
})

describe('response spec validation', () => {
  it('rejects illegal enums and counts', () => {
    const issues = responseSpecIssues({
      version: 2,
      kind: 'ppt',
      taskKind: 'novel',
      expectedCount: 0,
      minChars: 10,
      maxChars: 5,
      toleranceAbs: -1,
    }, fill)
    const text = issues.map((i) => i.message).join('\n')
    expect(text).toContain('version')
    expect(text).toContain('kind 非法')
    expect(text).toContain('taskKind 非法')
    expect(text).toContain('expectedCount')
    expect(text).toContain('minChars 不能大于 maxChars')
    expect(text).toContain('toleranceAbs')
  })

  it('accepts handwriting and subjective as long-text kinds (three-end union)', () => {
    for (const kind of ['longText', 'handwriting', 'subjective']) {
      const issues = responseSpecIssues({ kind }, { type: 'subjective', answer: '' })
      expect(issues.some((i) => i.message.includes('kind 非法'))).toBe(false)
      expect(isLongTextKind(kind)).toBe(true)
    }
    expect(isLongTextKind('blanks')).toBe(false)
    expect(RESPONSE_KINDS).toContain('handwriting')
    expect(RESPONSE_KINDS).toContain('subjective')
  })

  it('rejects non-boolean hardMax and accepts boolean values', () => {
    const bad = responseSpecIssues({ kind: 'longText', hardMax: 'yes' }, { type: 'subjective', answer: '' })
    expect(bad.map((i) => i.message).join('\n')).toContain('hardMax 必须是布尔值')
    const ok = responseSpecIssues({ kind: 'longText', hardMax: true }, { type: 'subjective', answer: '' })
    expect(ok.some((i) => i.message.includes('hardMax'))).toBe(false)
  })

  it('checks blankIds against expectedCount and answer blanks', () => {
    const issues = responseSpecIssues({
      kind: 'blanks', expectedCount: 3, blankIds: ['b1', 'b1'],
    }, fill).map((i) => `${i.level}:${i.message}`).join('\n')
    expect(issues).toContain('blankIds 存在重复')
    expect(issues).toContain('blankIds 数量必须与 expectedCount 一致')
    expect(issues).toContain('答案可解析为 2 空，规格声明 3 空')
  })

  it('validates order fragments and answer ids', () => {
    const q = { type: 'order' as const, answer: '["F1","F9"]' }
    const issues = responseSpecIssues({
      kind: 'order', expectedCount: 2, fragments: [{ id: 'F1', text: '一' }, { id: 'F2', text: '二' }],
    }, q).map((i) => i.message).join('\n')
    expect(issues).toContain('F9')
  })

  it('校验 countUnit / gridPaper / gridCols 并提示无意义组合', () => {
    const base = { type: 'subjective' as const, answer: '' }
    const bad = responseSpecIssues({
      kind: 'longText', countUnit: 'sentences', gridPaper: 'yes', gridCols: 50,
    }, base).map((i) => i.message).join('\n')
    expect(bad).toContain('countUnit 非法')
    expect(bad).toContain('gridPaper 必须是布尔值')
    expect(bad).toContain('gridCols 必须是 10–40 的整数')

    const wordsGrid = responseSpecIssues({ kind: 'longText', countUnit: 'words', gridPaper: true, gridCols: 25 }, base)
    expect(wordsGrid.some((i) => i.message.includes('按词计数时不显示作文格纸'))).toBe(true)
    expect(wordsGrid.some((i) => i.level === 'error')).toBe(false)

    expect(responseSpecIssues({ kind: 'longText', gridPaper: true, gridCols: 25 }, base)).toEqual([])
    const wrongKind = responseSpecIssues({ kind: 'blanks', gridPaper: true }, { type: 'fill', answer: '甲' })
    expect(wrongKind.some((i) => i.message.includes('作文格纸仅用于长文'))).toBe(true)
  })
})

describe('grading spec validation', () => {
  it('rejects duplicate rubric ids and bad scores', () => {
    const text = gradingSpecIssues({
      mode: 'rubric',
      rubric: [
        { id: 'd1', text: '观点', maxScore: 5 },
        { id: 'd1', text: '结构', maxScore: 0 },
      ],
    }).map((i) => i.message).join('\n')
    expect(text).toContain('重复 id')
    expect(text).toContain('maxScore')
  })

  it('warns when rubric mode has no rubric or rubric mode mismatch', () => {
    expect(gradingSpecIssues({ mode: 'rubric' }).some((i) => i.level === 'warn')).toBe(true)
    expect(gradingSpecIssues({ mode: 'auto', rubric: [{ id: 'd1', text: '观点', maxScore: 2 }] })
      .map((i) => i.message).join('\n')).toContain('mode 不是 rubric')
  })

  it('keeps unknown grading fields when patching', () => {
    expect(patchGradingSpec({ mode: 'auto', future: 1 }, { keywordHintsOnly: true }))
      .toEqual({ mode: 'auto', future: 1, keywordHintsOnly: true })
  })
})
