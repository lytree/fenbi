import { beforeEach, describe, expect, it } from 'vitest'
import { blankQuestion, serialize, setSheetMetadata, state, TYPE_LABEL } from '../store'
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

  it('批量修改卷种/年份/地区只动元数据，不碰题目与 profile/configJson', () => {
    const q = { ...blankQuestion('single'), stem: '保留题目' }
    state.paper = {
      id: 3,
      name: '学科卷',
      sheets: [
        { id: 8, name: '卷一', profile: 'XINGCE', configJson: '{"duration":30}', questions: [q] },
        { id: 9, name: '卷二', profile: 'GENERAL', questions: [] },
      ],
    }
    setSheetMetadata(0, { sourceKind: 'real', examYear: ' 2024 ', examRegion: '国考' }, true)

    const sheets = state.paper!.sheets
    for (const sheet of sheets) {
      expect(sheet.sourceKind).toBe('real')
      expect(sheet.examYear).toBe('2024')
      expect(sheet.examRegion).toBe('国考')
    }
    expect(sheets[0].profile).toBe('XINGCE')
    expect(sheets[0].configJson).toBe('{"duration":30}')
    expect(sheets[0].questions[0].stem).toBe('保留题目')
    const [wire] = serialize()
    expect(wire.sourceKind).toBe('real')
    expect(wire.examYear).toBe('2024')
    expect(wire.examRegion).toBe('国考')
    expect(wire.profile).toBe('XINGCE')
    expect(wire.configJson).toBe('{"duration":30}')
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
