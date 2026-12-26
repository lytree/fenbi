import {defineComponent,ref} from 'vue'
import {loadServerSession,request} from '../../shared/api/server-api'
import {flushWebState} from '../../shared/api/web-state'
import {isEnhancedLearningPackage,transferDetail,type LearningTransferReply} from '../../features/learning/learning-transfer-ui'

export default defineComponent({
  props:{ importing:Boolean, library:Boolean, legacy:Boolean },
  setup(props){
    const input=ref<HTMLInputElement>()
    const busy=ref(false)
    async function transfer(file?:File){
      const session=loadServerSession()
      if(!session||busy.value||(!file&&props.importing&&!props.legacy))return
      busy.value=true
      try{
        // Export is a protection path and must not depend on successful ordinary writes.
        if(file||props.legacy)await flushWebState()
        const path=props.library?'/v1/library-package':'/v1/learning-package'
        if(file||props.legacy){
          const body=props.legacy?await (await import('../../features/learning/legacy-migration')).legacyPackage(session)
            :props.library?file!:await file!.text()
          if(loadServerSession()?.token!==session.token)throw new Error('登录已变化，请重新加载')
          if(!props.library&&typeof body==='string'&&isEnhancedLearningPackage(body)){
            const status=await request<{studyFeatures?:{studyTransfer?:boolean}}>(session,'/v1/sync/status')
            if(loadServerSession()?.token!==session.token)throw new Error('登录已变化，请重新加载')
            if(!status.studyFeatures?.studyTransfer)throw new Error('目标服务尚未支持扩展学习包。请保留原文件，升级后再导入，避免遗漏历史数据。')
          }
          const send=(apply:boolean)=>request<LearningTransferReply>(session,path+'?apply='+apply,{
            method:'POST',headers:{'Content-Type':props.library?'application/zip':'application/json'},body,
          })
          const preview=await send(false)
          if(!confirm(`导入到 ${session.identifier}？预计：${transferDetail(preview)} 保留已有数据。${props.library?"已有同标识题库整库跳过。":props.legacy?"旧库仍保留，下载缓存不作为学习记录导入。":""}`))return
          if(loadServerSession()?.token!==session.token)throw new Error('登录已变化，请重新加载')
          const result=await send(true)
          if(!result.committed)throw new Error('服务未确认导入')
          alert(`导入已确认：${transferDetail(result)}`)
          location.reload()
        }else{
          const response=await fetch(path,{redirect:'error',headers:{Authorization:'Bearer '+session.token}})
          if(!response.ok)throw new Error((await response.json()).error?.message||'导出失败')
          const data=await response.blob()
          const link=document.createElement('a')
          link.href=URL.createObjectURL(data)
          link.download=props.library?'qbank-library-'+Date.now()+'.zip':'qbank-learning-'+Date.now()+'.json'
          link.click()
          setTimeout(()=>URL.revokeObjectURL(link.href),60000)
        }
      }catch(error){alert(String(error))}
      finally{busy.value=false}
    }
    return ()=><span>
      <button class="ghost sm" disabled={busy.value} onClick={()=>props.importing?input.value?.click():void transfer()}>
        {props.legacy?'迁移旧数据':props.library?(props.importing?'导入题库和媒体':'导出题库和媒体'):props.importing?'导入学习备份':'导出学习备份'}
      </button>
      <input hidden type="file" accept={props.library?'.zip':'.json'} ref={input} onChange={()=>{
        const el=input.value!
        void transfer(el.files?.[0])
        el.value=''
      }}/>
    </span>
  },
})
