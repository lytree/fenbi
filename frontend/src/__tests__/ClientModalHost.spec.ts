import { mount } from '@vue/test-utils'
import { describe, expect, it } from 'vitest'
import ClientModalHost from '../components/layout/ClientModalHost'
import { ui } from '../features/editor/paper-store'

function showConfirm(results: unknown[]) {
  ui.modal = {
    kind: 'confirm',
    title: '确认',
    message: '确认内容',
    resolve: (value) => results.push(value),
  }
}

describe('ClientModalHost confirmation keyboard handling', () => {
  it('Enter on cancel cancels instead of confirming', async () => {
    const results: unknown[] = []
    showConfirm(results)
    const wrapper = mount(ClientModalHost)
    const cancel = wrapper.findAll('button').find((button) => button.text() === '取消')!

    await cancel.trigger('keydown', { key: 'Enter', bubbles: true, cancelable: true })
    expect(results).not.toContain(true)
    expect(results).toEqual([])

    // Browsers fire a native click for Enter on a focused button. jsdom does not,
    // so explicitly verify that the button's own click resolves cancellation.
    await cancel.trigger('click')
    expect(results).toEqual([false])
  })

  it('Enter on confirm confirms', async () => {
    const results: unknown[] = []
    showConfirm(results)
    const wrapper = mount(ClientModalHost)
    const ok = wrapper.findAll('button').find((button) => button.text() === '确定')!

    await ok.trigger('keydown', { key: 'Enter', bubbles: true, cancelable: true })
    expect(results).toEqual([])
    await ok.trigger('click')
    expect(results).toEqual([true])
  })

  it('Escape cancels', async () => {
    const results: unknown[] = []
    showConfirm(results)
    const wrapper = mount(ClientModalHost)
    await wrapper.find('.modal').trigger('keydown', { key: 'Escape' })
    expect(results).toEqual([false])
  })
})
