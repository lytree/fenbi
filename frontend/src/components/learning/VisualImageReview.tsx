import { computed, defineComponent, nextTick, onBeforeUnmount, ref, shallowRef, watch } from 'vue'
import type { PropType } from 'vue'
import { renderInline, renderStem } from '../../shared/render/markdown'
import type { LearningAnswer, LearningRecord } from '../../features/learning/learning-model'
import { ReviewHistory, cropBetween, initialImageReview, project, reviewImageBinding, trustedReviewImage, unproject } from '../../features/learning/visual-image-review'
import type { ImageReviewState, Point } from '../../features/learning/visual-image-review'
import './VisualImageReview.scss'

/** Use precisely the same renderer as the report, parsed in an inert template. No new network requests here. */
function sourcesOf(answer: LearningAnswer) {
  const el = document.createElement('template')
  el.innerHTML = renderStem(answer.stem) + answer.options.map(o => renderInline(o.text)).join('')
  const raw = [...el.content.querySelectorAll<HTMLImageElement>('img')].map(i=>i.getAttribute('src')||'')
  // Unusable refs are not loaded by the tool; don't substitute another question version.
  return { sources:[...new Set(raw.map(s=>trustedReviewImage(s,location.origin)).filter((s):s is string=>!!s))].slice(0,20),
    missing:raw.some(s=>!trustedReviewImage(s,location.origin))||raw.length>20 }
}
const MAX_BYTES = 24*1024*1024
async function imageOf(src:string,signal:AbortSignal):Promise<ImageBitmap>{
  const response=await fetch(src,{credentials:'same-origin',redirect:'error',signal})
  if(!response.ok||!/^image\/(?:png|jpeg|gif|webp|bmp)(?:;|$)/i.test(response.headers.get('content-type')||''))
    throw new Error('原图资源不可用')
  if(Number(response.headers.get('content-length'))>MAX_BYTES)throw new Error('图片过大')
  const reader=response.body?.getReader()
  if(!reader)throw new Error('无法读取图片')
  const chunks:Uint8Array<ArrayBuffer>[]=[];let bytes=0
  try{while(true){const {done,value}=await reader.read();if(done)break;bytes+=value.byteLength
    if(bytes>MAX_BYTES)throw new Error('图片过大')
    chunks.push(new Uint8Array(value))
  }}finally{await reader.cancel().catch(()=>{})}
  const bitmap=await createImageBitmap(new Blob(chunks,{type:response.headers.get('content-type')||''}))
  if(bitmap.width*bitmap.height>32_000_000){bitmap.close();throw new Error('图片像素过大')}
  return bitmap
}

export default defineComponent({
  name:'VisualImageReview',
  props:{
    record:{type:Object as PropType<LearningRecord>,required:true},
    answer:{type:Object as PropType<LearningAnswer>,required:true},
    currentPosition:{type:Number,required:true},
  },
  setup(props){
    const binding=computed(()=>reviewImageBinding(props.record,props.answer))
    const refs=computed(()=>sourcesOf(props.answer))
    const dialog=ref<HTMLDialogElement|null>(null),canvas=ref<HTMLCanvasElement|null>(null),trigger=ref<HTMLButtonElement|null>(null)
    const active=ref(false),busy=ref(false),notice=ref(''),selected=ref(0)
    const mode=ref<'crop'|'pen'|'line'>('pen')
    let history=new ReviewHistory(),abort:AbortController|null=null
    const state=shallowRef<ImageReviewState>(history.state), loaded=new Map<number,ImageBitmap>()
    let gesture:{from:Point;to:Point;points:Point[];pointer:number}|null=null
    let closed=false
    const update=()=>{state.value=history.state;paint();const i=state.value.overlay;if(i>=0&&!loaded.has(i)&&!busy.value)void load(i,true,true)}
    const change=(patch:Partial<ImageReviewState>)=>{history.change({...history.state,...patch});update()}
    function clear(){
      abort?.abort();abort=null;gesture=null
      loaded.forEach(img=>img.close());loaded.clear()
      history=new ReviewHistory();state.value=history.state;selected.value=0;busy.value=false;notice.value=''
    }
    function close(){
      if(!active.value)return
      active.value=false;clear();if(dialog.value?.open)dialog.value.close()
      void nextTick(()=>{if(!closed)trigger.value?.focus()})
    }
    watch(()=>JSON.stringify([binding.value,props.currentPosition,props.record.gid]),close)
    onBeforeUnmount(()=>{closed=true;close();clear()})
    async function open(){
      if(!binding.value||!refs.value.sources.length)return
      clear();active.value=true
      await nextTick()
      dialog.value?.showModal()
      await load(0)
    }
    async function load(index:number,asOverlay=false,restore=false){
      if(!active.value||!binding.value)return
      const src=refs.value.sources[index]
      if(!src)return
      abort?.abort();const controller=new AbortController();abort=controller
      busy.value=true;notice.value=''
      try{
        let img=loaded.get(index)
        if(!img){
          img=await imageOf(src,controller.signal)
          if(controller.signal.aborted||!active.value||abort!==controller){img.close();return}
          // Keep at most two decoded images in memory: active base and requested overlay.
          for(const [key,value] of loaded)if(key!==selected.value&&key!==index){value.close();loaded.delete(key)}
          loaded.set(index,img)
        }
        if(!asOverlay){
          for(const [key,value] of loaded)if(key!==index){value.close();loaded.delete(key)}
          selected.value=index;history=new ReviewHistory();update()
        }else if(!restore)change({overlay:index,offsetX:0,offsetY:0})
      }catch(e){if(!controller.signal.aborted&&abort===controller)notice.value=e instanceof Error?e.message:'原图不可用'}
      finally{if(abort===controller){busy.value=false;paint()}}
    }
    function paint(){
      const cv=canvas.value,img=loaded.get(selected.value),s=state.value
      if(!cv||!img)return
      const c=s.crop,odd=s.turns%2===1
      const w=img.width*c.w,h=img.height*c.h,ratio=Math.min(1,1200/Math.max(w,h))
      cv.width=Math.max(1,Math.round((odd?h:w)*ratio));cv.height=Math.max(1,Math.round((odd?w:h)*ratio))
      cv.style.setProperty('--visual-aspect',String(cv.width/cv.height));
      const ctx=cv.getContext('2d');if(!ctx)return
      ctx.clearRect(0,0,cv.width,cv.height)
      ctx.save();ctx.scale(cv.width,cv.height)
      const p=project({x:c.x,y:c.y},s),x=project({x:c.x+c.w,y:c.y},s),y=project({x:c.x,y:c.y+c.h},s)
      ctx.transform(x.x-p.x,x.y-p.y,y.x-p.x,y.y-p.y,p.x,p.y)
      ctx.drawImage(img,c.x*img.width,c.y*img.height,c.w*img.width,c.h*img.height,0,0,1,1);ctx.restore()
      const over=loaded.get(s.overlay)
      if(over){const ratio=Math.min(cv.width/over.width,cv.height/over.height),ow=ratio*over.width,oh=ratio*over.height
        ctx.globalAlpha=s.opacity;ctx.drawImage(over,(cv.width-ow)/2+s.offsetX*cv.width,(cv.height-oh)/2+s.offsetY*cv.height,ow,oh);ctx.globalAlpha=1}
      ctx.strokeStyle=getComputedStyle(cv).getPropertyValue('--primary').trim()||'currentColor'
      ctx.lineWidth=Math.max(2,cv.width/280);ctx.lineCap='round';ctx.lineJoin='round'
      function stroke(points:readonly Point[],original=true){
        ctx!.beginPath();points.forEach((p,i)=>{
          const q=original?project(p,s):p
          if(!i)ctx!.moveTo(q.x*cv!.width,q.y*cv!.height)
          else ctx!.lineTo(q.x*cv!.width,q.y*cv!.height)
        });ctx!.stroke()
      }
      s.marks.forEach(p=>stroke(p))
      if(gesture){
        if(mode.value==='crop'){
          const a=gesture.from,b=gesture.to
          ctx.setLineDash([6,5]);ctx.strokeRect(Math.min(a.x,b.x)*cv.width,Math.min(a.y,b.y)*cv.height,Math.abs(a.x-b.x)*cv.width,Math.abs(a.y-b.y)*cv.height);ctx.setLineDash([])
        }else stroke(mode.value==='line'?[gesture.from,gesture.to]:gesture.points,false)
      }
    }
    const pointer=(e:PointerEvent):Point=>{
      const bounds=canvas.value!.getBoundingClientRect()
      return {x:Math.max(0,Math.min(1,(e.clientX-bounds.left)/bounds.width)),y:Math.max(0,Math.min(1,(e.clientY-bounds.top)/bounds.height))}
    }
    function down(e:PointerEvent){if(busy.value||!loaded.has(selected.value)||gesture||e.button!==0)return
      const p=pointer(e);gesture={from:p,to:p,points:[p],pointer:e.pointerId};canvas.value?.setPointerCapture(e.pointerId);e.preventDefault()}
    function move(e:PointerEvent){if(gesture?.pointer!==e.pointerId)return;gesture.to=pointer(e);if(gesture.points.length<500)gesture.points.push(gesture.to);paint()}
    function up(e:PointerEvent){if(gesture?.pointer!==e.pointerId)return
      move(e);const g=gesture;gesture=null
      if(mode.value==='crop'){const c=cropBetween(g.from,g.to,state.value);if(c)change({crop:c});else paint()}
      else if(state.value.marks.length<100){const points=(mode.value==='line'?[g.from,g.to]:g.points).map(p=>unproject(p,state.value));if(points.length>1)change({marks:[...state.value.marks,points]});else paint()}
      else paint()
    }
    function keyboard(e:KeyboardEvent){e.stopPropagation();if(e.key==='Escape'){e.preventDefault();close()}}
    const label=()=>!binding.value?'未验证历史快照，不能使用原图工具':refs.value.sources.length?'原图复盘':'无可信历史原图'
    return ()=>refs.value.sources.length||refs.value.missing?<>
      <button ref={trigger} title={label()} disabled={!binding.value||!refs.value.sources.length} onClick={()=>void open()}>{label()}</button>
      {active.value?<dialog ref={dialog} class="visual-review-dialog" aria-label="历史原图复盘" onKeydown={keyboard}
        onCancel={e=>{e.preventDefault();close()}}>
        <header><h2>第 {props.answer.no} 题 · 原图复盘</h2><button onClick={close}>关闭</button></header>
        <p>仅临时操作历史题图，关闭后清空，不改变答案、批注及成绩。{refs.value.missing?'部分资源不可验证或已丢失。':''}</p>
        <div class="visual-review-toolbar">
          <label>题图 <select disabled={busy.value} value={selected.value} onChange={e=>void load(Number((e.target as HTMLSelectElement).value))}>
            {refs.value.sources.map((_,i)=><option value={i}>图 {i+1}</option>)}</select></label>
          <button disabled={busy.value} onClick={()=>change({turns:(state.value.turns+1)%4})}>旋转 90°</button>
          <button disabled={busy.value} aria-pressed={state.value.mirrorX} onClick={()=>change({mirrorX:!state.value.mirrorX})}>左右翻转</button>
          <button disabled={busy.value} aria-pressed={state.value.mirrorY} onClick={()=>change({mirrorY:!state.value.mirrorY})}>上下翻转</button>
          {(['crop','pen','line'] as const).map((m,i)=><button aria-pressed={mode.value===m} onClick={()=>{gesture=null;mode.value=m;paint()}}>{['框选裁剪','自由标记','直线'][i]}</button>)}
          <button disabled={busy.value||!history.canUndo} onClick={()=>{history.undo();update()}}>撤销</button>
          <button disabled={busy.value||!history.canRedo} onClick={()=>{history.redo();update()}}>重做</button>
          <button disabled={busy.value} onClick={()=>{history.change(initialImageReview());update()}}>复位</button>
        </div>
        <div class="visual-review-toolbar">
          <label>叠加 <select value={state.value.overlay} disabled={busy.value} onChange={e=>{
            const i=Number((e.target as HTMLSelectElement).value);i<0?change({overlay:-1}):void load(i,true)}}>
            <option value={-1}>不叠加</option>{refs.value.sources.map((_,i)=><option value={i}>图 {i+1}</option>)}</select></label>
          {state.value.overlay>=0?<><label>透明度 <input type="range" min="0.1" max="0.9" step="0.1" value={state.value.opacity} onChange={e=>change({opacity:Number((e.target as HTMLInputElement).value)})}/></label>
            {([['左',-.05,0],['右',.05,0],['上',0,-.05],['下',0,.05]] as const).map(([name,x,y])=><button onClick={()=>change({offsetX:Math.max(-1,Math.min(1,state.value.offsetX+x)),offsetY:Math.max(-1,Math.min(1,state.value.offsetY+y))})}>移{name}</button>)}</>:null}
        </div>
        {busy.value?<p role="status">正在读取历史原图…</p>:null}
        {notice.value?<p role="alert">{notice.value}。请保留普通解析，不用当前题图替代。</p>:null}
        <div class="visual-review-stage">
          <canvas hidden={!loaded.has(selected.value)||!!notice.value} ref={canvas} aria-label="原图操作区域"
            onPointerdown={down} onPointermove={move} onPointerup={up} onPointercancel={()=>{gesture=null;paint()}}/>
        </div>
      </dialog>:null}
    </>:null
  },
})
