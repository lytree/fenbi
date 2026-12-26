import {registerRecoveryPending} from '../../features/learning/study-recovery'
import {defineComponent,onMounted,onUnmounted,ref,shallowRef} from 'vue'
import {studyUuid} from '../../features/learning/study-contract'
import {sameOriginSession} from '../../features/learning/contrast-study'
import {studyOwner} from '../../features/learning/study-space'
import {ContrastEditorDraft,contrastEditorApi,type ContrastEditorApi,type ContrastEditorCatalog,type ContrastEditorGroup,type ChoiceDefinition,type ContrastGroupDefinition} from '../../features/workspace/contrast-editor'
import '../learning/contrast-study.scss'

const drafts=new Map<string,ContrastEditorDraft>()
registerRecoveryPending(owner=>[...drafts].filter(([key,d])=>JSON.parse(key)[0]===owner&&(d.dirty||d.pendingBody)).length)
let guarded=false
function guard(){
  if(guarded)return;guarded=true
  window.addEventListener('beforeunload',e=>{if([...drafts.values()].some(d=>d.dirty||d.pendingBody)){e.preventDefault();e.returnValue=''}})
}
const val=(e:Event)=>(e.target as HTMLInputElement|HTMLSelectElement|HTMLTextAreaElement).value
const checked=(e:Event)=>(e.target as HTMLInputElement).checked
function toggle(list:string[],id:string,yes:boolean){
  if(yes&&!list.includes(id))list.push(id)
  if(!yes){const i=list.indexOf(id);if(i>=0)list.splice(i,1)}
}
export default defineComponent({
  name:'ContrastGroupEditor',
  props:{enabled:{type:Boolean,default:false},workspaceId:{type:String,required:true}},
  emits:['saved'],
  setup(props,{emit}){
    const owner=studyOwner(),workspaceId=props.workspaceId,key=JSON.stringify([owner,workspaceId])
    let disposed=false
    const current=()=>!disposed&&studyOwner()===owner&&props.workspaceId===workspaceId
    let api:ContrastEditorApi|null=null
    const catalog=ref<ContrastEditorCatalog>(),draft=shallowRef<ContrastEditorDraft>(),latest=ref<ContrastEditorCatalog>()
    const busy=ref(false),supported=ref(false),notice=ref(''),bad=ref(false),tick=ref(0),search=ref('')
    const report=(s:string,e=false)=>{if(current()){notice.value=s;bad.value=e}}
    const bump=()=>{tick.value++}
    async function load(initial=false){
      if(!props.enabled||busy.value||!current())return
      busy.value=true
      try{
        const session=sameOriginSession()
        if(!session){report('请登录当前中心编辑账号',true);return}
        api=contrastEditorApi(session,owner)
        supported.value=await api.capabilities()
        if(!supported.value){report('当前服务尚未开放辨析编辑');return}
        catalog.value=await api.load(workspaceId)
        if(initial&&drafts.has(key)){draft.value=drafts.get(key);report('已恢复本页未确认草稿，请继续预览或核对。')}
        else report('')
      }catch(e){report(e instanceof Error?e.message:'加载辨析配置失败',true)}
      finally{busy.value=false}
    }
    onMounted(()=>void load(true))
    onUnmounted(()=>{disposed=true})
    function edit(group?:ContrastEditorGroup){
      if(!current()||!catalog.value||busy.value||draft.value)return
      if(group&&!group.definition){report('此词组定义不可用，请刷新。',true);return}
      const next=new ContrastEditorDraft(catalog.value,group)
      draft.value=next;drafts.set(key,next);guard();latest.value=undefined;report('');bump()
    }
    function mutate(change:(d:ContrastGroupDefinition)=>void){
      if(!draft.value||busy.value||!current())return
      if(draft.value.mutate(change)){latest.value=undefined;report('修改后需重新预览及确认');bump()}
    }
    function mutateChoice(id:string,change:(c:ChoiceDefinition)=>void){mutate(d=>{const c=d.choices.find(x=>x.choiceId===id);if(c)change(c)})}
    function exitDraft(){
      if(!draft.value||busy.value||!current())return
      if((draft.value.dirty||draft.value.pendingBody)&&!window.confirm('确定退出并放弃本页草稿？若保存响应曾丢失，请先核对当前服务端版本。'))return
      drafts.delete(key);draft.value=undefined;latest.value=undefined;report('已退出草稿');bump()
    }
    async function inspectCurrent(){
      if(!api||!draft.value||busy.value||!current())return
      busy.value=true
      try{
        latest.value=await api.load(workspaceId)
        report(draft.value.currentMatches(latest.value)?'当前服务端配置与本请求完全一致，版本已变化。可采用当前版本结束草稿。':'当前版本已读取，请核对本页草稿与服务端内容后选择。')
      }catch(e){report(e instanceof Error?e.message:'无法读取当前版本',true)}
      finally{busy.value=false}
    }
    async function preview(){
      if(!api||!draft.value||busy.value||!current())return
      const d=draft.value
      busy.value=true;report('')
      try{
        const body=d.requestPreview(),response=await api.preview(body)
        if(!current()||draft.value!==d)return
        if(!d.acceptPreview(body,response)){report('预览版本或草稿已改变，请重新预览。',true);return}
        report(response.status==='ready'?'预览通过，核对词组和选题后可保存。':'请逐项人工确认唯一答案与选项，之后重新预览。')
      }catch(e){report(e instanceof Error?e.message:'预览失败，请核对草稿',true)}
      finally{busy.value=false;bump()}
    }
    async function save(){
      if(!api||!draft.value||busy.value||!current())return
      const d=draft.value
      busy.value=true;report('')
      try{
        const body=d.prepareSave(),response=await api.save(body)
        if(!current()||draft.value!==d)return
        if(response.status!=='saved'||response.committed!==true||response.groupRev<=d.expectedGroupRev||
           (d.action==='upsert'&&response.current?.groupGid!==d.definition.groupGid))throw Error('保存未获服务确认')
        drafts.delete(key);draft.value=undefined;latest.value=undefined
        report('辨析词组已保存');emit('saved',d.definition.groupGid)
        window.dispatchEvent(new Event('qbank:study-changed'))
        try{catalog.value=await api.load(workspaceId)}catch{report('已保存，最新配置读取失败，请刷新。',true)}
      }catch(e){report((e instanceof Error?e.message:'保存失败')+'。保留本页草稿，若响应未确认请核对当前版本，不能自动覆盖。',true)}
      finally{busy.value=false;bump()}
    }
    function adopt(){
      if(!latest.value||busy.value||!current())return
      if(!window.confirm('采用服务端当前配置，并结束本页草稿？'))return
      catalog.value=latest.value;latest.value=undefined;drafts.delete(key);draft.value=undefined;report('当前服务端版本已采用');bump()
    }
    function rebase(){
      if(!draft.value||!latest.value||busy.value||!current())return
      if(!window.confirm('确定以当前版本为新基线，保留本页编辑？所有选词确认需重新预览。'))return
      if(!draft.value.rebase(latest.value)){report('当前词组已删除或工作集不可编辑，不能通过旧稿复活。',true);return}
      catalog.value=latest.value;latest.value=undefined;report('已建立新基线，请重新预览。');bump()
    }
    function summarize(def?:ContrastGroupDefinition|null){
      if(!def)return <p>暂无配置或已删除</p>
      const candidates=(latest.value||catalog.value)?.chooseMembers||[]
      return <div><strong>{def.title}</strong><p>成员：{def.memberIds.map(id=>candidates.find(m=>m.sourceItemId===id)?.word||id).join('、')}</p>
        <p>选择题 {def.choices.length} 道</p>{def.choices.map(c=><p key={c.choiceId}>{c.stem}</p>)}</div>
    }
    return ()=>{
      void tick.value
      if(!props.enabled)return <section class="contrast-page"><p>辨析词组编辑暂未开放</p></section>
      if(!current())return <section class="contrast-page"><p>工作集或编辑账号已变化，请重新打开词组编辑。</p></section>
      const c=catalog.value,d=draft.value,definition=d?.definition
      const available=d?.catalog.chooseMembers||[],selected=available.filter(m=>definition?.memberIds.includes(m.sourceItemId))
      const locked=busy.value||!!d?.pendingBody||d?.action==='delete'
      return <section class="contrast-page">
        <header class="contrast-heading"><div><h2>辨析词组编辑</h2><small>先选择成员，再人工确认唯一选词答案</small></div>
          {!d?<div class="contrast-actions"><button disabled={busy.value} onClick={()=>void load()}>刷新</button><button class="primary" disabled={busy.value||!supported.value||!c||c.workspace.archived||c.workspace.kind!=='words'} onClick={()=>edit()}>新增词组</button></div>:null}
        </header>
        {notice.value?<p role={bad.value?'alert':'status'} class={bad.value?'contrast-error':'contrast-status'}>{notice.value}</p>:null}
        {busy.value?<p aria-live="polite">处理中…</p>:null}
        {!d&&c?<div class="contrast-cards">{c.groups.map(g=><article key={g.groupGid} class="contrast-card" data-contrast-editor-group={g.groupGid} data-group-rev={g.rev}>{summarize(g.definition)}
          <small>配置修订 {g.rev} · 工作集游标 {c.cursor}</small><button disabled={busy.value||!g.definition} onClick={()=>edit(g)}>编辑</button></article>)}
          {!c.groups.length?<p>暂无显式辨析组，点击新增并选择至少两个成员。</p>:null}</div>:null}
        {d&&definition?<div class="contrast-form">
          <div class="contrast-heading"><div><strong>{definition.title||'新词组'}</strong><p>基线修订 {d.expectedGroupRev} · 游标 {d.catalog.cursor}</p></div>
            {!locked&&d.expectedGroupRev>0?<button onClick={()=>{if(window.confirm('删除此辨析词组？旧学习快照保留，先预览再提交。')){d.deleteConfirmed();bump();report('请预览删除内容后保存。')}}}>删除词组</button>:null}</div>
          {d.action==='delete'?<div class="contrast-error">删除草稿已选择，需通过预览才能确认保存。</div>:
          <>
            <label>词组名称<input maxlength={160} disabled={locked} value={definition.title} onInput={e=>mutate(v=>{v.title=val(e)})}/></label>
            <label>目录<select disabled={locked} value={definition.directoryId||''} onChange={e=>mutate(v=>{v.directoryId=val(e)||null})}>
              <option value="">根目录</option>{d.catalog.folders.map(f=><option key={f.id} value={f.id}>{f.name}</option>)}
            </select></label>
            <div class="contrast-choice-grid">{d.catalog.labels.map(l=><label key={l.id} class="contrast-check"><input type="checkbox" disabled={locked} checked={definition.tagIds.includes(l.id)} onChange={e=>mutate(v=>toggle(v.tagIds,l.id,checked(e)))}/>{l.name}</label>)}</div>
            <article class="contrast-card"><h3>显式选择成员（已选 {definition.memberIds.length}）</h3>
              <label>搜索词面<input value={search.value} onInput={e=>{search.value=val(e)}}/></label>
              <div class="contrast-member-list">{available.filter(m=>!search.value||m.word.includes(search.value)||m.meaning.includes(search.value)).map(m=><label key={m.sourceItemId} class="contrast-check">
                <input type="checkbox" disabled={locked} checked={definition.memberIds.includes(m.sourceItemId)} onChange={e=>mutate(v=>toggle(v.memberIds,m.sourceItemId,checked(e)))}/>
                <span><strong>{m.word}</strong> · {m.meaning}</span></label>)}</div>
            </article>
            <div class="contrast-heading"><h3>人工选词题（可选）</h3><button disabled={locked||selected.length<2||definition.choices.length>=100}
              onClick={()=>mutate(v=>v.choices.push({choiceId:studyUuid(),stem:'',optionMemberIds:[],correctMemberId:'',explanation:'',confirmed:false}))}>新增选词题</button></div>
            {definition.choices.map((choice,idx)=><article class="contrast-card" key={choice.choiceId}>
              <div class="contrast-heading"><strong>选词题 {idx+1}</strong><span class="contrast-tag">{choice.confirmed?'已明确确认':'待人工确认'}</span>
                <button disabled={locked} onClick={()=>mutate(v=>{v.choices=v.choices.filter(x=>x.choiceId!==choice.choiceId)})}>移除</button></div>
              <label>例句或题干<textarea disabled={locked} maxlength={4096} value={choice.stem} onInput={e=>mutateChoice(choice.choiceId,c=>{c.stem=val(e)})}/></label>
              <div class="contrast-choice-grid">{selected.map(m=><label key={m.sourceItemId} class="contrast-check">
                <input type="checkbox" disabled={locked} checked={choice.optionMemberIds.includes(m.sourceItemId)} onChange={e=>mutateChoice(choice.choiceId,c=>toggle(c.optionMemberIds,m.sourceItemId,checked(e)))}/>{m.word}</label>)}</div>
              <label>唯一正确项<select disabled={locked} value={choice.correctMemberId} onChange={e=>mutateChoice(choice.choiceId,c=>{c.correctMemberId=val(e)})}>
                <option value="">选择正确项</option>{choice.optionMemberIds.map(id=><option key={id} value={id}>{selected.find(m=>m.sourceItemId===id)?.word||'成员已不可用'}</option>)}</select></label>
              <label>解析（可空）<textarea disabled={locked} maxlength={4096} value={choice.explanation} onInput={e=>mutateChoice(choice.choiceId,c=>{c.explanation=val(e)})}/></label>
            </article>)}
          </>}
          {d.preview?<article class="contrast-card"><h3>变更预览 · {d.preview.status==='ready'?'已通过':'待确认'}</h3>
            <p>成员 {definition.memberIds.length} · 选词题 {definition.choices.length}</p>
            {d.preview.proposed?.issues?.map((issue,i)=><p key={i} class="contrast-error">{issue.code}{issue.itemId?' · '+issue.itemId:''}</p>)}
            {d.preview.proposed?.confirmationOptions?.map(opt=><article class="contrast-history-item" key={opt.choiceId} data-confirm-choice={opt.choiceId}>
              <h4>{opt.candidate.stem}</h4><p>选项：{opt.candidate.options.map(o=>o.text).join(' / ')}</p>
              <p class="contrast-good">唯一正确：{opt.candidate.options.find(o=>o.wordId===opt.candidate.correctId)?.text}</p>
              <button disabled={locked} class="primary" onClick={()=>{if(d.confirmChoice(opt.choiceId)){report('已确认该题指纹，请重新预览。');bump()}}}>确认唯一正确答案</button>
            </article>)}
          </article>:null}
          {latest.value?<article class="contrast-card"><h3>当前服务端配置对照</h3><div class="contrast-compare">
            <div><h4>原基线</h4>{summarize(d.base)}</div><div><h4>本页草稿</h4>{summarize(definition)}</div>
            <div><h4>当前服务端</h4>{summarize(latest.value.groups.find(g=>g.groupGid===definition.groupGid)?.definition)}</div></div>
            <div class="contrast-actions"><button onClick={adopt}>采用当前版本</button><button onClick={rebase}>以当前版本为基线保留本稿</button></div></article>:null}
          <div class="contrast-actions">
            {!d.pendingBody?<button disabled={busy.value} onClick={()=>void preview()}>预览变更</button>:null}
            <button class="primary" disabled={busy.value||(!d.pendingBody&&d.preview?.status!=='ready')} onClick={()=>void save()}>{d.pendingBody?'重试固定保存请求':'确认保存'}</button>
            <button disabled={busy.value} onClick={()=>void inspectCurrent()}>读取当前版本对照</button>
            <button disabled={busy.value} onClick={exitDraft}>退出草稿</button>
          </div>
        </div>:null}
      </section>
    }
  }
})
