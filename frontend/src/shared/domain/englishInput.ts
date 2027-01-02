/**
 * 英语科目的专门输入辅助：识别英语题/英语卷、英文输入属性与判分口径提示。
 *
 * 只影响输入体验与提示，不改判分规则；判分仍由 `exam.ts` 按
 * `caseSensitive` / `ignorePunctuation` 处理，Android `Judge.kt` 同口径。
 */
import { specObject } from './spec'

export function isEnglishSubject(subject: unknown): boolean {
  const s = String(subject ?? '').trim()
  if (!s) return false
  return s.includes('英语') || s.toLowerCase().includes('english')
}

/** 题目科目是英语，或当前卷型是 `ENGLISH`。 */
export function isEnglishQuestion(
  q: { subject?: string },
  paperProfile?: string | null,
): boolean {
  return String(paperProfile ?? '').toUpperCase() === 'ENGLISH' || isEnglishSubject(q.subject)
}

/** 英文输入框属性：关闭自动首字母大写、自动纠错与拼写检查，避免浏览器改写答案。 */
export function englishInputAttrs(english: boolean): Record<string, string> {
  if (!english) return {}
  return {
    lang: 'en',
    autocapitalize: 'off',
    autocorrect: 'off',
    spellcheck: 'false',
  }
}

/** 多空/单空英语题的判分口径提示（与题目规格一致，默认不区分大小写、忽略标点）。 */
export function englishJudgeHint(specRaw: unknown): string {
  const spec = specObject(specRaw) ?? {}
  const caseText = spec.caseSensitive === true ? '区分大小写' : '不区分大小写'
  const punctText = spec.ignorePunctuation === false ? '标点参与比较' : '忽略标点'
  return `判分：${caseText} · ${punctText}`
}

/** 英语题长文占位提示。 */
export function englishWritingPlaceholder(): string {
  return '请填写英文答案，交卷后待人工评分。'
}

export function englishBlankPlaceholder(numeric: boolean): string {
  return numeric ? '输入数值（可带单位）' : '输入英文答案'
}
