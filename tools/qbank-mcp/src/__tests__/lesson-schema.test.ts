import test from 'node:test'
import assert from 'node:assert/strict'
import { parseLessonScript, lessonScriptSchema, lessonContentFingerprint } from '../lesson-schema.js'

const valid = {
  version: 1,
  questionId: 12,
  contentVersion: 'b'.repeat(64),
  steps: [{ stepId: 'stem', type: 'STEM', title: '题目', text: '题干' }],
}

test('lesson schema fills defaults and rejects unknown fields like Android', () => {
  const parsed = parseLessonScript(valid)
  assert.equal(parsed.steps[0].showAnswer, false)
  assert.equal(parsed.steps[0].script, '')
  assert.throws(() => parseLessonScript({ ...valid, theme: 'compact' }), /unrecognized_keys|unknown|主题|theme/i)
  assert.throws(
    () => parseLessonScript({ ...valid, steps: [{ ...valid.steps[0], theme: 'compact' }] }),
    /unrecognized_keys|unknown|theme/i
  )
})

test('lesson schema rejects duplicate ids, bad fingerprint and private state', () => {
  assert.throws(() => parseLessonScript({
    ...valid,
    contentVersion: 'short',
  }), /contentVersion/)
  assert.throws(() => parseLessonScript({
    ...valid,
    steps: [valid.steps[0], { ...valid.steps[0], title: '重复' }],
  }), /重复 stepId/)
  assert.throws(() => parseLessonScript({
    ...valid,
    bookmarks: ['stem'],
  }), /不能通过讲解脚本接口发布/)
  assert.throws(() => parseLessonScript({
    ...valid,
    steps: [{ ...valid.steps[0], strokes: [] }],
  }), /播放状态、书签和笔迹不能放入讲解步骤/)
})

test('content fingerprint matches Android enum names and canonical newlines', () => {
  const q = {
    type: 'single',
    stem: '题干',
    material: '材料',
    options: [{ key: 'A', text: '甲' }, { key: 'B', text: '乙' }],
    answer: 'A',
    analysis: '解析',
    keywords: '主旨',
  }
  assert.equal(lessonContentFingerprint(q), '92f40390d3396379dd0999355c8cdd6a134db68f976e8ba3e8f42a2276773d07')
  assert.equal(
    lessonContentFingerprint({ ...q, type: 'truefalse' }),
    lessonContentFingerprint({ ...q, type: 'judge' })
  )
})

test('lesson schema enforces size and step count', () => {
  assert.throws(() => parseLessonScript({
    ...valid,
    steps: Array.from({ length: 101 }, (_, i) => ({ ...valid.steps[0], stepId: `s${i}` })),
  }), /100|至多|最多|max/i)
  const result = lessonScriptSchema.safeParse({
    ...valid,
    steps: [{ ...valid.steps[0], script: '讲'.repeat(20_001) }],
  })
  assert.equal(result.success, false)
})
