import test from 'node:test'
import assert from 'node:assert/strict'
import { questionSchema, sheetSchema } from '../schema.js'

const baseQuestion = {
  stem: '测试题',
  options: [],
  answer: '',
}

test('学科 profile 与五种作答规格可通过 schema', () => {
  const sheet = {
    name: '学科卷',
    profile: 'SHENLUN',
    configJson: { charCount: 'including_punctuation', unknownFutureKey: true },
    questions: [
      { ...baseQuestion, type: 'fill', answer: '甲||乙||丙', responseSpec: { version: 1, kind: 'blanks', expectedCount: 3, blankIds: ['b1', 'b2', 'b3'] } },
      { ...baseQuestion, type: 'fill', answer: '10 m', responseSpec: { version: 1, kind: 'number', number: { toleranceAbs: 0.01, unit: 'm' } } },
      { ...baseQuestion, type: 'subjective', responseSpec: { version: 1, kind: 'longText', taskKind: 'application', minChars: 100, maxChars: 500 }, gradingSpec: { version: 1, mode: 'rubric', rubric: [{ id: 'content', maxScore: 12 }, { id: 'format', maxScore: 8 }] } },
      { ...baseQuestion, type: 'match', answer: 'l1=r1;l2=r2', responseSpec: { kind: 'match', expectedCount: 2 } },
      { ...baseQuestion, type: 'order', answer: 'a,b,c', responseJson: JSON.stringify({ kind: 'order', expectedCount: 3 }) },
    ],
  }
  const parsed = sheetSchema.parse(sheet)
  assert.equal(parsed.profile, 'SHENLUN')
  assert.equal(parsed.questions.length, 5)
  assert.equal(parsed.questions[0].type, 'fill')
  assert.equal(parsed.questions[3].type, 'match')
})

test('卷种元数据可省略、可往返，非法值给出明确错误', () => {
  const parsed = sheetSchema.parse({
    name: '真题卷',
    sourceKind: 'real',
    examYear: '2024下半年',
    examRegion: '国考',
    questions: [baseQuestion],
  })
  assert.equal(parsed.sourceKind, 'real')
  assert.equal(parsed.examYear, '2024下半年')
  assert.equal(parsed.examRegion, '国考')

  const old = sheetSchema.parse({ name: '旧卷', questions: [baseQuestion] })
  assert.equal(old.sourceKind, undefined)

  const bad = sheetSchema.safeParse({ name: '坏卷种', sourceKind: 'guessed', questions: [baseQuestion] })
  assert.equal(bad.success, false)
  if (bad.success) return
  const messages = bad.error.issues.map((i) => `${i.path.join('.')} ${i.message}`).join('\n')
  assert.match(messages, /sourceKind/)
})

test('非法 profile、kind、taskKind、字数和容差返回明确路径', () => {
  const result = sheetSchema.safeParse({
    name: '坏卷',
    profile: 'shenlun',
    questions: [{
      ...baseQuestion,
      responseSpec: {
        version: 2, kind: 'essay', taskKind: 'write-more', charCount: 'words',
        minChars: 500, maxChars: 100,
        number: { toleranceAbs: -1, toleranceRel: Number.NaN },
      },
    }],
  })
  assert.equal(result.success, false)
  if (result.success) return
  const messages = result.error.issues.map((i) => `${i.path.join('.')} ${i.message}`).join('\n')
  assert.match(messages, /profile/)
  assert.match(messages, /version/)
  assert.match(messages, /kind/)
  assert.match(messages, /taskKind/)
  assert.match(messages, /charCount/)
  assert.match(messages, /minChars/)
  assert.match(messages, /toleranceAbs/)
})

test('重复 blankId/rubric id 与非法 config 被拒绝', () => {
  const blank = questionSchema.safeParse({
    ...baseQuestion,
    responseSpec: { kind: 'blanks', expectedCount: 2, blankIds: ['b1', 'b1'] },
  })
  assert.equal(blank.success, false)
  const rubric = questionSchema.safeParse({
    ...baseQuestion,
    gradingSpec: { mode: 'rubric', rubric: [{ id: 'same', maxScore: 2 }, { id: 'same', maxScore: 3 }] },
  })
  assert.equal(rubric.success, false)
  const config = sheetSchema.safeParse({ name: '坏配置', configJson: '[]', questions: [baseQuestion] })
  assert.equal(config.success, false)
})

test('配对左右项与排序片段可作为对象数组往返，重复 id 被拒绝', () => {
  const match = questionSchema.parse({
    ...baseQuestion,
    type: 'match',
    responseSpec: {
      kind: 'match', expectedCount: 2,
      lefts: [{ id: 'l1', text: '鲁迅' }, { id: 'l2', text: '老舍' }],
      rights: [{ id: 'r1', text: '呐喊' }, { id: 'r2', text: '茶馆' }, { id: 'r3', text: '干扰' }],
    },
  })
  const spec = match.responseSpec as Record<string, unknown>
  assert.equal((spec.lefts as unknown[]).length, 2)
  assert.equal((spec.rights as unknown[]).length, 3)
  const bad = questionSchema.safeParse({
    ...baseQuestion,
    type: 'order',
    responseSpec: { kind: 'order', expectedCount: 2, fragments: [{ id: 'f1', text: 'A' }, { id: 'f1', text: 'B' }] },
  })
  assert.equal(bad.success, false)
})

test('未知但合法的跨端字段通过 passthrough 保留', () => {
  const q = questionSchema.parse({ ...baseQuestion, futureQuestionField: { x: 1 } })
  assert.deepEqual((q as Record<string, unknown>).futureQuestionField, { x: 1 })
  const sheet = sheetSchema.parse({ name: '未来字段', futureSheetField: 'keep', questions: [baseQuestion] })
  assert.equal((sheet as Record<string, unknown>).futureSheetField, 'keep')
})
