import { describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import App from '../App'
import { state, ui } from '../store'

const QUESTION = (stem: string, extra: Record<string, unknown> = {}) => ({
  type: 'single', subject: '言语理解', material: '', images: '', stem,
  options: [{ key: 'A', text: '选项一' }, { key: 'B', text: '选项二' }],
  answer: 'B', analysis: '', knowledge: '', difficulty: '', region: '', source: '',
  year: '', score: 1, keywords: '', ...extra,
})

const SETS = { sets: [{ id: 1, title: '2024国考', source: '导入', paperCount: 1, questionCount: 3, missingAnswers: 0, editable: true, papers: [{ id: 11, name: '行测', questionCount: 3, missingAnswers: 0 }] }], questionTotal: 3, paperTotal: 1 }
const PAPER = { id: 1, title: '2024国考', questionCount: 3, missingAnswers: 0, sheets: [{ id: 11, name: '行测', questions: [
  QUESTION('第一题：没有语病的一项', { id: 101 }),
  QUESTION('第二题：同比增加多少', { id: 102, material: '2025年1—2月，总收入5280.0亿元。', subject: '资料分析' }),
  QUESTION('第三题：占比约多少', { id: 103, material: '2025年1—2月，总收入5280.0亿元。', subject: '资料分析' }),
] }] }

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })

describe('tmp', () => {
  it('capture error', async () => {
    ui.waitingId = null
    ui.waitingKind = null
    ui.modal = null
    ui.busy = false
    const fn = vi.fn(async (input: any) => {
      const url = String(input)
      if (url.startsWith('/api/papers')) return json(SETS)
      if (url.startsWith('/api/paper')) return json(PAPER)
      if (url.startsWith('/api/versions')) return json({ versions: [] })
      if (url.startsWith('/api/records')) return json({ records: [], total: 0 })
      if (url.startsWith('/api/resources')) return json({ setId: 1, dir: 'images/1', files: [] })
      return json({}, 404)
    })
    vi.stubGlobal('fetch', fn)
    Object.defineProperty(window, 'innerWidth', { configurable: true, writable: true, value: 1440 })

    const errors: unknown[] = []
    const wrapper = mount(App, {
      attachTo: document.body,
      global: {
        config: {
          errorHandler: (err) => { errors.push(err) },
          warnHandler: (msg) => { errors.push(new Error('WARN ' + msg)) },
        },
      },
    })
    await flushPromises()

    await wrapper.find('[data-view="material"]').trigger('click')
    await flushPromises()

    await wrapper.find('.mb-text').setValue('甲')
    await flushPromises()

    console.log('CAPTURED', errors.map((e) => (e instanceof Error ? e.stack : String(e))))
    expect(true).toBe(true)
    wrapper.unmount()
  })
})
