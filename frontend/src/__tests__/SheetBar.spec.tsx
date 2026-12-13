import { flushPromises, mount } from '@vue/test-utils'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import SheetBar from '../components/SheetBar'
import { closeModal, state, ui } from '../store'

beforeEach(() => {
  state.paper = {
    id: 1,
    name: '组',
    sheets: [{ name: 'A', questions: [] }, { name: 'B', questions: [] }, { name: 'C', questions: [] }],
  }
  state.sheet = 0
  state.dirty = false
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
      await choose('新建工作表')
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

  it('右键移动指定卷，保留当前卷并禁用越界操作', async () => {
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
    expect(button('向上移动').disabled).toBe(true)
    button('移到底部').click()
    await flushPromises()
    expect(state.paper!.sheets.map(s => s.name)).toEqual(['A', 'C', 'B'])
    await wrapper.findAll('.sb-item')[2].trigger('contextmenu')
    expect(button('向下移动').disabled).toBe(true)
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
