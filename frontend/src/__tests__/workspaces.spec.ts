import { flushPromises, mount } from '@vue/test-utils'
import { afterEach, expect, it, vi } from 'vitest'
import { merge, useWorkspaces, type Snapshot, type WorkspaceActions } from '../features/workspace/workspaces'
import WorkspacePage, { standalonePreview } from '../components/workspace/WorkspacePage'

afterEach(() => {
  vi.useRealTimers()
  localStorage.removeItem(useWorkspaces().progressKey + ':drafts')
})

// jsdom 尚未实现原生 dialog 的打开和关闭。
if (!HTMLDialogElement.prototype.showModal) {
  HTMLDialogElement.prototype.showModal = function () { this.open = true }
  HTMLDialogElement.prototype.close = function () { this.open = false }
}

it('词条在多个分类可见，但全部分类只计一次', async () => {
  const store = useWorkspaces()
  const data = fixture()
  data.folders.push({ id: 'topic', workspaceId: 'w', name: '文化传承' })
  data.items[0].body.additionalDirectoryIds = ['topic', 'topic', 'f']
  store.data.value = data
  const page = mount(WorkspacePage, { props: { store } })
  const folders = page.findAll('.ws-categories .sb-item')
  expect(folders.map(b => b.get('small').text())).toEqual(['1', '1', '1'])
  for (const folder of folders) {
    await folder.trigger('click')
    expect(page.get('.ws-list').text()).toContain('成语甲')
  }
  page.unmount()
})

async function chooseAction(label: string) {
  const menu = document.querySelectorAll<HTMLButtonElement>('.action-menu button')
  Array.from(menu).find(b => b.textContent === label)!.click()
  await flushPromises()
}

function fixture(): Snapshot {
  return {
    cursor: 1, spaces: [{ id: 'w', name: '高频词', kind: 'words', icon: '', color: '' }],
    folders: [{ id: 'f', workspaceId: 'w', name: '成语' }], tags: [], links: [],
    items: [{ id: 'i', workspaceId: 'w', directoryId: 'f', title: '成语甲', tags: [], body: { meaning: '解释甲' } }],
  }
}

it('单层工作集与分类独立显示，旧子目录平铺，切换工作集重置分类和标签', async () => {
  const store = useWorkspaces()
  const data = fixture()
  data.folders.unshift(
    { id:'leaf', workspaceId:'w', parentId:'child', name:'叶' },
    { id:'child', workspaceId:'w', parentId:'f', name:'子' },
  )
  data.items[0].directoryId = 'leaf'
  data.tags.push({ id:'tag', workspaceId:'w', name:'高频' })
  data.spaces.push({ ...data.spaces[0], id:'other', name:'其他' })
  store.data.value = data
  const page = mount(WorkspacePage, { props: { store } })
  const folders = page.findAll('.ws-categories .sb-item')
  expect(folders.map(b => b.get('span').text())).toEqual(['全部分类', '叶', '子', '成语'])
  expect(page.get('.ws-tree').text()).not.toContain('成语')
  await folders[3].trigger('click')
  expect(page.get('.ws-list').text()).not.toContain('成语甲')
  await folders[1].trigger('click')
  expect(page.get('.ws-list').text()).toContain('成语甲')
  const spaces = page.findAll('.ws-space')
  await spaces[0].trigger('click')
  expect(page.get('.ws-categories .active span').text()).toBe('叶')
  await folders[0].trigger('click')
  expect(page.get('.ws-list').text()).toContain('成语甲')
  await page.get('.ws-tag-trigger').trigger('click')
  await page.get('.ws-tag-options button').trigger('click')
  expect(page.get('.ws-list').text()).not.toContain('成语甲')
  await page.get('.ws-tag-library .accent').trigger('click')
  await folders[1].trigger('click')
  await spaces[1].trigger('click')
  expect(page.get('.ws-categories .active span').text()).toBe('全部分类')
  expect(page.get('.ws-tag-trigger').text()).toBe('标签库')
  expect(page.get('.ws-list').text()).not.toContain('成语甲')
  page.unmount()
})

it('按版本合并变更并移除删除项', () => {
  const before = fixture()
  const after = merge(before, { ...fixture(), items: [], cursor: 2, since: 1, removed: ['i'] })
  expect(after.items).toHaveLength(0)
  expect(before.items).toHaveLength(1)
})

it('分类右键删除需确认并指定转移目标，搜索框保留原生菜单', async () => {
  const store = useWorkspaces()
  const data = fixture()
  data.folders.push({id:'g',workspaceId:'w',name:'备选'})
  store.data.value = data
  store.edit = vi.fn(async () => 'f')
  const page = mount(WorkspacePage, {props:{store}})
  const input = new MouseEvent('contextmenu', {bubbles:true,cancelable:true})
  page.get('.ws-tools input').element.dispatchEvent(input)
  expect(input.defaultPrevented).toBe(false)
  await page.findAll('.ws-categories .sb-item')[1].trigger('contextmenu')
  await chooseAction('删除分类')
  expect(store.edit).not.toHaveBeenCalled()
  const dialog = page.get('dialog[aria-label="删除分类"]')
  expect(dialog.text()).toContain('备选')
  await dialog.get('.ws-danger').trigger('click')
  expect(store.edit).toHaveBeenCalledWith({action:'deleteFolder',id:'f',workspaceId:'w',directoryId:'g',confirmDelete:true})
  page.unmount()
})

it('只对筛选结果批量隐藏，学习端跳过隐藏条目', async () => {
  const store = useWorkspaces()
  const data = fixture()
  data.items[0].canDelete = true
  data.items.push({...data.items[0], id:'j', title:'成语乙'})
  store.data.value = data
  store.edit = vi.fn(async () => {
    store.data.value = {...data, items:[{...data.items[0], hidden:true}, data.items[1]]}
    return 'w'
  })
  const editor = mount(WorkspacePage, { props:{store} })
  await editor.get('.ws-tools input').setValue('成语甲')
  await editor.findAll('button').find(b => b.text().startsWith('全选筛选结果'))!.trigger('click')
  await editor.get('.ws-list .qhead').trigger('contextmenu')
  expect(Array.from(document.querySelectorAll('.action-menu button'), b => b.textContent))
    .toEqual(['编辑条目', '隐藏', '删除条目'])
  await editor.findAll('button').find(b => b.text().startsWith('批量操作'))!.trigger('click')
  await chooseAction('批量隐藏')
  expect(store.edit).toHaveBeenCalledWith(expect.objectContaining({action:'hide', ids:['i']}))
  editor.unmount()
  const learn = mount(WorkspacePage, { props:{store, learning:true} })
  await learn.get('.ws-grid button').trigger('click')
  expect(learn.text()).toContain('成语乙')
  expect(learn.text()).not.toContain('成语甲')
  learn.unmount()
})

it('编辑预览不写进度，学习端独立记录继续位置', async () => {
  const store = useWorkspaces()
  store.data.value = fixture()
  localStorage.removeItem(store.progressKey)
  const editor = mount(WorkspacePage, { props: { store } })
  await editor.get('.ws-list .qhead').trigger('click')
  expect(editor.find('.ws-edit').exists()).toBe(true)
  expect(editor.get('.ws-live .ws-android-body').text()).toContain('释义解释甲')
  expect(editor.text()).toContain('解释甲')
  expect(localStorage.getItem(store.progressKey)).toBeNull()
  editor.unmount()
  const learn = mount(WorkspacePage, { props: { store, learning: true } })
  await learn.get('.ws-grid button').trigger('click')
  await learn.get('[data-entry-id]').trigger('click')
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
  await editor.get('.ws-list .qhead').trigger('click')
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
  await page.get('[data-entry-id]').trigger('click')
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
  await again.get('[data-entry-id]').trigger('click')
  await again.get('.ws-question button').trigger('click')
  expect(again.get('.ws-choice.active').text()).toContain('二')
  expect(again.text()).not.toContain('解析乙')
  again.unmount()
  localStorage.removeItem(key)
})

it('2445 条只挂载视口附近卡片，远距离滚动保留编辑器，搜索回到顶部', async () => {
  const store = useWorkspaces()
  const data = fixture()
  data.items = Array.from({length:2445}, (_, i) => ({...data.items[0], id:'word-'+i, title:'词条'+(i+1)}))
  store.data.value = data
  const page = mount(WorkspacePage, { props:{store} })
  const list = page.get<HTMLElement>('.ws-list')
  expect(list.findAll('.qcard').length).toBeLessThan(40)
  list.element.scrollTop = 669 * 84
  await list.trigger('scroll')
  const card = list.get('[data-entry="word-669"]')
  expect(card.get('.qno').text()).toBe('670')
  await card.get('.qhead').trigger('click')
  await card.get('[aria-label="条目名称"]').setValue('正在编辑')
  list.element.scrollTop = 2435 * 84
  await list.trigger('scroll')
  expect(list.text()).toContain('词条2445')
  expect(list.findAll('.qcard').length).toBeLessThan(40)
  expect(list.get('.ws-edit').element).toBe(card.get('.ws-edit').element)
  await list.get('.ws-tools input').setValue('词条1234')
  expect(list.element.scrollTop).toBe(0)
  expect(list.text()).toContain('词条1234')
  expect(list.get<HTMLInputElement>('[aria-label="条目名称"]').element.value).toBe('正在编辑')
  page.unmount()
})

it('点击条目原地展开，收起再打开保留修改并同步预览', async () => {
  const store = useWorkspaces()
  const data = fixture()
  data.items.push({ ...data.items[0], id:'second', title:'成语乙' })
  store.data.value = data
  const page = mount(WorkspacePage, { props: { store } })
  const cards = page.findAll('.ws-list .qcard')
  expect(page.find('.ws-edit').exists()).toBe(false)
  const head = cards[1].get('.qhead')
  await head.trigger('click')
  expect(cards[0].find('.qbody').exists()).toBe(false)
  await cards[1].get('[aria-label="条目名称"]').setValue('新标题')
  expect(page.get('.ws-live').text()).toContain('新标题')
  await head.trigger('click')
  expect(page.find('.ws-edit').exists()).toBe(false)
  expect(head.text()).toContain('未保存')
  await head.trigger('click')
  expect(cards[1].get<HTMLInputElement>('[aria-label="条目名称"]').element.value).toBe('新标题')
  expect(data.items[1].title).toBe('成语乙')
  page.unmount()
})

it('改名和添加自定义题自动写入本机草稿', async () => {
  vi.useFakeTimers()
  const store = useWorkspaces()
  store.data.value = fixture()
  const key = store.progressKey + ':drafts'
  localStorage.removeItem(key)
  const page = mount(WorkspacePage, { props: { store }, attachTo: document.body })
  await page.get('.ws-list .qhead').trigger('click')
  await page.get('[aria-label="条目名称"]').setValue('  新名称  ')
  await page.get('.ws-questions .accent').trigger('click')
  const dialog = page.get('.ws-questions dialog')
  await dialog.get('textarea').setValue('选择正确选项')
  for (const input of dialog.findAll('input')) await input.setValue(input.attributes('aria-label'))
  await dialog.get('.ws-line button').trigger('click')
  await dialog.get('.accent').trigger('click')
  await vi.advanceTimersByTimeAsync(700)
  const saved = JSON.parse(localStorage.getItem(key)!).i.row
  expect(saved.title).toBe('新名称')
  expect(saved.body.customQuestions[0].answer).toBe('A')
  expect(store.data.value.items[0].title).toBe('成语甲')
  expect(store.data.value.items[0].body.customQuestions).toBeUndefined()
  page.unmount()
  localStorage.removeItem(key)
})

it('新条目发布先同步草稿版本，发布成功后清理本机副本', async () => {
  const store = useWorkspaces()
  const data = fixture()
  store.data.value = data
  data.folders.push({id:'topic', workspaceId:'w', name:'文化传承'})
  store.drafts = async () => []
  store.commit = vi.fn(async () => ({id:'draft', cursor:12}))
  store.edit = vi.fn(async () => {
    store.data.value = {...data, items:[...data.items, {...data.items[0], id:'new', title:'新条目'}]}
    return 'new'
  })
  const page = mount(WorkspacePage, {props:{store}})
  const vm = page.vm as unknown as {actions: WorkspaceActions}
  await page.get('.ws-tools .accent').trigger('click')
  await page.get('[aria-label="条目名称"]').setValue('新条目')
  await page.get('[aria-label="附加分类"] input').setValue(true)
  expect(vm.actions.count).toBe(1)
  await vm.actions.publish()
  expect(store.commit).toHaveBeenCalledWith(expect.objectContaining({action:'draft', id:expect.stringMatching(/^draft-/)}))
  expect(store.edit).toHaveBeenCalledWith(expect.objectContaining({action:'item', id:undefined, draftVersion:12, title:'新条目', body:expect.objectContaining({additionalDirectoryIds:['topic']})}))
  expect(vm.actions.count).toBe(0)
  expect(page.get('[data-entry="new"]').text()).toContain('新条目')
  page.unmount()
})

it('工作集跨分类检查，发布中断仅重试未提交的草稿', async () => {
  const store = useWorkspaces()
  const data = fixture()
  data.folders.push({id:'g', workspaceId:'w', name:'其他'})
  data.items.push({...data.items[0], id:'j', directoryId:'g', title:'成语乙'})
  store.data.value = data
  store.drafts = async () => []
  const edit = vi.fn(async (request: object) => {
    const row = request as Snapshot['items'][number]
    if (row.id === 'j' && edit.mock.calls.length === 2) throw new Error('中断')
    store.data.value = {...data, items:data.items.map(i => i.id === row.id ? row : i)}
    return row.id
  })
  store.edit = edit
  const page = mount(WorkspacePage, {props:{store}})
  const vm = page.vm as unknown as {actions: WorkspaceActions}
  await page.get('[data-entry="i"] button').trigger('click')
  await page.get('[aria-label="条目名称"]').setValue('修改甲')
  await page.get('[data-entry="j"] button').trigger('click')
  await page.get('[aria-label="条目名称"]').setValue('')
  await page.findAll('.ws-categories .sb-item')[1].trigger('click')
  await vm.actions.publish()
  expect(edit).not.toHaveBeenCalled()
  expect(page.text()).toContain('请填写标题')
  await page.get('[aria-label="条目名称"]').setValue('修改乙')
  await page.findAll('.ws-categories .sb-item')[1].trigger('click')
  await vm.actions.publish()
  expect(vm.actions.count).toBe(1)
  expect(edit.mock.calls[0][0]).toMatchObject({action:'item',id:'i',body:{text:'修改甲'}})
  await vm.actions.publish()
  expect(edit.mock.calls.map(([c]) => (c as {id:string}).id)).toEqual(['i','j','j'])
  expect(vm.actions.count).toBe(0)
  page.unmount()
})

it('标签跨搜索勾选，取消不更新草稿，无删除权限时隐藏操作', async () => {
  const store = useWorkspaces()
  const data = fixture()
  data.tags = ['甲','乙'].map(name => ({ id:name, name, workspaceId:'w' }))
  data.items[0].tags = ['甲']
  store.data.value = data
  const page = mount(WorkspacePage, { props: { store }, attachTo:document.body })
  await page.get('.ws-list .qhead').trigger('click')
  expect(page.find('footer .ws-danger').exists()).toBe(false)
  const add = page.findAll('.ws-edit button').find(b => b.text().includes('添加标签'))!
  const dialog = page.get('.ws-edit dialog')
  await add.trigger('click')
  await dialog.get('[placeholder="搜索标签"]').setValue('乙')
  await dialog.get('input[type=checkbox]').setValue(true)
  await dialog.get('button').trigger('click')
  expect(page.get('.ws-list .qhead').text()).not.toContain('标签：甲、乙')
  await add.trigger('click')
  await dialog.findAll('input[type=checkbox]')[1].setValue(true)
  await dialog.get('.accent').trigger('click')
  expect(page.get('.ws-list .qhead').text()).toContain('标签：甲、乙')
  expect(data.items[0].tags).toEqual(['甲'])
  page.unmount()
})

it('添加标签菜单可新建并勾选，应用后只更新条目草稿', async () => {
  const store = useWorkspaces()
  store.data.value = fixture()
  store.edit = vi.fn(async () => {
    store.data.value = {...store.data.value!, tags:[{id:'t', name:'重点', workspaceId:'w'}]}
    return 't'
  })
  const page = mount(WorkspacePage, { props:{store}, attachTo:document.body })
  await page.get('.ws-list .qhead').trigger('click')
  await page.findAll('.ws-edit button').find(b => b.text().includes('添加标签'))!.trigger('click')
  const dialog = page.get('dialog[aria-label="添加标签"]')
  await dialog.get('input').setValue(' 重点 ')
  await dialog.get('button').trigger('click')
  expect(store.edit).toHaveBeenCalledWith({action:'tag', workspaceId:'w', title:'重点'})
  expect((dialog.get('input[type=checkbox]').element as HTMLInputElement).checked).toBe(true)
  await dialog.get('.accent').trigger('click')
  expect(page.get('.ws-list .qhead').text()).toContain('标签：重点')
  expect(store.data.value.items[0].tags).toEqual([])
  page.unmount()
})

it('词库翻页后新窗口从当前词条开始，列表可返回编辑中的草稿', async () => {
  const store = useWorkspaces()
  const data = fixture()
  data.items.push({...data.items[0], id:'j', title:'成语乙'})
  store.data.value = data
  const page = mount(WorkspacePage, {props:{store}, attachTo:document.body})
  const replace = vi.fn()
  const popup = vi.spyOn(window,'open').mockReturnValue({sessionStorage, location:{replace}} as unknown as Window)
  try {
    await page.get('.ws-list .qhead').trigger('click')
    await page.get('[aria-label="条目名称"]').setValue('未发布甲')
    await page.get('.ws-android-nav button:last-child').trigger('click')
    expect(page.get('.ws-live h2').text()).toBe('成语乙')
    await page.get('[title="在新页面查看"]').trigger('click')
    expect(replace).toHaveBeenCalledWith(expect.stringContaining('?view=recite-preview'))
    const full = mount(standalonePreview(store.progressKey), {attachTo:document.body})
    expect(full.get('h2').text()).toBe('成语乙')
    expect(full.get('.ws-android-nav button:last-child').attributes('disabled')).toBeDefined()
    await full.get('.ws-android-nav button:nth-child(2)').trigger('click')
    await full.get('[aria-label="词条列表"] .ws-choice').trigger('click')
    expect(full.get('h2').text()).toBe('未发布甲')
    expect(page.get('.ws-live h2').text()).toBe('成语乙')
    full.unmount()
  } finally {
    popup.mockRestore()
    page.unmount()
    sessionStorage.removeItem('recite:preview')
  }
})

it('批量粘贴整批校验，确认后仅追加本机草稿', async () => {
  const store = useWorkspaces()
  store.data.value = fixture()
  const page = mount(WorkspacePage, {props:{store}, attachTo:document.body})
  await page.get('[aria-label="条目列表操作"]').trigger('click')
  await chooseAction('批量粘贴')
  const dialog = page.get('dialog.ws-import')
  const preview = dialog.findAll('button').find(b => b.text() === '预览导入')!
  await dialog.get('textarea').setValue('标题\t释义\n词甲\t一\n\t二')
  await preview.trigger('click')
  expect(dialog.get('.accent').attributes('disabled')).toBeDefined()
  await dialog.get('textarea').setValue('标题\t释义\n词甲\t一\n词乙\t二')
  await preview.trigger('click')
  await dialog.get('.accent').trigger('click')
  expect(page.get('.ws-list').text()).toContain('词乙')
  expect(store.data.value.items).toHaveLength(1)
  const drafts = JSON.parse(localStorage.getItem(store.progressKey + ':drafts')!)
  expect(Object.values(drafts)).toHaveLength(2)
  expect(Object.values(drafts)[0]).toMatchObject({fresh:true,pending:true,row:{title:'词甲'}})
  page.unmount()
})

it('学习预览支持全屏、收起和从右侧重新展开', async () => {
  const store = useWorkspaces()
  store.data.value = fixture()
  const page = mount(WorkspacePage, { props:{store} })
  await page.get('[title="全屏预览"]').trigger('click')
  expect(page.get('.ws-live').classes()).toContain('ws-full')
  await page.get('[title="收起预览"]').trigger('click')
  await page.setProps({hidePreview:true})
  expect(page.find('.ws-live').exists()).toBe(false)
  await page.get('.preview-fab').trigger('click')
  expect(page.emitted('togglePreview')).toEqual([[true],[false]])
  await page.setProps({hidePreview:false})
  expect(page.get('.ws-live').classes()).not.toContain('ws-full')
  page.unmount()
})

it('安卓预览翻页不切换编辑条目，填空按顺序揭示', async () => {
  const store = useWorkspaces()
  const data = fixture()
  data.spaces[0].kind = 'cards'
  data.items[0].body = { text:'甲____乙____', answers:['一','二'] }
  data.items.push({ ...data.items[0], id:'j', title:'第二条', body:{text:'正文乙'} })
  store.data.value = data
  const page = mount(WorkspacePage, { props:{store} })
  await page.get('.qhead').trigger('click')
  expect(page.get('.ws-live').text()).toContain('甲〔空1〕乙〔空2〕')
  await page.get('.ws-android-body > button').trigger('click')
  expect(page.get('.ws-live').text()).toContain('甲【一】乙〔空2〕')
  await page.get('.ws-android-nav button:last-child').trigger('click')
  expect(page.get('.ws-live').text()).toContain('正文乙')
  expect(page.get('.qcard.open .stem-preview').text()).toBe('成语甲')
  page.unmount()
})

it('安卓问答预览只在查看答案时展示解析和评分要点', async () => {
  const store = useWorkspaces()
  const data = fixture()
  data.spaces[0].kind = 'qa'
  data.items[0].body = {answer:'答复',note:'内容甲',scoring:'要点乙'}
  store.data.value = data
  const page = mount(WorkspacePage, { props:{store} })
  const body = page.get('.ws-android-body')
  expect(body.text()).not.toContain('答复')
  await body.get('button').trigger('click')
  expect(body.text()).toContain('答复解析内容甲评分要点要点乙')
  await body.get('button').trigger('click')
  expect(body.text()).not.toContain('要点乙')
  page.unmount()
})

it('配对预览标记错误选项并支持再练一轮', async () => {
  const store = useWorkspaces()
  const data = fixture()
  data.spaces[0].kind = 'pairs'
  data.items[0].body = {pairs:[{left:'甲',right:'一'},{left:'乙',right:'二'}]}
  store.data.value = data
  const page = mount(WorkspacePage, {props:{store}})
  const correct = () => page.get('.ws-match-prompt strong').text() === '甲' ? '一' : '二'
  await page.findAll('.ws-match').find(b => !b.text().includes(correct()))!.trigger('click')
  expect(page.get('.ws-match.miss').text()).toContain('再试一次')
  for (let i = 0; i < 2; i++) await page.findAll('.ws-match').find(b => b.text().replace('再试一次', '').includes(correct()))!.trigger('click')
  expect(page.get('.ws-match-prompt').text()).toContain('本轮完成')
  await page.get('.ws-android-body > button').trigger('click')
  expect(page.get('.ws-match-prompt').text()).toContain('1 / 2')
  page.unmount()
})

it('导图预览默认展示图形并可切回大纲', async () => {
  const store = useWorkspaces()
  const data = fixture()
  data.spaces[0].kind = 'map'
  data.items[0].body = {nodes:[{text:'根',children:[{text:'子节点'}]}]}
  store.data.value = data
  const page = mount(WorkspacePage, {props:{store},global:{stubs:{MindMapGraph:true}}})
  const preview = page.get('.ws-android-body')
  expect(preview.get('.ws-view-switch .active').text()).toBe('导图')
  await preview.get('.ws-view-switch button').trigger('click')
  expect(preview.get('.ws-view-switch .active').text()).toBe('大纲')
  expect(preview.get('.ws-branch').text()).toContain('子节点')
  page.unmount()
})

it('V2 工作集目录与双栏词条编辑保留多分类及本机草稿', async () => {
 const store=useWorkspaces();const data=fixture()
 data.folders.push({id:'topic',workspaceId:'w',name:'文化传承'})
 data.items[0].body.additionalDirectoryIds=['topic']
 store.data.value=data;store.drafts=async()=>[]
 const page=mount(WorkspacePage,{props:{store,editorV2:true,hidePreview:true},attachTo:document.body})
 await flushPromises()
 try {
   expect(page.get('.wb-catalog-table').text()).toContain('高频词')
   expect(page.find('.wb-page-head').exists()).toBe(false)
   expect(page.get('.wb-list-tools .wb-list-actions').text()).toContain('新建工作集')
   await page.get('.wb-catalog-table .wb-open').trigger('click')
   expect(page.get('.v2-ws-list').text()).toContain('成语甲')
   expect(page.get('.wb-workbar .wb-publish-actions').text()).toContain('发布当前工作集')
   expect(page.find('.v2-footer').exists()).toBe(false)
   await page.get('.v2-cat-trigger').trigger('click')
   await page.findAll('.ws-categories .sb-item')[2].trigger('click')
   expect(page.get('.v2-ws-list').text()).toContain('成语甲')
   await page.get('.ws-list .qhead').trigger('click')
   expect(page.get('.v2-ws-editor').text()).toContain('成语甲')
   await page.findAll('button').find(b=>b.text()==='修改名称')!.trigger('click')
   await page.get('[aria-label="条目名称"]').setValue('成语修改')
   await page.get('[aria-label="条目名称"]').trigger('blur')
   expect(page.get('.v2-ws-editor').text()).toContain('成语修改')
   expect(data.items[0].title).toBe('成语甲')
   expect(page.find('.ws-live').exists()).toBe(false)
 } finally {page.unmount()}
})

it('学习端筛选弹窗保留分类和标签，返回原目录和条目',async()=>{
  const store=useWorkspaces()
  const data=fixture()
  data.folders.push({id:'g',workspaceId:'w',name:'实词'})
  data.tags.push({id:'tag',workspaceId:'w',name:'重点'})
  data.items[0].tags=['tag']
  data.items.push({...data.items[0],id:'j',title:'实词乙',directoryId:'g',tags:[]})
  store.data.value=data
  const page=mount(WorkspacePage,{props:{store,learning:true}})
  await page.get('.ws-grid button').trigger('click')
  await page.get('.ws-learn-tools button').trigger('click')
  const filter=page.get('.ws-learn-filter')
  await filter.findAll('.v4-filter-row button').find(b=>b.text().includes('全部分类'))!.trigger('click')
  await page.get('input[aria-label="搜索分类"]').setValue('成语')
  expect(filter.text()).not.toContain('实词')
  await filter.findAll('.ws-learn-filter-items button').find(b=>b.text().includes('成语'))!.trigger('click')
  await filter.findAll('.v4-filter-row button').find(b=>b.text().includes('全部标签'))!.trigger('click')
  await filter.get('.ws-learn-filter-tags button').trigger('click')
  await filter.get('button.accent').trigger('click')
  expect(page.findAll('nav.ws-list [data-entry-id]')).toHaveLength(2)
  await filter.get('button.accent').trigger('click')
  expect(page.findAll('nav.ws-list [data-entry-id]').map(r=>r.attributes('data-entry-id'))).toEqual(['i'])
  await page.get('[data-entry-id="i"]').trigger('click')
  await page.findAll('.ws-home button').find(b=>b.text().startsWith('←'))!.trigger('click')
  expect(page.findAll('nav.ws-list [data-entry-id]').map(r=>r.attributes('data-entry-id'))).toEqual(['i'])
  expect(page.get('[data-entry-id="i"]').classes()).toContain('active')
  page.unmount()
})

it('V4 学习端2445条只呈现60行，跳转末页及搜索全库，筛选取消不提交',async()=>{
  const store=useWorkspaces()
  const data=fixture()
  data.folders.push({id:'last',workspaceId:'w',name:'第108组'})
  data.items=Array.from({length:2445},(_,i)=>({...data.items[0],id:'large-'+i,title:'合成词条'+String(i+1).padStart(4,'0'),directoryId:i===2444?'last':'f',body:{meaning:'释义'+i}}))
  store.data.value=data
  const page=mount(WorkspacePage,{props:{store,learning:true}})
  await page.get('.ws-grid button').trigger('click')
  expect(page.findAll('[data-entry-id]')).toHaveLength(60)
  await page.get('[aria-label="跳转到页"]').setValue('41')
  expect(page.findAll('[data-entry-id]')).toHaveLength(45)
  expect(page.text()).toContain('合成词条2445')
  await page.get('[aria-label="搜索当前工作集"]').setValue('合成词条2445')
  expect(page.findAll('[data-entry-id]')).toHaveLength(1)
  await page.get('[aria-label="搜索当前工作集"]').setValue('')
  expect(page.findAll('[data-entry-id]')).toHaveLength(60)
  await page.get('.ws-learn-tools button').trigger('click')
  const filter=page.get('.ws-learn-filter')
  await filter.findAll('.v4-filter-row button').find(b=>b.text().includes('全部分类'))!.trigger('click')
  await page.get('[aria-label="搜索分类"]').setValue('108')
  await filter.findAll('.ws-learn-filter-items button').find(b=>b.text().includes('第108组'))!.trigger('click')
  await filter.get('.v4-filter-head button').trigger('click')
  expect(page.findAll('[data-entry-id]')).toHaveLength(60)
  page.unmount()
})
