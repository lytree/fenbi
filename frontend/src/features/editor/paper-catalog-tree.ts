
import {setTree,type SetNode} from './suite-tree'
import type {PaperSetInfo, SetPaperInfo} from '../../types'

export interface PaperCatalogNode {
 set:PaperSetInfo
 level:number
 hasChildren:boolean
 expanded:boolean
 inheritedArchive:boolean
 path:string
 recursivePaperCount:number
 recursiveQuestionCount:number
 papers:SetPaperInfo[]
}
export interface PaperCatalogTree {rows:PaperCatalogNode[]; total:number; branches:number[]; paperTotal:number}

export function catalogPaperType(paper:SetPaperInfo) {
 const {questionCount,subjectiveCount}=paper
 if(!questionCount||subjectiveCount==null||subjectiveCount<0||subjectiveCount>questionCount)return ''
 return subjectiveCount===0?'客观题':subjectiveCount===questionCount?'主观题':'混合题型'
}

interface PaperOptions {
 filter?:(paper:SetPaperInfo)=>boolean
}

/** Read-only projection of existing suite parent IDs; no reparenting or sorting side effects. */
export function paperCatalogTree(sets:PaperSetInfo[], archived:boolean, query:string, collapsed:ReadonlySet<number>,includeNonPositive=false, options?:PaperOptions):PaperCatalogTree {
 const forest=setTree(sets.filter(s=>includeNonPositive||s.id>0),true)
 type Branch={set:PaperSetInfo;children:Branch[];inheritedArchive:boolean;path:string;recursivePaperCount:number;recursiveQuestionCount:number;papers:SetPaperInfo[]}
 function select(nodes:SetNode[], ancestorArchived=false,parentPath=''):Branch[]{
  const out:Branch[]=[]
  for(const node of nodes){
   const effectiveArchived=ancestorArchived||!!node.set.archived
   const path=parentPath?parentPath+' / '+node.set.title:node.set.title
   const children=select(node.children,effectiveArchived,path)
   if(effectiveArchived===archived)out.push({set:node.set,children,papers:options?node.set.papers??[]:[],inheritedArchive:ancestorArchived,path,recursivePaperCount:node.set.paperCount+children.reduce((n,c)=>n+c.recursivePaperCount,0),recursiveQuestionCount:node.set.questionCount+children.reduce((n,c)=>n+c.recursiveQuestionCount,0)})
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
     const papers=n.papers.filter(p=>(self||p.name.toLocaleLowerCase().includes(needle))&&(!options?.filter||options.filter(p)))
     return (self&&!options?.filter)||papers.length||children.length?[{...n,children,papers}]:[]
   })
 }
 const matched=matching(scoped)
 const rows:PaperCatalogNode[]=[],branches:number[]=[]
 let total=0,paperTotal=0
 function count(nodes:Branch[]){for(const n of nodes){total++;paperTotal+=n.papers.length;if(n.children.length||n.papers.length)branches.push(n.set.id);count(n.children)}}
 count(matched)
 function flatten(nodes:Branch[],level:number){
  for(const n of nodes){
   const hasChildren=n.children.length>0||n.papers.length>0
   const expanded=hasChildren&&(!!needle||!!options?.filter||!collapsed.has(n.set.id))
   rows.push({set:n.set,level,hasChildren,expanded,papers:expanded?n.papers:[],inheritedArchive:n.inheritedArchive,path:n.path,recursivePaperCount:n.recursivePaperCount,recursiveQuestionCount:n.recursiveQuestionCount})
   if(expanded)flatten(n.children,level+1)
  }
 }
 flatten(matched,0)
 return {rows,total,branches,paperTotal}
}
