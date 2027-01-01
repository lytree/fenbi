import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import * as server from '../shared/api/server-api'
import EssayConfigurationPane from '../components/editor/EssayConfigurationPane'

const session = { baseUrl: 'https://example.test', identifier: 'test', token: 'synthetic', expiresAt: 0 }
const current = {
  draftRev: 0, paperRev: 2, paperContentRev: 3, durationMinutes: 120, configuration: null,
  stale: false, publishedRevision: null, publishedStale: false, readyToPublish: false, issues: [],
  questions: [{ gid: 'q1', rev: 4, position: 0, type: 'subjective', score: 20, stem: 'Synthetic stem' }],
}
beforeEach(() => { vi.spyOn(server, 'loadServerSession').mockReturnValue(session) })
afterEach(() => { vi.restoreAllMocks() })

it('manually configures materials and question with optional references empty, saves then publishes private snapshot only', async () => {
  const send = vi.spyOn(server, 'request').mockImplementation(async (_, suffix, init) => {
    if (suffix.endsWith('/configuration') && init?.method === 'PUT') {
      const body = JSON.parse(String(init.body))
      expect(body.baseDraftRev).toBe(0)
      expect(body.baseRev).toBe(2)
      expect(body.configuration.questions[0]).toMatchObject({
        gid: 'q1', revision: 4, fullCentipoints: 2000, kind: 'application', minWords: 0, maxWords: 300, formatHint:'通知标题、正文、落款、日期',answerFormat:'notice-v1',
        rubric: [], referenceAnswers: [],
      })
      const m = body.configuration.materials[0]
      expect(m.title).toBe('人工材料')
      expect(m.paragraphs[0].text).toBe('人工填写的第一段')
      expect(m.paragraphIds).toEqual([m.paragraphs[0].id])
      expect(body.configuration.questions[0].materialGids).toEqual([m.gid])
      return { draftRev: 1, readyToPublish: true, issues: [] }
    }
    if (suffix.endsWith('/publish')) {
      expect(JSON.parse(String(init?.body))).toEqual({ schemaVersion: 1, baseRev: 2, baseDraftRev: 1 })
      return { publishedRevision: 1, learningEnabled: false }
    }
    return structuredClone(current)
  })
  const wrapper = mount(EssayConfigurationPane, { props: { paperGid: 'paper' } })
  expect(send).not.toHaveBeenCalled()
  const button = (label: string) => wrapper.findAll('button').find(b => b.text() === label)!
  const field = (label: string) => wrapper.findAll('label').find(l => l.text().startsWith(label))!
  await button('配置申论训练').trigger('click'); await flushPromises()
  expect(button('发布申论配置快照').attributes('disabled')).toBeDefined()
  await button('添加材料').trigger('click')
  await field('材料 1 标题').get('input').setValue('人工材料')
  await button('添加段落').trigger('click')
  await field('第 1 段').get('textarea').setValue('人工填写的第一段')
  await field('申论题型').get('select').setValue('application')
  await wrapper.get('textarea[aria-label="公开格式要求"]').setValue('通知标题、正文、落款、日期')
  await wrapper.get('select[aria-label="答案输入格式"]').setValue('notice-v1')
  await field('最少字数').get('input').setValue('0')
  await field('最多字数').get('input').setValue('300')
  const link = wrapper.get('select[aria-label="添加关联材料"]')
  await link.setValue(link.findAll('option')[1].attributes('value'))
  await button('保存草稿并检查').trigger('click'); await flushPromises()
  expect(button('发布申论配置快照').attributes('disabled')).toBeUndefined()
  await button('发布申论配置快照').trigger('click'); await flushPromises()
  expect(wrapper.text()).toContain('正式训练入口尚未开放')
  expect(send.mock.calls.map(c => c[1])).toEqual([
    '/v1/editor/papers/paper/essay/configuration', '/v1/editor/papers/paper/essay/configuration', '/v1/editor/papers/paper/essay/publish',
  ])
  wrapper.unmount()
})

it('stale version is not silently rebound or saved, explicit rebase is required', async () => {
  const send = vi.spyOn(server, 'request').mockImplementation(async (_, suffix, init) => {
    if (init?.method === 'PUT') {
      const body = JSON.parse(String(init.body))
      expect(body.configuration.revision).toBe(3)
      expect(body.configuration.questions[0].revision).toBe(4)
      expect(body.configuration.questions[0].kind).toBe('analysis')
      return { draftRev: 3, readyToPublish: false, issues: [{ field: 'materials', code: 'MISSING_PARAGRAPH_BODY' }] }
    }
    expect(suffix.endsWith('/configuration')).toBe(true)
    return { ...current, draftRev: 2, stale: true,
      configuration: { gid: 'paper', revision: 2, durationMinutes: 120, materials: [],
        questions: [{ gid: 'q1', revision: 3, kind: 'analysis', materialGids: [], minWords: 0, maxWords: 400, fullCentipoints: 2000 }] },
    }
  })
  const wrapper = mount(EssayConfigurationPane, { props: { paperGid: 'paper' } })
  const button = (label: string) => wrapper.findAll('button').find(b => b.text() === label)!
  await button('配置申论训练').trigger('click'); await flushPromises()
  expect(send).toHaveBeenCalledTimes(1)
  expect(button('保存草稿并检查').attributes('disabled')).toBeDefined()
  await button('核对后绑定当前题面').trigger('click')
  expect(button('保存草稿并检查').attributes('disabled')).toBeUndefined()
  await button('保存草稿并检查').trigger('click'); await flushPromises()
  expect(wrapper.text()).toContain('请补齐材料正文')
  expect(button('发布申论配置快照').attributes('disabled')).toBeDefined()
  wrapper.unmount()
})