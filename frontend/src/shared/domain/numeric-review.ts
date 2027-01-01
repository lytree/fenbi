import {specObject} from './spec'

const objectOnly=(value:unknown):Record<string,unknown>|null=>value!==null&&typeof value==='object'&&!Array.isArray(value)?value as Record<string,unknown>:null

const modes:Record<string,string>={abs:'仅绝对容差',rel:'仅相对容差',abs_or_rel:'绝对或相对容差',abs_and_rel:'绝对与相对容差均满足'}

/** Show only explicitly saved, structurally valid numeric configuration. Never calculate a new score. */
export function frozenNumericReview(type:string,raw:unknown,hasSnapshot:boolean):string|null{
 if(!hasSnapshot||type!=='fill')return null
 const spec=specObject(raw)
 if(!spec||spec.kind!=='number')return null
 const source=spec.number===undefined?spec:objectOnly(spec.number)
 if(!source)return null
 const parts:string[]=[]
 for(const [key,label] of [['toleranceAbs','绝对容差'],['toleranceRel','相对容差（比例）']] as const){
  const v=source[key];if(v===undefined)continue
  if(typeof v!=='number'||!Number.isFinite(v)||v<0)return null
  parts.push(`${label} ${v}`)
 }
 if(source.toleranceMode!==undefined){
  const v=source.toleranceMode;if(typeof v!=='string'||!Object.prototype.hasOwnProperty.call(modes,v))return null
  parts.push(`容差模式：${modes[v]}`)
 }
 if(source.unit!==undefined){
  if(typeof source.unit!=='string'||source.unit.length>80)return null
  parts.push(source.unit.trim()?`标准单位 ${source.unit.trim()}`:'未设置标准单位')
 }
 if(source.unitRequired!==undefined){
  if(typeof source.unitRequired!=='boolean'||(source.unitRequired&&!(typeof source.unit==='string'&&source.unit.trim())))return null
  parts.push(source.unitRequired?'单位必填':'单位可省略')
 }
 if(source.unitAliases!==undefined){
  const aliases=objectOnly(source.unitAliases);if(!aliases)return null
  const pairs=Object.entries(aliases)
  if(pairs.length>20||pairs.some(([alias,value])=>!alias.trim()||alias.length>80||typeof value!=='string'||!value.trim()||value.length>80))return null
  if(pairs.length)parts.push(`单位别名 ${pairs.map(([a,v])=>`${a}=${v}`).join('、')}`)
 }
 return parts.length?`交卷时数值判分配置（已声明项）：${parts.join(' · ')}`:null
}