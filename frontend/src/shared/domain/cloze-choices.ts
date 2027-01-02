import type {Question} from '../../types'
export type ClozeOption={id:string;text:string}
export type ClozeBlank={blankId:string;options:ClozeOption[]}
export type ClozeProjection={source:string;sourceKind:'stem'|'material';chunks:string[];blanks:ClozeBlank[]}
const validId=(x:unknown):x is string=>typeof x==='string'&&/^[A-Za-z][A-Za-z0-9_-]{0,31}$/.test(x)
const object=(x:unknown):Record<string,unknown>|null=>x&&typeof x==='object'&&!Array.isArray(x)?x as Record<string,unknown>:null
export function clozeChoices(spec:Record<string,unknown>,q:Pick<Question,'type'|'stem'|'material'>):ClozeProjection|null{
 if(q.type!=='fill'||spec.version!==1||spec.kind!=='blanks'||spec.cloze!==true||!Array.isArray(spec.blankIds)||!Array.isArray(spec.clozeChoices))return null
 const ids=spec.blankIds,raw=spec.clozeChoices;if(ids.length<2||ids.length>30||spec.expectedCount!==ids.length||raw.length!==ids.length||!ids.every(validId)||new Set(ids).size!==ids.length)return null
 const sources=[{kind:'stem' as const,text:q.stem},{kind:'material' as const,text:q.material}].filter(x=>/\[\d+\]/.test(x.text));if(sources.length!==1)return null
 const {kind,text}=sources[0],marker=Array.from(text.matchAll(/\[(\d+)\]/g));if(marker.length!==ids.length||marker.some((x,i)=>x[1]!==String(i+1)))return null
 const chunks=text.split(/\[\d+\]/g),blanks:ClozeBlank[]=[]
 for(let i=0;i<ids.length;i++){const row=object(raw[i]);if(!row||row.blankId!==ids[i]||!Array.isArray(row.options)||row.options.length<2||row.options.length>12)return null;const options:ClozeOption[]=[],seen=new Set<string>(),texts=new Set<string>();for(const x of row.options){const v=object(x);if(!v||!validId(v.id)||seen.has(v.id)||typeof v.text!=='string'||!v.text||v.text!==v.text.trim()||v.text.length>400||/[|\r\n]/.test(v.text)||texts.has(v.text))return null;seen.add(v.id);texts.add(v.text);options.push({id:v.id,text:v.text})}blanks.push({blankId:ids[i],options})}
 return {source:text,sourceKind:kind,chunks,blanks}
}
export function compatibleClozeValues(p:ClozeProjection,values:string[]):boolean{return values.length<=p.blanks.length&&values.every((v,i)=>!v.trim()||p.blanks[i].options.some(o=>o.text===v))}
