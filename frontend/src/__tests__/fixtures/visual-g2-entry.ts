import {createApp,h,ref} from 'vue'
import '../../styles.scss'
import VisualVectorPreview from '../../components/editor/VisualVectorPreview'
import {bindCurrentService,saveServerSession} from '../../shared/api/server-api'
bindCurrentService()
saveServerSession({baseUrl:location.origin,identifier:'synthetic',token:'synthetic-testing-only',expiresAt:Date.now()+300000})
const dirty=ref(false)
createApp({render:()=>h('main',[h('h1','G2 合成矢量编辑 QA'),h('button',{onClick:()=>dirty.value=!dirty.value},'切换未保存'),h(VisualVectorPreview,{questionGid:'g2-q',dirty:dirty.value})])}).mount('#app')
