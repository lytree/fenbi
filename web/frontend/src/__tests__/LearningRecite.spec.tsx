import { beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import type { LibraryCatalog, MindMapCatalog, ReciteCatalog, WordItem } from '../types'

const apiMocks = vi.hoisted(() => ({
  reciteSubjects: vi.fn(),
  words: vi.fn(),
  library: vi.fn(),
  mindmap: vi.fn(),
  reciteCatalog: vi.fn(),
}))

vi.mock('../api', () => ({
  api: {
    reciteSubjects: apiMocks.reciteSubjects,
    words: apiMocks.words,
    library: apiMocks.library,
    mindmap: apiMocks.mindmap,
    reciteCatalog: apiMocks.reciteCatalog,
  },
}))
vi.mock('../components/MindMapGraph', () => ({
  default: {
    name: 'MindMapGraph',
    props: ['topic', 'mode'],
    emits: ['pick'],
    setup: () => () => null,
  },
}))
const cacheMocks = vi.hoisted(() => ({
  loadCatalog: vi.fn(),
  saveCatalog: vi.fn(),
  currentOfflineOwner: vi.fn(() => 'owner'),
}))
vi.mock('../offline-db', () => cacheMocks)

import LearningRecite from '../components/LearningRecite'
import { clearReciteProgress, loadReciteProgress } from '../recite-model'

const WORDS: WordItem[] = [
  {
    id: 1, text: '一蹴而就', pinyin: 'yī cù ér jiù', initial: 'Y', category: 'idiom',
    tag: '高频', meaning: '一次就完成', example: '学习不能一蹴而就。', source: '成语表',
  },
  {
    id: 2, text: '南辕北辙', pinyin: 'nán yuán běi zhé', initial: 'N', category: 'idiom',
    tag: '高频', meaning: '行动和目的相反', example: '', source: '成语表',
  },
]

const LIBRARY: LibraryCatalog = {
  version: 1, title: '政治理论', intro: '', updated: '', hasEdits: false,
  tags: [{ id: 't1', name: '新思想', kind: 'topic' }],
  items: [
    { id: 'p1', kind: 'card', text: '全过程人民民主是____。', answers: ['社会主义民主'], source: '新思想', tags: ['t1'] },
    { id: 'p2', kind: 'card', text: '我国的根本政治制度是____。', answers: ['人民代表大会制度'], source: '新思想', tags: ['t1'] },
  ],
}

const MINDMAP: MindMapCatalog = {
  version: 1, title: '思维导图', intro: '', updated: '', hasEdits: false,
  sections: [{
    id: 's1', name: '新思想', topics: [{
      id: 'topic-1', label: '书页 02', name: '中国式现代化', nodes: [
        { text: '人口规模巨大', children: [{ text: '全体人民共同富裕' }] },
        { text: '物质文明和精神文明相协调' },
      ], pairs: [],
    }],
  }],
}

const COMMON: ReciteCatalog = {
  subject: 'common', title: '常识', intro: '', updated: '', hasEdits: false,
  categories: [{ id: 'c1', name: '政治常识', group: '常识' }],
  cards: [{ id: 'card-1', cat: 'c1', text: '我国的根本制度是____。', answers: ['社会主义制度'], note: '易错', source: '常识手册' }],
}

function mountRecite(initialDomain: 'words' | 'politics' | 'common' = 'words', initialItem = '') {
  return mount(LearningRecite, { props: { initialDomain, initialItem } })
}

describe('LearningRecite 背诵学习视图', () => {
  beforeEach(() => {
    localStorage.clear()
    clearReciteProgress()
    window.history.replaceState(null, '', '/client/?view=recite')
    vi.clearAllMocks()
    apiMocks.reciteSubjects.mockResolvedValue({
      subjects: [
        { id: 'politics', kind: 'library', title: '政治理论', intro: '', updated: '', hasEdits: false },
        { id: 'common', kind: 'cards', title: '常识', intro: '', updated: '', hasEdits: false },
      ],
    })
    apiMocks.words.mockResolvedValue({ words: WORDS, total: WORDS.length, counts: { idiom: 2 }, tags: [] })
    apiMocks.library.mockResolvedValue(LIBRARY)
    apiMocks.mindmap.mockResolvedValue(MINDMAP)
    apiMocks.reciteCatalog.mockResolvedValue(COMMON)
    cacheMocks.loadCatalog.mockResolvedValue(null)
    cacheMocks.saveCatalog.mockResolvedValue(undefined)
  })

  it('词库支持搜索、标记已背 / 收藏与聚焦自测', async () => {
    const wrapper = mountRecite('words')
    await flushPromises()

    expect(wrapper.text()).toContain('词库')
    expect(wrapper.findAll('.lrc-card')).toHaveLength(2)

    await wrapper.get('.lrc-toolbar input').setValue('南辕')
    expect(wrapper.findAll('.lrc-card')).toHaveLength(1)
    expect(wrapper.text()).toContain('南辕北辙')

    await wrapper.get('.lrc-toolbar input').setValue('')
    const first = wrapper.findAll('.lrc-card')[0]
    await first.findAll('button').find((b) => b.text() === '标记已背')!.trigger('click')
    expect(loadReciteProgress().items['words:1'].read).toBe(true)
    await first.findAll('button').find((b) => b.text() === '收藏')!.trigger('click')
    expect(loadReciteProgress().items['words:1'].favorite).toBe(true)

    await first.get('.lrc-card-main').trigger('click')
    expect(wrapper.get('.lrc-focus').text()).toContain('一蹴而就')
    await wrapper.findAll('.lrc-focus button').find((b) => b.text() === '显示答案')!.trigger('click')
    expect(wrapper.get('.lrc-focus').text()).toContain('一次就完成')

    await wrapper.findAll('.lrc-focus button').find((b) => b.text() === '下一条 ›')!.trigger('click')
    expect(wrapper.get('.lrc-focus').text()).toContain('南辕北辙')
    wrapper.unmount()
  })

  it('政治提供大纲与导图，导图主题可标记已背', async () => {
    const wrapper = mountRecite('politics')
    await flushPromises()

    expect(wrapper.text()).toContain('政治理论')
    expect(wrapper.findAll('.lrc-card')).toHaveLength(2)
    await wrapper.findAll('.lrc-subtabs button').find((b) => b.text() === '导图')!.trigger('click')
    expect(wrapper.findAll('.lrc-topic')).toHaveLength(1)
    expect(wrapper.get('.lrc-topic-detail').text()).toContain('中国式现代化')

    await wrapper.findAll('.lrc-topic button').find((b) => b.text() === '标记已背')!.trigger('click')
    expect(loadReciteProgress().items['politics:topic-1'].read).toBe(true)

    await wrapper.findAll('.lrc-subtabs button').find((b) => b.text() === '大纲')!.trigger('click')
    const first = wrapper.findAll('.lrc-card')[0]
    await first.get('.lrc-card-main').trigger('click')
    expect(wrapper.get('.lrc-focus').text()).toContain('全过程人民民主')
    wrapper.unmount()
  })

  it('切换常识会按需加载并记录路由；空搜索展示空态', async () => {
    const wrapper = mountRecite('words')
    await flushPromises()
    await wrapper.findAll('.lrc-domains button').find((b) => b.text().includes('常识'))!.trigger('click')
    await flushPromises()

    expect(apiMocks.reciteCatalog).toHaveBeenCalledWith('common')
    expect(window.location.search).toContain('subject=common')
    expect(wrapper.text()).toContain('我国的根本制度')

    await wrapper.get('.lrc-toolbar input').setValue('不存在的关键词')
    expect(wrapper.text()).toContain('没有条目')
    wrapper.unmount()
  })

  it('缺少正文数据时显示错误并可重试', async () => {
    apiMocks.words.mockRejectedValueOnce(new Error('网络不可用'))
    const wrapper = mountRecite('words')
    await flushPromises()
    expect(wrapper.get('[role="alert"]').text()).toContain('网络不可用')

    await wrapper.findAll('button').find((b) => b.text() === '重试')!.trigger('click')
    await flushPromises()
    expect(wrapper.text()).toContain('一蹴而就')
    wrapper.unmount()
  })

  it('断网时读取本机缓存的词库，并提示当前使用缓存', async () => {
    apiMocks.words.mockRejectedValueOnce(new Error('连不上服务器'))
    cacheMocks.loadCatalog.mockImplementation(async (_owner: string, kind: string) =>
      kind === 'recite:words'
        ? { kind, items: [{ words: WORDS, total: WORDS.length, counts: { idiom: 2 }, tags: [] }] }
        : null)

    const wrapper = mountRecite('words')
    await flushPromises()

    expect(wrapper.get('.lrc-offline-note').text()).toContain('本机缓存')
    expect(wrapper.findAll('.lrc-card')).toHaveLength(2)
    expect(wrapper.text()).not.toContain('[role="alert"]')
    wrapper.unmount()
  })
})
