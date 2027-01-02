/** Browser-only material reading position. Never contains answer or source text. */
import {isEnglishQuestion} from './englishInput'

const storageKey='qbank.local.chinese.material-reading.v1'
const maxEntries=100
type Entry={key:string;top:number}
const hash=(parts:string[])=>{
 const text=parts.map(x=>x.length+':'+x).join('')
 let n=14695981039346656037n
 for(let i=0;i<text.length;i++)n=BigInt.asUintN(64,(n^BigInt(text.charCodeAt(i)))*1099511628211n)
 return n.toString(16).padStart(16,'0')
}
export function chineseMaterialReadingKey(identity:string,sessionId:string,questionId:string,material:string,profile:string,subject:string):string{
 if(!identity||!sessionId||!questionId||!material.trim()||(profile.toUpperCase()!=='CHINESE'&&!subject.includes('语文')))return ''
 // All identity/source inputs are length-framed and hashed; never store their raw values.
 return hash([identity,sessionId,questionId,material])
}
/** English reading uses the same bounded local store, separately namespaced from Chinese writing. */
export function materialReadingKey(identity:string,sessionId:string,questionId:string,material:string,profile:string,subject:string):string{
 const chinese=chineseMaterialReadingKey(identity,sessionId,questionId,material,profile,subject)
 if(chinese)return chinese
 if(!identity||!sessionId||!questionId||!material.trim()||!isEnglishQuestion({subject},profile))return ''
 return hash(['english',identity,sessionId,questionId,material])
}
const read=(storage:Pick<Storage,'getItem'>):Entry[]=>{
 try{const raw:unknown=JSON.parse(storage.getItem(storageKey)||'[]');return Array.isArray(raw)?raw.filter(x=>x&&typeof x.key==='string'&&/^[0-9a-f]{16}$/.test(x.key)&&Number.isSafeInteger(x.top)&&x.top>=0).slice(0,maxEntries):[]}catch{return []}
}
export function getChineseMaterialReadingPosition(storage:Pick<Storage,'getItem'>,key:string):number{
 return key?read(storage).find(x=>x.key===key)?.top??0:0
}
export function saveChineseMaterialReadingPosition(storage:Pick<Storage,'getItem'|'setItem'>,key:string,top:number){
 if(!key||!Number.isFinite(top)||top<0)return
 const value=Math.max(0,Math.min(Number.MAX_SAFE_INTEGER,Math.round(top)))
 try{storage.setItem(storageKey,JSON.stringify([{key,top:value},...read(storage).filter(x=>x.key!==key)].slice(0,maxEntries)))}catch{/* local auxiliary layout must not disrupt writing */}
}
