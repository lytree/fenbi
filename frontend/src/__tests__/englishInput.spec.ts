import { describe, expect, it } from 'vitest'
import {
  englishBlankPlaceholder, englishInputAttrs, englishJudgeHint, englishWritingPlaceholder,
  isEnglishQuestion, isEnglishSubject,
} from '../shared/domain/englishInput'

describe('英语专门输入辅助', () => {
  it('识别英语科目 / 英语卷', () => {
    expect(isEnglishSubject('英语')).toBe(true)
    expect(isEnglishSubject('English')).toBe(true)
    expect(isEnglishSubject('语文')).toBe(false)
    expect(isEnglishQuestion({ subject: '' }, 'ENGLISH')).toBe(true)
    expect(isEnglishQuestion({ subject: '数学' }, 'MATH')).toBe(false)
  })

  it('英文输入属性关闭自动纠错，判分口径提示随规格变化', () => {
    expect(englishInputAttrs(true)).toEqual({
      lang: 'en', autocapitalize: 'off', autocorrect: 'off', spellcheck: 'false',
    })
    expect(englishInputAttrs(false)).toEqual({})
    expect(englishJudgeHint({ caseSensitive: false, ignorePunctuation: true }))
      .toBe('判分：不区分大小写 · 忽略标点')
    expect(englishJudgeHint({ caseSensitive: true, ignorePunctuation: false }))
      .toBe('判分：区分大小写 · 标点参与比较')
    expect(englishBlankPlaceholder(false)).toBe('输入英文答案')
    expect(englishBlankPlaceholder(true)).toBe('输入数值（可带单位）')
    expect(englishWritingPlaceholder()).toContain('英文答案')
  })
})
