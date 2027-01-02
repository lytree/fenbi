import type {Question} from '../../types'
import {responseSpecOf,specObject} from '../../shared/domain/spec'

export type Item={id:string;text:string}
export function authoredMatch(q:Question):{lefts:Item[];rights:Item[]}{
 const spec=specObject(responseSpecOf(q))??{}
 if((spec.version!==undefined&&spec.version!==1)||(spec.kind!==undefined&&spec.kind!=='match'))return {lefts:[],rights:[]}
 const read=(raw:unknown):Item[]=>{if(!Array.isArray(raw)||raw.length<1||raw.length>100)return [];const seen=new Set<string>();const out:Item[]=[];for(const entry of raw){const v=specObject(entry);if(!v||typeof v.id!=='string'||!/^[A-Za-z0-9][A-Za-z0-9_.:-]{0,159}$/.test(v.id)||seen.has(v.id))return [];const text=v.text??v.content;if(typeof text!=='string'||!text.trim())return [];seen.add(v.id);out.push({id:v.id,text})}return out}
 const lefts=read(spec.lefts),rights=read(spec.rights)
 if(!lefts.length||rights.length<lefts.length||(spec.expectedCount!==undefined&&spec.expectedCount!==0&&spec.expectedCount!==lefts.length))return {lefts:[],rights:[]}
 return {lefts,rights}
}
export type GapProjection={lefts:Item[];rights:Item[];paragraphs:string[];paragraphByGap:Record<string,number>;fingerprint:string}
export function sevenGapProjection(q:Question):GapProjection|null{
 const {lefts,rights}=authoredMatch(q);if(q.type!=='match'||lefts.length!==5||rights.length!==7)return null
 const material=q.material??'',paragraphs=material.split(/\r?\n/),ordered:Array<{n:number;p:number}>=[]
 paragraphs.forEach((text,p)=>{for(const m of text.matchAll(/\[([1-5])\]/g))ordered.push({n:Number(m[1]),p})})
 if(ordered.length!==5||ordered.some((v,i)=>v.n!==i+1))return null
 return {lefts,rights,paragraphs,paragraphByGap:Object.fromEntries(lefts.map((l,i)=>[l.id,ordered[i].p])),fingerprint:JSON.stringify([q.stem,material,lefts,rights])}
}
export type GapScratch={fingerprint:string;gap:string;mode:'paragraph'|'full';excluded:Record<string,string[]>}
export function validGapScratch(projection:GapProjection,value:unknown):GapScratch{
 const v=value as Partial<GapScratch>|null
 const fresh:GapScratch={fingerprint:projection.fingerprint,gap:projection.lefts[0].id,mode:'paragraph',excluded:{}}
 if(!v||v.fingerprint!==projection.fingerprint)return fresh
 const ids=new Set(projection.rights.map(x=>x.id));const excluded:Record<string,string[]>={}
 for(const l of projection.lefts){const set=v.excluded?.[l.id];if(Array.isArray(set))excluded[l.id]=[...new Set(set.filter(x=>typeof x==='string'&&ids.has(x)))]}
 return {...fresh,gap:projection.lefts.some(x=>x.id===v.gap)?v.gap!:fresh.gap,mode:v.mode==='full'?'full':'paragraph',excluded}
}
