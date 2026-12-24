import { describe, expect, it } from 'vitest'
import {
  defaultLessonSteps,
  draftLessonScript,
  duplicateLessonStep,
  lessonOptionText,
  lessonPreviewSteps,
  lessonReferenceWarnings,
  lessonScriptText,
  reorderStep,
  sanitizeLessonScript,
  validateLessonScript,
  visibleSteps,
  type LessonScript,
} from '../features/lesson/lesson'

const q = {
  id: 7,
  type: 'single',
  stem: '题干',
  options: [{ key: 'A', text: '甲' }, { key: 'B', text: '乙' }],
  answer: 'A',
}

function script(): LessonScript {
  return {
    version: 1,
    questionId: 7,
    contentVersion: 'a'.repeat(64),
    updatedAt: 1,
    steps: defaultLessonSteps(q),
  }
}

describe('lesson script validation', () => {
  it('accepts generated default outline and rejects wrong question', () => {
    expect(validateLessonScript(script(), q)).toEqual([])
    expect(validateLessonScript({ ...script(), questionId: 8 }, q).join('\n')).toContain('不一致')
  })

  it('rejects duplicate ids, bad types and missing option references', () => {
    const data = script()
    data.steps[1].stepId = data.steps[0].stepId
    data.steps[2].type = 'PPT' as never
    data.steps[2].optionKey = 'Z'
    const errors = validateLessonScript(data, q)
    expect(errors.join('\n')).toContain('stepId 重复')
    expect(errors.join('\n')).toContain('type 非法')
    expect(errors.join('\n')).toContain('不存在的选项 Z')
  })

  it('never accepts personal state or ink as script fields and checks size', () => {
    const data = script() as LessonScript & { bookmarks?: unknown }
    data.bookmarks = ['private']
    // 未知字段允许透传，但校验器不会把它们当作可发布步骤；发布层必须只取 script。
    expect(validateLessonScript(data, q)).toEqual([])
    data.steps[0].script = '讲'.repeat(20_001)
    expect(validateLessonScript(data, q).join('\n')).toContain('20000 字')
  })

  it('filters hidden steps and reorders by buttons without drag', () => {
    const data = script()
    data.steps[1].hidden = true
    expect(visibleSteps(data).map(s => s.stepId)).not.toContain('option_A')
    const reordered = reorderStep(data.steps, 0, 1)
    expect(reordered[0].stepId).toBe('option_A')
    expect(reorderStep(data.steps, 0, -1)).toBe(data.steps)
  })

  it('rejects an empty step list and keeps copy ids unique and valid', () => {
    const empty = script()
    empty.steps = []
    expect(validateLessonScript(empty, q).join('\n')).toContain('1–100')

    const data = script()
    const copy = duplicateLessonStep(data.steps, 0)!
    expect(copy.stepId).not.toBe(data.steps[0].stepId)
    expect(copy.title).toBe(data.steps[0].title)
    data.steps.push(copy)
    expect(validateLessonScript(data, q)).toEqual([])
    expect(duplicateLessonStep(data.steps, 0)?.stepId).toBe('stem_copy2')

    const longId = 'x'.repeat(64)
    data.steps[0].stepId = longId
    const longCopy = duplicateLessonStep(data.steps, 0)!
    expect(longCopy.stepId.length).toBeLessThanOrEqual(64)
    expect(data.steps.some(s => s.stepId === longCopy.stepId)).toBe(false)
  })

  it('warns on stale contentVersion and missing option references without remapping', () => {
    const data = script()
    data.steps[1].optionKey = 'Z'
    const warnings = lessonReferenceWarnings(data, q, 'b'.repeat(64), ['option_A'])
    expect(warnings.join('\n')).toContain('内容已更新')
    expect(warnings.join('\n')).toContain('不存在')
    expect(data.steps[1].optionKey).toBe('Z')
    const onlyMissingOption = lessonReferenceWarnings(data, q, data.contentVersion, [])
    expect(onlyMissingOption).toHaveLength(2) // 一条总警告 + 一步定位
    expect(onlyMissingOption[1]).toContain('第 2 步')
    // 网页题目有未发布选项改动时，不能用草稿选项误判手机里的已发布脚本。
    expect(lessonReferenceWarnings(data, q, data.contentVersion, [], false)).toHaveLength(0)
  })

  it('strips personal playback, ink and grading fields but preserves unknown presentation fields', () => {
    const data = script() as LessonScript & Record<string, unknown>
    data.bookmarks = [{ stepId: 'stem' }]
    data.currentStepId = 'stem'
    data.viewedStepIds = ['stem']
    data.strokes = []
    data.earned = 100
    data.theme = 'compact'
    data.steps[0].strokesJson = '[]'
    data.steps[0].bookmarks = []
    data.steps[0].unknownStepField = { label: '保留' }

    const wire = sanitizeLessonScript(data) as LessonScript & Record<string, unknown>
    expect(wire.bookmarks).toBeUndefined()
    expect(wire.currentStepId).toBeUndefined()
    expect(wire.viewedStepIds).toBeUndefined()
    expect(wire.strokes).toBeUndefined()
    expect(wire.earned).toBeUndefined()
    expect(wire.theme).toBe('compact')
    expect(wire.steps[0].strokesJson).toBeUndefined()
    expect(wire.steps[0].bookmarks).toBeUndefined()
    expect(wire.steps[0].unknownStepField).toEqual({ label: '保留' })
    expect(validateLessonScript(wire, q)).toEqual([])
  })

  it('uses saved script when present and default outline only for a missing script', () => {
    const saved = script()
    saved.steps[0].title = '已保存标题'
    const draft = draftLessonScript(q, saved, 'b'.repeat(64))
    expect(draft.steps[0].title).toBe('已保存标题')
    expect(draft.contentVersion).toBe(saved.contentVersion)
    const fresh = draftLessonScript(q, null, 'b'.repeat(64))
    expect(fresh.steps.map(s => s.stepId)).toEqual(defaultLessonSteps(q).map(s => s.stepId))
    expect(fresh.contentVersion).toBe('b'.repeat(64))
  })
})

describe('lesson playback preview', () => {
  it('keeps visible step order and skips hidden steps', () => {
    const data = script()
    data.steps[1].hidden = true
    expect(lessonPreviewSteps(data).map(s => s.stepId)).toEqual(['stem', 'option_B', 'answer'])
    expect(lessonPreviewSteps(null)).toEqual([])
  })

  it('applies the three script modes to preview only', () => {
    const data = script()
    data.steps[0].script = '普通讲稿'
    data.steps[2].script = '重点讲稿'
    data.steps[2].isKeyPoint = true
    expect(lessonScriptText(data.steps[0], 'full')).toBe('普通讲稿')
    expect(lessonScriptText(data.steps[0], 'key')).toBe('')
    expect(lessonScriptText(data.steps[2], 'key')).toBe('重点讲稿')
    expect(lessonScriptText(data.steps[2], 'none')).toBe('')
    // 档位只影响预览取词，不改写脚本本体。
    expect(data.steps[0].script).toBe('普通讲稿')
  })

  it('resolves option text for preview and tolerates stale keys', () => {
    expect(lessonOptionText(q, 'A')).toBe('甲')
    expect(lessonOptionText(q, 'Z')).toBe('')
    expect(lessonOptionText(undefined, 'A')).toBe('')
    expect(lessonOptionText(q, '')).toBe('')
  })
})
