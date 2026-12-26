import {defineComponent,onBeforeUnmount,ref,watch,type PropType} from 'vue'
import {loadServerSession,request,type ServerSession} from '../../shared/api/server-api'
import {validateLocalMesh,type LocalMesh} from '../../features/learning/visual-local-mesh'
import type {ConvexSolidKind} from '../../features/learning/visual-solids'
type Meta={schemaVersion:number;questionGid:string;questionRev:number;questionFingerprint:string;endpoint:string;model:string;syntheticOnly:boolean;questionContentIncluded:boolean;candidateOnly:boolean;publishAllowed:boolean}
type Preview=Meta&{solidKind:ConvexSolidKind;scale:number;authorizationToken:string;scope:string}
type Candidate={schemaVersion:number;kind:string;questionGid:string;questionRev:number;questionFingerprint:string;solidKind:ConvexSolidKind;scale:number;candidateOnly:boolean;publishAllowed:boolean;requiresHumanReview:boolean;source:string;mesh:unknown}
const names:Record<ConvexSolidKind,string>={tetrahedron:'四面体','triangular-prism':'三棱柱','square-pyramid':'四棱锥',octahedron:'八面体'}
const same=(a:ServerSession,b:ServerSession|null)=>!!b&&a.token===b.token&&a.accountId===b.accountId&&a.baseUrl===b.baseUrl
const valid=(m:Meta,gid:string)=>m.schemaVersion===1&&m.questionGid===gid&&Number.isSafeInteger(m.questionRev)&&m.questionRev>=1&&/^[a-f0-9]{64}$/.test(m.questionFingerprint)&&
 /^http:\/\/127\.0\.0\.1:\d{4,5}\/(?:v1\/)?chat\/completions$/.test(m.endpoint)&&/^[A-Za-z0-9_.:/-]{1,100}$/.test(m.model)&&
 m.syntheticOnly===true&&m.questionContentIncluded===false&&m.candidateOnly===true&&m.publishAllowed===false
export default defineComponent({
 name:'VisualModelRequest',
 props:{questionGid:{type:String,required:true},confirm:{type:Function as PropType<(title:string,message:string,ok:string)=>Promise<boolean>>,required:true},
  onCandidate:{type:Function as PropType<(mesh:LocalMesh)=>void>,required:true}},
 setup(props){
  const kind=ref<ConvexSolidKind>('tetrahedron'),scale=ref(1),busy=ref(false),status=ref('')
  let abort:AbortController|null=null
  function reset(){abort?.abort();abort=null;busy.value=false;status.value=''}
  watch(()=>props.questionGid,reset);onBeforeUnmount(reset)
  const path=()=>'/v1/editor/questions/'+encodeURIComponent(props.questionGid)+'/scene/model'
  async function generate(){
   if(busy.value)return
   const s=loadServerSession();if(!s){status.value='请先登录';return}
   const gid=props.questionGid,k=kind.value,size=scale.value,c=new AbortController();abort=c;busy.value=true;status.value='正在核对专用本地模型与题目版本…'
   const current=()=>abort===c&&!c.signal.aborted&&same(s,loadServerSession())&&props.questionGid===gid
   try{
    const meta=await request<Meta>(s,path()+'/info',{signal:c.signal})
    if(!current()||!valid(meta,gid))throw Error('本地模型或题目绑定不合法')
    const parameters={schemaVersion:1,questionRev:meta.questionRev,solidKind:k,scale:size}
    const preview=await request<Preview>(s,path()+'/preview',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(parameters),signal:c.signal})
    if(!current()||!valid(preview,gid)||preview.questionRev!==meta.questionRev||preview.questionFingerprint!==meta.questionFingerprint||
     preview.endpoint!==meta.endpoint||preview.model!==meta.model||preview.solidKind!==k||preview.scale!==size||preview.scope!=='visual-model-candidate-v1'||!/^[a-f0-9]{64}$/.test(preview.authorizationToken))throw Error('授权预览信息不匹配')
    const allowed=await props.confirm('确认生成一个本地模型候选','目标：'+preview.endpoint+'\n模型：'+preview.model+'\n发送内容：合成 '+names[k]+'、尺寸 '+size+'。不包含题面、答案、资料或账号。只允许本次请求；候选不可自动发布。','授权生成一次')
    if(!allowed||!current()){if(current())status.value='已取消，未向模型派发';return}
    status.value='已授权本次生成，正在等待候选…'
    const candidate=await request<Candidate>(s,path()+'/dispatch',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({...parameters,authorized:true,authorizationToken:preview.authorizationToken}),signal:c.signal})
    if(!current())return
    if(candidate.schemaVersion!==1||candidate.kind!=='static-mesh-candidate'||candidate.questionGid!==gid||candidate.questionRev!==meta.questionRev||
      candidate.questionFingerprint!==meta.questionFingerprint||candidate.solidKind!==k||candidate.scale!==size||candidate.candidateOnly!==true||candidate.publishAllowed!==false||candidate.requiresHumanReview!==true||candidate.source!=='local-visual-model')throw Error('候选回执不合法')
    const mesh=validateLocalMesh(candidate.mesh).mesh;if(!mesh)throw Error('候选几何不合法')
    props.onCandidate(mesh);status.value='已收到本地模型候选；请人工校正。不会自动发布。'
   }catch(e){if(current())status.value=e instanceof Error?e.message:'本地模型候选失败；不会自动重试'}
   finally{if(abort===c)busy.value=false}
  }
  return ()=> <section class="visual-model-request">
   <h3>专用本地视觉模型（QA）</h3>
   <p>仅在服务端明确开启时可用。外部模型不受支持；只发送合成参数，不使用题目内容。</p>
   <div class="vector-preview-toolbar"><label>合成体 <select aria-label="候选合成体" disabled={busy.value} value={kind.value} onChange={e=>kind.value=(e.target as HTMLSelectElement).value as ConvexSolidKind}>{Object.entries(names).map(([key,text])=><option key={key} value={key}>{text}</option>)}</select></label>
   <label>尺寸 <select aria-label="候选尺寸" disabled={busy.value} value={scale.value} onChange={e=>scale.value=Number((e.target as HTMLSelectElement).value)}>{[1,2,3].map(n=><option key={n} value={n}>{n}</option>)}</select></label>
   <button disabled={busy.value} onClick={()=>void generate()}>预检并申请候选</button></div>
   <p role="status">{status.value}</p>
  </section>
 }
})