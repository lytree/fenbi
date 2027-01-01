import type {LearningAnswer} from '../../features/learning/learning-model'
import {answerToQuestion} from '../../features/learning/learning-model'
import {matchItems,orderItems} from '../../features/exam/exam'

type Item={id:string;text:string}
type Pair=[string,string]
const object=(value:unknown):Record<string,unknown>|null=>value!==null&&typeof value==='object'&&!Array.isArray(value)?value as Record<string,unknown>:null
function state(value:unknown):Record<string,unknown>|null{try{return object(typeof value==='string'?JSON.parse(value):value)}catch{return null}}
function pairRows(value:unknown):Pair[]|null{
 if(Array.isArray(value)){
  const rows:Pair[]=[]
  for(const raw of value){const p=object(raw);if(!p||typeof p.leftId!=='string'||typeof p.rightId!=='string')return null;rows.push([p.leftId,p.rightId])}
  return rows
 }
 const map=object(value);if(!map)return null
 const rows:Pair[]=[];for(const [l,r] of Object.entries(map)){if(typeof r!=='string')return null;rows.push([l,r])}return rows
}
function pairLabels(rows:Pair[]|null,lefts:Item[],rights:Item[]):string|null{
 if(!rows?.length)return null
 const lmap=new Map(lefts.map(x=>[x.id,x.text])),rmap=new Map(rights.map(x=>[x.id,x.text])),seenLeft=new Set<string>(),seenRight=new Set<string>(),out:string[]=[]
 for(const [l,r] of rows){if(!lmap.has(l)||!rmap.has(r)||seenLeft.has(l)||seenRight.has(r))return null;seenLeft.add(l);seenRight.add(r);out.push(`${lmap.get(l)} → ${rmap.get(r)}`)}
 return out.join('\n')
}
function referencePairs(raw:string,lefts:Item[],rights:Item[]):Pair[]|null{
 const text=raw.trim();if(!text)return null
 if(text.startsWith('{')){try{const data=object(JSON.parse(text));return Array.isArray(data?.pairs)?pairRows(data.pairs):null}catch{return null}}
 const out:Pair[]=[];const rightIds=new Set(rights.map(x=>x.id))
 for(const entry of text.split(/\r?\n|;|；|,|，/)){
  const token=entry.trim();const candidates:Pair[]=[]
  for(const left of lefts){if(!token.startsWith(left.id))continue;const rest=token.slice(left.id.length).trimStart();for(const separator of ['=','→',':','：']){if(!rest.startsWith(separator))continue;const right=rest.slice(separator.length).trim();if(rightIds.has(right))candidates.push([left.id,right])}}
  if(candidates.length!==1)return null;out.push(candidates[0])
 }
 return out
}
function orderLabels(raw:unknown,items:Item[]):string|null{
 if(!Array.isArray(raw)||!raw.length||raw.some(id=>typeof id!=='string')||new Set(raw).size!==raw.length)return null
 const labels=new Map(items.map(x=>[x.id,x.text]));if(raw.some(id=>!labels.has(id)))return null
 return raw.map(id=>labels.get(id)).join(' → ')
}
function referenceOrder(raw:string):unknown{
 const text=raw.trim();if(!text)return null
 if(text.startsWith('[')){try{return JSON.parse(text)}catch{return null}}
 return text.split(/\|\||[,，;；\s]+/).map(x=>x.trim())
}
/** Only existing frozen authored candidates are labels. Malformed/unknown mappings retain the old raw presentation. */
export function frozenStructuredLabels(answer:LearningAnswer):{reference:string|null;user:string|null}|null{
 if(!answer.hasSnapshot)return null
 const q=answerToQuestion(answer),s=state(answer.answerState)
 if(answer.type==='match'){
  const {lefts,rights}=matchItems(q);if(!lefts.length||!rights.length)return null
  const source=s&&('pairs' in s?s.pairs:s.version===1&&s.kind==='match'?s.payload:null)
  return {reference:pairLabels(referencePairs(answer.answer,lefts,rights),lefts,rights),user:pairLabels(pairRows(source),lefts,rights)}
 }
 if(answer.type==='order'){
  const items=orderItems(q);if(!items.length)return null
  const source=s&&('order' in s?s.order:s.version===1&&s.kind==='order'?s.payload:null)
  return {reference:orderLabels(referenceOrder(answer.answer),items),user:orderLabels(source,items)}
 }
 return null
}