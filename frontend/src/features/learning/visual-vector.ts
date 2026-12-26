/** G2 manual vector preflight; never executed as HTML/script and not a published learning scene. */
export const operations=['rotate','mirrorX','mirrorY','translate'] as const
export type Operation=typeof operations[number]
export interface VectorPoint {x:number;y:number}
export interface VectorElement {id:string;kind:'point'|'line'|'path'|'polygon';layerId:string;center:VectorPoint;points:VectorPoint[];allowedOperations:Operation[]}
export interface VectorGroup {id:string;center:VectorPoint;elementIds:string[];allowedOperations:Operation[]}
export interface VectorStep {id:string;label:string;targetType:'element'|'group';targetId:string;operation:Operation;quarterTurns:number;dx:number;dy:number}
export interface VectorScene {schemaVersion:1;kind:'vector2d';sceneId:string;questionGid:string;questionRev:number;sceneRev:number;assetHashes:never[];layers:{id:string;z:number}[];elements:VectorElement[];groups:VectorGroup[];steps:VectorStep[]}
type Obj=Record<string,unknown>
const object=(v:unknown):v is Obj=>v!==null&&typeof v==='object'&&!Array.isArray(v)
const shape=(v:unknown,keys:string):v is Obj=>object(v)&&Object.keys(v).length===keys.split(' ').length&&keys.split(' ').every(k=>Object.prototype.hasOwnProperty.call(v,k))
const id=(v:unknown):v is string=>typeof v==='string'&&v.length<=80&&/^[A-Za-z0-9][A-Za-z0-9_.:-]*$/.test(v)&&!/\s/.test(v)
const integer=(v:unknown,min:number,max:number):v is number=>typeof v==='number'&&Number.isInteger(v)&&v>=min&&v<=max
const range=(v:unknown,min:number,max:number):v is number=>typeof v==='number'&&Number.isFinite(v)&&v>=min&&v<=max
const arr=(v:unknown,min:number,max:number):v is unknown[]=>Array.isArray(v)&&v.length>=min&&v.length<=max
const point=(v:unknown):v is VectorPoint=>shape(v,'x y')&&range(v.x,0,1)&&range(v.y,0,1)
const unique=(v:unknown[])=>new Set(v).size===v.length
const ops=(v:unknown):v is Operation[]=>arr(v,0,4)&&unique(v)&&v.every(o=>operations.includes(o as Operation))
const validCoord=(p:VectorPoint)=>range(p.x,-1e-9,1+1e-9)&&range(p.y,-1e-9,1+1e-9)
export function transformVectorPoint(p:VectorPoint,c:VectorPoint,s:VectorStep):VectorPoint{
  let x=p.x-c.x,y=p.y-c.y
  if(s.operation==='translate')return {x:p.x+s.dx,y:p.y+s.dy}
  if(s.operation==='mirrorX')x=-x
  else if(s.operation==='mirrorY')y=-y
  else if(s.operation==='rotate'){if(s.quarterTurns===1)[x,y]=[-y,x];else if(s.quarterTurns===2)[x,y]=[-x,-y];else if(s.quarterTurns===3)[x,y]=[y,-x]}
  return {x:c.x+x,y:c.y+y}
}
function replay(scene:VectorScene,steps:number,validate=false):VectorElement[]|null{
  const elements=new Map(scene.elements.map(e=>[e.id,{...e,points:e.points.map(p=>({...p})),center:{...e.center}}]))
  const groups=new Map(scene.groups.map(g=>[g.id,{...g,center:{...g.center}}]))
  for(const step of scene.steps.slice(0,steps)){
    const group=step.targetType==='group'?groups.get(step.targetId):undefined
    const center=group?.center??elements.get(step.targetId)!.center
    for(const target of group?.elementIds??[step.targetId]){
      const element=elements.get(target)!
      element.points=element.points.map(p=>transformVectorPoint(p,center,step))
      element.center=transformVectorPoint(element.center,center,step)
    }
    if(group)group.center=transformVectorPoint(group.center,center,step)
    if(validate&&((group&&!validCoord(group.center))||[...elements.values()].some(e=>!validCoord(e.center)||!e.points.every(validCoord))))return null
  }
  return [...elements.values()].sort((a,b)=>scene.layers.find(l=>l.id===a.layerId)!.z-scene.layers.find(l=>l.id===b.layerId)!.z)
}
export function vectorFrame(scene:VectorScene,steps:number):VectorElement[]{return replay(scene,steps)??[]}
export function validateVectorScene(v:unknown):{scene:VectorScene|null;issues:string[]}{
  const fail=(issue:string)=>({scene:null,issues:[issue]})
  if(!shape(v,'schemaVersion kind sceneId questionGid questionRev sceneRev assetHashes layers elements groups steps'))return fail('BAD_SCENE')
  if(v.schemaVersion!==1||v.kind!=='vector2d'||!id(v.sceneId)||!id(v.questionGid)||!integer(v.questionRev,1,2147483647)||!integer(v.sceneRev,1,2147483647))return fail('INVALID_SCENE_VERSION')
  if(!arr(v.assetHashes,0,0))return fail('ASSETS_UNSUPPORTED')
  if(!arr(v.layers,1,32)||!v.layers.every(l=>shape(l,'id z')&&id(l.id)&&integer(l.z,0,31)))return fail('INVALID_LAYERS')
  const layers=v.layers as {id:string;z:number}[]
  if(!unique(layers.map(l=>l.id))||!unique(layers.map(l=>l.z)))return fail('INVALID_LAYERS')
  if(!arr(v.elements,1,128))return fail('INVALID_ELEMENTS')
  for(const e of v.elements){
    if(!shape(e,'id kind layerId center points allowedOperations')||!id(e.id)||!layers.some(l=>l.id===e.layerId)||!point(e.center)||!ops(e.allowedOperations)||
       !arr(e.points,1,64)||!e.points.every(point))return fail('INVALID_ELEMENT')
    const n=e.points.length
    if(!(e.kind==='point'&&n===1||e.kind==='line'&&n===2||e.kind==='path'&&n>=2||e.kind==='polygon'&&n>=3))return fail('INVALID_ELEMENT')
  }
  const elements=v.elements as VectorElement[]
  if(!unique(elements.map(e=>e.id))||elements.reduce((sum,e)=>sum+e.points.length,0)>4096)return fail('INVALID_ELEMENTS')
  if(!arr(v.groups,0,32))return fail('INVALID_GROUPS')
  const members=new Set<string>()
  for(const g of v.groups){
    if(!shape(g,'id center elementIds allowedOperations')||!id(g.id)||!point(g.center)||!ops(g.allowedOperations)||!arr(g.elementIds,1,128)||
       !unique(g.elementIds)||!g.elementIds.every(x=>id(x)&&elements.some(e=>e.id===x)&&!members.has(x)))return fail('INVALID_GROUP')
    for(const x of g.elementIds as string[])members.add(x)
  }
  const groups=v.groups as VectorGroup[]
  if(!unique(groups.map(g=>g.id)))return fail('INVALID_GROUPS')
  if(!arr(v.steps,0,64))return fail('INVALID_STEPS')
  for(const s of v.steps){
    if(!shape(s,'id label targetType targetId operation quarterTurns dx dy')||!id(s.id)||!id(s.targetId)||typeof s.label!=='string'||!s.label.trim()||s.label.length>200||
       !operations.includes(s.operation as Operation)||!range(s.dx,-1,1)||!range(s.dy,-1,1)||(s.operation==='rotate'?!integer(s.quarterTurns,1,3):s.quarterTurns!==0)||
       (s.operation==='translate'?(s.dx===0&&s.dy===0):(s.dx!==0||s.dy!==0)))return fail('INVALID_OPERATION')
    const target=s.targetType==='element'?elements.find(e=>e.id===s.targetId):s.targetType==='group'?groups.find(g=>g.id===s.targetId):undefined
    if(!target)return fail('TARGET_NOT_FOUND')
    if(!target.allowedOperations.includes(s.operation as Operation)||('elementIds'in target&&target.elementIds.some(id=>!elements.find(e=>e.id===id)!.allowedOperations.includes(s.operation as Operation))))return fail('OPERATION_FORBIDDEN')
  }
  const steps=v.steps as VectorStep[]
  if(!unique(steps.map(s=>s.id)))return fail('INVALID_STEPS')
  const scene=v as unknown as VectorScene
  if(!replay(scene,steps.length,true))return fail('OUTSIDE_VIEWPORT')
  return {scene,issues:[]}
}
export function vectorMatchesQuestion(scene:VectorScene,gid:string,rev:number){return scene.questionGid===gid&&scene.questionRev===rev}
