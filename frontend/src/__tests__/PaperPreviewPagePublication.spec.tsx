import { describe, expect, it, vi } from 'vitest'
import { mount } from '@vue/test-utils'
import PaperPreviewPage from '../components/editor/PaperPreviewPage'
import { state } from '../features/editor/paper-store'
import { readFullQuery } from '../shared/ui/fullview'
import type { EditorPaper, Publication } from '../types'

if (!HTMLDialogElement.prototype.showModal) {
  HTMLDialogElement.prototype.showModal = function () { this.open = true }
}

type Entry = { gid: string; rev: number; publication?: Publication; questions: [] }
const entry = (publication?: Publication, gid = 'paper-current'): Entry =>
  ({ gid, rev: 2, publication, questions: [] })

describe('PaperPreviewPage formal version display', () => {
  const cases: Array<{ label: string; entries: Entry[] | null; visible: boolean; gid?: string; setId?: number; sheetId?: number }> = [
    { label: 'draft', entries: [entry('draft')], visible: false },
    { label: 'unknown publication', entries: [entry()], visible: false },
    { label: 'missing publication metadata', entries: null, visible: false },
    { label: 'different paper published', entries: [entry('download', 'other')], visible: false },
    { label: 'duplicate conflicting publication', entries: [entry('draft'), entry('download')], visible: false },
    { label: 'published locked editor', entries: [entry('locked')], visible: true },
    { label: 'published downloadable editor', entries: [entry('download')], visible: true },
    { label: 'published other and current draft', entries: [entry('download', 'other'), entry('draft')], visible: false },
    { label: 'missing current gid', entries: [entry('download')], gid: '', visible: false },
    { label: 'local set id', entries: [entry('download')], setId: 0, visible: false },
    { label: 'local sheet id', entries: [entry('download')], sheetId: 0, visible: false },
  ]
  it.each(cases)('$label', ({ entries, visible, gid='paper-current', setId=7, sheetId=8 }) => {
    const oldPaper = state.paper
    const oldSheet = state.sheet
    const fetch = vi.fn()
    vi.stubGlobal('fetch', fetch)
    const paper: EditorPaper = {
      id: setId, name: 'synthetic', sheets: [{ id: sheetId, name: 'current', serverGid: gid, questions: [] }],
      ...(entries === null ? {} : { publishBase: { gid: 'set-current', libraryGid: 'lib', rev: 1, papers: entries } }),
    }
    state.paper = paper
    state.sheet = 0
    const before = JSON.stringify(state.paper)
    const wrapper = mount(PaperPreviewPage, { props: { onClose: () => {} }, global: { stubs: { PreviewPane: true } } })
    try {
      const links = wrapper.findAll('.full-actions a')
      expect(links).toHaveLength(visible ? 1 : 0)
      if (visible) {
        expect(links[0].text()).toContain('\u6b63\u5f0f\u7248')
        const href = links[0].attributes('href')!
        expect(readFullQuery(new URL(href, window.location.href).search)).toEqual({ pane: 'preview', setId, sheetId, recordId: 0 })
      }
      expect(fetch).not.toHaveBeenCalled()
      expect(JSON.stringify(state.paper)).toBe(before)
    } finally {
      wrapper.unmount()
      state.paper = oldPaper
      state.sheet = oldSheet
      vi.unstubAllGlobals()
    }
  })
})
