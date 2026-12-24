import { mount } from '@vue/test-utils'
import { expect, it, vi } from 'vitest'
import { serverLogin } from '../shared/api/server-api'
import { useWorkspaces } from '../features/workspace/workspaces'
import WorkspacePage from '../components/workspace/WorkspacePage'

// Opt in only for the disposable local database used for emulator verification.
it.skipIf(!process.env.RECITE_TEST_PASSWORD)('编辑保存后，独立学习会话可增量获取并揭示新释义', async () => {
  await serverLogin('http://127.0.0.1:18787', 'recite-test', process.env.RECITE_TEST_PASSWORD!)
  const editor = useWorkspaces()
  const learner = useWorkspaces()
  await Promise.all([editor.refresh(), learner.refresh()])
  const first = editor.data.value!.items[0]
  const marker = '三端验证 ' + Date.now()
  const page = mount(WorkspacePage, { props: { store: editor } })
  await page.get('nav:last-of-type button:nth-of-type(2)').trigger('click')
  await page.findAll('textarea')[1].setValue(marker)
  await page.get('.ws-edit .accent').trigger('click')
  await vi.waitFor(() => expect(editor.data.value!.items[0].body.meaning).toBe(marker), { timeout: 15000 })
  page.unmount()
  expect(learner.data.value!.items[0].body.meaning).not.toBe(marker)
  await learner.refresh()
  expect(learner.data.value!.items[0].id).toBe(first.id)
  const study = mount(WorkspacePage, { props: { store: learner, learning: true } })
  await study.get('.ws-grid button').trigger('click')
  await study.get('[data-entry-id]').trigger('click')
  await study.get('.ws-study button').trigger('click')
  expect(study.text()).toContain(marker)
  console.info(marker)
  study.unmount()
}, 60000)
