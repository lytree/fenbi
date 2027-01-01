// Shared dedicated essay attempt; learning access is capability-gated by the shell and server.
import { computed, defineComponent, onBeforeUnmount, onMounted, nextTick, ref, type PropType } from 'vue'
import { loadServerSession, ServerRequestError } from '../../shared/api/server-api'
import {essayRequest,type EssayAccess} from '../../features/learning/essay-client'
import {askConfirm} from '../../features/editor/paper-store'
import './essay-attempt-preview.scss'
import { defaultEssayLayout, clampEssayRatio, clampEssayPosition, essaySafeRich, essayWideWidth, verifiedEssayMaterials, essayMaterialKey, essayMaterialText, type EssayPublicMaterial, type EssayLayoutMode, type EssayLayoutPosition } from './essayLayout'
import EssayStudyPreview from './EssayStudyPreview'
import {renderMaterial,renderStem} from '../../shared/render/markdown'
import EssayDraftPagesPanel from './EssayDraftPagesPanel'
import EssayRecitationPreview from './EssayRecitationPreview'
import EssayGradingPreview from './EssayGradingPreview'
type AnswerSummary = { questionGid:string;hasText:boolean;validPages:number;expectedPages:number;missingPages:number[];pendingReview:boolean }
type Attempt = { recordGid:string;revision:number;mode:string;state:string;deadlineAt:number;serverNow:number;canReceive:boolean;submitted:boolean;answers?:AnswerSummary[] }
type Question = { questionGid:string;position:number;stem:string;material:string;kind:string;minWords:number;maxWords:number;fullCentipoints:number;formatHint?:string|null;answerFormat?:string|null;materials?:EssayPublicMaterial[]|null }
type NoticeFields = {title:string;salutation:string;body:string;signature:string}
const emptyNotice=():NoticeFields=>({title:"",salutation:"",body:"",signature:""})
const noticeLabels:Record<keyof NoticeFields,string>={title:"标题",salutation:"称谓",body:"正文",signature:"落款"}
const composeNotice=(f:NoticeFields)=>[f.title,f.salutation,f.body,f.signature].join("\n")
const sameNotice=(a:NoticeFields|null,b:NoticeFields|null)=>!!a&&!!b&&(Object.keys(noticeLabels) as (keyof NoticeFields)[]).every(k=>a[k]===b[k])
const verifiedNotice=(f:unknown,text:string):NoticeFields|null=>{if(!f||typeof f!=="object"||Object.keys(f).length!==4)return null;const value=f as NoticeFields;return Object.keys(noticeLabels).every(k=>typeof value[k as keyof NoticeFields]==="string")&&composeNotice(value)===text?value:null}
type Draft = { questionGid:string;text:string;revision:number;receivedAt:number;sections?:NoticeFields|null }
type Snapshot = {attempt:Attempt;questions:Question[];drafts:Draft[]}
const count=(s:string)=>Array.from(s).filter(c=>!/[\t\n\v\f\r\u0020\u0085\u00a0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000]/u.test(c)).length
export default defineComponent({
  name:'EssayAttemptPreview',props:{recordGid:{type:String,required:true},access:{type:String as PropType<EssayAccess>,default:'editor'},onBack:Function},
  setup(p){
    const snapshot=ref<Snapshot|null>(null),selected=ref(''),texts=ref<Record<string,string>>({}),dirty=ref<string[]>([])
    const noticeFields=ref<Record<string,NoticeFields|null>>({})
    const bases=ref<Record<string,{draftRev:number;attemptRev:number}>>({})
    const busy=ref(false),error=ref(''),notice=ref(''),remaining=ref(0),pendingImage=ref(false)
    let timer:number|undefined;let clockTimer:number|undefined;let anchor=0;let pollBusy=false;let pollEpoch=0;let stopped=false
    const layoutPositions=ref<Record<string,EssayLayoutPosition>>({})
    const host=ref<HTMLElement>(),materialPane=ref<HTMLElement>(),answerPane=ref<HTMLElement>(),answerInput=ref<HTMLTextAreaElement>()
    const layoutWidth=ref(typeof window==='undefined'?1024:window.innerWidth)
    let resize:ResizeObserver|undefined
    const question=computed(()=>snapshot.value?.questions.find(q=>q.questionGid===selected.value))
    const layoutMode=computed(()=>layoutPositions.value[selected.value]?.mode??defaultEssayLayout(question.value?.kind??'',layoutWidth.value))
    const layoutRatio=computed(()=>clampEssayRatio(layoutPositions.value[selected.value]?.ratio??42))
    const wide=computed(()=>layoutWidth.value>=essayWideWidth)
    const zoom=ref(''),zoomDialog=ref<HTMLDialogElement>();let zoomReturn:HTMLElement|undefined
    const materials=computed(()=>verifiedEssayMaterials(question.value?.materials,question.value?.material??''))
    const materialKey=computed(()=>materials.value.find(m=>essayMaterialKey(m)===layoutPositions.value[selected.value]?.materialKey)?layoutPositions.value[selected.value]!.materialKey!:materials.value[0]?essayMaterialKey(materials.value[0]):"legacy")
    const materialHtml=computed(()=>essaySafeRich(renderMaterial(materials.value.find(m=>essayMaterialKey(m)===materialKey.value)?essayMaterialText(materials.value.find(m=>essayMaterialKey(m)===materialKey.value)!):question.value?.material??''),bound?.baseUrl))
    const stemHtml=computed(()=>essaySafeRich(renderStem(question.value?.stem??''),bound?.baseUrl))
    const zoomImage=async(e:MouseEvent|KeyboardEvent)=>{if(e instanceof KeyboardEvent&&e.key!=='Enter'&&e.key!==' ')return;const img=(e.target as HTMLElement)?.closest('img');if(!img)return;e.preventDefault();zoomReturn=img;zoom.value=img.src;await nextTick();zoomDialog.value?.showModal?.()}
    const closeZoom=()=>{zoomDialog.value?.close?.();zoom.value='';zoomReturn?.focus();zoomReturn=undefined}
    const rememberLayout=()=>{const id=selected.value;if(!id)return;const previous=layoutPositions.value[id]??{};const t=answerInput.value
      layoutPositions.value[id]={...previous,
        ...(layoutMode.value!=='answer'&&materialPane.value?{materialScroll:materialPane.value.scrollTop,materialKey:materialKey.value,materialScrolls:{...previous.materialScrolls,[materialKey.value]:materialPane.value.scrollTop}}:{}),
        ...(layoutMode.value!=='material'&&answerPane.value?{answerScroll:answerPane.value.scrollTop}:{}),
        ...(layoutMode.value!=='material'&&t?{selectionStart:t.selectionStart,selectionEnd:t.selectionEnd,textScroll:t.scrollTop}:{})}}
    const restoreLayout=async()=>{const id=selected.value,key=materialKey.value;await nextTick();if(selected.value!==id||materialKey.value!==key)return;const v=layoutPositions.value[id]??{}
      if(layoutMode.value!=='answer'&&materialPane.value)materialPane.value.scrollTop=v.materialScrolls?.[materialKey.value]??(materialKey.value==="legacy"?v.materialScroll??0:0)
      if(layoutMode.value!=='material'&&answerPane.value)answerPane.value.scrollTop=v.answerScroll??0
      const t=answerInput.value;if(layoutMode.value!=='material'&&t){t.setSelectionRange(clampEssayPosition(v.selectionStart,t.value.length),clampEssayPosition(v.selectionEnd,t.value.length));t.scrollTop=v.textScroll??0}}
    const chooseMaterial=(key:string)=>{if(!materials.value.some(m=>essayMaterialKey(m)===key))return;closeZoom();rememberLayout();layoutPositions.value[selected.value]={...(layoutPositions.value[selected.value]??{}),materialKey:key};void restoreLayout()}
    const chooseLayout=(mode:EssayLayoutMode)=>{rememberLayout();layoutPositions.value[selected.value]={...(layoutPositions.value[selected.value]??{}),mode};void restoreLayout()}
    const changeRatio=(ratio:number)=>{layoutPositions.value[selected.value]={...(layoutPositions.value[selected.value]??{}),ratio:clampEssayRatio(ratio)}}
    const updateWidth=()=>{if(host.value)layoutWidth.value=host.value.getBoundingClientRect().width||window.innerWidth}
    const observeHost=(element:unknown)=>{const next=element instanceof HTMLElement?element:undefined;if(host.value===next)return;resize?.disconnect();host.value=next;if(next){updateWidth();if(typeof ResizeObserver!=='undefined'){resize=new ResizeObserver(updateWidth);resize.observe(next)}}}
    const dragRatio=(e:PointerEvent)=>{if(!host.value||!wide.value||e.buttons===0)return;const area=host.value.getBoundingClientRect();changeRatio((e.clientX-area.left)/area.width*100)}
    const serverDraft=computed(()=>snapshot.value?.drafts.find(d=>d.questionGid===selected.value))
    const displayedNotice=computed(()=>snapshot.value?.attempt.submitted?(serverDraft.value?verifiedNotice(serverDraft.value.sections,serverDraft.value.text):null):noticeFields.value[selected.value])
    const changedRemotely=computed(()=>!!bases.value[selected.value]&&(bases.value[selected.value].draftRev!==(serverDraft.value?.revision??0)||bases.value[selected.value].attemptRev!==snapshot.value?.attempt.revision))
    const canEdit=computed(()=>!!snapshot.value?.attempt.canReceive&&!snapshot.value?.attempt.submitted&&
      (snapshot.value?.attempt.mode==='practice'||remaining.value>0))
    const path=()=>'/'+encodeURIComponent(p.recordGid)
    const bound=loadServerSession();const session=()=>{const s=loadServerSession();if(p.access==="client"&&(!bound||bound.token!==s?.token||bound.baseUrl!==s?.baseUrl))throw new ServerRequestError("学习空间已切换",401);if(!s)throw Error('请登录学习服务');return s}
    const call=<T,>(suffix:string,method?:string,body?:unknown)=>essayRequest<T>(session(),p.access,path()+suffix,method?{method,headers:{'content-type':'application/json'},body:JSON.stringify(body)}:undefined)
    const tick=()=>{const a=snapshot.value?.attempt;remaining.value=a?.deadlineAt?Math.max(0,a.deadlineAt-a.serverNow-(performance.now()-anchor)):0}
    const refresh=async()=>{if(pollBusy||stopped||busy.value)return;pollBusy=true;const epoch=++pollEpoch
      try{const next=await call<Snapshot>('/drafts');if(stopped||epoch!==pollEpoch)return;snapshot.value=next;anchor=performance.now();tick()
        for(const q of next.questions){
          const id=q.questionGid,d=next.drafts.find(d=>d.questionGid===id),base=bases.value[id]
          // A lost response may still be proven accepted by the exact server revision and text.
          if(base&&d&&d.revision===base.draftRev+1&&d.text===texts.value[id]&&(!noticeFields.value[id]||sameNotice(noticeFields.value[id],verifiedNotice(d.sections,d.text)))){dirty.value=dirty.value.filter(x=>x!==id);delete bases.value[id];notice.value='服务器已确认相同文字。'}
          if(!dirty.value.includes(id)){texts.value[id]=d?.text??'';noticeFields.value[id]=q.kind==="application"&&q.answerFormat==="notice-v1"?(d?verifiedNotice(d.sections,d.text):emptyNotice()):null}
        }
        if(!selected.value)selected.value=next.questions[0]?.questionGid??''
      }catch(e){if(stopped||epoch!==pollEpoch)return;if(p.access==='client'&&e instanceof ServerRequestError&&[401,403,404,503].includes(e.status)){snapshot.value=null}error.value=e instanceof Error?e.message:'读取答卷失败'}finally{if(epoch===pollEpoch)pollBusy=false}}
    const warnUnsaved=(e:BeforeUnloadEvent)=>{if(dirty.value.length||pendingImage.value){e.preventDefault();e.returnValue="";}}
    onMounted(()=>{window.addEventListener('beforeunload',warnUnsaved);window.addEventListener('resize',updateWidth);void refresh();timer=window.setInterval(()=>void refresh(),2000);clockTimer=window.setInterval(tick,250)})
    onBeforeUnmount(()=>{window.removeEventListener("beforeunload",warnUnsaved);stopped=true;resize?.disconnect();window.removeEventListener("resize",updateWidth);window.clearInterval(timer);window.clearInterval(clockTimer)})
    const choose=(qid:string)=>{if(busy.value)return;if(pendingImage.value){error.value='先处理未确认的原稿上传';return}closeZoom();rememberLayout();const prev=question.value;const next=snapshot.value?.questions.find(x=>x.questionGid===qid);if(!layoutPositions.value[qid]&&prev?.material&&prev.material===next?.material){const prevKeys=verifiedEssayMaterials(prev.materials,prev.material).map(essayMaterialKey),nextKeys=verifiedEssayMaterials(next.materials,next.material).map(essayMaterialKey);if(JSON.stringify(prevKeys)===JSON.stringify(nextKeys)){const old=layoutPositions.value[selected.value];layoutPositions.value[qid]={materialScroll:old?.materialScroll,materialKey:old?.materialKey,materialScrolls:{...old?.materialScrolls}}}};selected.value=qid;error.value='';void restoreLayout()}
    const op=async(fn:()=>Promise<void>)=>{if(busy.value||stopped)return;busy.value=true;error.value='';notice.value=''
      // An explicit action must not be dropped by a read-only poll, especially near the deadline.
      // Invalidate that response; server CAS/deadline remains authoritative and the action refreshes afterward.
      if(pollBusy){pollEpoch++;pollBusy=false}
      try{await fn()}catch(e){error.value=e instanceof Error?e.message:'操作失败'}finally{busy.value=false;void refresh()}}
    const save=()=>void op(async()=>{if(!canEdit.value||!question.value||!snapshot.value||changedRemotely.value||!dirty.value.includes(question.value.questionGid))return
      const q=question.value.questionGid,base=bases.value[q]??{draftRev:serverDraft.value?.revision??0,attemptRev:snapshot.value.attempt.revision}
      await call('/drafts/'+encodeURIComponent(q),'PUT',{baseAttemptRev:base.attemptRev,baseRev:base.draftRev,text:texts.value[q]??'',...(noticeFields.value[q]?{sections:noticeFields.value[q]}:{})})
      dirty.value=dirty.value.filter(x=>x!==q);delete bases.value[q];notice.value='服务器已接收文字。'})
    const resolveConflict=()=>void op(async()=>{if(!changedRemotely.value||!snapshot.value||!canEdit.value)return;const q=selected.value,latest=serverDraft.value;if(await askConfirm('答卷版本冲突','另一端已修改本题。当前服务器文字已显示，请确认是否保留本地文字为新草稿？','保留本地并重新核对')){bases.value[q]={draftRev:latest?.revision??0,attemptRev:snapshot.value.attempt.revision};notice.value='已重新绑定当前服务器版本；请再次明确保存。'}})
    const markDirty=(id:string)=>{if(!snapshot.value)return;if(!dirty.value.includes(id)){dirty.value=[...dirty.value,id];bases.value[id]={draftRev:serverDraft.value?.revision??0,attemptRev:snapshot.value.attempt.revision}}}
    const changeNotice=(id:string,key:keyof NoticeFields,value:string)=>{const f=noticeFields.value[id];if(!f)return;const next={...f,[key]:value};noticeFields.value[id]=next;texts.value[id]=composeNotice(next);markDirty(id)}
    const convertNotice=async(id:string)=>{if(!canEdit.value||!await askConfirm("转换为通知四栏","旧原文将完整放入正文，不自动拆分。","转换"))return;const f={...emptyNotice(),body:texts.value[id]??""};noticeFields.value[id]=f;texts.value[id]=composeNotice(f);markDirty(id)}
    const submit=()=>void op(async()=>{if(!snapshot.value||dirty.value.length||pendingImage.value||!canEdit.value)return
      await call('/submit','POST',{baseAttemptRev:snapshot.value.attempt.revision});notice.value='服务器已冻结答卷。'})
    return()=>{const s=snapshot.value,q=question.value
      const total=Math.ceil(remaining.value/1000),clock=String(Math.floor(total/60)).padStart(2,'0')+':'+String(total%60).padStart(2,'0')
      return <main class="essay-attempt-preview"><header><div>{p.onBack?<button class="ghost sm" onClick={()=>void op(async()=>{if((dirty.value.length||pendingImage.value)&&!await askConfirm('离开答卷','仍有未收件内容，离开将不自动保存，是否继续？','返回目录'))return;p.onBack?.()})}>返回申论目录</button>:null}<b>申论答题卡{p.access==='editor'?' · 隔离验证':''}</b><small>{p.access==='client'?'服务器权威收件与截止':'练习原型，正式学习入口未开放'}</small></div><b>{s?.attempt.mode==='simulation'?clock:'不限时'}</b></header>
        {error.value?<p role="alert">{error.value}</p>:null}{notice.value?<p role="status">{notice.value}</p>:null}
        {s?<><div class="essay-question-nav">{s.questions.map(x=><button class="ghost sm" aria-pressed={selected.value===x.questionGid} disabled={busy.value} onClick={()=>choose(x.questionGid)}>{x.position+1}</button>)}</div>
                    {q?<><div class="essay-layout-actions" role="group" aria-label="申论材料与作答布局">
            {([['material','只看材料'],['split','材料与作答'],['answer','专注作答']] as [EssayLayoutMode,string][]).map(([mode,label])=><button class="ghost sm" aria-pressed={layoutMode.value===mode} onClick={()=>chooseLayout(mode)}>{label}</button>)}
          </div><div ref={observeHost} class={['essay-attempt-grid','essay-layout-'+layoutMode.value,wide.value?'essay-layout-wide':'essay-layout-narrow']} style={{'--essay-material-ratio':`${layoutRatio.value}%`}}>
            <section ref={materialPane} class="essay-layout-material" hidden={layoutMode.value==='answer'}><b>关联材料</b>{materials.value.length>1?<label class="essay-material-menu">选择关联材料<select class="field" aria-label="选择关联材料" value={materialKey.value} onChange={e=>chooseMaterial((e.target as HTMLSelectElement).value)}>{materials.value.map((m,i)=><option key={essayMaterialKey(m)} value={essayMaterialKey(m)}>{i+1}. {m.title}</option>)}</select></label>:null}<div class="essay-material" innerHTML={materialHtml.value} onClick={zoomImage} onKeydown={zoomImage}/></section>
            {wide.value&&layoutMode.value==='split'?<div class="essay-layout-divider" role="separator" aria-label="材料分栏宽度" aria-orientation="vertical" aria-valuemin={25} aria-valuemax={70} aria-valuenow={Math.round(layoutRatio.value)} tabindex={0}
              onPointerdown={e=>{(e.currentTarget as HTMLElement).setPointerCapture?.(e.pointerId);dragRatio(e)}} onPointermove={dragRatio} onKeydown={e=>{if(e.key==='ArrowLeft'||e.key==='ArrowRight'){e.preventDefault();changeRatio(layoutRatio.value+(e.key==='ArrowLeft'?-2:2))}}}/>:null}
            <section ref={answerPane} class="essay-layout-answer" hidden={layoutMode.value==='material'}>
            <b>第 {q.position+1} 题 · {q.fullCentipoints/100} 分</b><div class="essay-stem" innerHTML={stemHtml.value} onClick={zoomImage} onKeydown={zoomImage}/>{q.formatHint?<p class="essay-format-hint"><b>格式要求：</b>{q.formatHint}</p>:null}<p>字数 {q.minWords}–{q.maxWords} · 已输入 {count(s.attempt.submitted?serverDraft.value?.text??'':texts.value[q.questionGid]??'')}</p>
            {displayedNotice.value?<div class="essay-notice-fields">{(Object.keys(noticeLabels) as (keyof NoticeFields)[]).map(key=><label key={key}><span>{noticeLabels[key]}</span><textarea ref={key==="body"?answerInput:undefined} class="field" aria-label={noticeLabels[key]} rows={key==="body"?6:key==="signature"?2:1} disabled={!canEdit.value||busy.value} value={displayedNotice.value?.[key]??""} onInput={e=>changeNotice(q.questionGid,key,(e.target as HTMLTextAreaElement).value)}/></label>)}</div>:<>
            <textarea ref={answerInput} class="field" aria-label="文字作答" rows={9} disabled={!canEdit.value||busy.value} value={s.attempt.submitted?serverDraft.value?.text??'':texts.value[q.questionGid]??''}
              onInput={e=>{texts.value[q.questionGid]=(e.target as HTMLTextAreaElement).value;if(!dirty.value.includes(q.questionGid)){dirty.value=[...dirty.value,q.questionGid];bases.value[q.questionGid]={draftRev:serverDraft.value?.revision??0,attemptRev:s.attempt.revision}}}} />
            {q.kind==="application"&&q.answerFormat==="notice-v1"&&canEdit.value?<button class="ghost sm" onClick={()=>void convertNotice(q.questionGid)}>保留原文并转换为通知四栏</button>:null}</>}
            {changedRemotely.value&&!s.attempt.submitted?<div role="alert" class="essay-conflict"><b>另一端已更新文字</b><p>服务器当前文字：</p><pre>{serverDraft.value?.text??'（空白）'}</pre><button class="ghost sm" disabled={busy.value} onClick={resolveConflict}>核对并保留本地版本</button></div>:null}
            <button class="primary sm" disabled={!canEdit.value||busy.value||changedRemotely.value||!dirty.value.includes(q.questionGid)} onClick={save}>保存文字</button>
            <EssayDraftPagesPanel key={q.questionGid} recordGid={p.recordGid} questionGid={q.questionGid} canReceive={canEdit.value} onPendingChange={v=>pendingImage.value=v}/>
            </section></div></>:null}
          {s.attempt.submitted?<section><b>已交卷 · {s.attempt.answers?.some(a=>a.pendingReview)?"待人工复核":"已完成复核"}</b>{s.attempt.answers?.map((a,i)=><p key={a.questionGid}>第 {i+1} 题：{a.pendingReview?'待复核':a.hasText||a.validPages>0?'已复核':'未作答'} · 原稿 {a.validPages}/{a.expectedPages} 页{a.missingPages.length?' · 缺页 '+a.missingPages.join('、'):''}</p>)}</section>:
            <button class="primary sm" disabled={!canEdit.value||busy.value||dirty.value.length>0||pendingImage.value} onClick={submit}>交卷并冻结</button>}
          {dirty.value.length>0?<div class="essay-conflict"><p class="mini-hint">仍有未收到服务器回执的文字；到期后不会自动补收。</p>{s.attempt.submitted?<details><summary>查看未收件本地文字（不计入答卷）</summary>{dirty.value.map(id=><pre key={id}>{texts.value[id]}</pre>)}</details>:null}</div>:null}
          {q && (s.attempt.submitted || s.attempt.mode === 'practice') ? <EssayStudyPreview key={q.questionGid} recordGid={p.recordGid} questionGid={q.questionGid} access={p.access}/> : null}
          {q && s.attempt.submitted ? <EssayGradingPreview key={q.questionGid} recordGid={p.recordGid} questionGid={q.questionGid} access={p.access} questionGids={s.questions.map(x=>x.questionGid)}/> : null}
          {q && s.attempt.submitted ? <EssayRecitationPreview key={q.questionGid} recordGid={p.recordGid} questionGid={q.questionGid} access={p.access}/> : null}
        </>:<p role="status">读取冻结答卷…</p>}
        <dialog ref={zoomDialog} class="essay-image-zoom" aria-label="材料或题干图片" onClose={closeZoom}>{zoom.value?<><button class="ghost sm" onClick={closeZoom}>关闭图片</button><img src={zoom.value} alt="材料或题干放大图片"/></>:null}</dialog>
      </main>}
  },
})