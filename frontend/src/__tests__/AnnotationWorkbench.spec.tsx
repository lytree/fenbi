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
})

import { nextTick } from 'vue'
