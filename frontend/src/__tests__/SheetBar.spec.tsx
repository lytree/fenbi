import { flushPromises, mount } from '@vue/test-utils'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import * as server from '../shared/api/server-api'
import SheetBar from '../components/layout/SheetBar'
import { askConfirm, closeModal, state, ui } from '../store'
import ModalHost from '../components/layout/ModalHost'

beforeEach(() => {
  state.paper = {
    id: 1,
    name: '组',
    sheets: [{ name: 'A', questions: [] }, { name: 'B', questions: [] }, { name: 'C', questions: [] }],
  }
  state.sheet = 0
  state.dirty = false
})

describe('工作表发布权限', () => {
  beforeEach(() => {
    server.saveServerSession({ baseUrl: 'https://example.test', identifier: 'editor', token: crypto.randomUUID(), expiresAt: 0 })
    state.paper!.sheets[0].serverGid = 'a'
    state.paper!.sheets[1].serverGid = 'b'
    state.paper!.publishBase = { gid: 'group', libraryGid: 'library', rev: 1, papers: [
      { gid: 'a', rev: 2, publication: 'draft', questions: [] },
      { gid: 'b', rev: 5, publication: 'locked', questions: [] },
    ] }
  })
  afterEach(() => {
    closeModal(false)
    server.clearServerSession()
    vi.restoreAllMocks()
  })
  it('切换关联套卷只移动右键工作表，排除当前和归档套卷', async () => {
    const previous = state.sets
    const group = (id: number, title: string, parentId = 0, archived = false) => ({
      id, title, parentId, archived, serverGid: String(id), editable: true,
      source: '', paperCount: 0, questionCount: 0, missingAnswers: 0, papers: [],
    })
    state.sets = [group(1, '组'), group(2, '子卷', 1), group(3, '归档', 0, true)]
    const wrapper = mount(SheetBar, { attachTo: document.body })
    try {
      await wrapper.findAll('.sb-item')[1].trigger('contextmenu')
      const buttons = () => Array.from(document.querySelectorAll<HTMLButtonElement>('.sheet-menu button'))
      buttons().find(b => b.textContent === '切换关联套卷')!.click()
      await flushPromises()
      expect(buttons().map(b => b.textContent)).toEqual(['‹ 返回', '组 / 子卷'])
      buttons()[1].click()
      expect(ui.modal?.kind).toBe('confirm')
      expect(ui.modal?.message).toContain('将「B」移至「子卷」')
      closeModal(false)
      await flushPromises()
      expect(state.sheet).toBe(0)
      expect(document.querySelector('.sheet-menu')).toBeNull()
    } finally {
      wrapper.unmount()
      state.sets = previous
    }
  })
  it('右键单卷显示当前状态，保存后沿用新版本，不切换工作表或提交正文', async () => {
    const save = vi.spyOn(server, 'serverUpdatePaperMetadata').mockResolvedValue({ gid: 'b', rev: 6 })
    const wrapper = mount(SheetBar, { attachTo: document.body })
    const row = wrapper.findAll('.sb-item')[1]
    const option = (label: string) => Array.from(document.querySelectorAll<HTMLButtonElement>('.sheet-menu button'))
      .find(button => button.textContent === label)!
    expect(row.find('select.sb-publication').exists()).toBe(false)
    expect(row.get('.sb-status').text()).toBe('已发布 · 禁止下载')
    await row.trigger('contextmenu')
    expect(option('已发布 · 禁止下载')).toBeUndefined()
    expect(option('切换关联套卷')).toBeUndefined()
    option('已发布 · 允许下载').click()
    await flushPromises()
    expect(document.querySelector('.sheet-menu')).toBeNull()
    expect(row.get('.sb-status').text()).toBe('已发布 · 允许下载')
    expect(save).toHaveBeenCalledWith(expect.anything(), 'b', 5, { published: true, allowDownload: true })
    expect(state.paper!.publishBase!.papers[1]).toMatchObject({ rev: 6, publication: 'download' })
    await row.trigger('contextmenu')
    option('草稿').click()
    await flushPromises()
    expect(save).toHaveBeenLastCalledWith(expect.anything(), 'b', 6, { published: false, allowDownload: false })
    expect(state.sheet).toBe(0)
    expect(state.dirty).toBe(false)
    wrapper.unmount()
  })
  it('右键已勾选的工作表批量设置权限，新卷不提供发布操作', async () => {
    const save = vi.spyOn(server, 'serverUpdatePaperMetadata').mockResolvedValue({ gid: 'a', rev: 7 })
    const wrapper = mount(SheetBar, { attachTo: document.body })
    const rows = wrapper.findAll('.sb-item')
    await rows[2].trigger('contextmenu')
    expect(document.querySelector('.sheet-menu-label')).toBeNull()
    await rows[2].trigger('keydown', { key: 'Escape' })
    await wrapper.get('.sb-batch').trigger('click')
    await wrapper.get('.sb-batch-tools input').setValue(true)
    await rows[0].trigger('contextmenu')
    expect(document.querySelector('.sheet-menu-label')?.textContent).toContain('已选 2 张')
    const options = document.querySelectorAll<HTMLButtonElement>('.sheet-menu button[aria-pressed]')
    expect(document.querySelector('.sheet-menu')?.textContent).not.toContain('停用工作表')
    options[2].click()
    expect(save).not.toHaveBeenCalled()
    expect(ui.modal?.kind).toBe('confirm')
    closeModal(true)
    await flushPromises()
    expect(save.mock.calls.map(call => call[1])).toEqual(['a', 'b'])
    wrapper.unmount()
  })
  it('全选跳过新卷，取消不写入，部分失败保留原状态并指出卷名', async () => {
    const save = vi.spyOn(server, 'serverUpdatePaperMetadata')
      .mockRejectedValueOnce(Error('版本冲突')).mockResolvedValueOnce({ gid: 'b', rev: 6 })
    const wrapper = mount(SheetBar)
    await wrapper.get('.sb-batch').trigger('click')
    expect(wrapper.findAll('.sb-item input[type=checkbox]')).toHaveLength(2)
    await wrapper.get('.sb-batch-tools input').setValue(true)
    const select = wrapper.get('.sb-batch-tools select')
    await select.setValue('download')
    closeModal(false)
    await flushPromises()
    expect(save).not.toHaveBeenCalled()
    await select.setValue('download')
    closeModal(true)
    await flushPromises()
    expect(save).toHaveBeenCalledTimes(2)
    expect(state.paper!.publishBase!.papers.map(p => p.publication)).toEqual(['draft', 'download'])
    expect(ui.modal?.message).toContain('A：版本冲突')
    wrapper.unmount()
  })
})

describe('工作表竖排列表', () => {
  it('菜单内切换焦点后仍可操作右键选中的工作表，窗口失焦时关闭', async () => {
    const wrapper = mount(SheetBar, { attachTo: document.body })
    const choose = async (label: string) => {
      await wrapper.findAll('.sb-item')[1].trigger('contextmenu')
      await flushPromises()
      const button = Array.from(document.querySelectorAll<HTMLButtonElement>('.sheet-menu button'))
        .find(b => b.textContent === label)!
      // 浏览器按下鼠标后先转移焦点，直接 click() 会跳过这一步。
      button.focus()
      await flushPromises()
      expect(button.isConnected).toBe(true)
      button.click()
      await flushPromises()
    }
    try {
      await choose('重命名')
      expect(ui.modal).toMatchObject({ kind: 'text', value: 'B' })
      closeModal('新卷名')
      await flushPromises()
      expect(state.paper!.sheets[1].name).toBe('新卷名')
      expect(document.querySelector('.sheet-menu')).toBeNull()
      await wrapper.get('.sheet-add').trigger('click')
      closeModal('D')
      await flushPromises()
      expect(state.paper!.sheets[3].name).toBe('D')
      await choose('停用工作表')
      expect(ui.modal?.kind).toBe('confirm')
      closeModal(true)
      await flushPromises()
      expect(state.paper!.sheets.map(s => s.name)).toEqual(['A', 'C', 'D'])
      await wrapper.find('.sb-item').trigger('contextmenu')
      window.dispatchEvent(new Event('blur'))
      await flushPromises()
      expect(document.querySelector('.sheet-menu')).toBeNull()
      await choose('卷配置')
      expect(document.querySelector('.drawer')).toBeTruthy()
    } finally {
      wrapper.unmount()
    }
  })

  it('右键移动指定卷，保留当前卷并隐藏越界操作', async () => {
    const wrapper = mount(SheetBar, { attachTo: document.body })
    const button = (label: string) => Array.from(document.querySelectorAll<HTMLButtonElement>('.sheet-menu button'))
      .find(b => b.textContent === label)!
    await wrapper.findAll('.sb-item')[1].trigger('contextmenu')
    button('向上移动').click()
    await flushPromises()
    expect(state.paper!.sheets.map(s => s.name)).toEqual(['B', 'A', 'C'])
    expect(state.sheet).toBe(1)
    expect(state.dirty).toBe(true)
    expect(document.querySelector('.sheet-menu')).toBeNull()
    await wrapper.find('.sb-item').trigger('contextmenu')
    expect(button('向上移动')).toBeUndefined()
    expect(button('新建工作表')).toBeUndefined()
    button('移到底部').click()
    await flushPromises()
    expect(state.paper!.sheets.map(s => s.name)).toEqual(['A', 'C', 'B'])
    await wrapper.findAll('.sb-item')[2].trigger('contextmenu')
    expect(button('向下移动')).toBeUndefined()
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))
    await flushPromises()
    expect(document.querySelector('.sheet-menu')).toBeNull()
    wrapper.unmount()
  })

  it('竖排成一条列表，带拖动把手和新建入口', () => {
    const wrapper = mount(SheetBar, { attachTo: document.body })
    const items = wrapper.findAll('.sb-item')
    expect(items).toHaveLength(3)
    expect(items[0].find('.sb-grip').exists()).toBe(true)
    expect(items[0].text()).toContain('A')
    expect(wrapper.find('.sheet-add').exists()).toBe(true)
    wrapper.unmount()
  })

  it('拖把手把第一张卷拖到最后：数组换位，选中的卷跟着走', async () => {
    const wrapper = mount(SheetBar, { attachTo: document.body })
    const items = wrapper.findAll('.sb-item')

    await items[0].find('.sb-grip').trigger('dragstart')
    await items[2].trigger('dragover')
    await items[2].trigger('drop')

    expect(state.paper!.sheets.map((s) => s.name)).toEqual(['B', 'C', 'A'])
    expect(state.sheet).toBe(2)
    expect(state.dirty).toBe(true)
    wrapper.unmount()
  })

  it('落在另一张卷的上半边：插到它前面', async () => {
    const wrapper = mount(SheetBar, { attachTo: document.body })
    state.sheet = 0
    const items = wrapper.findAll('.sb-item')

    // jsdom 拿不到真实布局，这里按「上边 100，高 40」造一个矩形，
    // 再把 clientY 打到上半边（105 < 100 + 20）
    const rect = { top: 100, height: 40, left: 0, width: 100, bottom: 140, right: 100, x: 0, y: 100 } as DOMRect
    const spy = vi.spyOn(Element.prototype, 'getBoundingClientRect').mockReturnValue(rect)

    await items[2].find('.sb-grip').trigger('dragstart')
    items[0].element.dispatchEvent(new MouseEvent('dragover', { bubbles: true, clientY: 105 }))
    items[0].element.dispatchEvent(new MouseEvent('drop', { bubbles: true, clientY: 105 }))

    expect(state.paper!.sheets.map((s) => s.name)).toEqual(['C', 'A', 'B'])
    spy.mockRestore()
    wrapper.unmount()
  })

  it('卷配置抽屉传送到 body：不会被困在编辑区里', async () => {
    const wrapper = mount(SheetBar, { attachTo: document.body })
    await wrapper.find('.sheet-config').trigger('click')
    await flushPromises()

    expect(wrapper.find('.drawer').exists()).toBe(false)
    expect(document.body.querySelector('.drawer')).toBeTruthy()
    wrapper.unmount()
  })

  it('卷配置在打开时接管键盘焦点，循环Tab，Escape关闭并返回触发按钮', async () => {
    const wrapper = mount(SheetBar, { attachTo: document.body })
    try {
      const trigger = wrapper.get<HTMLButtonElement>('.sheet-config')
      trigger.element.focus()
      await trigger.trigger('click')
      await flushPromises()
      const drawer = document.body.querySelector<HTMLElement>('.drawer')!
      expect(drawer.getAttribute('aria-modal')).toBe('true')
      expect(drawer.contains(document.activeElement)).toBe(true)
      const close = drawer.querySelector<HTMLButtonElement>('.drawer-head button')!
      const done = drawer.querySelector<HTMLButtonElement>('.drawer-foot button')!
      expect(document.activeElement).toBe(close)
      close.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', shiftKey: true, bubbles: true, cancelable: true }))
      expect(document.activeElement).toBe(done)
      done.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true }))
      expect(document.activeElement).toBe(close)
      trigger.element.focus()
      expect(drawer.contains(document.activeElement)).toBe(true)
      document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
      await flushPromises()
      expect(document.body.querySelector('.drawer')).toBeNull()
      expect(document.activeElement).toBe(trigger.element)
    } finally { wrapper.unmount() }
  })
  it('卷配置上的确认弹层独占焦点与Escape，关闭后焦点仍回到抽屉', async () => {
    const wrapper = mount(SheetBar, { attachTo: document.body })
    const modal = mount(ModalHost, { attachTo: document.body })
    try {
      const trigger = wrapper.get<HTMLButtonElement>('.sheet-config')
      trigger.element.focus()
      await trigger.trigger('click')
      await flushPromises()
      const drawer = document.body.querySelector<HTMLElement>('.drawer')!
      const pending = askConfirm('确认测试', '仅测试键盘交互')
      await flushPromises()
      const cancel = document.querySelector<HTMLButtonElement>('[data-confirm-cancel]')!
      expect(document.activeElement).toBe(cancel)
      cancel.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
      expect(await pending).toBe(false)
      await flushPromises()
      expect(drawer.isConnected).toBe(true)
      expect(drawer.contains(document.activeElement)).toBe(true)
    } finally { closeModal(false); modal.unmount(); wrapper.unmount() }
  })
  it('只认把手：在卷名上拖不该变成排序', async () => {
    const wrapper = mount(SheetBar, { attachTo: document.body })
    const items = wrapper.findAll('.sb-item')

    await items[0].find('.nm').trigger('dragstart')
    await items[2].trigger('dragover')
    await items[2].trigger('drop')

    expect(state.paper!.sheets.map((s) => s.name)).toEqual(['A', 'B', 'C'])
    wrapper.unmount()
  })
})
