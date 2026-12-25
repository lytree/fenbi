import { defineComponent, ref, watch, onBeforeUnmount, type PropType } from 'vue'
import { prepareDesktopLecture, type LectureLaunch } from '../../features/annotation/lecture-launch'
import { loadAnnotationPaper } from '../../features/annotation/annotation-api'
import { annotationHref } from '../../features/annotation/annotation-route'

/** Explicit click to prepare a short-lived link; a second click keeps browser external-app user activation.
 * We never interpret loss of focus as a successful launch, and always leave Web available. */
export default defineComponent({
  name: 'DesktopLectureButton',
  props: { paperGid: {type:String,required:true}, questionGid:String, lessonStep:{type:Number,default:-1}, currentDeck:Function as PropType<(signal:AbortSignal)=>Promise<Blob>> },
  setup(p) {
    const open = ref(false), busy = ref(false), error = ref(''), launch = ref<LectureLaunch|null>(null)
    const readyDeck=ref<Blob|null>(null), deckName=ref('Fenbi 讲题')
    let controller:AbortController|undefined
    let generation = 0
    let timer: number | undefined
    function clear() {
      controller?.abort(); controller=undefined; readyDeck.value=null; generation++; open.value=false; busy.value=false; error.value=''; launch.value=null
      if (timer !== undefined) window.clearTimeout(timer)
    }
    watch(()=>[p.paperGid,p.questionGid,p.lessonStep],clear)
    onBeforeUnmount(clear)
    async function prepare() {
      if(busy.value) return
      if(timer!==undefined) window.clearTimeout(timer)
      controller?.abort(); controller=new AbortController(); const signal=controller.signal
      const id=++generation
      error.value=''; launch.value=null; open.value=true; busy.value=true
      try {
        const ppt=await import('../../features/annotation/ppt-export')
        if(!readyDeck.value){
          let generated:Blob, name:string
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
        }
        if(id!==generation||signal.aborted)return
        const value = await prepareDesktopLecture({paperGid:p.paperGid,questionGid:p.questionGid,lessonStep:p.lessonStep},readyDeck.value!,signal)
        if(id!==generation) return
        launch.value=value
        timer=window.setTimeout(()=>{if(generation===id){launch.value=null;error.value='票据已过期，请重新获取。'}},Math.max(0,value.expiresAt-Date.now()))
      } catch(e) {
        if(id===generation) error.value=e instanceof Error ? e.message : '桌面讲解暂不可用'
      } finally { if(id===generation) busy.value=false }
    }
    return ()=><span class="v4-desktop-lecture">
      <button type="button" class="v2-action" title="使用 PowerPoint/WPS 放映助手" aria-expanded={open.value}
        disabled={!p.paperGid||busy.value} onClick={()=>open.value?clear():void prepare()}>PPT 放映助手</button>
      {open.value&&<section class="v4-desktop-lecture-popup" role="dialog" aria-label="桌面讲题">
        <header><b>打开 PPT 放映助手</b><button type="button" aria-label="关闭桌面讲题选项" onClick={clear}>×</button></header>
        <p>{busy.value?'正在生成并传输 PPTX…':error.value||'Web 已生成课件。登录相同中心账号，轻量助手即可接收并调用 PowerPoint/WPS 放映。'}</p>
        {launch.value&&<a class="primary" href={launch.value.uri} onClick={()=>{error.value='已请求打开系统应用，请确认系统提示。若没有打开，可继续网页或重新获取。'}}>打开 PPT 助手 ↗</a>}
        {!busy.value&&!launch.value&&<button type="button" onClick={()=>void prepare()}>重试生成／传输</button>}
        {readyDeck.value&&<button type="button" onClick={()=>{const blob=readyDeck.value,name=deckName.value;if(blob)void import('../../features/annotation/ppt-export').then(ppt=>ppt.downloadPptBlob(blob,name))}}>直接下载 PPTX</button>}
        <a class="v2-action" href={annotationHref({paperGid:p.paperGid,questionGid:p.questionGid,step:p.lessonStep})} target="_blank" rel="noopener noreferrer">继续网页讲解 ↗</a>
      </section>}
    </span>
  },
})
