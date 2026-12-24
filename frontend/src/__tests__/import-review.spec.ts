import { describe, expect, it } from 'vitest'
import type { BackfillPlan, ParsedSheet } from '../features/editor/importx'
import {
  hasBlockingIssues, reviewBackfill, reviewQuestion, reviewQuestions, stemBlankCount,
} from '../features/editor/import-review'
import type { Question } from '../types'

let uid = 0
function q(partial: Partial<Question> = {}): Question {
  uid += 1
  return {
    _uid: uid,
    type: 'single',
    subject: '',
    material: '',
    images: '',
    stem: '下列关于宪法的说法，正确的是（  ）',
    options: [{ key: 'A', text: '甲' }, { key: 'B', text: '乙' }],
    answer: 'A',
    analysis: '',
    knowledge: '',
    difficulty: '',
    region: '',
    source: '',
    year: '',
    score: '',
    keywords: '',
    optionLayout: '',
    ...partial,
  }
}

const codes = (issues: { code: string }[]) => issues.map((i) => i.code)
const text = (issues: { message: string }[]) => issues.map((i) => i.message).join('\n')

describe('导入异常识别', () => {
  it('缺题干 / 选择题缺选项 / 缺答案是不同严重度', () => {
    expect(codes(reviewQuestion(q({ stem: '  ' })).issues)).toContain('no-stem')
    expect(codes(reviewQuestion(q({ options: [] })).issues)).toContain('no-options')
    const missing = reviewQuestion(q({ answer: '' })).issues
    expect(codes(missing)).toContain('no-answer')
    expect(missing.find((i) => i.code === 'no-answer')?.severity).toBe('warn')
  })

  it('答案越界、单选多答案、多选单答案', () => {
    expect(codes(reviewQuestion(q({ answer: 'AD' })).issues)).toContain('answer-out-of-range')
    expect(codes(reviewQuestion(q({ answer: 'AB' })).issues)).toContain('single-multi-answer')
    expect(codes(reviewQuestion(q({
      type: 'multi',
      options: [{ key: 'A', text: '甲' }, { key: 'B', text: '乙' }],
      answer: 'A',
    })).issues)).toContain('multi-single-answer')
  })

  it('判断题答案无法映射 / 题干残留答案标记 / 选项粘连', () => {
    expect(codes(reviewQuestion(q({ type: 'truefalse', answer: '也许' })).issues)).toContain('judge-unmapped')
    expect(codes(reviewQuestion(q({ stem: '下列正确的是（  ） 答案：A' })).issues)).toContain('stem-answer-marker')
    const glued = reviewQuestion(q({
      options: [{ key: 'A', text: '甲 B. 乙' }, { key: 'B', text: '丙' }],
    })).issues
    expect(codes(glued)).toContain('options-glued')
    expect(text(glued)).toContain('选项 A')
  })

  it('填空题按题干空位与答案空数提示冲突', () => {
    expect(stemBlankCount('____ 的 __ 是 ___')).toBe(3)
    const issues = reviewQuestion(q({
      type: 'fill',
      stem: '中国的首都是____，最大的城市是____',
      options: [],
      answer: '北京',
    })).issues
    expect(codes(issues)).toContain('blank-count')
    expect(text(issues)).toContain('题干有 2 空')
  })

  it('按工作表批量审查，跳过只影响待导入集合', () => {
    const sheets: ParsedSheet[] = [{
      name: '2024 国考',
      missing: 0,
      dupSkipped: 0,
      questions: [q({ stem: '' }), q({ answer: '' })],
    }]
    const reviews = reviewQuestions(sheets)
    expect(reviews).toHaveLength(2)
    expect(reviews[0].sheetName).toBe('2024 国考')
    expect(hasBlockingIssues(reviews, [])).toBe(true)
    expect(hasBlockingIssues(reviews, [reviews[0].question._uid])).toBe(false)
  })
})

describe('答案后补预览', () => {
  const plan: BackfillPlan = {
    matches: [
      {
        entry: { line: 2, no: 1, stem: '题干一', answer: 'B', analysis: '', },
        uid: 1,
        how: 'stem',
        answer: 'B',
        analysis: '',
        overwriteAnswer: true,
        overwriteAnalysis: false,
      },
      {
        entry: { line: 3, no: 2, stem: '', answer: '', analysis: '', },
        uid: 2,
        how: 'order',
        answer: '',
        analysis: '',
        overwriteAnswer: false,
        overwriteAnalysis: false,
      },
    ],
    unmatched: [{ line: 9, no: 9, stem: '没匹配', answer: 'A', analysis: '', }],
  }

  it('提示覆盖、顺序匹配与空条目', () => {
    const rows = reviewBackfill(plan)
    expect(rows).toHaveLength(2)
    expect(text(rows[0].issues)).toContain('覆盖该题已有答案')
    expect(text(rows[1].issues)).toContain('按顺序匹配')
    expect(text(rows[1].issues)).toContain('答案和解析都为空')
    expect(reviewBackfill(null)).toEqual([])
  })
})
