
import {setTree,type SetNode} from '../../suite-tree'
import type {PaperSetInfo} from '../../types'

export interface PaperCatalogNode {
 set:PaperSetInfo
 level:number
 hasChildren:boolean
 expanded:boolean
 inheritedArchive:boolean
 path:string
 recursivePaperCount:number
 recursiveQuestionCount:number
}
export interface PaperCatalogTree {rows:PaperCatalogNode[]; total:number; branches:number[]}

/** Read-only projection of existing suite parent IDs; no reparenting or sorting side effects. */
export function paperCatalogTree(sets:PaperSetInfo[], archived:boolean, query:string, collapsed:ReadonlySet<number>,includeNonPositive=false):PaperCatalogTree {
 const forest=setTree(sets.filter(s=>includeNonPositive||s.id>0),true)
 type Branch={set:PaperSetInfo;children:Branch[];inheritedArchive:boolean;path:string;recursivePaperCount:number;recursiveQuestionCount:number}
 function select(nodes:SetNode[], ancestorArchived=false,parentPath=''):Branch[]{
  const out:Branch[]=[]
  for(const node of nodes){
   const effectiveArchived=ancestorArchived||!!node.set.archived
   const path=parentPath?parentPath+' / '+node.set.title:node.set.title
   const children=select(node.children,effectiveArchived,path)
   if(effectiveArchived===archived)out.push({set:node.set,children,inheritedArchive:ancestorArchived,path,recursivePaperCount:node.set.paperCount+children.reduce((n,c)=>n+c.recursivePaperCount,0),recursiveQuestionCount:node.set.questionCount+children.reduce((n,c)=>n+c.recursiveQuestionCount,0)})
   else if(archived)out.push(...children)
  }
  return out
 }
 const scoped=select(forest)
 const needle=query.trim().toLocaleLowerCase().replace(/\s*[/／>＞]\s*/g,'/')
 function matching(nodes:Branch[],parentMatch=false):Branch[]{
   return nodes.flatMap(n=>{
     const self=parentMatch||!needle||n.set.title.toLocaleLowerCase().includes(needle)||n.path.toLocaleLowerCase().replace(/\s*\/\s*/g,'/').includes(needle)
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
   rows.push({set:n.set,level,hasChildren,expanded,inheritedArchive:n.inheritedArchive,path:n.path,recursivePaperCount:n.recursivePaperCount,recursiveQuestionCount:n.recursiveQuestionCount})
   if(expanded)flatten(n.children,level+1)
  }
 }
 flatten(matched,0)
 return {rows,total,branches}
}
