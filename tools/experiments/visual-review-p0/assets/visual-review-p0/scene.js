/* Fenbi visual review P0 · executable-free, local data format v1. */
(function (global) {
  'use strict'
  const own = (obj, name) => Object.prototype.hasOwnProperty.call(obj, name)
  const finite = Number.isFinite
  const integer = Number.isInteger
  const identifier = /^[A-Za-z0-9_-]{1,64}$/
  const keys = (obj, names) => obj !== null && typeof obj === 'object' &&
    !Array.isArray(obj) && Object.keys(obj).length === names.length &&
    names.every(name => own(obj, name))
  const add = (a,b) => a.map((v,i)=>v+b[i])
  const mul = (a,n) => a.map(v=>v*n)
  const map = (pose,v) => add(add(mul(pose.u,v[0]),mul(pose.v,v[1])),mul(pose.n,v[2]))
  const world = (pose,v) => add(pose.center,map(pose,v))
  const unit = {center:[0,0,0],u:[1,0,0],v:[0,1,0],n:[0,0,1]}
  const corner = [[-.5,-.5,0],[.5,-.5,0],[.5,.5,0],[-.5,.5,0]]
  const direction = [[-.12,-.28],[.12,-.28],[.12,.05],[.27,.05],[0,.34],[-.27,.05],[-.12,.05]]
  function rotate(x,y,angle,p) {
    const c=Math.cos(angle), s=Math.sin(angle)
    if (x !== 0) return [p[0]*c-x*p[2]*s,p[1],x*p[0]*s+p[2]*c]
    return [p[0],p[1]*c-y*p[2]*s,y*p[1]*s+p[2]*c]
  }
  function foldUnchecked(scene, t) {
    const f=new Map(scene.faces.map(face=>[face.id,face]))
    const cache=new Map()
    function pose(face) {
      if(cache.has(face.id))return cache.get(face.id)
      let result
      if(face.parent===null) result=unit
      else {
        const parent=f.get(face.parent), p=pose(parent)
        const dx=face.x-parent.x,dy=face.y-parent.y, angle=t*Math.PI/2
        const d=[dx/2,dy/2,0]
        const r=v=>rotate(dx,dy,angle,v)
        result={
          center:world(p,add(d,r(d))),
          u:map(p,r(unit.u)),v:map(p,r(unit.v)),n:map(p,r(unit.n)),
        }
      }
      cache.set(face.id,result)
      return result
    }
    return scene.faces.map(face=>{
      const p=pose(face), q=face.arrowQuarterTurn*Math.PI/2
      return {id:face.id,center:p.center.slice(),normal:p.n.slice(),
        vertices:corner.map(c=>world(p,c)),lab:world(p,[.33,-.33,0]),
        arrow:direction.map(([x,y])=>world(p,[x*Math.cos(q)-y*Math.sin(q),x*Math.sin(q)+y*Math.cos(q),0]))}
    })
  }
  const vertexKey = p => p.map(v=>Math.round(v*1000000)).join(',')
  function checkClosed(scene) {
    const folded=foldUnchecked(scene,1), edges=new Map(),vertices=new Set(),centers=new Set(),normals=new Set()
    for(const f of folded) {
      centers.add(vertexKey(f.center));normals.add(vertexKey(f.normal))
      f.vertices.forEach((p,i)=>{
        const a=vertexKey(p),b=vertexKey(f.vertices[(i+1)%4])
        vertices.add(a); const key=[a,b].sort().join('|')
        edges.set(key,(edges.get(key)||0)+1)
      })
    }
    return centers.size===6 && normals.size===6 && vertices.size===8 && edges.size===12 &&
      [...edges.values()].every(n=>n===2)
  }
  function validateScene(scene) {
    const fail=code=>({ok:false,code})
    if(!keys(scene,['schemaVersion','sceneId','questionGid','questionRev','sceneRev','kind','assetHashes','faces'])) return fail('FIELDS')
    if(scene.schemaVersion!==1||scene.kind!=='cube-net')return fail('VERSION_OR_KIND')
    if(typeof scene.sceneId!=='string'||!identifier.test(scene.sceneId)||
       typeof scene.questionGid!=='string'||!identifier.test(scene.questionGid)||
       !Number.isSafeInteger(scene.questionRev)||scene.questionRev<1||
       !Number.isSafeInteger(scene.sceneRev)||scene.sceneRev<1)return fail('IDENTITY')
    // P0 does not fetch arbitrary assets. The arrow is defined in the protocol itself.
    if(!Array.isArray(scene.assetHashes)||scene.assetHashes.length!==0)return fail('RESOURCE_UNSUPPORTED')
    if(!Array.isArray(scene.faces)||scene.faces.length!==6)return fail('FACE_COUNT')
    const seen=new Map(),positions=new Set()
    for(const f of scene.faces){
      if(!keys(f,['id','x','y','parent','arrowQuarterTurn'])||
         typeof f.id!=='string'||!identifier.test(f.id)||
         !integer(f.x)||!integer(f.y)||Math.abs(f.x)>5||Math.abs(f.y)>5||
         !(f.parent===null||typeof f.parent==='string'&&identifier.test(f.parent))||
         !integer(f.arrowQuarterTurn)||f.arrowQuarterTurn<0||f.arrowQuarterTurn>3)return fail('FACE_FIELDS')
      const key=f.x+','+f.y
      if(seen.has(f.id)||positions.has(key))return fail('FACE_DUPLICATE')
      seen.set(f.id,f);positions.add(key)
    }
    const roots=scene.faces.filter(f=>f.parent===null)
    if(roots.length!==1||roots[0].x!==0||roots[0].y!==0)return fail('ROOT')
    for(const f of scene.faces){
      if(f.parent!==null){
        const p=seen.get(f.parent)
        if(!p||Math.abs(f.x-p.x)+Math.abs(f.y-p.y)!==1)return fail('HINGE')
      }
      const chain=new Set(),cursorStart=f
      let cursor=cursorStart
      while(cursor.parent!==null){
        if(chain.has(cursor.id))return fail('CYCLE')
        chain.add(cursor.id); cursor=seen.get(cursor.parent)
        if(!cursor)return fail('HINGE')
      }
    }
    for(let i=0;i<scene.faces.length;i++) for(let j=i+1;j<scene.faces.length;j++){
      const a=scene.faces[i],b=scene.faces[j]
      if(Math.abs(a.x-b.x)+Math.abs(a.y-b.y)===1&&a.parent!==b.id&&b.parent!==a.id)
        return fail('EXTRA_HINGE')
    }
    if(!checkClosed(scene))return fail('NOT_CLOSED_CUBE')
    return {ok:true,code:'OK'}
  }
  function foldScene(scene, progress) {
    const validation=validateScene(scene)
    if(!validation.ok)throw new Error(validation.code)
    if(!finite(progress)||progress<0||progress>1)throw new Error('PROGRESS')
    return foldUnchecked(scene,progress)
  }
  // This is a pure policy helper: real hosts still must independently enforce
  // authenticated, owner-scoped session locks before serving review scene data.
  function canReviewVisual(session) {
    if(!session||session.answerEditable!==false)return false
    if(session.context==='exam')return session.attemptSubmitted===true
    if(session.context==='practice'||session.context==='specialty')return session.answerConfirmed===true
    return false
  }
  function matchesQuestion(scene, question) {
    return validateScene(scene).ok && !!question && scene.questionGid===question.gid &&
      scene.questionRev===question.rev
  }
  // Normalized, dimensionless operations. Applied to an independent copy, not answer data.
  function transformPoint(point, crop, quarterTurns, flipX, flipY) {
    if(!Array.isArray(point)||point.length!==2||!point.every(v=>finite(v)&&v>=0&&v<=1)||
      !Array.isArray(crop)||crop.length!==4||!crop.every(finite)||
      crop[0]<0||crop[1]<0||crop[2]>1||crop[3]>1||crop[2]<=crop[0]||crop[3]<=crop[1]||
      !integer(quarterTurns)||quarterTurns<0||quarterTurns>3||
      typeof flipX!=='boolean'||typeof flipY!=='boolean')throw new Error('TRANSFORM')
    if(point[0]<crop[0]||point[0]>crop[2]||point[1]<crop[1]||point[1]>crop[3])return null
    let x=(point[0]-crop[0])/(crop[2]-crop[0]), y=(point[1]-crop[1])/(crop[3]-crop[1])
    if(flipX)x=1-x;if(flipY)y=1-y
    for(let i=0;i<quarterTurns;i++)[x,y]=[1-y,x]
    return [x,y]
  }
  const api = Object.freeze({validateScene,foldScene,canReviewVisual,matchesQuestion,transformPoint})
  if(typeof module==='object'&&module.exports)module.exports=api
  else global.FenbiVisualScene=api
})(globalThis)
