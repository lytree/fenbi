import type {Group, Question} from '../../types'
export function planMaterialLinks(qs:readonly Question[],g:Group|undefined,selected:ReadonlySet<number>){
 if(!g||!qs[g.start]||g.end>=qs.length)return {ok:false,why:'原材料已变化，请关闭后重新选择',indexes:[],add:[],remove:[]}
 const text=qs[g.start].material
 const indexes=qs.map((q,i)=>selected.has(q._uid)?i:-1).filter(i=>i>=0)
 const add=indexes.filter(i=>i<g.start||i>g.end)
 const remove=Array.from({length:g.end-g.start+1},(_,j)=>j+g.start).filter(i=>!selected.has(qs[i]._uid))
 let why=''
 if(indexes.length!==selected.size)why='选中题目已变化，请重新确认'
 else if(!text.trim())why='材料正文为空'
 else if(!indexes.length)why='请至少保留一道关联题'
 else if(indexes.some((v,i)=>i>0&&v!==indexes[i-1]+1))why='当前兼容格式要求连续题号；不会自动重排'
 else if(add.some(i=>qs[i].material.trim()))why='已属于其他材料，须先解除原关联'
 else {
   const boundaries=[indexes[0]-1,indexes[indexes.length-1]+1]
   if(boundaries.some(i=>qs[i]?.material===text&&(i<g.start||i>g.end)))why='会与内容相同的相邻材料组自动合并，请先确认原关联'
 }
 return {ok:!why,why,indexes,add,remove}
}
