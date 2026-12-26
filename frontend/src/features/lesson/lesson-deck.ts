import type { Question } from '../../types'
import { TYPE_LABEL } from '../editor/paper-store'
import type { LessonStep } from './lesson'

/** 播放器里的一道题；单题入口只填前六项，整套题入口再补题号与题型。 */
export interface LessonTarget {
  id?: number
  gid?: string
  type: string
  stem: string
  material: string
  options: { key: string; text: string }[]
  answer: string
  analysis: string
  keywords?: string
  /** 整套题播放时显示的卷面题号（1 基）。 */
  number?: number
  typeLabel?: string
  knowledge?: string
}

export interface LessonDeckOptions {
  title?: string
  startIndex?: number
}

/** 题目卡 / 考试页共用的转换，避免各入口漏带材料或题型。 */
export function questionToLessonTarget(
  q: Question,
  number?: number,
  material = q.material,
): LessonTarget {
  return {
    id: q.id,
    gid: q.serverGid,
    type: q.type,
    stem: q.stem,
    material,
    options: q.options,
    answer: q.answer,
    analysis: q.analysis,
    keywords: q.keywords,
    number,
    typeLabel: TYPE_LABEL[q.type] || q.type,
    knowledge: q.knowledge,
  }
}

export function questionNumber(q: LessonTarget, index: number): number {
  return q.number ?? index + 1
}

/** 步骤引用的选项正文；失效引用返回空串，由界面保留 key 作为排查线索。 */
export function targetOptionText(q: LessonTarget, optionKey: string): string {
  const key = optionKey.trim().toUpperCase()
  if (!key) return ''
  return q.options.find(o => o.key.toUpperCase() === key)?.text ?? ''
}

/**
 * 取某一步要展示的题目内容。
 *
 * 默认大纲会把题干、答案、解析复制进 step.text；已保存脚本也可以用自定义
 * text 覆盖它们。选项页的正文始终优先引用当前选项，防止旧脚本里的题干副本
 * 覆盖题目最新内容；失效 optionKey 则退回脚本自带文字并明确提示。
 */
export function lessonStepText(q: LessonTarget, step: LessonStep): string {
  if (step.type === 'OPTION' && step.optionKey) {
    const optionText = targetOptionText(q, step.optionKey)
    if (optionText) return step.text || optionText
    return step.text || `选项 ${step.optionKey} 已不在当前题目中，请回到讲解编辑检查引用。`
  }
  if (step.text) return step.text
  switch (step.type) {
    case 'STEM': return q.stem
    case 'ANSWER': return q.answer
    case 'ANALYSIS': return q.analysis
    case 'KEY_POINT': return q.keywords || q.knowledge || ''
    default: return ''
  }
}
