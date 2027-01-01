// Dedicated essay paper-page receipts, using the existing protected P2 API.
// No original bytes, preview object URLs or pending request payloads persist to browser storage.
import {computed,defineComponent,onBeforeUnmount,ref,watch,type PropType} from 'vue'
import {loadServerSession,privateAnswerManifest,privateAnswerBlob,uploadPrivatePage,deletePrivatePage,reorderPrivatePages,ServerRequestError,type PrivateAnswerManifest,type PrivateAnswerPage} from '../../shared/api/server-api'
import {askConfirm} from '../../features/editor/paper-store'
const maxPageBytes=10*1024*1024
type Upload={file:File;id:string;order:number;expectedPages:number;baseRev:number;hash?:string}
const createPageId=()=>crypto.randomUUID?.()??Array.from(crypto.getRandomValues(new Uint8Array(18)),b=>b.toString(16).padStart(2,'0')).join('')
const readBytes=(blob:Blob):Promise<ArrayBuffer>=>typeof blob.arrayBuffer==='function'?blob.arrayBuffer():new Promise((resolve,reject)=>{const r=new FileReader();r.onload=()=>resolve(r.result as ArrayBuffer);r.onerror=()=>reject(r.error);r.readAsArrayBuffer(blob)})
const digest=async(file:File)=>{try{return crypto.subtle?Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',await readBytes(file))),b=>b.toString(16).padStart(2,'0')).join(''):undefined}catch{return undefined}}
const bytesEqual=(a:Uint8Array,b:Uint8Array)=>a.length===b.length&&a.every((v,i)=>v===b[i])
export default defineComponent({
 name:'EssayDraftPagesPanel',
 props:{recordGid:{type:String,required:true},questionGid:{type:String,required:true},canReceive:Boolean,label:{type:String,default:"申论纸质原稿"},
    onPendingChange:Function as PropType<(value:boolean)=>void>},
 setup(p){
  const manifest=ref<PrivateAnswerManifest|null>(null),pending=ref<Upload|null>(null),expected=ref(1),order=ref(1),busy=ref(false),error=ref(''),notice=ref('')
  const checkedAbsent=ref(false),imageUrl=ref(''),imagePage=ref<PrivateAnswerPage|null>(null)
  const bound=loadServerSession();let alive=true,controller:AbortController|undefined
  const session=()=>{const s=loadServerSession();if(!alive||!bound||!s||s.baseUrl!==bound.baseUrl||s.token!==bound.token||s.accountId!==bound.accountId)throw Error('学习空间已切换');return bound}
  const pages=computed(()=>[...(manifest.value?.pages??[])].sort((a,b)=>a.order-b.order))
  const editable=computed(()=>!!manifest.value&&p.canReceive&&!manifest.value.frozenAt&&!pending.value&&!busy.value)
  const setPending=(u:Upload|null)=>{pending.value=u;checkedAbsent.value=false;p.onPendingChange?.(!!u)}
  const clearImage=()=>{controller?.abort();controller=undefined;if(imageUrl.value)URL.revokeObjectURL(imageUrl.value);imageUrl.value='';imagePage.value=null}
  onBeforeUnmount(()=>{alive=false;clearImage();p.onPendingChange?.(false)})
  const setManifest=(m:PrivateAnswerManifest)=>{
   if(!m||!Array.isArray(m.pages)||!Number.isSafeInteger(m.revision)||m.pages.length>40||new Set(m.pages.map(x=>x.pageId)).size!==m.pages.length)throw Error('服务端原稿清单无效')
   if(!alive)return
   clearImage();manifest.value=m;expected.value=Math.max(1,m.expectedPages||1)
   order.value=m.expectedPages===0?1:Array.isArray(m.missingPages)?m.missingPages[0]??Math.min(40,m.expectedPages+1):1
  }
  const metaMatches=(r:PrivateAnswerPage,u:Upload)=>r.pageId===u.id&&r.order===u.order&&r.contentType===u.file.type&&r.byteLength===u.file.size
   &&(!u.hash||r.sha256.toLowerCase()===u.hash)
  const verify=async(m:PrivateAnswerManifest)=>{
   const u=pending.value;if(!u)return
   const r=m.pages.find(x=>x.pageId===u.id)
   if(!r){checkedAbsent.value=true;notice.value='服务端清单未发现该页；'+(p.canReceive?'可重发同一原稿。':'已截止，不会补收。');return}
   if(!metaMatches(r,u))throw Error('原稿编号存在但回执参数不一致；请核对，不会覆盖原稿')
   if(!u.hash){const blob=await privateAnswerBlob(session(),p.recordGid,p.questionGid,r);if(!bytesEqual(new Uint8Array(await readBytes(blob)),new Uint8Array(await readBytes(u.file))))throw Error('服务端原稿内容与本地不一致')}
   setPending(null);notice.value='已核对服务器接收回执。'
  }
  const load=async()=>{const m=await privateAnswerManifest(session(),p.recordGid,p.questionGid);session();setManifest(m);await verify(m)}
  const run=async(fn:()=>Promise<void>)=>{
   if(busy.value)return;busy.value=true;error.value='';notice.value=''
   try{await fn()}catch(e){error.value=e instanceof Error?e.message:'原稿操作失败'
    if(e instanceof ServerRequestError&&[401,403,404,503].includes(e.status)){clearImage();manifest.value=null}
   }finally{busy.value=false}
  }
  const send=async()=>{
   const u=pending.value;if(!u||!p.canReceive)return
   const m=await uploadPrivatePage(session(),p.recordGid,p.questionGid,u.id,u.baseRev,u.order,u.expectedPages,u.file)
   session();const r=m.pages.find(x=>x.pageId===u.id);if(!r||!metaMatches(r,u))throw Error('上传返回未包含匹配回执，请核对服务端清单')
   setManifest(m);setPending(null);notice.value='服务器已完整收取该页。'
  }
  const chooseFile=(e:Event)=>{
   const input=e.target as HTMLInputElement,file=input.files?.[0];input.value=''
   if(!file||!editable.value||!manifest.value)return
   if(!['image/png','image/jpeg'].includes(file.type)||file.size<1||file.size>maxPageBytes){error.value='请选择实际 PNG/JPEG，单页不超过 10 MiB。';return}
   if(!Number.isInteger(expected.value)||!Number.isInteger(order.value)||order.value<1||expected.value<order.value||expected.value>40||pages.value.some(x=>x.order===order.value||x.order>expected.value)){
    error.value='页序已占用或总页数无效，请核对。';return
   }
   const u:Upload={file,id:createPageId(),order:order.value,expectedPages:expected.value,baseRev:manifest.value.revision}
   setPending(u);void run(async()=>{u.hash=await digest(file);await send()})
  }
  const discard=()=>void run(async()=>{if(!pending.value||!checkedAbsent.value)return
   if(await askConfirm('放弃未收原稿','服务端当前清单未确认该页。放弃仅清除本地等待项，不会删除服务器原稿。','放弃未收页')){setPending(null);notice.value='已放弃本地未收页。'}
  })
  const open=(r:PrivateAnswerPage)=>void run(async()=>{
   clearImage();controller=new AbortController();const blob=await privateAnswerBlob(session(),p.recordGid,p.questionGid,r,controller.signal);session()
   imagePage.value=r;imageUrl.value=URL.createObjectURL(blob)
  })
  const remove=(r:PrivateAnswerPage)=>void run(async()=>{
   const m=manifest.value;if(!m||!p.canReceive||pending.value||m.frozenAt)return
   if(!await askConfirm('删除原稿页','确认删除已接收第 '+r.order+' 页？交卷后不能再修改。','确认删除'))return
   if(!p.canReceive)return
   try{setManifest(await deletePrivatePage(session(),p.recordGid,p.questionGid,r.pageId,m.revision));notice.value='已删除该原稿页。'}
   catch(e){if(e instanceof ServerRequestError&&e.status===409)await load();throw e}
  })
  const move=(index:number,step:number)=>void run(async()=>{
   const m=manifest.value;if(!m||!p.canReceive||pending.value||m.frozenAt||index+step<0||index+step>=pages.value.length)return
   const placement=pages.value.map(x=>({pageId:x.pageId,order:x.order}));const a=placement[index],b=placement[index+step]
   const n=a.order;a.order=b.order;b.order=n
   try{setManifest(await reorderPrivatePages(session(),p.recordGid,p.questionGid,m,placement,m.expectedPages));notice.value='服务端页序已更新。'}
   catch(e){if(e instanceof ServerRequestError&&e.status===409)await load();throw e}
  })
  watch(()=>p.canReceive,(next,old)=>{if(old&&!next&&manifest.value&&!busy.value)void run(load)})
  return()=> <div class="essay-private-pages" aria-label={p.label}>
   <b>纸质原稿（私有图片）</b><button class="ghost sm" disabled={busy.value} onClick={()=>void run(load)}>{manifest.value?'刷新原稿清单':'读取原稿清单'}</button>
   {error.value?<p role="alert">{error.value}</p>:null}{notice.value?<p role="status">{notice.value}</p>:null}
   {manifest.value?<><p>有效 {pages.value.length}/{manifest.value.expectedPages} 页 · 缺页 {(Array.isArray(manifest.value.missingPages)?manifest.value.missingPages.join('、'):manifest.value.missingPages)||'无'} · 清单 v{manifest.value.revision}</p>
    {manifest.value.frozenAt>0?<p>已冻结原稿，不能编辑。</p>:null}
    {pages.value.map((r,i)=><div class="essay-page-row" key={r.pageId}><button class="ghost sm" disabled={busy.value} aria-label={'查看原稿第 '+r.order+' 页'} onClick={()=>open(r)}>第 {r.order} 页</button><small>已接收 {new Date(r.receivedAt).toLocaleTimeString()}</small>
     {editable.value?<><button class="ghost sm" disabled={i===0} aria-label={'上移原稿第 '+r.order+' 页'} onClick={()=>move(i,-1)}>上移</button><button class="ghost sm" disabled={i===pages.value.length-1} aria-label={'下移原稿第 '+r.order+' 页'} onClick={()=>move(i,1)}>下移</button><button class="ghost sm" aria-label={'删除原稿第 '+r.order+' 页'} onClick={()=>remove(r)}>删除</button></>:null}
    </div>)}
    {imageUrl.value?<div><button class="ghost sm" onClick={clearImage}>关闭原稿预览</button><img class="ge-private-image" src={imageUrl.value} alt={'私有原稿第 '+imagePage.value?.order+' 页'}/></div>:null}
    {p.canReceive&&!manifest.value.frozenAt?<><label>预计页数<input class="field" type="number" min="1" max="40" disabled={!editable.value} value={expected.value} onInput={e=>expected.value=Number((e.target as HTMLInputElement).value)}/></label>
     <label>页码<input class="field" type="number" min="1" max="40" disabled={!editable.value} value={order.value} onInput={e=>order.value=Number((e.target as HTMLInputElement).value)}/></label>
     <input aria-label="上传原稿图片" type="file" accept="image/png,image/jpeg" disabled={!editable.value} onChange={chooseFile}/>
     </>:null}
   </>:null}
   {pending.value?<div class="essay-conflict"><p>第 {pending.value.order} 页等待服务器确认，未自动计入答案。</p>
     <button class="ghost sm" disabled={busy.value} onClick={()=>void run(load)}>核对服务器回执</button>
     {p.canReceive?<button class="ghost sm" disabled={busy.value} onClick={()=>void run(send)}>重试同一原稿</button>:<p>截止后只可核对回执，不补收。</p>}
     {checkedAbsent.value?<button class="ghost sm" disabled={busy.value} onClick={discard}>放弃未收页</button>:null}
   </div>:null}
  </div>
 },
})
