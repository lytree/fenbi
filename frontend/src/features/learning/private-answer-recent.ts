import {webState,flushWebState} from '../../shared/api/web-state'
import {draftPointerKey,readDraftPointer,deleteDraft} from '../exam/exam-draft'

type CompletedPrivateRecord = {gid:string;status:string;rev:number;paperGid:string;clientSessionId?:string}
/** Remove only the last private-paper session whose stable record was confirmed done. */
export function completedPrivateRecent(records:CompletedPrivateRecord[]):string|null {
  try {
    const key='qbank-last-learning-session',raw=webState.getItem(key)
    const last=JSON.parse(raw||'null') as {sessionId?:string;sourceKey?:string;paperGid?:string;sheetKey?:string;gids?:string[];name?:string}|null
    if(!last?.sessionId||last.sourceKey!=='private-paper'||!last.paperGid||!last.sheetKey)return null
    const sid=last.sessionId,paper=last.paperGid,sheet=last.sheetKey
    const gid='web-'+sid.replace(/[^A-Za-z0-9_-]/g,'-')
    if(!records.some(r=>r.status==='done'&&r.rev>0&&r.gid===gid&&r.clientSessionId===sid&&r.paperGid===paper))return null
    if(webState.getItem(key)!==raw)return null
    const keys=[key];webState.removeItem(key)
    if(readDraftPointer(paper,sheet)===sid){const p=draftPointerKey(paper,sheet);webState.removeItem(p);keys.push(p)}
    const gids='qbank-last-exam-gids',name='qbank-last-exam-name'
    if(webState.getItem(gids)===JSON.stringify(last.gids)&&webState.getItem(name)===(last.name??'')){
      webState.removeItem(gids);webState.removeItem(name);keys.push(gids,name)
    }
    // Per-key optimistic revision checks protect a newer session in another tab/device.
    for(const k of keys)void flushWebState(k).catch(()=>{})
    void deleteDraft(sid).catch(()=>{})
    return sid
  }catch{return null}
}