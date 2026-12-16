import { mount } from '@vue/test-utils'
import { nextTick } from 'vue'
import { expect, it, vi } from 'vitest'
import * as api from '../api'
import TopBar from '../components/TopBar'
import { closeTool, editorUi, state } from '../store'
import type { PaperSetInfo } from '../types'

it.each(['paper', 'recite'] as const)('从 %s 模式点击品牌区打开试卷统计', async mode => {
  const server = vi.spyOn(api, 'serverMode').mockReturnValue(true)
  state.mode = mode
  const w = mount(TopBar)
  try {
    await w.get(mode === 'paper' ? '.logo' : '.brand-text').trigger('click')
    expect(state.mode).toBe('paper')
    expect(editorUi.tool).toBe('paperStats')
  } finally {
    closeTool()
    w.unmount()
    server.mockRestore()
  }
})

function group(id: number, title: string, parentId = 0): PaperSetInfo {
  return { id, title, parentId, source: '', archived: false, editable: true,
    paperCount: 0, questionCount: 0, missingAnswers: 0, papers: [] }
}

it('显示从根到当前套卷的路径，改名只修改当前层，移动到顶层后移除路径', async () => {
  state.paper = { id: 3, name: '实战', sheets: [], parentId: 2 }
  state.sets = [group(2, '2027国考行测', 1), group(1, '上岸村'), group(3, '实战', 2)]
  const w = mount(TopBar)
  expect(w.get('.set-path').text()).toBe('上岸村 / 2027国考行测')
  await w.get('.paper-name').setValue('模拟')
  expect(state.paper.name).toBe('模拟')
  expect(w.get('.set-title').attributes('title')).toBe('上岸村 / 2027国考行测 / 模拟')
  state.sets[2].parentId = 0
  await nextTick()
  expect(w.find('.set-path').exists()).toBe(false)
  w.unmount()
})

it('草稿从父级开始查找，遇到断链或循环停止', async () => {
  state.paper = { id: 0, name: '新卷', parentId: 2, sheets: [] }
  state.sets = [group(2, '行测', 1)]
  const w = mount(TopBar)
  expect(w.get('.set-path').text()).toBe('行测')
  state.sets.push(group(1, '国考', 2))
  await nextTick()
  expect(w.get('.set-path').text()).toBe('国考 / 行测')
  w.unmount()
})
