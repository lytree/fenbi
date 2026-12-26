import { reactive } from 'vue'
import { loadServerSession } from '../../shared/api/server-api'
export type EditorJobKind = 'import' | 'grading' | 'check' | 'publish' | 'workspace'
export type EditorJobStatus = 'pending' | 'running' | 'success' | 'failed' | 'cancelled'
export interface EditorJob {
  id: string; owner: string; kind: EditorJobKind; label: string; scope: string
  status: EditorJobStatus; detail: string; started: number; updated: number
}
const jobs = reactive<EditorJob[]>([])
let sequence = 0
function owner() {
  const session = loadServerSession()
  return session ? JSON.stringify([session.baseUrl, session.identifier]) : 'local'
}
/** Only observed operations; no pretend server-side history or automatic mutation replay. */
export function visibleEditorJobs() { return jobs.filter(j=>j.owner===owner()).slice().reverse() }
export function beginEditorJob(kind: EditorJobKind,label:string,scope:string,detail='正在处理') {
  const id = String(Date.now())+'-'+(++sequence)
  const now=Date.now()
  jobs.push({id,owner:owner(),kind,label,scope,status:'running',detail,started:now,updated:now})
  // Terminal history is bounded; live/pending work is never evicted.
  while (jobs.length>200) {const i=jobs.findIndex(j=>j.status==='success'||j.status==='failed'||j.status==='cancelled'); if(i<0) break; jobs.splice(i,1)}
  return id
}
export function updateEditorJob(id:string,status:EditorJobStatus,detail:string) {
  const job=jobs.find(j=>j.id===id&&j.owner===owner())
  if(job) Object.assign(job,{status,detail,updated:Date.now()})
}
export function jobStatusText(status:EditorJobStatus) {
  return {pending:'待处理',running:'执行中',success:'成功',failed:'失败 / 待核对',cancelled:'已取消'}[status]
}
