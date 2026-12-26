import {confirmGradingAction} from '../../features/editor/grading-confirmation'
import {computed,defineComponent,ref,watch,type PropType} from 'vue'
import {privatePageSession,privatePractice,receivePrivatePages,refreshPrivatePageSession,ensurePrivateQuestionRecord} from '../../features/learning/private-answer-session'
import {deletePrivatePage,reorderPrivatePages} from '../../shared/api/server-api'
import {exam} from '../../features/exam/exam'
import type {Question} from '../../types'

export default defineComponent({
  name:'PrivatePageUploader',
  props:{question:{type:Object as PropType<Question>,required:true},disabled:Boolean},
  setup(p){
    const error=ref(''),notice=ref('')
    const manifest=computed(()=>p.question.serverGid?privatePageSession.manifests[p.question.serverGid]:undefined)
    const busy=computed(()=>privatePageSession.busy||p.disabled||!privatePractice())
    const run=async(action:()=>Promise<void>)=>{error.value='';notice.value='';try{await action()}catch(e){error.value=e instanceof Error?e.message:'原稿操作失败，请核对后重试'}}
    const refresh=async()=>{if(busy.value)return;privatePageSession.busy=true;const sid=exam.sessionId;try{await refreshPrivatePageSession()}finally{if(sid===exam.sessionId)privatePageSession.busy=false}}
    // A resumed draft may initially be locked while the confirmed server checkpoint restores.
    // Wait for the exact session to unlock; don't mark hydrated on a skipped or failed read.
    let attemptedGeneration=-1
    watch(()=>[privatePageSession.generation,privatePageSession.sid,exam.sessionId,privatePageSession.hydrated,busy.value],()=>{
      if(busy.value||privatePageSession.hydrated||privatePageSession.sid!==exam.sessionId||attemptedGeneration===privatePageSession.generation)return
      attemptedGeneration=privatePageSession.generation
      void run(refresh)
    },{immediate:true,flush:'post'})
    const upload=async(e:Event)=>{
      const input=e.target as HTMLInputElement,files=Array.from(input.files??[]);input.value=''
      if(!files.length||busy.value)return
      await run(async()=>{await receivePrivatePages(p.question,files);notice.value='本次原稿接收已确认。'})
    }
    const update=async(action:'remove'|'up'|'down'|'compact',id?:string)=>{
      if(busy.value)return
      const initialSid=exam.sessionId,initialQ=p.question.serverGid
      if(action==='remove'&&!await confirmGradingAction('移除此页原稿？其他页保留。'))return
      if(action==='compact'&&!await confirmGradingAction('按现有已接收页顺序重新确定总页数？缺少的页将不再等待。'))return
      if(busy.value||exam.sessionId!==initialSid||p.question.serverGid!==initialQ)return
      privatePageSession.busy=true;const sid=exam.sessionId
      await run(async()=>{
        try{
          const {session,recordGid,manifest:m}=await ensurePrivateQuestionRecord(p.question)
          const q=p.question.serverGid!,pages=[...m.pages].sort((a,b)=>a.order-b.order)
          let next
          if(action==='remove')next=await deletePrivatePage(session,recordGid,q,id!,m.revision)
          else if(action==='compact')next=await reorderPrivatePages(session,recordGid,q,m,pages.map((x,i)=>({pageId:x.pageId,order:i+1})),pages.length)
          else{
            const i=pages.findIndex(x=>x.pageId===id),j=i+(action==='up'?-1:1)
            if(i<0||j<0||j>=pages.length)return
            const placements=pages.map((x,k)=>({pageId:x.pageId,order:k===i?pages[j]!.order:k===j?pages[i]!.order:x.order}))
            next=await reorderPrivatePages(session,recordGid,q,m,placements,m.expectedPages)
          }
          if(sid===exam.sessionId)privatePageSession.manifests[q]=next
        }finally{if(sid===exam.sessionId)privatePageSession.busy=false}
      })
    }
    return ()=> <section class="ge-confirm-panel" aria-label="纸质答卷上传">
      <b>纸质答卷（私有原稿）</b>
      <p>上传 PNG / JPEG，每页最多 10 MiB；按选择顺序接收。图片可独立作答，不进入公开题库资源。</p>
      <div class="ge-actions"><label>添加原稿<input type="file" aria-label="选择纸质答卷图片" multiple accept="image/png,image/jpeg" disabled={busy.value} onChange={e=>void upload(e)}/></label><button type="button" class="ghost sm" disabled={busy.value} onClick={()=>void run(refresh)}>核对收件状态</button></div>
      {manifest.value&&<>
        <p>已接收 {manifest.value.pages.length} / {manifest.value.expectedPages} 页{Array.isArray(manifest.value.missingPages)&&manifest.value.missingPages.length?' · 缺第 '+manifest.value.missingPages.join('、')+' 页':''}</p>
        <ol>{manifest.value.pages.map((page,i)=><li key={page.pageId}>第 {page.order} 页 · {Math.ceil(page.byteLength/1024)} KiB
          <button class="ghost sm" aria-label={'上移原稿第 '+page.order+' 页'} disabled={busy.value||i===0} onClick={()=>void update('up',page.pageId)}>↑</button>
          <button class="ghost sm" aria-label={'下移原稿第 '+page.order+' 页'} disabled={busy.value||i===manifest.value!.pages.length-1} onClick={()=>void update('down',page.pageId)}>↓</button>
          <button class="ghost sm" disabled={busy.value} onClick={()=>void update('remove',page.pageId)}>移除</button>
        </li>)}</ol>
        {manifest.value.expectedPages!==manifest.value.pages.length&&<button class="ghost" disabled={busy.value} onClick={()=>void update('compact')}>确认现有页数</button>}
      </>}
      {privatePageSession.busy&&<p role="status">收件状态正在核对，请勿交卷。</p>}
      {notice.value&&<p role="status">{notice.value}</p>}{error.value&&<p class="ge-error" role="alert">{error.value}</p>}
    </section>
  }
})
