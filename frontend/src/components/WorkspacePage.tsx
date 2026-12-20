import Questions from './WorkspaceQuestions'
import { nextTick, watch, computed, defineComponent, onBeforeUnmount, ref, type PropType } from 'vue'
import { kinds, type Entry, type WorkspaceDraft, type Kind, type useWorkspaces } from '../workspaces'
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
    startMapped: Boolean,
  },
  emits: ['change'],
  setup(p, { emit }) {
    const graph = ref(p.startMapped), mounted = ref(p.startMapped), path = ref('0')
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
        {available && <div class="ws-view-switch">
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

const AndroidStudy = defineComponent({
  props: { item: { type: Object as PropType<Entry>, required: true }, kind: { type: String as PropType<Kind>, required: true }, metadata: Object },
  setup(p) {
    const shown = ref(0), reveal = ref(false), wrong = ref(-1)
    const example = ref<HTMLDialogElement>(), question = ref(0), pick = ref(''), checked = ref(false)
    function shuffle() {
      const ids = (p.item.body.pairs ?? []).map((_, i) => i)
      for (let i = ids.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1))
        ;[ids[i], ids[j]] = [ids[j], ids[i]]
      }
      return ids
    }
    const prompts = ref(shuffle()), choices = ref(shuffle())
    return () => {
      const { title, body } = p.item
      const value = (key: string) => String(body[key] ?? '').trim()
      const section = (key: string, heading: string) => value(key) && (
        key === 'source' ? <div class="ws-citation"><span>{heading}</span>{value(key)}</div> :
          <section class={['ws-reading-section', 'ws-reading-' + key]}>
            <h4>{heading}</h4><p>{value(key)}</p>
          </section>
      )
      const text = value('text'), parts = text.split('____'), answers = body.answers ?? []
      const pairs = body.pairs ?? [], target = pairs[prompts.value[shown.value]]
      const examples: { title?: string, stem?: string, options?: string[], answer?: string, explanation?: string }[] =
        Array.isArray(body.questions) ? body.questions.filter(q => q && typeof q === 'object') : []
      const q = examples[question.value], stem = q?.stem || q?.title
      const valid = stem && Array.isArray(q.options) && q.options.length && q.options.every(o => String(o).trim())
      const answer = String(q?.answer ?? '').trim().toUpperCase()
      const letter = (i: number) => String.fromCharCode(65+i)
      const gradable = valid && q.options?.some((_,i) => letter(i) === answer)
      return <article class={['ws-android-body', 'ws-preview-' + p.kind]}>
        <div class="ws-reading-head">
          {p.kind !== 'words' && <div class="ws-kind">{p.kind === 'map' ? '思维导图' : kinds[p.kind]}</div>}
          {(parts.length === 1 || title !== text) && <h2>{title}</h2>}
          {p.kind === 'words' && value('pinyin') && <div class="ws-pronunciation">{value('pinyin')}</div>}
          {p.metadata}
        </div>
        {p.kind === 'words' ? <>
          {section('meaning','释义')}{section('example','例句')}{section('comparison','辨析')}
          {examples.map((e,i) => <button onClick={() => {
            question.value = i
            checked.value = false
            pick.value = ''
            example.value?.showModal()
          }}>题目实例 {i+1} · {e.title || '打开题目'}</button>)}
          {q && <dialog ref={example}>
            <h3>{valid && !gradable ? '暂无有效答案 · ' : ''}{stem}</h3>
            {valid ? q.options?.map((o,i) => <button class={['ws-choice', pick.value === letter(i) && 'active']}
              disabled={checked.value} onClick={() => pick.value = letter(i)}>{letter(i)}　{o}</button>) : <p>题面不完整</p>}
            {checked.value ? <p>{pick.value === answer ? '答对了' : '答错了'} · 正确选项 {answer}<br/>{q.explanation}</p> :
              !!gradable && <button class="accent" disabled={!pick.value} onClick={() => checked.value = true}>核对答案</button>}
            <button onClick={() => example.value?.close()}>返回词条</button>
          </dialog>}
        </> : p.kind === 'qa' ? value('answer') ? <>
          <button class="accent" aria-expanded={reveal.value} onClick={() => reveal.value = !reveal.value}>{reveal.value ? '收起答案' : '查看答案'}</button>
          {reveal.value && <>{section('answer','参考答案')}{section('note','解析')}{section('scoring','评分要点')}</>}
        </> : <p>此条目暂无答案</p> : p.kind === 'pairs' ? !pairs.length ? <p>暂无配对内容</p> : target ? <>
          <div class="ws-match-prompt"><span>本轮 {shown.value+1} / {pairs.length}</span><strong>{target.left}</strong></div>
          {choices.value.map((i,n) => <button key={i} class={['ws-match', wrong.value === i && 'miss']} onClick={() => {
            wrong.value = pairs[i].right !== target.right ? i : -1
            if (wrong.value < 0) shown.value++
          }}><span>{n+1}</span>{pairs[i].right}{wrong.value === i && <em role="status">再试一次</em>}</button>)}
        </> : <><p class="ws-match-prompt">本轮完成 · {pairs.length} 组全部配对成功</p><button class="accent" onClick={() => {
          prompts.value = shuffle()
          choices.value = shuffle()
          shown.value = 0
        }}>再练一轮</button></> : <>
          {parts.length === 1 ? text && text !== title && <p class="ws-reading-text">{text}</p> :
            answers.length !== parts.length-1 || answers.some(a => !a.trim()) ? <><p>{text}</p><p role="alert">空位与答案不匹配</p></> : <>
              <div class="ws-recall-count">已揭示 {shown.value} / {answers.length}<progress max={answers.length} value={shown.value}/></div>
              <p class="ws-blanks">{parts.map((part,i) => <span>{part}{i < answers.length && (i < shown.value ?
                <strong>【{answers[i]}】</strong> : <span class="ws-gap">〔空{i+1}〕</span>)}</span>)}</p>
              <button class="accent" onClick={() => shown.value = shown.value < answers.length ? shown.value+1 : 0}>
                {shown.value < answers.length ? '揭示第 '+(shown.value+1)+' 空' : '重新背诵'}</button>
            </>}
          {!!body.nodes?.length && <Structure item={p.item} startMapped={p.kind === 'map'}/>}
          {section('highlight','重点')}
        </>}
        {p.kind !== 'qa' && section('note','说明')}
        {section('source','出处')}
        <Questions key={JSON.stringify(body.customQuestions)} item={p.item}/>
        {(p.item.customQuestionCount ?? 0) > (body.customQuestions?.length ?? 0) && <p>题目未完整下载，请联网更新离线副本</p>}
      </article>
    }
  },
})
const Study = defineComponent({
  props: { metadata: Object, item: { type: Object as PropType<Entry>, required: true }, kind: { type: String as PropType<Kind>, required: true } },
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
        {p.metadata}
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
  setup(props, { expose }) {
    const list = ref<HTMLElement>()
    const collapsed = ref(false)
    const hidePreview = ref(false)
    expose({ canLeave, collapsed, hidePreview, title: computed(() => space.value?.name), focusEditor: () => list.value?.scrollTo?.(0, 0) })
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
    const storageKey = store.progressKey + ':drafts'
    const drafts = ref<Record<string,WorkspaceDraft>>({})
    if (!props.learning) try { drafts.value = JSON.parse(localStorage.getItem(storageKey) || '{}') }
    catch { error.value = '本机草稿读取失败' }
    const rows = computed(() => [
      ...data.value.items.map(i => drafts.value[i.id]?.row ?? i),
      ...Object.values(drafts.value).filter(d => d.fresh).map(d => d.row),
    ])
    const published = (id: string) => data.value.items.find(i => i.id === id)
    function writeDrafts(next: Record<string,WorkspaceDraft>) {
      try {
        localStorage.setItem(storageKey, JSON.stringify(next))
        drafts.value = next
        return true
      } catch { error.value = '本机草稿写入失败'; return false }
    }
    const conflicts = ref(new Set<string>())
    let syncing = false
    let draftGeneration = 0
    async function fetchDrafts() {
      if (props.learning || syncing || busy.value || dirty.value) return
      syncing = true
      const generation = draftGeneration
      try {
        const remote = await store.drafts()
        if (generation !== draftGeneration || busy.value || dirty.value) return
        conflicts.value.clear()
        const next: Record<string, WorkspaceDraft> = Object.fromEntries(remote.map(d => [d.row.id,d]))
        for (const [id,d] of Object.entries(drafts.value)) {
          if (d.version && !d.pending) continue
          const cloud = next[id]
          if (cloud && JSON.stringify(cloud.row) === JSON.stringify(d.row) &&
              JSON.stringify(cloud.links) === JSON.stringify(d.links)) continue
          if (cloud?.version !== d.version) conflicts.value.add(id)
          next[id] = d
        }
        if (draft.value && drafts.value[draft.value.id]?.version !== next[draft.value.id]?.version) {
          const id = draft.value.id
          const fresh = next[id]?.row ?? published(id)
          if (fresh) {
            draft.value = JSON.parse(JSON.stringify(fresh))
            links.value = [...(next[id]?.links ?? linked(store,id))]
          } else {
            draft.value = undefined
            selected.value = ''
          }
        }
        writeDrafts(next)
      } catch { error.value = '云端草稿暂不可用，保留本机草稿' }
      finally { syncing = false }
    }
    if (!props.learning) void fetchDrafts()
    async function preserveCopy(row: Entry) {
      const copyId = 'draft-' + crypto.getRandomValues(new Uint32Array(4)).join('-')
      const copy: WorkspaceDraft = {row:{...row,id:copyId,title:row.title + '（本机副本）'},links:[...links.value],fresh:true,pending:true}
      const next = {...drafts.value,[copyId]:JSON.parse(JSON.stringify(copy))}
      delete next[row.id]
      if (!writeDrafts(next)) return
      conflicts.value.delete(row.id)
      dirty.value = false
      open(copy.row)
      await fetchDrafts()
      error.value = '修改已另存为本机草稿。可在原条目查看云端版本。'
    }
    async function keep(row: Entry) {
      const id = row.id || 'draft-' + crypto.getRandomValues(new Uint32Array(4)).join('-')
      draftGeneration++
      const previous = drafts.value[id]
      const snapshot: WorkspaceDraft = JSON.parse(JSON.stringify({ row: {...row,id}, links: links.value,
        fresh: previous?.fresh ?? !row.id, base: previous?.base ?? JSON.stringify(published(id)) }))
      const local = {...snapshot, version:previous?.version, pending:true}
      if (!writeDrafts({...drafts.value,[id]:local})) return
      selected.value = row.id = id
      dirty.value = false
      busy.value = true
      error.value = '草稿已保存到本机，正在同步'
      try {
        const result = await store.commit({action:'draft', id, workspaceId:row.workspaceId,
          draftVersion:previous?.version, body:snapshot})
        if (writeDrafts({...drafts.value,[id]:{...snapshot,version:result.cursor}})) error.value = '草稿已同步'
      } catch (e) {
        error.value = '已保存本机草稿，未确认同步。' + String(e)
        busy.value = false
        await fetchDrafts()
      } finally { busy.value = false }
    }
    function forget(id: string) {
      const next = {...drafts.value}
      delete next[id]
      return writeDrafts(next)
    }
    const renaming = ref(''), titleInput = ref(''), titleError = ref('')
    function rename(place: string) {
      renaming.value = place
      titleInput.value = draft.value!.title
      titleError.value = ''
      void nextTick(() => document.querySelector<HTMLInputElement>('.ws-rename input')?.select())
    }
    function titleForm(row: Entry) {
      return <form class="ws-rename" onSubmit={e => {
        e.preventDefault()
        if (!titleInput.value.trim()) { titleError.value = '名称不能为空'; return }
        row.title = titleInput.value.trim()
        dirty.value = true
        renaming.value = ''
      }}>
        <input aria-label="条目名称" v-model={titleInput.value} onKeydown={e => { if (e.key === 'Escape') renaming.value = '' }}/>
        <span role="alert">{titleError.value}</span><button>确认</button>
        <button type="button" onClick={() => renaming.value = ''}>取消</button>
      </form>
    }
    const tagDialog = ref<HTMLDialogElement>(), deleteDialog = ref<HTMLDialogElement>()
    const pending = ref<string[]>([]), search = ref('')
    const uncertain = ref('')
    async function remove(row: Entry) {
      const id = row.id
      const position = items.value.findIndex(i => i.id === id)
      const neighbor = items.value[position+1] ?? items.value[position-1]
      function finish() {
        if (drafts.value[id] && !forget(id)) return
        dirty.value = false
        draft.value = undefined
        selected.value = ''
        if (neighbor) open(neighbor)
      }
      deleteDialog.value?.close()
      const local = drafts.value[id]
      if (conflicts.value.has(id)) { error.value = '请先处理草稿冲突'; return }
      if (local?.fresh && local.version) {
        await save({action:'discard', workspaceId:row.workspaceId,id,draftVersion:local.version},finish)
        return
      }
      if (!id || local?.fresh) return finish()
      if (!published(id)?.canDelete && uncertain.value !== id) return
      if (uncertain.value === id) {
        await store.refresh()
        if (store.warning.value) return
        uncertain.value = ''
        if (!published(id)) return finish()
        error.value = '条目仍存在，请重新确认删除'
        return
      }
      await save({action:'delete',workspaceId:row.workspaceId,id,draftVersion:local?.version}, () => {
        if (!published(id)) finish()
        else uncertain.value = id
      })
      if (published(id)) uncertain.value = id
    }
    function meta(row: Entry) {
      const folder = folders.value.find(f => f.id === row.directoryId)?.name
      const names = tags.value.filter(t => row.tags.includes(t.id)).map(t => t.name)
      const value = [folder && '分类：'+folder, names.length ? '标签：'+names.join('、') : ''].filter(Boolean).join(' · ')
      return value ? <small>{value}</small> : null
    }
    const items = computed(() => {
      const ids = new Set([directory.value])
      if (directory.value) for (const f of folders.value) if (f.parentId && ids.has(f.parentId)) ids.add(f.id)
      return rows.value.filter(i => i.workspaceId === spaceId.value &&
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
      renaming.value = ''
      draft.value = undefined
      dirty.value = preview.value = false
    }
    function open(row: Entry) {
      if (row.id && draft.value?.id === row.id) { drawer.value = false; list.value?.scrollTo?.(0, 0); return }
      if (!canLeave()) return
      renaming.value = ''
      error.value = ''
      if (spaceId.value !== row.workspaceId) reset(row.workspaceId)
      drawer.value = false
      selected.value = row.id
      if (props.learning) { state.value.last = row.id; remember(); return }
      void nextTick(() => list.value?.scrollTo?.(0, 0))
      draft.value = JSON.parse(JSON.stringify(row))
      links.value = [...(drafts.value[row.id]?.links ?? linked(store, row.id))]
      linkQuery.value = ''
      dirty.value = !row.id
      preview.value = false
    }
    if (!props.learning) watch(() => items.value[0], first => {
      if (dirty.value || busy.value || renaming.value) return
      if (draft.value && items.value.some(i => i.id === draft.value?.id)) return
      if (first) open(first)
      else draft.value = undefined
    }, { immediate: true })
    async function save(payload: object, done: (id: string) => void) {
      if (busy.value) return
      draftGeneration++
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
      row.title = row.title.trim()
      const body = row.body
      if (space.value?.kind === 'words') body.text = row.title
      if (space.value?.kind === 'qa') body.prompt = row.title
      if (space.value?.kind === 'map') body.name = row.title
      const local = drafts.value[row.id]
      if (local && !local.fresh && local.base !== JSON.stringify(published(row.id))) {
        error.value = '已发布内容已变化，请核对本机草稿'
        return
      }
      void save({ ...row, id: local?.fresh ? undefined : row.id || undefined, action: 'item', draftId:local ? row.id : undefined, draftVersion:local?.version, links: links.value }, id => {
        const saved = data.value.items.find(i => i.id === id)
        if (saved) {
          if (local) forget(row.id)
          dirty.value = false
          draft.value = undefined
          open(saved)
        } else error.value = '发布已提交，请刷新核对'
      })
    }
    function prevent(e: BeforeUnloadEvent) { if (dirty.value) e.preventDefault() }
    window.addEventListener('beforeunload', prevent)
    function sync() {
      if (document.hidden) return
      if (props.learning) void store.refresh()
      else if (!dirty.value && !busy.value) void store.refresh().then(fetchDrafts)
    }
    window.addEventListener('online', sync)
    document.addEventListener('visibilitychange', sync)
    onBeforeUnmount(() => {
      window.removeEventListener('beforeunload', prevent)
      window.removeEventListener('online', sync)
      document.removeEventListener('visibilitychange', sync)
    })
    const catalogOpen = ref(false), browsing = ref(''), catalog = ref<HTMLDialogElement>(), marks = ref<HTMLDialogElement>()
    const marked = ref<Record<string,string[]>>({})
    watch([draft, items], () => browsing.value = '')
    function androidPreview(row: Entry, type: Kind) {
      const scope = items.value
      const active = scope.find(i => i.id === browsing.value) ?? row
      const pos = scope.findIndex(i => i.id === active.id)
      const move = (id: string) => {
        browsing.value = id === row.id ? '' : id
        catalog.value?.close()
      }
      return <div class="ws-android">
        <div class="ws-android-bar">
          <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linejoin="round" aria-hidden="true">
            <path d="M12 6Q7 3 2 5v14q5-2 10 1 5-3 10-1V5q-5-2-10 1v14"/>
          </svg>
          <b>{space.value?.name}</b>
          {pos >= 0 && <span>{pos+1} / {scope.length}</span>}
          <button aria-label="学习标记" onClick={() => marks.value?.showModal()}>•••</button></div>
        {pos >= 0 && <div class="ws-reading-progress"><div style={{width: (pos+1)*100/scope.length+'%'}}/></div>}
        <dialog ref={marks} aria-label="学习标记">
          {['收藏','待复习','已掌握'].map(name => <label><input type="checkbox"
            checked={marked.value[active.id]?.includes(name)}
            onChange={() => marked.value[active.id] = toggle(marked.value[active.id] ?? [], name)}/>{name}</label>)}
          <button onClick={() => marks.value?.close()}>确定</button>
        </dialog>
        <div class="ws-android-scroll" key={active.id}>
          <AndroidStudy key={JSON.stringify([active.body.pairs, active.body.text, active.body.answers])}
            item={active} kind={type} metadata={<div class="ws-reading-tags">
              {folders.value.filter(f => f.id === active.directoryId).map(f => <span class="ws-category">{f.name}</span>)}
              {tags.value.filter(t => active.tags.includes(t.id)).map(t => <span>{t.name}</span>)}
            </div>}/>
        </div>
        {pos >= 0 && scope.length > 1 && <div class="ws-android-nav">
          <button disabled={!pos} onClick={() => move(scope[pos-1].id)}>‹ 上一条</button>
          <button onClick={() => { catalogOpen.value = true; catalog.value?.showModal() }}>目录　{pos+1}/{scope.length}</button>
          <button class="active" disabled={pos === scope.length-1} onClick={() => move(scope[pos+1].id)}>下一条 ›</button>
        </div>}
        <dialog ref={catalog} onClose={() => catalogOpen.value = false} aria-label="目录">
          {catalogOpen.value && scope.map((i,n) => <button class={['ws-choice', n === pos && 'active']} onClick={() => move(i.id)}>
            {n === pos && '✓ 当前 · '}{i.id === row.id ? row.title : i.title}</button>)}
        </dialog>
      </div>
    }
    function editor(row: Entry, type: Kind) {
      const body = row.body
      const saved = drafts.value[row.id]
      const conflict = conflicts.value.has(row.id) || (saved && !saved.fresh && saved.base !== JSON.stringify(published(row.id)))
      return <section class="ws-edit">
        <div class="ws-line"><button class="ws-inline-preview" onClick={() => preview.value = !preview.value}>{preview.value ? '返回编辑' : '学习预览'}</button>
          <button disabled={busy.value || !!renaming.value || !row.title.trim()} onClick={() => keep(row)}>保存草稿</button>
          <button class="accent" disabled={busy.value || !!conflict || !!renaming.value || !row.title.trim() || !row.directoryId} onClick={submit}>发布</button></div>
        {conflict && <p role="alert">云端版本已变化。另存本机副本可保留当前修改，再查看云端版本。
          <button disabled={busy.value} onClick={() => preserveCopy(row)}>另存本机副本</button></p>}
        {preview.value && androidPreview(row,type)}
        <div hidden={preview.value} inert={busy.value}>
          {!row.id ? <label>标题<input v-model={row.title} onInput={() => dirty.value = true}/></label> :
            renaming.value === 'detail' ? titleForm(row) : <div class="ws-line"><h2 onDblclick={() => rename('detail')}>{row.title}</h2>
              <button onClick={() => rename('detail')}>重命名</button></div>}
          {meta(row)}
          <div class="ws-properties"><strong>条目属性</strong>
          <label>分类 · 所在目录<select value={row.directoryId} onChange={e => { row.directoryId = (e.target as HTMLSelectElement).value; dirty.value = true }}>
            {folders.value.map(f => <option value={f.id}>{f.name}</option>)}</select></label>
          {tags.value.filter(t => row.tags.includes(t.id)).map(t => <button class="active" onClick={() => {
            row.tags = toggle(row.tags,t.id); dirty.value = true
          }}>{t.name} ×</button>)}
          <button onClick={() => { pending.value = [...row.tags]; search.value = ''; tagDialog.value?.showModal() }}>＋ 添加标签</button>
          <dialog ref={tagDialog} aria-label="添加标签">
            <h3>添加标签</h3><input placeholder="搜索标签" v-model={search.value}/>
            {tags.value.filter(t => t.name.includes(search.value.trim())).map(t => <label key={t.id}>
              <input type="checkbox" checked={pending.value.includes(t.id)} onChange={() => pending.value = toggle(pending.value,t.id)}/>{t.name}</label>)}
            <button onClick={() => tagDialog.value?.close()}>取消</button>
            <button class="accent" onClick={() => { row.tags = [...pending.value]; dirty.value = true; tagDialog.value?.close() }}>应用标签</button>
          </dialog>
          </div>
          {Object.entries(fields[type]).map(([key,label]) => <label>{label}
            <textarea rows={key === 'text' || key === 'answer' ? 5 : 2} value={key === 'answers' ? body.answers?.join('\n') : String(body[key] ?? '')}
              onInput={e => { const v = (e.target as HTMLTextAreaElement).value; body[key] = key === 'answers' ? (v ? v.split('\n') : []) : v; dirty.value = true }} />
          </label>)}
          {(type === 'outline' || type === 'map') && <Structure key={row.id} item={row} editing onChange={() => dirty.value = true}/>}
          {body.pairs && <>{body.pairs.map((pair,i) => <div class="ws-line">
            {(['left','right'] as const).map(k => <input value={pair[k]} placeholder={k === 'left' ? '左项' : '右项'} onInput={e => { pair[k] = (e.target as HTMLInputElement).value; dirty.value = true }} />)}
            <button onClick={() => { body.pairs!.splice(i,1); dirty.value = true }}>移除</button>
          </div>)}<button onClick={() => { body.pairs!.push({ left:'', right:'' }); dirty.value = true }}>＋配对</button></>}
          <Questions key={row.id} item={row} editing onChange={() => dirty.value = true}/>
          <label>关联内容<input placeholder="搜索其他条目" value={linkQuery.value} onInput={e => linkQuery.value = (e.target as HTMLInputElement).value}/></label>
          {data.value.items.filter(i => i.id !== row.id && (links.value.includes(i.id) || linkQuery.value && i.title.includes(linkQuery.value))).slice(0,30).map(i =>
            <button class={{active: links.value.includes(i.id)}} onClick={() => { links.value = toggle(links.value, i.id); dirty.value = true }}>{data.value.spaces.find(w => w.id === i.workspaceId)?.name} · {i.title}</button>)}
          {(!row.id || drafts.value[row.id]?.fresh || published(row.id)?.canDelete) && <footer><button class="ws-danger" disabled={busy.value} onClick={() => deleteDialog.value?.showModal()}>删除条目</button></footer>}
          <dialog ref={deleteDialog} aria-label="删除条目">
            <h3>删除「{published(row.id)?.title ?? row.title}」？</h3>
            <p>{!row.id || drafts.value[row.id]?.fresh ? '删除未发布草稿及其已同步版本。' : '已发布条目及其草稿将被删除，学习端同步后不可见。'}
              自定义题和条目关联一并移除，其他条目、全局标签和题库保留。{dirty.value && '未保存修改将丢失。'}</p>
            <button autofocus onClick={() => deleteDialog.value?.close()}>取消</button>
            <button class="ws-danger" onClick={() => void remove(row)}>{row.id && uncertain.value === row.id ? '查询删除结果' : '确认删除'}</button>
          </dialog>
        </div>
      </section>
    }
    const archiveView = ref(false), menuId = ref('')
    const menu = ref<HTMLDialogElement>()
    const deletion = ref<HTMLDialogElement>()
    const target = computed(() => data.value.spaces.find(w => w.id === menuId.value))
    const pendingCheck = ref(false)
    function manage(e: Event, id: string) {
      e.preventDefault()
      menuId.value = id
      menu.value?.showModal()
    }
    async function changeSpace(action: 'archive'|'restore'|'deleteSpace') {
      const id = menuId.value
      if (busy.value || !target.value || (action === 'deleteSpace' && !target.value.canDelete)) return
      menu.value?.close()
      deletion.value?.close()
      busy.value = true
      try {
        if (pendingCheck.value) {
          await store.refresh()
          if (!store.warning.value) pendingCheck.value = false
          error.value = pendingCheck.value ? '请联网核对上次操作' : '已刷新目录，请核对后重新操作'
          return
        }
        await store.edit({action,workspaceId:id,confirmDelete:action === 'deleteSpace'})
        const found = data.value.spaces.find(w => w.id === id)
        if (action === 'deleteSpace' ? !!found : found?.archived !== (action === 'archive')) throw new Error('目录尚未更新')
        error.value = action === 'deleteSpace' ? '工作集已删除' : action === 'restore' ? '已取消归档' : '已归档，可在归档列表查看'
        void nextTick(() => document.querySelector<HTMLElement>('.ws-home h2')?.focus())
      } catch (e) {
        pendingCheck.value = true
        error.value = '未确认操作结果，请联网刷新目录。' + String(e)
      } finally { busy.value = false }
    }
    function dashboard() {
      const spaces = data.value.spaces.filter(w => !!w.archived === archiveView.value)
      return <section class="ws-home"><h1>背诵学习</h1>
        <div class="ws-line"><h2 tabindex="-1">{archiveView.value ? '归档列表' : '我的工作集'}</h2>
          <button onClick={() => archiveView.value = !archiveView.value}>{archiveView.value ? '返回总目录' : '归档列表'}</button></div>
        {!spaces.length && <p>{archiveView.value ? '暂无已归档工作集' : '暂无工作集'}</p>}
        <dialog ref={menu} aria-label="工作集操作">
          <h3>{data.value.spaces.find(w => w.id === menuId.value)?.name}</h3>
          <button onClick={async () => {
            menu.value?.close()
            try { await store.download(menuId.value); error.value = '已下载供离线学习' }
            catch (e) { error.value = String(e) }
          }}>下载供离线</button>
          <button onClick={() => changeSpace(archiveView.value ? 'restore' : 'archive')}>{archiveView.value ? '取消归档' : '归档（隐藏）'}</button>
          {target.value?.canDelete && <button class="ws-danger" onClick={() => { menu.value?.close(); deletion.value?.showModal() }}>删除工作集</button>}
          <button onClick={() => menu.value?.close()}>取消</button>
        </dialog>
        <dialog ref={deletion} aria-label="确认删除工作集">
          <h3>删除「{target.value?.name}」？</h3>
          <p>将永久删除当前账号下该工作集的目录、条目、自定义题、标签、关联和云端草稿。同步后各设备不再显示该集。本机记录和其他设备离线文件不会被远程擦除。其他工作集与题库保留。</p>
          <button autofocus onClick={() => deletion.value?.close()}>取消</button>
          <button class="ws-danger" disabled={busy.value} onClick={() => changeSpace('deleteSpace')}>确认删除</button>
        </dialog>
        <div class="ws-grid">{spaces.map(w => {
          const list = data.value.items.filter(i => i.workspaceId === w.id)
          const count = list.filter(i => state.value.mastered.includes(i.id)).length
          return <article key={w.id} onContextmenu={e => manage(e,w.id)}
            onKeydown={e => { if (e.key === 'ContextMenu' || (e.shiftKey && e.key === 'F10')) manage(e,w.id) }}
            style={{ borderTopColor: w.color || 'var(--primary)' }}>
            <button aria-haspopup="dialog" aria-description="工作集操作，按 Shift+F10" onClick={() => reset(w.id)}><small>{kinds[w.kind]}</small><h3>{w.icon} {w.name}</h3>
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
        <Study key={row.id} item={row} kind={space.value!.kind} metadata={meta(row) ?? undefined}/>
        <Questions key={row.id + "-practice"} item={row} progress={store.progressKey}/>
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
      <header class={{ "ws-status": !props.learning }}>
        {props.learning ? <button onClick={() => reset('')}>我的工作集</button> :
          <button class="ws-toggle" aria-expanded={drawer.value} onClick={() => drawer.value = !drawer.value}>{drawer.value ? '收起目录' : '目录'}</button>}
        {props.learning && <b>{space.value?.name || '背诵'}</b>}<span role="status">{error.value || store.warning.value || (dirty.value ? '尚未保存' : '')}</span></header>
      {props.learning && !space.value ? dashboard() : props.learning && current.value ? drill(current.value) :
        <div class={['ws-columns', { 'ws-drawer': drawer.value || !draft.value, 'ws-fold': collapsed.value, 'ws-wide': hidePreview.value }]}>
          {!props.learning && <nav><div class="ws-line"><h3>工作集</h3><button class="accent" onClick={() => creating.value = !creating.value}>＋ 新建工作集</button></div>{data.value.spaces.map(w =>
            <button class={{active: spaceId.value === w.id}} onClick={() => canLeave() && reset(w.id)}><small style={{color:w.color}}>{w.icon} {kinds[w.kind]}</small>{w.name}</button>)}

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
          <nav class="ws-list" ref={list}><div class="ws-tools"><h3>条目 · {items.value.length}</h3><input placeholder="搜索当前工作集" v-model={query.value}/>
            {!props.learning && <button class="accent" disabled={!folders.value.length} onClick={() => open({ id:'', title:'', workspaceId:spaceId.value, directoryId:directory.value || folders.value[0].id, tags:[...tagIds.value], body:(space.value?.kind === 'map' || space.value?.kind === 'outline') ? {nodes:[]} : space.value?.kind === 'pairs' ? {pairs:[]} : {} })}>{folders.value.length ? (space.value?.kind === 'outline' || space.value?.kind === 'map' ? '＋ 新建结构笔记' : '＋ 新建条目') : '请先创建目录'}</button>}
          </div>
          {!props.learning && draft.value && space.value && editor(draft.value, space.value.kind)}
          {!items.value.length && <p class="ws-empty">暂无匹配条目</p>}
          {items.value.map((i, index) => {

            const row = draft.value?.id === i.id ? draft.value : i
            return renaming.value === 'list' && row === draft.value ? titleForm(row) :
              <button key={i.id} class={{active:selected.value === i.id}} onClick={() => open(i)}
                onDblclick={() => { if (!props.learning && draft.value?.id === i.id) rename('list') }}>
                {!props.learning && <span class="ws-number">{index + 1}</span>}{row.title}{drafts.value[i.id] && ' · 草稿'}{meta(row)}</button>
          })}
          </nav>
          {!props.learning && !hidePreview.value && <aside class="ws-live">
            <div class="ws-tabs"><b>学习预览</b><button title="收起预览" onClick={() => hidePreview.value = true}>⟩</button></div>
            {draft.value && space.value ? androidPreview(draft.value,space.value.kind) : <p class="ws-empty">暂无可预览的条目</p>}
          </aside>}
        </div>}
    </div>
  },
})
