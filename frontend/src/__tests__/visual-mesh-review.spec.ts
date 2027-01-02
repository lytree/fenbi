import {describe,it,expect} from 'vitest'
import {sha256Hex} from '@fenbi/contracts/offline'
import {verifyReviewedMesh,meshWireframe,visualMeshQuestionFingerprint} from '../features/learning/visual-mesh-review'
const mesh={vertices:[[0,0,0],[2,0,0],[0,1,0],[0,0,1]] as [number,number,number][],triangles:[[0,1,2],[0,2,3]] as [number,number,number][]}
async function scene(){
 const meshJson=JSON.stringify(mesh),meshHash=await sha256Hex(meshJson)
 return {schemaVersion:1,kind:'static-mesh',sceneId:'m',questionGid:'q',questionRev:4,sceneRev:2,assetHashes:[],meshJson,meshHash,humanReview:{meshHash,reviewedAt:7,note:'checked'}}
}
async function validate(v:unknown,published=8){const raw=JSON.stringify(v);return verifyReviewedMesh(raw,await sha256Hex(raw),'q',4,2,published)}
describe('read only reviewed mesh',()=>{
 it('requires displayed original fingerprint, not just metadata',()=>{
  const q={type:'single',stem:'题干',material:'',options:[{key:'A',text:'甲'}],answer:'A',analysis:'解析'}
  expect(visualMeshQuestionFingerprint(q)).toEqual(sha256Hex('type=SINGLE\nstem=题干\nmaterial=\noption=A:甲\nanswer=A\nanalysis=解析\nkeywords=\nresponse=\ngrading=\n'))
  expect(visualMeshQuestionFingerprint({...q,stem:'new stem'})).not.toEqual(visualMeshQuestionFingerprint(q))
  expect(visualMeshQuestionFingerprint({...q,type:'multi'})).not.toEqual(visualMeshQuestionFingerprint(q))
  expect(visualMeshQuestionFingerprint({...q,type:'judge'})).toEqual(visualMeshQuestionFingerprint({...q,type:'truefalse'}))
  expect(visualMeshQuestionFingerprint({...q,type:'subjective',options:[]})).toEqual(sha256Hex('type=SUBJECTIVE\nstem=题干\nmaterial=\nanswer=A\nanalysis=解析\nkeywords=\nresponse=\ngrading=\n'))
  expect(visualMeshQuestionFingerprint({...q,type:'unknown'})).toBeNull()
  const decoded={...q,responseJson:{},gradingJson:{}} as Parameters<typeof visualMeshQuestionFingerprint>[0]
  const encoded={...q,responseJson:'{}',gradingJson:'{}'} as Parameters<typeof visualMeshQuestionFingerprint>[0]
  expect(visualMeshQuestionFingerprint(decoded)).toEqual(visualMeshQuestionFingerprint(encoded))
  expect(visualMeshQuestionFingerprint({...encoded,responseJson:'{ }'})).not.toEqual(visualMeshQuestionFingerprint(decoded))
  expect(visualMeshQuestionFingerprint({...decoded,gradingJson:{changed:true}} as Parameters<typeof visualMeshQuestionFingerprint>[0])).not.toEqual(visualMeshQuestionFingerprint(decoded))
 })

 it('accepts only reviewed exact source and mesh hash',async()=>{
  const v=await scene()
  expect(await validate(v)).toEqual(mesh)
  expect(await validate({...v,questionRev:5})).toBeNull()
  expect(await validate({...v,humanReview:null})).toBeNull()
  expect(await validate(v,6)).toBeNull()
  expect(await validate({...v,meshJson:v.meshJson+' '})).toBeNull()
  expect(await validate({...v,assetHashes:['external']})).toBeNull()
  expect(await verifyReviewedMesh(JSON.stringify(v),'a'.repeat(64),'q',4,2,8)).toBeNull()
 })
 it('fixed projections use same geometry scale and preserve triangles; rotation changes only projection',()=>{
  const before=JSON.stringify(mesh)
  const front=meshWireframe(mesh,'front'),top=meshWireframe(mesh,'top'),side=meshWireframe(mesh,'side')
  expect(front.length).toBe(mesh.triangles.length)
  expect(front).not.toEqual(top);expect(side).not.toEqual(top)
  expect(meshWireframe(mesh,'rotate',20,25)).not.toEqual(meshWireframe(mesh,'rotate',40,25))
  expect(meshWireframe(mesh,'front',170,-90)).toEqual(front)
  expect(JSON.stringify(mesh)).toBe(before)
 })
})
