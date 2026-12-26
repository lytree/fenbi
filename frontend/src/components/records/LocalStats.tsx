import { defineComponent, ref } from 'vue'
import { openSet, loadSets, state } from '../../store'
import { showHome } from '../../shared/ui/home-view'

export const LocalStats = defineComponent({
  setup() {
    const query = ref('')
    const incomplete = ref(false)
    const error = ref('')
    async function run(id?: number) {
      error.value = ''
      try {
        if (id === undefined) await loadSets()
        else {
          if (await openSet(id)) showHome.value = false
        }
      } catch (err) { error.value = String(err) }
    }
    return () => {
      const sets = state.sets.filter(s => !s.archived && s.id > 0)
      const sum = (key: 'questionCount' | 'paperCount' | 'missingAnswers') => sets.reduce((n,s) => n + s[key], 0)
      const total = sum('questionCount')
      const missing = sum('missingAnswers')
      const rows = sets.filter(s => s.title.includes(query.value.trim()) && (!incomplete.value || s.missingAnswers))
      return <section class="local-stats">
        <h3>本地题库 · 未归档套卷</h3>
        <div class="stats-metrics">{['试卷总数','题目总数','答案完整率','缺答案题数'].map((name,i) =>
          <button key={name} aria-pressed={i === 3 && incomplete.value} onClick={() => { incomplete.value = i === 3 && !incomplete.value; query.value = '' }}>
            {name}<strong>{[sum('paperCount'),total,total ? ((total-missing)*100/total).toFixed(1)+'%' : '—',missing][i]}</strong>
          </button>)}</div>
        <input class="field" type="search" placeholder="搜索套卷" value={query.value} onInput={ev => query.value = (ev.target as HTMLInputElement).value}/>
        <button class="ghost" onClick={() => run()}>刷新</button>
        {error.value && <p role="alert">{error.value}</p>}
        {!rows.length && <p>暂无匹配的套卷</p>}
        {rows.map(s => <button class="stats-set" key={s.id} onClick={() => run(s.id)}>
          <b>{s.title}</b><span>{s.paperCount} 卷 · {s.questionCount} 题</span>
          <progress max={s.questionCount || 1} value={s.questionCount-s.missingAnswers}/>
          <span>缺 {s.missingAnswers} 答案　→</span>
        </button>)}
      </section>
    }
  },
})
