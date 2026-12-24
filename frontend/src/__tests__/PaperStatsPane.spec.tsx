import { flushPromises, mount } from '@vue/test-utils'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import PaperStatsPane from '../components/editor/PaperStatsPane'
import { serverPapers } from '../shared/api/server-api'

vi.mock('../shared/api/server-api', () => ({
  loadServerSession: () => ({}),
  serverSets: async () => [{ gid: 'set', title: '省考', libraryGid: 'library' }],
  serverPapers: vi.fn(),
}))
vi.mock('../components/editor/CompletenessPane', () => ({
  default: {
    props: ['paperGid', 'initialLibraryGid', 'initialSetGid'],
    template: '<div>检查 {{initialLibraryGid}} / {{initialSetGid}} / {{paperGid}}</div>',
  },
}))

const base = {
  setGid: 'set', profile: 'GENERAL', durationMin: 60, totalScore: 100, rev: 1,
  published: true, allowDownload: true, sourceKind: 'real', questionCount: 8, missingAnswers: 0,
}
const papers = [
  { ...base, gid: 'a', name: '甲卷', examYear: '2025' },
  { ...base, gid: 'b', name: '乙卷', published: false, sourceKind: 'mock', questionCount: 2, missingAnswers: 1 },
  { ...base, gid: 'c', name: '丙卷', disabled: true, questionCount: 0 },
]

describe('试卷情况统计', () => {
  beforeEach(() => { vi.mocked(serverPapers).mockReset().mockResolvedValue(papers) })

  it('按总题量计算填写率，停用优先，空卷无比率，筛选同步更新汇总', async () => {
    const w = mount(PaperStatsPane)
    await flushPromises()
    expect(serverPapers).toHaveBeenCalledWith({}, null, { includeDisabled: true })
    const values = () => w.findAll('dd').map(el => el.text())
    expect(values()).toEqual(['3', '1', '10', '1', '1', '90.0%'])
    expect(w.get('tbody tr').text()).toContain('乙卷')
    await w.get('[aria-label="发布状态"]').setValue('已停用')
    expect(values()).toEqual(['1', '0', '0', '0', '0', '—'])
    await w.get('[aria-label="发布状态"]').setValue('')
    await w.get('input[type="search"]').setValue('省考')
    await w.get('input[type="checkbox"]').setValue(true)
    expect(values()).toEqual(['1', '0', '2', '1', '1', '50.0%'])
    await w.get('[aria-label="卷种"]').setValue('real')
    expect(w.text()).toContain('没有符合条件')
  })

  it('打开选中的试卷，返回时保留条件并刷新', async () => {
    const w = mount(PaperStatsPane)
    await flushPromises()
    await w.get('input[type="search"]').setValue('2025')
    await w.get('tbody button').trigger('click')
    expect(w.text()).toContain('检查 library / set / a')
    await w.get('button').trigger('click')
    await flushPromises()
    expect(serverPapers).toHaveBeenCalledTimes(2)
    expect(w.findAll('tbody tr')).toHaveLength(1)
  })

  it('失败后可重试，区分无数据和请求失败', async () => {
    vi.mocked(serverPapers).mockRejectedValueOnce(new Error('连接失败')).mockResolvedValueOnce([])
    const w = mount(PaperStatsPane)
    await flushPromises()
    expect(w.get('[role="alert"]').text()).toContain('连接失败')
    await w.get('button').trigger('click')
    await flushPromises()
    expect(w.text()).toContain('当前账号暂无试卷')
  })
})
