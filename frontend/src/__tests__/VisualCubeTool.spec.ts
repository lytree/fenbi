import { expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import VisualCubeReview from '../components/learning/VisualCubeReview'

const request = vi.hoisted(() => vi.fn())
vi.mock('../shared/api/server-api', () => ({loadServerSession: () => null, request}))

it('独立工具离线折叠、复位和关闭，不请求历史题面', async () => {
  const previous = HTMLDialogElement.prototype.showModal
  const show = vi.fn(() => {})
  HTMLDialogElement.prototype.showModal = show
  const wrapper = mount(VisualCubeReview, {props: {standalone: true}})
  try {
    await wrapper.get('button').trigger('click')
    await flushPromises()
    expect(show).toHaveBeenCalledOnce()
    expect(wrapper.findAll('svg g')).toHaveLength(6)
    const progress = wrapper.get<HTMLInputElement>('input[aria-label="折叠进度"]')
    await progress.setValue('75')
    expect(wrapper.text()).toContain('75%')
    await wrapper.findAll('button').find(b => b.text() === '复位')!.trigger('click')
    expect(progress.element.value).toBe('0')
    await wrapper.get('dialog').trigger('cancel')
    expect(wrapper.find('dialog').exists()).toBe(false)
    expect(request).not.toHaveBeenCalled()
  } finally {
    wrapper.unmount()
    HTMLDialogElement.prototype.showModal = previous
  }
})
