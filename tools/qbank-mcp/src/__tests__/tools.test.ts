import test from 'node:test'
import assert from 'node:assert/strict'
import { QbankClient } from '../client.js'
import { parseQbankUrl } from '../config.js'
import { lessonContentFingerprint } from '../lesson-schema.js'
import {
  addQuestions,
  auditSet,
  batchUpdateQuestions,
  disableQuestion,
  getLessonScript,
  readRecord,
  readSet,
  restoreQuestion,
  saveLessonScript,
  setAnalysis,
  updateQuestion,
} from '../tools.js'
import { startMockServer } from './mock-server.js'

const clientFor = (url: string, key = '') => new QbankClient(parseQbankUrl(url, key))

const lessonScriptFor = (questionId: number, contentVersion: string) => ({
  version: 1 as const,
  questionId,
  contentVersion,
  steps: [
    { stepId: 'stem', type: 'STEM' as const, title: '题目', text: '', script: '先读题干' },
    { stepId: 'option_A', type: 'OPTION' as const, optionKey: 'A', script: '排除 A' },
  ],
})

test('加题：读整组 → 追加到卷末 → 整组重新发布', async (t) => {
  const mock = await startMockServer()
  t.after(mock.close)
  const client = clientFor(mock.url)

  const out = await addQuestions(client, {
    title: '2024国考',
    sheet: '行测',
    questions: [
      {
        type: 'single',
        stem: '第三题：新加的',
        options: [
          { key: 'A', text: '甲' },
          { key: 'B', text: '乙' },
        ],
        answer: 'A',
        material: '',
        subject: '判断推理',
        analysis: '',
        knowledge: '',
        difficulty: '',
        region: '',
        source: '',
        year: '',
        score: '',
        keywords: '',
      },
    ],
  })

  assert.match(out, /加 1 题/)
  const set = mock.state.sets[0]
  assert.equal(set.sheets[0].questions.length, 3)
  assert.equal(set.sheets[0].questions[2].stem, '第三题：新加的')
  // 整组重导：必须带 replace，否则手机端会拒绝
  assert.equal(mock.state.publishes.at(-1)?.replace, true)
  // 原有题不能被读丢了
  assert.equal(set.sheets[0].questions[0].stem, '第一题：没有语病的一项')
})

test('加题到不存在的组：直接新建，不套 replace', async (t) => {
  const mock = await startMockServer()
  t.after(mock.close)
  const client = clientFor(mock.url)

  const out = await addQuestions(client, {
    title: '新组',
    profile: 'MATH',
    configJson: { charCount: 'excluding_punctuation' },
    questions: [
      {
        type: 'single',
        stem: '新组的第一题',
        options: [
          { key: 'A', text: '甲' },
          { key: 'B', text: '乙' },
        ],
        answer: 'A',
        material: '',
        subject: '',
        analysis: '',
        knowledge: '',
        difficulty: '',
        region: '',
        source: '',
        year: '',
        score: '',
        keywords: '',
      },
    ],
  })

  assert.match(out, /新建/)
  assert.equal(mock.state.sets.length, 2)
  assert.equal(mock.state.sets[1].title, '新组')
  assert.equal(mock.state.sets[1].sheets[0].profile, 'MATH')
  assert.deepEqual(mock.state.sets[1].sheets[0].configJson, { charCount: 'excluding_punctuation' })
})

test('改题：只传要改的字段，其余保持原样', async (t) => {
  const mock = await startMockServer()
  t.after(mock.close)
  const client = clientFor(mock.url)

  const out = await updateQuestion(client, {
    title: '2024国考',
    sheet: '行测',
    index: 1,
    patch: { answer: 'A' },
  })

  assert.match(out, /第 1 题/)
  const q = mock.state.sets[0].sheets[0].questions[0]
  assert.equal(q.answer, 'A')
  assert.equal(q.stem, '第一题：没有语病的一项')
  assert.equal(q.options.length, 2)
})

test('禁用：题目不删除，只标 disabled，读题默认不再列它', async (t) => {
  const mock = await startMockServer()
  t.after(mock.close)
  const client = clientFor(mock.url)

  const out = await disableQuestion(client, { title: '2024国考', sheet: '行测', index: 1 })
  assert.match(out, /已禁用/)

  // 题还在库里（两条都在），只是第一条被标成禁用
  const questions = mock.state.sets[0].sheets[0].questions
  assert.equal(questions.length, 2)
  assert.equal(questions[0].disabled, true)
  assert.equal(questions[0].stem, '第一题：没有语病的一项')

  // 默认读题跳过禁用题，序号按启用题重排
  const read = await readSet(client, { title: '2024国考' })
  assert.match(read, /共 1 题/)
  assert.doesNotMatch(read, /第一题：没有语病的一项/)
  assert.match(read, /第二题：同比增加多少/)

  // includeDisabled 时两条都出来，并标「已禁用」
  const all = await readSet(client, { title: '2024国考', includeDisabled: true })
  assert.match(all, /共 2 题/)
  assert.match(all, /已禁用/)
})

test('恢复：把禁用题重新启用，序号按含禁用题的全量算', async (t) => {
  const mock = await startMockServer()
  t.after(mock.close)
  const client = clientFor(mock.url)

  await disableQuestion(client, { title: '2024国考', sheet: '行测', index: 1 })
  const out = await restoreQuestion(client, { title: '2024国考', sheet: '行测', index: 1 })
  assert.match(out, /已启用/)

  const questions = mock.state.sets[0].sheets[0].questions
  assert.equal(questions.length, 2)
  assert.equal(questions[0].disabled, false)
  const read = await readSet(client, { title: '2024国考' })
  assert.match(read, /共 2 题/)
})

test('读题：默认 20 题封顶，并给出翻页提示', async (t) => {
  const mock = await startMockServer()
  t.after(mock.close)
  const client = clientFor(mock.url)

  const out = await readSet(client, { title: '2024国考', limit: 1 })
  assert.match(out, /共 2 题/)
  assert.match(out, /offset=1/)
  assert.match(out, /第一题：没有语病的一项/)
  assert.doesNotMatch(out, /第二题/)
})

test('组名找不到时给出可用的下一步', async (t) => {
  const mock = await startMockServer()
  t.after(mock.close)
  const client = clientFor(mock.url)

  await assert.rejects(
    () => readSet(client, { title: '不存在的组' }),
    /qbank_list_sets/
  )
})

test('体检：缺解析、答案不在选项范围都能报出来', async (t) => {
  const mock = await startMockServer()
  t.after(mock.close)
  // 塞一道坏题：答案写了 D，但只有 A/B 两个选项
  mock.state.sets[0].sheets[0].questions.push({
    type: 'single',
    stem: '第三题：坏题',
    options: [
      { key: 'A', text: '甲' },
      { key: 'B', text: '乙' },
    ],
    answer: 'D',
  })
  const client = clientFor(mock.url)

  const out = await auditSet(client, { title: '2024国考' })
  assert.match(out, /缺解析/)
  assert.match(out, /不在选项范围内/)
  assert.match(out, /第 3 题/)
})

test('批量修题：一次发布改多道题，只动传了的字段', async (t) => {
  const mock = await startMockServer()
  t.after(mock.close)
  const client = clientFor(mock.url)

  const out = await batchUpdateQuestions(client, {
    title: '2024国考',
    updates: [
      { sheet: '行测', index: 1, patch: { analysis: 'A 项缺主语。' } },
      { sheet: '行测', index: 2, patch: { answer: 'B' } },
    ],
  })

  assert.match(out, /修改「2024国考」2 道题/)
  const questions = mock.state.sets[0].sheets[0].questions
  assert.equal(questions[0].analysis, 'A 项缺主语。')
  assert.equal(questions[1].answer, 'B')
  // 没传的字段保持原样
  assert.equal(questions[0].answer, 'B')
  assert.equal(questions[0].stem, '第一题：没有语病的一项')
  // 一次发布，不是每条一发
  assert.equal(mock.state.publishes.length, 1)
})

test('批量修题：index 越界时整批不写', async (t) => {
  const mock = await startMockServer()
  t.after(mock.close)
  const client = clientFor(mock.url)

  await assert.rejects(
    () =>
      batchUpdateQuestions(client, {
        title: '2024国考',
        updates: [
          { index: 1, patch: { analysis: '第一条' } },
          { index: 99, patch: { analysis: '不存在' } },
        ],
      }),
    /第 99 题不存在/
  )
  assert.equal(mock.state.publishes.length, 0)
})

test('批改：只看错题时，做对的题不出现', async (t) => {
  const mock = await startMockServer()
  t.after(mock.close)
  const client = clientFor(mock.url)

  const out = await readRecord(client, { recordId: 7, wrongOnly: true })
  assert.match(out, /错题 1 道/)
  assert.match(out, /第一题：没有语病的一项/)
  assert.match(out, /你答 C \/ 正确 B/)
  assert.doesNotMatch(out, /第二题：同比增加多少/)
})

test('批量写解析：只重导一次，并说出几道之前是空的', async (t) => {
  const mock = await startMockServer()
  t.after(mock.close)
  const client = clientFor(mock.url)

  const out = await setAnalysis(client, {
    title: '2024国考',
    updates: [
      { sheet: '行测', index: 1, analysis: '解析一' },
      { sheet: '行测', index: 2, analysis: '解析二' },
    ],
  })

  assert.match(out, /2 道题写入解析/)
  assert.match(out, /2 道之前是空白/)
  const questions = mock.state.sets[0].sheets[0].questions
  assert.equal(questions[0].analysis, '解析一')
  assert.equal(questions[1].analysis, '解析二')
  assert.equal(mock.state.publishes.length, 1)
})

/* ------------------------------------------------------------------ 讲解脚本 */

test('讲解：无保存脚本时返回带正确 questionId/指纹的默认草稿，可用 group/paper 定位', async (t) => {
  const mock = await startMockServer()
  t.after(mock.close)
  const client = clientFor(mock.url)

  const out = await getLessonScript(client, { group: '2024国考', paper: '行测', index: 1 })
  assert.match(out, /还没有保存过/)
  assert.match(out, /questionId=101/)
  assert.match(out, /"questionId": 101/)
  assert.match(out, /"stepId": "option_A"/)
  assert.match(out, /"contentVersion": "[a-f0-9]{64}"/)

  mock.state.sets[0].sheets.push({ name: '第二卷', questions: [] })
  const defaultPaper = await getLessonScript(client, { title: '2024国考', index: 1 })
  assert.match(defaultPaper, /行测/)
  assert.match(defaultPaper, /questionId=101/)
  assert.deepEqual(mock.state.lessonGets, [101, 101])
})

test('讲解：按 questionId 读取已保存脚本，GET 元数据不会混入脚本 JSON', async (t) => {
  const mock = await startMockServer()
  t.after(mock.close)
  const client = clientFor(mock.url, 'test-key')
  const q = mock.state.sets[0].sheets[0].questions[0]
  const version = lessonContentFingerprint(q)
  mock.state.lessons.set(101, { ...lessonScriptFor(101, version), updatedAt: 123 })

  const out = await getLessonScript(client, { questionId: 101 })
  assert.match(out, /共用讲解脚本：2 步/)
  assert.match(out, /先读题干/)
  assert.doesNotMatch(out, /"currentContentVersion"/)
  assert.doesNotMatch(out, /"invalidOptionReferences"/)
  assert.deepEqual(mock.state.lessonGets, [101])
})

test('讲解：完整保存只发 questionId+script，带 key 时不轮询确认', async (t) => {
  const mock = await startMockServer()
  t.after(mock.close)
  const client = clientFor(mock.url, 'test-key')
  const q = mock.state.sets[0].sheets[0].questions[0]
  const script = lessonScriptFor(101, lessonContentFingerprint(q))

  const out = await saveLessonScript(client, { questionId: 101, script })
  assert.match(out, /已保存.*questionId=101/)
  assert.equal(mock.state.lessonSaves.length, 1)
  const sent = mock.state.lessonSaves[0]
  assert.equal(sent.hasKey, true)
  assert.deepEqual(Object.keys(sent.body).sort(), ['questionId', 'script'])
  assert.equal(sent.script.questionId, 101)
  assert.equal(sent.script.steps[0].script, '先读题干')
  assert.deepEqual(mock.state.lessonConfirmPolls, [])
  assert.equal(mock.state.lessons.get(101)?.questionId, 101)
})

test('讲解：按 setId+sheet+index 保存时校验 script.questionId 与目标一致', async (t) => {
  const mock = await startMockServer()
  t.after(mock.close)
  const client = clientFor(mock.url, 'test-key')
  const q = mock.state.sets[0].sheets[0].questions[0]
  const wrong = lessonScriptFor(102, lessonContentFingerprint(q))

  await assert.rejects(
    () => saveLessonScript(client, { setId: 1, sheet: '行测', index: 1, script: wrong }),
    /不一致|整体未保存/
  )
  assert.equal(mock.state.lessonSaves.length, 0)
})

test('讲解：重复 stepId、失效 optionKey 和私有字段均在 POST 前整体拒绝', async (t) => {
  const mock = await startMockServer()
  t.after(mock.close)
  const client = clientFor(mock.url, 'test-key')
  const q = mock.state.sets[0].sheets[0].questions[0]
  const version = lessonContentFingerprint(q)

  await assert.rejects(
    () => saveLessonScript(client, {
      questionId: 101,
      script: {
        ...lessonScriptFor(101, version),
        steps: [
          { stepId: 'same', type: 'STEM' },
          { stepId: 'same', type: 'FREE' },
        ],
      },
    }),
    /重复 stepId/
  )
  await assert.rejects(
    () => saveLessonScript(client, {
      questionId: 101,
      script: {
        ...lessonScriptFor(101, version),
        steps: [{ stepId: 'bad', type: 'OPTION', optionKey: 'Z' }],
      },
    }),
    /不存在的选项 Z/
  )
  await assert.rejects(
    () => saveLessonScript(client, {
      questionId: 101,
      script: { ...lessonScriptFor(101, version), bookmarks: ['stem'], earned: 3 },
    }),
    /书签|个人状态|不能通过/
  )
  await assert.rejects(
    () => saveLessonScript(client, {
      questionId: 101,
      script: {
        ...lessonScriptFor(101, version),
        steps: [{ stepId: 'bad id!', type: 'STEM' }],
      },
    }),
    /stepId/
  )
  await assert.rejects(
    () => saveLessonScript(client, {
      questionId: 101,
      script: {
        ...lessonScriptFor(101, version),
        steps: [{ stepId: 'stem', type: 'FREE', meta: { aiSuggestion: '改答案' } }],
      },
    }),
    /嵌套对象.*aiSuggestion|aiSuggestion/
  )
  await assert.rejects(
    () => saveLessonScript(client, {
      questionId: 101,
      script: {
        ...lessonScriptFor(101, version),
        steps: [{ stepId: 'stem', type: 'STEM', strokesJson: '[]' }],
      },
    }),
    /书签和笔迹/
  )
  await assert.rejects(
    () => saveLessonScript(client, {
      questionId: 101,
      answer: 'B',
      script: lessonScriptFor(101, version),
    } as never),
    /不接受个人状态、作答或评分字段：answer/
  )
  assert.equal(mock.state.lessonSaves.length, 0)
  assert.equal(mock.state.lessons.size, 0)
})

test('讲解：非法 questionId 与混用定位在发请求前拒绝', async (t) => {
  const mock = await startMockServer()
  t.after(mock.close)
  const client = clientFor(mock.url, 'test-key')
  const q = mock.state.sets[0].sheets[0].questions[0]
  const script = lessonScriptFor(101, lessonContentFingerprint(q))

  await assert.rejects(
    () => getLessonScript(client, { questionId: 0 }),
    /questionId 必须是正整数/
  )
  await assert.rejects(
    () => getLessonScript(client, { questionId: 101, index: 1 }),
    /不能同时使用/
  )
  await assert.rejects(
    () => saveLessonScript(client, { questionId: 101, index: 1, script }),
    /不能同时使用/
  )
  assert.deepEqual(mock.state.lessonGets, [])
  assert.equal(mock.state.lessonSaves.length, 0)
})

test('讲解：旧 contentVersion 可提交，手机端保存时刷新为当前题目指纹', async (t) => {
  const mock = await startMockServer()
  t.after(mock.close)
  const client = clientFor(mock.url, 'test-key')
  const q = mock.state.sets[0].sheets[0].questions[0]
  const current = lessonContentFingerprint(q)
  mock.state.lessons.set(101, { ...lessonScriptFor(101, 'a'.repeat(64)), updatedAt: 1 })

  const out = await saveLessonScript(client, {
    questionId: 101,
    script: lessonScriptFor(101, 'a'.repeat(64)),
  })
  assert.match(out, /已保存/)
  assert.equal(mock.state.lessonSaves[0].script.contentVersion, 'a'.repeat(64))
  assert.equal(mock.state.lessons.get(101)?.contentVersion, current)
  assert.equal(mock.state.lessons.get(101)?.updatedAt, 1765000000000)
})

test('讲解：无 key 时复用发布确认状态轮询，确认后保存成功', async (t) => {
  const mock = await startMockServer()
  t.after(mock.close)
  const client = clientFor(mock.url)
  const q = mock.state.sets[0].sheets[0].questions[0]
  mock.state.lessonNeedConfirm = true
  const script = lessonScriptFor(101, lessonContentFingerprint(q))

  const out = await saveLessonScript(client, { questionId: 101, script })
  assert.match(out, /已保存/)
  assert.equal(mock.state.lessonSaves[0].hasKey, false)
  assert.deepEqual(mock.state.lessonConfirmPolls, ['lesson-confirm-1', 'lesson-confirm-1'])
  assert.equal(mock.state.lessons.get(101)?.updatedAt, 1765000000001)
})
