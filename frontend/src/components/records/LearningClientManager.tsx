import { computed, defineComponent, ref } from 'vue'
import { loadServerSession, request } from '../../shared/api/server-api'
import { listLearningClients, migrateLearningBackup, type LearningClient } from '../../features/learning/learning-client'
import type { RecordBackupVersion } from '../../features/learning/learning-api'

export default defineComponent({
  name: 'LearningClientManager',
  setup() {
    const open = ref(false)
    const busy = ref(false)
    const message = ref('')
    const clients = ref<LearningClient[]>([])
    const versions = ref<RecordBackupVersion[]>([])
    const source = ref('')
    const target = ref('')
    const counts = ref<Record<string,number>>({})
    const chosen = computed(()=>versions.value.find(v=>v.id===source.value))
    const targets = computed(()=>clients.value.filter(c=>c.id!==chosen.value?.manifest.clientId))
    async function refresh() {
      const session = loadServerSession()
      if (!session) return
      busy.value = true
      try {
        const [devices, backups] = await Promise.all([
          listLearningClients(session),
          request<{versions:RecordBackupVersion[]}>(session, '/v1/record-backups'),
        ])
        clients.value = devices.clients || []
        versions.value = backups.versions || []
        const rows = await Promise.all(clients.value.map(async c=>{
          const r=await request<{total:number}>(session,'/v1/records?limit=1&deviceId='+encodeURIComponent(c.id))
          return [c.id,r.total] as const
        }))
        counts.value = Object.fromEntries(rows)
      } catch (e) { message.value = e instanceof Error ? e.message : '无法读取学习端' }
      finally { busy.value=false }
    }
    async function migrate() {
      const session = loadServerSession(); const snapshot = chosen.value
      const dest = targets.value.find(c=>c.id===target.value)
      if (!session || !snapshot || !dest || busy.value) return
      if (!window.confirm('将 '+snapshot.manifest.count+' 条记录的备份分配给「'+dest.name+'」？源端及原备份保留；目标端需确认恢复。')) return
      busy.value=true
      try {
        await migrateLearningBackup(session,snapshot.id,dest.id)
        message.value='已分配迁移备份。目标端在备份版本中确认恢复；原记录和备份均保留。'
        await refresh()
      } catch(e) { message.value=e instanceof Error?e.message:'迁移失败' }
      finally { busy.value=false }
    }
    return ()=>loadServerSession() ? <section aria-label="学习端和备份迁移">
      <button class="ghost sm" aria-expanded={open.value} onClick={()=>{open.value=!open.value;if(open.value)void refresh()}}>学习端与备份迁移 {open.value?'▴':'▾'}</button>
      {open.value ? <div>
        <p>按账号管理唯一学习端名称、记录来源和备份。迁移仅创建定向副本，不覆盖目标端本地数据。</p>
        <button class="ghost sm" disabled={busy.value} onClick={()=>void refresh()}>刷新学习端</button>
        <ul>{clients.value.map(c=><li key={c.id}>{c.name} · {c.platform==='android'?'Android':'Web'} · 已归属 {counts.value[c.id]??'—'} 条</li>)}</ul>
        <label>源备份 <select aria-label="源备份" value={source.value} onChange={e=>{source.value=(e.target as HTMLSelectElement).value;target.value=''}}>
          <option value="">选择原始备份</option>
          {versions.value.filter(v=>!v.manifest.migrationFrom&&v.manifest.count>0).map(v=><option key={v.id} value={v.id}>{v.manifest.clientName||v.manifest.source} · {v.manifest.count} 条 · {new Date(v.createdAt).toLocaleString()}</option>)}
        </select></label>
        <label>目标学习端 <select aria-label="目标学习端" value={target.value} onChange={e=>target.value=(e.target as HTMLSelectElement).value}>
          <option value="">选择目标端</option>
          {targets.value.map(c=><option key={c.id} value={c.id}>{c.name}</option>)}
        </select></label>
        <button class="ghost sm" disabled={busy.value||!source.value||!target.value} onClick={()=>void migrate()}>生成定向迁移备份</button>
        {message.value?<p role="status">{message.value}</p>:null}
      </div>:null}
    </section>:null
  },
})