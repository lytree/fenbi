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
import { annotationHref, readAnnotationQuery } from '../features/annotation/annotation-route'
import { ANNOTATION_COLORS, emptyDoc, paperWhiteboardScope, recordWhiteboardScope, scopeKey, WHITEBOARD_HEIGHT } from '../features/annotation/annotation-model'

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

  it('HIG 授课工具图标保留原有按钮名称、组位置、操作与无写入切换', async () => {
    const wrapper=mount(AnnotationWorkbench,{attachTo:document.body});await flushPromises()
    const management=wrapper.get('.awb-stage-management')
    const tools=wrapper.get('.awb-stage-tools')
    const pages=wrapper.get('.awb-stage-pages')
    for(const [group,label] of [[management,'菜单'],[management,'黑屏'],[tools,'浏览'],[tools,'画笔标记'],[tools,'白板'],[pages,'上一题'],[pages,'下一题']] as const) {
      const control=group.get(`[aria-label="${label}"]`)
      expect(control.find('svg.awb-stage-icon').exists()).toBe(true)
      expect(control.find('.awb-icon-label').text()).toBe(label)
    }
    await tools.get('[aria-label="画笔标记"]').trigger('click')
    expect(wrapper.get('.awb-mark').attributes('aria-label')).toBe('结束标记')
    expect(wrapper.get('.awb-tools [aria-label="画笔"]').find('svg').exists()).toBe(true)
    await tools.get('[aria-label="白板"]').trigger('click');await flushPromises()
    expect(wrapper.find('.awb-whiteboard-surface').exists()).toBe(true)
    expect(api.save).not.toHaveBeenCalled()
    wrapper.unmount()
  })

  it('课堂黑屏 F8 隐藏完整舞台，阻止翻页并恢复原页面和白板', async () => {
    api.paper.mockResolvedValue({gid:'p1',name:'卷',questions:[question,{...question,gid:'q2',position:1,stem:'下一题 SENSITIVE'}]})
    const wrapper=mount(AnnotationWorkbench,{attachTo:document.body});await flushPromises()
    await wrapper.get('.awb-whiteboard-trigger').trigger('click');await flushPromises()
    const before=window.location.search
    const key=(key:string, repeat=false)=>window.dispatchEvent(new KeyboardEvent('keydown',{key,repeat,cancelable:true}))
    key('F8');await flushPromises()
    expect(wrapper.get('.awb-blackout').attributes('aria-modal')).toBe('true')
    expect(wrapper.get('.awb-body').element.hasAttribute('inert')).toBe(true)
    expect(document.activeElement).toBe(wrapper.get('.awb-blackout-restore').element)
    key('F8',true);key('ArrowRight');key('PageDown');await flushPromises()
    expect(wrapper.find('.awb-blackout').exists()).toBe(true)
    expect(window.location.search).toBe(before)
    key('Escape');await flushPromises()
    expect(wrapper.find('.awb-blackout').exists()).toBe(false)
    expect(wrapper.get('.awb-body').element.hasAttribute('inert')).toBe(false)
    expect(wrapper.find('.awb-whiteboard-surface').exists()).toBe(true)
    expect(window.location.search).toBe(before)
    await wrapper.get('.awb-blackout-trigger').trigger('click');await flushPromises()
    await wrapper.get('.awb-blackout-restore').trigger('click');await flushPromises()
    expect(wrapper.find('.awb-blackout').exists()).toBe(false)
    expect(api.save).not.toHaveBeenCalled()
    wrapper.unmount()
  })

  it('逐步播放只显示当前选项，尊重材料与答案揭示开关',async()=>{
    const fp='a'.repeat(64)
    api.context.mockResolvedValue({paperGid:'p1',paperName:'卷',fingerprints:{q1:fp}})
    api.paper.mockResolvedValue({gid:'p1',name:'卷',questions:[{...question,type:'subjective',material:'MATERIAL-SENTINEL',answer:'REFERENCE-SENTINEL'}]})
    api.script.mockResolvedValue({currentContentVersion:fp,script:{version:1,contentVersion:fp,steps:[
      {stepId:'opt',type:'OPTION',title:'选项 B',text:'',optionKey:'B',showAnswer:false,showMaterial:false},
      {stepId:'hidden-answer',type:'ANSWER',title:'隐藏答案',text:'REFERENCE-SENTINEL',showAnswer:false,showMaterial:false},
      {stepId:'show-answer',type:'ANSWER',title:'揭示答案',text:'',showAnswer:true,showMaterial:true},
    ]}})
    window.history.replaceState(null,'','/web/?annotation=1&paperGid=p1&questionGid=q1&step=0')
    const wrapper=mount(AnnotationWorkbench,{attachTo:document.body});await flushPromises()
    expect(wrapper.find('.awb-options').exists()).toBe(false)
    expect(wrapper.get('.awb-step-body').text()).toContain('B.')
    expect(wrapper.get('.awb-page').text()).not.toContain('MATERIAL-SENTINEL')
    await wrapper.get('.awb-stage-pages button[title="下一页"]').trigger('click')
    expect(wrapper.get('.awb-page').text()).not.toContain('REFERENCE-SENTINEL')
    await wrapper.get('.awb-stage-pages button[title="下一页"]').trigger('click')
    expect(wrapper.get('.awb-page').text()).toContain('REFERENCE-SENTINEL')
    expect(wrapper.get('.awb-page').text()).toContain('MATERIAL-SENTINEL')
    expect(api.save).not.toHaveBeenCalled()
    wrapper.unmount()
  })

  it('整题翻页回到题干，首末题按钮禁用且不会提前显示下一题答案', async () => {
    api.paper.mockResolvedValue({gid:'p1',name:'卷',questions:[question,{...question,gid:'q2',position:1,stem:'第二题题干',type:'subjective',answer:'NEXT-ANSWER-SECRET'}]})
    const wrapper=mount(AnnotationWorkbench,{attachTo:document.body});await flushPromises()
    const prev=wrapper.get('.awb-stage-pages button[title="上一页"]')
    const next=wrapper.get('.awb-stage-pages button[title="下一页"]')
    expect(prev.attributes('disabled')).toBeDefined()
    expect(prev.attributes('aria-label')).toBe('上一题')
    await wrapper.findAll('.awb-view-tabs button')[1].trigger('click')
    await next.trigger('click');await flushPromises()
    expect(wrapper.get('.awb-page').text()).toContain('第二题题干')
    expect(wrapper.get('.awb-page').text()).not.toContain('NEXT-ANSWER-SECRET')
    expect(next.attributes('disabled')).toBeDefined()
    await prev.trigger('click');await flushPromises()
    expect(wrapper.get('.awb-q-no').text()).toBe('1')
    expect(api.save).not.toHaveBeenCalled();wrapper.unmount()
  })

  it('反向跨题等待真实可见讲稿末步，不请求临时步骤批注，不显示被隐藏的答案', async () => {
    const fp='b'.repeat(64)
    api.context.mockResolvedValue({paperGid:'p1',paperName:'卷',fingerprints:{q1:fp,q2:fp}})
    api.paper.mockResolvedValue({gid:'p1',name:'卷',questions:[{...question,type:'subjective',answer:'HIDDEN-ANSWER',stem:'FULL-STEM'},{...question,gid:'q2',position:1}]})
    let resolveFirst:(v:unknown)=>void=()=>{}
    api.script.mockImplementation((gid:string)=>gid==='q1'?new Promise(resolve=>{resolveFirst=resolve}):Promise.resolve({script:null}))
    window.history.replaceState(null,'','/web/?annotation=1&paperGid=p1&questionGid=q2&step=0')
    const wrapper=mount(AnnotationWorkbench,{attachTo:document.body});await flushPromises()
    expect(wrapper.get('.awb-stage-pages button[title="上一页"]').attributes('aria-label')).toBe('上一步')
    await wrapper.get('.awb-stage-pages button[title="上一页"]').trigger('click');await flushPromises()
    expect(wrapper.get('.awb-page').text()).toContain('正在读取讲稿步骤')
    expect(wrapper.get('.awb-page').text()).not.toContain('FULL-STEM')
    expect(wrapper.get('.awb-stage-pages button[title="下一页"]').attributes('disabled')).toBeDefined()
    expect(api.load.mock.calls.some(([scope])=>scope.questionGid==='q1')).toBe(false)
    resolveFirst({currentContentVersion:fp,script:{version:1,contentVersion:fp,steps:[
      {stepId:'first',type:'FREE',title:'第一步',text:'自定义第一步'},
      {stepId:'last',type:'FREE',title:'实际末步',text:'自定义末步'},
      {stepId:'hidden',type:'ANSWER',title:'隐藏',text:'HIDDEN-ANSWER',showAnswer:true,hidden:true},
    ]}})
    await flushPromises()
    expect(wrapper.get('.awb-step-body').text()).toContain('实际末步')
    expect(wrapper.get('.awb-page').text()).not.toContain('HIDDEN-ANSWER')
    expect(api.load.mock.calls.filter(([scope])=>scope.questionGid==='q1').map(([scope])=>scope.pageKey)).toEqual(['q1:last'])
    expect(readAnnotationQuery()?.lessonStep).toBe(1)
    expect(api.save).not.toHaveBeenCalled();wrapper.unmount()
  })

  it('全隐藏讲稿明确回到整题，绝不把隐藏步骤当作展示步骤', async () => {
    const fp='c'.repeat(64)
    api.context.mockResolvedValue({paperGid:'p1',paperName:'卷',fingerprints:{q1:fp}})
    api.script.mockResolvedValue({currentContentVersion:fp,script:{version:1,contentVersion:fp,steps:[{stepId:'hidden',type:'FREE',text:'DO-NOT-SHOW',hidden:true}]}})
    window.history.replaceState(null,'','/web/?annotation=1&paperGid=p1&questionGid=q1&step=0')
    const wrapper=mount(AnnotationWorkbench,{attachTo:document.body});await flushPromises()
    expect(wrapper.get('.awb-page').text()).not.toContain('DO-NOT-SHOW')
    expect(wrapper.get('.awb-page').text()).toContain('题干')
    expect(readAnnotationQuery()?.lessonStep).toBe(-1)
    expect(wrapper.get('.awb-toast').text()).toContain('没有可见讲稿步骤')
    expect(api.load.mock.calls.map(([scope])=>scope.pageKey)).toEqual(['q1:page-question'])
    expect(api.save).not.toHaveBeenCalled();wrapper.unmount()
  })

  it('历史快照验证后才显示题面，默认步骤不请求当前试卷讲稿，记录白板独立', async () => {
    const originalCrypto=globalThis.crypto
    const fp='a'.repeat(64)
    const expected='type=SINGLE\nstem=FROZEN-QUESTION\nmaterial=\noption=A:old A\noption=B:old B\nanswer=A\nanalysis=OLD-EXPLANATION\nkeywords=\nresponse=\ngrading=\n'
    const digest=vi.fn(async (_:string, bytes:Uint8Array)=>new Uint8Array(32).fill(new TextDecoder().decode(bytes)===expected?170:0).buffer)
    vi.stubGlobal('crypto',{subtle:{digest},randomUUID:()=> 'synthetic-uuid'})
    try{
      const a={questionGid:'q1',position:0,type:'single',stem:'FROZEN-QUESTION',material:'',options:[{key:'A',text:'old A'},{key:'B',text:'old B'}],answer:'A',analysis:'OLD-EXPLANATION',knowledge:'',keywords:'',snapshotVersion:1,snapshotFingerprint:fp,userAnswer:'A',earned:1,full:1,responseJson:null,gradingJson:null}
      const bad={...a,questionGid:'q2',position:1,stem:'LIVE-MUST-NOT-LEAK',userAnswer:'RECORDED-ONLY'}
      const legacy={...a,questionGid:'q3',position:2,stem:'LEGACY-FROZEN',options:[{k:'A',t:'OLD-ALIAS-OPTION'}],snapshotAvailable:true,snapshotContentDigest:'b'.repeat(64)}
      window.history.replaceState(null,'','/web/?annotation=1&recordGid=r-old&questionGid=q1&step=0')
      api.context.mockResolvedValue({paperGid:'',paperName:'已删除的旧卷',recordGid:'r-old',fingerprints:{},snapshotFingerprints:{q1:fp,q2:fp,q3:fp},itemFingerprints:{}})
      api.record.mockResolvedValue({gid:'r-old',paperGid:'p-old',paperName:'历史试卷',name:'历史记录',status:'submitted',submittedAt:1,answers:[a,bad,legacy]})
      const wrapper=mount(AnnotationWorkbench,{attachTo:document.body});await flushPromises()
      expect(wrapper.get('.awb-page').text()).toContain('FROZEN-QUESTION')
      expect(wrapper.get('.awb-page').text()).toContain('已校验历史快照')
      expect(api.script).not.toHaveBeenCalled()
      expect(api.context).toHaveBeenCalledWith({paperGid:'',recordGid:'r-old',questionGid:undefined})
      await wrapper.get('.awb-whiteboard-trigger').trigger('click');await flushPromises()
      expect(wrapper.get('.awb-whiteboard-head').text()).toContain('历史记录白板')
      expect(api.load).toHaveBeenCalledWith(recordWhiteboardScope('p-old','r-old',1))
      expect(api.load).not.toHaveBeenCalledWith(paperWhiteboardScope('p-old',1))
      wrapper.unmount()
      api.load.mockClear()
      window.history.replaceState(null,'','/web/?annotation=1&recordGid=r-old&questionGid=q2')
      const unverified=mount(AnnotationWorkbench,{attachTo:document.body});await flushPromises()
      expect(unverified.get('.awb-page').text()).toContain('历史题面不可验证')
      expect(unverified.get('.awb-page').text()).not.toContain('LIVE-MUST-NOT-LEAK')
      expect(unverified.get('.awb-page').text()).toContain('RECORDED-ONLY')
      expect(api.load).not.toHaveBeenCalled()
      expect(api.save).not.toHaveBeenCalled()
      unverified.unmount()
      window.history.replaceState(null,'','/web/?annotation=1&recordGid=r-old&questionGid=q3')
      const legacyView=mount(AnnotationWorkbench,{attachTo:document.body});await flushPromises()
      expect(legacyView.get('.awb-page').text()).toContain('服务端冻结原文（旧格式）')
      expect(legacyView.get('.awb-page').text()).toContain('OLD-ALIAS-OPTION')
      expect(api.load.mock.calls.some(([scope])=>scope.recordGid==='r-old'&&scope.questionGid==='q3'&&scope.contentFingerprint==='b'.repeat(64))).toBe(true)
      legacyView.unmount()
    }finally{vi.stubGlobal('crypto',originalCrypto)}
  })
  it('取消独立选择页，旧裸入口回到题库，保留试卷、题目和历史记录直达', () => {
    expect(readAnnotationQuery('?annotation=1')).toBeNull()
    expect(readAnnotationQuery('?annotation=1&paperGid=')).toBeNull()
    expect(annotationHref({})).toBe('/web/')
    expect(readAnnotationQuery('?annotation=1&paperGid=p1&questionGid=q1')).toMatchObject({paperGid:'p1',questionGid:'q1'})
    expect(readAnnotationQuery('?annotation=1&recordGid=r1')).toMatchObject({recordGid:'r1'})
    expect(annotationHref({paperGid:'p1',questionGid:'q1'})).toBe('/web/?annotation=1&paperGid=p1&questionGid=q1')
    expect(annotationHref({recordGid:'r1'})).toBe('/web/?annotation=1&recordGid=r1')
  })

  it('双侧快捷栏共享工具和页码，布局偏好持久化，题页总览搜索直接定位', async () => {
    const questions = Array.from({length: 65}, (_, i) => ({...question, gid: 'q'+(i+1), position:i, stem:'题干 '+(i+1)}))
    api.paper.mockResolvedValue({gid:'p1', name:'卷', questions})
    const wrapper = mount(AnnotationWorkbench, {attachTo: document.body})
    await flushPromises()
    expect(wrapper.findAll('.awb-quick-rail')).toHaveLength(0)
    expect(wrapper.get('.awb-stage-footer').findAll('.awb-stage-group')).toHaveLength(3)
    await wrapper.get('.awb-stage-management button').trigger('click')
    await wrapper.get('select[aria-label="快捷栏布局"]').setValue('both')
    expect(wrapper.findAll('.awb-quick-rail')).toHaveLength(2)
    const left = wrapper.get('.rail-left')
    const right = wrapper.get('.rail-right')
    await left.get('button[aria-label="画笔"]').trigger('click')
    expect(right.get('button[aria-label="画笔"]').attributes('aria-pressed')).toBe('true')
    await right.get('button[aria-label="橡皮"]').trigger('click')
    expect(left.get('button[aria-label="橡皮"]').attributes('aria-pressed')).toBe('true')
    await right.get('button[aria-label="画笔设置"]').trigger('click')
    expect(wrapper.get('.awb-pen-settings').text()).toContain('笔粗')
    await wrapper.get('.awb-pen-settings .awb-color:nth-child(2)').trigger('click')
    expect(left.get('button[aria-label="画笔"]').attributes('aria-pressed')).toBe('true')
    expect(wrapper.get('.awb-pen-settings .awb-color:nth-child(2)').attributes('aria-pressed')).toBe('true')
    await wrapper.get('input[aria-label="快捷画笔粗细"]').setValue('8')
    expect(wrapper.get('.awb-pen-settings').text()).toContain('8px')
    await wrapper.get('.awb-pen-settings header button').trigger('click')
    await left.get('button[aria-label="浏览"]').trigger('click')
    expect(wrapper.get('.awb-page canvas').classes()).toContain('tool-browse')
    await wrapper.get('select[aria-label="快捷栏布局"]').setValue('right')
    expect(wrapper.findAll('.awb-quick-rail')).toHaveLength(1)
    expect(localStorage.getItem('fenbi.lecture.dock.v2')).toBe('right')
    await wrapper.get('.rail-right button[aria-label="题页总览"]').trigger('click')
    expect(wrapper.findAll('.awb-overview-card')).toHaveLength(30)
    await wrapper.get('input[aria-label="搜索题号或题干"]').setValue('65')
    expect(wrapper.findAll('.awb-overview-card')).toHaveLength(1)
    await wrapper.get('.awb-overview-card').trigger('click')
    await flushPromises()
    expect(wrapper.get('.awb-q-no').text()).toBe('65')
    expect(wrapper.find('.awb-page-overview').exists()).toBe(false)
    expect(api.save).not.toHaveBeenCalled()
    await wrapper.get('select[aria-label="快捷栏布局"]').setValue('bottom')
    expect(wrapper.findAll('.awb-quick-rail')).toHaveLength(0)
    expect(wrapper.get('.awb-footer').text()).toContain('题页总览')
    wrapper.unmount()
  })

  it('长材料讲题时操作栏始终可用，材料与题目可快速定位', async () => {
    api.paper.mockResolvedValue({ gid: 'p1', name: '卷', questions: [{ ...question, material: '长材料' }] })
    const wrapper = mount(AnnotationWorkbench, { attachTo: document.body })
    await flushPromises()
    const footer = wrapper.get('.awb-footer')
    expect(footer.attributes('aria-label')).toBe('讲题操作栏')
    expect(wrapper.get('.awb-slide-head').text()).toContain('单选题')
    expect(footer.text()).toContain('标记')
    const viewport = wrapper.get('.awb-viewport')
    const rect = (top: number) => ({ top, bottom: top + 50, left: 0, right: 1000, width: 1000, height: 50, x: 0, y: top, toJSON() {} } as DOMRect)
    vi.spyOn(viewport.element, 'getBoundingClientRect').mockReturnValue(rect(100))
    vi.spyOn(wrapper.get('.awb-material').element, 'getBoundingClientRect').mockReturnValue(rect(200))
    vi.spyOn(wrapper.get('.awb-body-html').element, 'getBoundingClientRect').mockReturnValue(rect(950))
    await footer.get('.awb-content-jump button:nth-child(1)').trigger('click')
    expect(viewport.element.scrollTop).toBe(84)
    await footer.get('.awb-content-jump button:nth-child(2)').trigger('click')
    expect(viewport.element.scrollTop).toBe(918)
    await footer.trigger('pointerleave', { pointerType: 'mouse' })
    await vi.advanceTimersByTimeAsync(3000)
    await viewport.trigger('pointerdown')
    expect(footer.get('.awb-mark').isVisible()).toBe(true)
    await footer.get('.awb-mark').trigger('click')
    expect(wrapper.find('.awb-tools').exists()).toBe(true)
    expect(api.save).not.toHaveBeenCalled()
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
  it('黑屏结束当前持笔手势，黑屏期间捕获指针不再添加墨迹', async () => {
    const wrapper=mount(AnnotationWorkbench,{attachTo:document.body});await flushPromises()
    await wrapper.get('.awb-mark').trigger('click')
    const canvas=wrapper.get('canvas').element
    vi.spyOn(canvas,'getBoundingClientRect').mockReturnValue({left:0,top:0,width:1000,height:720} as DOMRect)
    const pointer=(type:string,x:number,y:number)=>canvas.dispatchEvent(new PointerEvent(type,{
      bubbles:true,cancelable:true,pointerId:7,button:0,clientX:x,clientY:y,
    }))
    pointer('pointerdown',100,100);pointer('pointermove',160,140)
    window.dispatchEvent(new KeyboardEvent('keydown',{key:'F8',cancelable:true}));await flushPromises()
    pointer('pointermove',800,600);pointer('pointerup',800,600)
    pointer('pointerdown',900,650);pointer('pointerup',900,650)
    await vi.advanceTimersByTimeAsync(900);await flushPromises()
    const saved=api.save.mock.calls.at(-1)![1] as { strokes:{points:number[][]}[] }
    expect(saved.strokes).toHaveLength(1)
    expect(saved.strokes[0].points.at(-1)).toEqual([.16,140/720])
    window.dispatchEvent(new KeyboardEvent('keydown',{key:'F8',cancelable:true}));await flushPromises()
    expect(wrapper.get('canvas').classes()).toContain('tool-pen')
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
    doc.textNotes.push({ id: 'note1', x: .5, y: .5, text: '题一旧批注', fontSize: 20, color: ANNOTATION_COLORS[5] })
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

  it('板书页与背景按试卷和页码独立保存，兼容原第一页', async () => {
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
    await wrapper.get('.awb-whiteboard-trigger').trigger('click')
    await flushPromises()
    await wrapper.get('select[aria-label="白板背景"]').setValue('grid')
    await vi.advanceTimersByTimeAsync(900)
    const first = paperWhiteboardScope('p1')!
    const second = paperWhiteboardScope('p1', 2)!
    expect(first.pageKey).toBe('paper-whiteboard:v1')
    expect(second.pageKey).not.toBe(first.pageKey)
    expect(stored.get(scopeKey(first))!.payload.boardBackground).toBe('grid')
    await wrapper.get('select[aria-label="板书页"]').setValue('2')
    await flushPromises()
    expect(wrapper.get('select[aria-label="白板背景"]').element).toHaveProperty('value', 'white')
    await wrapper.get('select[aria-label="白板背景"]').setValue('dots')
    await vi.advanceTimersByTimeAsync(900)
    expect(stored.get(scopeKey(second))!.payload.boardBackground).toBe('dots')
    expect(stored.get(scopeKey(first))!.payload.boardBackground).toBe('grid')
    wrapper.unmount()
    wrapper = mount(AnnotationWorkbench, { attachTo: document.body })
    await flushPromises()
    await wrapper.get('.awb-whiteboard-trigger').trigger('click')
    await flushPromises()
    expect(wrapper.find('.board-grid').exists()).toBe(true)
    await wrapper.get('select[aria-label="板书页"]').setValue('2')
    await flushPromises()
    expect(wrapper.find('.board-dots').exists()).toBe(true)
    wrapper.unmount()
  })

  it('课堂辅助工具只影响显示，聚光灯、遮幕、激光及计时不写批注', async () => {
    const wrapper = mount(AnnotationWorkbench, { attachTo: document.body })
    await flushPromises()
    const open = () => wrapper.get('.awb-more-button').trigger('click')
    const pick = async (name: string) => { await open(); await wrapper.findAll('.awb-teaching-menu button').find(b => b.text().includes(name))!.trigger('click') }
    await pick('聚光灯')
    expect(wrapper.find('.awb-aid-spotlight').exists()).toBe(true)
    await wrapper.get('input[aria-label="聚光灯范围"]').setValue('200')
    expect(wrapper.get('.awb-teaching-overlay').attributes('style')).toContain('200px')
    window.dispatchEvent(new KeyboardEvent('keydown', {key: 'Escape', cancelable:true}))
    await nextTick()
    expect(wrapper.find('.awb-teaching-overlay').exists()).toBe(false)
    await pick('遮幕')
    await wrapper.get('input[aria-label="遮幕揭示比例"]').setValue('70')
    expect(wrapper.get('.awb-aid-curtain').attributes('style')).toContain('70%')
    await wrapper.get('.awb-aid-controls button').trigger('click')
    await pick('激光笔')
    await wrapper.get('.awb-teaching-overlay').trigger('pointermove', {clientX: 20, clientY: 20})
    expect(wrapper.get('.awb-teaching-overlay').classes()).toContain('mode-laser')
    await wrapper.get('.awb-aid-controls button').trigger('click')
    await pick('放大镜')
    const overlay = wrapper.get('.awb-teaching-overlay').element as HTMLElement
    const paper = wrapper.get('.awb-page').element as HTMLElement
    vi.spyOn(overlay,'getBoundingClientRect').mockReturnValue({ left:0,top:0,width:1200,height:800,right:1200,bottom:800 } as DOMRect)
    vi.spyOn(paper,'getBoundingClientRect').mockReturnValue({ left:100,top:100,width:1000,height:600,right:1100,bottom:700 } as DOMRect)
    await wrapper.get('.awb-teaching-overlay').trigger('pointermove',{clientX:350,clientY:250})
    await nextTick()
    expect(wrapper.get('.awb-aid-magnifier').text()).toContain('题干')
    await wrapper.get('select[aria-label="放大镜倍率"]').setValue('3')
    expect(wrapper.get('.awb-aid-magnifier .awb-page').attributes('style')).toContain('scale(3)')
    await wrapper.get('.awb-aid-controls button').trigger('click')
    await pick('课堂计时')
    await wrapper.findAll('.awb-aid-timer button').find(b => b.text()==='1分')!.trigger('click')
    await wrapper.findAll('.awb-aid-timer button').find(b => b.text()==='开始')!.trigger('click')
    await vi.advanceTimersByTimeAsync(1000)
    expect(wrapper.get('.awb-aid-timer output').text()).toBe('00:59')
    window.dispatchEvent(new KeyboardEvent('keydown', {key:'F8',cancelable:true}))
    await flushPromises()
    expect(wrapper.find('.awb-blackout').exists()).toBe(true)
    await vi.advanceTimersByTimeAsync(2000)
    window.dispatchEvent(new KeyboardEvent('keydown', {key:'Escape',cancelable:true}))
    await flushPromises()
    expect(wrapper.find('.awb-blackout').exists()).toBe(false)
    expect(wrapper.get('.awb-aid-timer output').text()).toBe('00:57')
    await wrapper.findAll('.awb-aid-timer button').find(b => b.text()==='暂停')!.trigger('click')
    await vi.advanceTimersByTimeAsync(2000)
    expect(wrapper.get('.awb-aid-timer output').text()).toBe('00:57')
    expect(api.save).not.toHaveBeenCalled()
    wrapper.unmount()
  })

  it('激光轨迹自动消失，遮幕可以拖动，跨题撤掉临时工具但保留计时', async () => {
    const wrapper = mount(AnnotationWorkbench, { attachTo: document.body })
    await flushPromises()
    async function pick(name: string) {
      await wrapper.get('.awb-more-button').trigger('click')
      await wrapper.findAll('.awb-teaching-menu button').find(b=>b.text().includes(name))!.trigger('click')
    }
    const overlay = () => wrapper.get('.awb-teaching-overlay').element as HTMLElement
    function geometry() {
      vi.spyOn(overlay(),'getBoundingClientRect').mockReturnValue({left:0,top:0,width:1000,height:500,right:1000,bottom:500} as DOMRect)
    }
    function pointer(type:string,x:number,y:number) {
      overlay().dispatchEvent(new PointerEvent(type,{bubbles:true,cancelable:true,pointerId:9,button:0,clientX:x,clientY:y,pointerType:'mouse'}))
    }
    await pick('激光笔');geometry()
    pointer('pointerdown',100,100);pointer('pointermove',400,200);pointer('pointerup',400,200)
    await nextTick()
    expect(wrapper.findAll('.awb-aid-laser-trail line')).toHaveLength(1)
    await vi.advanceTimersByTimeAsync(900)
    expect(wrapper.findAll('.awb-aid-laser-trail line')).toHaveLength(0)
    await wrapper.get('.awb-aid-controls button').trigger('click')
    await pick('遮幕');geometry()
    pointer('pointerdown',400,350);pointer('pointerup',400,350)
    await nextTick();expect(wrapper.get('.awb-aid-curtain').attributes('style')).toContain('70%')
    await wrapper.get('.awb-aid-controls button').trigger('click')
    await pick('课堂计时')
    await wrapper.get('input[aria-label="自定义分钟"]').setValue('12')
    await wrapper.findAll('.awb-aid-timer button').find(b=>b.text()==='设置分钟')!.trigger('click')
    expect(wrapper.get('.awb-aid-timer output').text()).toBe('12:00')
    await wrapper.findAll('.awb-aid-timer button').find(b=>b.text()==='开始')!.trigger('click')
    await pick('聚光灯')
    expect(wrapper.find('.awb-teaching-overlay').exists()).toBe(true)
    await wrapper.get('.awb-whiteboard-trigger').trigger('click')
    await flushPromises()
    expect(wrapper.find('.awb-teaching-overlay').exists()).toBe(false)
    expect(wrapper.find('.awb-aid-timer').exists()).toBe(true)
    await vi.advanceTimersByTimeAsync(1000)
    expect(wrapper.get('.awb-aid-timer output').text()).toBe('11:59')
    expect(api.save).not.toHaveBeenCalled()
    wrapper.unmount()
  })
  it('选择笔迹可整体移动与复制删除，自动保存只影响当前试卷板书', async () => {
    const document = emptyDoc(WHITEBOARD_HEIGHT)
    document.strokes.push({id:'s1',tool:'pen',color:ANNOTATION_COLORS[5],width:3,points:[[.2,.2],[.3,.3]]})
    api.load.mockImplementation(async scope => scope.pageKey === 'paper-whiteboard:v1'
      ? { annotation:{id:'a',rev:1,payload:document},rev:1,updatedAt:1 }
      : { annotation:null,rev:0,updatedAt:0 })
    const wrapper = mount(AnnotationWorkbench, { attachTo: globalThis.document.body })
    await flushPromises()
    await wrapper.get('.awb-whiteboard-trigger').trigger('click')
    await flushPromises()
    await wrapper.findAll('.awb-tool').find(b=>b.text().includes('选择'))!.trigger('click')
    const canvas = wrapper.get('.awb-whiteboard canvas').element as HTMLCanvasElement
    vi.spyOn(canvas,'getBoundingClientRect').mockReturnValue({left:0,top:0,width:1000,height:480} as DOMRect)
    for(const [type,x,y] of [['pointerdown',200,96],['pointermove',400,144],['pointerup',400,144]] as const)
      canvas.dispatchEvent(new PointerEvent(type,{bubbles:true,cancelable:true,pointerId:3,button:0,clientX:x,clientY:y}))
    await nextTick()
    expect(wrapper.find('.awb-stroke-selection').exists()).toBe(true)
    await vi.advanceTimersByTimeAsync(900)
    const moved = api.save.mock.calls.at(-1)!
    expect(moved[0]).toEqual(paperWhiteboardScope('p1'))
    expect(moved[1].strokes[0].points[0][0]).toBeCloseTo(.4)
    expect(moved[1].strokes[0].points[0][1]).toBeCloseTo(.3)
    await wrapper.findAll('.awb-selection-actions button').find(b=>b.text()==='复制对象')!.trigger('click')
    await vi.advanceTimersByTimeAsync(900)
    expect(api.save.mock.calls.at(-1)![1].strokes).toHaveLength(2)
    await wrapper.findAll('.awb-selection-actions button').find(b=>b.text()==='删除对象')!.trigger('click')
    await vi.advanceTimersByTimeAsync(900)
    expect(api.save.mock.calls.at(-1)![1].strokes).toHaveLength(1)
    wrapper.unmount()
  })})

import { nextTick } from 'vue'
