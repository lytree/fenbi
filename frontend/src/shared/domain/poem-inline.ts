import type {Question} from '../../types'
export type PoemRange={id:string;start:number;end:number}
export type PoemProjection={chunks:string[];ids:string[]}
const validId=(v:unknown):v is string=>typeof v==='string'&&/^[A-Za-z][A-Za-z0-9_-]{0,31}$/.test(v)
const marker=/\[(\d+)\]/g
const invalidSource=/\[\d+\]|_{2,}|[<>$]|!\[/
function fingerprint(stem:string,ids:string[]):string{
 const text=stem.length+':'+stem+ids.map(id=>id.length+':'+id).join('')
 let n=14695981039346656037n
 for(let i=0;i<text.length;i++)n=BigInt.asUintN(64,(n^BigInt(text.charCodeAt(i)))*1099511628211n)
 return n.toString(16).padStart(16,'0')
}
export function poemPreview(stem:string,ranges:PoemRange[]){
 if(!stem.trim()||invalidSource.test(stem)||ranges.length<1||ranges.length>30)return null
 const sorted=[...ranges].sort((a,b)=>a.start-b.start),ids:string[]=[],answers:string[]=[],chunks:string[]=[]
 let pos=0
 for(const r of sorted){
  if(!validId(r.id)||ids.includes(r.id)||!Number.isInteger(r.start)||!Number.isInteger(r.end)||r.start<pos||r.end<=r.start||r.end>stem.length)return null
  const text=stem.slice(r.start,r.end)
  if(!text.trim()||text!==text.trim()||/\r|\n|\|/.test(text)||/[\uD800-\uDBFF]$/.test(stem.slice(0,r.start))||/^[\uDC00-\uDFFF]/.test(stem.slice(r.end)))return null
  chunks.push(stem.slice(pos,r.start));ids.push(r.id);answers.push(text);pos=r.end
 }
 chunks.push(stem.slice(pos))
 const masked=chunks.map((text,i)=>text+(i<ids.length?'['+(i+1)+']':'')).join('')
 return {masked,answers,ids,poemInline:{version:1,source:'stem',fingerprint:fingerprint(masked,ids)}}
}
export function poemProjection(spec:Record<string,unknown>,q:Pick<Question,'type'|'stem'|'material'>):PoemProjection|null{
 const p=spec.poemInline
 if(q.type!=='fill'||spec.version!==1||spec.kind!=='blanks'||spec.cloze===true||q.material.trim()||!p||typeof p!=='object'||Array.isArray(p))return null
 const v=p as Record<string,unknown>,ids=spec.blankIds
 if(Object.keys(v).sort().join(',')!=='fingerprint,source,version'||v.version!==1||v.source!=='stem'||!Array.isArray(ids)||ids.length<1||ids.length>30||!ids.every(validId)||new Set(ids).size!==ids.length||spec.expectedCount!==ids.length)return null
 const marks=Array.from(q.stem.matchAll(marker))
 if(marks.length!==ids.length||marks.some((m,i)=>m[1]!==String(i+1))||v.fingerprint!==fingerprint(q.stem,ids))return null
 return {chunks:q.stem.split(marker).filter((_,i)=>i%2===0),ids}
}
