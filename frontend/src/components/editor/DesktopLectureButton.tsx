import { defineComponent, ref, watch, onBeforeUnmount, type PropType } from 'vue'
import { editorIconLabel } from './EditorActionIcon'
import { loadAnnotationPaper } from '../../features/annotation/annotation-api'
import { annotationHref } from '../../features/annotation/annotation-route'

/** Web produces the PPTX; Office opens it. The resident helper receives no document or credentials. */
export default defineComponent({
  name: 'DesktopLectureButton',
  props: { paperGid: {type:String,required:true}, questionGid:String, lessonStep:{type:Number,default:-1}, compact:Boolean, currentDeck:Function as PropType<(signal:AbortSignal)=>Promise<Blob>> },
  setup(p) {
    const open=ref(false),busy=ref(false),error=ref('')
    const readyDeck=ref<Blob|null>(null),deckName=ref('Fenbi 讲题')
    let controller:AbortController|undefined
    let generation=0
    function clear() {
      controller?.abort();controller=undefined;readyDeck.value=null;generation++;open.value=false;busy.value=false;error.value=''
    }
    watch(()=>[p.paperGid,p.questionGid,p.lessonStep],clear)
    onBeforeUnmount(clear)
    async function prepare() {
      if(busy.value)return
      controller?.abort();controller=new AbortController();const signal=controller.signal
      const id=++generation
      error.value='';open.value=true;busy.value=true
      try {
        const ppt=await import('../../features/annotation/ppt-export')
        let generated:Blob,name:string
        if(p.currentDeck){generated=await p.currentDeck(signal);name='Fenbi 当前讲解'}
        else {
          const paper=await loadAnnotationPaper(p.paperGid)
          if(signal.aborted)return
          const list=paper.questions.filter(q=>!p.questionGid||q.gid===p.questionGid)
          name=paper.name+(p.questionGid?' - 当前题':' - 题面')
          const root=document.createElement('div');root.className='awb-root';Object.assign(root.style,{position:'fixed',left:'-30000px',top:'0',width:'1000px'});document.body.append(root)
          try{generated=await ppt.buildPaperPpt(root,list,name,false,signal)}finally{root.remove()}
        }
        if(id!==generation||signal.aborted)return
        readyDeck.value=generated;deckName.value=name
      }catch(e){if(id===generation)error.value=e instanceof Error?e.message:'生成 PPTX 失败'}
      finally{if(id===generation)busy.value=false}
    }
    function download(){
      const blob=readyDeck.value,name=deckName.value,id=generation
      if(blob)void import('../../features/annotation/ppt-export').then(ppt=>{if(generation===id&&readyDeck.value===blob)ppt.downloadPptBlob(blob,name)})
    }
    return ()=><span class="v4-desktop-lecture">
      <button type="button" class={["v2-action",p.compact&&"ed-icon-only"]} title="下载课件，用 WPS 或 PowerPoint 放映" aria-label="PPT 放映助手" aria-expanded={open.value}
        disabled={!p.paperGid||busy.value} onClick={()=>open.value?clear():void prepare()}>{p.compact?editorIconLabel("external","PPT 放映助手"):"PPT 放映助手"}</button>
      {open.value&&<section class="v4-desktop-lecture-popup" role="dialog" aria-label="桌面讲题">
        <header><b>使用 WPS / PowerPoint 放映</b><button type="button" aria-label="关闭桌面讲题选项" onClick={clear}>×</button></header>
        <p>{busy.value?'正在生成 PPTX…':error.value||'下载课件，使用 WPS 或 PowerPoint 打开并开始放映；Fenbi 批注助手自动附加，不接收课件或账号。'}</p>
        {readyDeck.value&&<button class="primary" type="button" onClick={download}>下载 PPTX</button>}
        {!busy.value&&!readyDeck.value&&<button type="button" onClick={()=>void prepare()}>重试生成</button>}
        {readyDeck.value&&<a class="v2-action" href="qbank-lecture://annotate?v=1">启动批注助手 ↗</a>}
        <a class="v2-action" href={annotationHref({paperGid:p.paperGid,questionGid:p.questionGid,step:p.lessonStep})} target="_blank" rel="noopener noreferrer">继续网页讲解 ↗</a>
      </section>}
    </span>
  },
})
