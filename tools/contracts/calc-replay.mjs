/** Frozen calculation replay rules. Never regrade historical input. */
export const answered = x => typeof x.input === 'string' && x.input.trim() !== ''
export const graded = x => answered(x) && typeof x.correct === 'boolean'
export const timed = x => answered(x) && Number.isSafeInteger(x.durationMs) && x.durationMs >= 0 && Number.isSafeInteger(x.targetMs) && x.targetMs > 0
export const overTarget = x => timed(x) && x.durationMs > x.targetMs
export function replayState(x) {
  if (!answered(x)) return 'skipped'
  if (!graded(x)) return 'unknown'
  if (!x.correct || overTarget(x)) return 'pending'
  if (x.targetMs > 0 && !timed(x)) return 'unknown'
  return 'met'
}
export function replayStats(items) {
  return {
    answered:items.filter(answered).length, graded:items.filter(graded).length,
    correct:items.filter(x=>graded(x)&&x.correct).length,
    timed:items.filter(timed).length, over:items.filter(overTarget).length,
    replayIndices:items.flatMap((x,i)=>(graded(x)&&!x.correct)||overTarget(x)?[i]:[])
  }
}
/** Given confirmed, non-tombstoned rows, aggregate by original session and item. */
export function replayRoots(rows) {
  const roots = new Map()
  const ordered = rows.filter(r=>r.payload && !('deletedAt' in r.payload)).slice().sort((a,b)=>
    a.payload.finishedAt-b.payload.finishedAt || (a.gid.toLowerCase()<b.gid.toLowerCase()?-1:a.gid.toLowerCase()>b.gid.toLowerCase()?1:0))
  for(const row of ordered) {
    if(row.payload.sourceGid) continue
    for(const item of row.payload.items) {
      const rootKey=row.gid.toLowerCase()+'/'+item.itemId.toLowerCase()
      roots.set(rootKey,{rootKey,rootGid:row.gid,rootItem:item,latest:item,latestGid:row.gid,latestAt:row.payload.finishedAt,latestIndex:row.payload.items.indexOf(item),attempts:1,needsReplay:graded(item)&&!item.correct||overTarget(item)})
    }
  }
  for(const row of ordered) {
    if(!row.payload.sourceGid) continue
    row.payload.items.forEach((item,index)=>{
      if(!item.originItemId || !answered(item)) return
      const root=roots.get(row.payload.sourceGid.toLowerCase()+'/'+item.originItemId.toLowerCase())
      if(!root) return
      root.attempts++
      root.needsReplay ||= graded(item)&&!item.correct||overTarget(item)
      const newGid=row.gid.toLowerCase(), oldGid=root.latestGid.toLowerCase()
      if(row.payload.finishedAt>root.latestAt || row.payload.finishedAt===root.latestAt &&
        (newGid>oldGid || newGid===oldGid && index>root.latestIndex)) {
        root.latest=item; root.latestGid=row.gid; root.latestAt=row.payload.finishedAt; root.latestIndex=index
      }
    })
  }
  return [...roots.values()].filter(r=>r.needsReplay).map(r=>({...r,state:replayState(r.latest)}))
}
