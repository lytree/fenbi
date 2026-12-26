import {webState} from '../../shared/api/web-state'
import { defineComponent, ref, type PropType } from 'vue'
import type { CustomQuestion as Question, Entry } from '../../features/workspace/workspaces'

const types = { single: '单选题', multiple: '多选题', judge: '判断题' }
const letter = (i: number) => String.fromCharCode(65 + i)
function choose(q: Question, value: string, key: string) {
  if (q.type !== 'multiple') return key
  return value.includes(key) ? value.replace(key, '') : [...value, key].sort().join('')
}

export default defineComponent({
  props: { item: { type: Object as PropType<Entry>, required: true }, editing: Boolean, progress: String },
  emits: ['change'],
  setup(p, { emit }) {
    const dialog = ref<HTMLDialogElement>(), edit = ref<Question>(), index = ref(0)
    const message = ref(''), pick = ref(''), checked = ref(false)
    const questions = () => p.item.body.customQuestions ?? []
    const record = (q: Question) => JSON.stringify([p.progress, p.item.id, q.id])
    function start(i: number) {
      index.value = i
      const q = questions()[i]
      message.value = pick.value = ''
      checked.value = false
      if (p.editing) edit.value = q ? { ...q, options: [...q.options] } : {
        id: Array.from(crypto.getRandomValues(new Uint32Array(4))).join('-'),
        type: 'single', stem: '', options: ['', '', '', ''], answer: '', explanation: '',
      }
      else if (p.progress) {
        try { pick.value = webState.getItem(record(q)) ?? '' } catch { message.value = '无法读取本机记录' }
      }
      if (!dialog.value?.open) dialog.value?.showModal()
    }
    function update(list: Question[]) {
      p.item.body.customQuestions = list
      emit('change')
    }
    function commit(q: Question) {
      const options = q.options.map(o => o.trim())
      if (!q.stem.trim() || options.some(o => !o) || q.answer.length < (q.type === 'multiple' ? 2 : 1)) {
        message.value = '请填写题干、每个选项并选择正确答案，多选题至少选两项'
        return
      }
      const list = [...questions()]
      list[index.value] = { ...q, stem: q.stem.trim(), options }
      update(list)
      dialog.value?.close()
    }
    function move(i: number, to: number) {
      const list = [...questions()]
      list.splice(to, 0, ...list.splice(i, 1))
      update(list)
    }
    function form(q: Question) {
      return <>
        <label>题型<select v-model={q.type} onChange={e => {
          q.type = (e.target as HTMLSelectElement).value as Question['type']
          q.options = q.type === 'judge' ? ['正确','错误'] : ['', '', '', '']
          q.answer = ''
        }}>{Object.entries(types).map(([k,v]) => <option value={k}>{v}</option>)}</select></label>
        <label>题干<textarea v-model={q.stem}/></label>
        选项 · 点击字母设置答案
        {q.options.map((_, i) => <div class="ws-line">
          <button aria-pressed={q.answer.includes(letter(i))} class={{active:q.answer.includes(letter(i))}}
            onClick={() => q.answer = choose(q,q.answer,letter(i))}>{letter(i)}</button>
          <input aria-label={'选项 ' + letter(i)} disabled={q.type === 'judge'} v-model={q.options[i]}/>
        </div>)}
        {q.type !== 'judge' && <>
          <button disabled={q.options.length >= 8} onClick={() => q.options.push('')}>＋ 选项</button>
          <button disabled={q.options.length <= 2} onClick={() => { q.options.pop(); q.answer = q.answer.replace(letter(q.options.length),'') }}>去掉末项</button>
        </>}
        <p>答案　{q.answer || '未选择'}</p>
        <label>解析<textarea v-model={q.explanation}/></label>
        <button onClick={() => dialog.value?.close()}>取消</button>
        <button class="accent" onClick={() => commit(q)}>{index.value === questions().length ? '加入当前条目' : '确认修改'}</button>
      </>
    }
    function practice(q: Question) {
      return <>
        <small>第 {index.value+1} / {questions().length} 题 · {types[q.type]}</small>
        <h3>{q.stem}</h3>
        {q.options.map((o,i) => <button class={['ws-choice', {active:pick.value.includes(letter(i))}]}
          aria-pressed={pick.value.includes(letter(i))} onClick={() => {
            pick.value = choose(q,pick.value,letter(i)); checked.value = false
          }}>{letter(i)}　{o}</button>)}
        {checked.value && <p role="status">{pick.value === q.answer ? '答对了' : '答错了'} · 答案 {q.answer}<br/>{q.explanation}</p>}
        <button disabled={!index.value} onClick={() => start(index.value-1)}>上一题</button>
        <button class="accent" disabled={!pick.value} onClick={() => {
          checked.value = true
          if (p.progress) try { webState.setItem(record(q), pick.value) } catch { message.value = '本机记录保存失败' }
        }}>核对答案</button>
        <button disabled={index.value+1 >= questions().length} onClick={() => start(index.value+1)}>下一题</button>
        <button onClick={() => dialog.value?.close()}>返回正文</button>
      </>
    }
    return () => {
      const list = questions()
      if (p.progress && (p.item.customQuestionCount ?? 0) > list.length) return <p>题目未完整下载，请联网更新离线副本</p>
      if (!p.editing && !list.length) return null
      return <section class="ws-questions">
        <div class="ws-line"><h3>关联题目（{list.length}）</h3>
          {p.editing && <button class="accent" onClick={() => start(list.length)}>＋ 自定义添加</button>}</div>
        {list.map((q,i) => <div class="ws-line ws-question" key={q.id}>
          <button onClick={() => start(i)}>{i+1}　{q.stem}<small>{types[q.type]}</small></button>
          {p.editing && <>
            <button onClick={() => start(i)}>编辑</button>
            <button aria-label="上移" disabled={!i} onClick={() => move(i,i-1)}>↑</button>
            <button aria-label="下移" disabled={i===list.length-1} onClick={() => move(i,i+1)}>↓</button>
            <button class="ws-danger" onClick={() => update(list.filter(x => x.id !== q.id))}>移除</button>
          </>}
        </div>)}
        <dialog ref={dialog} aria-label="关联题目">
          {p.editing ? edit.value && form(edit.value) : list[index.value] && practice(list[index.value])}
          <p role="alert">{message.value}</p>
        </dialog>
      </section>
    }
  },
})
