import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import * as server from '../shared/api/server-api'
import { renderStem } from '../shared/render/markdown'
import { closeModal, closeTool, loadSets, moveSheetToSet, state, ui } from '../store'
import { loadPaperIntoState } from '../features/editor/paper-store'
import QTextField from '../components/common/QTextField'
import ResourcePane from '../components/library/ResourcePane'
import VersionView from '../components/system/VersionView'
import VersionPane from '../components/system/VersionPane'

beforeEach(() => {
  server.saveServerSession({
    baseUrl: 'https://example.test', identifier: 'test', token: crypto.randomUUID(), expiresAt: 0,
  })
  state.paper = { id: 1, name: '组', sheets: [{ name: '现卷', serverGid: 'p1', questions: [] }] }
  state.sheet = 0
})
afterEach(() => {
  closeTool()
  vi.restoreAllMocks()
  localStorage.clear()
})

it('移动后打开目标组，按原卷标识定位，即使两张工作表重名', async () => {
  const sets = ['from', 'to'].map(gid => ({ gid, libraryGid: 'lib', title: gid, rev: 1 } as server.ServerSet))
  let moved = false
  const sheet = (gid: string) => ({ gid, name: '试卷', questions: [], rev: 3 } as unknown as server.ServerPaper)
  vi.spyOn(server, 'serverCatalogSnapshot').mockResolvedValue(null)
  vi.spyOn(server, 'serverSets').mockResolvedValue(sets)
  vi.spyOn(server, 'serverPapers').mockImplementation(async (_, gid) =>
    gid === 'from' ? (moved ? [] : [sheet('p1')]) : moved ? [sheet('p2'), sheet('p1')] : [sheet('p2')])
  vi.spyOn(server, 'serverPaper').mockImplementation(async (_, gid) => sheet(gid))
  const send = vi.spyOn(server, 'request').mockImplementation(async (_, path, init) => {
    if (path.endsWith('/versions')) return { versions: [] }
    moved = true
    return {}
  })
  await loadSets()
  await loadPaperIntoState(server.idOfGid('from'))
  const result = moveSheetToSet(0, server.idOfGid('to'))
  expect(ui.modal?.kind).toBe('confirm')
  closeModal(true)
  expect(await result).toBe(true)
  expect(send).toHaveBeenCalledWith(expect.anything(), '/v1/papers/p1/set', expect.objectContaining({
    method: 'PUT', body: JSON.stringify({ setGid: 'to', baseRev: 3 }),
  }))
  expect(state.paper?.name).toBe('to')
  expect(state.sheet).toBe(1)
  expect(state.paper?.sheets[state.sheet].serverGid).toBe('p1')
})

it('从图库按名称筛选，在原光标位置复用图片', async () => {
  vi.spyOn(server, 'serverFiles').mockResolvedValue(['甲', '乙'].map((name, i) => ({
    name, id: String(i), url: '/v1/files/' + i, kind: 'image', contentType: 'image/png',
    bytes: 42, sha256: '', createdAt: 0,
  })))
  const field = mount(QTextField, { props: { modelValue: '前后' } })
  field.get('textarea').element.setSelectionRange(1, 1)
  await field.get('[title="从图片资源库插入"]').trigger('click')
  expect(ui.tool).toBe('resource')
  const pane = mount(ResourcePane)
  await flushPromises()
  await pane.get('input[type=search]').setValue('乙')
  expect(pane.findAll('.res-item')).toHaveLength(1)
  await pane.get('.res-ops button').trigger('click')
  expect(field.emitted('update:modelValue')?.[0]).toEqual(['前![](/v1/files/1)后'])
  expect(ui.tool).toBeNull()
  field.unmount()
  pane.unmount()
})

it('粘贴图片只写媒体路径，切换服务器后新旧引用都能预览', async () => {
  const session = server.loadServerSession()!
  server.saveServerSession({ ...session, baseUrl: 'http://127.0.0.1:8080' })
  vi.spyOn(server, 'serverFiles').mockResolvedValue([])
  vi.spyOn(server, 'serverUploadFile').mockResolvedValue({
    name: '截图.png', id: '42', url: 'http://127.0.0.1:8080/v1/files/42', kind: 'image',
    contentType: 'image/png', bytes: 42, sha256: '', createdAt: 0,
  })
  const field = mount(QTextField, { props: { modelValue: '' } })
  const file = new File(['png'], '截图.png', { type: 'image/png' })
  await field.get('textarea').trigger('paste', {
    clipboardData: { items: [{ kind: 'file', type: file.type, getAsFile: () => file }] },
  })
  await flushPromises()
  expect(field.emitted('update:modelValue')?.[0]).toEqual(['![](/v1/files/42)'])
  field.unmount()
  server.saveServerSession(session)
  for (const base of ['', 'http://127.0.0.1:8080']) {
    expect(renderStem('![](' + base + '/v1/files/42)')).toContain('src="https://example.test/v1/files/42"')
  }
  expect(renderStem('![](https://other.test/v1/files/42)')).toContain('src="https://other.test/v1/files/42"')
})

it('图库打开时只上传一次粘贴的截图，保留文本粘贴，关闭后停止监听', async () => {
  const media = {
    name: '截图.png', id: '1', url: '/v1/files/1', kind: 'image', contentType: 'image/png',
    bytes: 42, sha256: '', createdAt: 0,
  }
  vi.spyOn(server, 'serverFiles').mockResolvedValueOnce([]).mockResolvedValue([media])
  const upload = vi.spyOn(server, 'serverUploadFile').mockResolvedValue(media)
  const pane = mount(ResourcePane, { attachTo: document.body })
  const file = new File(['png'], media.name, { type: media.contentType })
  function paste(target: EventTarget, files: File[]) {
    const event = new Event('paste', { bubbles: true, cancelable: true })
    Object.defineProperty(event, 'clipboardData', { value: { files } })
    target.dispatchEvent(event)
    return event.defaultPrevented
  }
  try {
    await flushPromises()
    const search = pane.get('input[type=search]')
    expect(paste(search.element, [])).toBe(false)
    await search.setValue('旧图')
    expect(paste(document.body, [file])).toBe(true)
    await flushPromises()
    expect(upload).toHaveBeenCalledWith(expect.anything(), file)
    expect(pane.get('.res-name').text()).toBe(media.name)
  } finally {
    pane.unmount()
  }
  expect(paste(document.body, [file])).toBe(false)
  expect(upload).toHaveBeenCalledTimes(1)
})

it('历史版本在新标签页只读取快照，不修改当前工作表', async () => {
  const version = { id: '27', title: '旧卷', savedAt: 100, reason: 'manual', questionCount: 1, paperCount: 1 }
  state.versions = [version]
  const pane = mount(VersionPane)
  expect(pane.get('a[target="_blank"]').attributes('href')).toBe('?view=version&paper=p1&version=27')
  const read = vi.spyOn(server, 'request').mockResolvedValue({
    ...version, paper: { name: '旧卷' },
    questions: [{ gid: 'q1', type: 'single', stem: '旧题干', options: ['甲', '乙'], answer: 'B', analysis: '旧解析' }],
  })
  const page = mount(VersionView, { props: { gid: 'p1', id: '27' } })
  await flushPromises()
  expect(read).toHaveBeenCalledWith(expect.anything(), '/v1/papers/p1/versions/27')
  expect(page.text()).toContain('旧题干')
  expect(page.text()).toContain('旧解析')
  expect(page.find('button, input, textarea').exists()).toBe(false)
  expect(state.paper?.sheets[0].name).toBe('现卷')
  page.unmount()
  pane.unmount()
})
