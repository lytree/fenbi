import { flushPromises, mount } from '@vue/test-utils'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import Sidebar from '../components/layout/Sidebar'
import * as server from '../shared/api/server-api'
import { closeModal, state, ui } from '../store'

beforeEach(() => {
  server.saveServerSession({ baseUrl: 'https://example.test', identifier: 'editor', token: crypto.randomUUID(), expiresAt: 0 })
  state.mode = 'paper'
  state.dirty = false
  state.sets = [{ id: 1, title: '父组', serverGid: 'root', editable: true, archived: false,
    source: '', papers: [], paperCount: 1, questionCount: 1, missingAnswers: 0 }]
  state.paper = {
    id: 2, name: '子组', sheets: [{ name: '编辑中的卷', serverGid: 'b', questions: [] }],
    publishBase: { gid: 'child', libraryGid: 'lib', rev: 1, papers: [{ gid: 'b', rev: 2, publication: 'locked', questions: [] }] },
  }
  vi.spyOn(server, 'serverSets').mockResolvedValue([
    { gid: 'root', title: '父组', archived: false },
    { gid: 'child', parentGid: 'root', archived: false },
    { gid: 'deep', parentGid: 'child', archived: true },
    { gid: 'other', archived: false },
  ] as server.ServerSet[])
  vi.spyOn(server, 'serverPapers').mockResolvedValue([
    ['a', 'root'], ['b', 'child'], ['c', 'deep'], ['d', 'other'], ['e', 'child'],
  ].map(([gid, setGid]) => ({
    gid, setGid, name: gid, published: gid === 'b' || gid === 'e', allowDownload: gid === 'e', rev: 2,
  } as server.ServerPaperSummary)))
  vi.spyOn(server, 'serverUpdatePaperMetadata').mockImplementation(async (_, gid) => ({ gid, rev: 3 }))
})

afterEach(() => {
  closeModal(false)
  vi.restoreAllMocks()
  server.clearServerSession()
})

async function choosePublish() {
  const wrapper = mount(Sidebar, { attachTo: document.body })
  await wrapper.get('.side-item').trigger('contextmenu')
  await flushPromises()
  const actions = [...document.querySelectorAll<HTMLButtonElement>('.action-menu button')]
  expect(actions.map(b => b.textContent)).toEqual(['批量发布全部试卷','新建子套卷','归档','删除套卷'])
  actions[0].click()
  await flushPromises()
  expect(ui.modal?.message).toContain('共 4 份')
  expect(ui.modal?.message).toContain('1 份位于归档套卷')
  return wrapper
}

it('右键发布本级和未打开的多层子套卷，跳过组外和已允许下载的卷', async () => {
  const wrapper = await choosePublish()
  closeModal(true)
  await flushPromises()
  const calls = vi.mocked(server.serverUpdatePaperMetadata).mock.calls
  expect(calls.map(c => c[1])).toEqual(['a', 'b', 'c'])
  expect(calls[1][3]).toEqual({ published: true, allowDownload: true })
  expect(state.paper!.publishBase!.papers[0]).toMatchObject({ rev: 3, publication: 'download' })
  expect(state.paper!.sheets[0].name).toBe('编辑中的卷')
  expect(ui.busy).toBe(false)
  wrapper.unmount()
})

it('取消套卷发布不修改任何试卷', async () => {
  const wrapper = await choosePublish()
  closeModal(false)
  await flushPromises()
  expect(server.serverUpdatePaperMetadata).not.toHaveBeenCalled()
  expect(ui.busy).toBe(false)
  wrapper.unmount()
})
