import {computed,defineComponent,h,type PropType} from 'vue'
import type {LocalMesh} from '../../features/learning/visual-local-mesh'
/** Shared bounded static preview, used for local candidates and the exact reviewed draft. */
export default defineComponent({
 name:'VisualMeshWireframe',
 props:{mesh:{type:Object as PropType<LocalMesh>,required:true},label:{type:String,default:'静态网格线框'}},
 setup(props){
  const triangles=computed(()=>{
   const m=props.mesh,p=m.vertices.map(([x,y,z])=>[x-z*.55,y-z*.35]),xs=p.map(q=>q[0]!),ys=p.map(q=>q[1]!)
   const l=Math.min(...xs),r=Math.max(...xs),t=Math.min(...ys),b=Math.max(...ys),scale=220/Math.max(r-l,b-t,1e-9)
   return m.triangles.map(f=>f.map(i=>[150+(p[i]![0]!-(l+r)/2)*scale,150-(p[i]![1]!-(t+b)/2)*scale].join(',')).join(' '))
  })
  return ()=>h('svg',{viewBox:'0 0 300 300',role:'img','aria-label':props.label},
   triangles.value.map((points,i)=>h('polygon',{key:i,points,fill:'none',stroke:'var(--text)'})))
 }
})