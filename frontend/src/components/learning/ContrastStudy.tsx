import {registerRecoveryPending} from '../../features/learning/study-recovery'
import { defineComponent, computed, onMounted, onUnmounted, ref, shallowRef, type PropType } from 'vue'
import {
  ContrastRound, contrastApi, historySummary, planContrastBatches, type ContrastBatch, sameOriginSession, supportsContrast, type ContrastApi,
  type ContrastCatalog, type ContrastHistoryRow, type ContrastMode, type SignedGroup,type ContrastRecommendation,
} from '../../features/learning/contrast-study'
import {studyOwner} from '../../features/learning/study-space'
import './contrast-study.scss'
import FoldStudySelection from './FoldStudySelection'
import {supportsStudyExports} from '../../features/learning/study-export-client'

const retainedRounds=new Map<string,ContrastRound>()
registerRecoveryPending(owner=>{const r=retainedRounds.get(owner);return r&&(r.responses.length||r.submission)?1:0})
let guarded=false
function guard(){
  if(guarded)return
  guarded=true
  window.addEventListener('beforeunload',event=>{
    if([...retainedRounds.values()].some(r=>r.responses.length>0)){event.preventDefault();event.returnValue=''}
  })
}
const sourceName=(v:string)=>v==='legacy'?'旧词库':'背诵工作集'
const groupName=(g:SignedGroup)=>g.group.path.join(' / ')||g.group.library
const now=()=>performance.now()
const str=(v:unknown)=>typeof v==='string'?v:''

export default defineComponent({
  name:'ContrastStudy',
  props:{enabled:{type:Boolean,default:false},recommendation:{type:Object as PropType<ContrastRecommendation>}},
  setup(props){
    const owner=studyOwner()
    let disposed=false
    const identity=()=>!disposed&&owner===studyOwner()
    let api:ContrastApi|null=null
    const exportsSupported=ref(false), supported=ref(false), busy=ref(false), notice=ref(''), error=ref(false), catalog=ref<ContrastCatalog>()
    const view=ref<'catalog'|'compare'|'round'|'history'|'detail'|'fold'>('catalog')
    const foldFrom=ref<'catalog'|'compare'>('catalog')
    const split=ref<{mode:ContrastMode;groupGid:string;hash:string;rev:number;quantity?:number;batches:ContrastBatch[]}>()
    function requireSplit(group:SignedGroup,mode:ContrastMode,quantity?:number){
      const batches=planContrastBatches(group,mode,quantity)
      if(batches.length<=1)return false
      split.value={mode,groupGid:group.group.groupGid,hash:group.group.contentHash,rev:group.group.contentRev,quantity,batches}
      view.value='compare';report('词组超出单场 1 MiB 或 1000 项限制，请明确选择下列不重叠的分场范围。',true)
      return true
    }
    const chosen=ref<SignedGroup>(), round=shallowRef<ContrastRound>(), update=ref(0)
    const history=ref<ContrastHistoryRow[]>([]), detail=ref<ContrastHistoryRow>()
    const report=(message:string,isError=false)=>{if(identity()){notice.value=message;error.value=isError}}
    const stats=computed(()=>historySummary(history.value,owner))
    const tick=()=>{update.value++}
    function canUse(){return props.enabled&&supported.value&&identity()&&!!api}
    async function load(initial=false){
      if(!props.enabled){report('实词辨析暂未开放');return}
      if(busy.value||!identity())return
      busy.value=true
      try{
        const session=sameOriginSession()
        if(!session){report('请登录当前服务后学习',true);return}
        api=contrastApi(session,owner)
        const capability=await api.capabilities()
        if(!identity())return
        supported.value=supportsContrast(capability)
        exportsSupported.value=supportsStudyExports(capability)
        if(!supported.value){report('当前服务版本尚未开放实词辨析');return}
        catalog.value=await api.groups()
        if(initial&&retainedRounds.has(owner)){
          round.value=retainedRounds.get(owner);view.value='round'
          report(round.value?.submission?'有尚未确认的提交，请重试原请求。':'上次未完成的本页辨析练习')
        }else if(initial&&props.recommendation){
          const recommendation=props.recommendation
          const g=catalog.value.groups.find(x=>x.group.groupGid===recommendation.groupGid&&x.group.source===recommendation.source&&
            x.group.contentRev===recommendation.contentRev&&x.group.contentHash===recommendation.contentHash)
          if(!g||recommendation.contrastMode!=='self-assessment'){report('推荐词组的版本已变化，请重新选择。',true);return}
          chosen.value=g
          if(requireSplit(g,'self-assessment',recommendation.quantity))return
          const next=new ContrastRound(g,'self-assessment',now(),undefined,recommendation.quantity)
          chosen.value=g;retainedRounds.set(owner,next);round.value=next;guard();tick();view.value='round';report('')
        }else report(catalog.value?.groups.length?'':'当前来源尚无已配置的辨析词组')
      }catch(e){report(e instanceof Error?e.message:'辨析目录读取失败',true)}
      finally{busy.value=false}
    }
    onMounted(()=>void load(true))
    onUnmounted(()=>{disposed=true})
    async function begin(mode:ContrastMode,range?:ContrastBatch) {
      if(!canUse()||busy.value||!chosen.value||!api)return
      if(retainedRounds.has(owner)){round.value=retainedRounds.get(owner);view.value='round';return}
      const selected=chosen.value.group
      busy.value=true
      try{
        // 每次新练习重新读取当前来源/版本；删除词组时不从冻结历史重建新练习。
        const fresh=await api.groups()
        if(!identity())return
        catalog.value=fresh
        const group=fresh.groups.find(g=>g.group.groupGid===selected.groupGid&&g.group.source===selected.source)
        if(!group){view.value='catalog';chosen.value=undefined;report('当前词组已移除，可在历史中继续回看旧快照。',true);return}
        chosen.value=group
        if(mode!=='self-assessment'&&group.questions.length===0){report('此组暂无人工确认的选词题，可以先自评。',true);return}
        const plan=split.value
        if(range&&(!plan||plan.mode!==mode||plan.groupGid!==group.group.groupGid||plan.hash!==group.group.contentHash||plan.rev!==group.group.contentRev)){
          split.value=undefined;report('词组内容版本已变化，请重新选择练习范围。',true);return
        }
        if(!range&&requireSplit(group,mode))return
        const next=new ContrastRound(group,mode,now(),undefined,range?plan?.quantity:undefined,range)
        split.value=undefined
        retainedRounds.set(owner,next);round.value=next;guard();tick();view.value='round';report('')
      }catch(e){report(e instanceof Error?e.message:'无法开始辨析',true)}
      finally{busy.value=false}
    }
    function discardRound(){
      if(!round.value||busy.value||!identity())return
      if(round.value.responses.length&&!window.confirm('确定放弃本页尚未确认的练习？网络请求若曾由服务端确认，历史仍会保留。'))return
      retainedRounds.delete(owner);round.value=undefined;view.value='catalog';report('已退出本页练习')
    }
    async function showHistory(){
      if(!canUse()||busy.value||!api||round.value)return
      busy.value=true;view.value='history';report('')
      try{const result=await api.history();if(identity())history.value=result}
      catch(e){report(e instanceof Error?e.message:'历史读取失败',true)}
      finally{busy.value=false}
    }
    async function submit(){
      if(!canUse()||busy.value||!api||!round.value)return
      const current=round.value
      busy.value=true;report('')
      try{
        const pending=current.prepare(Date.now())
        tick()
        if(!pending){retainedRounds.delete(owner);round.value=undefined;view.value='catalog';report('本次仅浏览或揭示，没有可计入的学习结果。');return}
        await api.push(pending)
        if(!identity()||retainedRounds.get(owner)!==current)return
        retainedRounds.delete(owner);round.value=undefined;view.value='history'
        report('辨析场次已保存')
        window.dispatchEvent(new Event('qbank:study-changed'))
        try{const rows=await api.history();if(identity())history.value=rows}
        catch{report('场次已保存，历史暂时读取失败，请刷新。',true)}
      }catch(e){report((e instanceof Error?e.message:'服务确认失败')+'。本页保留原请求，重试不会更换场次。',true)}
      finally{busy.value=false;tick()}
    }
    function respond(kind:'reveal'|'known'|'unsure'|'skip'|'next'|'choice',wordId?:string){
      const r=round.value;if(!r||busy.value||!identity()||r.submission)return
      if(kind==='reveal')r.reveal()
      else if(kind==='known'||kind==='unsure')r.assess(kind,now())
      else if(kind==='skip')r.choose(null,now())
      else if(kind==='choice'&&wordId)r.choose(wordId,now())
      else if(kind==='next')r.next(now())
      tick()
    }
    function title(g:SignedGroup){return <div class="contrast-heading"><div><h3>{groupName(g)}</h3><small>{sourceName(g.group.source)} · 版本 {g.group.contentRev} · {g.group.members.length} 词</small></div></div>}
    function memberInfo(m:SignedGroup['group']['members'][number]){
      return <div class="contrast-definition"><strong>{m.word}</strong><p>{m.meaning}</p>{m.comparison?<p>辨析：{m.comparison}</p>:null}{m.collocation?<p>搭配：{m.collocation}</p>:null}{m.example?<p>例句：{m.example}</p>:null}</div>
    }
    function historicItem(item:ContrastHistoryRow['payload']['items'][number]){
      const s=item.snapshot
      if(item.mode==='self-assessment'){
        const m=s.reveal as SignedGroup['group']['members'][number]
        return <article class="contrast-history-item"><span class="contrast-tag">自评 · {s.value==='known'?'已掌握':'不确定'}</span>{memberInfo(m)}</article>
      }
      const options=(s.options as {wordId:string;text:string}[])
      const shown=(id:string|null)=>id===null?'未作答':options.find(o=>o.wordId===id)?.text||'快照缺失'
      return <article class="contrast-history-item"><p>{str(s.stem)}</p><div class="contrast-answer-line"><span class="contrast-good">正确：{shown(item.correctId)}</span><span class={item.selectedId===item.correctId?'contrast-good':'contrast-bad'}>我的答案：{shown(item.selectedId)}</span></div>{s.explanation?<p>{str(s.explanation)}</p>:null}</article>
    }
    return ()=>{
      void update.value
      if(!props.enabled)return <section class="contrast-page"><p>实词辨析暂未开放</p></section>
      if(!identity())return <section class="contrast-page"><p>学习账号已变化，请重新进入。</p></section>
      const r=round.value,current=r?.current,group=chosen.value
      return <section class="contrast-page">
        <header class="contrast-heading"><div><h2>实词辨析</h2><small>对照、揭示、自评与选词</small></div>
          {!r&&view.value!=='fold'?<nav class="contrast-actions"><button disabled={busy.value} onClick={()=>{view.value='catalog';void load()}}>词组</button><button disabled={busy.value||!supported.value} onClick={()=>void showHistory()}>学习历史</button></nav>:null}
        </header>
        {notice.value?<p role={error.value?'alert':'status'} class={error.value?'contrast-error':'contrast-status'}>{notice.value}</p>:null}
        {busy.value?<p aria-live="polite">处理中…</p>:null}
        {!supported.value?<button disabled={busy.value} onClick={()=>void load()}>重试</button>:null}
        {supported.value&&view.value==='catalog'&&catalog.value?<div>
          {exportsSupported.value&&catalog.value.groups.length?<button onClick={()=>{foldFrom.value='catalog';chosen.value=undefined;view.value='fold'}}>对折记忆纸</button>:null}
          <p>{sourceName(catalog.value.source)} · {catalog.value.unmappedCount?'未映射 '+catalog.value.unmappedCount+' 项':'当前可用词组'}</p>
          <div class="contrast-cards">
            {catalog.value.groups.map(g=><article class="contrast-card" key={g.group.groupGid} data-contrast-group={g.group.groupGid} data-content-rev={g.group.contentRev} data-source={g.group.source}>{title(g)}<p>{g.group.members.map(m=>m.word).join('、')}</p>
              <span class="contrast-tag">{g.questions.length?g.questions.length+' 道已确认选词题':'对照与自评'}</span>
              <button disabled={busy.value} class="primary" onClick={()=>{chosen.value=g;split.value=undefined;view.value='compare';report('')}}>查看词组</button>
            </article>)}
            {!catalog.value.groups.length?<p>暂无当前来源的辨析词组。请先在工作集配置成员，或连接包含词组的中心。</p>:null}
          </div>
        </div>:null}
        {supported.value&&view.value==='compare'&&group?<div>{title(group)}
          <div class="contrast-compare">{group.group.members.map(m=><article key={m.wordId} class="contrast-card">{memberInfo(m)}</article>)}</div>
          <p>只对照浏览不会计为学习结果。选择或自评后提交才记录。</p>
          {split.value&&split.value.groupGid===group.group.groupGid?<section aria-label="选择本次分场范围" class="contrast-card"><h4>选择本次练习范围 · {split.value.mode==="self-assessment"?"揭示自评":split.value.mode==="choice"?"选词练习":"混合练习"}</h4><p>范围序号按当前版本练习顺序，互不重叠。每次只提交一个范围。</p>{split.value.batches.map((batch,index)=><button key={batch.start} disabled={busy.value} data-contrast-batch={index+1} onClick={()=>void begin(split.value!.mode,batch)}>第 {index+1} 场 · 第 {batch.start+1}–{batch.end} 项 · 约 {Math.ceil(batch.bytes/1024)} KiB</button>)}</section>:null}
          <div class="contrast-actions"><button class="primary" disabled={busy.value} onClick={()=>void begin('self-assessment')}>揭示自评</button>
            {group.questions.length?<><button disabled={busy.value} onClick={()=>void begin('choice')}>选词练习</button><button disabled={busy.value} onClick={()=>void begin('mixed')}>混合练习</button></>:null}
            {exportsSupported.value?<button onClick={()=>{foldFrom.value='compare';view.value='fold'}}>对折记忆纸</button>:null}
            <button onClick={()=>{view.value='catalog'}}>返回</button></div>
        </div>:null}
        {supported.value&&exportsSupported.value&&view.value==='fold'&&catalog.value?<FoldStudySelection enabled groups={catalog.value.groups} initialGroup={foldFrom.value==='compare'?group?.group.groupGid:undefined} onClose={()=>{view.value=foldFrom.value}}/>:null}
        {supported.value&&view.value==='round'&&r?<div>
          {title(r.group)}<p>进度 {Math.min(r.index+1,r.tasks.length)}/{r.tasks.length} · 已记录 {r.count} 次学习</p>
          {r.submission?<div class="contrast-card"><h3>等待服务确认</h3><p>本页保留固定场次和请求，未确认时不允许修改已冻结的作答。</p>
            <button class="primary" disabled={busy.value} onClick={()=>void submit()}>重试原请求</button></div>:
          r.done?<div class="contrast-card"><h3>已完成该组</h3><p>主动完成 {r.count} 项</p></div>:
          current?.kind==='self'?<article class="contrast-card contrast-question">
            <span class="contrast-tag">自评</span><h3>{current.member.word}</h3>
            {!r.revealed?<button class="primary" onClick={()=>respond('reveal')}>揭示释义</button>:memberInfo(current.member)}
            {r.revealed&&!r.answered?<div class="contrast-actions"><button class="primary" onClick={()=>respond('known')}>已掌握</button><button onClick={()=>respond('unsure')}>不确定</button></div>:null}
            {r.answered?<p class="contrast-status">自评已记录</p>:null}
            <button onClick={()=>respond('next')}>{r.answered?'下一项':'仅浏览，下一项'}</button>
          </article>:current?.kind==='choice'?<article class="contrast-card contrast-question">
            <span class="contrast-tag">人工确认选词</span><h3>{current.choice.snapshot.stem}</h3>
            <div class="contrast-options">{current.choice.snapshot.options.map(o=><button key={o.wordId} disabled={r.answered||busy.value} onClick={()=>respond('choice',o.wordId)}>{o.text}</button>)}</div>
            {r.answered?historicItem(r.responses[r.responses.length-1]!):<button onClick={()=>respond('skip')}>跳过此题</button>}
            {r.answered?<button onClick={()=>respond('next')}>下一项</button>:null}
          </article>:null}
          <div class="contrast-actions">{!r.submission?<button class="primary" disabled={busy.value||(!r.done&&r.responses.length===0)} onClick={()=>void submit()}>{r.done?'提交本组':'结束并提交已完成项'}</button>:null}
            <button disabled={busy.value} onClick={discardRound}>退出本页练习</button></div>
        </div>:null}
        {supported.value&&view.value==='history'?<div>
          {!history.value.length?<p>暂无辨析学习历史。</p>:null}
          {stats.value.map(g=><article key={g.key.source+g.key.groupGid+g.key.contentHash} class="contrast-card" data-contrast-stats={g.key.groupGid} data-content-rev={g.key.contentRev} data-source={g.key.source} data-completed={g.completed} data-objective-answered={g.objectiveAnswered} data-objective-correct={g.objectiveCorrect}>
            <h3>{sourceName(g.key.source)} · 版本 {g.key.contentRev}</h3><p>完成 {g.completed} · 已掌握 {g.known} · 不确定 {g.unsure} · 选词 {g.objectiveAccuracy===null?'未作答':g.objectiveCorrect+'/'+g.objectiveAnswered+'（'+Math.round(g.objectiveAccuracy*100)+'%）'}</p>
            {g.directions.map(d=>{const opts=d.latest.snapshot.options as {wordId:string;text:string}[];return <p key={d.correctId+'>'+d.selectedId} data-correct-id={d.correctId} data-selected-id={d.selectedId} data-count={d.count}>
              正确 {opts.find(o=>o.wordId===d.correctId)?.text||d.correctId} → 误选 {opts.find(o=>o.wordId===d.selectedId)?.text||d.selectedId} · {d.count} 次</p>})}
          </article>)}
          <div class="contrast-history-list">{history.value.map(row=><button key={row.gid} data-contrast-session={row.gid} data-content-rev={row.payload.contentRev} data-source={row.payload.source} onClick={()=>{detail.value=row;view.value='detail'}}>
            {new Date(row.payload.finishedAt).toLocaleString()} · {sourceName(row.payload.source)} · 版本 {row.payload.contentRev} · {row.payload.items.length} 项
          </button>)}</div>
          <button disabled={busy.value} onClick={()=>void showHistory()}>刷新历史</button>
        </div>:null}
        {supported.value&&view.value==='detail'&&detail.value?<div data-contrast-detail={detail.value.gid} data-content-rev={detail.value.payload.contentRev}><h3>历史快照 · 版本 {detail.value.payload.contentRev}</h3><p>只读回看原有词义、选项和结果，不使用当前词组重新判分。</p>
          {detail.value.payload.items.map(item=><div key={item.itemId}>{historicItem(item)}</div>)}<button onClick={()=>{view.value='history'}}>返回历史</button></div>:null}
      </section>
    }
  }
})
