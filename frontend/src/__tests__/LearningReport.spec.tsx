import { afterEach, describe, expect, it, vi } from 'vitest'
const { api } = vi.hoisted(() => ({
  api: {
    record: vi.fn(),
    serverMode: vi.fn(() => false),
    changes: vi.fn(async () => ({ cursor: '1', changes: [] })),
    recordByNumericId: vi.fn(),
    saveNote: vi.fn(),
  },
}))
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import { nextTick } from 'vue'
import LearningReport from '../components/learning/LearningReport'
import {sentenceAnswer} from '../shared/domain/translation-sentences'
import type { LearningAnswer, LearningRecord } from '../features/learning/learning-model'
import { probeQuestionMotion } from './question-motion-probe'

const record = {
  gid: 'record-1', clientSessionId: 'session', paperGid: 'paper-1', paperName: '测试卷',
  name: '测试成绩', mode: 'exam', status: 'submitted', scope: 'paper', gradingStatus: 'complete',
  gradingSource: 'server_auto', gradingVersion: 'v1', gradedAt: 1, startedAt: 1, submittedAt: 2,
  durationSec: 60, score: 2, fullScore: 3, correctRate: 0.5, rev: 1, updatedAt: 1,
  contentFingerprint: '', answers: [] as LearningAnswer[],
} satisfies LearningRecord

function answer(position: number, correct: boolean): LearningAnswer {
  return {
    gid: `q-${position}`, position, no: position + 1, type: 'single', subject: '常识',
    stem: `第 ${position + 1} 题`, material: '', options: [], answer: 'B', analysis: '',
    knowledge: '', note: '', userAnswer: correct ? 'B' : 'A', answerState: undefined,
    correct, partial: false, pending: false, pendingReview: false, reviewStatus: 'graded',
    earned: correct ? 2 : 0, full: 2, rev: 1, gradingSource: 'server_auto',
    gradingVersion: 'v1', gradedAt: 1, comment: '', rubric: [], hasSnapshot: true,
    snapshotFingerprint: '',
  }
}

vi.mock('../features/learning/learning-api', () => ({ learningApi: api }))
vi.mock('../features/learning/review', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../features/learning/review')>()
  return {
    ...actual,
    loadReviewData: vi.fn(async () => {}),
    projectReviewStates: vi.fn(() => {}),
    appendManualAction: vi.fn(() => true),
    reviewUi: { favoriteGids: [], masteredGids: [], events: [], loaded: true },
  }
})

describe('LearningReport 连续复盘导航', () => {
  let wrapper: VueWrapper | null = null

  afterEach(() => {
    wrapper?.unmount()
    wrapper = null
    api.record.mockClear()
  })

  async function mountReport(answers = [answer(0, true), answer(1, false), answer(2, false)]) {
    record.answers = answers
    api.record.mockResolvedValue(record)
    wrapper = mount(LearningReport, {
      attachTo: document.body,
      props: { initialGid: record.gid, onBack: vi.fn(), onPractice: vi.fn() },
    })
    await flushPromises()
    await nextTick()
    return wrapper
  }

  it('keeps split-review feedback inline with accessible icon controls and actual score', async () => {
    const w = await mountReport([answer(0, false)])
    const details = w.get('.learner-answer-line')
    expect(details.get('.is-right strong').text()).toBe('B')
    expect(details.get('.is-mine.is-wrong strong').text()).toBe('A')
    expect(details.get('.learner-answer-score strong').text()).toBe('0 / 2')
    const controls = w.findAll('button.learner-icon-button')
    expect(controls.length).toBeGreaterThan(4)
    for (const button of controls) {
      expect(button.attributes('aria-label')).toBeTruthy()
      expect(button.attributes('title')).toBeTruthy()
      expect(button.get('svg').attributes('aria-hidden')).toBe('true')
    }
  })
  it('只显示冻结数值配置，不重判原成绩或用当前题库配置冒充旧卷', async () => {
    const explicit = {kind:'number',number:{toleranceAbs:0.1,toleranceMode:'abs',unit:'cm',unitRequired:true}}
    const current = {kind:'number',number:{toleranceAbs:0.9,unit:'kg',unitRequired:false}}
    const w = await mountReport([
      {...answer(0,false),type:'fill',answer:'12 cm',userAnswer:'11.98 cm',earned:0,full:2,responseJson:explicit},
      {...answer(1,false),type:'fill',answer:'12 kg',userAnswer:'12',responseJson:current,hasSnapshot:false},
      {...answer(2,false),type:'fill',answer:'12',userAnswer:'12',responseJson:{kind:'number'}}
    ])
    const values=w.findAll('[aria-label="冻结数值判分配置"]')
    expect(values).toHaveLength(1);expect(values[0].text()).toContain('绝对容差 0.1');expect(values[0].text()).toContain('单位必填')
    expect(w.text()).not.toContain('绝对容差 0.9')
    expect(record.answers[0].earned).toBe(0);expect(record.answers[0].userAnswer).toBe('11.98 cm')
  })
  it('进行中记录即使带数值规格也不显示冻结判分配置', async () => {
    const previous={status:record.status,submittedAt:record.submittedAt}
    record.status='ongoing';record.submittedAt=0
    try {
      const w=await mountReport([{...answer(0,false),type:'fill',responseJson:{kind:'number',unit:'cm',unitRequired:true}}])
      expect(w.find('[aria-label="冻结数值判分配置"]').exists()).toBe(false)
    } finally {record.status=previous.status;record.submittedAt=previous.submittedAt}
  })
  it('普通已交卷只读草稿纸默认折叠，保持原文字，不渲染为HTML或计分',async()=>{
    const state={text:'B',blanks:[],pairs:{},order:[],scratch:'  2 + 2\n<em>4</em>  '},before={...record}
    Object.assign(record,{gid:'web-session',clientSessionId:'session',status:'done',scope:'paper',gradingVersion:'web-local-v1',sourceKey:''})
    try {
      const w=await mountReport([{...answer(0,true),gradingVersion:'web-local-v1',answerState:state},{...answer(1,false),gradingVersion:'web-local-v1',answerState:{...state,scratch:'other'},hasSnapshot:false}])
      const rows=w.findAll('[aria-label="交卷时草稿纸"]');expect(rows).toHaveLength(1)
      expect((rows[0].element as HTMLDetailsElement).open).toBe(false);expect(rows[0].get('summary').text()).toContain('不计分')
      expect(rows[0].get('pre').element.textContent).toBe(state.scratch);expect(rows[0].find('em').exists()).toBe(false);expect(rows[0].find('textarea').exists()).toBe(false)
      expect(record.answers[0].earned).toBe(2);expect(record.answers[0].answerState).toEqual(state)
    } finally {Object.assign(record,before);delete (record as LearningRecord).sourceKey}
  })
  it('普通冻结复盘显示配对及排序公开文字而非内部ID，旧无快照不猜',async()=>{
    const responseJson={kind:'match',lefts:[{id:'left-1',text:'甲词'},{id:'left-2',text:'乙词'}],rights:[{id:'right-1',text:'释义甲'},{id:'right-2',text:'释义乙'}]}
    const w=await mountReport([
      {...answer(0,false),type:'match',responseJson,answer:'left-1=right-1；left-2=right-2',userAnswer:'left-1=right-2',answerState:{pairs:{'left-1':'right-2'}}},
      {...answer(1,true),type:'order',responseJson:{kind:'order',fragments:[{id:'first-frag',text:'先阅读'},{id:'second-frag',text:'再回答'}]},answer:'first-frag,second-frag',userAnswer:'first-frag,second-frag',answerState:{version:1,kind:'order',payload:['first-frag','second-frag']}},
      {...answer(2,false),type:'match',responseJson,answer:'left-1=right-1',userAnswer:'left-1=right-2',answerState:{pairs:{'left-1':'right-2'}},hasSnapshot:false},
    ])
    const cards=w.findAll('.lr-comparison')
    expect(cards[0].get('.is-right strong').text()).toContain('甲词 → 释义甲');expect(cards[0].get('.is-mine strong').text()).toContain('甲词 → 释义乙')
    expect(cards[1].get('.is-right strong').text()).toContain('先阅读 → 再回答');expect(cards[1].get('.is-mine strong').text()).toContain('先阅读 → 再回答')
    expect(cards[2].get('.is-mine strong').text()).toContain('left-1');expect(record.answers[0].earned).toBe(0)
  })
  it('文言翻译复盘按冻结原句和真实逐句译文对应，坏帧不猜',async()=>{
    const parts=[{id:'s1',text:'学而时习之'},{id:'s2',text:'不亦说乎'}],text=sentenceAnswer(parts,{s2:'不是很愉快吗'})
    const responseJson={version:1,kind:'longText',taskKind:'translation',translationSentences:parts}
    const w=await mountReport([
      {...answer(0,false),type:'subjective',stem:'翻译原句',material:'学而时习之\n不亦说乎',responseJson,userAnswer:text},
      {...answer(1,false),type:'subjective',stem:'翻译原句',material:'学而时习之\n已改原文',responseJson,userAnswer:text}
    ])
    const rows=w.findAll('[aria-label="原句与译文对照"] li');expect(rows).toHaveLength(2)
    expect(rows[0].text()).toContain('学而时习之');expect(rows[0].text()).toContain('未作答');expect(rows[1].text()).toContain('不亦说乎');expect(rows[1].text()).toContain('不是很愉快吗')
    expect(record.answers[0].userAnswer).toBe(text);expect(w.findAll('.lr-comparison')[1].get('.is-mine strong').text()).toContain('【逐句翻译')
  })
  it('中心自动判分 rev2 不冒充人工修订，真实人工评分仍显示', async () => {
    const w = await mountReport([
      { ...answer(0, true), rev: 2, reviewStatus: 'confirmed', gradingSource: 'server_auto' },
      { ...answer(1, false), rev: 3, reviewStatus: 'confirmed', gradingSource: 'human' },
      { ...answer(2, false), rev: 2, reviewStatus: 'pending_review', pendingReview: true, gradingSource: 'server_auto' },
    ])
    expect(w.text()).not.toMatch(/曾人工修订 · rev 2/)
    expect(w.text()).toContain('曾人工修订 · rev 3')
    expect(w.text()).toContain('记录已确认')
    expect(w.text()).toContain('人工已确认')
    expect(w.text()).toContain('尚未最终评分')
  })
  it('显式题号/上一题导航有方向动效，分屏同材料保持节点与滚动，重复题号不播放', async () => {
    const probe = probeQuestionMotion()
    const prior = localStorage.getItem('qbank.learning.report.reading')
    try {
      localStorage.setItem('qbank.learning.report.reading', 'single')
      const w = await mountReport()
      record.answers[0].material = '材料甲'
      record.answers[1].material = '材料甲'
      expect(probe.calls).toHaveLength(0)
      await w.findAll('.lr-report-actions button').find(b => b.text() === '分屏')!.trigger('click')
      const material = w.get('.lr-split-material').element as HTMLElement
      material.scrollTop = 72
      await w.get('.lr-bottom-nav > button:last-child').trigger('click')
      expect(probe.calls[0].frames[0].transform).toBe('translateX(12px)')
      expect(probe.calls[0].target).toBe(w.get('.lr-question[aria-current="step"]').element)
      expect(w.get('.lr-split-material').element).toBe(material)
      expect(material.scrollTop).toBe(72)
      await w.get('.lr-bottom-position').trigger('click')
      await w.get('#lr-question-grid [aria-current="step"]').trigger('click')
      expect(probe.calls).toHaveLength(1)
      await w.get('.lr-bottom-nav > button:first-child').trigger('click')
      expect(probe.calls[0].cancel).toHaveBeenCalledOnce()
      expect(probe.calls[1].frames[0].transform).toBe('translateX(-12px)')
      expect(material.scrollTop).toBe(72)
    } finally {
      if (prior === null) localStorage.removeItem('qbank.learning.report.reading')
      else localStorage.setItem('qbank.learning.report.reading', prior)
      probe.restore()
    }
  })
  it('筛选后显示结果位置，并只在筛选集合内前后跳转', async () => {
    const w = await mountReport()
    expect(w.get('.lr-position').text()).toContain('第 1 题，共 3 题')

    await w.findAll('.lr-filters button').find((b) => b.text().includes('错题'))!.trigger('click')
    await flushPromises()
    expect(w.get('.lr-position').text()).toContain('筛选结果 1 / 2')
    expect(w.get('.lr-question[aria-current="step"] h3').text()).toContain('2.')

    await w.get('.lr-bottom-nav > button:last-child').trigger('click')
    await nextTick()
    expect(w.get('.lr-position').text()).toContain('筛选结果 2 / 2')
    expect(w.get('.lr-question[aria-current="step"] h3').text()).toContain('3.')

    await w.get('.lr-bottom-nav > button:first-child').trigger('click')
    await nextTick()
    expect(w.get('.lr-question[aria-current="step"] h3').text()).toContain('2.')
  })

  it('错题答题卡保留原题号，下一错题回到解析', async () => {
    const w = await mountReport()
    await w.findAll('.lr-filters button').find(b => b.text().includes('错题'))!.trigger('click')
    await w.get('.lr-bottom-position').trigger('click')
    expect(w.findAll('#lr-question-grid button:not([hidden])').map(b => b.text())).toEqual(['2', '3'])
    await w.get('.lr-next-wrong').trigger('click')
    expect(w.get('.lr-question[aria-current="step"] h3').text()).toContain('3.')
    expect(w.get('#lr-question-grid').attributes('hidden')).toBeDefined()
  })

  it('展开答题卡定位当前题；空筛选提供查看全部的恢复动作', async () => {
    const w = await mountReport()
    await w.get('.lr-grid-toggle').trigger('click')
    await nextTick()
    expect(w.findAll('#lr-question-grid button')).toHaveLength(3)
    expect(w.get('#lr-question-grid [aria-current="step"]').text()).toBe('1')

    await w.findAll('.lr-filters button').find((b) => b.text() === '收藏')!.trigger('click')
    await nextTick()
    await flushPromises()
    expect(w.get('.lr-empty-filter').text()).toContain('没有题目')
    expect(w.findAll('.lr-question')).toHaveLength(0)
    expect(w.get('.lr-bottom-position').text()).toContain('无匹配题目')

    await w.get('.lr-empty-filter button').trigger('click')
    await flushPromises()
    await nextTick()
    expect(w.get('.lr-empty-filter').attributes('hidden')).toBeDefined()
    expect(w.findAll('.lr-question')).toHaveLength(3)
    expect(w.findAll('#lr-question-grid button')).toHaveLength(3)
  })

  it('设置切换解析单题/多题保持原题号，材料并读仅显示连续组', async () => {
    localStorage.removeItem('qbank.learning.report.reading')
    const w=await mountReport()
    record.answers[0].material='材料甲'
    record.answers[1].material='材料甲'
    record.answers[2].material='材料乙'
    await w.get('.lr-bottom-nav > button:last-child').trigger('click')
    await w.findAll('.lr-report-actions button').find(b=>b.text()==='分屏')!.trigger('click')
    expect(w.get('.lr-split-material').text()).toContain('材料甲')
    expect(w.findAll('.lr-question')).toHaveLength(2)
    await w.findAll('.lr-report-actions button').find(b=>b.text()==='设置')!.trigger('click')
    await w.findAll('.le-settings button').find(b=>b.text()==='单题')!.trigger('click')
    expect(w.findAll('.lr-question')).toHaveLength(1)
    expect(w.get('.lr-question h3').text()).toContain('2.')
    await w.findAll('.le-settings button').find(b=>b.text()==='多题')!.trigger('click')
    expect(w.findAll('.lr-question')).toHaveLength(2)
    localStorage.removeItem('qbank.learning.report.reading')
  })

})
