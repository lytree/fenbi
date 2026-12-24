import { beforeEach, describe, expect, it } from 'vitest'
import {
  applyReciteAction, cleanReciteProgress, clearReciteProgress, commonCardKey, emptyReciteProgress,
  filterReciteRows, hashReciteText, lastReciteItem, libraryItemKey, loadReciteProgress,
  mindMapNodeKey, mindMapTopicKey, reciteCounts, reciteItemKey, saveReciteProgress,
  setReciteAction, wordKey,
} from '../features/workspace/recite-model'

const WORD = { id: 12, text: '一蹴而就', pinyin: 'yī cù ér jiù' }

describe('背诵稳定 itemId', () => {
  beforeEach(() => {
    localStorage.clear()
    clearReciteProgress()
  })

  it('词条 / 卡片 / 大纲条目优先使用服务端 id，顺序变化不串进度', () => {
    const first = wordKey(WORD)
    const second = wordKey({ ...WORD })
    expect(first).toBe('words:12')
    expect(second).toBe(first)

    const item = { id: 'lib-1', text: '全过程人民民主是____。' }
    expect(libraryItemKey(item)).toBe('politics:lib-1')
    expect(libraryItemKey({ ...item })).toBe('politics:lib-1')

    const card = { id: 'card-9', text: '我国的根本政治制度是____。' }
    expect(commonCardKey(card)).toBe('common:card-9')
  })

  it('缺 id 时用规范化正文哈希兜底，排版空行不影响键', () => {
    expect(reciteItemKey('politics', '', ' 依法治国  首先是____  '))
      .toBe(reciteItemKey('politics', '0', '依法治国\n首先是____'))
    expect(reciteItemKey('politics', '', '甲')).not.toBe(reciteItemKey('politics', '', '乙'))
    expect(hashReciteText('甲')).toBe(hashReciteText(' 甲 '))
  })

  it('导图主题稳定；节点路径只在同一主题内有效', () => {
    const topic = { id: 'topic-1', name: '新思想' }
    expect(mindMapTopicKey(topic)).toBe('politics:topic-1')
    expect(mindMapNodeKey(topic, [0, 1])).toBe('politics:topic-1:node:0.1')
    expect(mindMapNodeKey({ id: 'topic-2', name: '新思想' }, [0, 1]))
      .not.toBe(mindMapNodeKey(topic, [0, 1]))
  })
})

describe('背诵进度动作', () => {
  beforeEach(() => {
    localStorage.clear()
    clearReciteProgress()
  })

  it('已背 / 收藏幂等，重复点击不会重复计数', () => {
    let data = emptyReciteProgress()
    const key = 'words:12'
    data = applyReciteAction(data, { key, domain: 'words', action: 'read' }, 100)
    data = applyReciteAction(data, { key, domain: 'words', action: 'read' }, 200)
    data = applyReciteAction(data, { key, domain: 'words', action: 'favorite' }, 300)
    expect(data.items[key].read).toBe(true)
    expect(data.items[key].favorite).toBe(true)
    expect(data.items[key].visits).toBe(0)
    expect(data.items[key].updatedAt).toBe(300)
    data = applyReciteAction(data, { key, domain: 'words', action: 'unread' }, 400)
    expect(data.items[key].read).toBe(false)
  })

  it('聚焦访问记录 last，继续学习只在条目仍存在时返回', () => {
    let data = applyReciteAction(emptyReciteProgress(), { key: 'common:c1', domain: 'common', action: 'visit' }, 10)
    expect(data.last.common).toBe('common:c1')
    const rows = [
      { key: 'common:c1', domain: 'common' as const, searchText: '卡片一' },
      { key: 'common:c2', domain: 'common' as const, searchText: '卡片二' },
    ]
    expect(lastReciteItem(rows, 'common', data)?.key).toBe('common:c1')
    data = cleanReciteProgress({ ...data, items: {}, last: { common: 'common:removed' } })
    expect(lastReciteItem(rows, 'common', data)).toBeNull()
  })

  it('localStorage 读写与脏数据清洗', () => {
    const data = setReciteAction({ key: 'politics:p1', domain: 'politics', action: 'favorite' }, 123)
    expect(data.items['politics:p1'].favorite).toBe(true)
    const loaded = loadReciteProgress()
    expect(loaded.items['politics:p1']).toMatchObject({ domain: 'politics', favorite: true })
    saveReciteProgress({ version: 1, items: { bad: { key: '' } } as never, last: {} })
    expect(Object.keys(loadReciteProgress().items)).toHaveLength(0)
  })
})

describe('背诵搜索 / 筛选 / 计数', () => {
  const progress = (() => {
    let data = emptyReciteProgress()
    data = applyReciteAction(data, { key: 'words:1', domain: 'words', action: 'read' }, 1)
    data = applyReciteAction(data, { key: 'words:2', domain: 'words', action: 'favorite' }, 2)
    return data
  })()
  const rows = [
    { key: 'words:1', domain: 'words' as const, searchText: '一蹴而就 释义' },
    { key: 'words:2', domain: 'words' as const, searchText: '南辕北辙 释义' },
    { key: 'words:3', domain: 'words' as const, searchText: '掩耳盗铃 释义' },
  ]

  it('搜索正文并按已背 / 未背 / 收藏筛选', () => {
    expect(filterReciteRows(rows, { query: '南辕' }, progress).map((r) => r.key)).toEqual(['words:2'])
    expect(filterReciteRows(rows, { filter: 'read' }, progress).map((r) => r.key)).toEqual(['words:1'])
    expect(filterReciteRows(rows, { filter: 'unread' }, progress).map((r) => r.key)).toEqual(['words:2', 'words:3'])
    expect(filterReciteRows(rows, { filter: 'favorite' }, progress).map((r) => r.key)).toEqual(['words:2'])
  })

  it('计数按当前内容域统计', () => {
    expect(reciteCounts(rows, progress)).toEqual({ total: 3, read: 1, favorite: 1 })
  })
})
