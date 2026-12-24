import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'

const api = vi.hoisted(() => ({
  context: vi.fn(),
  paper: vi.fn(),
  record: vi.fn(),
  script: vi.fn(),
  load: vi.fn(),
  save: vi.fn(),
  libraries: vi.fn(),
  sets: vi.fn(),
  papers: vi.fn(),
  records: vi.fn(),
}))

vi.mock('../features/annotation/annotation-api', () => ({
  loadAnnotationContext: api.context,
  loadAnnotationPaper: api.paper,
  loadAnnotationRecord: api.record,
  loadAnnotationScript: api.script,
  loadAnnotation: api.load,
  saveAnnotation: api.save,
  conflictDetails: () => null,
  errorMessage: (e: unknown) => e instanceof Error ? e.message : '失败',
  isConflict: () => false,
}))

vi.mock('../shared/api/server-api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../shared/api/server-api')>()
  return {
    ...actual,
    loadServerSession: () => ({ baseUrl: 'http://localhost', token: 't', identifier: 'teacher' }),
    serverLibraries: api.libraries,
    serverSets: api.sets,
    serverPapers: api.papers,
    serverRecords: api.records,
  }
})

import AnnotationWorkbench from '../features/annotation/AnnotationWorkbench'
import { emptyDoc, paperWhiteboardScope, scopeKey, WHITEBOARD_HEIGHT } from '../features/annotation/annotation-model'

const question = {
  gid: 'q1', paperGid: 'p1', position: 0, type: 'single', stem: '题干', material: '',
  options: [{ key: 'A', text: '甲' }, { key: 'B', text: '乙' }], answer: 'B',
  analysis: '解析', knowledge: '', keywords: '', score: 5, rev: 1,
}

describe('AnnotationWorkbench 加载与自动保存', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    vi.useFakeTimers()
    class ResizeObserverStub {
      observe() {}
      disconnect() {}
      unobserve() {}
    }
    vi.stubGlobal('ResizeObserver', ResizeObserverStub)
    Object.defineProperty(HTMLElement.prototype, 'setPointerCapture', {
      configurable: true, value: vi.fn(),
    })
    Object.defineProperty(HTMLElement.prototype, 'releasePointerCapture', {
      configurable: true, value: vi.fn(),
    })
    Object.defineProperty(HTMLElement.prototype, 'hasPointerCapture', {
      configurable: true, value: () => true,
    })
    Object.defineProperty(window, 'requestAnimationFrame', {
      configurable: true, writable: true,
      value: (callback: FrameRequestCallback) => window.setTimeout(() => callback(0), 0),
    })
    const context2d = new Proxy({}, {
      get: (target, property) => {
        if (property === 'canvas') return null
        return property in target ? Reflect.get(target, property) : vi.fn()
      },
      set: (target, property, value) => Reflect.set(target, property, value),
    })
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(context2d as unknown as CanvasRenderingContext2D)
    window.history.replaceState(null, '', '/web/?annotation=1&paperGid=p1&questionGid=q1')
    localStorage.clear()
    api.context.mockResolvedValue({ paperGid: 'p1', paperName: '卷', fingerprints: {} })
    api.paper.mockResolvedValue({ gid: 'p1', name: '卷', questions: [question] })
    api.script.mockResolvedValue({ script: null })
    api.load.mockResolvedValue({ annotation: null, rev: 0, updatedAt: 0 })
    api.save.mockImplementation(async (_scope, payload, baseRev) => ({
      ok: true, annotation: { id: 'a1', rev: baseRev + 1, payload }, rev: baseRev + 1, updatedAt: 1,
    }))
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it('悬浮栏默认隐藏，鼠标移出、点按超时或返回题面时隐藏', async () => {
    const wrapper = mount(AnnotationWorkbench, { attachTo: document.body })
    await flushPromises()
    const footer = wrapper.get('.awb-footer')
    const visible = () => footer.classes().includes('is-visible')
    expect(visible()).toBe(false)
    await footer.trigger('pointerenter', { pointerType: 'mouse' })
    expect(visible()).toBe(true)
    await footer.trigger('pointerleave', { pointerType: 'mouse' })
    expect(visible()).toBe(false)
    await footer.trigger('click')
    expect(visible()).toBe(true)
    await vi.advanceTimersByTimeAsync(3000)
    expect(visible()).toBe(false)
    await footer.trigger('click')
    await wrapper.get('.awb-viewport').trigger('pointerdown')
    expect(visible()).toBe(false)
    wrapper.unmount()
  })

  it('默认只读，打开标记后可绘制，指针抬笔自动保存且不被代理比较卡住', async () => {
    const wrapper = mount(AnnotationWorkbench, { attachTo: document.body })
    await flushPromises()
    await nextTick()
    expect(api.load).toHaveBeenCalledTimes(1)
    expect(wrapper.text()).toContain('本页无批注')
    const canvas = wrapper.get('canvas')
    expect(canvas.element).toBeInstanceOf(HTMLCanvasElement)

    const rect = { left: 0, top: 0, width: 1000, height: 720 }
    vi.spyOn(canvas.element, 'getBoundingClientRect').mockReturnValue(rect as DOMRect)
    const pointer = (type: string, x: number, y: number) => {
      const event = new PointerEvent(type, {
        bubbles: true, cancelable: true, pointerId: 7, button: 0, clientX: x, clientY: y,
      })
      Object.defineProperty(event, 'currentTarget', { value: canvas.element })
      canvas.element.dispatchEvent(event)
    }
    expect(wrapper.find('.awb-tools').exists()).toBe(false)
    expect(wrapper.find('.awb-catalog').exists()).toBe(false)
    expect(canvas.classes()).toContain('tool-browse')
    pointer('pointerdown', 100, 100)
    pointer('pointerup', 100, 100)
    expect(api.save).not.toHaveBeenCalled()
    await wrapper.get('.awb-mark').trigger('click')
    expect(canvas.classes()).toContain('tool-pen')
    pointer('pointerdown', 100, 100)
    pointer('pointermove', 160, 140)
    pointer('pointerup', 220, 180)
    await nextTick()
    expect(wrapper.text()).toContain('有未同步批注')

    await vi.advanceTimersByTimeAsync(900)
    await flushPromises()
    expect(api.save).toHaveBeenCalledTimes(1)
    expect(api.save.mock.calls[0][2]).toBe(0)
    const payload = api.save.mock.calls[0][1] as { strokes: unknown[] }
    expect(payload.strokes).toHaveLength(1)
    expect(wrapper.text()).toContain('已自动保存')
    for (const title of ['直线', '箭头', '矩形', '椭圆']) {
      await wrapper.get(`button[title="${title}"]`).trigger('click')
      pointer('pointerdown', 100, 100)
      pointer('pointermove', 130, 130)
      pointer('pointerup', 200, 200)
    }
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))
    await nextTick()
    expect(wrapper.find('.awb-tools').exists()).toBe(false)
    expect(canvas.classes()).toContain('tool-browse')
    await vi.advanceTimersByTimeAsync(900)
    await flushPromises()
    const saved = api.save.mock.calls.at(-1)![1] as { strokes: { tool: string; points: number[][] }[] }
    expect(saved.strokes.map(s => s.points.length).slice(1)).toEqual([2, 8, 8, 65])
    expect(saved.strokes.every(s => s.tool === 'pen')).toBe(true)
    expect(saved.strokes[1].points[1]).toEqual([0.2, 200 / 720])
    wrapper.unmount()
  })
  it('试卷白板独立保存，跨题切换保留同一白板，重开两份题页与白板互不影响', async () => {
    const question2 = { ...question, gid: 'q2', position: 1, stem: '另一题' }
    api.paper.mockResolvedValue({ gid: 'p1', name: '卷', questions: [question, question2] })
    const stored = new Map<string, { payload: ReturnType<typeof emptyDoc>; rev: number }>()
    api.load.mockImplementation(async scope => {
      const row = stored.get(scopeKey(scope))
      return { annotation: row ? { id: 'saved', ...row } : null, rev: row?.rev ?? 0, updatedAt: 0 }
    })
    api.save.mockImplementation(async (scope, payload, baseRev) => {
      const row = { payload: JSON.parse(JSON.stringify(payload)), rev: baseRev + 1 }
      stored.set(scopeKey(scope), row)
      return { ok: true, annotation: { id: 'saved', ...row }, rev: row.rev, updatedAt: 1 }
    })
    let wrapper = mount(AnnotationWorkbench, { attachTo: document.body })
    await flushPromises()
    const press = async (canvas: HTMLCanvasElement, x: number, y: number) => {
      const rect = { left: 0, top: 0, width: 1000, height: WHITEBOARD_HEIGHT }
      vi.spyOn(canvas, 'getBoundingClientRect').mockReturnValue(rect as DOMRect)
      for (const type of ['pointerdown', 'pointerup']) {
        canvas.dispatchEvent(new PointerEvent(type, { bubbles: true, cancelable: true, pointerId: 7, button: 0, clientX: x, clientY: y }))
      }
      await nextTick()
    }
    const boardButton = () => wrapper.get('.awb-whiteboard-trigger')
    expect(wrapper.find('.awb-whiteboard').exists()).toBe(false)
    // 在题一先画独立批注。
    await wrapper.get('.awb-mark').trigger('click')
    await press(wrapper.get('.awb-viewport canvas').element as HTMLCanvasElement, 111, 100)
    await vi.advanceTimersByTimeAsync(900)
    expect(api.save.mock.calls[0][0]).toMatchObject({ paperGid: 'p1', questionGid: 'q1' })
    await boardButton().trigger('click')
    await flushPromises()
    expect(wrapper.get('.awb-whiteboard').text()).toContain('本卷独立批注')
    expect(wrapper.get('.awb-viewport canvas').classes()).toContain('tool-browse')
    expect(wrapper.get('.awb-whiteboard canvas').classes()).toContain('tool-pen')
    const boardScope = paperWhiteboardScope('p1')!
    expect(api.load.mock.calls.at(-1)![0]).toEqual(boardScope)
    await press(wrapper.get('.awb-whiteboard canvas').element as HTMLCanvasElement, 320, 150)
    await vi.advanceTimersByTimeAsync(900)
    expect(api.save.mock.calls.at(-1)![0]).toEqual(boardScope)
    expect(stored.get(scopeKey(boardScope))!.payload).toMatchObject({ canvas: { height: WHITEBOARD_HEIGHT }, strokes: [{ points: [[0.32, 150 / WHITEBOARD_HEIGHT]] }] })
    const next = wrapper.get('[aria-label=白板中切换下一题]')
    await next.trigger('click')
    await flushPromises()
    expect(wrapper.text()).toContain('另一题')
    expect(wrapper.find('.awb-whiteboard').exists()).toBe(true)
    expect(api.load.mock.calls.filter(([s]) => scopeKey(s) === scopeKey(boardScope))).toHaveLength(1)
    await press(wrapper.get('.awb-whiteboard canvas').element as HTMLCanvasElement, 400, 120)
    await vi.advanceTimersByTimeAsync(900)
    expect(stored.get(scopeKey(boardScope))!.payload.strokes).toHaveLength(2)
    expect(stored.size).toBe(2) // 仅题一和整卷白板写入；题二未写入
    await wrapper.get('.awb-whiteboard-head button[aria-expanded="true"]').trigger('click')
    expect(wrapper.find('.awb-whiteboard').exists()).toBe(false)
    expect(wrapper.get('.awb-viewport canvas').classes()).toContain('tool-pen')
    wrapper.unmount()
    // 从同卷题二重开，应读取原白板 rev 并继续添加。
    api.load.mockClear(); api.save.mockClear()
    wrapper = mount(AnnotationWorkbench, { attachTo: document.body })
    await flushPromises()
    await boardButton().trigger('click')
    await flushPromises()
    expect(wrapper.get('.awb-whiteboard').text()).not.toContain('使用下方标记工具')
    await press(wrapper.get('.awb-whiteboard canvas').element as HTMLCanvasElement, 500, 180)
    await vi.advanceTimersByTimeAsync(900)
    expect(api.save.mock.calls[0][0]).toEqual(boardScope)
    expect(api.save.mock.calls[0][2]).toBe(2)
    expect(stored.get(scopeKey(boardScope))!.payload.strokes).toHaveLength(3)
    expect(stored.get(scopeKey(boardScope))!.payload.strokes.map(x => x.points[0][0])).toEqual([.32, .4, .5])
    expect(scopeKey(paperWhiteboardScope('p2')!)).not.toBe(scopeKey(boardScope))
    wrapper.unmount()
  })

  it('快速白板开合时，晚返回的题页批注仍可读取，且不覆盖白板', async () => {
    let finish!: (value: unknown) => void
    api.load.mockImplementation(scope => scope.questionGid === 'q1'
      ? new Promise(resolve => { finish = resolve })
      : Promise.resolve({ annotation: null, rev: 0, updatedAt: 0 }))
    const wrapper = mount(AnnotationWorkbench, { attachTo: document.body })
    await flushPromises()
    await wrapper.get('.awb-whiteboard-trigger').trigger('click')
    await flushPromises()
    expect(wrapper.find('.awb-whiteboard canvas').exists()).toBe(true)
    const doc = emptyDoc()
    doc.textNotes.push({ id: 'note1', x: .5, y: .5, text: '题一旧批注', fontSize: 20, color: '#111827' })
    finish({ annotation: { id: 'a1', payload: doc, rev: 1 }, rev: 1 })
    await flushPromises()
    expect(wrapper.get('.awb-viewport').text()).toContain('题一旧批注')
    expect(wrapper.get('.awb-whiteboard').text()).not.toContain('题一旧批注')
    await wrapper.get('.awb-whiteboard-head button[aria-expanded="true"]').trigger('click')
    expect(wrapper.find('.awb-viewport canvas').exists()).toBe(true)
    expect(wrapper.get('.awb-viewport').text()).toContain('题一旧批注')
    expect(api.save).not.toHaveBeenCalled()
    wrapper.unmount()
  })
})

import { nextTick } from 'vue'
