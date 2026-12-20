import { mount } from '@vue/test-utils'
import { expect, it } from 'vitest'
import { merge, useWorkspaces, type Snapshot } from '../workspaces'
import WorkspacePage from '../components/WorkspacePage'

// jsdom 尚未实现原生 dialog 的打开和关闭。
if (!HTMLDialogElement.prototype.showModal) {
  HTMLDialogElement.prototype.showModal = function () { this.open = true }
  HTMLDialogElement.prototype.close = function () { this.open = false }
}

function fixture(): Snapshot {
  return {
    cursor: 1, spaces: [{ id: 'w', name: '高频词', kind: 'words', icon: '', color: '' }],
    folders: [{ id: 'f', workspaceId: 'w', name: '成语' }], tags: [], links: [],
    items: [{ id: 'i', workspaceId: 'w', directoryId: 'f', title: '成语甲', tags: [], body: { meaning: '解释甲' } }],
  }
}

it('按版本合并变更并移除删除项', () => {
  const before = fixture()
  const after = merge(before, { ...fixture(), items: [], cursor: 2, since: 1, removed: ['i'] })
  expect(after.items).toHaveLength(0)
  expect(before.items).toHaveLength(1)
})

it('编辑预览不写进度，学习端独立记录继续位置', async () => {
  const store = useWorkspaces()
  store.data.value = fixture()
  localStorage.removeItem(store.progressKey)
  const editor = mount(WorkspacePage, { props: { store } })
  await editor.get('nav:last-of-type button:last-child').trigger('click')
  await editor.get('.ws-edit button').trigger('click')
  await editor.get('.ws-study button').trigger('click')
  expect(editor.text()).toContain('解释甲')
  expect(localStorage.getItem(store.progressKey)).toBeNull()
  editor.unmount()
  const learn = mount(WorkspacePage, { props: { store, learning: true } })
  await learn.get('.ws-grid button').trigger('click')
  await learn.get('nav:last-of-type button').trigger('click')
  expect(learn.text()).not.toContain('解释甲')
  expect(JSON.parse(localStorage.getItem(store.progressKey)!).last).toBe('i')
  learn.unmount()
})

it('结构笔记在大纲和导图之间保留同一份草稿和选中节点', async () => {
  const store = useWorkspaces()
  store.drafts = async () => []
  const data = fixture()
  data.spaces[0].kind = 'map'
  data.items[0].body = { nodes: [{ text: '根', children: [{text:'子项'}] }] }
  store.data.value = data
  const editor = mount(WorkspacePage, { props: { store }, global: { stubs: { MindMapGraph: true } } })
  await editor.get('nav:last-of-type button:last-child').trigger('click')
  await editor.get('.ws-branch .ws-branch button').trigger('click')
  await editor.get('.ws-structure input').setValue('草稿')
  await editor.get('.ws-structure > div:first-child button:last-child').trigger('click')
  expect(editor.get('.ws-structure strong').text()).toContain('草稿')
  expect(data.items[0].body.nodes?.[0].children?.[0].text).toBe('子项')
  await editor.get('.ws-structure > div:first-child button:first-child').trigger('click')
  expect(editor.get('.ws-branch .active').text()).toContain('草稿')
  expect(editor.get('[role=status]').text()).toContain('尚未保存')
  editor.unmount()
})

it('自定义题按稳定 ID 保存，调序后核对前隐藏解析', async () => {
  const store = useWorkspaces()
  const data = fixture()
  const questions = ['甲','乙'].map(id => ({
    id, type: 'single' as const, stem: '题干'+id, options:['一','二'], answer:'B', explanation:'解析'+id,
  }))
  data.items[0].body.customQuestions = questions
  store.data.value = data
  const key = JSON.stringify([store.progressKey,'i','乙'])
  localStorage.removeItem(key)
  const page = mount(WorkspacePage, { props: { store, learning:true }, attachTo: document.body })
  await page.get('.ws-grid button').trigger('click')
  await page.get('nav:last-of-type button').trigger('click')
  await page.findAll('.ws-question button')[1].trigger('click')
  expect(page.text()).not.toContain('解析乙')
  await page.findAll('.ws-choice')[1].trigger('click')
  await page.get('dialog .accent').trigger('click')
  expect(page.text()).toContain('解析乙')
  expect(localStorage.getItem(key)).toBe('B')
  page.unmount()
  store.data.value = {...data, items:[{...data.items[0],body:{customQuestions:[...questions].reverse()}}]}
  const again = mount(WorkspacePage, { props: { store, learning:true }, attachTo: document.body })
  await again.get('.ws-grid button').trigger('click')
  await again.get('nav:last-of-type button').trigger('click')
  await again.get('.ws-question button').trigger('click')
  expect(again.get('.ws-choice.active').text()).toContain('二')
  expect(again.text()).not.toContain('解析乙')
  again.unmount()
  localStorage.removeItem(key)
})

it('改名和添加自定义题仅写本机草稿', async () => {
  const store = useWorkspaces()
  store.data.value = fixture()
  const key = store.progressKey + ':drafts'
  localStorage.removeItem(key)
  const page = mount(WorkspacePage, { props: { store }, attachTo: document.body })
  await page.get('nav:last-of-type button:last-child').trigger('click')
  await page.get('.ws-edit h2').trigger('dblclick')
  await page.get('.ws-rename input').setValue('  新名称  ')
  await page.get('.ws-rename').trigger('submit')
  await page.get('.ws-questions .accent').trigger('click')
  const dialog = page.get('.ws-questions dialog')
  await dialog.get('textarea').setValue('选择正确选项')
  for (const input of dialog.findAll('input')) await input.setValue(input.attributes('aria-label'))
  await dialog.get('.ws-line button').trigger('click')
  await dialog.get('.accent').trigger('click')
  await page.findAll('.ws-edit button').find(b => b.text() === '保存草稿')!.trigger('click')
  const saved = JSON.parse(localStorage.getItem(key)!).i.row
  expect(saved.title).toBe('新名称')
  expect(saved.body.customQuestions[0].answer).toBe('A')
  expect(store.data.value.items[0].title).toBe('成语甲')
  expect(store.data.value.items[0].body.customQuestions).toBeUndefined()
  page.unmount()
  localStorage.removeItem(key)
})

it('标签跨搜索勾选，取消不更新草稿，无删除权限时隐藏操作', async () => {
  const store = useWorkspaces()
  const data = fixture()
  data.tags = ['甲','乙'].map(name => ({ id:name, name, workspaceId:'w' }))
  data.items[0].tags = ['甲']
  store.data.value = data
  const page = mount(WorkspacePage, { props: { store }, attachTo:document.body })
  await page.get('nav:last-of-type button:last-child').trigger('click')
  expect(page.find('footer .ws-danger').exists()).toBe(false)
  const add = page.findAll('.ws-edit button').find(b => b.text().includes('添加标签'))!
  const dialog = page.get('.ws-edit dialog')
  await add.trigger('click')
  await dialog.get('[placeholder="搜索标签"]').setValue('乙')
  await dialog.get('input[type=checkbox]').setValue(true)
  await dialog.get('button').trigger('click')
  expect(page.get('nav:last-of-type button:last-child').text()).not.toContain('标签：甲、乙')
  await add.trigger('click')
  await dialog.findAll('input[type=checkbox]')[1].setValue(true)
  await dialog.get('.accent').trigger('click')
  expect(page.get('nav:last-of-type button:last-child').text()).toContain('标签：甲、乙')
  expect(data.items[0].tags).toEqual(['甲'])
  page.unmount()
})
