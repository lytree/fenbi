import { describe, expect, it } from 'vitest'
import {
  clearDraftPointer, draftPointerKey, loadDraft, newSessionId, readDraftPointer, saveDraft,
  writeDraftPointer,
} from '../features/exam/exam-draft'

describe('浏览器草稿（TR-6.2 / TR-6.3）', () => {
  it('session id 稳定带 web 前缀，指针按卷与 sheet 隔离', () => {
    const a = newSessionId()
    const b = newSessionId()
    expect(a.startsWith('web:')).toBe(true)
    expect(a).not.toBe(b)

    writeDraftPointer('p1', 's1', a)
    expect(readDraftPointer('p1', 's1')).toBe(a)
    expect(readDraftPointer('p1', 's2')).toBe('')
    expect(draftPointerKey('p1', 's1')).toContain('p1')
    clearDraftPointer('p1', 's1')
    expect(readDraftPointer('p1', 's1')).toBe('')
  })

  it('IndexedDB 不可用时明确报错，不静默吞掉', async () => {
    const original = (globalThis as { indexedDB?: IDBFactory }).indexedDB
    Object.defineProperty(globalThis, 'indexedDB', { value: undefined, configurable: true })
    try {
      await expect(saveDraft({
        sessionId: 'web:test', paperGid: 'p', sheetKey: 's', title: 't', startedAt: 1,
        answers: {}, position: 0, updatedAt: 1,
      })).rejects.toThrow(/IndexedDB/)
      await expect(loadDraft('web:test')).rejects.toThrow(/IndexedDB/)
    } finally {
      Object.defineProperty(globalThis, 'indexedDB', { value: original, configurable: true })
    }
  })
})
