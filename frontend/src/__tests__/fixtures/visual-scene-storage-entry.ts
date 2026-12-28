import {createApp,h,ref} from 'vue'
import '../../styles.scss'
import ModalHost from '../../components/layout/ModalHost'
import VisualSceneStorage from '../../components/editor/VisualSceneStorage'
import {bindCurrentService,saveServerSession} from '../../shared/api/server-api'
bindCurrentService()
saveServerSession({baseUrl:location.origin,identifier:'synthetic',token:'synthetic-testing-only',expiresAt:Date.now()+300000})
const dirty=ref(false)
createApp({render:()=>h('main',[h('h1','场景草稿 QA'),h('button',{onClick:()=>dirty.value=!dirty.value},'切换未保存'),h(VisualSceneStorage,{questionGid:'qa-q',dirty:dirty.value}),h(ModalHost)])}).mount('#app')