import { mount } from '@vue/test-utils'
import { beforeEach, expect, it, vi } from 'vitest'
import { api } from '../shared/api/api'
import { clientApi } from '../shared/api/client-api'
import { loadPaperIntoState } from '../features/editor/paper-store'
import IssuePane from '../components/editor/IssuePane'
import PreviewPane from '../components/editor/PreviewPane'
import { blankQuestion, collectIssues, duplicateQuestion, flushDraft, hasDraft, openSet, newPaper, listEditorDrafts, restoreEditorDraft, publish, state, ui } from '../store'
import * as server from '../shared/api/server-api'
import { loadServerPaper, loadServerSets, publishServer } from '../features/editor/server-edit'

function question(stem: string) {
  const q = blankQuestion('truefalse')
  q.stem = stem
  q.answer = 'A'
  return q
}

beforeEach(() => {
  vi.restoreAllMocks()
  localStorage.clear()
  state.paper = { id: 1, name: '模拟', sheets: [
    { name: '卷一', questions: [question('甲')] },
    { name: '卷二', questions: [question('乙')] },
  ] }
  state.sheet = 0
  state.dirty = true
  ui.busy = false
})

it('其他卷的错误也阻止发布，并可跨卷定位', async () => {
  const q = state.paper!.sheets[1].questions[0]
  q.stem = ''
  const send = vi.spyOn(api, 'publish').mockImplementation(() => { throw Error('不应发送') })
  expect(collectIssues()).toEqual([expect.objectContaining({ sheet: 1, level: 'error' })])
  expect(await publish()).toBe(false)
  expect(send).not.toHaveBeenCalled()
  const wrapper = mount(IssuePane)
  await wrapper.get('.issue.e').trigger('click')
  expect(state.sheet).toBe(1)
  expect(state.focused).toBe(q._uid)
  wrapper.unmount()
})

it('按组去重材料诊断，标明选项，排除禁用题', () => {
  const qs = state.paper!.sheets[0].questions
  qs.push(question('丙'), { ...question(''), disabled: true })
  for (const q of qs) q.material = '![图](https://example.com/a.png)'
  qs[0].options[1].text = '![图](https://example.com/b.png)'
  const issues = collectIssues()
  expect(issues).toHaveLength(2)
  expect(issues.some(i => i.message.includes('选项 B'))).toBe(true)
  expect(issues.every(i => i.level === 'warn')).toBe(true)
})

it('同材料组内题干相同不算重复，跨材料组仍提示', () => {
  const qs = state.paper!.sheets[0].questions
  qs[0].material = '材料一'
  qs.push({ ...question('甲'), material: '材料一' }, { ...question('甲'), material: '材料二' })
  const stems = collectIssues().filter(i => i.field === 'stem').map(i => i.message)
  expect(stems).toEqual(['第 3 题：题干与第 1 题完全相同，App 会把后一道当重复题去掉'])
})

it('校样过滤禁用题，同一材料跨章节时不重复题卡', () => {
  const qs = state.paper!.sheets[0].questions
  qs[0].subject = '数量关系'
  qs.push({ ...question('乙'), subject: '判断推理' }, { ...question('隐藏'), disabled: true })
  for (const q of qs) q.material = '材料'
  const wrapper = mount(PreviewPane)
  expect(wrapper.findAll('.pv-q').map(el => el.attributes('data-uid'))).toEqual(qs.slice(0, 2).map(q => String(q._uid)))
  wrapper.unmount()
})

it('草稿写入失败有显式状态，成功重试后清除', () => {
  vi.spyOn(Storage.prototype, 'setItem').mockImplementationOnce(() => { throw Error('quota') })
  flushDraft()
  expect(ui.draftFailed).toBe(true)
  flushDraft()
  expect(ui.draftFailed).toBe(false)
  expect(hasDraft()).toBe(true)
})

it('不同账号与题库组的本机草稿互不覆盖', () => {
  const login = (identifier: string) => server.saveServerSession({
    baseUrl: 'https://example.test', identifier, token: crypto.randomUUID(), expiresAt: 0,
  })
  login('a')
  flushDraft()
  state.paper = { id: 2, name: '组二', sheets: [] }
  flushDraft()
  expect(Object.keys(localStorage).filter(k => k.includes('draft.v3'))).toHaveLength(2)
  login('b')
  expect(hasDraft()).toBe(false)
})

it('复制题目不会复用原题的远端标识', () => {
  const qs = state.paper!.sheets[0].questions
  qs[0].serverGid = 'existing'
  qs[0].id = 123
  duplicateQuestion(qs[0]._uid)
  expect(qs[1].serverGid).toBeUndefined()
  expect(qs[1].id).toBeUndefined()
  flushDraft()
})

it('请求中继续编辑不改变提交快照，也不被成功响应清空', async () => {
  const q = state.paper!.sheets[0].questions[0]
  vi.spyOn(api, 'publish').mockImplementation(async (_, __, sheets) => {
    q.options[0].text = '新内容'
    expect(sheets[0].questions[0].options[0].text).not.toBe('新内容')
    return { ok: true, title: '模拟', setId: 1, questionCount: 2, replaced: true, version: null, papers: [] }
  })
  expect(await publish()).toBe(true)
  expect(state.dirty).toBe(true)
  expect(hasDraft()).toBe(true)
})

it('发布后重载期间的新输入不会被服务端响应覆盖', async () => {
  state.dirty = false
  vi.spyOn(clientApi, 'paper').mockImplementation(async () => {
    state.paper!.name = '刚才输入的组名'
    state.dirty = true
    return { id: 1, title: '旧组名', sheets: [], questionCount: 0, missingAnswers: 0 }
  })
  expect(await loadPaperIntoState(1, { canApply: () => !state.dirty })).toBe(false)
  expect(state.paper!.name).toBe('刚才输入的组名')
})

async function openServerFixture(multiple = false) {
  server.saveServerSession({ baseUrl: 'https://example.test', identifier: 'a', token: crypto.randomUUID(), expiresAt: 0 })
  const set = { gid: 'set', libraryGid: 'lib', title: '模拟', rev: 1 } as server.ServerSet
  const remote = { gid: 'sheet', name: '卷一', rev: 2, published: true, allowDownload: false, questions: [
    { gid: 'q1', rev: 1, answer: 'A', options: [] },
  ] } as unknown as server.ServerPaper
  vi.spyOn(server, 'serverLibraries').mockResolvedValue([{ gid: 'lib' } as server.ServerLibrary])
  vi.spyOn(server, 'serverCatalogSnapshot').mockResolvedValue(null)
  vi.spyOn(server, 'serverSets').mockResolvedValue([set])
  const papers = [remote]
  if (multiple) {
    remote.questions.push({ ...remote.questions[0], gid: 'q2' })
    papers.push({ ...remote, gid: 'sheet2', name: '卷二', questions: [{ ...remote.questions[0], gid: 'q3' }] })
  }
  vi.spyOn(server, 'serverPapers').mockResolvedValue(papers)
  vi.spyOn(server, 'serverPaper').mockImplementation(async (_, gid) => papers.find(p => p.gid === gid)!)
  const send = vi.spyOn(globalThis, 'fetch').mockResolvedValue(Response.json({ results: [
    { index: 0, status: 'applied' }, { index: 1, status: 'applied' }, { index: 2, status: 'applied' },
  ] }))
  await loadServerSets()
  const opened = await loadServerPaper(server.idOfGid(set.gid))
  return { send, opened, remote }
}

it('未修改时不推送，改一道题只推送所属试卷及卷内全部题目', async () => {
  const { send, opened, remote } = await openServerFixture(true)
  remote.sortOrder = 3
  remote.questions[0].position = 5
  const sheets = JSON.parse(JSON.stringify(opened.sheets))
  await publishServer('模拟', true, sheets, 0, opened.publishBase)
  expect(send).not.toHaveBeenCalled()
  sheets[0].questions[0].answer = 'B'
  await publishServer('模拟', true, sheets, 0, opened.publishBase)
  const { items } = JSON.parse(String(send.mock.calls[0][1]?.body))
  expect(items).toEqual([
    expect.objectContaining({ gid: 'sheet', baseRev: 2 }),
    expect.objectContaining({ gid: 'q1', baseRev: 1 }),
    expect.objectContaining({ gid: 'q2', baseRev: 1 }),
  ])
  expect(items[1].payload.answer).toBe('B')
  expect(items[1].payload.position).toBe(5)
})

it('版本未变时按原标识发布，改组名也不会新建一组', async () => {
  const { send, opened } = await openServerFixture()
  expect(opened.publishBase?.papers[0].publication).toBe('locked')
  const sheets = [{ name: '改名卷', serverGid: 'sheet', questions: [{ ...question('甲'), serverGid: 'q1' }] }]
  await publishServer('新组名', true, sheets, 0, opened.publishBase)
  expect(send).toHaveBeenCalledTimes(1)
  const { items } = JSON.parse(String(send.mock.calls[0][1]?.body))
  expect(items[1].payload.sortOrder).toBe(0)
  expect(items).toEqual([
    expect.objectContaining({ gid: 'set', baseRev: 1 }),
    expect.objectContaining({ gid: 'sheet', baseRev: 2 }),
    expect.objectContaining({ gid: 'q1', baseRev: 1 }),
  ])
})

it.each(['修改原题', '新增题目', '整卷移除后远端新增'])('%s 时拒绝用旧快照发布', async scenario => {
  const { send, opened, remote } = await openServerFixture()
  if (scenario === '修改原题') remote.questions[0].rev++
  else remote.questions.push({ ...remote.questions[0], gid: 'q2' })
  const sheets = scenario.startsWith('整卷') ? [] : [{ name: '卷一', serverGid: 'sheet', questions: [] }]
  await expect(publishServer('模拟', true, sheets, 0, opened.publishBase)).rejects.toThrow('发布已停止')
  expect(send).not.toHaveBeenCalled()
})

it('普通切组保存原草稿并恢复目标，保留原发布并发版本', async () => {
  server.saveServerSession({baseUrl:'https://example.test',identifier:'draft-switch',token:'test',expiresAt:0})
  const initial = state.paper!
  initial.publishBase = {gid:'a', rev:1, libraryGid:'lib', papers:[]}
  initial.sheets[0].questions[0].stem = '未发布原稿'
  vi.spyOn(clientApi, 'paper').mockImplementation(async (id) => ({
    id, title: id===1?'服务端新版':'另一组',
    publishBase:{gid:id===1?'a':'b',rev:9,libraryGid:'lib',papers:[]},
    sheets:[{name:'服务器卷',questions:[question('服务器原文')]}],
    questionCount:1,missingAnswers:0,
  }))
  expect(await openSet(2)).toBe(true)
  expect(state.dirty).toBe(false)
  expect(await openSet(1)).toBe(true)
  expect(state.paper!.sheets[0].questions[0].stem).toBe('未发布原稿')
  expect(state.paper!.publishBase?.rev).toBe(1)
  expect(state.dirty).toBe(true)
})

it('草稿写入失败时拒绝切组和新建，不误清原题', async () => {
  const old = state.paper
  const call = vi.spyOn(clientApi,'paper')
  vi.spyOn(Storage.prototype,'setItem').mockImplementation(() => {throw Error('quota')})
  expect(await openSet(2)).toBe(false)
  expect(call).not.toHaveBeenCalled()
  expect(newPaper('新建')).toBe(false)
  expect(state.paper).toBe(old)
  expect(state.dirty).toBe(true)
})
it('本机草稿列表可恢复非最新的新建套卷且不会丢失另一份', async () => {
  server.saveServerSession({baseUrl:'https://example.test',identifier:'draft-list',token:'test',expiresAt:0})
  expect(newPaper('新建甲')).toBe(true)
  state.paper!.sheets[0].questions.push(question('甲原稿'))
  flushDraft()
  expect(newPaper('新建乙')).toBe(true)
  flushDraft()
  const drafts=listEditorDrafts()
  const target=drafts.find(x=>x.name==='新建甲')!
  expect(drafts.some(x=>x.name==='新建乙')).toBe(true)
  expect(await restoreEditorDraft(target.key)).toBe(true)
  expect(state.paper!.sheets[0].questions[0].stem).toBe('甲原稿')
  expect(listEditorDrafts().some(x=>x.name==='新建乙')).toBe(true)
  server.saveServerSession({baseUrl:'https://example.test',identifier:'other',token:'test',expiresAt:0})
  expect(await restoreEditorDraft(target.key)).toBe(false)
})