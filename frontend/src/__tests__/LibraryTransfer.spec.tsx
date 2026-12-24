import { flushPromises, mount } from '@vue/test-utils'
import { afterEach, expect, it, vi } from 'vitest'
import LibraryTransfer from '../components/library/LibraryTransfer'

afterEach(() => vi.restoreAllMocks())

it.each([
  [{ app: 'qbank' }, false],
  [{ mode: 'web-client' }, true],
] as const)('仅在本机客户端提供整库迁移入口 %j', async (health, visible) => {
  vi.spyOn(globalThis, 'fetch').mockResolvedValue(Response.json(health))
  const session = { baseUrl: window.location.origin, identifier: 'editor', token: crypto.randomUUID(), expiresAt: 0 }
  const wrapper = mount(LibraryTransfer, { props: { session } })
  await flushPromises()
  expect(wrapper.find('details').exists()).toBe(visible)
  if (visible) expect(wrapper.get('details').attributes('open')).toBeUndefined()
  wrapper.unmount()
})
