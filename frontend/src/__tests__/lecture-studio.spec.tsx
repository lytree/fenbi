import { beforeEach, afterEach, expect, it, vi } from 'vitest'
import { mount, flushPromises } from '@vue/test-utils'
import LectureStudio, { LecturePlayer } from '../components/lesson/LectureStudio'
import {
  generateLecture,
  sourceFromSheet,
  sourceFromPublished,
  writeLectureSource,
  readLecture,
  saveLecture,
  savePresentation,
  readPresentation,
  moveSlide,
  addManualSlide,
} from '../features/lesson/lecture-model'
import { lecturePpt } from '../features/lesson/lecture-ppt'
import type { Sheet } from '../types'
import { explainQuestion } from '../shared/api/ai'

vi.mock('../shared/api/ai', () => ({
  loadAiSettings: () => ({ source: 'server' }),
  explainQuestion: vi.fn().mockResolvedValue('建议讲稿'),
}))
const sheet = {
  name: '练习卷',
  serverGid: 'test-paper',
  questions: ['材料甲', '材料甲', '材料乙', '停用'].map((material, i) => ({
    _uid: i,
    type: i ? 'subjective' : 'single',
    material,
    stem: '问题' + i,
    options: i ? [] : [{ key: 'A', text: '选项一' }],
    answer: '参考答案',
    analysis: '原始备注',
    disabled: i === 3,
  })),
} as Sheet
const source = sourceFromSheet(sheet, 's')
it('已发布快照与编辑快照分开，保留判断题使用的原始选项标识',()=>{
  const published=sourceFromPublished({gid:'test-paper',name:'已发布',questions:[
    {gid:'judge',paperGid:'test-paper',position:0,type:'truefalse',material:'',stem:'判断句',
      options:[{k:'T',t:'正确'},{k:'F',t:'错误'}],answer:'F',analysis:'',knowledge:''}
  ]})
  expect(published.id).not.toBe(source.id)
  expect(writeLectureSource(published)).toBe(true)
  expect(generateLecture(published).slides[0].optionKeys).toEqual(['T','F'])
})
beforeEach(() => {
  localStorage.clear()
  window.history.replaceState(null, '', '/?tool=lecture&paper=test-paper#lecture/fenbi')
  expect(writeLectureSource(source)).toBe(true)
})
afterEach(() => {
  vi.restoreAllMocks()
  window.history.replaceState(null, '', '/')
})

it('共享材料去重，禁用题不生成，调整顺序和白板不会影响来源与已保存快照', () => {
  const d = generateLecture(source)
  expect(d.slides.map((s) => s.kind)).toEqual(['material', 'question', 'question', 'material', 'question'])
  expect(savePresentation(d, d.slides[1].id)).toBe(true)
  d.slides[1].body = '改写'
  expect(moveSlide(d, d.slides[1].id, -1)).toBe(true)
  addManualSlide(d, 0, 'board')
  expect(saveLecture(d)).toBe(true)
  expect(readLecture(source.id)?.slides[1].layout).toBe('board')
  expect(readPresentation(source.id)?.draft.slides[1].body).toBe('问题0')
  expect(sheet.questions[0].stem).toBe('问题0')
})
it('放映隔离讲师备注，默认隐藏答案', async () => {
  const d = generateLecture(source)
  const w = mount(LecturePlayer, { props: { draft: d, start: d.slides[1].id } })
  expect(w.text()).not.toContain('原始备注')
  expect(w.text()).not.toContain('参考答案')
  expect(w.text()).toContain('问题0')
  w.unmount()
})
it('AI 使用本页编辑快照，必须经确认才能追加讲稿', async () => {
  const d = generateLecture(source)
  d.slides.shift()
  expect(saveLecture(d)).toBe(true)
  const w = mount(LectureStudio)
  const button = (label: string) => w.findAll('button').find((x) => x.text() === label)!
  await button('AI 设置').trigger('click')
  await flushPromises()
  expect(w.find('[aria-label="AI 设置"]').exists()).toBe(true)
  expect(w.text()).not.toContain('发送追问')
  await w.get('[aria-label="关闭"]').trigger('click')
  expect(explainQuestion).not.toHaveBeenCalled()
  vi.spyOn(window, 'confirm').mockReturnValueOnce(false).mockReturnValue(true)
  await button('AI 生成讲稿').trigger('click')
  expect(explainQuestion).not.toHaveBeenCalled()
  await w.get('[aria-label="当前页内容"]').setValue('人工调整')
  await button('AI 生成讲稿').trigger('click')
  await flushPromises()
  expect(explainQuestion).toHaveBeenCalledWith(
    expect.objectContaining({ stem: '人工调整', material: '材料甲' }),
    [],
    expect.any(String),
  )
  expect(readLecture(source.id)?.slides[0].notes).toBe('原始备注')
  await button('追加到讲师备注').trigger('click')
  await button('保存草稿').trigger('click')
  expect(readLecture(source.id)?.slides[0].notes).toBe('原始备注\n建议讲稿')
  w.unmount()
})
it('导出可下载的 PPTX 文件', async () => {
  const blob = await lecturePpt(generateLecture(source))
  expect(blob.size).toBeGreaterThan(1000)
})
