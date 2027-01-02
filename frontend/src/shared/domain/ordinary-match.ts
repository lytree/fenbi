import type {ExamResponse} from '../../features/exam/exam'
type MatchItem={id:string;text:string}
export type MatchItems={lefts:MatchItem[];rights:MatchItem[]}

/** Ordinary matching only: use authored public labels and actual learner mappings. */
export function ordinaryMatchCompatible(items:MatchItems,response:ExamResponse):boolean{
 if(!items.lefts.length||!items.rights.length)return false
 const rows=Object.entries(response.pairs)
 if(!rows.length&&response.text.trim())return false // old text stays editable as-is; never guess its structure
 const lefts=new Set(items.lefts.map(x=>x.id)),rights=new Set(items.rights.map(x=>x.id)),used=new Set<string>()
 return rows.every(([l,r])=>{if(!lefts.has(l)||!rights.has(r)||used.has(r))return false;used.add(r);return true})
}
export function matchedLabel(items:MatchItem[],id:string|undefined):string{return items.find(x=>x.id===id)?.text??''}
export function occupiedBy(response:ExamResponse,right:string):string|undefined{return Object.entries(response.pairs).find(([,r])=>r===right)?.[0]}
export function assignOrdinaryPair(items:MatchItems,response:ExamResponse,left:string,right:string):boolean{
 if(!ordinaryMatchCompatible(items,response)||!items.lefts.some(x=>x.id===left)||!items.rights.some(x=>x.id===right))return false
 const pairs={...response.pairs}
 for(const [l,value] of Object.entries(pairs))if(value===right)delete pairs[l]
 pairs[left]=right
 response.pairs=pairs;response.text=''
 return true
}
export function clearOrdinaryPair(items:MatchItems,response:ExamResponse,left?:string):boolean{
 if(!ordinaryMatchCompatible(items,response)||!Object.keys(response.pairs).length||(left!==undefined&&!Object.prototype.hasOwnProperty.call(response.pairs,left)))return false
 const pairs={...response.pairs}
 if(left===undefined)for(const key of Object.keys(pairs))delete pairs[key];else delete pairs[left]
 response.pairs=pairs;response.text=''
 return true
}