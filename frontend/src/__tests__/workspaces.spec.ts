import { mount } from '@vue/test-utils'
import { expect, it } from 'vitest'
import { merge, useWorkspaces, type Snapshot } from '../workspaces'
import WorkspacePage from '../components/WorkspacePage'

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
