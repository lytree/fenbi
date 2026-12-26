// QA-only component: intentionally not imported by the ordinary editor or learning entry.
import { computed, defineComponent, onBeforeUnmount, onMounted, ref } from 'vue'
import { loadServerSession, request, privateAnswerManifest, uploadPrivatePage, type PrivateAnswerManifest } from '../../shared/api/server-api'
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
  name:'EssayAttemptPreview',props:{recordGid:{type:String,required:true}},
  setup(p){
    const snapshot=ref<Snapshot|null>(null),selected=ref(''),texts=ref<Record<string,string>>({}),dirty=ref<string[]>([])
    const busy=ref(false),error=ref(''),notice=ref(''),remaining=ref(0),manifest=ref<PrivateAnswerManifest|null>(null)
    const expected=ref(1),order=ref(1),pending=ref<Upload|null>(null)
    let timer:number|undefined;let clockTimer:number|undefined;let anchor=0;let pollBusy=false;let stopped=false
    const question=computed(()=>snapshot.value?.questions.find(q=>q.questionGid===selected.value))
    const canEdit=computed(()=>!!snapshot.value?.attempt.canReceive&&!snapshot.value?.attempt.submitted&&
      (snapshot.value?.attempt.mode==='practice'||remaining.value>0))
    const path=()=>'/v1/editor/essay-attempts/'+encodeURIComponent(p.recordGid)
    const session=()=>{const s=loadServerSession();if(!s)throw Error('请登录测试服务');return s}
    const call=<T,>(suffix:string,method?:string,body?:unknown)=>request<T>(session(),path()+suffix,method?{method,headers:{'content-type':'application/json'},body:JSON.stringify(body)}:undefined)
    const tick=()=>{const a=snapshot.value?.attempt;remaining.value=a?.deadlineAt?Math.max(0,a.deadlineAt-a.serverNow-(performance.now()-anchor)):0}
    const refresh=async()=>{if(pollBusy||stopped||busy.value)return;pollBusy=true
      try{const next=await call<Snapshot>('/drafts');if(stopped)return;snapshot.value=next;anchor=performance.now();tick()
        for(const q of next.questions)if(!dirty.value.includes(q.questionGid))texts.value[q.questionGid]=next.drafts.find(d=>d.questionGid===q.questionGid)?.text??''
        if(!selected.value)selected.value=next.questions[0]?.questionGid??''
      }catch(e){error.value=e instanceof Error?e.message:'读取答卷失败'}finally{pollBusy=false}}
    onMounted(()=>{void refresh();timer=window.setInterval(()=>void refresh(),2000);clockTimer=window.setInterval(tick,250)})
    onBeforeUnmount(()=>{stopped=true;window.clearInterval(timer);window.clearInterval(clockTimer)})
    const choose=(qid:string)=>{if(pending.value){error.value='先处理未确认的原稿上传';return}selected.value=qid;manifest.value=null;expected.value=order.value=1;error.value=''}
    const op=async(fn:()=>Promise<void>)=>{if(busy.value||pollBusy)return;busy.value=true;error.value='';notice.value=''
      try{await fn()}catch(e){error.value=e instanceof Error?e.message:'操作失败'}finally{busy.value=false;void refresh()}}
    const save=()=>void op(async()=>{if(!canEdit.value||!question.value||!snapshot.value)return
      const q=question.value.questionGid,base=snapshot.value.drafts.find(d=>d.questionGid===q)?.revision??0
      await call('/drafts/'+encodeURIComponent(q),'PUT',{baseAttemptRev:snapshot.value.attempt.revision,baseRev:base,text:texts.value[q]??''})
      dirty.value=dirty.value.filter(x=>x!==q);notice.value='服务器已接收文字。'})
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
      return <main class="essay-attempt-preview"><header><div><b>申论答题卡 · 隔离验证</b><small>练习原型，正式学习入口未开放</small></div><b>{s?.attempt.mode==='simulation'?clock:'不限时'}</b></header>
        {error.value?<p role="alert">{error.value}</p>:null}{notice.value?<p role="status">{notice.value}</p>:null}
        {s?<><div class="essay-question-nav">{s.questions.map(x=><button class="ghost sm" aria-pressed={selected.value===x.questionGid} onClick={()=>choose(x.questionGid)}>{x.position+1}</button>)}</div>
          {q?<div class="essay-attempt-grid"><section><b>关联材料</b><p class="essay-material">{q.material}</p></section><section>
            <b>第 {q.position+1} 题 · {q.fullCentipoints/100} 分</b><p>{q.stem}</p><p>字数 {q.minWords}–{q.maxWords} · 已输入 {count(texts.value[q.questionGid]??'')}</p>
            <textarea class="field" aria-label="文字作答" rows={9} disabled={!canEdit.value||busy.value} value={texts.value[q.questionGid]??''}
              onInput={e=>{texts.value[q.questionGid]=(e.target as HTMLTextAreaElement).value;if(!dirty.value.includes(q.questionGid))dirty.value=[...dirty.value,q.questionGid]}} />
            <button class="primary sm" disabled={!canEdit.value||busy.value||!dirty.value.includes(q.questionGid)} onClick={save}>保存文字</button>
            <div class="essay-private-pages"><b>纸质原稿（私有图片）</b><button class="ghost sm" disabled={busy.value} onClick={loadPages}>读取原稿清单</button>
              {manifest.value?<><p>有效 {manifest.value.pages.length}/{manifest.value.expectedPages} 页 · 缺页 {(Array.isArray(manifest.value.missingPages)?manifest.value.missingPages.join('、'):manifest.value.missingPages)||'无'}</p>
              {canEdit.value?<><label>预计页数<input class="field" type="number" min="1" max="40" value={expected.value} onInput={e=>expected.value=Number((e.target as HTMLInputElement).value)} /></label>
              <label>页码<input class="field" type="number" min="1" max="40" value={order.value} onInput={e=>order.value=Number((e.target as HTMLInputElement).value)} /></label>
              <input aria-label="上传原稿图片" type="file" accept="image/png,image/jpeg" disabled={busy.value||!!pending.value} onChange={chooseFile} />
              {pending.value?<button class="ghost sm" disabled={busy.value} onClick={()=>void op(sendPage)}>重试同一原稿</button>:null}</>:null}</>:null}</div>
            </section></div>:null}
          {s.attempt.submitted?<section><b>已交卷 · 仅待人工复核</b>{s.attempt.answers?.map((a,i)=><p key={a.questionGid}>第 {i+1} 题：{a.pendingReview?'待复核':'未作答'} · 原稿 {a.validPages}/{a.expectedPages} 页{a.missingPages.length?' · 缺页 '+a.missingPages.join('、'):''}</p>)}</section>:
            <button class="primary sm" disabled={!canEdit.value||busy.value||dirty.value.length>0||!!pending.value} onClick={submit}>交卷并冻结</button>}
          {dirty.value.length>0?<p class="mini-hint">仍有未收到服务器回执的文字；到期后不会自动补收。</p>:null}
          {q && (s.attempt.submitted || s.attempt.mode === 'practice') ? <EssayStudyPreview key={q.questionGid} recordGid={p.recordGid} questionGid={q.questionGid}/> : null}
          {q && s.attempt.submitted ? <EssayGradingPreview key={q.questionGid} recordGid={p.recordGid} questionGid={q.questionGid} questionGids={s.questions.map(x=>x.questionGid)}/> : null}
          {q && s.attempt.submitted ? <EssayRecitationPreview key={q.questionGid} recordGid={p.recordGid} questionGid={q.questionGid}/> : null}
        </>:<p role="status">读取冻结答卷…</p>}
      </main>}
  },
})