import { computed, defineComponent, onBeforeUnmount, ref, type PropType } from 'vue'
import { kinds, type Entry, type Kind, type useWorkspaces } from '../workspaces'
import type { MindMapNode } from '../types'
import MindMapGraph from './MindMapGraph'
import { theme } from '../theme'
import './workspace.css'

const fields: Record<Kind, Record<string, string>> = {
  words: { pinyin: '拼音', meaning: '释义', example: '例句', comparison: '辨析', note: '备注', source: '来源' },
  cards: { text: '正文（用 ____ 挖空）', answers: '答案（每行一个）', note: '解析', source: '来源' },
  outline: { text: '正文', answers: '填空答案（每行一个）', highlight: '重点', source: '来源' },
  qa: { answer: '答案', note: '解析', scoring: '评分要点' },
  pairs: { note: '补充说明' }, map: { note: '说明' },
}
type State = { favorites: string[]; mastered: string[]; review: string[]; last: string }
type Store = ReturnType<typeof useWorkspaces>
function linked(store: Store, id: string) {
  return store.data.value!.links.flatMap(l => l.firstId === id ? [l.secondId] : l.secondId === id ? [l.firstId] : [])
}
function toggle(list: string[], id: string) {
  return list.includes(id) ? list.filter(v => v !== id) : [...list, id]
}

const Structure = defineComponent({
  props: {
    item: { type: Object as PropType<Entry>, required: true },
    editing: Boolean,
  },
  emits: ['change'],
  setup(p, { emit }) {
    const graph = ref(false), mounted = ref(false), path = ref('0')
    const folded = ref<string[]>([])
    const roots = computed(() => p.item.body.nodes ?? [])
    const entries = computed(() => {
      const result = new Map<string, MindMapNode>()
      function walk(list: MindMapNode[], prefix: string) {
        list.forEach((n, i) => {
          result.set(prefix + i, n)
          walk(n.children ?? [], prefix + i + '.')
        })
      }
      walk(roots.value, '')
      return result
    })
    function select(key: string) {
      path.value = key
      folded.value = folded.value.filter(k => !key.startsWith(k + '.'))
    }
    function outline(list: MindMapNode[], prefix = ''): import('vue-jsx').JSX.Element {
      return <div class="ws-branch">{list.map((node, i) => {
        const key = prefix + i
        const closed = folded.value.includes(key)
        return <div key={key}>
          {!!node.children?.length && <button aria-expanded={!closed} onClick={() => folded.value = toggle(folded.value, key)}>{closed ? '▸' : '▾'}</button>}
          <button class={{active: key === path.value}} onClick={() => select(key)}>{key === path.value && '✓ '}{node.text || '未命名节点'}</button>
          {!closed && node.children && outline(node.children, key + '.')}
        </div>
      })}</div>
    }
    return () => {
      const nodes = roots.value
      const available = nodes.length > 1 || !!nodes[0]?.children?.length
      const mapped = graph.value && available
      const selected = entries.value.get(path.value)
      const parentKey = path.value.split('.').slice(0, -1).join('.')
      const parent = entries.value.get(parentKey)
      const siblings = parent?.children ?? nodes
      const index = selected ? siblings.indexOf(selected) : -1
      function move(delta: number) {
        if (!selected || !siblings[index + delta]) return
        siblings.splice(index, 1)
        siblings.splice(index + delta, 0, selected)
        select((parentKey ? parentKey + '.' : '') + (index + delta))
        emit('change')
      }
      return <div class="ws-structure">
        {available && <div>
          <button class={{active: !mapped}} onClick={() => graph.value = false}>大纲</button>
          <button class={{active: mapped}} onClick={() => { mounted.value = graph.value = true }}>导图</button>
        </div>}
        <div class="ws-views">
          <div class={{concealed: mapped}}>{outline(nodes)}</div>
          {mounted.value && available && <div class={{concealed: !mapped}}>
            <MindMapGraph focusPath={path.value} mode={theme.mode} topic={{id:p.item.id, name:p.item.title, nodes, label:'', pairs:[]}}
              onPick={indices => select(indices.join('.'))}/>
          </div>}
        </div>
        {selected && <strong>当前节点 · {selected.text}</strong>}
        {!p.editing && selected?.body && <p>{selected.body}</p>}
        {p.editing && <>
          {selected && <>
            <label>节点标题<input value={selected.text} onInput={e => { selected.text = (e.target as HTMLInputElement).value; emit('change') }}/></label>
            <label>节点正文<textarea value={selected.body ?? ''} onInput={e => { selected.body = (e.target as HTMLTextAreaElement).value; emit('change') }}/></label>
            <button disabled={index <= 0} onClick={() => move(-1)}>上移</button>
            <button disabled={index >= siblings.length - 1} onClick={() => move(1)}>下移</button>
            <small>父级 · {parent?.text || p.item.title}</small>
            <button onClick={() => {
              const children = selected.children ??= []
              children.push({text:''})
              select(path.value + '.' + (children.length - 1))
              emit('change')
            }}>＋子节点</button>
            <button onClick={() => {
              if (!confirm('移除此节点及其子节点？')) return
              siblings.splice(siblings.indexOf(selected), 1)
              select(parentKey || '0')
              emit('change')
            }}>移除</button>
          </>}
          <button onClick={() => {
            const list = p.item.body.nodes ??= []
            list.push({text:''})
            select(String(list.length - 1))
            emit('change')
          }}>＋节点</button>
        </>}
      </div>
    }
  },
})

const Study = defineComponent({
  props: { item: { type: Object as PropType<Entry>, required: true }, kind: { type: String as PropType<Kind>, required: true } },
  setup(p) {
    const reveal = ref(false), blanks = ref(0), picked = ref(-1), solved = ref<number[]>([]), feedback = ref('')
    const order = (p.item.body.pairs ?? []).map((_, i) => i)
    for (let i = order.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1))
      ;[order[i], order[j]] = [order[j], order[i]]
    }
    return () => {
      const { title, body } = p.item
      const pairs = body.pairs ?? []
      const text = String(body.text ?? '')
      const parts = text.split('____')
      return <article class="ws-study">
        {title !== text || p.kind === 'words' ? <h2>{title}</h2> : null}
        {p.kind === 'words' && <p>{String(body.pinyin ?? '')}</p>}
        {!!body.nodes?.length && p.kind !== 'qa' && <Structure item={p.item}/>}
        {p.kind === 'pairs' ? <>
          <p>{feedback.value || '先选左项，再选对应的右项'}</p>
          <div class="ws-pairs">{pairs.map((pair, i) => <div key={i}>
            <button disabled={solved.value.includes(i)} class={{ active: picked.value === i }} onClick={() => picked.value = i}>{pair.left}</button>
            <button disabled={solved.value.includes(order[i])} onClick={() => {
              if (picked.value < 0) return
              if (picked.value === order[i]) {
                solved.value.push(order[i])
                picked.value = -1
                feedback.value = solved.value.length === pairs.length ? '全部完成' : '配对正确'
              } else feedback.value = '再试一次'
            }}>{pairs[order[i]].right}</button>
          </div>)}</div>
        </> : <>
          {(p.kind === 'cards' || p.kind === 'outline') && <p>{parts.map((part, i) => <span>{part}{i < parts.length - 1 &&
            <strong>{i < blanks.value || reveal.value ? body.answers?.[i] : ' ____ '}</strong>}</span>)}</p>}
          {!reveal.value && blanks.value < parts.length - 1 && <button onClick={() => blanks.value++}>揭示下一空</button>}
          {Object.keys(fields[p.kind]).some(k => k !== 'text' && k !== 'answers' && body[k]) &&
            <button onClick={() => reveal.value = !reveal.value}>{reveal.value ? '收起' : '查看答案与说明'}</button>}
        </>}
        {(reveal.value || p.kind === 'pairs') && Object.entries(fields[p.kind]).map(([key, label]) =>
          key !== 'text' && key !== 'answers' && body[key] ? <p><b>{label}</b>　{String(body[key])}</p> : null)}
      </article>
    }
  },
})

export default defineComponent({
  props: { store: { type: Object as PropType<Store>, required: true }, learning: Boolean },
  emits: ['leave'],
  setup(props, { emit }) {
    const drawer = ref(false)
    const store = props.store
    const data = computed(() => store.data.value!)
    const spaceId = ref(props.learning ? '' : data.value.spaces[0]?.id)
    const space = computed(() => data.value.spaces.find(w => w.id === spaceId.value))
    const directory = ref(''), query = ref(''), tagIds = ref<string[]>([]), selected = ref('')
    const draft = ref<Entry>(), links = ref<string[]>([]), linkQuery = ref(''), preview = ref(false)
    const dirty = ref(false), busy = ref(false), error = ref(''), creating = ref(false)
    const name = ref(''), icon = ref(''), kind = ref<Kind>('words')
    const color = ref(getComputedStyle(document.documentElement).getPropertyValue('--primary').trim())
    const state = ref<State>({ favorites: [], mastered: [], review: [], last: '' })
    try { Object.assign(state.value, JSON.parse(localStorage.getItem(store.progressKey) || '{}')) } catch { /* 空白记录 */ }
    function remember() {
      if (!props.learning) return
      try { localStorage.setItem(store.progressKey, JSON.stringify(state.value)) } catch { error.value = '本机记录保存失败' }
    }
    const filter = ref<'favorites' | 'review' | ''>('')
    const folders = computed(() => data.value.folders.filter(f => f.workspaceId === spaceId.value))
    const tags = computed(() => data.value.tags.filter(t => t.workspaceId === spaceId.value))
    const items = computed(() => {
      const ids = new Set([directory.value])
      if (directory.value) for (const f of folders.value) if (f.parentId && ids.has(f.parentId)) ids.add(f.id)
      return data.value.items.filter(i => i.workspaceId === spaceId.value &&
        (!directory.value || ids.has(i.directoryId)) && tagIds.value.every(t => i.tags.includes(t)) &&
        (!filter.value || state.value[filter.value].includes(i.id)) &&
        (!query.value || (i.title + JSON.stringify(i.body)).includes(query.value.trim())))
    })
    const current = computed(() => data.value.items.find(i => i.id === selected.value))
    function canLeave() { return !busy.value && (!dirty.value || confirm('放弃未保存的修改？')) }
    function reset(id: string) {
      spaceId.value = id
      selected.value = directory.value = query.value = filter.value = ''
      tagIds.value = []
      draft.value = undefined
      dirty.value = preview.value = false
    }
    function open(row: Entry) {
      if (!canLeave()) return
      if (spaceId.value !== row.workspaceId) reset(row.workspaceId)
      drawer.value = false
      selected.value = row.id
      if (props.learning) { state.value.last = row.id; remember(); return }
      draft.value = JSON.parse(JSON.stringify(row))
      links.value = linked(store, row.id)
      linkQuery.value = ''
      dirty.value = !row.id
      preview.value = false
    }
    async function save(payload: object, done: (id: string) => void) {
      if (busy.value) return
      busy.value = true
      error.value = ''
      try {
        const id = await store.edit(payload)
        busy.value = false
        done(id)
      } catch (e) { error.value = String(e) }
      finally { busy.value = false }
    }
    function create(action: 'folder' | 'tag', parent?: string) {
      const title = prompt(action === 'tag' ? '标签名称' : '目录名称')?.trim()
      if (title) void save({ action, workspaceId: spaceId.value, title, directoryId: parent }, () => {})
    }
    function submit() {
      const row = draft.value!
      const body = row.body
      if (space.value?.kind === 'words') body.text = row.title
      if (space.value?.kind === 'qa') body.prompt = row.title
      if (space.value?.kind === 'map') body.name = row.title
      void save({ ...row, id: row.id || undefined, action: 'item', links: links.value }, id => {
        const saved = data.value.items.find(i => i.id === id)
        if (saved) { dirty.value = false; open(saved) }
      })
    }
    function prevent(e: BeforeUnloadEvent) { if (dirty.value) e.preventDefault() }
    window.addEventListener('beforeunload', prevent)
    function sync() { if (props.learning && !document.hidden) void store.refresh() }
    window.addEventListener('online', sync)
    document.addEventListener('visibilitychange', sync)
    onBeforeUnmount(() => {
      window.removeEventListener('beforeunload', prevent)
      window.removeEventListener('online', sync)
      document.removeEventListener('visibilitychange', sync)
    })
    function editor(row: Entry, type: Kind) {
      const body = row.body
      return <section class="ws-edit">
        <div class="ws-line"><button onClick={() => preview.value = !preview.value}>{preview.value ? '返回编辑' : '学习预览'}</button>
          <button class="accent" disabled={busy.value || !row.title.trim() || !row.directoryId} onClick={submit}>保存</button></div>
        {preview.value && <Study item={row} kind={type}/>}
        <div hidden={preview.value}>
          <label>标题<input value={row.title} onInput={e => { row.title = (e.target as HTMLInputElement).value; dirty.value = true }} /></label>
          <label>所在目录<select value={row.directoryId} onChange={e => { row.directoryId = (e.target as HTMLSelectElement).value; dirty.value = true }}>
            {folders.value.map(f => <option value={f.id}>{f.name}</option>)}</select></label>
          {tags.value.map(t => <button class={{ active: row.tags.includes(t.id) }} onClick={() => { row.tags = toggle(row.tags, t.id); dirty.value = true }}># {t.name}</button>)}
          {Object.entries(fields[type]).map(([key,label]) => <label>{label}
            <textarea rows={key === 'text' || key === 'answer' ? 5 : 2} value={key === 'answers' ? body.answers?.join('\n') : String(body[key] ?? '')}
              onInput={e => { const v = (e.target as HTMLTextAreaElement).value; body[key] = key === 'answers' ? (v ? v.split('\n') : []) : v; dirty.value = true }} />
          </label>)}
          {(type === 'outline' || type === 'map') && <Structure key={row.id} item={row} editing onChange={() => dirty.value = true}/>}
          {body.pairs && <>{body.pairs.map((pair,i) => <div class="ws-line">
            {(['left','right'] as const).map(k => <input value={pair[k]} placeholder={k === 'left' ? '左项' : '右项'} onInput={e => { pair[k] = (e.target as HTMLInputElement).value; dirty.value = true }} />)}
            <button onClick={() => { body.pairs!.splice(i,1); dirty.value = true }}>移除</button>
          </div>)}<button onClick={() => { body.pairs!.push({ left:'', right:'' }); dirty.value = true }}>＋配对</button></>}
          <label>关联内容<input placeholder="搜索其他条目" value={linkQuery.value} onInput={e => linkQuery.value = (e.target as HTMLInputElement).value}/></label>
          {data.value.items.filter(i => i.id !== row.id && (links.value.includes(i.id) || linkQuery.value && i.title.includes(linkQuery.value))).slice(0,30).map(i =>
            <button class={{active: links.value.includes(i.id)}} onClick={() => { links.value = toggle(links.value, i.id); dirty.value = true }}>{data.value.spaces.find(w => w.id === i.workspaceId)?.name} · {i.title}</button>)}
        </div>
      </section>
    }
    function dashboard() {
      const last = data.value.items.find(i => i.id === state.value.last)
      return <section class="ws-home"><h1>背诵学习</h1>
        {last && <button class="accent" onClick={() => open(last)}>继续学习　{last.title}</button>}
        <h2>我的工作集</h2><div class="ws-grid">{data.value.spaces.map(w => {
          const list = data.value.items.filter(i => i.workspaceId === w.id)
          const count = list.filter(i => state.value.mastered.includes(i.id)).length
          return <article style={{ borderTopColor: w.color || 'var(--primary)' }}>
            <button onClick={() => reset(w.id)}><small>{kinds[w.kind]}</small><h3>{w.icon} {w.name}</h3>
            <progress value={count} max={list.length || 1}/>　{count} / {list.length}</button>
            {(['favorites','review'] as const).map(k => <button onClick={() => { reset(w.id); filter.value = k }}>{k === 'favorites' ? '收藏' : '复习'} {list.filter(i => state.value[k].includes(i.id)).length}</button>)}
          </article>
        })}</div></section>
    }
    function drill(row: Entry) {
      const pos = items.value.findIndex(i => i.id === row.id)
      const related = linked(store,row.id)
      return <section class="ws-home">
        <div class="ws-line">
          <button onClick={() => selected.value = ''}>← {space.value?.name}</button>
          {pos >= 0 && <span>{pos + 1} / {items.value.length}</span>}
        </div>
        <Study key={row.id} item={row} kind={space.value!.kind}/>
        <div class="ws-line">
          <button disabled={pos <= 0} onClick={() => open(items.value[pos-1])}>上一条</button>
          {(['favorites','review','mastered'] as const).map((k,i) => <button class={{ active: state.value[k].includes(row.id) }} onClick={() => {
            state.value[k] = toggle(state.value[k],row.id)
            remember()
          }}>{['收藏','待复习','已掌握'][i]}</button>)}
          <button disabled={pos < 0 || pos >= items.value.length-1} onClick={() => open(items.value[pos+1])}>下一条</button>
        </div>
        {data.value.items.filter(i => related.includes(i.id)).map(i => <button onClick={() => open(i)}>关联 · {i.title} ↗</button>)}
      </section>
    }
    return () => <div class={['workspace-page', props.learning && 'ws-learn']}>
      <header>{!props.learning && <button class="ws-toggle" aria-expanded={drawer.value} onClick={() => drawer.value = !drawer.value}>{drawer.value ? '收起目录' : '目录'}</button>}{props.learning ? <button onClick={() => reset('')}>我的工作集</button> : <button onClick={() => canLeave() && emit('leave')}>← 题库编辑</button>}
        <b>{space.value?.name || '背诵'}</b><span role="status">{error.value || store.warning.value || (dirty.value ? '尚未保存' : '')}</span></header>
      {props.learning && !space.value ? dashboard() : props.learning && current.value ? drill(current.value) :
        <div class={['ws-columns', { 'ws-drawer': drawer.value || !draft.value }]}>
          {!props.learning && <nav><h3>工作集</h3>{data.value.spaces.map(w =>
            <button class={{active: spaceId.value === w.id}} onClick={() => canLeave() && reset(w.id)}><small style={{color:w.color}}>{w.icon} {kinds[w.kind]}</small>{w.name}</button>)}
            <button onClick={() => creating.value = !creating.value}>＋ 新建工作集</button>
            {creating.value && <form onSubmit={e => { e.preventDefault(); if (canLeave()) void save({ action:'space', title:name.value, kind:kind.value, icon:icon.value, color:color.value }, id => { reset(id); creating.value = false; name.value = '' }) }}>
              <select v-model={kind.value}>{Object.entries(kinds).filter(([k]) => k !== 'map').map(([k,n]) => <option value={k}>{n}</option>)}</select>
              <input required placeholder="名称" v-model={name.value}/><input placeholder="图标" v-model={icon.value}/><input type="color" v-model={color.value}/><button class="accent">创建</button>
            </form>}
          </nav>}
          <nav><h3>目录</h3><button class={{active: !directory.value}} onClick={() => { directory.value = ''; filter.value = '' }}>全部内容</button>
            {folders.value.map(f => <button class={{active: directory.value === f.id}} onClick={() => directory.value = f.id}>{f.parentId ? '　└ ' : ''}{f.name}</button>)}
            {!props.learning && <><button onClick={() => create('folder')}>＋ 目录</button>
              {directory.value && (space.value?.kind === 'outline' || space.value?.kind === 'cards' && !folders.value.find(f => f.id === directory.value)?.parentId) &&
                <button onClick={() => create('folder',directory.value)}>＋ 子目录</button>}</>}
            <h3>标签</h3>{tags.value.map(t => <button class={{active:tagIds.value.includes(t.id)}} onClick={() => tagIds.value = toggle(tagIds.value,t.id)}># {t.name}</button>)}
            {!props.learning && <button onClick={() => create('tag')}>＋ 标签</button>}
          </nav>
          <nav><h3>条目 · {items.value.length}</h3><input placeholder="搜索当前工作集" v-model={query.value}/>
            {!props.learning && <button class="accent" disabled={!folders.value.length} onClick={() => open({ id:'', title:'', workspaceId:spaceId.value, directoryId:directory.value || folders.value[0].id, tags:[...tagIds.value], body:(space.value?.kind === 'map' || space.value?.kind === 'outline') ? {nodes:[]} : space.value?.kind === 'pairs' ? {pairs:[]} : {} })}>{folders.value.length ? (space.value?.kind === 'outline' || space.value?.kind === 'map' ? '＋ 新建结构笔记' : '＋ 新建条目') : '请先创建目录'}</button>}
            {items.value.map(i => <button key={i.id} class={{active:selected.value === i.id}} onClick={() => open(i)}>{i.title}</button>)}
          </nav>
          {!props.learning && (draft.value && space.value ? editor(draft.value,space.value.kind) : <section class="ws-empty">选择条目开始编辑</section>)}
        </div>}
    </div>
  },
})
