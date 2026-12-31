import test from 'node:test'
import assert from 'node:assert/strict'
import { questionSchema, sheetSchema } from '../schema.js'
import { toWire } from '../tools.js'

const baseQuestion = { stem: '将左右两项配对', answer: '[]' }

function question(result: unknown) {
  return questionSchema.safeParse({ ...baseQuestion, ...(result as object) })
}

function messages(result: { success: false; error: { issues: { message: string }[] } }): string {
  return result.error.issues.map((i) => i.message).join('\n')
}

test('match/order 与全部卷型通过，未知字段保留', () => {
  for (const type of ['match', 'order']) {
    const parsed = question({
      type,
      responseSpec: { version: 1, expectedCount: 2, future: { keep: true } },
      gradingJson: '{"version":1,"mode":"auto"}',
      unknownQuestionField: 'keep-me',
    })
    assert.equal(parsed.success, true)
    if (parsed.success) {
      assert.equal(parsed.data.unknownQuestionField, 'keep-me')
      assert.equal((parsed.data.responseSpec as { future: unknown }).future !== undefined, true)
    }
  }
  for (const profile of ['GENERAL', 'XINGCE', 'SHENLUN', 'CHINESE', 'MATH', 'ENGLISH', 'CUSTOM']) {
    const parsed = sheetSchema.safeParse({
      name: '卷', profile, configJson: '{"time":30,"future":1}',
      unknownSheetField: 7, questions: [baseQuestion],
    })
    assert.equal(parsed.success, true, profile)
    if (parsed.success) assert.equal(parsed.data.unknownSheetField, 7)
  }
})

test('非法题型/profile 给出可选值，非法 JSON 字符串明确报错', () => {
  const badType = question({ type: 'drag' })
  assert.equal(badType.success, false)
  if (!badType.success) assert.match(messages(badType), /type 必须是：.*match.*order/)
  const badProfile = sheetSchema.safeParse({ name: '卷', profile: 'SCIENCE', questions: [baseQuestion] })
  assert.equal(badProfile.success, false)
  if (!badProfile.success) assert.match(messages(badProfile), /profile 必须是：.*XINGCE.*CUSTOM/)

  for (const [field, value] of [
    ['responseSpec', '{bad'],
    ['gradingSpec', '[]'],
    ['responseJson', 'null'],
  ] as const) {
    const parsed = question({ [field]: value })
    assert.equal(parsed.success, false, field)
    if (!parsed.success) assert.match(messages(parsed), new RegExp(field))
    if (!parsed.success) assert.match(messages(parsed), /JSON 对象/)
  }
  const config = sheetSchema.safeParse({ name: '卷', configJson: '{bad', questions: [baseQuestion] })
  assert.equal(config.success, false)
  if (!config.success) assert.match(messages(config), /configJson/)
})

test('responseSpec version/count/chars/number tolerances 校验', () => {
  const cases: Array<[Record<string, unknown>, RegExp]> = [
    [{ version: 2 }, /version.*必须等于 1/],
    [{ expectedCount: 0 }, /expectedCount.*正整数/],
    [{ expectedCount: 1.5 }, /expectedCount.*正整数/],
    [{ minChars: -1 }, /minChars.*非负/],
    [{ maxChars: Number.POSITIVE_INFINITY }, /maxChars.*非负有限/],
    [{ minChars: 10, maxChars: 2 }, /minChars.*不能大于 maxChars/],
    [{ number: { toleranceAbs: -0.1 } }, /toleranceAbs.*有限非负/],
    [{ number: { toleranceRel: Number.NaN } }, /toleranceRel.*有限非负/],
    [{ toleranceAbs: -1 }, /toleranceAbs.*有限非负/],
    [{ countUnit: 'lines' }, /countUnit 非法/],
    [{ gridPaper: 'yes' }, /gridPaper 必须是布尔值/],
    [{ gridCols: 9 }, /gridCols 必须是 10–40 的整数/],
    [{ gridCols: 41 }, /gridCols 必须是 10–40 的整数/],
    [{ gridCols: 20.5 }, /gridCols 必须是 10–40 的整数/],
    [{ gridCols: '20' }, /gridCols 必须是 10–40 的整数/],
  ]
  for (const [spec, pattern] of cases) {
    const parsed = question({ responseSpec: spec })
    assert.equal(parsed.success, false, JSON.stringify(spec))
    if (!parsed.success) assert.match(messages(parsed), pattern)
  }
  const valid = question({
    responseSpec: {
      version: 1, expectedCount: 3, minChars: 0, maxChars: 20,
      number: { toleranceAbs: 0, toleranceRel: 0.01 },
    },
  })
  assert.equal(valid.success, true)
  const english = question({
    responseSpec: {
      version: 1, kind: 'longText', taskKind: 'essay', countUnit: 'words',
      minChars: 80, maxChars: 120,
    },
  })
  assert.equal(english.success, true)
  const grid = question({
    responseSpec: { version: 1, kind: 'longText', gridPaper: true, gridCols: 25 },
  })
  assert.equal(grid.success, true)
})

test('gradingSpec rubric 重复 id 明确报错', () => {
  const duplicate = question({
    gradingSpec: {
      version: 1,
      rubric: [{ id: 'content', maxScore: 2 }, { id: ' content ', maxScore: 3 }],
    },
  })
  assert.equal(duplicate.success, false)
  if (!duplicate.success) {
    const text = messages(duplicate)
    assert.match(text, /rubric 存在重复 id：content/)
    assert.equal(duplicate.error.issues.some((i) =>
      i.path.join('.') === 'gradingSpec.rubric.1.id'), true)
  }
  const valid = question({
    gradingSpec: { rubric: [{ id: 'a', maxScore: 2 }, { id: 'b', maxScore: 3 }] },
    gradingJson: '{"version":1,"mode":"rubric","rubric":[{"id":"a","maxScore":2}]}',
  })
  assert.equal(valid.success, true)
})

test('toWire 保留规格、旧别名、选项及未知字段，仅剔除编辑临时字段', () => {
  const wire = toWire({
    id: 9,
    type: 'match',
    stem: '题干',
    responseSpec: { version: 1, expectedCount: 2 },
    gradingJson: '{"version":1}',
    responseJson: '{"version":1}',
    futureQuestion: { x: 1 },
    options: [{ key: 'A', text: '左', futureOption: true }],
    _uid: 1,
    _issues: [{ level: 'error', message: '临时' }],
  })
  assert.equal(wire.responseSpec !== undefined, true)
  assert.equal(wire.gradingJson, '{"version":1}')
  assert.equal(wire.responseJson, '{"version":1}')
  assert.equal((wire as Record<string, unknown>).futureQuestion !== undefined, true)
  assert.equal((wire.options[0] as Record<string, unknown>).futureOption, true)
  assert.equal('_uid' in wire, false)
  assert.equal('_issues' in wire, false)
})
