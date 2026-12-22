
import {setTree,type SetNode} from './suite-tree'
import type {PaperSetInfo} from './types'

export interface PaperCatalogNode {
 set:PaperSetInfo
 level:number
 hasChildren:boolean
 expanded:boolean
 inheritedArchive:boolean
}
export interface PaperCatalogTree {rows:PaperCatalogNode[]; total:number; branches:number[]}

/** Read-only projection of existing suite parent IDs; no reparenting or sorting side effects. */
export function paperCatalogTree(sets:PaperSetInfo[], archived:boolean, query:string, collapsed:ReadonlySet<number>,includeNonPositive=false):PaperCatalogTree {
 const forest=setTree(sets.filter(s=>includeNonPositive||s.id>0),true)
 type Branch={set:PaperSetInfo;children:Branch[];inheritedArchive:boolean}
 function select(nodes:SetNode[], ancestorArchived=false):Branch[]{
  const out:Branch[]=[]
  for(const node of nodes){
   const effectiveArchived=ancestorArchived||!!node.set.archived
   const children=select(node.children,effectiveArchived)
   if(effectiveArchived===archived)out.push({set:node.set,children,inheritedArchive:ancestorArchived})
   else if(archived)out.push(...children)
  }
  return out
 }
 const scoped=select(forest)
 const needle=query.trim().toLocaleLowerCase()
 function matching(nodes:Branch[],parentMatch=false):Branch[]{
   return nodes.flatMap(n=>{
     const self=parentMatch||!needle||n.set.title.toLocaleLowerCase().includes(needle)
     const children=matching(n.children,self)
     return self||children.length?[{...n,children}]:[]
   })
 }
 const matched=matching(scoped)
 const rows:PaperCatalogNode[]=[],branches:number[]=[]
 let total=0
 function count(nodes:Branch[]){for(const n of nodes){total++;if(n.children.length)branches.push(n.set.id);count(n.children)}}
 count(matched)
 function flatten(nodes:Branch[],level:number){
  for(const n of nodes){
   const hasChildren=n.children.length>0
   const expanded=hasChildren&&(!!needle||!collapsed.has(n.set.id))
   rows.push({set:n.set,level,hasChildren,expanded,inheritedArchive:n.inheritedArchive})
   if(expanded)flatten(n.children,level+1)
  }
 }
 flatten(matched,0)
 return {rows,total,branches}
}
