import {defineComponent,ref,onBeforeUnmount} from 'vue'
import {loadServerSession} from '../../shared/api/server-api'
import {ControlledStudyRecovery,type RecoveryInspection} from '../../features/learning/controlled-recovery'
import {RECOVERY_ENTITIES} from '../../features/learning/study-recovery'
import './controlled-study-recovery.scss'
const labels={calc_session:'速算场次',study_plan:'旧计划存档',pace_profile:'控时模板',pace_result:'控时结果',contrast_session:'实词辨析'}
const receiptLabels:Record<string,string>={matched:'存在原回执（仍需人工核对）',missing:'缺少回执',mismatch:'请求摘要不匹配',generation_changed:'代际已变化'}
export default defineComponent({
  emits:['close','recovered'],
  setup(_, {emit}){
    const session=loadServerSession(),controller=session?new ControlledStudyRecovery(session):null
    const consent=ref(false),busy=ref(false),report=ref(''),inspection=ref<RecoveryInspection>(),backup=ref(false),verified=ref(false),previewed=ref(false)
    const fileInput=ref<HTMLInputElement>()
    let disposed=false
    const good=()=>!!inspection.value&&!inspection.value.pending.length&&!inspection.value.journalPending&&!inspection.value.legacyPending&&!inspection.value.webPending
    function reset(){inspection.value=undefined;backup.value=false;verified.value=false;previewed.value=false}
    async function task(fn:()=>Promise<void>){
      if(!controller||busy.value||disposed)return
      busy.value=true;report.value=''
      try{await fn()}catch(error){if(!disposed)report.value=error instanceof Error?error.message:String(error)}
      finally{busy.value=false}
    }
    function cancel(){controller?.cancel();emit('close')}
    onBeforeUnmount(()=>{disposed=true;controller?.cancel()})
    async function inspect(){reset();await task(async()=>{inspection.value=await controller!.inspectOnly(consent.value)})}
    async function protect(){await task(async()=>{
      const out=await controller!.makeBackup(consent.value);if(disposed)return
      inspection.value=out.inspection;backup.value=true;verified.value=false;previewed.value=false
      const file=new Blob([out.body],{type:'application/json'}),url=URL.createObjectURL(file),link=document.createElement('a')
      link.href=url;link.download='qbank-recovery-protection-'+Date.now()+'.json';link.click()
      setTimeout(()=>URL.revokeObjectURL(url),60000)
      report.value='请独立保存该保护文件，并回选同一文件确认完整性。'
    })}
    async function verify(file?:File){if(!file)return;await task(async()=>{verified.value=false;previewed.value=false;await controller!.verifyProtection(file);verified.value=true;report.value='保护文件完整性已核对，尚未解除暂停。'})}
    async function preview(){await task(async()=>{previewed.value=false;inspection.value=await controller!.preview();previewed.value=true;report.value='五类学习流从0完整核对，仍处于暂停。'})}
    async function finish(){
      if(!previewed.value||!window.confirm('确认已保存独立保护备份，并且仅认可当前中心的五类学习流版本？不会上传、清除或自动重放旧队列。'))return
      await task(async()=>{await controller!.finish(true);if(!disposed){emit('recovered');emit('close')}})
    }
    return ()=><section class="controlled-recovery" role="dialog" aria-modal="true" aria-label="受控恢复">
      <div class="controlled-recovery-card">
        <header><h2>学习同步受控恢复</h2><button onClick={cancel}>取消／保持暂停</button></header>
        <p>仅核对当前账号的服务代际和五类学习流。原待发、冲突、旧库及历史不清理、不自动重放。</p>
        <label><input type="checkbox" checked={consent.value} disabled={busy.value} onChange={e=>{consent.value=(e.target as HTMLInputElement).checked;reset()}}/>允许只读检查并在独立保护文件中备份本机旧学习数据（仅本账号）</label>
        <div class="controlled-recovery-actions"><button disabled={!consent.value||busy.value} onClick={()=>void inspect()}>检查恢复代际和待发</button></div>
        {inspection.value?<div>
          <dl class="controlled-recovery-summary"><dt>旧代际</dt><dd>{inspection.value.oldGeneration}</dd><dt>当前代际</dt><dd>{inspection.value.generation}</dd><dt>待发／冲突</dt><dd>{inspection.value.pending.length} 个固定请求 · {inspection.value.journalPending} 个控时日志 · {inspection.value.legacyPending} 个旧库条目 · {inspection.value.webPending} 个页面待确认</dd></dl>
          <table><thead><tr><th>学习流</th><th>当前头</th><th>已核对历史变更</th></tr></thead><tbody>{RECOVERY_ENTITIES.map(e=><tr key={e}><td>{labels[e]}</td><td>{inspection.value!.heads[e]}</td><td>{inspection.value!.flows?.[e]??'尚未预览'}</td></tr>)}</tbody></table>
          {inspection.value.pending.map(p=><p key={p.id}>{p.kind} · {receiptLabels[inspection.value!.receiptStates[p.id]]||inspection.value!.receiptStates[p.id]}；原请求保留</p>)}
          {!good()?<p role="alert">存在未确认请求或冲突。可保存保护文件供人工核对，但不能解除暂停。</p>:null}
          <div class="controlled-recovery-actions"><button disabled={busy.value} onClick={()=>void protect()}>下载独立保护备份</button>
          <button disabled={!backup.value||busy.value} onClick={()=>fileInput.value?.click()}>回选同一保护文件</button>
          <input ref={fileInput} hidden type="file" accept=".json,application/json" onChange={e=>{const el=e.target as HTMLInputElement;void verify(el.files?.[0]);el.value=''}}/>
          <button disabled={!verified.value||!good()||busy.value} onClick={()=>void preview()}>从0预览五类学习流</button>
          <button class="primary" disabled={!previewed.value||!good()||busy.value} onClick={()=>void finish()}>明确确认并解除写入暂停</button></div>
        </div>:null}
        {report.value?<p role="status">{report.value}</p>:null}{busy.value?<p role="status">正在核对，请勿关闭…</p>:null}
      </div>
    </section>
  }
})