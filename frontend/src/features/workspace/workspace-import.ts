import * as XLSX from 'xlsx'
import { workspaceIssue, type Entry, type Folder, type Kind, type Space } from './workspaces'
import type { MindMapNode } from '../../types'

export const fields: Record<Kind, Record<string, string>> = {
  words: { pinyin: '拼音', meaning: '释义', example: '例句', comparison: '辨析', note: '备注', source: '来源' },
  cards: { text: '正文（用 ____ 挖空）', answers: '答案（每行一个）', note: '解析', source: '来源' },
  outline: { text: '正文', answers: '填空答案（每行一个）', highlight: '重点', source: '来源' },
  qa: { answer: '答案', note: '解析', scoring: '评分要点' },
  pairs: { note: '补充说明' }, map: { note: '说明' },
}

export function columns(kind: Kind) {
  const labels: Record<string,string> = { title:'标题', ...fields[kind] }
  if (kind === 'pairs') Object.assign(labels, {left:'左项', right:'右项'})
  if (kind === 'map' || kind === 'outline') labels.nodes = '节点'
  return {...labels, folder:'分类', tags:'标签'}
}

export type Target = { space: Space; folders: Folder[]; tags: Folder[]; directory: string; tagIds: string[] }

function resolveName(list: Folder[], name: string) {
  const matches = list.filter(f => f.name === name)
  if (matches.length !== 1) throw Error('「' + name + '」' + (matches.length ? '有重名，请先区分' : '不存在，请先创建'))
  return matches[0].id
}

function tree(lines: string[]) {
  const roots: MindMapNode[] = []
  for (const line of lines) {
    let siblings = roots
    for (const text of line.split('>').map(s => s.trim())) {
      if (!text) throw Error('节点路径不能为空')
      let node = siblings.find(n => n.text === text)
      if (!node) siblings.push(node = {text})
      siblings = node.children ??= []
    }
  }
  return roots
}

export function readEntries(source: string | ArrayBuffer, target: Target) {
  const {space, folders, tags, directory, tagIds} = target
  const book = XLSX.read(source, {type:typeof source === 'string' ? 'string' : 'array', raw:true, codepage:65001})
  const labels = columns(space.kind)
  const keys = new Map(Object.entries(labels).map(([key,label]) => [label.split('（')[0], key]))
  if (space.kind === 'words') for (const name of ['词语','单词','词条']) keys.set(name,'title')
  if (space.kind === 'qa') keys.set('问题','title')
  if (space.kind === 'outline') keys.set('答案','answers')
  const rows: Entry[] = []
  const errors: string[] = []
  for (const sheet of book.SheetNames) {
    const cells = XLSX.utils.sheet_to_json<string[]>(book.Sheets[sheet], {header:1, raw:false, defval:''})
    const start = cells.findIndex(row => row.some(v => v.trim()))
    if (start < 0) continue
    const header = cells[start].map(v => keys.get(v.split('（')[0].trim()))
    if (!header.includes('title')) { errors.push(sheet + ' 缺少「标题」列'); continue }
    const used = header.filter(Boolean)
    if (new Set(used).size !== used.length) { errors.push(sheet + ' 有重复列'); continue }
    for (let i = start + 1; i < cells.length; i++) {
      if (!cells[i].some(v => v.trim())) continue
      try {
        const values: Record<string,string> = {}
        cells[i].forEach((value,j) => {
          if (!value.trim()) return
          const key = header[j]
          if (!key) throw Error('无法识别列「' + (cells[start][j] || j+1) + '」')
          values[key] = value.trim()
        })
        const { title, folder, tags: names, answers, left, right, nodes, ...rest } = values
        const body: Entry['body'] = rest
        if (answers) body.answers = answers.split(/\r?\n/).map(s => s.trim())
        if (space.kind === 'pairs') {
          const a = left?.split(/\r?\n/) ?? [], b = right?.split(/\r?\n/) ?? []
          if (a.length !== b.length) throw Error('左右项行数不一致')
          body.pairs = a.map((v,j) => ({left:v.trim(), right:b[j].trim()}))
        }
        if (space.kind === 'outline' || space.kind === 'map') body.nodes = tree(nodes?.split(/\r?\n/) ?? [])
        const row: Entry = {
          id:'', workspaceId:space.id, title:title ?? '', body,
          directoryId:folder ? resolveName(folders,folder) : directory,
          tags:names ? [...new Set(names.split(/[,，、;；\n]/).map(s => s.trim()).filter(Boolean).map(n => resolveName(tags,n)))] : [...tagIds],
        }
        if (!folders.some(f => f.id === row.directoryId)) throw Error('请选择分类')
        const issue = workspaceIssue(space.kind,row)
        if (issue) throw Error(issue)
        rows.push(row)
      } catch (e) { errors.push(sheet + ' 第 ' + (i+1) + ' 行 · ' + (e as Error).message) }
    }
  }
  if (!rows.length && !errors.length) errors.push('没有找到数据行，请保留表头并填写内容')
  return { rows, errors }
}
