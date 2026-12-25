import { defineComponent, ref, watch, onBeforeUnmount } from 'vue'
import { prepareDesktopLecture, type LectureLaunch } from '../../features/annotation/lecture-launch'
import { annotationHref } from '../../features/annotation/annotation-route'

/** Explicit click to prepare a short-lived link; a second click keeps browser external-app user activation.
 * We never interpret loss of focus as a successful launch, and always leave Web available. */
export default defineComponent({
  name: 'DesktopLectureButton',
  props: { paperGid: {type:String,required:true}, questionGid:String, lessonStep:{type:Number,default:-1} },
  setup(p) {
    const open = ref(false), busy = ref(false), error = ref(''), launch = ref<LectureLaunch|null>(null)
    let generation = 0
    let timer: number | undefined
    function clear() {
      generation++; open.value=false; busy.value=false; error.value=''; launch.value=null
      if (timer !== undefined) window.clearTimeout(timer)
    }
    watch(()=>[p.paperGid,p.questionGid,p.lessonStep],clear)
    onBeforeUnmount(clear)
    async function prepare() {
      if(busy.value) return
      if(timer!==undefined) window.clearTimeout(timer)
      const id=++generation
      error.value=''; launch.value=null; open.value=true; busy.value=true
      try {
        const value = await prepareDesktopLecture({paperGid:p.paperGid,questionGid:p.questionGid,lessonStep:p.lessonStep})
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
        <p>{busy.value?'正在获取启动票据…':error.value||'登录相同中心账号，导出 PPTX 并调用 PowerPoint/WPS 放映。未安装助手时仍可继续网页讲解。'}</p>
        {launch.value&&<a class="primary" href={launch.value.uri} onClick={()=>{error.value='已请求打开系统应用，请确认系统提示。若没有打开，可继续网页或重新获取。'}}>打开 PPT 助手 ↗</a>}
        {!busy.value&&!launch.value&&<button type="button" onClick={()=>void prepare()}>重新获取票据</button>}
        <a class="v2-action" href={annotationHref({paperGid:p.paperGid,questionGid:p.questionGid,step:p.lessonStep})} target="_blank" rel="noopener noreferrer">继续网页讲解 ↗</a>
      </section>}
    </span>
  },
})
