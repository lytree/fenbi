import PrivateAnswerTransferPanel from './PrivateAnswerTransferPanel'
import PrivateAnswerPackagePanel from './PrivateAnswerPackagePanel'
import {defineComponent,onBeforeUnmount,ref,watch,type PropType} from 'vue'
import {loadServerSession,privateAnswerManifest,privateAnswerBlob,type PrivateAnswerManifest,type PrivateAnswerPage} from '../../shared/api/server-api'

/** Only user-triggered owner-scoped requests; images stay in memory object URLs, never public media or localStorage. */
export default defineComponent({
  name:'PrivateAnswerPagesPanel',
  props:{recordGid:{type:String,required:true},questionGid:{type:String,required:true},answerRev:{type:Number,required:true},onManifest:Function as PropType<(m:PrivateAnswerManifest|null)=>void>},
  setup(p){
    const manifest=ref<PrivateAnswerManifest|null>(null),selected=ref<PrivateAnswerPage|null>(null),url=ref(''),loading=ref(false),error=ref('')
    let generation=0,controller:AbortController|undefined
    const clear=()=>{generation++;controller?.abort();controller=undefined;if(url.value)URL.revokeObjectURL(url.value);url.value='';selected.value=null;manifest.value=null;loading.value=false;error.value='';p.onManifest?.(null)}
    onBeforeUnmount(clear)
    watch(()=>[p.recordGid,p.questionGid],clear)
    const load=async()=>{
      clear();const seq=generation,session=loadServerSession()
      if(!session){error.value='请先登录账户';return}
      const record=p.recordGid,question=p.questionGid
      loading.value=true
      try{
        const m=await privateAnswerManifest(session,record,question)
        if(seq!==generation)return
        if(loadServerSession()?.token!==session.token||loadServerSession()?.baseUrl!==session.baseUrl)throw new Error('学习空间已切换')
        if(!m||!Array.isArray(m.pages)||!Number.isFinite(m.revision)||m.pages.length>40||m.pages.some(x=>!x.pageId||!Number.isInteger(x.order))||new Set(m.pages.map(x=>x.pageId)).size!==m.pages.length)throw new Error('原稿清单无效，请刷新记录')
        if(m.pages.length&&(!(m.frozenAt>0)||!(m.frozenAnswerRev>0)||m.frozenAnswerRev>p.answerRev))throw new Error('原稿尚未与当前已交卷版本关联，请刷新记录')
        manifest.value={...m,pages:[...m.pages].sort((a,b)=>a.order-b.order)};p.onManifest?.(manifest.value)
      }catch(e){if(seq===generation)error.value=e instanceof Error?e.message:'原稿清单读取失败'}
      finally{if(seq===generation)loading.value=false}
    }
    const open=async(page:PrivateAnswerPage)=>{
      controller?.abort();if(url.value)URL.revokeObjectURL(url.value);url.value='';selected.value=page;error.value=''
      const session=loadServerSession();if(!session)return
      const seq=++generation;controller=new AbortController();loading.value=true
      try{
        const blob=await privateAnswerBlob(session,p.recordGid,p.questionGid,page,controller.signal)
        if(seq!==generation)return
        url.value=URL.createObjectURL(blob)
      }catch(e){if(seq===generation)error.value=e instanceof Error?e.message:'原稿读取失败'}
      finally{if(seq===generation)loading.value=false}
    }
    return ()=><section class="ge-confirm-panel" aria-label="私有原稿">
      <div class="ge-actions"><b>私有答卷图片</b><button class="ghost sm" disabled={loading.value} onClick={()=>void load()}>{manifest.value?'刷新原稿清单':'读取原稿清单'}</button>{manifest.value&&<button class="ghost sm" onClick={clear}>关闭原稿</button>}</div>
      {manifest.value&&<>
        <p>已接收 {manifest.value.pages.length} / {manifest.value.expectedPages} 页 · 缺页 {Array.isArray(manifest.value.missingPages)?manifest.value.missingPages.length:manifest.value.missingPages||0}</p>
        <div class="ge-actions">{manifest.value.pages.map((page,i)=><button key={page.pageId} aria-label={'查看原稿第 '+(i+1)+' 页'} aria-pressed={selected.value?.pageId===page.pageId} onClick={()=>void open(page)}>第 {i+1} 页</button>)}</div>
        {url.value&&<img class="ge-private-image" src={url.value} alt={'私有原稿第 '+(manifest.value.pages.findIndex(x=>x.pageId===selected.value?.pageId)+1)+' 页'} />}
      </>}
      <PrivateAnswerPackagePanel recordGid={p.recordGid} questionGid={p.questionGid} hasFrozenPages={!!manifest.value?.frozenAt&&!!manifest.value?.pages.length} onRestored={()=>void load()}/>
      <PrivateAnswerTransferPanel recordGid={p.recordGid} questionGid={p.questionGid} hasFrozenPages={!!manifest.value?.frozenAt&&!!manifest.value?.pages.length} onImported={()=>void load()}/>
      {loading.value&&<p role="status">正在读取私有原稿…</p>}{error.value&&<p class="ge-error" role="alert">{error.value}</p>}
    </section>
  }
})
