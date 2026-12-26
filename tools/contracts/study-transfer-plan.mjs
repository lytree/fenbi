/**
 * M7-01 independent personal-transfer planner, NOT wired to the production importer.
 * Only JSON data; destination rows and remap directives are already scoped to an explicitly authorized owner.
 * Existing legacy items not used as parent anchors remain the responsibility of the old migration adapter.
 */
export const PERSONAL_FORMAT = 'qbank-learning-v1'
export const STUDY_SEGMENT_VERSION = 1
const HISTORY = new Set(['study_plan', 'pace_profile'])
const STUDY = new Set([...HISTORY, 'calc_session', 'pace_result', 'contrast_session'])
const ENTITY = new Set(['record', ...STUDY])
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const NIL = '00000000-0000-0000-0000-000000000000'
const FORBIDDEN = new Set([
  'token','accesstoken','refreshtoken','bearertoken','authtoken','sessiontoken','authorization','password','passwordhash',
  'credential','credentials','lease','devicelease','pagelease','synclease','outbox','syncoutbox','pendingpush',
  'pendingqueue','inflightbatch','cursor','synccursor','studycursor','pullcursor','seq','serverseq','accountseq','changeseq','latestseq',
  'idempotencykey','idempotencyreceipt','idempotencyreceipts','receipt','receipts','pdf','pdfdata','pdfbytes','pdfpath','pdfurl','artifactpath',
  'downloadtoken','accesskey','apikey','secretkey','sessioncookie','cookie','tokenhash','devicetoken','lastcursor','syncreceipt','pdfbase64','pdfblob','pdffile','pdfbuffer','queue','pendingitems',
  'restoregeneration','entityheads','headcursor','resetrequired','cursorahead'
])
const object = x => x !== null && typeof x === 'object' && !Array.isArray(x)
const BACKUP_ONLY = new Set(['seq','serverseq','accountseq','changeseq','latestseq','idempotencykey','idempotencyreceipt','idempotencyreceipts','receipt','receipts'])
const normalizedName = s => s.toLowerCase().replace(/[^a-z0-9]/g,'')
const clone = x => JSON.parse(JSON.stringify(x))
const integer = x => Number.isSafeInteger(x) && x > 0 && x <= 2147483647
function requireThat(ok, message) { if (!ok) throw new TypeError(message) }
function exactFields(o, fields, label) {
  requireThat(object(o) && Object.keys(o).every(k=>fields.includes(k)), label+' envelope')
}
function gid(entity, v) {
  requireThat(typeof v==='string' && v.trim()!=='' && v.length<=1024, 'invalid gid')
  if (entity==='record') return v
  requireThat(UUID.test(v) && v.toLowerCase()!==NIL, 'invalid study gid')
  return v.toLowerCase()
}
function rev(entity, r) {
  requireThat(integer(r), 'invalid sourceRev')
  if (!HISTORY.has(entity) && entity!=='record') requireThat(r===1,'immutable session revision')
  return r
}
function id(entity, gidValue, sourceRev=1) {
  return {entity,gid:gid(entity,gidValue),sourceRev:rev(entity,sourceRev)}
}
const key = x => JSON.stringify([x.entity,x.gid,HISTORY.has(x.entity)?x.sourceRev:1])
const logical = x => JSON.stringify([x.entity,x.gid])
// Objects sorted for semantic equality; arrays retain frozen order. Parsed JSON only (raw duplicate-property check is caller responsibility).
export function canonicalTransferJson(value) {
  if(value===null||typeof value==='string'||typeof value==='boolean')return JSON.stringify(value)
  if(typeof value==='number') { requireThat(Number.isFinite(value),'nonfinite number');return JSON.stringify(value) }
  if(Array.isArray(value))return '['+value.map(canonicalTransferJson).join(',')+']'
  requireThat(object(value),'non-JSON value')
  return '{'+Object.keys(value).sort().map(k=>JSON.stringify(k)+':'+canonicalTransferJson(value[k])).join(',')+'}'
}
function portable(value,depth=0,backup=false) {
  requireThat(depth<=64,'payload nesting limit')
  if(Array.isArray(value)){for(const item of value)portable(item,depth+1,backup);return}
  if(object(value)){
    for(const [k,v] of Object.entries(value)){
      const name=normalizedName(k)
      requireThat(!FORBIDDEN.has(name)||backup&&BACKUP_ONLY.has(name), 'nonportable field: '+k)
      portable(v,depth+1,backup)
    }
    return
  }
  if(typeof value==='string'){
    requireThat(!/^\s*(?:data:application\/pdf[;,]|%PDF-)/i.test(value),'embedded PDF forbidden')
    return
  }
  requireThat(value===null||typeof value==='boolean'||typeof value==='number'&&Number.isFinite(value),'non-JSON data')
}
function personalEntry(entry) {
  exactFields(entry,['entity','gid','sourceRev','payload'],'study item')
  requireThat(STUDY.has(entry.entity),'unknown study entity')
  const ref=id(entry.entity,entry.gid,entry.sourceRev)
  requireThat(object(entry.payload)&&entry.payload.schemaVersion===1,'unsupported payload schemaVersion')
  requireThat(!Object.hasOwn(entry.payload,'deletedAt'),'personal package must not propagate tombstone')
  portable(entry.payload)
  return {...ref,payload:clone(entry.payload)}
}
/** New section producer; deliberately rejects operational fields instead of guessing what to redact in future schemas. */
export function makeStudySegment(entries) {
  requireThat(Array.isArray(entries)&&entries.length<=10000,'study item limit')
  return {schemaVersion:STUDY_SEGMENT_VERSION,items:entries.map(personalEntry)}
}
function readRecord(item) {
  requireThat(object(item.payload),'invalid record payload')
  const p=clone(item.payload)
  const ref=id('record',item.gid,Number.isSafeInteger(p.rev)&&p.rev>0?p.rev:1)
  requireThat(p.gid===undefined||p.gid===ref.gid,'record identity mismatch')
  requireThat(!Object.hasOwn(p,'deletedAt'),'personal record tombstone forbidden')
  portable(p)
  return {...ref,payload:p}
}
function destinationEntry(entry) {
  requireThat(ENTITY.has(entry.entity)&&object(entry.payload),'invalid destination row')
  const ref=id(entry.entity,entry.gid,entry.deleted===true&&!HISTORY.has(entry.entity)&&entry.entity!=='record'?1:entry.sourceRev??1)
  return {...ref,payload:clone(entry.payload),deleted:entry.deleted===true||Object.hasOwn(entry.payload,'deletedAt')}
}
function dependencies(e) {
  const p=e.payload
  const refs=[]
  if(HISTORY.has(e.entity)&&e.sourceRev>1)refs.push({ref:id(e.entity,e.gid,e.sourceRev-1),relation:'previous revision'})
  if(e.entity==='calc_session'){
    const source=p.sourceGid
    if(source!=null)refs.push({ref:id('calc_session',source),relation:'root calculation',path:['sourceGid']})
    if(p.mode==='replay')requireThat(source!=null,'replay missing root gid')
  } else if(e.entity==='pace_result'){
    refs.push({ref:id('record',p.recordGid),relation:'parent record',path:['recordGid']})
    requireThat(object(p.profileSnapshot),'missing frozen profile snapshot')
    const s=p.profileSnapshot
    requireThat((s.profileGid==null)===(s.profileRev==null),'incomplete profile reference')
    if(s.profileGid!=null)refs.push({ref:id('pace_profile',s.profileGid,s.profileRev),relation:'frozen profile',path:['profileSnapshot','profileGid'],revPath:['profileSnapshot','profileRev']})
  }
  // contrast_session is immutable history with frozen words. No live workspace/group dependency.
  return refs
}
function setPath(o,path,value) {
  let cur=o
  for(const p of path.slice(0,-1))cur=cur[p]
  cur[path.at(-1)]=value
}
function buildRemap(remaps) {
  requireThat(Array.isArray(remaps)&&remaps.length<=10000,'remap limit')
  const gids=new Map(),inverse=new Map(),versions=new Map()
  for(const m of remaps){
    exactFields(m,['entity','fromGid','toGid','fromRev','toRev'],'remap')
    requireThat(ENTITY.has(m.entity),'invalid remap entity')
    requireThat((m.fromRev==null)===(m.toRev==null),'revision remap pair required')
    requireThat(m.fromRev==null||HISTORY.has(m.entity),'revision remap only for revision histories')
    const src=id(m.entity,m.fromGid,m.fromRev??1), dst=id(m.entity,m.toGid,m.toRev??1)
    const sl=logical(src), dl=logical(dst)
    requireThat(!gids.has(sl)||gids.get(sl)===dst.gid,'ambiguous gid mapping')
    requireThat(!inverse.has(dl)||inverse.get(dl)===sl,'many-to-one gid remap forbidden')
    gids.set(sl,dst.gid);inverse.set(dl,sl)
    if(m.fromRev!=null){
      requireThat(!versions.has(key(src))||versions.get(key(src))===dst.sourceRev,'ambiguous revision mapping')
      versions.set(key(src),dst.sourceRev)
    }
  }
  return src=>id(src.entity,gids.get(logical(src))??src.gid,versions.get(key(src))??src.sourceRev)
}
const order=e=>e.entity==='study_plan'?0:e.entity==='record'?1:e.entity==='pace_profile'?2:
  e.entity==='calc_session'&&e.payload.sourceGid==null?3:4
const compare=(a,b)=>order(a)-order(b)||a.sourceRev-b.sourceRev||(key(a)<key(b)?-1:key(a)>key(b)?1:0)
function equalPayload(a,b){return canonicalTransferJson(a)===canonicalTransferJson(b)}
function isRootReplayValid(parent,child) {
  if(child.payload.mode!=='replay')return true
  if(parent?.payload.sourceGid!=null||!Array.isArray(parent?.payload.items)||!Array.isArray(child.payload.items))return false
  const ids=new Set(parent.payload.items.map(i=>i.itemId?.toLowerCase()))
  const origins=child.payload.items.map(i=>i.originItemId?.toLowerCase())
  return origins.length>0&&new Set(origins).size===origins.length&&origins.every(i=>typeof i==='string'&&ids.has(i))
}
/**
 * Reversible plan, no writes. Destination is an indexed snapshot and must be rechecked inside a real import transaction.
 * Remaps are explicitly approved directives, never auto-generated. The helper reports modified IDs and known reference paths.
 * Missing/cyclic/conflicting items are retained as original payloads; aggregation is rebuilt only from successfully accepted immutable facts.
 */
export function planLearningTransfer(pkg,destination=[],remaps=[]) {
  requireThat(object(pkg)&&pkg.format===PERSONAL_FORMAT&&Array.isArray(pkg.items),'unsupported legacy package')
  requireThat(pkg.items.length<=10000&&Array.isArray(destination),'transfer item limit')
  requireThat(Object.keys(pkg).every(k=>['format','items','study'].includes(k)),'unknown package envelope')
  const mapRef=buildRemap(remaps)
  const candidates=[]
  const legacyRecords=pkg.items.filter(x=>x?.entity==='record')
  for(const r of legacyRecords)candidates.push(readRecord(r))
  if(pkg.study!==undefined){
    exactFields(pkg.study,['schemaVersion','items'],'study')
    requireThat(pkg.study.schemaVersion===STUDY_SEGMENT_VERSION,'unsupported study segment version')
    requireThat(Array.isArray(pkg.study.items)&&pkg.study.items.length+candidates.length<=10000,'study item limit')
    for(const e of pkg.study.items)candidates.push(personalEntry(e))
    // If a v1 projection for an entity is present, the new segment is authoritative only if it matches.
    // Legacy calc/plan entries not in the segment remain for the old adapter, not silently included.
    const latest=new Map()
    for(const e of candidates){const k=logical(e),old=latest.get(k);if(!old||e.sourceRev>old.sourceRev)latest.set(k,e)}
    for(const old of pkg.items.filter(x=>x?.entity==='study_plan'||x?.entity==='calc_session')){
      const projected=latest.get(logical(id(old.entity,old.gid)))
      if(projected)requireThat(equalPayload(projected.payload,old.payload),'legacy projection disagrees with study segment')
      else candidates.push(personalEntry({entity:old.entity,gid:old.gid,sourceRev:1,payload:old.payload}))
    }
  } else {
    // v1 learning package still supported: plan latest has no known prior history, keep source revision 1.
    for(const old of pkg.items.filter(x=>x?.entity==='study_plan'||x?.entity==='calc_session'))
      candidates.push(personalEntry({entity:old.entity,gid:old.gid,sourceRev:1,payload:old.payload}))
  }
  const indexed=new Map(), exists=new Map(), duplicateEntries=[], conflicting=[], pending=[], operations=[], duplicates=[], audit=[]
  for(const d of destination){
    const e=destinationEntry(d)
    requireThat(!exists.has(key(e)),'duplicate destination key')
    exists.set(key(e),e)
  }
  const conflictKeys=new Set()
  const conflict=(e,reason)=>{conflictKeys.add(key(e));conflicting.push({source:clone(e),reason})}
  for(const e of candidates){
    const old=indexed.get(key(e))
    if(old){
      if(equalPayload(old.payload,e.payload))duplicateEntries.push(clone(e))
      else{conflict(old,'SOURCE_DUPLICATE_DIFFERENT_PAYLOAD');conflict(e,'SOURCE_DUPLICATE_DIFFERENT_PAYLOAD')}
    }else indexed.set(key(e),e)
  }
  const plannedPlanGids=new Set([...indexed.values()].filter(e=>e.entity==='study_plan').map(e=>mapRef(e).gid))
  const existingPlanGids=new Set([...exists.values()].filter(e=>e.entity==='study_plan').map(e=>e.gid))
  if(new Set([...plannedPlanGids,...existingPlanGids]).size>1){for(const e of indexed.values())if(e.entity==='study_plan')conflict(e,'ACCOUNT_PLAN_ID_CONFLICT')}
  const plans=new Map(), targetOwners=new Map()
  for(const e of indexed.values()){
    if(conflictKeys.has(key(e)))continue
    const target=mapRef(e), payload=clone(e.payload)
    const targetRef=key(target)
    if(targetOwners.has(targetRef)){
      const old=targetOwners.get(targetRef)
      conflict(old,'TARGET_ID_COLLISION');conflict(e,'TARGET_ID_COLLISION')
      continue
    }
    targetOwners.set(targetRef,e)
    const changes=[]
    if(e.gid!==target.gid||e.sourceRev!==target.sourceRev)changes.push({path:'identity',from:{entity:e.entity,gid:e.gid,sourceRev:e.sourceRev},to:target})
    try{
      if(e.entity==='record'&&payload.gid!==undefined&&payload.gid!==target.gid){changes.push({path:'gid',from:payload.gid,to:target.gid});payload.gid=target.gid}
      // The record's own clientSessionId/submissionId are legacy identity-bearing values, not silently remapped by this helper.
      // Production adapter needs its separate receipt/attempt identity mapping and must validate it before writes.
      const refs=dependencies(e).map(d=>{
        const mapped=mapRef(d.ref)
        if(d.path&&mapped.gid!==d.ref.gid){setPath(payload,d.path,mapped.gid);changes.push({path:d.path.join('.'),from:d.ref.gid,to:mapped.gid})}
        if(d.revPath&&mapped.sourceRev!==d.ref.sourceRev){setPath(payload,d.revPath,mapped.sourceRev);changes.push({path:d.revPath.join('.'),from:d.ref.sourceRev,to:mapped.sourceRev})}
        return {...d,target:mapped}
      })
      if(HISTORY.has(e.entity)){
        const predecessor=refs.find(r=>r.relation==='previous revision')
        if(predecessor)requireThat(predecessor.target.sourceRev+1===target.sourceRev,'noncontiguous remapped history')
        if(!predecessor&&target.sourceRev>1){
          const prior=id(target.entity,target.gid,target.sourceRev-1)
          requireThat(exists.has(key(prior))&&!exists.get(key(prior)).deleted,'missing destination predecessor')
        }
      }
      plans.set(key(e),{source:e,target,payload,refs,changes})
    }catch{pending.push({source:clone(e),reason:'INVALID_DEPENDENCY'})}
  }
  // Evaluate revisions and dependencies before accepting a row. DFS catches cycles while preserving blocked originals.
  const state=new Map()
  function inspect(k,stack=[]){
    if(conflictKeys.has(k))return false
    if(state.get(k)==='ready'||state.get(k)==='duplicate')return true
    if(state.get(k)==='blocked')return false
    const row=plans.get(k);if(!row)return false
    if(state.get(k)==='visiting'){
      for(const ck of stack.slice(stack.indexOf(k))){
        const cyc=plans.get(ck)
        if(state.get(ck)!=='blocked'){state.set(ck,'blocked');pending.push({source:clone(cyc.source),reason:'CYCLIC_DEPENDENCY'})}
      }
      return false
    }
    state.set(k,'visiting')
    const block=(reason,dependency)=>{
      if(state.get(k)!=='blocked'){state.set(k,'blocked');pending.push({source:clone(row.source),reason,dependency})}
      return false
    }
    if(stack.length>=512)return block('DEPENDENCY_DEPTH_LIMIT')
    const existing=exists.get(key(row.target))
    if(existing?.deleted){conflict(row.source,'DESTINATION_TOMBSTONE');state.set(k,'blocked');return false}
    if(existing&&!equalPayload(existing.payload,row.payload)){conflict(row.source,'DESTINATION_DIFFERENT_PAYLOAD');state.set(k,'blocked');return false}
    // An existing identical row still requires its source references to be valid in the import plan.
    for(const dep of row.refs){
      const sourceKey=key(dep.ref)
      const source=indexed.get(sourceKey)
      const targetExisting=exists.get(key(dep.target))
      if(source){
        if(!inspect(sourceKey,[...stack,k]))return block('DEPENDENCY_BLOCKED',clone(dep.ref))
      } else if(!targetExisting||targetExisting.deleted) return block('MISSING_DEPENDENCY',clone(dep.ref))
      if(row.source.entity==='calc_session'&&dep.relation==='root calculation'){
        // The input root's IDs remain unchanged by a gid-only remap.
        if(!isRootReplayValid(source??targetExisting,row.source))return block('INVALID_FROZEN_ROOT',clone(dep.ref))
      }
    }
    if(state.get(k)==='blocked')return false
    if(existing){
      state.set(k,'duplicate');duplicates.push({source:clone(row.source),target:clone(row.target)})
    }else{
      state.set(k,'ready');operations.push({source:clone(row.source),target:clone(row.target),payload:clone(row.payload)})
    }
    if(row.changes.length)audit.push({source:id(row.source.entity,row.source.gid,row.source.sourceRev),target:clone(row.target),changes:clone(row.changes)})
    return true
  }
  for(const e of [...indexed.values()].sort(compare))inspect(key(e))
  return {operations,duplicates,duplicateEntries,conflicts:conflicting,pending,remapAudit:audit,
    rebuildAggregatesFromAcceptedFacts:operations.length>0,
    // Only parent records plus explicitly understood study items participate in this preview.
    // Legacy child answers/notes/etc require the production adapter, not silently interpreted here.
    legacyOtherCount:pkg.items.filter(x=>!['record','calc_session','study_plan'].includes(x?.entity)).length,
    legacyOther:pkg.items.flatMap((x,index)=>['record','calc_session','study_plan'].includes(x?.entity)?[]:[{index,entity:x?.entity,gid:x?.gid}])}
}

/** Physical/full backup metadata is deliberately a different artifact. These fields are never emitted by makeStudySegment. */
export const FULL_BACKUP_METADATA_FIELDS = Object.freeze(['revisions','tombstones','changes','idempotencyReceipts'])
export function cloneFullBackupStudyMetadata(value) {
  exactFields(value,['format',...FULL_BACKUP_METADATA_FIELDS],'full backup study metadata')
  requireThat(value.format==='qbank-study-backup-metadata-v1','not full backup metadata')
  // No writes or cursor decisions: full backup coordinator separately validates DB schema, table integrity and restore generation.
  for(const name of FULL_BACKUP_METADATA_FIELDS)requireThat(Array.isArray(value[name]),'invalid backup metadata table')
  portable(value,0,true)
  canonicalTransferJson(value)
  return clone(value)
}
