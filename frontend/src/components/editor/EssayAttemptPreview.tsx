// Shared dedicated essay attempt; learning access is capability-gated by the shell and server.
import { computed, defineComponent, onBeforeUnmount, onMounted, ref, type PropType } from 'vue'
import { loadServerSession, ServerRequestError, privateAnswerManifest, uploadPrivatePage, type PrivateAnswerManifest } from '../../shared/api/server-api'
import {essayRequest,type EssayAccess} from '../../features/learning/essay-client'
import {askConfirm} from '../../features/editor/paper-store'
import './essay-attempt-preview.scss'
import EssayStudyPreview from './EssayStudyPreview'
import EssayRecitationPreview from './EssayRecitationPreview'
import EssayGradingPreview from './EssayGradingPreview'
type AnswerSummary = { questionGid:string;hasText:boolean;validPages:number;expectedPages:number;missingPages:number[];pendingReview:boolean }
type Attempt = { recordGid:string;revision:number;mode:string;state:string;deadlineAt:number;serverNow:number;canReceive:boolean;submitted:boolean;answers?:AnswerSummary[] }
type Question = { questionGid:string;position:number;stem:string;material:string;kind:string;minWords:number;maxWords:number;fullCentipoints:number }
type Draft = { questionGid:string;text:string;revision:number;receivedAt:number }
type Snapshot = {attempt:Attempt;questions:Question[];drafts:Draft[]}
type Upload = {file:File;id:string;order:number;expectedPages:number;baseRev:number}
const count=(s:string)=>Array.from(s).filter(c=>!/[\t\n\v\f\r\u0020\u0085\u00a0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000]/u.test(c)).length
export default defineComponent({
  name:'EssayAttemptPreview',props:{recordGid:{type:String,required:true},access:{type:String as PropType<EssayAccess>,default:'editor'},onBack:Function},
  setup(p){
    const snapshot=ref<Snapshot|null>(null),selected=ref(''),texts=ref<Record<string,string>>({}),dirty=ref<string[]>([])
    const bases=ref<Record<string,{draftRev:number;attemptRev:number}>>({})
    const busy=ref(false),error=ref(''),notice=ref(''),remaining=ref(0),manifest=ref<PrivateAnswerManifest|null>(null)
    const expected=ref(1),order=ref(1),pending=ref<Upload|null>(null)
    let timer:number|undefined;let clockTimer:number|undefined;let anchor=0;let pollBusy=false;let stopped=false
    const question=computed(()=>snapshot.value?.questions.find(q=>q.questionGid===selected.value))
    const serverDraft=computed(()=>snapshot.value?.drafts.find(d=>d.questionGid===selected.value))
    const changedRemotely=computed(()=>!!bases.value[selected.value]&&(bases.value[selected.value].draftRev!==(serverDraft.value?.revision??0)||bases.value[selected.value].attemptRev!==snapshot.value?.attempt.revision))
    const canEdit=computed(()=>!!snapshot.value?.attempt.canReceive&&!snapshot.value?.attempt.submitted&&
      (snapshot.value?.attempt.mode==='practice'||remaining.value>0))
    const path=()=>'/'+encodeURIComponent(p.recordGid)
    const bound=loadServerSession();const session=()=>{const s=loadServerSession();if(p.access==="client"&&(!bound||bound.token!==s?.token||bound.baseUrl!==s?.baseUrl))throw new ServerRequestError("学习空间已切换",401);if(!s)throw Error('请登录学习服务');return s}
    const call=<T,>(suffix:string,method?:string,body?:unknown)=>essayRequest<T>(session(),p.access,path()+suffix,method?{method,headers:{'content-type':'application/json'},body:JSON.stringify(body)}:undefined)
    const tick=()=>{const a=snapshot.value?.attempt;remaining.value=a?.deadlineAt?Math.max(0,a.deadlineAt-a.serverNow-(performance.now()-anchor)):0}
    const refresh=async()=>{if(pollBusy||stopped||busy.value)return;pollBusy=true
      try{const next=await call<Snapshot>('/drafts');if(stopped)return;snapshot.value=next;anchor=performance.now();tick()
        for(const q of next.questions){
          const id=q.questionGid,d=next.drafts.find(d=>d.questionGid===id),base=bases.value[id]
          // A lost response may still be proven accepted by the exact server revision and text.
          if(base&&d&&d.revision===base.draftRev+1&&d.text===texts.value[id]){dirty.value=dirty.value.filter(x=>x!==id);delete bases.value[id];notice.value='服务器已确认相同文字。'}
          if(!dirty.value.includes(id))texts.value[id]=d?.text??''
        }
        if(!selected.value)selected.value=next.questions[0]?.questionGid??''
      }catch(e){if(p.access==='client'&&e instanceof ServerRequestError&&[401,403,404,503].includes(e.status)){snapshot.value=null;manifest.value=null}error.value=e instanceof Error?e.message:'读取答卷失败'}finally{pollBusy=false}}
    const warnUnsaved=(e:BeforeUnloadEvent)=>{if(dirty.value.length||pending.value){e.preventDefault();e.returnValue="";}}
    onMounted(()=>{window.addEventListener('beforeunload',warnUnsaved);void refresh();timer=window.setInterval(()=>void refresh(),2000);clockTimer=window.setInterval(tick,250)})
    onBeforeUnmount(()=>{window.removeEventListener("beforeunload",warnUnsaved);stopped=true;window.clearInterval(timer);window.clearInterval(clockTimer)})
    const choose=(qid:string)=>{if(pending.value){error.value='先处理未确认的原稿上传';return}selected.value=qid;manifest.value=null;expected.value=order.value=1;error.value=''}
    const op=async(fn:()=>Promise<void>)=>{if(busy.value||pollBusy)return;busy.value=true;error.value='';notice.value=''
      try{await fn()}catch(e){error.value=e instanceof Error?e.message:'操作失败'}finally{busy.value=false;void refresh()}}
    const save=()=>void op(async()=>{if(!canEdit.value||!question.value||!snapshot.value)return
      const q=question.value.questionGid,base=bases.value[q]??{draftRev:serverDraft.value?.revision??0,attemptRev:snapshot.value.attempt.revision}
      await call('/drafts/'+encodeURIComponent(q),'PUT',{baseAttemptRev:base.attemptRev,baseRev:base.draftRev,text:texts.value[q]??''})
      dirty.value=dirty.value.filter(x=>x!==q);delete bases.value[q];notice.value='服务器已接收文字。'})
    const resolveConflict=()=>void op(async()=>{if(!changedRemotely.value||!snapshot.value||!canEdit.value)return;const q=selected.value,latest=serverDraft.value;if(await askConfirm('答卷版本冲突','另一端已修改本题。当前服务器文字已显示，请确认是否保留本地文字为新草稿？','保留本地并重新核对')){bases.value[q]={draftRev:latest?.revision??0,attemptRev:snapshot.value.attempt.revision};notice.value='已重新绑定当前服务器版本；请再次明确保存。'}})
    const submit=()=>void op(async()=>{if(!snapshot.value||dirty.value.length||pending.value||!canEdit.value)return
      await call('/submit','POST',{baseAttemptRev:snapshot.value.attempt.revision});notice.value='服务器已冻结答卷。'})
    const loadPages=()=>void op(async()=>{manifest.value=await privateAnswerManifest(session(),p.recordGid,selected.value)
      expected.value=manifest.value.expectedPages||1
      order.value=Array.isArray(manifest.value.missingPages)?manifest.value.missingPages[0]??Math.min(40,expected.value+1):1})
    const sendPage=async()=>{if(!pending.value||!canEdit.value)return
      const u=pending.value
      manifest.value=await uploadPrivatePage(session(),p.recordGid,selected.value,u.id,u.baseRev,u.order,u.expectedPages,u.file)
      pending.value=null;notice.value='服务器已完整收取该页。'}
    const chooseFile=(e:Event)=>{const file=(e.target as HTMLInputElement).files?.[0]
      if(!file||!canEdit.value||!manifest.value||pending.value)return
      pending.value={file,id:crypto.randomUUID(),order:order.value,expectedPages:expected.value,baseRev:manifest.value.revision}
      void op(sendPage);(e.target as HTMLInputElement).value=''}
    return()=>{const s=snapshot.value,q=question.value
      const total=Math.ceil(remaining.value/1000),clock=String(Math.floor(total/60)).padStart(2,'0')+':'+String(total%60).padStart(2,'0')
      return <main class="essay-attempt-preview"><header><div>{p.onBack?<button class="ghost sm" onClick={()=>void op(async()=>{if((dirty.value.length||pending.value)&&!await askConfirm('离开答卷','仍有未收件内容，离开将不自动保存，是否继续？','返回目录'))return;p.onBack?.()})}>返回申论目录</button>:null}<b>申论答题卡{p.access==='editor'?' · 隔离验证':''}</b><small>{p.access==='client'?'服务器权威收件与截止':'练习原型，正式学习入口未开放'}</small></div><b>{s?.attempt.mode==='simulation'?clock:'不限时'}</b></header>
        {error.value?<p role="alert">{error.value}</p>:null}{notice.value?<p role="status">{notice.value}</p>:null}
        {s?<><div class="essay-question-nav">{s.questions.map(x=><button class="ghost sm" aria-pressed={selected.value===x.questionGid} onClick={()=>choose(x.questionGid)}>{x.position+1}</button>)}</div>
          {q?<div class="essay-attempt-grid"><section><b>关联材料</b><p class="essay-material">{q.material}</p></section><section>
            <b>第 {q.position+1} 题 · {q.fullCentipoints/100} 分</b><p>{q.stem}</p><p>字数 {q.minWords}–{q.maxWords} · 已输入 {count(s.attempt.submitted?serverDraft.value?.text??'':texts.value[q.questionGid]??'')}</p>
            <textarea class="field" aria-label="文字作答" rows={9} disabled={!canEdit.value||busy.value} value={s.attempt.submitted?serverDraft.value?.text??'':texts.value[q.questionGid]??''}
              onInput={e=>{texts.value[q.questionGid]=(e.target as HTMLTextAreaElement).value;if(!dirty.value.includes(q.questionGid)){dirty.value=[...dirty.value,q.questionGid];bases.value[q.questionGid]={draftRev:serverDraft.value?.revision??0,attemptRev:s.attempt.revision}}}} />
            {changedRemotely.value&&!s.attempt.submitted?<div role="alert" class="essay-conflict"><b>另一端已更新文字</b><p>服务器当前文字：</p><pre>{serverDraft.value?.text??'（空白）'}</pre><button class="ghost sm" disabled={busy.value} onClick={resolveConflict}>核对并保留本地版本</button></div>:null}
            <button class="primary sm" disabled={!canEdit.value||busy.value||changedRemotely.value||!dirty.value.includes(q.questionGid)} onClick={save}>保存文字</button>
            <div class="essay-private-pages"><b>纸质原稿（私有图片）</b><button class="ghost sm" disabled={busy.value} onClick={loadPages}>读取原稿清单</button>
              {manifest.value?<><p>有效 {manifest.value.pages.length}/{manifest.value.expectedPages} 页 · 缺页 {(Array.isArray(manifest.value.missingPages)?manifest.value.missingPages.join('、'):manifest.value.missingPages)||'无'}</p>
              {canEdit.value?<><label>预计页数<input class="field" type="number" min="1" max="40" value={expected.value} onInput={e=>expected.value=Number((e.target as HTMLInputElement).value)} /></label>
              <label>页码<input class="field" type="number" min="1" max="40" value={order.value} onInput={e=>order.value=Number((e.target as HTMLInputElement).value)} /></label>
              <input aria-label="上传原稿图片" type="file" accept="image/png,image/jpeg" disabled={busy.value||!!pending.value} onChange={chooseFile} />
              {pending.value?<button class="ghost sm" disabled={busy.value} onClick={()=>void op(sendPage)}>重试同一原稿</button>:null}</>:null}</>:null}</div>
            </section></div>:null}
          {s.attempt.submitted?<section><b>已交卷 · {s.attempt.answers?.some(a=>a.pendingReview)?"待人工复核":"已完成复核"}</b>{s.attempt.answers?.map((a,i)=><p key={a.questionGid}>第 {i+1} 题：{a.pendingReview?'待复核':a.hasText||a.validPages>0?'已复核':'未作答'} · 原稿 {a.validPages}/{a.expectedPages} 页{a.missingPages.length?' · 缺页 '+a.missingPages.join('、'):''}</p>)}</section>:
            <button class="primary sm" disabled={!canEdit.value||busy.value||dirty.value.length>0||!!pending.value} onClick={submit}>交卷并冻结</button>}
          {dirty.value.length>0?<div class="essay-conflict"><p class="mini-hint">仍有未收到服务器回执的文字；到期后不会自动补收。</p>{s.attempt.submitted?<details><summary>查看未收件本地文字（不计入答卷）</summary>{dirty.value.map(id=><pre key={id}>{texts.value[id]}</pre>)}</details>:null}</div>:null}
          {q && (s.attempt.submitted || s.attempt.mode === 'practice') ? <EssayStudyPreview key={q.questionGid} recordGid={p.recordGid} questionGid={q.questionGid} access={p.access}/> : null}
          {q && s.attempt.submitted ? <EssayGradingPreview key={q.questionGid} recordGid={p.recordGid} questionGid={q.questionGid} access={p.access} questionGids={s.questions.map(x=>x.questionGid)}/> : null}
          {q && s.attempt.submitted ? <EssayRecitationPreview key={q.questionGid} recordGid={p.recordGid} questionGid={q.questionGid} access={p.access}/> : null}
        </>:<p role="status">读取冻结答卷…</p>}
      </main>}
  },
})