import { expect, it } from 'vitest'
import * as XLSX from 'xlsx'
import { readEntries, type Target } from '../features/workspace/workspace-import'
import type { Kind } from '../features/workspace/workspaces'

function target(kind:Kind): Target {
  return {
    space:{id:'w', kind, name:'背诵', icon:'', color:''},
    folders:[{workspaceId:'w',id:'f',name:'分类一'}], directory:'f',
    tags:[{workspaceId:'w',id:'t',name:'重点'}], tagIds:[],
  }
}

it('中文 CSV 解析标签和分类，保留前导零和带逗号的内容', () => {
  const csv = '词语,释义,分类,标签\n001,"甲,乙",分类一,重点'
  const result = readEntries(new TextEncoder().encode(csv).buffer, target('words'))
  expect(result.errors).toEqual([])
  expect(result.rows[0]).toMatchObject({title:'001',body:{meaning:'甲,乙'},tags:['t'],directoryId:'f'})
})

it('合并 Excel 各工作表，保留单元格内多行配对', () => {
  const book = XLSX.utils.book_new()
  for (const name of ['一','二']) XLSX.utils.book_append_sheet(book,
    XLSX.utils.aoa_to_sheet([['标题','左项','右项'],[name,'甲\n乙','1\n2']]),name)
  const result = readEntries(XLSX.write(book,{type:'array',bookType:'xlsx'}),target('pairs'))
  expect(result.errors).toEqual([])
  expect(result.rows.map(r => r.title)).toEqual(['一','二'])
  expect(result.rows[0].body.pairs).toEqual([{left:'甲',right:'1'},{left:'乙',right:'2'}])
})

it('结构笔记按路径分层，卡片校验挖空答案，问答校验标签', () => {
  for (const kind of ['outline','map'] as const) {
    const result = readEntries('标题\t节点\n测试\t总论 > 定义',target(kind))
    expect(result.rows[0].body.nodes?.[0].children?.[0].text).toBe('定义')
  }
  const cards = readEntries('标题\t正文\t答案\n甲\t____\t一\n乙\t____\t',target('cards'))
  expect(cards.rows[0].body.answers).toEqual(['一'])
  expect(cards.errors[0]).toContain('第 3 行')
  expect(readEntries('问题\t答案\t标签\n问\t答\t未知',target('qa')).errors[0]).toContain('未知')
})
