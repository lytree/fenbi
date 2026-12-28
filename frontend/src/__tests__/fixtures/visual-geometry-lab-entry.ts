import {createApp,h,ref} from 'vue'
import '../../styles.scss'
import ModalHost from '../../components/layout/ModalHost'
import VisualGeometryLab from '../../components/editor/VisualGeometryLab'
const dirty=ref(false)
createApp({render:()=>h('main',[h('h1','本地几何 QA'),h('button',{onClick:()=>dirty.value=!dirty.value},'切换未保存'),h(VisualGeometryLab,{questionGid:'qa-q',dirty:dirty.value}),h(ModalHost)])}).mount('#app')