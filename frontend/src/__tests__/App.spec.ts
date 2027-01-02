import { describe, expect, it, beforeEach, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import App from '../App'
import LegacyEditorApp from './fixtures/LegacyEditorApp'
import { state, ui, resetFilters, setSearchScope, stopDraftAutoSave, switchSheet } from '../store'
import { editorNavigationOwner, readNavigation, writeNavigation, type PaperNavigation } from '../features/editor/editor-navigation'
import { saveServerSession } from '../shared/api/server-api'
import { showHome } from '../shared/ui/home-view'
import { editorDisplayType, TYPE_LABEL, TYPE_SHORT } from '../features/editor/paper-store'
import { clearAllLessonDrafts } from '../features/lesson/lesson-draft'
import { visibleEditorJobs } from '../features/editor/editor-jobs'

/**
 * 冒烟测试：不连手机也能验证「打开一组 → 加题 → 发布」这条主链路。
 * 手机端服务由 fetch 打桩代替，断言的是「前端发出去的 JSON 对不对」。
 */

const QUESTION = (stem: string, extra: Record<string, unknown> = {}) => ({
  type: 'single',
  subject: '言语理解',
  material: '',
  images: '',
  stem,
  options: [
    { key: 'A', text: '选项一' },
    { key: 'B', text: '选项二' },
    { key: 'C', text: '选项三' },
    { key: 'D', text: '选项四' },
  ],
  answer: 'B',
  analysis: '',
  knowledge: '',
  difficulty: '',
  region: '',
  source: '',
  year: '',
  score: 1,
  keywords: '',
  ...extra,
})

const SETS = {
  sets: [
    {
      id: 1, title: '2024国考', source: '导入', paperCount: 1, questionCount: 3,
      missingAnswers: 0, editable: true,
      papers: [{ id: 11, name: '行测', questionCount: 3, missingAnswers: 0 }],
    },
  ],
  questionTotal: 3,
  paperTotal: 1,
}

const PAPER = {
  id: 1,
  title: '2024国考',
  questionCount: 3,
  missingAnswers: 0,
  sheets: [
    {
      id: 11,
      name: '行测',
      questions: [
        QUESTION('第一题：没有语病的一项', { id: 101, difficulty: '1' }),
        QUESTION('第二题：同比增加多少', { id: 102, material: '2025年1—2月，总收入5280.0亿元。', subject: '资料分析' }),
        QUESTION('第三题：占比约多少', { id: 103, material: '2025年1—2月，总收入5280.0亿元。', subject: '资料分析' }),
      ],
    },
  ],
}

const VERSIONS = {
  versions: [
    { id: 'v1', title: '2024国考', reason: 'publish', savedAt: 1762000000000, paperCount: 1, questionCount: 2 },
    { id: 'v2', title: '2024国考', reason: 'restore', savedAt: 1761000000000, paperCount: 1, questionCount: 3 },
  ],
}

const RESOURCES = [
  { path: 'images/1/used.png', name: 'used.png', size: 2048, mtime: 1 },
  { path: 'images/1/unused.png', name: 'unused.png', size: 4096, mtime: 2 },
  { path: 'images/1/other.png', name: 'other.png', size: 512, mtime: 3 },
]

const RECORDS = {
  records: [
    {
      id: 7, paperId: 11, name: '行测 · 第 3 次', paperName: '行测', mode: '练习',
      status: 'done', startedAt: 1763000000000, submittedAt: 1763003600000,
      durationSec: 3600, total: 1, answered: 1, correct: 0, partial: 0,
      score: 0, fullScore: 0,
    },
  ],
  total: 1,
}

const RECORD = {
  ...RECORDS.records[0],
  answers: [
    {
      id: 101, no: 1, type: 'single', stem: '第一题：没有语病的一项', material: '',
      options: [{ key: 'A', text: '选项一' }, { key: 'B', text: '选项二' }],
      answer: 'B', analysis: '因为选二', knowledge: '实词', userAnswer: 'A', note: '',
      correct: false, partial: false, pending: false, earned: 0, full: 1,
    },
    {
      id: 102, no: 2, type: 'single', stem: '第二题：收入是多少', material: '2025年1—2月，总收入5280.0亿元。',
      options: [{ key: 'A', text: '选项一' }, { key: 'B', text: '选项二' }],
      answer: 'B', analysis: '按材料读数', knowledge: '现期量', userAnswer: 'B', note: '',
      correct: true, partial: false, pending: false, earned: 1, full: 1,
    },
    {
      id: 103, no: 3, type: 'single', stem: '第三题：占比是多少', material: '2025年1—2月，总收入5280.0亿元。',
      options: [{ key: 'A', text: '选项一' }, { key: 'B', text: '选项二' }],
      answer: 'A', analysis: '比重计算', knowledge: '比重', userAnswer: 'B', note: '',
      correct: false, partial: false, pending: false, earned: 0, full: 1,
    },
  ],
}

let published: any = null
let calls: string[] = []
let resourceDeleted: string[] = []
let migrateCalls: number[] = []
let noteSaved: { questionId: number; note: string }[] = []

function mockFetch(paper = PAPER) {
  published = null
  calls = []
  resourceDeleted = []
  migrateCalls = []
  noteSaved = []
  const fn = vi.fn(async (input: any, init?: RequestInit) => {
    const url = String(input)
    calls.push(url)
    if (url === '/api/recite/subjects') return json({ subjects: [{ id: 'library', title: '政治大纲' }] })
    if (url === '/api/mindmap') return json({ sections: [] })
    if (url.startsWith('/api/papers')) return json(SETS)
    if (url.startsWith('/api/paper')) return json(paper)
    if (url.startsWith('/api/versions')) return json(VERSIONS)
    if (url.startsWith('/api/images/migrate')) {
      const body = JSON.parse(String(init?.body))
      migrateCalls.push(body.setId)
      return json({
        ok: true, sets: 1, questions: 3, updated: 1, moved: 2, reused: 1, missing: 0, orphans: 0,
      })
    }
    if (url.startsWith('/api/resources')) return json({ setId: 1, dir: 'images/1', files: RESOURCES })
    if (url.startsWith('/api/records')) return json(RECORDS)
    if (url.startsWith('/api/record')) return json(RECORD)
    if (url.startsWith('/api/note')) {
      const body = JSON.parse(String(init?.body))
      noteSaved.push(body)
      return json({ ok: true, note: body.note })
    }
    if (url.startsWith('/api/resource')) {
      resourceDeleted.push(new URL(url, 'http://localhost').searchParams.get('p') || '')
      return json({ ok: true, path: resourceDeleted[resourceDeleted.length - 1] })
    }
    if (url.startsWith('/api/publish')) {
      published = JSON.parse(String(init?.body))
      // 发布直接写库，返回值就是最终结果
      return json({
        ok: true, setId: 1, title: published.title, questionCount: 4,
        replaced: false, version: null, papers: [],
      })
    }
    if (url.startsWith('/api/img')) return new Response('', { status: 404 })
    return json({ error: 'unexpected ' + url }, 404)
  })
  vi.stubGlobal('fetch', fn)
  return fn
}

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  })
}

if (!HTMLDialogElement.prototype.showModal) { HTMLDialogElement.prototype.showModal=function(){this.open=true}; HTMLDialogElement.prototype.close=function(){this.open=false} }
// The fixtures share Vue's module-level store, including drafts. Start every independent
// case with a fresh browser storage and state; in-case navigation must still preserve drafts.
const initialState = JSON.stringify(state)
const initialUi = JSON.stringify(ui)
beforeEach(() => {
  stopDraftAutoSave()
  localStorage.clear()
  sessionStorage.clear()
  Object.assign(state, JSON.parse(initialState))
  Object.assign(ui, JSON.parse(initialUi))
  clearAllLessonDrafts()
  resetFilters()
  setSearchScope('paper')
  showHome.value = false
  history.replaceState(null, '', '?view=editor')
  Element.prototype.scrollIntoView = () => {}
  // jsdom 默认 1024 宽会触发窄屏逻辑（自动收起预览），这里按常见桌面宽度跑
  Object.defineProperty(window, 'innerWidth', { configurable: true, writable: true, value: 1440 })
  ui.modal = null
  ui.busy = false
  mockFetch()
})

async function fillNewQuestion(wrapper: ReturnType<typeof mount>) {
  const card = wrapper.get(`.qcard[data-uid="${state.focused}"]`)
  await card.get('textarea[aria-label="题干"]').setValue('新增题干')
  await card.get('textarea[aria-label="选项 A"]').setValue('甲')
  await card.get('textarea[aria-label="选项 B"]').setValue('乙')
}

describe('局域网题库编辑器', () => {
  it('主页展示统计，点击标题返回主页', async () => {
    showHome.value = true
    history.replaceState(null, '', location.pathname)
    const wrapper = mount(LegacyEditorApp, { attachTo: document.body })
    await flushPromises()
    try {
      expect(wrapper.find('[data-tool="paperStats"]').exists()).toBe(false)
      expect(wrapper.find('.qcard').exists()).toBe(false)
      expect(wrapper.find('.sidebar').exists()).toBe(false)
      expect(wrapper.find('.rail .rail-item.on').exists()).toBe(false)
      expect(wrapper.findAll('.stats-metrics button')).toHaveLength(4)
      await wrapper.get('[title^="套卷：拉出"]').trigger('click')
      expect(wrapper.find('.sidebar').exists()).toBe(true)
      expect(wrapper.find('.editor-stats').exists()).toBe(false)
      await wrapper.get('.brand').trigger('click')
      expect(wrapper.find('.home-layout .sidebar').exists()).toBe(false)
      expect(wrapper.find('.home-layout.sets-open').exists()).toBe(false)
      await wrapper.get('[title^="编辑：题目列表"]').trigger('click')
      expect(wrapper.find('.local-stats').exists()).toBe(false)
      await wrapper.get('.brand').trigger('click')
      expect(wrapper.find('.local-stats').exists()).toBe(true)
      expect(wrapper.find('.sidebar').exists()).toBe(false)
      expect(wrapper.find('.rail .rail-item.on').exists()).toBe(false)
    } finally {
      wrapper.unmount()
    }
  })
  it('仅顶部切换题库与背诵，背诵模式不保留空工具栏', async () => {
    const wrapper = mount(LegacyEditorApp, { attachTo: document.body })
    await flushPromises()
    try {
      expect(wrapper.findAll('.mode-seg button').map(button => button.text())).toEqual(['题库', '背诵'])
      expect(wrapper.get('.rail .rl').text()).toBe('套卷')
      expect(wrapper.findAll('.rail .rl').map(item => item.text())).not.toContain('背诵')
      await wrapper.findAll('.mode-seg button')[1].trigger('click')
      await flushPromises()
      expect(wrapper.find('.recite-nav').exists()).toBe(false)
      expect(wrapper.get('[role="status"]').text()).toContain('工作集')
      expect(wrapper.get('.mode-seg .on').text()).toBe('背诵')
    } finally {
      state.mode = 'paper'
      wrapper.unmount()
    }
  })

  it('编辑器预览仅保留答案解析与卷面预览，不再出现试答入口', async () => {
    const wrapper = mount(LegacyEditorApp, { attachTo: document.body })
    await flushPromises()
    expect(wrapper.findAll('.ptab').map(b => b.text())).toEqual(['答案解析', '卷面预览'])
    expect(wrapper.find('.trial-pane').exists()).toBe(false)
    await wrapper.findAll('.ptab').find(b => b.text() === '卷面预览')!.trigger('click')
    expect(state.pane).toBe('preview')
    await wrapper.findAll('.ptab').find(b => b.text() === '答案解析')!.trigger('click')
    expect(state.pane).toBe('answer')
    wrapper.unmount()
  })
  it('卷面预览显示当前草稿，不显示禁用题，切回解析保留编辑内容', async () => {
    const wrapper = mount(LegacyEditorApp, { attachTo: document.body })
    await flushPromises()
    const questions = state.paper!.sheets[0].questions
    questions[0].stem = '草稿专用题干'
    questions[1].disabled = true
    await wrapper.findAll('.ptab').find(b => b.text() === '卷面预览')!.trigger('click')
    expect(wrapper.findAll('.pv-q')).toHaveLength(2)
    expect(wrapper.find('.preview .pp-split').exists()).toBe(false)
    expect(wrapper.find('.preview .paper-dock').exists()).toBe(false)
    expect(wrapper.get('.pv-q').text()).toContain('草稿专用题干')
    await wrapper.findAll('.ptab').find(b => b.text() === '答案解析')!.trigger('click')
    expect(state.paper!.sheets[0].questions[0].stem).toBe('草稿专用题干')
    wrapper.unmount()
  })

  it('打开第一组，渲染题目列表与答案解析', async () => {
    const wrapper = mount(LegacyEditorApp, { attachTo: document.body })
    await flushPromises()

    expect(wrapper.text()).toContain('2024国考')
    expect(wrapper.findAll('.qcard')).toHaveLength(3)
    // 材料组：两道题共用一段材料，预览里只出现一次，且材料与两道小题收在同一个组里
    expect(wrapper.findAll('.pv-q')).toHaveLength(3)
    expect(wrapper.findAll('.pv-mat')).toHaveLength(1)
    expect(wrapper.findAll('.pv-group')).toHaveLength(1)
    expect(wrapper.findAll('.pv-group .pv-q')).toHaveLength(2)
    // 编辑器右栏是窄栏：资料题上下排，不分屏（分屏只在整页查看里）
    expect(wrapper.find('.pv-group').classes()).not.toContain('split')
    expect(wrapper.find('.pv-mat .mh').text()).toContain('第 2–3 题')
    expect(wrapper.find('.pv-mat .mh').text()).toContain('2 小题共用')
    expect(wrapper.text()).toContain('第一题：没有语病的一项')
    wrapper.unmount()
  })

  it('缺答案徽标不会误用整页空态样式覆盖题目操作区', async () => {
    const wrapper = mount(LegacyEditorApp, { attachTo: document.body })
    await flushPromises()
    const question = state.paper!.sheets[0].questions[0]
    question.answer = ''
    await wrapper.vm.$nextTick()

    const badge = wrapper.find('.qcard .ans.empty')
    expect(badge.exists()).toBe(true)
    expect(badge.element.tagName).toBe('SPAN')
    expect(badge.classes()).not.toContain('empty-state')
    expect(wrapper.find('.empty-state').exists()).toBe(false)
    const lesson = wrapper.find('.qcard .lesson-head')
    expect(lesson.exists()).toBe(true)
    expect(lesson.isVisible()).toBe(true)
    wrapper.unmount()
  })

  it('资料带的题：点「收起」只收材料正文，小题留在原处', async () => {
    const wrapper = mount(LegacyEditorApp, { attachTo: document.body })
    await flushPromises()

    const mat = wrapper.find('.pv-mat')
    expect(mat.classes()).not.toContain('collapsed')
    await wrapper.find('.pv-mat .mfold').trigger('click')
    expect(wrapper.find('.pv-mat').classes()).toContain('collapsed')
    // 收起来的是材料，不是整组：两道小题还在
    expect(wrapper.findAll('.pv-group .pv-q')).toHaveLength(2)
    wrapper.unmount()
  })

  it('切到材料模式：同一材料的小题收进一个材料块，独立题单独列出', async () => {
    const wrapper = mount(LegacyEditorApp, { attachTo: document.body })
    await flushPromises()

    await wrapper.find('[data-view="material"]').trigger('click')
    await flushPromises()

    expect(wrapper.findAll('.mat-block')).toHaveLength(1)
    expect(wrapper.findAll('.mat-solo')).toHaveLength(1)
    expect(wrapper.find('.mat-block .mb-meta').text()).toContain('第 2–3 题')
    expect(wrapper.find('.mat-block .mb-subhead').text()).toContain('小题 2 道')
    expect(wrapper.findAll('.mat-block .qcard')).toHaveLength(2)
    // 材料只维护一份，输入框里就是组内共用的那段
    expect((wrapper.find('.mb-text').element as HTMLTextAreaElement).value)
      .toBe('2025年1—2月，总收入5280.0亿元。')
    wrapper.unmount()
  })

  it('材料模式下「＋ 加小题」：新题自动共用材料，发布时逐题写入', async () => {
    const wrapper = mount(LegacyEditorApp, { attachTo: document.body })
    await flushPromises()

    await wrapper.find('[data-view="material"]').trigger('click')
    await flushPromises()

    const add = wrapper.findAll('.mat-block button').find((b) => b.text().includes('＋ 加小题'))
    expect(add).toBeTruthy()
    await add!.trigger('click')
    await flushPromises()

    expect(wrapper.findAll('.mat-block .qcard')).toHaveLength(3)
    expect(wrapper.find('.mat-block .mb-subhead').text()).toContain('小题 3 道')
    await fillNewQuestion(wrapper)

    const publishBtn = wrapper.findAll('button').find((b) => b.text().includes('发布到题库'))
    await publishBtn!.trigger('click')
    await flushPromises()

    const questions = published.sheets[0].questions
    expect(questions).toHaveLength(4)
    // 新加的小题落在材料组末尾，材料与组内其他题完全一致
    expect(questions[3].material).toBe('2025年1—2月，总收入5280.0亿元。')
    wrapper.unmount()
  })

  it('材料模式下改材料正文，组内每道小题一起更新', async () => {
    const wrapper = mount(LegacyEditorApp, { attachTo: document.body })
    await flushPromises()

    await wrapper.find('[data-view="material"]').trigger('click')
    await flushPromises()

    await wrapper.find('.mb-text').setValue('新的材料正文')
    await flushPromises()

    const publishBtn = wrapper.findAll('button').find((b) => b.text().includes('发布到题库'))
    await publishBtn!.trigger('click')
    await flushPromises()

    const questions = published.sheets[0].questions
    expect(questions[0].material).toBe('')
    expect(questions[1].material).toBe('新的材料正文')
    expect(questions[2].material).toBe('新的材料正文')
    wrapper.unmount()
  })

  it('材料模式下清空材料正文时输入框不会当场消失，可以接着重写', async () => {
    const wrapper = mount(LegacyEditorApp, { attachTo: document.body })
    await flushPromises()

    await wrapper.find('[data-view="material"]').trigger('click')
    await flushPromises()

    await wrapper.find('.mb-text').setValue('')
    await flushPromises()
    // 重写材料时通常先全选删掉：此时组不能立刻解散，否则输入框和焦点一起没了
    expect(wrapper.find('.mb-text').exists()).toBe(true)

    await wrapper.find('.mb-text').setValue('重写后的材料')
    await flushPromises()

    const publishBtn = wrapper.findAll('button').find((b) => b.text().includes('发布到题库'))
    await publishBtn!.trigger('click')
    await flushPromises()

    const questions = published.sheets[0].questions
    expect(questions[1].material).toBe('重写后的材料')
    expect(questions[2].material).toBe('重写后的材料')
    wrapper.unmount()
  })

  it('材料正文留空并失焦后，这一组解散、小题回到独立题', async () => {
    const wrapper = mount(LegacyEditorApp, { attachTo: document.body })
    await flushPromises()

    await wrapper.find('[data-view="material"]').trigger('click')
    await flushPromises()

    await wrapper.find('.mb-text').setValue('')
    await wrapper.find('.mb-text').trigger('blur')
    await flushPromises()

    expect(wrapper.findAll('.mat-block')).toHaveLength(0)
    expect(wrapper.findAll('.mat-solo')).toHaveLength(3)
    wrapper.unmount()
  })

  it('材料删空后不失焦直接发布，发布后按最新内容重算分组', async () => {
    const wrapper = mount(LegacyEditorApp, { attachTo: document.body })
    await flushPromises()

    await wrapper.find('[data-view="material"]').trigger('click')
    await flushPromises()

    await wrapper.find('.mb-text').setValue('')
    // 不点别处、不失焦，直接点发布（对应 Ctrl+S 的场景）
    const publishBtn = wrapper.findAll('button').find((b) => b.text().includes('发布到题库'))
    await publishBtn!.trigger('click')
    await flushPromises()

    expect(wrapper.findAll('.mat-block')).toHaveLength(0)
    expect(wrapper.findAll('.mat-solo')).toHaveLength(3)
    const questions = published.sheets[0].questions
    expect(questions[1].material).toBe('')
    expect(questions[2].material).toBe('')
    wrapper.unmount()
  })

  it('材料模式下连续输入不会被旧值回写', async () => {
    const wrapper = mount(LegacyEditorApp, { attachTo: document.body })
    await flushPromises()

    await wrapper.find('[data-view="material"]').trigger('click')
    await flushPromises()

    const ta = wrapper.find('.mb-text')
    await ta.setValue('甲')
    await wrapper.find('.mb-text').setValue('甲乙')
    await wrapper.find('.mb-text').setValue('甲乙丙')
    await flushPromises()

    expect((wrapper.find('.mb-text').element as HTMLTextAreaElement).value).toBe('甲乙丙')

    const publishBtn = wrapper.findAll('button').find((b) => b.text().includes('发布到题库'))
    await publishBtn!.trigger('click')
    await flushPromises()
    const questions = published.sheets[0].questions
    expect(questions[1].material).toBe('甲乙丙')
    expect(questions[2].material).toBe('甲乙丙')
    wrapper.unmount()
  })

  it('材料模式下改材料，右侧答案解析同步更新', async () => {
    const wrapper = mount(LegacyEditorApp, { attachTo: document.body })
    await flushPromises()

    await wrapper.find('[data-view="material"]').trigger('click')
    await flushPromises()
    expect(wrapper.find('.pv-mat').text()).toContain('总收入5280')

    await wrapper.find('.mb-text').setValue('新的材料正文')
    await flushPromises()
    expect(wrapper.find('.pv-mat').text()).toContain('新的材料正文')

    // 删空时右侧按数据实时去掉材料，左侧块保留到失焦
    await wrapper.find('.mb-text').setValue('')
    await flushPromises()
    expect(wrapper.find('.pv-mat').exists()).toBe(false)
    expect(wrapper.find('.mat-block').exists()).toBe(true)
    wrapper.unmount()
  })

  it('材料块的排版预览随材料编辑实时更新', async () => {
    const wrapper = mount(LegacyEditorApp, { attachTo: document.body })
    await flushPromises()

    await wrapper.find('[data-view="material"]').trigger('click')
    await flushPromises()

    const previewBtn = wrapper.findAll('.mat-block button').find((b) => b.text().includes('排版预览'))
    await previewBtn!.trigger('click')
    await flushPromises()
    expect(wrapper.find('.mb-preview').text()).toContain('总收入5280')

    await wrapper.find('.mb-text').setValue('| 项目 | 金额 |\n| --- | --- |\n| 收入 | 100 |')
    await flushPromises()
    expect(wrapper.find('.mb-preview').find('table').exists()).toBe(true)
    wrapper.unmount()
  })

  it('材料模式下点小题卡片，右侧答案解析滚到并高亮同一题', async () => {
    const scrolled: Element[] = []
    Element.prototype.scrollIntoView = function (this: Element) { scrolled.push(this) }

    const wrapper = mount(LegacyEditorApp, { attachTo: document.body })
    await flushPromises()

    await wrapper.find('[data-view="material"]').trigger('click')
    await flushPromises()

    scrolled.length = 0
    // 组内第二道小题（第 3 题）默认折叠，点标题等于选中它
    const cards = wrapper.findAll('.mat-block .qcard .qhead')
    await cards[1].trigger('click')
    await flushPromises()

    expect(wrapper.find('.pv-q.focus').text()).toContain('第三题')
    expect(scrolled.some((el) => el.classList.contains('pv-q'))).toBe(true)
    wrapper.unmount()
  })

  it('材料模式下可以切回题目列表，材料组头仍然只在组首出现一次', async () => {
    const wrapper = mount(LegacyEditorApp, { attachTo: document.body })
    await flushPromises()

    await wrapper.find('[data-view="material"]').trigger('click')
    await flushPromises()
    await wrapper.find('[data-view="list"]').trigger('click')
    await flushPromises()

    expect(wrapper.findAll('.group-head')).toHaveLength(1)
    expect(wrapper.findAll('.qcard')).toHaveLength(3)
    wrapper.unmount()
  })

  it('左侧选中题目时，右侧答案解析跟着滚到同一题', async () => {
    const scrolled: Element[] = []
    Element.prototype.scrollIntoView = function (this: Element) { scrolled.push(this) }

    const wrapper = mount(LegacyEditorApp, { attachTo: document.body })
    await flushPromises()

    scrolled.length = 0
    // 第 3 题初始是折叠的，点它的标题等于选中这一题
    await wrapper.findAll('.qcard .qhead')[2].trigger('click')
    await flushPromises()

    const hit = scrolled.find((el) => el.classList.contains('pv-q'))
    expect(hit).toBeTruthy()
    expect(hit!.textContent).toContain('第三题')
    // 预览里同一题也要高亮
    expect(wrapper.find('.pv-q.focus').text()).toContain('第三题')
    wrapper.unmount()
  })

  it('按一级 / 二级题型、作答形式筛选，选项里带各分类的题数', async () => {
    const wrapper = mount(LegacyEditorApp, { attachTo: document.body })
    await flushPromises()

    // 工具栏：检索范围 + 状态 / 作答形式 / 一级 / 二级 / 难度五个筛选项
    const selects = wrapper.findAll('.toolbar select')
    expect(selects).toHaveLength(6)

    // 一级题型选项从当前这卷的 subject 归一后现算：言语理解 1 题、资料分析 2 题
    const subjects = selects[3].findAll('option').map((o) => o.text())
    expect(subjects).toContain('言语理解（1）')
    expect(subjects).toContain('资料分析（2）')

    // 二级题型取知识点，这卷都没填 → 合成一项「未填二级」
    const topics = selects[4].findAll('option').map((o) => o.text())
    expect(topics).toContain('未填二级（3）')

    // 难度下拉带计数：第一题标了「易」，其余未标
    const difficulty = selects[5].findAll('option').map((o) => o.text())
    expect(difficulty).toContain('易（1）')
    expect(difficulty).toContain('未标（2）')

    // 题库概览：总题量、难度分布与缺项一眼可见
    const overview = wrapper.find('.bank-overview')
    expect(overview.text()).toContain('共 3 题')
    expect(overview.text()).toContain('易 1')
    expect(overview.text()).toContain('缺解析 3')

    // 点概览里的难度直接套筛选
    const easyChip = overview.findAll('.ov-chip').find((b) => b.text().includes('易'))
    expect(easyChip).toBeTruthy()
    await easyChip!.trigger('click')
    await flushPromises()
    expect(wrapper.findAll('.qcard')).toHaveLength(1)
    await easyChip!.trigger('click')
    await flushPromises()
    expect(wrapper.findAll('.qcard')).toHaveLength(3)

    // 作答形式下拉也带题数
    const types = selects[2].findAll('option').map((o) => o.text())
    expect(types).toContain('单选（3）')

    await selects[3].setValue('资料分析')
    await flushPromises()
    expect(wrapper.findAll('.qcard')).toHaveLength(2)
    expect(wrapper.text()).toContain('筛出 2 / 3 题')
    // 二级候选跟着一级收窄
    expect(selects[4].findAll('option').map((o) => o.text())).toContain('未填二级（2）')

    const clear = wrapper.findAll('button').find((b) => b.text() === '清除筛选')
    expect(clear).toBeTruthy()
    await clear!.trigger('click')
    await flushPromises()
    expect(wrapper.findAll('.qcard')).toHaveLength(3)
    wrapper.unmount()
  })

  it('工作表竖排成列表，不提供「全部」这种合并项', async () => {
    const wrapper = mount(LegacyEditorApp, { attachTo: document.body })
    await flushPromises()

    const items = wrapper.findAll('.sb-item')
    expect(items).toHaveLength(1)
    expect(items[0].text()).toContain('行测')
    expect(items[0].text()).toContain('3')
    // 一份一份列出来，不给「全部工作表」这种把多卷并在一起的选项
    expect(wrapper.find('.sheetbar').text()).not.toContain('全部')
    wrapper.unmount()
  })

  it('加一道题后发布，JSON 里带上新题', async () => {
    const wrapper = mount(LegacyEditorApp, { attachTo: document.body })
    await flushPromises()

    const addBtn = wrapper.findAll('button').find((b) => b.text().includes('＋ 新题'))
    expect(addBtn).toBeTruthy()
    await addBtn!.trigger('click')
    await flushPromises()
    expect(wrapper.findAll('.qcard')).toHaveLength(4)
    await fillNewQuestion(wrapper)

    const publishBtn = wrapper.findAll('button').find((b) => b.text().includes('发布到题库'))
    await publishBtn!.trigger('click')
    await flushPromises()

    expect(published).toBeTruthy()
    expect(published.title).toBe('2024国考')
    expect(published.sheets[0].name).toBe('行测')
    // 卷 id 要随发布带回去：服务端按它认出「还是那卷」，记录不用搬家
    expect(published.sheets[0].id).toBe(11)
    expect(published.sheets[0].questions).toHaveLength(4)
    // 前端临时字段不能带到手机端
    expect(published.sheets[0].questions[0]._uid).toBeUndefined()
    wrapper.unmount()
  })

  it('题目全选后可以批量隐藏和恢复', async () => {
    const wrapper = mount(LegacyEditorApp, { attachTo: document.body })
    await flushPromises()
    const click = async (text: string) => {
      if (text.startsWith('批量')) {
        await wrapper.get('[data-batch-menu]').trigger('click')
        ;[...document.querySelectorAll<HTMLButtonElement>('.action-menu button')].find(b => b.textContent === text)!.click()
        await flushPromises()
      } else await wrapper.findAll('button').find(b => b.text() === text)!.trigger('click')
    }
    try {
      await click('全选当前筛选')
      await click('批量隐藏')
      expect(wrapper.findAll('.qcard.disabled')).toHaveLength(3)
      await click('全选当前筛选')
      await click('批量显示')
      expect(wrapper.findAll('.qcard.disabled')).toHaveLength(0)
    } finally { wrapper.unmount() }
  })

  it('「隐藏」不是删除：题留在列表里置灰，发布时带着 disabled 回传', async () => {
    const wrapper = mount(LegacyEditorApp, { attachTo: document.body })
    await flushPromises()

    const first = wrapper.findAll('.qcard')[0]
    const rightClick = new MouseEvent('contextmenu', {bubbles:true, cancelable:true})
    first.element.dispatchEvent(rightClick)
    expect(rightClick.defaultPrevented).toBe(true)
    await flushPromises()
    const disableBtn = [...document.querySelectorAll<HTMLButtonElement>('.action-menu button')].find(b => b.textContent === '隐藏')
    expect(disableBtn).toBeTruthy()
    const menu = document.querySelector('.action-menu')!
    expect(menu.textContent).not.toMatch(/全选|批量|上移/)
    expect(menu.querySelector(':disabled')).toBeNull()
    disableBtn!.click()
    await flushPromises()

    // 卡片没消失，只是标成禁用
    expect(wrapper.findAll('.qcard')).toHaveLength(3)
    expect(wrapper.findAll('.qcard')[0].classes()).toContain('disabled')
    expect(wrapper.findAll('.qcard')[0].text()).toContain('已隐藏')

    const publishBtn = wrapper.findAll('button').find((b) => b.text().includes('发布到题库'))
    await publishBtn!.trigger('click')
    await flushPromises()

    // 三道题都还在，第一道带 disabled=true 和原 id
    expect(published.sheets[0].questions).toHaveLength(3)
    expect(published.sheets[0].questions[0].id).toBe(101)
    expect(published.sheets[0].questions[0].disabled).toBe(true)
    wrapper.unmount()
  })

  it('版本面板列出历史版本，标注是发布前还是回滚前的存档', async () => {
    const wrapper = mount(LegacyEditorApp, { attachTo: document.body })
    await flushPromises()

    const tab = wrapper.findAll('button').find((b) => b.text().includes('版本'))
    expect(tab).toBeTruthy()
    await tab!.trigger('click')
    await flushPromises()

    expect(wrapper.findAll('.ver-item')).toHaveLength(2)
    expect(wrapper.text()).toContain('发布前存档')
    expect(wrapper.text()).toContain('回滚前存档')
    wrapper.unmount()
  })

  it('资源页签：按组编号列出图片，标出未引用与缺失，可删图', async () => {
    const wrapper = mount(LegacyEditorApp, { attachTo: document.body })
    await flushPromises()

    // 第 1 题引用一张已有的图、一张手机里没有的图
    state.paper!.sheets[0].questions[0].stem +=
      '\n![x](images/1/used.png)\n![y](images/1/gone.png)'

    await wrapper.find('[data-tool-tab="resource"]').trigger('click')
    await flushPromises()

    expect(wrapper.findAll('.res-item')).toHaveLength(3)
    expect(wrapper.find('.res-total').text()).toContain('共 3 张')
    expect(wrapper.find('.res-total').text()).toContain('引用 2 次')
    expect(wrapper.text()).toContain('引用 1 次')
    expect(wrapper.text()).toContain('未引用')
    expect(wrapper.find('.res-missing').text()).toContain('images/1/gone.png')

    const unused = wrapper.findAll('.res-item').find((n) => n.text().includes('unused.png'))!
    const del = unused.findAll('button').find((b) => b.text() === '删')!
    await del.trigger('click')
    await flushPromises()

    const confirm = wrapper.findAll('button').find((b) => b.text() === '删图')
    expect(confirm).toBeTruthy()
    await confirm!.trigger('click')
    await flushPromises()

    expect(resourceDeleted).toEqual(['images/1/unused.png'])
    expect(wrapper.findAll('.res-item')).toHaveLength(2)
    wrapper.unmount()
  })

  it('资源页签：可以把老的散图整理进本组目录', async () => {
    const wrapper = mount(LegacyEditorApp, { attachTo: document.body })
    await flushPromises()

    await wrapper.find('[data-tool-tab="resource"]').trigger('click')
    await flushPromises()

    const btn = wrapper.findAll('button').find((b) => b.text() === '整理图片')
    expect(btn).toBeTruthy()
    await btn!.trigger('click')
    await flushPromises()

    const confirm = wrapper.findAll('button').find((b) => b.text() === '开始整理')
    expect(confirm).toBeTruthy()
    await confirm!.trigger('click')
    await flushPromises()

    expect(migrateCalls).toEqual([1])
    expect(wrapper.text()).toContain('搬了 2 张')
    wrapper.unmount()
  })

  it('删除不再发到手机等确认，确认后直接执行', async () => {
    const wrapper = mount(LegacyEditorApp, { attachTo: document.body })
    await flushPromises()

    const del = wrapper.findAll('.side-item .ops button').find((b) => b.text() === '删除')
    expect(del).toBeTruthy()
    await del!.trigger('click')
    await flushPromises()

    // 确认框只说后果，不再出现「发到手机确认 / 等手机上点确认」
    expect(wrapper.text()).toContain('练习记录、收藏和笔记会保留')
    expect(wrapper.text()).not.toContain('发到手机确认')
    expect(wrapper.text()).not.toContain('等手机上点')

    await wrapper.find('.modal .primary').trigger('click')
    await flushPromises()

    // 没有服务端会话时给出明确原因，而不是挂一条等不到的请求
    expect(calls.some((u) => u.includes('/api/delete'))).toBe(false)
    expect(wrapper.text()).toContain('删除题库组要先登录服务器')
    wrapper.unmount()
  })

  it('题干为空时发布会被拦下（本地校验给出错误）', async () => {
    const wrapper = mount(LegacyEditorApp, { attachTo: document.body })
    await flushPromises()

    const addBtn = wrapper.findAll('button').find((b) => b.text().includes('＋ 新题'))
    await addBtn!.trigger('click')
    await flushPromises()

    await wrapper.findAll('button').find(b => b.text().includes('发布到题库'))!.trigger('click')
    await flushPromises()
    expect(published).toBeFalsy()
    expect(wrapper.text()).toContain('题干为空')
    wrapper.unmount()
  })

  it('分组板：材料组、未分组池与统计一览', async () => {
    const wrapper = mount(LegacyEditorApp, { attachTo: document.body })
    await flushPromises()

    await wrapper.find('[data-view="board"]').trigger('click')
    await flushPromises()

    expect(wrapper.findAll('.bgroup')).toHaveLength(1)
    expect(wrapper.findAll('.btile')).toHaveLength(3)
    expect(wrapper.findAll('.board-pool .btile')).toHaveLength(1)
    expect(wrapper.find('.board-stats').text()).toContain('材料组')
    expect(wrapper.find('.board-stats').text()).toContain('未分组')
    expect(wrapper.find('.bgroup .bg-material').text()).toContain('总收入5280')
    wrapper.unmount()
  })

  it('分组板：勾选题目后批量并入材料组，材料逐题写入', async () => {
    const wrapper = mount(LegacyEditorApp, { attachTo: document.body })
    await flushPromises()

    await wrapper.find('[data-view="board"]').trigger('click')
    await flushPromises()

    await wrapper.find('.board-pool .btile input[type="checkbox"]').setValue(true)
    await flushPromises()
    expect(wrapper.find('.board-batch').text()).toContain('已选 1 题')

    await wrapper.find('.board-batch select').setValue('1')
    await flushPromises()

    expect(wrapper.findAll('.bgroup .btile')).toHaveLength(3)
    expect(wrapper.findAll('.board-pool .btile')).toHaveLength(0)
    expect(wrapper.find('.board-batch').exists()).toBe(false)

    const publishBtn = wrapper.findAll('button').find((b) => b.text().includes('发布到题库'))
    await publishBtn!.trigger('click')
    await flushPromises()

    const questions = published.sheets[0].questions
    // 拖进组尾：第三题带上同一段材料，卷面上仍连续
    expect(questions[2].stem).toBe('第一题：没有语病的一项')
    expect(questions[2].material).toBe('2025年1—2月，总收入5280.0亿元。')
    wrapper.unmount()
  })

  it('分组板：拖题进材料块即并入，拖回未分组池即移出', async () => {
    const wrapper = mount(LegacyEditorApp, { attachTo: document.body })
    await flushPromises()

    await wrapper.find('[data-view="board"]').trigger('click')
    await flushPromises()

    await wrapper.find('.board-pool .btile').trigger('dragstart')
    await wrapper.find('.bgroup').trigger('drop')
    await flushPromises()
    expect(wrapper.findAll('.bgroup .btile')).toHaveLength(3)
    expect(wrapper.findAll('.board-pool .btile')).toHaveLength(0)

    await wrapper.findAll('.bgroup .btile')[0].trigger('dragstart')
    await wrapper.find('.board-pool').trigger('drop')
    await flushPromises()
    expect(wrapper.findAll('.board-pool .btile')).toHaveLength(1)

    const publishBtn = wrapper.findAll('button').find((b) => b.text().includes('发布到题库'))
    await publishBtn!.trigger('click')
    await flushPromises()

    const questions = published.sheets[0].questions
    const movedOut = questions.find((q: any) => q.stem === '第二题：同比增加多少')
    expect(movedOut.material).toBe('')
    wrapper.unmount()
  })

  it('分组板：点题目选中后右侧预览显示同一题详情', async () => {
    const wrapper = mount(LegacyEditorApp, { attachTo: document.body })
    await flushPromises()

    await wrapper.find('[data-view="board"]').trigger('click')
    await flushPromises()

    // 前面的用例可能把右栏切到「记录」，先切回答案解析
    state.pane = 'answer'
    await flushPromises()

    await wrapper.find('.board-pool .btile').trigger('click')
    await flushPromises()

    const focused = wrapper.find('.pv-q.focus')
    expect(focused.exists()).toBe(true)
    expect(focused.text()).toContain('第一题：没有语病的一项')
    expect(wrapper.findAll('.bgroup .btile')).toHaveLength(2)
    wrapper.unmount()
  })

  it('拖动预览左侧的分隔条可以调整预览宽度，且有上下限', async () => {
    const wrapper = mount(LegacyEditorApp, { attachTo: document.body })
    await flushPromises()

    const split = wrapper.find('.pane-split')
    expect(split.exists()).toBe(true)

    // jsdom 没有布局：面板实测宽度是 0，按默认 360 起算；左拖 200 像素 → 560
    split.element.dispatchEvent(new MouseEvent('pointerdown', { clientX: 1000, button: 0, bubbles: true }))
    window.dispatchEvent(new MouseEvent('pointermove', { clientX: 800 }))
    await flushPromises()
    expect(wrapper.find('.layout').attributes('style')).toContain('--preview-w: 560px')
    expect(document.body.classList.contains('pane-dragging')).toBe(true)

    // 拖过头也不让预览把编辑区挤没，右边限住
    window.dispatchEvent(new MouseEvent('pointermove', { clientX: 2000 }))
    await flushPromises()
    expect(wrapper.find('.layout').attributes('style')).toContain('--preview-w: 280px')

    window.dispatchEvent(new MouseEvent('pointerup'))
    await flushPromises()
    expect(document.body.classList.contains('pane-dragging')).toBe(false)
    wrapper.unmount()
  })

  it('题目列表：拖动把手可以把题插到别的题前 / 后', async () => {
    const wrapper = mount(LegacyEditorApp, { attachTo: document.body })
    await flushPromises()
    // 前面的用例可能把编辑区停在分组板，先切回题目列表
    await wrapper.find('[data-view="list"]').trigger('click')
    await flushPromises()

    expect(wrapper.findAll('.qcard .qgrip')).toHaveLength(3)

    // 第 1 题拖到第 3 题下半区 = 插到它后面；落进材料组就跟着共用同一段材料
    await wrapper.findAll('.qcard .qgrip')[0].trigger('dragstart')
    await wrapper.findAll('.qwrap')[2].trigger('dragover', { clientY: 10 })
    expect(wrapper.findAll('.qwrap')[2].classes()).toContain('drop-after')
    await wrapper.findAll('.qwrap')[2].trigger('drop', { clientY: 10 })
    await flushPromises()

    const stems = wrapper.findAll('.qcard .stem-preview').map((n) => n.text())
    expect(stems[0]).toContain('第二题：同比增加多少')
    expect(stems[2]).toContain('第一题：没有语病的一项')
    // 变成材料组最后一题：组从第 1 题起，三题共用
    expect(wrapper.find('.gh-count').text()).toContain('3 题共用')
    wrapper.unmount()
  })

  it('题目列表：把题拖到材料组头上即并入该材料', async () => {
    const wrapper = mount(LegacyEditorApp, { attachTo: document.body })
    await flushPromises()
    await wrapper.find('[data-view="list"]').trigger('click')
    await flushPromises()

    await wrapper.findAll('.qcard .qgrip')[0].trigger('dragstart')
    await wrapper.find('.group-head').trigger('dragover')
    expect(wrapper.find('.group-head').classes()).toContain('drop-on')

    await wrapper.find('.group-head').trigger('drop')
    await flushPromises()

    expect(wrapper.find('.gh-count').text()).toContain('第 1–3 题')
    expect(wrapper.find('.gh-count').text()).toContain('3 题共用')

    const publishBtn = wrapper.findAll('button').find((b) => b.text().includes('发布到题库'))
    await publishBtn!.trigger('click')
    await flushPromises()

    const questions = published.sheets[0].questions
    expect(questions[2].stem).toBe('第一题：没有语病的一项')
    expect(questions[2].material).toBe('2025年1—2月，总收入5280.0亿元。')
    wrapper.unmount()
  })

  it('材料模式不显示排序把手（拖动会和选字冲突）', async () => {
    const wrapper = mount(LegacyEditorApp, { attachTo: document.body })
    await flushPromises()

    await wrapper.find('[data-view="material"]').trigger('click')
    await flushPromises()

    expect(wrapper.findAll('.qcard').length).toBeGreaterThan(0)
    expect(wrapper.findAll('.qgrip')).toHaveLength(0)
    wrapper.unmount()
  })

  it('窄窗口默认收起预览，可手动展开', async () => {
    Object.defineProperty(window, 'innerWidth', { configurable: true, writable: true, value: 900 })
    const wrapper = mount(LegacyEditorApp, { attachTo: document.body })
    await flushPromises()

    expect(wrapper.find('.layout').classes()).toContain('no-preview')
    expect(wrapper.find('.preview').exists()).toBe(false)
    expect(wrapper.find('.preview-fab').exists()).toBe(true)

    await wrapper.find('.preview-fab').trigger('click')
    await flushPromises()
    expect(wrapper.find('.layout').classes()).not.toContain('no-preview')
    expect(wrapper.find('.preview').exists()).toBe(true)

    wrapper.unmount()
    Object.defineProperty(window, 'innerWidth', { configurable: true, writable: true, value: 1440 })
  })

  it('右栏能把当前页整页打开：新标签页带上组 / 卷 / 页签', async () => {
    const opened: string[] = []
    const spy = vi.spyOn(window, 'open').mockImplementation(((url: string) => {
      opened.push(url)
      return null
    }) as unknown as typeof window.open)

    const wrapper = mount(LegacyEditorApp, { attachTo: document.body })
    await flushPromises()

    // 右栏只剩答案解析 / 记录两页，两页都有整页版
    state.pane = 'answer'
    await flushPromises()

    const btn = wrapper.find('[data-pane-full="answer"]')
    expect(btn.exists()).toBe(true)
    await btn.trigger('click')

    expect(opened).toHaveLength(1)
    expect(opened[0]).toContain('view=answer')
    expect(opened[0]).toContain('setId=1')
    expect(opened[0]).toContain('sheet=11')

    // 切到「校验」：现在是弹框入口，不再换右栏页签——弹框开出来，整页按钮还跟着当前页走
    await wrapper.find('[data-tool-tab="issue"]').trigger('click')
    await flushPromises()
    expect(wrapper.find('.tool-dialog').exists()).toBe(true)
    expect(wrapper.find('[data-pane-full="answer"]').exists()).toBe(true)
    await wrapper.find('.tool-close').trigger('click')
    await flushPromises()
    expect(wrapper.find('.tool-dialog').exists()).toBe(false)

    spy.mockRestore()
    wrapper.unmount()
  })

  it('「记录」页与答案解析同一套版式：页头、卡片、选项、解析块都复用', async () => {
    const wrapper = mount(LegacyEditorApp, { attachTo: document.body })
    await flushPromises()

    // 记录 / 复习只在左侧导航轨切，右栏页签不再重复入口
    state.pane = 'records'
    await flushPromises()

    // 列表：页头用 .pv-head，卡片跟 .pv-q 一样的瓷片 + 统计条
    expect(wrapper.find('.pv-head-t').text()).toBe('作答记录')
    expect(wrapper.findAll('.rec-card')).toHaveLength(1)
    expect(wrapper.find('.rec-stats').text()).toContain('一共')

    await wrapper.find('.rec-card').trigger('click')
    await flushPromises()

    // 详情：成绩概要 + 答题卡 + 逐题（.pv-q.static / .pv-opt.right|wrong / .sol-box）
    expect(wrapper.find('.rec-hero').exists()).toBe(true)
    expect(wrapper.findAll('.rec-grid .cell')).toHaveLength(3)
    expect(wrapper.findAll('.pv-q.static')).toHaveLength(3)
    // 资料带两题：材料与第 2–3 题收在同一个组里
    expect(wrapper.findAll('.rec-qlist .pv-group')).toHaveLength(1)
    expect(wrapper.findAll('.rec-qlist .pv-group .pv-q')).toHaveLength(2)
    expect(wrapper.find('.rec-qlist .pv-group .mh').text()).toContain('第 2–3 题')
    // 答错题的三态：错选红实心、没选到的正确答案绿描边（粉笔 ans-only）
    expect(wrapper.find('.pv-opt.wrong').text()).toContain('选项一')
    expect(wrapper.find('.pv-opt.ans-only').text()).toContain('选项二')
    expect(wrapper.find('.sol-box').text()).toContain('因为选二')
    expect(wrapper.text()).toContain('正确答案')
    expect(wrapper.text()).toContain('你的答案')

    // 详情里也能整页看这条记录
    expect(wrapper.find('.rec-detail').text()).toContain('新页面查看')
    wrapper.unmount()
  })

  it('解析页的笔记笔：点开弹框写笔记，按题目 id 直写 notes 表', async () => {
    const wrapper = mount(LegacyEditorApp, { attachTo: document.body })
    await flushPromises()

    await wrapper.findAll('button').find((b) => b.text() === '答案解析')!.trigger('click')
    await flushPromises()

    // 没笔记时题号行只留一支笔，不再在整卷上铺空笔记行
    expect(wrapper.find('.pv-q .pv-act').exists()).toBe(true)
    expect(wrapper.find('.note-row').exists()).toBe(false)

    await wrapper.find('.pv-q .pv-act').trigger('click')
    await flushPromises()

    const area = wrapper.find('.modal textarea')
    expect(area.exists()).toBe(true)
    await area.setValue('这题的坑在第二空')
    const ok = wrapper.findAll('.modal button').find((b) => b.text().includes('保存笔记'))
    expect(ok).toBeTruthy()
    await ok!.trigger('click')
    await flushPromises()

    // 笔记挂在题目 id 上（101 是第一题），不走发布确认
    expect(noteSaved).toEqual([{ questionId: 101, note: '这题的坑在第二空' }])
    expect(wrapper.find('.note-row').text()).toContain('这题的坑在第二空')
    wrapper.unmount()
  })
})

describe('V2 编辑工作台', () => {

  it('shows legacy judge and canonical truefalse with equal labels without rewriting raw paper', async () => {
    const fixture = {
      ...PAPER, sheets: [{ ...PAPER.sheets[0], questions: [
        QUESTION('legacy-raw-judge', { id: 101, type: 'judge', options: [{key:'A',text:'\u6b63\u786e'},{key:'B',text:'\u9519\u8bef'}], answer: 'A' }),
        QUESTION('canonical-judge', { id: 102, type: 'truefalse', options: [{key:'A',text:'\u6b63\u786e'},{key:'B',text:'\u9519\u8bef'}], answer: 'A' }),
        QUESTION('ordinary-single', { id: 103, type: 'single' }),
      ] }]
    }
    mockFetch(fixture)
    state.mode='paper'; state.view='list';state.pane='answer';resetFilters();setSearchScope('paper')
    const wrapper=mount(App,{attachTo:document.body})
    await flushPromises()
    try {
      expect(Object.keys(TYPE_LABEL)).not.toContain('judge')
      expect(Object.keys(TYPE_SHORT)).not.toContain('judge')
      expect(editorDisplayType('judge')).toBe('truefalse')
      for(const t of Object.keys(TYPE_LABEL)) expect(editorDisplayType(t)).toBe(t)
      expect(editorDisplayType('unknown-future-type')).toBe('unknown-future-type')
      const rawTypes=()=>state.paper!.sheets[0].questions.map(q=>q.type)
      expect(rawTypes()).toEqual(['judge','truefalse','single'])
      const before=JSON.stringify(state.paper)
      const rows=wrapper.findAll('.v2-question-row')
      expect(rows).toHaveLength(3)
      expect(rows[0].text()).toContain(TYPE_SHORT.truefalse)
      expect(rows[1].text()).toContain(TYPE_SHORT.truefalse)
      expect(rows[2].text()).toContain(TYPE_SHORT.single)
      expect(rows[0].text()).not.toContain('undefined')
      expect(wrapper.get('.v2-main-panel header').text()).toContain(TYPE_SHORT.truefalse)
      expect((wrapper.get('.v2-focused-card select[aria-label="\u4f5c\u7b54\u7c7b\u578b"]').element as HTMLSelectElement).selectedOptions[0].textContent).toBe(TYPE_LABEL.truefalse)
      await wrapper.get('[aria-label="\u6574\u5377\u9884\u89c8"]').trigger('click')
      const preview=wrapper.get('.paper-preview-page')
      const tags=preview.findAll('.pv-tag').map(x=>x.text())
      expect(tags).toEqual([TYPE_LABEL.truefalse,TYPE_LABEL.truefalse,TYPE_LABEL.single])
      const cards=preview.findAll('.pv-q')
      expect(cards[0].text()).toContain('\u2713')
      expect(cards[0].text()).toContain('\u2717')
      expect(cards[1].text()).toContain('\u2713')
      expect(cards[1].text()).toContain('\u2717')
      await preview.get('[aria-label="\u8fd4\u56de\u7f16\u8f91\u5668"]').trigger('click')
      expect(rawTypes()).toEqual(['judge','truefalse','single'])
      expect(JSON.stringify(state.paper)).toBe(before)
      expect(published).toBeNull()
    } finally {wrapper.unmount()}
  })

  it('默认双栏、材料题组和共享正文，预览按需打开', async () => {
    state.mode='paper';state.view='list';state.pane='answer';resetFilters();setSearchScope('paper');
    const wrapper=mount(App,{attachTo:document.body})
    await flushPromises()
    try {
      expect(wrapper.find('.v2-top').exists()).toBe(true)
      expect(wrapper.find('.rail').exists()).toBe(false)
      expect(wrapper.find('.preview').exists()).toBe(false)
      expect(wrapper.findAll('.v2-question-row')).toHaveLength(3)
      expect(wrapper.findAll('.v2-group-row')).toHaveLength(1)
      await wrapper.findAll('.v2-q-select')[1].trigger('click')
      expect(wrapper.get('.v2-main-panel header').text()).toContain('第 2 题')
      expect(wrapper.get('.v2-material-banner').text()).toContain('2 道共享题')
      await wrapper.findAll('button').find(b=>b.text().trim()==='阅读材料')!.trigger('click')
      expect(wrapper.get('.v2-reading').text()).toContain('5280.0亿元')
      await wrapper.findAll('.v2-group-nav button')[1].trigger('click')
      expect(wrapper.get('.v2-main-panel header').text()).toContain('第 3 题')
      expect(wrapper.find('.v2-reading').exists()).toBe(true)
      await wrapper.get('[data-view="material"]').trigger('click')
      expect(wrapper.get('.v2-main-panel').text()).toContain('关联题目')
      await wrapper.get('[aria-label="共享材料正文"]').setValue('新共享材料')
      expect(state.paper!.sheets[0].questions.slice(1).map(q=>q.material)).toEqual(['新共享材料','新共享材料'])
      await wrapper.get('[data-view="list"]').trigger('click')
      await wrapper.findAll('button').find(b=>b.text()==='学习预览')!.trigger('click')
      expect(wrapper.find('.preview').exists()).toBe(true)
      await wrapper.get('[title="关闭预览"]').trigger('click')
      expect(wrapper.find('.preview').exists()).toBe(false)
      const originalFocus = state.focused
      const originalPaper = JSON.stringify(state.paper)
      const trigger = wrapper.get('[aria-label="整卷预览"]')
      ;(trigger.element as HTMLElement).focus()
      await trigger.trigger('click')
      const preview = wrapper.get('.paper-preview-page')
      expect(preview.attributes('open')).toBeDefined()
      expect(preview.findAll('.pv-q')).toHaveLength(3)
      expect(preview.text()).toContain('新共享材料')
      expect(wrapper.find('.v2-main-panel').exists()).toBe(true)
      await preview.get('.dock-tag').trigger('click')
      await preview.get('[aria-label="第 1 题"]').trigger('click')
      expect(state.focused).toBe(originalFocus)
      const shortcut = new KeyboardEvent('keydown', { key: 'n', ctrlKey: true, shiftKey: true, bubbles: true, cancelable: true })
      preview.element.dispatchEvent(shortcut)
      expect(shortcut.defaultPrevented).toBe(true)
      expect(JSON.stringify(state.paper)).toBe(originalPaper)
      await preview.get('[aria-label="返回编辑器"]').trigger('click')
      expect(wrapper.find('.paper-preview-page').exists()).toBe(false)
      expect(JSON.stringify(state.paper)).toBe(originalPaper)
      expect(document.activeElement).toBe(trigger.element)
      expect(published).toBeNull()
    } finally {wrapper.unmount()}
  })
})

it('V2 材料关联变更保持题序，取消不改原题，发布前明确范围', async()=>{
 state.mode='paper';state.view='list';state.pane='answer';resetFilters();setSearchScope('paper')
 const wrapper=mount(App,{attachTo:document.body});await flushPromises()
 try{
   await wrapper.findAll('.v2-q-select')[1].trigger('click')
   const ids=state.paper!.sheets[0].questions.map(q=>q.id)
   await wrapper.findAll('button').find(b=>b.text()==='关联设置')!.trigger('click')
   let dlg=wrapper.get('[aria-label="管理材料关联"]')
   await dlg.findAll('input[type=checkbox]')[0].setValue(true)
   await dlg.findAll('button').find(b=>b.text()==='取消')!.trigger('click')
   expect(state.paper!.sheets[0].questions[0].material).toBe('')
   await wrapper.findAll('button').find(b=>b.text()==='关联设置')!.trigger('click')
   dlg=wrapper.get('[aria-label="管理材料关联"]')
   await dlg.findAll('input[type=checkbox]')[0].setValue(true)
   await dlg.findAll('button').find(b=>b.text()==='应用关联')!.trigger('click')
   const rows=state.paper!.sheets[0].questions
   expect(rows.map(q=>q.id)).toEqual(ids)
   expect(new Set(rows.map(q=>q.material)).size).toBe(1)
   expect(wrapper.find('.v2-footer').exists()).toBe(false)
   await wrapper.findAll('.wb-workbar .wb-publish-actions button').find(b=>b.text()==='发布当前套卷')!.trigger('click')
   expect(ui.modal?.kind).toBe('confirm')
   expect(published).toBeNull()
 }finally{wrapper.unmount();ui.modal=null}
})

it('题库入口可搜索试卷并直接编辑，保留工作表选择器', async()=>{
  state.mode='paper';state.view='list';state.pane='answer';resetFilters();setSearchScope('paper');showHome.value=true
  const wrapper=mount(App,{attachTo:document.body});await flushPromises()
  try{
    expect(wrapper.get('.wb-catalog-layout .wb-table-scroll').text()).toContain('2024国考')
    await wrapper.get('[aria-label="搜索套卷或试卷"]').setValue('不存在')
    expect(wrapper.findAll('.wb-catalog-layout .wb-table-scroll tbody tr')).toHaveLength(0)
    await wrapper.get('[aria-label="搜索套卷或试卷"]').setValue('行测')
    await wrapper.get('[aria-label="编辑试卷 行测"]').trigger('click')
    expect(wrapper.find('.v2-context').exists()).toBe(true)
    await wrapper.get('.v2-sheet-trigger').trigger('click')
    expect(wrapper.get('.v2-sheet-popup').text()).toContain('行测')
    await wrapper.get('[aria-label="搜索工作表"]').setValue('不存在')
    expect(wrapper.findAll('.v2-sheet-popup .sb-item')).toHaveLength(0)
    expect(published).toBeNull()
  }finally{wrapper.unmount()}
})

it('刷新恢复套卷、稳定工作表和题目定位以及目录/工作表/题目筛选，始终读取新卷内容', async()=>{
  const mock = vi.mocked(fetch)
  let deleted = false, reordered = false
  const fixtureSet={...SETS.sets[0],id:2,title:'第二周',paperCount:2,papers:[{id:21,name:'星期一',questionCount:1,missingAnswers:0,serverGid:'mon',published:false},{id:22,name:'星期二',questionCount:2,missingAnswers:0,serverGid:'tue',published:true}]}
  const fixtureSheet={id:22,name:'星期二',questions:[QUESTION('保留题干',{id:202}),QUESTION('选中题干',{id:203})]}
  const fixtureFirst={id:21,name:'星期一',questions:[QUESTION('其他工作表',{id:201})]}
  mock.mockImplementation(async (input,init)=>{
    const url=String(input);calls.push(url)
    if(url.startsWith('/api/papers'))return json({sets:deleted?SETS.sets:[...SETS.sets,fixtureSet],questionTotal:6})
    if(url.startsWith('/api/paper'))return json(url.includes('2')?{...PAPER,id:2,title:'第二周',sheets:reordered?[{...fixtureSheet,questions:[{...fixtureSheet.questions[1],stem:'选中题干（服务器新内容）'},fixtureSheet.questions[0]]},fixtureFirst]:[fixtureFirst,fixtureSheet]}:PAPER)
    if(url.startsWith('/api/versions'))return json(VERSIONS)
    return json({error:'unexpected '+url},404)
  })
  showHome.value=true
  let app=mount(App,{attachTo:document.body});await flushPromises()
  try{
    await app.get('[aria-label="搜索套卷或试卷"]').setValue('第二周')
    expect(app.find('[aria-label="讲解 星期一"]').exists()).toBe(false)
    expect(app.get('[aria-label="讲解 星期二"]').attributes('href')).toBe('/web/?annotation=1&paperGid=tue')
    await app.get('[aria-label="编辑试卷 星期二"]').trigger('click');await flushPromises()
    expect(state.paper?.id).toBe(2)
    expect(state.sheet).toBe(1)
    state.focused=state.paper!.sheets[1].questions[1]._uid
    state.visibilityFilter='shown';state.filter='noanalysis'
    await app.get('input[placeholder="搜索题干 / 答案…"]').setValue('选中')
    await app.get('.v2-sheet-trigger').trigger('click')
    await app.get('[aria-label="搜索工作表"]').setValue('星期二')
    await flushPromises()
    window.dispatchEvent(new Event('pagehide'))
    app.unmount()
    // 模拟完整刷新重建共享状态：UID 和卷面顺序都重新生成。
    Object.assign(state,JSON.parse(initialState));showHome.value=true;setSearchScope('paper');reordered=true
    app=mount(App,{attachTo:document.body});await flushPromises()
    expect(showHome.value).toBe(false)
    expect(state.paper?.id).toBe(2)
    expect(state.sheet).toBe(0)
    expect(state.paper?.sheets[state.sheet].questions.find(q=>q._uid===state.focused)?.stem).toBe('选中题干（服务器新内容）')
    expect(state.visibilityFilter).toBe('shown');expect(state.filter).toBe('noanalysis')
    expect((app.get('input[placeholder="搜索题干 / 答案…"]').element as HTMLInputElement).value).toBe('选中')
    await app.get('.v2-sheet-trigger').trigger('click')
    expect((app.get('[aria-label="搜索工作表"]').element as HTMLInputElement).value).toBe('星期二')
    expect(app.findAll('.v2-sheet-popup .sb-item')).toHaveLength(1)
    showHome.value=true;await flushPromises()
    expect((app.get('[aria-label="搜索套卷或试卷"]').element as HTMLInputElement).value).toBe('第二周')
    showHome.value=false;await flushPromises()
    window.dispatchEvent(new Event('pagehide'));app.unmount()
    Object.assign(state,JSON.parse(initialState));showHome.value=true;deleted=true
    calls=[]
    app=mount(App,{attachTo:document.body});await flushPromises()
    expect(showHome.value).toBe(true);expect(state.paper).toBeNull()
    expect(calls.some(u=>u.startsWith('/api/paper?'))).toBe(false)
    expect(published).toBeNull()
  } finally{app.unmount()}
})

it('刷新时所选工作表已不存在，不暗选另一张工作表',async()=>{
  const owner=editorNavigationOwner()
  writeNavigation(owner,'paper',{
    home:false,set:{id:1},sheet:{id:999},question:null,query:'',
    filter:'all',typeFilter:'all',subjectFilter:'all',subTopicFilter:'all',visibilityFilter:'all',difficultyFilter:'all',
    view:'list',scope:'paper',searchType:'all',searchMissing:'all',
  })
  const app=mount(App,{attachTo:document.body});await flushPromises()
  try{
    expect(showHome.value).toBe(true)
    expect(state.paper).toBeNull()
    expect(state.selected).toEqual([])
    expect(ui.toastText).toContain('上次打开的工作表已不可用')
    expect(published).toBeNull()
  }finally{app.unmount()}
})

it('刷新导航按账号和服务器隔离；账号在会话内变化后不写入旧导航',()=>{
  const owner=editorNavigationOwner()
  writeNavigation(owner,'paper',{home:false,set:{id:2}})
  expect(readNavigation<PaperNavigation>(owner,'paper')?.set?.id).toBe(2)
  saveServerSession({baseUrl:'https://example.test',identifier:'other',token:'fake',expiresAt:0})
  const next=editorNavigationOwner()
  expect(readNavigation(next,'paper')).toBeNull()
  expect(readNavigation(owner,'paper')).toBeNull()
  writeNavigation(owner,'paper',{home:false,set:{id:99}})
  localStorage.removeItem('qbank-server-session')
  expect(readNavigation<PaperNavigation>(owner,'paper')?.set?.id).toBe(2)
})

it('统一工作台：任务中心独立打开，题目编辑焦点与草稿留在原模块',async()=>{
 state.mode='paper';state.view='list';state.pane='answer';resetFilters();setSearchScope('paper');showHome.value=false
 const app=mount(App,{attachTo:document.body});await flushPromises()
 try{
   await app.findAll('.v2-q-select')[1].trigger('click')
   const uid=state.focused
   const paper=state.paper
   await app.findAll('.v2-modes button').find(b=>b.text()==='任务中心')!.trigger('click')
   expect(app.get('.wb-shell').attributes('data-module')).toBe('tasks')
   expect(app.get('.wb-task-page').attributes('hidden')).toBeUndefined()
   expect(app.findAll('.wb-task-page .wb-catalog-table tbody tr')).toHaveLength(visibleEditorJobs().length)
   await app.get('[aria-label="搜索任务名称 / 范围 / 结果"]').setValue('不存在的任务编号')
   expect(app.get('.wb-task-page .wb-empty').text()).toContain('暂无匹配任务')
   expect(app.find('.wb-v3-task-head').exists()).toBe(false)
   expect(app.get('.wb-task-catalog .wb-catalog-titlebar h1').text()).toBe('任务中心')
   expect(app.get('.wb-task-catalog .wb-catalog-titlebar small').text()).toContain('共 ')
   const shortcuts=app.findAll('.wb-task-catalog .wb-catalog-titlebar .wb-list-actions button')
   expect(shortcuts.map(b=>b.text())).toEqual(['导入试卷','批改工作台','作答记录'])
   await shortcuts[0].trigger('click')
   expect(app.get('.wb-task-page .wb-context').text()).toContain('导入试卷')
   expect(app.find('[data-import-pane]').exists()).toBe(true)
   await app.get('.v2-modes button').trigger('click')
   expect(app.get('.wb-shell').attributes('data-module')).toBe('paper')
   expect(state.paper).toBe(paper)
   expect(state.focused).toBe(uid)
   expect(app.get('.wb-task-page').attributes('hidden')).toBeDefined()
   await app.findAll('.v2-modes button').find(b=>b.text()==='任务中心')!.trigger('click')
   expect(app.get('.wb-task-page .wb-context').text()).toContain('导入试卷')
 }finally{app.unmount()}
})

it('统一工作台筛选使用独立面板，关闭后保持当前筛选',async()=>{
 state.mode='paper';state.view='list';state.pane='answer';resetFilters();setSearchScope('paper');showHome.value=false
 const app=mount(App,{attachTo:document.body});await flushPromises()
 try{
   await app.get('.wb-filter-trigger').trigger('click')
   const dialog=app.get('[aria-label="筛选题目"]')
   expect(dialog.attributes('open')).toBeDefined()
   await dialog.get('[title="按状态筛"]').setValue('group')
   await dialog.findAll('button').find(b=>b.text()==='完成')!.trigger('click')
   expect(dialog.attributes('open')).toBeUndefined()
   expect(app.findAll('.v2-question-row')).toHaveLength(2)
   expect(state.filter).toBe('group')
 }finally{resetFilters();app.unmount()}
})

it('题库首页树形表格：折叠与搜索保留父子层级及编辑权限',async()=>{
 state.mode='paper';state.view='list';state.pane='answer';resetFilters();setSearchScope('paper');showHome.value=true
 const app=mount(App,{attachTo:document.body});await flushPromises()
 const original=state.sets
 try{
   const base=state.sets[0]!
   state.sets=[{...base,id:91,parentId:90,title:'数量关系'},{...base,id:90,parentId:0,title:'五合一'},{...base,id:92,parentId:91,title:'历年题目'},{...base,id:99,parentId:0,title:'独立套卷'}]
   await flushPromises()
   const rows=()=>app.findAll('.wb-catalog-layout tbody tr:not([data-id^="paper-"])')
   expect(app.findAll('[aria-label="编辑试卷 行测"]')).toHaveLength(4)
   expect(rows().map(r=>[r.attributes('data-id'),r.attributes('data-tree-level')])).toEqual([['90','0'],['91','1'],['92','2'],['99','0']])
   await app.get('[aria-label="收起 五合一"]').trigger('click')
   expect(rows().map(r=>r.attributes('data-id'))).toEqual(['90','99'])
   expect(app.findAll('[aria-label="编辑试卷 行测"]')).toHaveLength(1)
   await app.get('[aria-label="搜索套卷或试卷"]').setValue('历年题目')
   expect(rows().map(r=>r.attributes('data-id'))).toEqual(['90','91','92'])
   await app.get('[aria-label="搜索套卷或试卷"]').setValue('')
   expect(rows().map(r=>r.attributes('data-id'))).toEqual(['90','99'])
   await app.findAll('button').find(b=>b.text()==='全部展开')!.trigger('click')
   expect(rows()).toHaveLength(4)
   expect(published).toBeNull()
 }finally{state.sets=original;app.unmount()}
})

it('三模块目录共用紧凑工具栏，Fenbi 标志进入统计并可返回',async()=>{
 state.mode='paper';state.view='list';state.pane='answer';resetFilters();setSearchScope('paper');showHome.value=true
 const app=mount(App,{attachTo:document.body});await flushPromises()
 try{
   const home=app.get('.wb-catalog-layout')
   expect(home.find('.wb-page-head').exists()).toBe(false)
   expect(home.get('.wb-list-tools .wb-list-actions').text()).toContain('管理套卷')
   expect(home.get('.wb-list-tools .wb-list-actions').text()).not.toContain('试卷统计')
   await app.get('[aria-label="查看试卷统计"]').trigger('click')
   await flushPromises()
   expect(app.get('.editor-stats').text()).toContain('试卷情况统计')
   expect(app.get('.v2-brand').attributes('aria-current')).toBe('page')
   await app.findAll('.v2-modes button').find(b=>b.text()==='题库')!.trigger('click')
   expect(app.find('.editor-stats').exists()).toBe(false)
   expect(app.get('.wb-catalog-layout .wb-list-tools').text()).toContain('管理套卷')
   await app.findAll('.v2-modes button').find(b=>b.text()==='任务中心')!.trigger('click')
   expect(app.get('.wb-task-catalog').find('.wb-page-head').exists()).toBe(false)
   expect(app.get('.wb-task-catalog .wb-list-tools').text()).toContain('全部作业')
   expect(app.get('.wb-task-catalog .wb-catalog-titlebar h1').text()).toBe('任务中心')
   expect(app.get('.wb-task-catalog .wb-list-footer').text()).toContain('不自动重放')
 }finally{app.unmount()}
})

it('独立批注台沿用已保存的深浅主题，而不启动编辑器草稿同步', async () => {
  history.replaceState(null, '', '?annotation=1&paperGid=qa-paper')
  localStorage.setItem('fenbi.lan-editor.theme', 'dark')
  document.documentElement.dataset.theme = 'light'
  const wrapper = mount(App, { global: { stubs: { AnnotationWorkbench: true } } })
  try {
    await flushPromises()
    expect(wrapper.find('annotation-workbench-stub').exists()).toBe(true)
    expect(document.documentElement.dataset.theme).toBe('dark')
    expect(fetch).not.toHaveBeenCalled()
  } finally {
    wrapper.unmount()
    document.documentElement.dataset.theme = 'light'
    history.replaceState(null, '', '?view=editor')
  }
})