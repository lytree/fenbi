import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mount, flushPromises } from '@vue/test-utils'
import { createLectureLaunchUri, normalizeLectureOrigin, prepareDesktopLecture } from '../features/annotation/lecture-launch'
import DesktopLectureButton from '../components/editor/DesktopLectureButton'
import { loadAnnotationPaper } from '../features/annotation/annotation-api'
import { downloadPptBlob } from '../features/annotation/ppt-export'
const api = vi.hoisted(()=>({session:vi.fn(),request:vi.fn()}))
vi.mock('../shared/api/server-api',()=>({loadServerSession:api.session,request:api.request,ServerRequestError:Error}))
vi.mock('../features/annotation/ppt-export',()=>({downloadPptBlob:vi.fn(),buildPaperPpt:vi.fn(async()=>new Blob(['pptx']))}))
const ticket='a'.repeat(43)
const currentDeck=async()=>new Blob(['pptx'])
describe('桌面讲题安全启动',()=>{
  beforeEach(()=>{
    vi.clearAllMocks()
    api.session.mockReturnValue({baseUrl:'http://127.0.0.1:8787',identifier:'teacher',token:'sensitive-test-token'})
    api.request.mockResolvedValue({ticket,expiresAt:Date.now()+90_000})
    vi.stubGlobal('crypto',{subtle:{digest:vi.fn(async()=>new Uint8Array(32).buffer)}})
  })
  afterEach(()=>vi.unstubAllGlobals())
  it('Web 当前讲稿只下载 PPTX，保留同一步骤的 Web 回退',async()=>{
    const w=mount(DesktopLectureButton,{props:{paperGid:'p1',questionGid:'q1',lessonStep:2,currentDeck}})
    await w.get('button').trigger('click');await vi.dynamicImportSettled();await flushPromises()
    expect(api.request).not.toHaveBeenCalled()
    expect(w.get('a[href^="qbank-lecture:"]').attributes('href')).toBe('qbank-lecture://annotate?v=1')
    await w.get('button.primary').trigger('click');await vi.dynamicImportSettled();await flushPromises()
    expect(downloadPptBlob).toHaveBeenCalledWith(expect.any(Blob),'Fenbi 当前讲解')
    expect(w.get('a[href^="/web/"]').attributes('href')).toContain('step=2')
    await w.setProps({lessonStep:3})
    expect(w.find('a[href^="qbank-lecture:"]').exists()).toBe(false)
    w.unmount()
  })
  it('仅支持 HTTPS 或回环 HTTP 的可信中心地址，不携带登录信息',async()=>{
    expect(normalizeLectureOrigin('HTTPS://example.com/')).toBe('https://example.com')
    expect(()=>normalizeLectureOrigin('http://192.168.1.5:8787')).toThrow()
    expect(()=>normalizeLectureOrigin('https://name:secret@example.com/')).toThrow()
    expect(()=>createLectureLaunchUri('x'.repeat(43),'file:///c:/')).toThrow()
    const result=await prepareDesktopLecture({paperGid:'p1',questionGid:'q1'})
    expect(result.uri).toBe('qbank-lecture://launch?v=1&profile='+ 'A'.repeat(43)+'&ticket='+ticket)
    expect(result.uri).not.toContain('sensitive-test-token')
    const [session,path,init]=api.request.mock.calls[0]
    expect(session.token).toBe('sensitive-test-token')
    expect(path).toBe('/v1/editor/lecture-launches')
    expect(JSON.parse(init.body)).toEqual({paperGid:'p1',questionGid:'q1',lessonStep:-1})
  })
  it('讲题读取编辑端试卷权限，不误用学习端下载限制',async()=>{
    api.request.mockResolvedValueOnce({gid:'p1',name:'关闭下载的已发布卷',questions:[]})
    await loadAnnotationPaper('p1')
    expect(api.request.mock.calls[0][1]).toBe('/v1/editor/papers/p1?includeDisabled=true')
  })
  it('明确点击系统链接只启动批注，失败保留网页讲解，切卷清除课件',async()=>{
    const w=mount(DesktopLectureButton,{props:{paperGid:'p1',questionGid:'q1',currentDeck}})
    await w.get('button').trigger('click');await vi.dynamicImportSettled();await flushPromises()
    expect(w.get('a[href^="qbank-lecture:"]').attributes('href')).toBe('qbank-lecture://annotate?v=1')
    expect(w.get('a[href^="/web/"]').attributes('href')).toContain('questionGid=q1')
    await w.setProps({paperGid:'p2',questionGid:'q2'})
    expect(w.find('a[href^="qbank-lecture:"]').exists()).toBe(false)
    await w.setProps({currentDeck:async()=>{throw new Error('课件生成失败')}})
    await w.get('button').trigger('click');await vi.dynamicImportSettled();await flushPromises()
    expect(w.text()).toContain('课件生成失败')
    expect(w.get('a[href^="/web/"]').attributes('href')).toContain('questionGid=q2')
    expect(w.find('a[href^="qbank-lecture:"]').exists()).toBe(false)
    w.unmount()
  })
})
