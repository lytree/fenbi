
import {describe,it,expect} from 'vitest'
import {catalogPaperType,paperCatalogTree} from '../features/editor/paper-catalog-tree'
import type {PaperSetInfo} from '../types'
const set=(id:number,title:string,parentId=0,archived=false):PaperSetInfo=>({id,title,parentId,archived,source:'',paperCount:0,questionCount:0,missingAnswers:0,editable:true,papers:[]})
describe('套卷目录树',()=>{
 it('同一目录按卷名、题型筛选，忽略归档，清空后恢复原折叠状态',()=>{
  const parent=set(1,'父组'),child=set(2,'子组',1)
  child.papers=[0,1,2,undefined].map((subjectiveCount,i)=>({id:i,name:'周练'+i,questionCount:2,missingAnswers:0,subjectiveCount}))
  expect(child.papers.map(catalogPaperType)).toEqual(['客观题','混合题型','主观题',''])
  const folded=new Set([1,2])
  const catalog=(q:string,filter?:Parameters<typeof paperCatalogTree>[5])=>paperCatalogTree([parent,child,{...child,id:3,archived:true}],false,q,folded,true,filter??{})
  expect(catalog('周练1').rows.map(r=>r.papers.map(p=>p.id))).toEqual([[],[1]])
  expect(catalog('父组',{filter:p=>catalogPaperType(p)==='主观题'}).paperTotal).toBe(1)
  expect(catalog('').rows).toHaveLength(1)
  expect(catalog('').paperTotal).toBe(4)
 })
 const sets=[set(11,'数量关系',10),set(21,'第一周',20),set(10,'五合一'),set(20,'刷题计划'),set(12,'判断推理',10),set(111,'历年真题',11),set(30,'归档组',0,true),set(31,'归档子卷',30),set(40,'独立',0),set(41,'已归档子卷',40,true),set(42,'随父归档',41)]
 it('按现有树序展开，折叠只改变可见行并保持总数',()=>{
  const r=paperCatalogTree(sets,false,'',new Set())
  expect(r.rows.map(n=>[n.set.id,n.level])).toEqual([[10,0],[11,1],[111,2],[12,1],[20,0],[21,1],[40,0]])
  expect(r.total).toBe(7)
  expect(paperCatalogTree(sets,false,'',new Set([10])).rows.map(n=>n.set.id)).toEqual([10,20,21,40])
  expect(sets.find(s=>s.id===11)?.parentId).toBe(10)
 })
 it('搜索自动展开匹配的父路径，清除恢复原折叠状态',()=>{
  const folded=new Set([10,11])
  expect(paperCatalogTree(sets,false,'历年真题',folded).rows.map(n=>n.set.id)).toEqual([10,11,111])
  expect(paperCatalogTree(sets,false,'五合一',folded).rows.map(n=>n.set.id)).toEqual([10,11,111,12])
  expect(paperCatalogTree(sets,false,'',folded).rows.map(n=>n.set.id)).toEqual([10,20,21,40])
 })
 it('归档父套卷的子树不出现在正常目录，归档列表保留原层次',()=>{
  const r=paperCatalogTree(sets,true,'',new Set())
  expect(r.rows.map(n=>[n.set.id,n.level,n.inheritedArchive])).toEqual([[30,0,false],[31,1,true],[41,0,false],[42,1,true]])
 })
})

it('完整路径匹配并递归计算直属和后代数量，不混入归档分支',()=>{
 const parent=set(1,'甲'),child=set(2,'乙',1),archived=set(3,'丙',1,true)
 parent.paperCount=1;parent.questionCount=2
 child.paperCount=2;child.questionCount=8
 archived.paperCount=6;archived.questionCount=20
 const r=paperCatalogTree([parent,child,archived],false,'甲 / 乙',new Set())
 expect(r.rows.map(n=>n.set.id)).toEqual([1,2])
 expect(r.rows[0]).toMatchObject({recursivePaperCount:3,recursiveQuestionCount:10})
 expect(r.rows[1].path).toBe('甲 / 乙')
})
