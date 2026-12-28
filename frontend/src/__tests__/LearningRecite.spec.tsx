import { beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import type { LibraryCatalog, MindMapCatalog, ReciteCatalog, WordItem } from '../types'

const apiMocks = vi.hoisted(() => ({
  reciteOffline: vi.fn(),
  reciteSubjects: vi.fn(),
  words: vi.fn(),
  library: vi.fn(),
  mindmap: vi.fn(),
  reciteCatalog: vi.fn(),
}))

vi.mock('../shared/api/api', () => ({
  api: {
    reciteOffline: apiMocks.reciteOffline,
    reciteSubjects: apiMocks.reciteSubjects,
    words: apiMocks.words,
    library: apiMocks.library,
    mindmap: apiMocks.mindmap,
    reciteCatalog: apiMocks.reciteCatalog,
  },
}))
vi.mock('../components/workspace/MindMapGraph', () => ({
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
vi.mock('../features/learning/offline-db', () => cacheMocks)

import TrainingList from '../components/exam/TrainingList'
import { readLearningRoute, learningRoute } from '../features/learning/learning-shell'
import LearningRecite from '../components/learning/LearningRecite'
import { clearReciteProgress, loadReciteProgress } from '../features/workspace/recite-model'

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

    await first.trigger('contextmenu')
    const actions = [...document.querySelectorAll<HTMLButtonElement>('.action-menu button')]
    expect(actions.map(b => b.textContent)).toEqual(['背诵', '取消收藏', '取消已背'])
    actions[0].click()
    await flushPromises()
    expect(wrapper.get('.lrc-focus').text()).toContain('一蹴而就')
    await wrapper.findAll('.lrc-focus button').find((b) => b.text() === '显示答案')!.trigger('click')
    expect(wrapper.get('.lrc-focus').text()).toContain('一次就完成')

    await wrapper.findAll('.lrc-focus button').find((b) => b.text() === '下一条 ›')!.trigger('click')
    expect(wrapper.get('.lrc-focus').text()).toContain('南辕北辙')
    wrapper.unmount()
  })

  it('按背诵集过滤并在问答卡片中主动揭示答案', async () => {
    apiMocks.mindmap.mockResolvedValueOnce({ ...MINDMAP, sections: [
      { ...MINDMAP.sections[0], collection: '复习', mode: 'cards' },
      { id: 'other', name: '其他组', collection: '预习', topics: [] },
    ] })
    const wrapper = mountRecite('politics')
    await flushPromises()
    await wrapper.findAll('.lrc-subtabs button').find(b => b.text() === '背诵集')!.trigger('click')
    await wrapper.get('select[aria-label="背诵集"]').setValue('set:预习')
    expect(wrapper.get('select[aria-label="背诵板块"]').text()).toContain('其他组')
    await wrapper.findAll('.lrc-subtabs button').find(b => b.text() === '复习')!.trigger('click')
    expect(wrapper.get('select[aria-label="背诵板块"]').text()).not.toContain('其他组')
    expect(wrapper.find('.lrc-graph').exists()).toBe(false)
    expect(wrapper.find('.lrc-outline').exists()).toBe(false)
    await wrapper.get('.lrc-topic-detail button[aria-expanded]').trigger('click')
    expect(wrapper.get('.lrc-outline').text()).toContain('全体人民共同富裕')
    wrapper.unmount()
  })

  it('列表板块显示多级要点并隐藏画布', async () => {
    const section = MINDMAP.sections[0]
    apiMocks.mindmap.mockResolvedValueOnce({ ...MINDMAP, sections: [{
      ...section, mode: 'list', topics: section.topics.map(t => ({
        ...t, questions: [{ prompt: '测试题干', answer: '参考答案' }],
      })),
    }] })
    const wrapper = mountRecite('politics')
    await flushPromises()
    await wrapper.findAll('.lrc-subtabs button').find(b => b.text() === '背诵集')!.trigger('click')
    await wrapper.get('select[aria-label="背诵板块"]').setValue('s1')
    expect(wrapper.find('.lrc-graph').exists()).toBe(false)
    expect(wrapper.get('[data-path="0.0"]').text()).toContain('全体人民共同富裕')
    expect(wrapper.get('details summary').text()).toContain('测试题干')
    expect(wrapper.get('details').attributes('open')).toBeUndefined()
    expect(wrapper.get('details p').text()).toBe('参考答案')
    wrapper.unmount()
  })

  it('政治提供大纲与导图，导图主题可标记已背', async () => {
    const wrapper = mountRecite('politics')
    await flushPromises()

    expect(wrapper.text()).toContain('政治理论')
    expect(wrapper.find('.lrc-card').exists()).toBe(false)
    await wrapper.get('.lrc-branch-head').trigger('click')
    expect(wrapper.findAll('.lrc-card')).toHaveLength(2)
    await wrapper.findAll('.lrc-subtabs button').find((b) => b.text() === '背诵集')!.trigger('click')
    expect(wrapper.findAll('.lrc-topic')).toHaveLength(1)
    expect(wrapper.get('.lrc-topic-detail').text()).toContain('中国式现代化')
    await wrapper.get('.lrc-toolbar input').setValue('共同富裕')
    expect(wrapper.get('[data-path="0.0"]').text()).toContain('全体人民共同富裕')
    await wrapper.get('.lrc-toolbar input').setValue('')

    await wrapper.findAll('.lrc-topic button').find((b) => b.text() === '标记已背')!.trigger('click')
    expect(loadReciteProgress().items['politics:topic-1'].read).toBe(true)

    await wrapper.findAll('.lrc-subtabs button').find((b) => b.text() === '大纲')!.trigger('click')
    const first = wrapper.findAll('.lrc-card')[0]
    await first.get('.lrc-card-main').trigger('click')
    expect(wrapper.get('.lrc-focus').text()).toContain('全过程人民民主')
    wrapper.unmount()
  })

  it('大纲遮答独立于进度，练习按讲结束，可重练难点', async () => {
    apiMocks.library.mockResolvedValueOnce({ ...LIBRARY, items: [
      ...LIBRARY.items, { ...LIBRARY.items[0], id: 'p3', source: '下一讲' },
    ] })
    const wrapper = mountRecite('politics')
    await flushPromises()
    const click = (text: string) => wrapper.findAll('button').find(b => b.text() === text)!.trigger('click')
    await click('全部展开')
    expect(wrapper.get('.lrc-card-main').text()).toContain('社会主义民主')
    await click('遮答预览')
    expect(wrapper.get('.lrc-card-main').text()).not.toContain('社会主义民主')
    await wrapper.get('.lrc-card-main').trigger('click')
    expect(wrapper.get('.lrc-card-main').text()).toContain('社会主义民主')
    expect(loadReciteProgress().items['politics:p1']).toBeUndefined()
    await click('开始背诵')
    expect(wrapper.text()).toContain('第 1 / 2 条')
    await click('还不熟')
    await click('背会了')
    expect(loadReciteProgress().items['politics:p2'].read).toBe(true)
    expect(wrapper.text()).toContain('本轮小结')
    await click('只练还不熟')
    expect(wrapper.text()).toContain('第 1 / 1 条')
    expect(wrapper.text()).toContain('全过程人民民主')
    wrapper.unmount()
  })

  it('常识按组练习，已背自动前进不会跳过未背条目', async () => {
    apiMocks.reciteCatalog.mockResolvedValueOnce({ ...COMMON,
      categories: [...COMMON.categories, { id: 'c2', group: '其他', name: '法律' }],
      cards: [...COMMON.cards, { ...COMMON.cards[0], id: 'b', text: '第二条' },
        { ...COMMON.cards[0], id: 'c', cat: 'c2' }],
    })
    const wrapper = mountRecite('common')
    await flushPromises()
    await wrapper.get('[aria-label="常识目录"]').setValue('group:常识')
    await wrapper.get('[aria-label="按学习状态筛选"]').setValue('unread')
    await wrapper.get('.lrc-card-main').trigger('click')
    await wrapper.get('.lrc-decisions .primary').trigger('click')
    expect(wrapper.text()).toContain('第 2 / 2 条')
    expect(wrapper.text()).toContain('第二条')
    wrapper.unmount()
  })

  it('词条标签、首字母和分类可叠加筛选', async () => {
    apiMocks.words.mockResolvedValueOnce({ words: [...WORDS, { ...WORDS[0], id: 3, category: 'word', tag: '低频' }] })
    const wrapper = mountRecite('words')
    await flushPromises()
    await wrapper.get('[aria-label="词条分类"]').setValue('idiom')
    await wrapper.get('.lrc-tag-filter input').setValue(true)
    await wrapper.get('[aria-label="拼音首字母"]').setValue('N')
    expect(wrapper.findAll('.lrc-card')).toHaveLength(1)
    expect(wrapper.text()).toContain('南辕北辙')
    await wrapper.get('[aria-label="词条分类"]').setValue('word')
    expect(wrapper.get('.lrc-card').text()).toContain('低频')
    wrapper.unmount()
  })

  it('打开导图链接时恢复主题，词条深链可直接自测', async () => {
    const map = mountRecite('politics', 'politics:topic-1')
    await flushPromises()
    expect(map.get('.lrc-topic-detail').text()).toContain('中国式现代化')
    map.unmount()
    const wrapper = mountRecite('words', 'words:2')
    await flushPromises()
    expect(wrapper.get('.lrc-focus-body').text()).not.toContain('行动和目的相反')
    await wrapper.get('.lrc-focus-body').trigger('click')
    expect(wrapper.get('.lrc-focus-body').text()).toContain('行动和目的相反')
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft' }))
    await flushPromises()
    expect(wrapper.get('.lrc-focus-body').text()).toContain('一蹴而就')
    expect(wrapper.get('.lrc-focus-body').text()).not.toContain('一次就完成')
    wrapper.unmount()
  })

  it('按服务器顺序展示未归档工作集，并按 ID 直接进入所选工作集',async()=>{
    const spaces=[
      {id:'custom',name:'常识精选',kind:'cards'},
      {id:'archived',name:'已归档内容',kind:'words',archived:true},
      {id:'essay-w',name:'申论素材',kind:'outline'},
    ]
    cacheMocks.loadCatalog.mockResolvedValue({items:[{cursor:1,spaces,folders:[],tags:[],links:[],items:[]}]})
    const wrapper=mount(TrainingList,{props:{contrastAvailable:true}})
    await flushPromises()
    expect(wrapper.findAll('nav[aria-label="背诵学习"] h3').map(x=>x.text())).toEqual(['常识精选','申论素材','实词辨析'])
    expect(wrapper.findAll('nav[aria-label="工具"] h3').map(x=>x.text())).toEqual(['计算练习'])
    await wrapper.findAll('.training-v2-action button')[1].trigger('click')
    readLearningRoute()
    expect(learningRoute.reciteDirectory).toBe(true)
    expect(learningRoute.reciteItem).toBe('essay-w')
    const study=mount(LearningRecite,{props:{directoryOnly:true,initialItem:learningRoute.reciteItem}})
    await flushPromises()
    expect(study.text()).toContain('申论素材')
    expect(study.text()).not.toContain('常识精选')
    expect(apiMocks.reciteCatalog).not.toHaveBeenCalled()
    study.unmount()
    wrapper.unmount()
  })

  it('服务端没有工作集时不补固定背诵入口，计算仍可使用',async()=>{
    const wrapper=mount(TrainingList)
    await flushPromises()
    expect(wrapper.findAll('h2').map(x=>x.text())).toEqual(['背诵学习','工具'])
    expect(wrapper.findAll('.training-v2-card h3').map(x=>x.text())).toEqual(['计算练习'])
    expect(wrapper.text()).toContain('暂无背诵工作集')
    await wrapper.get('.training-v2-action button').trigger('click')
    expect(window.location.search).toContain('view=calc')
    wrapper.unmount()
  })

  it('统一背诵入口显示服务器缓存工作集名称，不加载旧的固定科目',async()=>{
    cacheMocks.loadCatalog.mockResolvedValue({items:[{cursor:1,spaces:[{id:'server-w',name:'服务端自定义工作集',kind:'words',icon:'',color:'',archived:false},{id:'essay-w',name:'申论素材',kind:'words',icon:'',color:'',archived:false}],folders:[],tags:[],links:[],items:[]}]})
    const wrapper=mount(LearningRecite,{props:{directoryOnly:true}})
    await flushPromises()
    expect(wrapper.text()).toContain('服务端自定义工作集')
    expect(wrapper.text()).toMatch(/服务端自定义工作集.*申论素材/s)
    expect(wrapper.text()).not.toContain('政治理论与背诵集')
    expect(apiMocks.reciteSubjects).not.toHaveBeenCalled()
    wrapper.unmount()
  })

  it('常识页可返回专项训练，刷新后保留列表', async () => {
    const wrapper = mountRecite('common')
    await flushPromises()
    expect(wrapper.find('.training-list').exists()).toBe(false)
    await wrapper.get('.lrc-head button').trigger('click')
    expect(window.location.search).toBe('?view=training')
    readLearningRoute()
    expect(learningRoute.view).toBe('training')
    wrapper.unmount()
  })

  it('常识按需加载，空搜索展示空态', async () => {
    window.history.replaceState(null, '', '/client/?view=recite&subject=common')
    const wrapper = mountRecite('common')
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

  it('打开常识时同时保存其他分类，重新进入词库可断网读取', async () => {
    const saved = new Map<string, unknown[]>()
    cacheMocks.saveCatalog.mockImplementation(async (_owner, kind, items) => { saved.set(kind, items) })
    apiMocks.reciteOffline.mockResolvedValueOnce({ library: LIBRARY, common: COMMON, mindmap: MINDMAP, words: { words: WORDS } })
    const first = mountRecite('common')
    await flushPromises()
    first.unmount()
    expect([...saved.keys()]).toEqual(expect.arrayContaining(['recite:common', 'recite:words', 'recite:library', 'recite:mindmap']))
    cacheMocks.loadCatalog.mockImplementation(async (_owner, kind) => ({ items: saved.get(kind) }))
    apiMocks.reciteOffline.mockRejectedValueOnce(new Error('offline'))
    apiMocks.words.mockRejectedValueOnce(new Error('offline'))
    const second = mountRecite('words')
    await flushPromises()
    expect(second.findAll('.lrc-card')).toHaveLength(2)
    second.unmount()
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
