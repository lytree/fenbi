/** M5 directional statistics over already validated immutable snapshots. */
const canonical = value => Array.isArray(value) ? '[' + value.map(canonical).join(',') + ']' :
  value && typeof value === 'object' ? '{' + Object.keys(value).sort().map(k=>JSON.stringify(k)+':'+canonical(value[k])).join(',')+'}' : JSON.stringify(value)
const cmp = (a,b) => a===b?0:a<b?-1:1
export function contrastSemanticError(payload) {
  if (payload.deletedAt != null) return null
  const ids=new Set()
  for (const item of payload.items) {
    const gid=item.itemId.toLowerCase(),s=item.snapshot
    if(ids.has(gid))return 'items.itemId'
    ids.add(gid)
    if ((s.groupGid!==undefined&&s.groupGid.toLowerCase()!==payload.groupGid.toLowerCase())||
        (s.source!==undefined&&s.source!==payload.source)||(s.contentRev!==undefined&&s.contentRev!==payload.contentRev)||
        (s.contentHash!==undefined&&s.contentHash!==payload.contentHash)||(s.wordId!==undefined&&s.wordId!==item.wordId))
      return 'items.snapshot.scope'
    if(item.mode==='choice'){
      if(payload.source!=='workspace')return 'items.mode'
      if(item.correctId!==item.wordId||s.correctId!==item.correctId)return 'items.correctId'
      const words=new Map(),displays=new Set()
      for(const option of s.options){
        if(words.has(option.wordId)||displays.has(option.text.trim()))return 'items.snapshot.options'
        words.set(option.wordId,option.text);displays.add(option.text.trim())
      }
      if(!words.has(item.correctId))return 'items.correctId'
      if(s.stem.includes(words.get(item.correctId).trim()))return 'items.snapshot.stem'
      if(item.selectedId!==null&&!words.has(item.selectedId))return 'items.selectedId'
    }else{
      if(item.correctId!==null||item.selectedId!==null)return 'items.correctId/selectedId'
      if(!['known','unsure'].includes(s.value))return 'items.snapshot.value'
      if(s.reveal.wordId!==item.wordId||s.reveal.word!==s.word)return 'items.snapshot.reveal'
    }
  }
  return null
}
export const contrastCompletedItem = item => item.mode==='self-assessment'?['known','unsure'].includes(item.snapshot.value):item.selectedId!==null
export const contrastCompleted = payload => payload.deletedAt != null?0:payload.items.filter(contrastCompletedItem).length
export function summarizeContrast(rows) {
  const unique=new Map()
  for(const row of rows){
    const gid=row.gid.toLowerCase(),key=JSON.stringify([row.spaceKey,gid]),prior=unique.get(key)
    if(!prior){unique.set(key,{...row,gid});continue}
    if(canonical(prior.payload)===canonical(row.payload))continue
    if(prior.payload.deletedAt!=null&&row.payload.deletedAt==null)continue
    if(prior.payload.deletedAt==null&&row.payload.deletedAt!=null){unique.set(key,{...row,gid});continue}
    throw Error('conflicting immutable contrast rows')
  }
  const groups=new Map()
  for(const row of [...unique.values()].filter(r=>r.payload.deletedAt==null).sort((a,b)=>a.payload.finishedAt-b.payload.finishedAt||cmp(a.gid,b.gid))){
    const p=row.payload,key={spaceKey:row.spaceKey,source:p.source,groupGid:p.groupGid.toLowerCase(),contentRev:p.contentRev,contentHash:p.contentHash},k=JSON.stringify(key)
    if(!groups.has(k))groups.set(k,{key,completed:0,objectiveAnswered:0,objectiveCorrect:0,choicesSkipped:0,known:0,unsure:0,directions:new Map()})
    const g=groups.get(k)
    p.items.forEach((i,index)=>{
      if(!contrastCompletedItem(i)){g.choicesSkipped++;return}
      g.completed++
      if(i.mode==='self-assessment'){g[i.snapshot.value]++;return}
      g.objectiveAnswered++
      if(i.selectedId===i.correctId){g.objectiveCorrect++;return}
      const key=JSON.stringify([i.correctId,i.selectedId]),prior=g.directions.get(key)
      g.directions.set(key,{correctId:i.correctId,selectedId:i.selectedId,count:(prior?.count??0)+1,
        latest:{sessionGid:row.gid,itemId:i.itemId.toLowerCase(),finishedAt:p.finishedAt,itemIndex:index,snapshot:structuredClone(i.snapshot)}})
    })
  }
  return [...groups.values()].map(g=>({...g,objectiveAccuracy:g.objectiveAnswered?g.objectiveCorrect/g.objectiveAnswered:null,
    directions:[...g.directions.values()].sort((a,b)=>cmp(a.correctId,b.correctId)||cmp(a.selectedId,b.selectedId))}))
    .sort((a,b)=>cmp(a.key.spaceKey,b.key.spaceKey)||cmp(a.key.source,b.key.source)||cmp(a.key.groupGid,b.key.groupGid)||a.key.contentRev-b.key.contentRev||cmp(a.key.contentHash,b.key.contentHash))
}
