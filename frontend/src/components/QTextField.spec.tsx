import { describe, expect, it } from 'vitest'
import { mount } from '@vue/test-utils'
import QTextField from './QTextField'

describe('QTextField', () => {
  it('编辑时只发出原始文本，不改写分隔符或答案', async () => {
    const wrapper = mount(QTextField, {
      props: { modelValue: '甲|乙', 'onUpdate:modelValue': (v: string) => wrapper.setProps({ modelValue: v }) },
    })
    const area = wrapper.get('textarea')
    await area.setValue('甲|乙\n**解析**')
    expect(wrapper.props('modelValue')).toBe('甲|乙\n**解析**')
    expect(wrapper.emitted('update:modelValue')?.at(-1)).toEqual(['甲|乙\n**解析**'])
  })

  it('inline 模式不把行首列表变成块级结构', async () => {
    const wrapper = mount(QTextField, {
      props: { modelValue: '- 甲', profile: 'inline' },
    })
    await wrapper.findAll('.qtext-mode').find((b) => b.text() === '预览')!.trigger('click')
    expect(wrapper.find('.qtext-preview ul').exists()).toBe(false)
    expect(wrapper.get('.qtext-preview').text()).toContain('- 甲')
  })

  it('预览使用同一 qtext 渲染器并保留公式节点', async () => {
    const wrapper = mount(QTextField, {
      props: { modelValue: '已知 $x_1$', profile: 'block' },
    })
    await wrapper.findAll('.qtext-mode').find((b) => b.text() === '预览')!.trigger('click')
    expect(wrapper.find('.qtext-preview .katex').exists()).toBe(true)
    expect(wrapper.find('textarea').exists()).toBe(false)
  })

  it('extraTools 可以通过暴露的选区 API 原地设空', async () => {
    let field: any
    const wrapper = mount(QTextField, {
      props: {
        modelValue: '宪法于1982年颁布',
        extraTools: (api: any) => { field = api; return [] },
        'onUpdate:modelValue': (v: string) => wrapper.setProps({ modelValue: v }),
      },
    })
    const area = wrapper.get('textarea').element as HTMLTextAreaElement
    area.focus()
    const start = area.value.indexOf('1982')
    area.setSelectionRange(start, start + 4)
    area.dispatchEvent(new Event('select'))
    field.replaceSelection('____')
    await wrapper.vm.$nextTick()
    expect(wrapper.props('modelValue')).toBe('宪法于____年颁布')
  })
})
