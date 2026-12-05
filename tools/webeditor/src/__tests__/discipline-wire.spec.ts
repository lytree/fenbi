import { beforeEach, describe, expect, it } from 'vitest'
import { blankQuestion, serialize, state, TYPE_LABEL } from '../store'
import type { EditorPaper } from '../types'

describe('新学科字段的网页往返', () => {
  beforeEach(() => {
    state.sheet = 0
    state.paper = null
  })

  it('题型选项包含 match/order', () => {
    expect(TYPE_LABEL.match).toBe('配对题')
    expect(TYPE_LABEL.order).toBe('排序题')
  })

  it('serialize 保留规格、旧字段、profile/configJson 和未知字段', () => {
    const question = {
      ...blankQuestion('match'),
      stem: '配对',
      responseSpec: '{"version":1,"expectedCount":2}',
      gradingSpec: { version: 1, mode: 'auto' },
      responseJson: '{"version":1}',
      futureQuestion: { keep: true },
    }
    const paper: EditorPaper = {
      id: 3,
      name: '学科卷',
      sheets: [{
        id: 8,
        name: '卷一',
        profile: 'XINGCE',
        configJson: '{"duration":30}',
        futureSheet: 42,
        questions: [question],
      }],
    }
    state.paper = paper
    const [sheet] = serialize()
    expect(sheet.profile).toBe('XINGCE')
    expect(sheet.configJson).toBe('{"duration":30}')
    expect(sheet.futureSheet).toBe(42)
    expect(sheet.questions[0].responseSpec).toBe('{"version":1,"expectedCount":2}')
    expect(sheet.questions[0].gradingSpec).toEqual({ version: 1, mode: 'auto' })
    expect(sheet.questions[0].responseJson).toBe('{"version":1}')
    expect(sheet.questions[0].futureQuestion).toEqual({ keep: true })
    expect('_uid' in sheet.questions[0]).toBe(false)
    expect('_issues' in sheet.questions[0]).toBe(false)
  })
})
