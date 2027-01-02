import {webState} from '../../shared/api/web-state'
import { defineComponent, onBeforeUnmount, onMounted, ref } from 'vue'

// Keep the right pane usable at every zoom and viewport size.
export const splitMax = (width:number,minWidth=230,reserveWidth=420) => Math.max(minWidth, Math.min(900, width-reserveWidth))
export const clampSplit = (value:number,width:number,minWidth=230,reserveWidth=420) => Math.round(Math.max(minWidth,Math.min(splitMax(width,minWidth,reserveWidth),value)))

export default defineComponent({
 props:{storageKey:{type:String,required:true},minWidth:{type:Number,default:230},reserveWidth:{type:Number,default:420},label:{type:String,default:'调整目录宽度'}},
 setup(p){
  const handle=ref<HTMLElement>()
  const now=ref(318),max=ref(900),dragging=ref(false)
  const key='fenbi.workbench.split.'+p.storageKey
  const parent=()=>handle.value?.parentElement
  const left=()=>handle.value?.previousElementSibling as HTMLElement|undefined
  let observer:ResizeObserver|undefined
  let drag:{id:number,x:number,width:number,scale:number,previous:string}|undefined
  const measure=()=>{
   const box=parent(),pane=left()
   if(box&&pane&&handle.value?.offsetWidth){max.value=splitMax(box.clientWidth,p.minWidth,p.reserveWidth);now.value=pane.offsetWidth}
  }
  const set=(value:number)=>{
   const box=parent()
   if(!box)return
   const width=clampSplit(value,box.clientWidth,p.minWidth,p.reserveWidth)
   box.style.setProperty('--wb-split-width',width+'px')
   now.value=width;max.value=splitMax(box.clientWidth,p.minWidth,p.reserveWidth)
  }
  const save=()=>{try{webState.setItem(key,String(now.value))}catch{}}
  const reset=()=>{parent()?.style.removeProperty('--wb-split-width');try{webState.removeItem(key)}catch{}measure()}
  function start(e:PointerEvent){
   const box=parent(),pane=left(),el=handle.value
   if(!box||!pane||!el||e.button!==0||drag)return
   const scale=box.getBoundingClientRect().width/box.offsetWidth
   if(!Number.isFinite(scale)||scale<=0)return
   drag={id:e.pointerId,x:e.clientX,width:pane.offsetWidth,scale,previous:box.style.getPropertyValue('--wb-split-width')}
   dragging.value=true;box.classList.add('wb-split-dragging')
   el.setPointerCapture(e.pointerId);e.preventDefault()
  }
  function move(e:PointerEvent){if(drag?.id===e.pointerId)set(drag.width+(e.clientX-drag.x)/drag.scale)}
  function end(e:PointerEvent,cancel=false){
   if(drag?.id!==e.pointerId)return
   const previous=drag.previous;drag=undefined;dragging.value=false;parent()?.classList.remove('wb-split-dragging')
   if(cancel){const style=parent()?.style;if(previous)style?.setProperty('--wb-split-width',previous);else style?.removeProperty('--wb-split-width');measure()}
   else save()
   if(handle.value?.hasPointerCapture(e.pointerId))handle.value.releasePointerCapture(e.pointerId)
  }
  function keyboard(e:KeyboardEvent){
   const box=parent(),pane=left();if(!box||!pane)return
   const delta=e.shiftKey?64:16
   const value=e.key==='ArrowLeft'?pane.offsetWidth-delta:e.key==='ArrowRight'?pane.offsetWidth+delta:e.key==='Home'?p.minWidth:e.key==='End'?splitMax(box.clientWidth,p.minWidth,p.reserveWidth):null
   if(value===null)return
   e.preventDefault();set(value);save()
  }
  const lost=(e:PointerEvent)=>end(e,true)
  onMounted(()=>{
   const box=parent();if(!box)return
   handle.value?.addEventListener("lostpointercapture",lost)
   try{const raw=webState.getItem(key),n=Number(raw);if(raw!==null&&Number.isFinite(n)&&n>=p.minWidth&&n<=900)box.style.setProperty('--wb-split-width',n+'px')}catch{}
   if(typeof ResizeObserver!=='undefined'){observer=new ResizeObserver(measure);observer.observe(box);const pane=left();if(pane)observer.observe(pane)}
   measure()
  })
  onBeforeUnmount(()=>{observer?.disconnect();handle.value?.removeEventListener("lostpointercapture",lost);parent()?.classList.remove('wb-split-dragging');parent()?.style.removeProperty('--wb-split-width')})
  return ()=> <div ref={handle} class={['wb-splitter',dragging.value&&'dragging']} role="separator" aria-orientation="vertical" aria-label={p.label} aria-valuemin={p.minWidth} aria-valuemax={max.value} aria-valuenow={now.value} tabindex={0} title={p.label+' · 双击恢复默认'} onPointerdown={start} onPointermove={move} onPointerup={e=>end(e)} onPointercancel={e=>end(e,true)} onKeydown={keyboard} onDblclick={reset}/>
 }
})
