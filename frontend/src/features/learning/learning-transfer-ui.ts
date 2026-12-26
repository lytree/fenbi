export interface LearningTransferIssue {entity:string;gid:string;sourceRev?:number;code:string}
export interface LearningTransferReply {added:number;skipped:number;committed:boolean;addedRecords?:number;pending?:LearningTransferIssue[];conflicts?:LearningTransferIssue[];unverifiedHistorical?:number;studyVersion?:number}
export function isEnhancedLearningPackage(body:string){
  const parsed=JSON.parse(body) as {format?:string;study?:unknown}
  if(parsed?.format!=='qbank-learning-v1')throw Error('不是受支持的学习备份文件')
  return Object.prototype.hasOwnProperty.call(parsed,'study')
}
const reason:Record<string,string>={TARGET_RECORD_DELETED:'目标记录已删除，禁止复活',TARGET_RECORD_CONFLICT:'目标记录冲突或其他账号同标识',RECORD_ID_MISMATCH:'记录标识不一致',RECORD_IMPORT_CONFLICT_OR_MAPPING_REQUIRED:'记录需映射或存在冲突',PARENT_RECORD_CONFLICT:'父记录冲突，关联项未导入',LEGACY_ITEM_NOT_APPLIED:'旧条目未能应用'}
export function transferDetail(result:LearningTransferReply){
  const pending=result.pending||[],conflicts=result.conflicts||[]
  let message='新增 '+result.added+' 项，跳过 '+result.skipped+' 项。'
  if(pending.length||conflicts.length)message+='\n待处理 '+pending.length+' 项，冲突 '+conflicts.length+' 项，不覆盖已有内容。原文件请保留。'
  if(result.unverifiedHistorical)message+='\n'+result.unverifiedHistorical+' 项外部历史按未验证来源保留，不用于新题签名。'
  const rows=[...conflicts,...pending].slice(0,8)
  if(rows.length)message+='\n'+rows.map(x=>x.entity+' '+x.gid.slice(0,8)+'：'+(reason[x.code]||x.code)).join('\n')
  if(conflicts.length+pending.length>rows.length)message+='\n其余待处理项请保留原包并进一步核对。'
  return message
}
