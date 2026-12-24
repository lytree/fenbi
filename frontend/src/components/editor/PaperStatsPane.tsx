import { computed, defineComponent, onMounted, ref, shallowRef } from 'vue'
import { loadServerSession, serverPapers, serverSets, type ServerPaperSummary, type ServerSet } from '../../shared/api/server-api'
import { PAPER_KINDS, PAPER_KIND_LABEL } from '../../types'
import CompletenessPane from './CompletenessPane'
import './paper-stats.scss'

function publication(p: ServerPaperSummary) {
  if (p.disabled) return '已停用'
  if (p.published === false) return '草稿'
  if (!p.published || p.allowDownload == null) return '状态未知'
  return p.allowDownload ? '可下载' : '已发布 · 禁下载'
}

function coverage(total: number, missing: number) {
  return total ? ((total - missing) * 100 / total).toFixed(1) + '%' : '—'
}

export default defineComponent({
  name: 'PaperStatsPane',
  emits: { locate: (_gid: string) => true },
  setup(_, { emit }) {
    const papers = shallowRef<ServerPaperSummary[]>([])
    const sets = shallowRef(new Map<string, ServerSet>())
    const loading = ref(true)
    const error = ref('')
    const search = ref('')
    const kind = ref('')
    const status = ref('')
    const missingOnly = ref(false)
    const selected = shallowRef<ServerPaperSummary>()

    async function refresh() {
      loading.value = true
      error.value = ''
      try {
        const session = loadServerSession()
        if (!session) throw new Error('请先登录服务器')
        const [list, groups] = await Promise.all([
          serverPapers(session, null, { includeDisabled: true }), serverSets(session),
        ])
        sets.value = new Map(groups.map(s => [s.gid, s]))
        papers.value = list
      } catch (e) {
        error.value = e instanceof Error ? e.message : '试卷加载失败'
      } finally {
        loading.value = false
      }
    }
    onMounted(refresh)

    const rows = computed(() => {
      const query = search.value.trim().toLowerCase()
      return papers.value.flatMap(p => {
        const group = sets.value.get(p.setGid)?.title || '未命名套卷'
        const source = PAPER_KINDS.find(k => k === p.sourceKind) ?? 'other'
        const label = publication(p)
        if ((kind.value && kind.value !== source) || (status.value && status.value !== label)
          || (missingOnly.value && !p.missingAnswers)
          || ![p.name, group, p.examRegion, p.examYear].join(' ').toLowerCase().includes(query)) return []
        return [{ p, group, source, label }]
      }).sort((a, b) => b.p.missingAnswers - a.p.missingAnswers)
    })

    const metrics = computed(() => {
      let total = 0, missing = 0, available = 0, incomplete = 0
      for (const { p, label } of rows.value) {
        total += p.questionCount
        missing += p.missingAnswers
        if (label === '可下载') available++
        if (p.missingAnswers) incomplete++
      }
      return [
        ['试卷数', rows.value.length], ['可下载卷数', available], ['题目数', total],
        ['缺答案题数', missing], ['缺答案卷数', incomplete], ['答案填写率', coverage(total, missing)],
      ]
    })

    return () => {
      if (selected.value) return <div>
        <button class="ghost sm" onClick={() => { selected.value = undefined; void refresh() }}>← 返回试卷统计</button>
        <CompletenessPane paperGid={selected.value.gid} initialSetGid={selected.value.setGid}
          initialLibraryGid={sets.value.get(selected.value.setGid)?.libraryGid} onLocate={gid => emit('locate', gid)} />
      </div>
      if (loading.value) return <div role="status" class="srv-empty">正在汇总试卷…</div>
      if (error.value) return <div role="alert">{error.value} <button class="ghost sm" onClick={refresh}>重试</button></div>
      return <section class="paper-stats">
        <div class="ps-filters">
          <input class="field" type="search" aria-label="搜索试卷" placeholder="卷名、套卷、年份或地区"
            value={search.value} onInput={e => { search.value = (e.target as HTMLInputElement).value }} />
          <select class="field" aria-label="卷种" value={kind.value}
            onChange={e => { kind.value = (e.target as HTMLSelectElement).value }}>
            <option value="">全部卷种</option>
            {PAPER_KINDS.map(k => <option value={k}>{PAPER_KIND_LABEL[k]}</option>)}
          </select>
          <select class="field" aria-label="发布状态" value={status.value}
            onChange={e => { status.value = (e.target as HTMLSelectElement).value }}>
            <option value="">全部状态</option>
            {['可下载', '已发布 · 禁下载', '草稿', '已停用', '状态未知'].map(s => <option value={s}>{s}</option>)}
          </select>
          <label><input type="checkbox" checked={missingOnly.value}
            onChange={e => { missingOnly.value = (e.target as HTMLInputElement).checked }} />只看缺答案</label>
          <button class="ghost sm" onClick={refresh}>刷新</button>
        </div>
        <small>当前账号共 {papers.value.length} 份试卷（含停用卷）。以下按筛选结果汇总，仅计未停用题目。</small>
        <dl aria-live="polite">{metrics.value.map(([name, value]) =>
          <div><dt>{name}</dt><dd>{value}</dd></div>)}</dl>
        {!rows.value.length ? <div class="srv-empty">{papers.value.length ? '没有符合条件的试卷' : '当前账号暂无试卷'}</div>
          : <div class="ps-list">
            <table aria-label="试卷明细">
              <thead><tr>{['试卷 / 套卷', '卷种', '发布状态', '题量', '缺答案', '答案填写率', '操作'].map(h => <th>{h}</th>)}</tr></thead>
              <tbody>{rows.value.map(({ p, group, source, label }) =>
                <tr key={p.gid}>
                  <td>{p.name || '未命名试卷'}<small>{[group, p.examYear, p.examRegion].filter(Boolean).join(' · ')}</small></td>
                  <td>{PAPER_KIND_LABEL[source]}</td>
                  <td class={label === '可下载' ? 'available' : ''}>{label}</td>
                  <td>{p.questionCount}</td>
                  <td class={p.missingAnswers ? 'missing' : ''}>{p.missingAnswers}</td>
                  <td>{coverage(p.questionCount, p.missingAnswers)}</td>
                  <td><button class="ghost sm" onClick={() => { selected.value = p }}>查完整度</button></td>
                </tr>)}</tbody>
            </table>
          </div>}
      </section>
    }
  },
})
