import { mount } from '@vue/test-utils'
import { expect, it } from 'vitest'
import WordsPane from '../components/workspace/WordsPane'
import { recite } from '../store'

it('分页栏独立于词条滚动区，末页仍可返回首页', async () => {
  recite.words = Array.from({ length: recite.wordPageSize + 1 }, (_, i) => ({
    id: i + 1, text: '词条' + i, category: 'idiom', pinyin: '', initial: '#',
    tag: '', meaning: '', example: '', source: '',
  }))
  const pane = mount(WordsPane)
  const list = pane.get('.word-list').element
  expect(list.nextElementSibling).toBe(pane.get('.pager').element)
  await pane.get('.pager-step:last-of-type').trigger('click')
  expect(pane.get('.word-list').element).not.toBe(list)
  expect(pane.findAll('.word')).toHaveLength(1)
  expect(pane.get('.pager-step:last-of-type').attributes('disabled')).toBeDefined()
  await pane.get('.pager-step').trigger('click')
  expect(pane.get('.wtext').text()).toBe('词条0')
  pane.unmount()
})
