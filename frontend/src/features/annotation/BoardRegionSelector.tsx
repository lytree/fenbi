import { defineComponent, onBeforeUnmount, onMounted, ref } from 'vue'

export type BoardRegion = { x: number; y: number; width: number; height: number }
type Point = { x: number; y: number }
const clamp = (n: number) => Math.max(0, Math.min(1, n))
export function regionFromPoints(a: Point, b: Point): BoardRegion {
  const x = clamp(Math.min(a.x,b.x)), y = clamp(Math.min(a.y,b.y))
  return { x, y, width: clamp(Math.max(a.x,b.x))-x, height: clamp(Math.max(a.y,b.y))-y }
}
export function pixelRegion(region: BoardRegion, width: number, height: number) {
  if (![region.x,region.y,region.width,region.height,width,height].every(Number.isFinite) || region.width<=0 || region.height<=0 || width<=0 || height<=0) throw new Error('无效截图选区')
  const r=regionFromPoints(region,{x:region.x+region.width,y:region.y+region.height})
  const x=Math.floor(r.x*width), y=Math.floor(r.y*height)
  const right=Math.min(width,Math.ceil((r.x+r.width)*width)), bottom=Math.min(height,Math.ceil((r.y+r.height)*height))
  if(right<=x||bottom<=y)throw new Error('截图选区不在内容区域内')
  return {x,y,width:right-x,height:bottom-y}
}

export default defineComponent({
  name:'BoardRegionSelector',
  props:{surfaceName:{type:String,default:'白板'}},
  emits:{confirm:(_r:BoardRegion)=>true,cancel:()=>true},
  setup(props, {emit}){
    const host=ref<HTMLElement|null>(null)
    const region=ref<BoardRegion>({x:.25,y:.25,width:.5,height:.5})
    let start:Point|null=null, pointer:number|null=null
    const point=(e:PointerEvent):Point=>{
      const box=host.value!.getBoundingClientRect()
      return {x:clamp((e.clientX-box.left)/Math.max(box.width,1)),y:clamp((e.clientY-box.top)/Math.max(box.height,1))}
    }
    const release=()=>{const p=pointer;pointer=null;start=null;if(p!==null&&host.value?.hasPointerCapture(p))host.value.releasePointerCapture(p)}
    const down=(e:PointerEvent)=>{
      if(pointer!==null||e.button!==0)return;e.preventDefault();e.stopPropagation()
      host.value?.focus();start=point(e);pointer=e.pointerId;region.value=regionFromPoints(start,start)
      host.value?.setPointerCapture(e.pointerId)
    }
    const move=(e:PointerEvent)=>{if(pointer!==e.pointerId||!start)return;e.preventDefault();e.stopPropagation();region.value=regionFromPoints(start,point(e))}
    const up=(e:PointerEvent)=>{if(pointer!==e.pointerId)return;move(e);release()}
    const cancel=()=>{release();emit('cancel')}
    const confirm=()=>{const r=region.value;if(r.width>=.01&&r.height>=.01){release();emit('confirm',{...r})}}
    const key=(e:KeyboardEvent)=>{
      if(e.key==='Enter'&&e.target instanceof HTMLButtonElement)return
      if(['Escape','Enter','ArrowLeft','ArrowRight','ArrowUp','ArrowDown'].includes(e.key)){
        e.preventDefault();e.stopPropagation()
        if(e.key==='Escape'){cancel();return}
        if(e.key==='Enter'){confirm();return}
        const dx=e.key==='ArrowLeft'?-.02:e.key==='ArrowRight'?.02:0,dy=e.key==='ArrowUp'?-.02:e.key==='ArrowDown'?.02:0
        const r=region.value
        if(e.shiftKey)region.value={...r,width:Math.max(.01,Math.min(1-r.x,r.width+dx)),height:Math.max(.01,Math.min(1-r.y,r.height+dy))}
        else region.value={...r,x:Math.max(0,Math.min(1-r.width,r.x+dx)),y:Math.max(0,Math.min(1-r.height,r.y+dy))}
      }
    }
    const lost=()=>{if(pointer!==null)cancel()}
    onMounted(()=>{host.value?.addEventListener('lostpointercapture',lost);host.value?.focus()})
    onBeforeUnmount(()=>{host.value?.removeEventListener('lostpointercapture',lost);release()})
    return ()=> <div ref={host} class="awb-board-region" tabindex={0} role="group" aria-label={`框选${props.surfaceName}区域，拖动或方向键移动，Shift 方向键调整范围，回车保存，Esc 取消`}
      onPointerdown={down} onPointermove={move} onPointerup={up} onPointercancel={cancel} onKeydown={key}>
      <div class="awb-board-region-box" style={{left:region.value.x*100+'%',top:region.value.y*100+'%',width:region.value.width*100+'%',height:region.value.height*100+'%'}}/>
      <div class="awb-board-region-actions" onPointerdown={e=>e.stopPropagation()} onPointerup={e=>e.stopPropagation()}>
        <button type="button" class="ghost sm" onClick={cancel}>取消</button>
        <button type="button" class="primary sm" disabled={region.value.width<.01||region.value.height<.01} onClick={confirm}>保存选区 PNG</button>
      </div>
    </div>
  }
})
