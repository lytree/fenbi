import { describe, expect, it } from 'vitest'
import {
  CHAR_COUNT_EXCLUDING, acceptsLongTextEdit, countLongText, countWords, longTextBasis, longTextHint,
  longTextLimitsText, longTextProgress, longTextRulesFor, longTextStatus, longTextUnit, longTextWarning,
  paperTextConfigFrom, wordTemplateFor,
} from '../shared/domain/longText'
import { blankQuestion } from '../store'

describe('长文 / 非行测字数规则', () => {
  it('按 Unicode 字素计数，支持不含标点口径', () => {
    expect(countLongText('  走访社区  ')).toBe(4)
    expect(countLongText('走访，社区。')).toBe(6)
    expect(countLongText('走访，社区。', true)).toBe(4)
    expect(countLongText('👨‍👩‍👧‍👦')).toBe(1)
    expect(countLongText('')).toBe(0)
  })

  it('卷级配置补齐题目未声明项，题目显式配置优先', () => {
    const q = blankQuestion('subjective')
    q.responseSpec = { kind: 'longText', maxChars: 100, charCount: 'including_punctuation' }
    const rules = longTextRulesFor(q, paperTextConfigFrom({ charCount: CHAR_COUNT_EXCLUDING, hardMax: true }))
    expect(rules.charCount).toBe('including_punctuation')
    expect(rules.hardMax).toBe(true)
    expect(longTextStatus(rules, '走访社区').count).toBe(4)
  })

  it('学科/任务提示对齐 Android 口径', () => {
    const math = blankQuestion('subjective')
    math.responseSpec = { kind: 'longText', taskKind: 'proof' }
    expect(longTextHint(longTextRulesFor(math))).toContain('证明步骤')
    const essay = blankQuestion('subjective')
    essay.responseSpec = { kind: 'longText', taskKind: 'essay', maxChars: 1000, charCount: CHAR_COUNT_EXCLUDING }
    const rules = longTextRulesFor(essay)
    expect(longTextHint(rules)).toContain('作文：围绕主题')
    expect(longTextHint(rules)).toContain('不超过 1000 字')
    expect(longTextHint(rules)).toContain('不计标点')
    expect(longTextLimitsText(rules)).toBe('最多 1000 字')
  })

  it('硬上限只拒绝会使字数超限的输入，旧超限答案仍可删减', () => {
    const q = blankQuestion('subjective')
    q.responseSpec = { kind: 'longText', maxChars: 3, hardMax: true }
    const rules = longTextRulesFor(q)
    expect(acceptsLongTextEdit('走访', '走访社区', rules)).toBe(false)
    expect(acceptsLongTextEdit('走访社区', '走访社', rules)).toBe(true)
    expect(acceptsLongTextEdit('走访', '走访社', rules)).toBe(true)
  })

  it('与 Android 共用同一组规则向量（D-01）', () => {
    const summary = blankQuestion('subjective')
    summary.subject = '申论'
    summary.responseSpec = {
      kind: 'longText', taskKind: 'summary', charCount: 'excluding_punctuation',
      minChars: 100, maxChars: 300, recommendedChars: 250,
    }
    const r1 = longTextRulesFor(summary)
    const s1 = longTextStatus(r1, '走访，社区。')
    expect(s1.count).toBe(4)
    expect(s1.overMax).toBe(false)
    expect(s1.belowMin).toBe(true)
    expect(longTextWarning(r1, s1)).toBe('距最低字数还差 96 字')
    expect(longTextHint(r1)).toBe('归纳概括：要点清楚、条理分明；不少于 100 字 · 不超过 300 字 · 建议 250 字左右；不计标点')

    const proof = blankQuestion('subjective')
    proof.subject = '数学'
    proof.responseSpec = { kind: 'longText', taskKind: 'proof', hardMax: true, maxChars: 4 }
    const r2 = longTextRulesFor(proof)
    const s2 = longTextStatus(r2, '走访社区。')
    expect(s2.count).toBe(5)
    expect(s2.overMax).toBe(true)
    expect(longTextWarning(r2, s2)).toBe('已达上限 4 字，本次输入未写入；请先精简')
    expect(longTextHint(r2)).toBe('可输入证明步骤；也可点“手写批注”写推导过程；不超过 4 字；含标点')
  })

  it('未勾选硬上限时只提示超限与最低字数', () => {
    const q = blankQuestion('subjective')
    q.responseSpec = { kind: 'longText', minChars: 5, maxChars: 3 }
    const rules = longTextRulesFor(q)
    const over = longTextStatus(rules, '走访社区')
    expect(over.overMax).toBe(true)
    expect(longTextWarning(rules, over)).toContain('已超过上限 3 字')
    expect(longTextProgress(rules, over)).toBe('4/3 字 · 含标点')
    const below = longTextStatus(longTextRulesFor({ ...q, responseSpec: { kind: 'longText', minChars: 5 } }), '走访')
    expect(longTextWarning(longTextRulesFor({ ...q, responseSpec: { kind: 'longText', minChars: 5 } }), below))
      .toBe('距最低字数还差 3 字')
  })

  it('英文按词计数：撇号/连字符算一个词，中文逐字，标点不计', () => {
    expect(countWords('Hello world, this is a test.')).toBe(6)
    expect(countWords("don't stop well-known")).toBe(3)
    expect(countWords('Hello 世界')).toBe(3)
    expect(countWords('   ')).toBe(0)
  })

  it('英语写作按词口径生成提示/进度/警告，与 Android 共用向量', () => {
    const q = blankQuestion('subjective')
    q.subject = '英语'
    q.responseSpec = {
      kind: 'longText', taskKind: 'essay', countUnit: 'words',
      minChars: 80, maxChars: 120, recommendedChars: 100,
    }
    const rules = longTextRulesFor(q)
    expect(rules.countUnit).toBe('words')
    expect(longTextUnit(rules)).toBe('词')
    expect(longTextBasis(rules)).toBe('按英文词数')
    const status = longTextStatus(rules, 'Hello world, this is a test.')
    expect(status.count).toBe(6)
    expect(longTextHint(rules)).toBe('作文：围绕主题，结构完整；不少于 80 词 · 不超过 120 词 · 建议 100 词左右；按英文词数')
    expect(longTextProgress(rules, status)).toBe('6/120 词 · 按英文词数')
    expect(longTextWarning(rules, status)).toBe('距最低词数还差 74 词')
    expect(longTextLimitsText(rules)).toBe('至少 80 词 · 最多 120 词 · 建议 100 词')
  })

  it('卷级 countUnit 补齐题目未声明项，题目显式 chars 优先', () => {
    const q = blankQuestion('subjective')
    q.responseSpec = { kind: 'longText' }
    const rules = longTextRulesFor(q, paperTextConfigFrom({ countUnit: 'words' }))
    expect(rules.countUnit).toBe('words')
    q.responseSpec = { kind: 'longText', countUnit: 'chars' }
    expect(longTextRulesFor(q, paperTextConfigFrom({ countUnit: 'words' })).countUnit).toBe('chars')
  })

  it('作文格纸仅按字计数生效，格数越界回退 20', () => {
    const q = blankQuestion('subjective')
    q.subject = '语文'
    q.responseSpec = { kind: 'longText', taskKind: 'essay', gridPaper: true, gridCols: 25 }
    const rules = longTextRulesFor(q)
    expect(rules.gridPaper).toBe(true)
    expect(rules.gridCols).toBe(25)
    q.responseSpec = { kind: 'longText', gridPaper: true, gridCols: 99 }
    expect(longTextRulesFor(q).gridCols).toBe(20)
    q.responseSpec = { kind: 'longText', gridPaper: true, countUnit: 'words' }
    expect(longTextRulesFor(q).gridPaper).toBe(false)
  })

  it('英语写作模板使用词数与 countUnit，非英语保持字模板', () => {
    expect(wordTemplateFor('essay', '英语')).toMatchObject({
      minChars: 80, maxChars: 120, recommendedChars: 100, countUnit: 'words',
    })
    expect(wordTemplateFor('essay', '语文')).toMatchObject({
      minChars: 800, maxChars: 1000, recommendedChars: 900,
    })
    expect(wordTemplateFor('essay', '语文').countUnit).toBeUndefined()
  })
})
