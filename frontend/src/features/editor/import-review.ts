/**
 * 导入预览工作台的异常识别（docs/19 第 3.5 节）。
 *
 * 只做「看得见、改得动」的静态检查，不做自动重排 / 自动改答案：
 * error 会拦住导入，warn 只提示；用户可以在预览里逐题修，或勾选跳过。
 */
import type { BackfillPlan, ParsedSheet } from './importx'
import { answerBlankCount, responseSpecOf } from '../../shared/domain/spec'
import type { Question } from '../../types'

export interface ImportIssue {
  code:
    | 'no-stem'
    | 'no-options'
    | 'no-answer'
    | 'answer-out-of-range'
    | 'single-multi-answer'
    | 'multi-single-answer'
    | 'judge-unmapped'
    | 'stem-answer-marker'
    | 'options-glued'
    | 'blank-count'
  severity: 'error' | 'warn'
  message: string
}

export interface QuestionReview {
  /** 所在工作表（导入 questions 模式） */
  sheetName: string
  question: Question
  issues: ImportIssue[]
}

export interface BackfillReview {
  line: number
  /** 文件行匹配到的目标题（只看题干，编辑改的是答案 / 解析） */
  stem: string
  how: 'stem' | 'no' | 'order'
  answer: string
  analysis: string
  overwriteAnswer: boolean
  overwriteAnalysis: boolean
  issues: ImportIssue[]
}

const CHOICE_TYPES = new Set(['single', 'multi', 'uncertain'])
const TF_TRUE = new Set(['A', 'T', 'TRUE', 'Y', 'YES', '正确', '对', '√', '1'])
const TF_FALSE = new Set(['B', 'F', 'FALSE', 'N', 'NO', '错误', '错', '×', '0'])

function answerLetters(answer: string): string[] {
  return Array.from(new Set(answer.toUpperCase().match(/[A-H]/g) ?? [])).sort()
}

function judgeMapped(answer: string): boolean {
  const s = answer.trim().toUpperCase()
  return TF_TRUE.has(s) || TF_FALSE.has(s)
}

/** 题干里的空位：连续下划线、方括号空位、括号留空 */
export function stemBlankCount(stem: string): number {
  const underlined = stem.match(/_{2,}|＿{2,}/g)?.length ?? 0
  const bracket = stem.match(/[\[【]\s*[\]】]/g)?.length ?? 0
  return underlined + bracket
}

function detectGluedOptions(q: Question): ImportIssue[] {
  const out: ImportIssue[] = []
  q.options.forEach((option, i) => {
    const key = String(option.key ?? '').trim()
    const text = String(option.text ?? '')
    // 同一格子里又出现「B.」「C、」这类选项标记，通常是 Excel 列错位或换行丢失
    const other = text.match(/(?:^|\s)([A-H])\s*[.、)．]/g) ?? []
    const hit = other.find((m) => !m.toUpperCase().includes(key.toUpperCase()))
    if (hit) {
      out.push({
        code: 'options-glued',
        severity: 'warn',
        message: `选项 ${key || i + 1} 里疑似粘进了别的选项（${hit.trim()}…），拆成独立选项更稳`,
      })
    }
  })
  return out
}

/** 单题异常；按当前值实时计算，表单一改提示就跟着变。 */
export function reviewQuestion(q: Question, sheetName = ''): QuestionReview {
  const issues: ImportIssue[] = []
  const stem = q.stem.trim()
  const answer = q.answer.trim()

  if (!stem) issues.push({ code: 'no-stem', severity: 'error', message: '缺题干' })

  if (CHOICE_TYPES.has(q.type)) {
    if (!q.options.length) {
      issues.push({ code: 'no-options', severity: 'error', message: '选择题没有选项' })
    } else if (answer) {
      const keys = new Set(q.options.map((o) => String(o.key ?? '').trim().toUpperCase()))
      const letters = answerLetters(answer)
      if (!letters.length) {
        issues.push({
          code: 'answer-out-of-range',
          severity: 'error',
          message: `答案「${q.answer}」解析不出选项字母`,
        })
      } else {
        const out = letters.filter((letter) => !keys.has(letter))
        if (out.length) {
          issues.push({
            code: 'answer-out-of-range',
            severity: 'error',
            message: `答案 ${out.join('、')} 不在当前选项 ${[...keys].join('') || '（空）'} 里`,
          })
        }
      }
      if (q.type === 'single' && letters.length > 1) {
        issues.push({
          code: 'single-multi-answer',
          severity: 'warn',
          message: '单选题给了多个答案，App 会按多选判',
        })
      }
      if (q.type === 'multi' && letters.length === 1) {
        issues.push({
          code: 'multi-single-answer',
          severity: 'warn',
          message: '多选题只有一个答案，请确认是否漏填',
        })
      }
    }
  }

  if (q.type === 'truefalse' && answer && !judgeMapped(answer)) {
    issues.push({
      code: 'judge-unmapped',
      severity: 'error',
      message: `判断答案「${q.answer}」无法映射为正确 / 错误`,
    })
  }

  if (!answer && q.type !== 'subjective') {
    issues.push({ code: 'no-answer', severity: 'warn', message: '缺答案（导入后按「待补答案」处理）' })
  }

  if (/(?:答案|参考答案|【答案】)\s*[:：]?\s*[A-H√×对错正误]/i.test(q.stem)) {
    issues.push({
      code: 'stem-answer-marker',
      severity: 'warn',
      message: '题干里残留答案标记，建议删掉再导入',
    })
  }

  if (CHOICE_TYPES.has(q.type) || q.type === 'truefalse') {
    issues.push(...detectGluedOptions(q))
  }

  if (q.type === 'fill') {
    const declared = (responseSpecOf(q) as Record<string, unknown> | null)?.expectedCount
    const answerCount = answerBlankCount(q.answer)
    const stemBlanks = stemBlankCount(q.stem)
    const expected = typeof declared === 'number' ? declared : stemBlanks
    if (expected > 0 && answerCount > 0 && expected !== answerCount) {
      issues.push({
        code: 'blank-count',
        severity: 'warn',
        message: `题干有 ${expected} 空，答案能拆出 ${answerCount} 空，请核对 || 分隔`,
      })
    }
  }

  return { sheetName, question: q, issues }
}

export function reviewQuestions(sheets: ParsedSheet[]): QuestionReview[] {
  return sheets.flatMap((sheet) => sheet.questions.map((q) => reviewQuestion(q, sheet.name)))
}

/** 后补文件：只提示覆盖与空值，不改题目内容。 */
export function reviewBackfill(plan: BackfillPlan | null): BackfillReview[] {
  if (!plan) return []
  return plan.matches.map((match) => {
    const issues: ImportIssue[] = []
    if (!match.answer.trim() && !match.analysis.trim()) {
      issues.push({ code: 'no-answer', severity: 'warn', message: '这条答案和解析都为空，补进去不会改动任何内容' })
    }
    if (match.overwriteAnswer) {
      issues.push({ code: 'answer-out-of-range', severity: 'warn', message: '会覆盖该题已有答案' })
    }
    if (match.overwriteAnalysis) {
      issues.push({ code: 'answer-out-of-range', severity: 'warn', message: '会覆盖该题已有解析' })
    }
    if (match.how === 'order') {
      issues.push({ code: 'no-stem', severity: 'warn', message: '按顺序匹配，不是题干 / 题号，请核对是否对题' })
    }
    return {
      line: match.entry.line,
      stem: match.entry.stem || '（无题干，按题号匹配）',
      how: match.how,
      answer: match.answer,
      analysis: match.analysis,
      overwriteAnswer: match.overwriteAnswer,
      overwriteAnalysis: match.overwriteAnalysis,
      issues,
    }
  })
}

export function countLevel(reviews: { issues: ImportIssue[] }[], level: 'error' | 'warn'): number {
  return reviews.filter((r) => r.issues.some((i) => i.severity === level)).length
}

export function hasBlockingIssues(reviews: QuestionReview[], skipped: Iterable<number>): boolean {
  const skip = new Set(skipped)
  return reviews.some(
    (r) => !skip.has(r.question._uid) && r.issues.some((i) => i.severity === 'error'),
  )
}
