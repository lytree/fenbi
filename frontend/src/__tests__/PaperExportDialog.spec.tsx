import { flushPromises, mount } from '@vue/test-utils'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import PaperExportDialog, { openPaperExport, paperExportState } from '../components/editor/PaperExportDialog'
import * as api from '../features/editor/paper-export'
import * as server from '../shared/api/server-api'
import { state } from '../store'

function deferred<T>() {
  let resolve!: (value:T)=>void, reject!: (reason:unknown)=>void
  const promise = new Promise<T>((r,j)=>{resolve=r;reject=j})
  return {promise,resolve,reject}
}
const session: server.ServerSession = {baseUrl:'https://qa.example.test',identifier:'synthetic',accountId:'qa',token:'synthetic',expiresAt:0}
const manifest=(fingerprint:string):api.RenderManifest=>({schemaVersion:1,contentFingerprint:fingerprint,answerMode:'student',title:'合成卷',questions:[],formulas:[],resources:[],missingResources:[]})
const job=(id:string,pages=2):api.ExportJob=>({id,status:'ready',mode:'student',fingerprint:id+'-manifest',pageCount:pages,pdfUrl:'/v1/papers/'+id+'/pdf'})
const button=(root:ReturnType<typeof mount>,text:string)=>root.findAll('button').find(b=>b.text()===text)!

beforeEach(()=>{
  paperExportState.value={open:false,gid:'',title:''}
  state.paper=null
  vi.spyOn(server,'loadServerSession').mockReturnValue(session)
  vi.spyOn(api,'fetchManifest').mockImplementation(async (_s,gid)=>manifest(gid+'-manifest'))
  vi.spyOn(api,'startExport').mockImplementation(async (_s,gid)=>job(gid))
  vi.spyOn(api,'pollExport').mockImplementation(async (_s,_gid,id)=>job(id))
})
afterEach(()=>{paperExportState.value={open:false,gid:'',title:''};vi.restoreAllMocks();vi.unstubAllGlobals()})

describe('A4 导出弹层',()=>{
  it('关闭并重开后迟到的旧清单不会再发起导出或覆盖新卷',async()=>{
    const old=deferred<api.RenderManifest>()
    vi.mocked(api.fetchManifest).mockImplementation((_s,gid)=>gid==='old'?old.promise:Promise.resolve(manifest('new-manifest')))
    const root=mount(PaperExportDialog,{attachTo:document.body,global:{stubs:{teleport:true}}})
    try{
      openPaperExport('old','旧合成卷');await flushPromises()
      await button(root,'关闭').trigger('click')
      openPaperExport('new','新合成卷');await flushPromises()
      expect(root.text()).toContain('new-manifest')
      old.resolve(manifest('old-manifest'));await flushPromises()
      expect(vi.mocked(api.startExport).mock.calls.map(call=>call[1])).not.toContain('old')
      expect(root.text()).not.toContain('old-manifest')
      expect(root.text()).toContain('new-manifest')
    }finally{root.unmount()}
  })
  it('已离开的轮询结果不能成为新试卷的 PDF 下载任务',async()=>{
    const old=deferred<api.ExportJob>()
    vi.mocked(api.pollExport).mockImplementation((_s,gid)=>gid==='old'?old.promise:Promise.resolve(job('new')))
    const save=vi.spyOn(api,'downloadPdf').mockResolvedValue()
    const root=mount(PaperExportDialog,{attachTo:document.body,global:{stubs:{teleport:true}}})
    try{
      openPaperExport('old','旧卷');await flushPromises();await button(root,'关闭').trigger('click')
      openPaperExport('new','新卷');await flushPromises();old.resolve(job('old'));await flushPromises()
      await button(root,'下载 PDF').trigger('click');await flushPromises()
      expect(save.mock.calls[0]?.[1].id).toBe('new')
    }finally{root.unmount()}
  })
  it('关闭时释放已获取的预览页，迟到的旧页也不会进入新卷',async()=>{
    const revoke=vi.fn()
    const RealURL=URL
    vi.stubGlobal('URL',class extends RealURL { static revokeObjectURL=revoke })
    const late=deferred<string>()
    vi.spyOn(api,'fetchPageUrl').mockImplementation(async (_s,gid,_job,page)=>gid==='old'&&page===2?late.promise:`blob:${gid}-${page}`)
    const root=mount(PaperExportDialog,{attachTo:document.body,global:{stubs:{teleport:true}}})
    try{
      openPaperExport('old','旧卷');await flushPromises();await button(root,'逐页预览').trigger('click');await flushPromises()
      await button(root,'关闭').trigger('click');expect(revoke).toHaveBeenCalledWith('blob:old-1')
      openPaperExport('new','新卷');await flushPromises();late.resolve('blob:old-2');await flushPromises()
      expect(revoke).toHaveBeenCalledWith('blob:old-2');expect(root.findAll('img')).toHaveLength(0)
      await button(root,'逐页预览').trigger('click');await flushPromises()
      expect(root.findAll('img').map(img=>img.attributes('src'))).toEqual(['blob:new-1','blob:new-2'])
    }finally{root.unmount()}
  })
  it('登录账号变化后旧任务禁止预览和下载',async()=>{
    const save=vi.spyOn(api,'downloadPdf').mockResolvedValue()
    const root=mount(PaperExportDialog,{attachTo:document.body,global:{stubs:{teleport:true}}})
    try{
      openPaperExport('one','合成卷');await flushPromises()
      vi.mocked(server.loadServerSession).mockReturnValue({...session,accountId:'other',token:'other-token'})
      await button(root,'下载 PDF').trigger('click');await flushPromises()
      expect(save).not.toHaveBeenCalled();expect(root.text()).toContain('登录或试卷已变化')
      expect(button(root,'逐页预览').attributes('disabled')).toBeDefined()
    }finally{root.unmount()}
  })
  it('清单与服务端导出任务指纹不一致时不提供 PDF',async()=>{
    vi.mocked(api.startExport).mockResolvedValue({...job('one'),fingerprint:'changed'})
    const root=mount(PaperExportDialog,{attachTo:document.body,global:{stubs:{teleport:true}}})
    try{
      openPaperExport('one','合成卷');await flushPromises()
      expect(root.text()).toContain('试卷内容已变化');expect(api.pollExport).not.toHaveBeenCalled()
      expect(button(root,'下载 PDF').attributes('disabled')).toBeDefined()
    }finally{root.unmount()}
  })
  it('下载请求结束前关闭时迟到的 blob 不触发文件下载',async()=>{
    const late=deferred<Blob>(), create=vi.fn(()=> 'blob:fake')
    const RealURL=URL;vi.stubGlobal('URL',class extends RealURL {static createObjectURL=create;static revokeObjectURL=vi.fn()})
    vi.stubGlobal('fetch',vi.fn(async()=>({ok:true,status:200,blob:()=>late.promise})))
    const click=vi.spyOn(HTMLAnchorElement.prototype,'click').mockImplementation(()=>{})
    const controller=new AbortController(),pending=api.downloadPdf(session,job('one'),controller.signal)
    await flushPromises();controller.abort();late.resolve(new Blob(['QA']))
    await expect(pending).rejects.toMatchObject({name:'AbortError'})
    expect(create).not.toHaveBeenCalled();expect(click).not.toHaveBeenCalled()
  })
  it('打开接管焦点、Escape关闭且恢复实际预览入口',async()=>{
    const trigger=document.createElement('button');document.body.append(trigger);trigger.focus()
    const root=mount(PaperExportDialog,{attachTo:document.body,global:{stubs:{teleport:true}}})
    try{
      openPaperExport('one','合成卷');await flushPromises()
      const dialog=root.get('[role=dialog]').element
      expect(dialog.contains(document.activeElement)).toBe(true)
      expect(document.activeElement?.textContent).toBe('关闭')
      trigger.focus();expect(dialog.contains(document.activeElement)).toBe(true)
      document.activeElement?.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true,cancelable:true}));await flushPromises()
      expect(root.find('[role=dialog]').exists()).toBe(false);expect(document.activeElement).toBe(trigger)
    }finally{root.unmount();trigger.remove()}
  })
})
