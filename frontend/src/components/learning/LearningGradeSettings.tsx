import { LearnerIconLabel } from './LearnerIcon'
import {defineComponent,ref,computed,watch,type PropType} from 'vue'
import {backendStorage,flushWebState,webState} from '../../shared/api/web-state'
import {loadServerSession,serverLibraries,type ServerLibrary} from '../../shared/api/server-api'
import {isGradeReportMode,REPORT_MODE_LABEL} from '../../features/editor/grading-evidence'
import type {GradeModeChoice} from '../../features/editor/grading-dispatch'

/** Four-level defaults: explicit current request is in grading UI; this panel stores only account preferences. */
export default defineComponent({
  name:'LearningGradeSettings',
  props:{subjects:{type:Array as PropType<string[]>,default:()=>[]}},
  setup(p){
    const opened=ref(false),loading=ref(false),saving=ref(false),error=ref(''),notice=ref('')
    const scope=ref<'global'|'subject'|'library'>('global'),target=ref(''),choice=ref<GradeModeChoice>(''),libraries=ref<ServerLibrary[]>([])
    const subjects=computed(()=>[...new Set(p.subjects.filter(Boolean))])
    const key=computed(()=>scope.value==='global'?'grading-mode:global':target.value?'grading-mode:'+scope.value+':'+target.value:'')
    const sync=()=>{
      if(!key.value||!backendStorage()){choice.value='';return}
      const raw=webState.getItem(key.value)
      let value:unknown=raw
      if(raw){try{value=JSON.parse(raw)}catch{/* old raw format */}}
      choice.value=isGradeReportMode(value)?value:''
    }
    watch(key,sync)
    const open=async()=>{
      opened.value=!opened.value
      if(!opened.value)return
      error.value='';notice.value='';sync()
      const session=loadServerSession()
      if(!session||!backendStorage()){error.value='当前未连接账户服务，不能保存共享评分配置。';return}
      loading.value=true
      try{libraries.value=await serverLibraries(session)}
      catch(e){error.value=e instanceof Error?e.message:'题库列表读取失败'}
      finally{loading.value=false}
    }
    const save=async()=>{
      if(!backendStorage()||!key.value||saving.value)return
      saving.value=true;error.value='';notice.value=''
      const k=key.value
      try{
        if(choice.value)webState.setItem(k,JSON.stringify(choice.value));else webState.removeItem(k)
        await flushWebState(k)
        notice.value='已保存到账户；下次批改选「按配置」生效。'
      }catch(e){error.value=e instanceof Error?e.message:'保存未确认，请重试'}
      finally{saving.value=false}
    }
    return ()=><div class="ge-grade-settings">
      <button class="ghost sm learner-icon-button" title="主观题批改设置" aria-label="主观题批改设置" aria-expanded={opened.value} onClick={()=>void open()}><LearnerIconLabel name="gear" label="主观题批改设置"/></button>
      {opened.value&&<section class="ge-confirm-panel" aria-label="主观题批改默认报告模式">
        <b>默认报告模式</b><p>本次指定 &gt; 题库 &gt; 科目 &gt; 全局。全局未设置时为标准。</p>
        <label>设置范围<select aria-label="报告默认范围" value={scope.value} disabled={saving.value} onChange={e=>{scope.value=(e.target as HTMLSelectElement).value as typeof scope.value;target.value=''}}>
          <option value="global">全局</option><option value="subject">科目</option><option value="library">题库</option>
        </select></label>
        {scope.value!=='global'&&<label>{scope.value==='subject'?'科目':'题库'}<select aria-label={scope.value==='subject'?'选择科目':'选择题库'} value={target.value} disabled={loading.value||saving.value} onChange={e=>target.value=(e.target as HTMLSelectElement).value}>
          <option value="">请选择</option>{scope.value==='subject'?subjects.value.map(x=><option value={x} key={x}>{x}</option>):libraries.value.map(l=><option key={l.gid} value={l.gid}>{l.name}</option>)}
        </select></label>}
        {scope.value==='subject'&&!subjects.value.length&&<small>请先选择包含该科目的套卷。</small>}
        <label>默认模式<select aria-label="默认报告模式" value={choice.value} disabled={saving.value||!key.value} onChange={e=>choice.value=(e.target as HTMLSelectElement).value as GradeModeChoice}>
          <option value="">{scope.value==='global'?'默认标准':'继承上级配置'}</option>{Object.entries(REPORT_MODE_LABEL).map(([k,v])=><option key={k} value={k}>{v}</option>)}
        </select></label>
        <button class="primary" disabled={!backendStorage()||!key.value||saving.value} onClick={()=>void save()}>保存设置</button>
        {notice.value&&<p role="status">{notice.value}</p>}{error.value&&<p role="alert" class="ge-error">{error.value}</p>}
      </section>}
    </div>
  }
})
