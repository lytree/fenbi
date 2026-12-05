import { beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import LessonEditor from '../components/LessonEditor'
import { ui } from '../store'
import { clearAllLessonDrafts } from '../lesson-draft'
import { UNKNOWN_CONTENT_VERSION, type LessonScript } from '../lesson'

const q: any = {
  _uid: 9001,
  id: 7,
  type: 'single',
  subject: '',
  material: '',
  images: '',
  stem: '题干',
  options: [{ key: 'A', text: '甲' }, { key: 'B', text: '乙' }],
  answer: 'A',
  analysis: '解析',
  knowledge: '',
  difficulty: '',
  region: '',
  source: '',
  year: '',
  score: 1,
  keywords: '',
  optionLayout: '',
}

function savedScript(): LessonScript {
  return {
    version: 1,
    questionId: 7,
    contentVersion: 'a'.repeat(64),
    updatedAt: 1,
    steps: [
      {
        stepId: 'stem', type: 'STEM', title: '题目', text: '题干', optionKey: '',
        showAnswer: false, showMaterial: true, isKeyPoint: false, hidden: false, script: '',
      },
      {
        stepId: 'option_A', type: 'OPTION', title: '选项 A', text: '', optionKey: 'A',
        showAnswer: false, showMaterial: false, isKeyPoint: false, hidden: false, script: '',
      },
    ],
  }
}

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  })
}

const fieldValue = (node: any) => (node.element as HTMLInputElement).value

function settleConfirm(ok: boolean) {
  const modal = ui.modal
  if (modal?.kind !== 'confirm') throw new Error(`expected confirm modal, got ${modal?.kind ?? 'null'}`)
  modal.resolve(ok)
  ui.modal = null
}

let fetchMock: ReturnType<typeof vi.fn>
let getScript: LessonScript | null
let posts: { questionId: number; script: LessonScript }[]

beforeEach(() => {
  clearAllLessonDrafts()
  ui.modal = null
  ui.waitingId = null
  ui.waitingKind = null
  ui.busy = false
  getScript = savedScript()
  posts = []
  fetchMock = vi.fn(async (input: any, init?: RequestInit) => {
    const url = String(input)
    if (url.startsWith('/api/lesson/script') && (!init?.method || init.method === 'GET')) {
      return json({
        script: getScript,
        currentContentVersion: 'b'.repeat(64),
        invalidOptionReferences: [],
      })
    }
    if (url === '/api/lesson/script' && init?.method === 'POST') {
      const body = JSON.parse(String(init.body))
      posts.push(body)
      return json({
        ok: true,
        script: { ...body.script, contentVersion: 'b'.repeat(64), updatedAt: 99 },
      })
    }
    return json({ error: `unexpected ${url}` }, 404)
  })
  vi.stubGlobal('fetch', fetchMock)
})

describe('LessonEditor', () => {
  it('读取已保存脚本并提供全部结构化字段和四个开关', async () => {
    const wrapper = mount(LessonEditor, { props: { question: q, initiallyOpen: true } })
    await flushPromises()

    const steps = wrapper.findAll('.lesson-step')
    expect(steps).toHaveLength(2)
    expect(fieldValue(steps[0].find('.ls-title'))).toBe('题目')
    expect(steps[0].findAll('input[type="checkbox"]')).toHaveLength(4)
    expect(steps[0].find('select').element.value).toBe('STEM')
    // contentVersion 与手机当前指纹不同：明确显示失效 / 变更警告，不自动重写。
    expect(wrapper.find('[data-lesson-warning="version"]').text()).toContain('题目内容已更新')
    expect(steps[0].find('textarea[placeholder*="不会改写题目原文"]').exists()).toBe(true)
    wrapper.unmount()
  })

  it('新增、复制、上移 / 下移、隐藏和删除都有按钮且改变有序步骤', async () => {
    getScript = null
    const wrapper = mount(LessonEditor, { props: { question: q, initiallyOpen: true } })
    await flushPromises()
    // null 时前端生成默认大纲：stem / A / B / answer / analysis。
    expect(wrapper.findAll('.lesson-step')).toHaveLength(5)

    await wrapper.find('[data-lesson-act="add"]').trigger('click')
    expect(wrapper.findAll('.lesson-step')).toHaveLength(6)
    const newIndex = 5
    const newStep = wrapper.findAll('.lesson-step')[newIndex]
    await newStep.find('.ls-title').setValue('最后一步')
    await newStep.findAll('textarea')[1].setValue('这是讲稿')

    const copyButton = newStep.findAll('.ls-actions button').find(b => b.text() === '复制')!
    await copyButton.trigger('click')
    expect(wrapper.findAll('.lesson-step')).toHaveLength(7)
    expect(fieldValue(wrapper.findAll('.ls-title')[6])).toBe('最后一步')
    expect(wrapper.findAll('.lesson-step')[6].attributes('data-lesson-step')).not.toBe(
      wrapper.findAll('.lesson-step')[5].attributes('data-lesson-step'),
    )

    // 上移：第 7 步到第 6 步；下移再回来。
    const up = wrapper.findAll('.lesson-step')[6].findAll('.ls-actions button')[0]
    await up.trigger('click')
    expect(fieldValue(wrapper.findAll('.ls-title')[5])).toBe('最后一步')
    const down = wrapper.findAll('.lesson-step')[5].findAll('.ls-actions button')[1]
    await down.trigger('click')
    expect(fieldValue(wrapper.findAll('.ls-title')[6])).toBe('最后一步')

    // 隐藏开关同时更新 hidden 和卡片样式。
    const hiddenChecks = wrapper.findAll('.lesson-step')[6].findAll('input[type="checkbox"]')
    await hiddenChecks[3].setValue(true)
    expect(wrapper.findAll('.lesson-step')[6].classes()).toContain('hidden')

    // 删除需确认；取消时保留，确认后才移除。
    const deleteButton = wrapper.findAll('.lesson-step')[6].findAll('.ls-actions button')
      .find(b => b.text() === '删除')!
    await deleteButton.trigger('click')
    expect(ui.modal?.kind).toBe('confirm')
    expect(wrapper.findAll('.lesson-step')).toHaveLength(7)
    settleConfirm(false)
    await flushPromises()
    expect(wrapper.findAll('.lesson-step')).toHaveLength(7)

    await deleteButton.trigger('click')
    settleConfirm(true)
    await flushPromises()
    expect(wrapper.findAll('.lesson-step')).toHaveLength(6)
    wrapper.unmount()
  })

  it('恢复默认大纲必须确认，确认后只替换步骤草稿', async () => {
    const wrapper = mount(LessonEditor, { props: { question: q, initiallyOpen: true } })
    await flushPromises()
    await wrapper.find('[data-lesson-act="restore"]').trigger('click')
    expect(ui.modal?.kind).toBe('confirm')
    expect(ui.modal?.message).toContain('个人书签、播放进度和笔迹')
    settleConfirm(true)
    await flushPromises()
    expect(wrapper.findAll('.lesson-step')).toHaveLength(5)
    expect(fieldValue(wrapper.findAll('.ls-title')[0])).toBe('题目')
    expect(posts).toHaveLength(0)
    wrapper.unmount()
  })

  it('保存只 POST questionId/script，剥离个人状态且不碰答案、解析或 grading', async () => {
    const wrapper = mount(LessonEditor, { props: { question: q, initiallyOpen: true } })
    await flushPromises()
    // 通过真实输入修改讲稿，不依赖组件内部状态。
    const firstScript = wrapper.findAll('.lesson-step')[0].findAll('textarea')[1]
    await firstScript.setValue('先读题，再看选项')
    await wrapper.find('[data-lesson-act="save"]').trigger('click')
    await flushPromises()

    expect(posts).toHaveLength(1)
    expect(posts[0].questionId).toBe(7)
    expect(posts[0].script.steps[0].script).toBe('先读题，再看选项')
    expect(posts[0].script).not.toHaveProperty('bookmarks')
    expect(posts[0].script).not.toHaveProperty('currentStep')
    expect(posts[0].script).not.toHaveProperty('viewedStepIds')
    expect(posts[0].script).not.toHaveProperty('strokes')
    expect(posts[0].script).not.toHaveProperty('currentContentVersion')
    expect(posts[0].script).not.toHaveProperty('invalidOptionReferences')
    expect(posts[0].script.steps[0]).not.toHaveProperty('bookmarks')
    expect(posts[0].script.steps[0]).not.toHaveProperty('strokes')
    expect(q.answer).toBe('A')
    expect(q.analysis).toBe('解析')
    expect(q.gradingSpec).toBeUndefined()
    expect(wrapper.find('.lesson-status.ok').text()).toContain('已保存')
    wrapper.unmount()
  })

  it('网页收到 needConfirm 后沿用现有确认轮询，approved 才提示保存成功', async () => {
    let statusPolls = 0
    fetchMock.mockImplementation(async (input: any, init?: RequestInit) => {
      const url = String(input)
      if (url.startsWith('/api/lesson/script') && (!init?.method || init.method === 'GET')) {
        return json({ script: getScript })
      }
      if (url === '/api/lesson/script' && init?.method === 'POST') {
        const body = JSON.parse(String(init.body))
        posts.push(body)
        return json({ needConfirm: true, requestId: 'lesson-1', title: '第 7 题讲解', detail: '', ttlSec: 60 })
      }
      if (url.startsWith('/api/publish/status')) {
        statusPolls += 1
        if (statusPolls === 1) return json({ status: 'pending' })
        return json({
          status: 'approved',
          result: { ok: true, script: { ...posts[0].script, contentVersion: 'b'.repeat(64), updatedAt: 100 } },
        })
      }
      return json({ error: `unexpected ${url}` }, 404)
    })
    const wrapper = mount(LessonEditor, { props: { question: q, initiallyOpen: true } })
    await flushPromises()
    await wrapper.find('[data-lesson-act="save"]').trigger('click')
    await flushPromises()
    expect(posts).toHaveLength(1)
    expect(ui.waitingId).toBe('lesson-1')
    expect(ui.modal?.kind).toBe('waiting')
    // 首次 pending 后会等 1.2s；这里只等一次真实轮询间隔，避免引入全文件假定时器。
    await new Promise(resolve => setTimeout(resolve, 1300))
    await flushPromises()
    expect(ui.waitingId).toBeNull()
    expect(wrapper.find('.lesson-status.ok').text()).toContain('已保存')
    wrapper.unmount()
  })

  it('非法 optionKey 阻止发送并保留错误；保存失败也保留草稿', async () => {
    const wrapper = mount(LessonEditor, { props: { question: q, initiallyOpen: true } })
    await flushPromises()
    const optionInput = wrapper.findAll('.lesson-step')[1].find('input[aria-label*="optionKey"]')
    await optionInput.setValue('Z')
    await wrapper.find('[data-lesson-act="save"]').trigger('click')
    await flushPromises()
    expect(posts).toHaveLength(0)
    expect(wrapper.find('[data-lesson-errors]').text()).toContain('不存在的选项 Z')
    expect(wrapper.findAll('.lesson-step')).toHaveLength(2)

    fetchMock.mockImplementationOnce(async (input: any, init?: RequestInit) => {
      if (init?.method === 'POST') {
        posts.push(JSON.parse(String(init.body)))
        return json({ error: '手机拒绝保存' }, 400)
      }
      return json({ error: `unexpected ${String(input)}` }, 404)
    })
    await optionInput.setValue('A')
    await wrapper.find('[data-lesson-act="save"]').trigger('click')
    await flushPromises()
    expect(posts).toHaveLength(1)
    expect(wrapper.find('.lesson-status.error').text()).toContain('手机拒绝保存')
    expect(fieldValue(wrapper.findAll('.ls-title')[0])).toBe('题目')
    wrapper.unmount()
  })

  it('未发布题目只生成可编辑草稿，不发 GET/POST；已有草稿跨折叠保留', async () => {
    const newQ = { ...q, _uid: 9002, id: undefined }
    const wrapper = mount(LessonEditor, { props: { question: newQ } })
    await wrapper.find('[data-lesson-act="toggle"]').trigger('click')
    await flushPromises()
    expect(wrapper.text()).toContain('还没有发布到手机')
    expect(fetchMock).not.toHaveBeenCalled()
    await wrapper.find('[data-lesson-act="add"]').trigger('click')
    const title = wrapper.findAll('.ls-title').at(-1)!
    await title.setValue('临时草稿')

    await wrapper.find('[data-lesson-act="toggle"]').trigger('click')
    expect(wrapper.findAll('.lesson-step')).toHaveLength(0)
    await wrapper.find('[data-lesson-act="toggle"]').trigger('click')
    expect(fieldValue(wrapper.findAll('.ls-title').at(-1))).toBe('临时草稿')
    expect(wrapper.find('.lesson-unsaved').exists()).toBe(true)
    wrapper.unmount()
  })

  it('contentVersion 缺失的新脚本使用 64 位占位指纹且可通过本地结构校验', async () => {
    getScript = null
    const wrapper = mount(LessonEditor, { props: { question: q, initiallyOpen: true } })
    await flushPromises()
    await wrapper.find('[data-lesson-act="save"]').trigger('click')
    await flushPromises()
    // GET 可能返回手机当前指纹；保存前沿用它。没有当前指纹时才使用 64 位占位。
    expect(posts[0].script.contentVersion).toMatch(/^[a-f0-9]{64}$/)
    expect([UNKNOWN_CONTENT_VERSION, 'b'.repeat(64)]).toContain(posts[0].script.contentVersion)
    wrapper.unmount()
  })
})
