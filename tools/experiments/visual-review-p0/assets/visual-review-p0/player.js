/* Isolated P0 viewer: no bridge, fetch, persistence, storage, or grading. */
(function(){
  'use strict'
  const api=globalThis.FenbiVisualScene, scene=globalThis.FenbiCubeFixture
  const $=id=>document.getElementById(id)
  const root=$('stage'),range=$('fold'),status=$('status')
  if(!api||!api.validateScene(scene).ok){
    status.textContent='场景不完整，无法加载'
    document.querySelectorAll('button,input').forEach(x=>x.disabled=true)
    return
  }
  const ns='http://www.w3.org/2000/svg'
  let yaw=0,pitch=0,selected='',progress=0,drag=null,moved=false
  let poses=[]
  function node(tag,attrs,text){
    const el=document.createElementNS(ns,tag)
    Object.entries(attrs).forEach(([key,value])=>el.setAttribute(key,String(value)))
    if(text!==undefined)el.textContent=text
    return el
  }
  function camera(p){
    const rad=Math.PI/180,cy=Math.cos(yaw*rad),sy=Math.sin(yaw*rad)
    const cp=Math.cos(pitch*rad),sp=Math.sin(pitch*rad)
    const x=cy*p[0]+sy*p[2],z=-sy*p[0]+cy*p[2]
    return [x,cp*p[1]-sp*z,sp*p[1]+cp*z]
  }
  function refresh(){
    // Fixed bounding scale includes all six panels in their fully open state.
    // Pan is automatically centered after projection; it never changes model geometry.
    poses=api.foldScene(scene,progress)
    const view=poses.map(p=>({...p,vertices:p.vertices.map(camera),arrow:p.arrow.map(camera),center:camera(p.center),lab:camera(p.lab)}))
    const pts=view.flatMap(p=>p.vertices)
    const minX=Math.min(...pts.map(p=>p[0])),maxX=Math.max(...pts.map(p=>p[0]))
    const minY=Math.min(...pts.map(p=>p[1])),maxY=Math.max(...pts.map(p=>p[1]))
    const ox=(minX+maxX)/2,oy=(minY+maxY)/2
    const scale=Math.min(240,540/Math.max(.2,maxX-minX),350/Math.max(.2,maxY-minY))
    const project=p=>[320+(p[0]-ox)*scale,210-(p[1]-oy)*scale]
    const pointList=points=>points.map(p=>project(p).join(',')).join(' ')
    const fragment=document.createDocumentFragment()
    view.sort((a,b)=>a.center[2]-b.center[2]||a.id.localeCompare(b.id))
    for(const p of view){
      const g=node('g',{'data-face':p.id})
      g.append(node('polygon',{points:pointList(p.vertices),class:'face'+(Number(p.id.slice(1))%2?' face-alt':'')+(p.id===selected?' selected':'')}))
      g.append(node('polygon',{points:pointList(p.arrow),class:'arrow'}))
      const [x,y]=project(p.lab)
      g.append(node('text',{x,y,class:'label'},p.id))
      fragment.append(g)
    }
    root.replaceChildren(fragment)
    status.textContent='已离线载入 · 6 面 · 折叠 '+Math.round(progress*100)+'%'+(selected?' · 选中 '+selected:'')
    $('fold-out').textContent=Math.round(progress*100)+'%'
    document.querySelectorAll('#faces button').forEach(button=>button.setAttribute('aria-pressed',String(button.dataset.face===selected)))
    // Deterministic public evidence for the isolated acceptance harness (no private values).
    root.dataset.progress=String(progress)
    root.dataset.selected=selected
    root.dataset.yaw=String(yaw)
    root.dataset.pitch=String(pitch)
  }
  function setProgress(value){progress=Math.max(0,Math.min(1,value));range.value=String(Math.round(progress*100));refresh()}
  const cameraSet=(a,b)=>{yaw=a;pitch=b;refresh()}
  function rotate(d){yaw=(yaw+d+360)%360;refresh()}
  range.addEventListener('input',()=>setProgress(Number(range.value)/100))
  $('open').addEventListener('click',()=>setProgress(0))
  $('close').addEventListener('click',()=>{if(yaw===0&&pitch===0){yaw=35;pitch=-30}setProgress(1)})
  $('left').addEventListener('click',()=>rotate(-15))
  $('right').addEventListener('click',()=>rotate(15))
  $('top').addEventListener('click',()=>cameraSet(0,-90))
  $('front').addEventListener('click',()=>cameraSet(0,0))
  $('reset').addEventListener('click',()=>{yaw=0;pitch=0;selected='';setProgress(0)})
  for(const f of scene.faces){
    const b=document.createElement('button');b.type='button';b.dataset.face=f.id;b.textContent=f.id;b.setAttribute('aria-pressed','false')
    b.addEventListener('click',()=>{selected=selected===f.id?'':f.id;refresh()});$('faces').append(b)
  }
  root.addEventListener('pointerdown',e=>{
    if(drag!==null||!e.isPrimary||(e.pointerType==='mouse'&&e.button!==0))return
    drag={id:e.pointerId,x:e.clientX,y:e.clientY,target:e.target.closest('[data-face]')?.dataset.face||''};moved=false
    root.setPointerCapture?.(e.pointerId)
  })
  root.addEventListener('pointermove',e=>{
    if(!drag||e.pointerId!==drag.id)return
    const dx=e.clientX-drag.x,dy=e.clientY-drag.y
    if(!moved&&Math.abs(dx)+Math.abs(dy)<5)return
    moved=true;drag.x=e.clientX;drag.y=e.clientY
    yaw=(yaw+dx*.5+360)%360;pitch=Math.max(-90,Math.min(90,pitch+dy*.5));refresh()
  })
  function endDrag(e){
    if(!drag||e.pointerId!==drag.id)return
    if(e.type==='pointerup'&&!moved&&drag.target){selected=selected===drag.target?'':drag.target;refresh()}
    drag=null
  }
  for(const event of ['pointerup','pointercancel','lostpointercapture']) root.addEventListener(event,endDrag)
  root.addEventListener('keydown',e=>{
    if(!['ArrowLeft','ArrowRight','ArrowUp','ArrowDown','Home'].includes(e.key))return
    e.preventDefault()
    if(e.key==='ArrowLeft')rotate(-15)
    else if(e.key==='ArrowRight')rotate(15)
    else if(e.key==='Home')$('reset').click()
    else cameraSet(yaw,Math.max(-90,Math.min(90,pitch+(e.key==='ArrowUp'?-15:15))))
  })
  refresh()
})();
