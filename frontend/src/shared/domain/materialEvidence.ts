import { specObject } from './spec'

/** Material evidence is a non-grading annotation. Exact UTF-8 material SHA-256,
 * UTF-16 offsets and the exact quote all have to agree; no fuzzy relocation. */
export type MaterialEvidence = { version: 1; state: 'pending' } | { version: 1; state: 'linked'; materialSha256: string; start: number; end: number; quote: string }

// Synchronous SHA-256: also works in a LAN http editor where SubtleCrypto is unavailable.
const K = [
  0x428a2f98,0x71374491,0xb5c0fbcf,0xe9b5dba5,0x3956c25b,0x59f111f1,0x923f82a4,0xab1c5ed5,
  0xd807aa98,0x12835b01,0x243185be,0x550c7dc3,0x72be5d74,0x80deb1fe,0x9bdc06a7,0xc19bf174,
  0xe49b69c1,0xefbe4786,0x0fc19dc6,0x240ca1cc,0x2de92c6f,0x4a7484aa,0x5cb0a9dc,0x76f988da,
  0x983e5152,0xa831c66d,0xb00327c8,0xbf597fc7,0xc6e00bf3,0xd5a79147,0x06ca6351,0x14292967,
  0x27b70a85,0x2e1b2138,0x4d2c6dfc,0x53380d13,0x650a7354,0x766a0abb,0x81c2c92e,0x92722c85,
  0xa2bfe8a1,0xa81a664b,0xc24b8b70,0xc76c51a3,0xd192e819,0xd6990624,0xf40e3585,0x106aa070,
  0x19a4c116,0x1e376c08,0x2748774c,0x34b0bcb5,0x391c0cb3,0x4ed8aa4a,0x5b9cca4f,0x682e6ff3,
  0x748f82ee,0x78a5636f,0x84c87814,0x8cc70208,0x90befffa,0xa4506ceb,0xbef9a3f7,0xc67178f2,
]
const rotate=(x:number,n:number)=>(x>>>n)|(x<<(32-n))
const splitSurrogate=(s:string, i:number)=>i>0&&i<s.length&&s.charCodeAt(i-1)>=0xd800&&s.charCodeAt(i-1)<=0xdbff&&s.charCodeAt(i)>=0xdc00&&s.charCodeAt(i)<=0xdfff
export function materialDigest(s:string):string {
  const src=new TextEncoder().encode(s), size=Math.ceil((src.length+9)/64)*64
  const data=new Uint8Array(size);data.set(src);data[src.length]=128
  const view=new DataView(data.buffer)
  view.setUint32(size-8,Math.floor(src.length*8/2**32));view.setUint32(size-4,src.length*8)
  const hash=new Uint32Array([0x6a09e667,0xbb67ae85,0x3c6ef372,0xa54ff53a,0x510e527f,0x9b05688c,0x1f83d9ab,0x5be0cd19])
  const w=new Uint32Array(64)
  for(let offset=0;offset<size;offset+=64){
    for(let j=0;j<16;j++)w[j]=view.getUint32(offset+j*4)
    for(let j=16;j<64;j++){const a=w[j-15]!,b=w[j-2]!;w[j]=(w[j-16]!+(rotate(a,7)^rotate(a,18)^(a>>>3))+w[j-7]!+(rotate(b,17)^rotate(b,19)^(b>>>10)))>>>0}
    let [a,b,c,d,e,f,g,h]=Array.from(hash) as [number,number,number,number,number,number,number,number]
    for(let j=0;j<64;j++){const t1=(h+(rotate(e,6)^rotate(e,11)^rotate(e,25))+((e&f)^(~e&g))+K[j]!+w[j]!)>>>0
      const t2=((rotate(a,2)^rotate(a,13)^rotate(a,22))+((a&b)^(a&c)^(b&c)))>>>0
      h=g;g=f;f=e;e=(d+t1)>>>0;d=c;c=b;b=a;a=(t1+t2)>>>0
    }
    ;[a,b,c,d,e,f,g,h].forEach((v,j)=>{hash[j]=(hash[j]!+v)>>>0})
  }
  return Array.from(hash,n=>n.toString(16).padStart(8,'0')).join('')
}
function validUnicode(s:string):boolean {
  for(let i=0;i<s.length;i++){
    const c=s.charCodeAt(i)
    if(c>=0xd800&&c<=0xdbff){const d=s.charCodeAt(++i);if(!(d>=0xdc00&&d<=0xdfff))return false}
    else if(c>=0xdc00&&c<=0xdfff)return false
  }
  return true
}
export function buildEvidence(material:string,start:number,end:number):MaterialEvidence|null {
  if(material.length>100000 || !validUnicode(material) || !Number.isSafeInteger(start)||!Number.isSafeInteger(end)||start<0||end>material.length||end<=start||end-start>2000||splitSurrogate(material,start)||splitSurrogate(material,end))return null
  const quote=material.slice(start,end)
  if(!quote.trim())return null
  return {version:1,state:'linked',materialSha256:materialDigest(material),start,end,quote}
}
export function evidenceStatus(grading:unknown,material:string):{state:'none'|'pending'|'stale'|'linked';anchor?:Extract<MaterialEvidence,{state:'linked'}>} {
  const raw=specObject(grading)?.materialEvidence
  if(raw===undefined)return {state:'none'}
  const obj=typeof raw==="object"&&raw!==null&&!Array.isArray(raw)?specObject(raw):null
  if(obj?.version===1&&obj.state==='pending')return {state:'pending'}
  if(!obj||obj.version!==1||obj.state!=='linked'||typeof obj.start!=='number'||typeof obj.end!=='number')return {state:'stale'}
  const expected=buildEvidence(material,obj.start,obj.end)
  if(expected?.state!=='linked'||expected.materialSha256!==obj.materialSha256||expected.quote!==obj.quote)return {state:'stale'}
  return {state:'linked',anchor:expected}
}
export function evidenceWarning(grading:unknown,material:string):string {
  const raw=specObject(specObject(grading)?.materialEvidence)
  if(raw?.version===2){
    const c=evidenceCounts(grading,material)
    if(evidenceBlocksPublish(grading,material))return c.stale+" 处材料依据已失效，请逐处解除或重新标注后发布"
    if(c.pending)return c.pending+" 处材料依据待补；可先发布"
    return ""
  }
  const status=evidenceStatus(grading,material).state
  return status==='stale'?'材料依据已失效，请解除或重新标注；可先发布':status==='pending'?'材料依据待补；可先发布':''
}

export type EvidenceRef = ({id:string;state:'pending'} | ({id:string;state:'stale';quote:string} & Partial<Pick<LinkedEvidence,'start'|'end'|'materialSha256'>>) | ({id:string} & Omit<LinkedEvidence,'version'>))
export type LinkedEvidence = Extract<MaterialEvidence,{state:'linked'}>
export type EvidenceV2 = {version:2;refs:EvidenceRef[]}
export function evidenceRefs(grading:unknown,material:string):EvidenceRef[] {
  const raw=specObject(grading)?.materialEvidence
  if(!raw||typeof raw!=='object'||Array.isArray(raw))return []
  const obj=specObject(raw)
  if(obj?.version===1){
    const status=evidenceStatus(grading,material), id='legacy'
    if(status.state==='linked'&&status.anchor){const {version,...anchor}=status.anchor;return [{id,...anchor}]}
    if(status.state==='pending')return [{id,state:'pending'}]
    return [{id,state:'stale',quote:typeof obj.quote==='string'?obj.quote.slice(0,2000):''}]
  }
  if(obj?.version!==2||!Array.isArray(obj.refs)||obj.refs.length>64)return []
  const ids=new Set<string>()
  return obj.refs.flatMap((r:unknown):EvidenceRef[]=>{
    if(!r||typeof r!=='object'||Array.isArray(r))return []
    const entry=specObject(r)
    if(!entry||typeof entry.id!=='string'||!/^[\w-]{1,64}$/.test(entry.id)||ids.has(entry.id))return []
    ids.add(entry.id)
    if(entry.state==='pending')return Object.keys(entry).every(k=>k==='id'||k==='state')?[{id:entry.id,state:'pending'}]:[]
    const full={...entry,version:1}
    const status=evidenceStatus({materialEvidence:full},material)
    if(entry.state==='linked'&&status.state==='linked'&&status.anchor){const {version,...anchor}=status.anchor;return [{id:entry.id,...anchor}]}
    return [{id:entry.id,state:'stale',quote:typeof entry.quote==='string'?entry.quote.slice(0,2000):''}]
  })
}
export function evidenceV2(refs:EvidenceRef[]):EvidenceV2 {return {version:2,refs}}
export function evidenceCounts(grading:unknown,material:string){
  const refs=evidenceRefs(grading,material)
  return {linked:refs.filter(r=>r.state==='linked').length,pending:refs.filter(r=>r.state==='pending').length,stale:refs.filter(r=>r.state==='stale').length}
}
export function evidenceBlocksPublish(grading:unknown,material:string):boolean {
  const raw=specObject(specObject(grading)?.materialEvidence)
  if(raw?.version!==2)return false
  return !Array.isArray(raw.refs)||raw.refs.length===0||raw.refs.length>64||
    evidenceRefs(grading,material).length!==raw.refs.length||evidenceCounts(grading,material).stale>0
}
function uniqueAt(text:string,quote:string):number {
  if(!quote)return -1
  const start=text.indexOf(quote)
  return start>=0&&text.indexOf(quote,start+1)<0?start:-1
}
/** Only explicit editor material replacement may relocate. Both old and new material
 * must contain a unique exact occurrence of the unchanged quote; never guess on read. */
export function relocateEvidence(grading:unknown,oldMaterial:string,newMaterial:string):EvidenceV2|null {
  if(oldMaterial===newMaterial||!specObject(grading)?.materialEvidence)return null
  const refs=evidenceRefs(grading,oldMaterial)
  if(!refs.length)return null
  return evidenceV2(refs.map(r=>{
    if(r.state!=='linked')return r
    const start=uniqueAt(newMaterial,r.quote)
    if(uniqueAt(oldMaterial,r.quote)!==r.start||start<0)return {id:r.id,state:'stale',quote:r.quote}
    const anchor=buildEvidence(newMaterial,start,start+r.quote.length)
    if(anchor?.state!=='linked')return {id:r.id,state:'stale',quote:r.quote}
    const {version,...value}=anchor
    return {id:r.id,...value}
  }))
}
export function verifiedEvidence(grading:unknown,material:string):Array<Extract<EvidenceRef,{state:'linked'}>> {
  // Malformed or duplicate v2 entries fail closed as a set, never partially trust them.
  const raw=specObject(specObject(grading)?.materialEvidence)
  const refs=evidenceRefs(grading,material)
  if(raw?.version===2&&(!Array.isArray(raw.refs)||raw.refs.length!==refs.length))return []
  return refs.filter((r):r is Extract<EvidenceRef,{state:'linked'}>=>r.state==='linked')
}