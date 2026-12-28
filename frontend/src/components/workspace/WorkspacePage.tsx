import {webState} from '../../shared/api/web-state'
import { EditorActions } from '../editor/EditorV2Header'
import { beginEditorJob, updateEditorJob } from '../../features/editor/editor-jobs'
import { WorkbenchCatalog, WorkbenchContext, WorkbenchPanel, WorkbenchRow, type CatalogRow } from '../layout/WorkbenchParts'
import { editorIconLabel } from '../editor/EditorActionIcon'
import WorkbenchSplitter from '../layout/WorkbenchSplitter'
import { nativeEditing, useActionMenu, type Action } from '../common/action-menu'
import Questions from './WorkspaceQuestions'
import WorkspaceEntryList from './WorkspaceEntryList'
import WorkspaceImport from './WorkspaceImport'
import ContrastGroupEditor from './ContrastGroupEditor'
import {sameOriginSession} from '../../features/learning/contrast-study'
import {contrastEditorApi} from '../../features/workspace/contrast-editor'
import { fields } from '../../features/workspace/workspace-import'
import { grow, growAll } from '../../shared/core/util'
import { nextTick, watch, computed, defineComponent, h, onBeforeUnmount, onMounted, ref, type PropType } from 'vue'
import { kinds, workspaceIssue, entryDirectoryIds, type Entry, type Folder, type Space, type WorkspaceActions, type WorkspaceDraft, type Kind, type useWorkspaces } from '../../features/workspace/workspaces'
import type { MindMapNode } from '../../types'
import MindMapGraph from './MindMapGraph'
import { theme } from '../../shared/ui/theme'
import './workspace.css'

type State = { favorites: string[]; mastered: string[]; review: string[]; last: string }
type Store = ReturnType<typeof useWorkspaces>
const studyViews=new Map<string,{space:string;directory:string;query:string;tags:string[];filter:'favorites'|'review'|'mastered'|'';page:number;listY:number;pageY:number;anchor:string;meaning:boolean}>()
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

const previewKey = 'recite:preview'
type PreviewSnapshot = {owner:string; space:Space; rows:Entry[]; folders:Folder[]; tags:Folder[]; current:string}

export const WorkspacePreview = defineComponent({
  props: {
    space: {type:Object as PropType<Space>, required:true},
    rows: {type:Array as PropType<Entry[]>, required:true},
    folders: {type:Array as PropType<Folder[]>, required:true},
    tags: {type:Array as PropType<Folder[]>, required:true},
    initial: {type:String, required:true},
  },
  setup(props, {expose}) {
    const catalogOpen = ref(false), catalog = ref<HTMLDialogElement>(), marks = ref<HTMLDialogElement>()
    const marked = ref<Record<string,string[]>>({})
    const browsing = ref('')
    const current = computed(() => props.rows.some(i => i.id === browsing.value) ? browsing.value : props.initial)
    watch(() => props.initial, () => browsing.value = '')
    expose({current})
    function move(id:string) {
      browsing.value = id
      catalog.value?.close()
    }
    return () => {
      const scope = props.rows
      const type = props.space.kind
      const words = type === 'words'
      const pos = Math.max(0, scope.findIndex(i => i.id === current.value))
      const active = scope[pos]
      if (!active) return null
      return <div class="ws-android">
        <div class="ws-android-bar">
          <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linejoin="round" aria-hidden="true">
            <path d="M12 6Q7 3 2 5v14q5-2 10 1 5-3 10-1V5q-5-2-10 1v14"/>
          </svg>
          <b>{props.space.name}</b>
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
              {props.folders.filter(f => entryDirectoryIds(active).includes(f.id)).map(f => <span class="ws-category">{f.name}</span>)}
              {props.tags.filter(t => active.tags.includes(t.id)).map(t => <span>{t.name}</span>)}
            </div>}/>
        </div>
        {(words || scope.length > 1) && <div class="ws-android-nav">
          <button disabled={!pos} onClick={() => move(scope[pos-1].id)}>{words ? '‹ 上一个' : '‹ 上一条'}</button>
          <button onClick={() => { catalogOpen.value = true; catalog.value?.showModal(); void nextTick(() => catalog.value?.querySelector('.active')?.scrollIntoView?.({block:'center'})) }}>{words ? '列表' : '目录'}　{pos+1}/{scope.length}</button>
          <button class="active" disabled={pos === scope.length-1} onClick={() => move(scope[pos+1].id)}>{words ? '下一个 ›' : '下一条 ›'}</button>
        </div>}
        <dialog ref={catalog} onClose={() => catalogOpen.value = false} aria-label={words ? '词条列表' : '目录'}>
          {catalogOpen.value && <><h3>{words ? '词条列表' : '目录'}</h3>
            <button onClick={() => catalog.value?.close()}>关闭</button>
            {scope.map((i,n) => <button key={i.id} aria-current={n === pos ? 'true' : undefined} class={['ws-choice', n === pos && 'active']} onClick={() => move(i.id)}>
            {n === pos && '✓ 当前 · '}{i.title || '未命名条目'}</button>)}</>}
        </dialog>
      </div>
    }
  },
})

export function standalonePreview(owner:string) {
  let data:PreviewSnapshot | undefined
  try {
    const saved = JSON.parse(sessionStorage.getItem(previewKey) || 'null')
    if (saved?.owner === owner && saved.rows?.length) data = saved
  } catch { /* 当前标签页没有可用的预览快照 */ }
  return defineComponent(() => () => <div class="app-root">
    <div class="workspace-page ws-standalone">
      {data ? <WorkspacePreview space={data.space} rows={data.rows} folders={data.folders} tags={data.tags} initial={data.current}/>
        : <p>预览已失效，请从背诵编辑器重新打开。</p>}
    </div>
  </div>)
}

export default defineComponent({
  props: { store: { type: Object as PropType<Store>, required: true }, learning: Boolean, initialWorkspace:String, retainView:Boolean, hidePreview: Boolean, editorV2:Boolean },
  emits: { splitDown: (_event: PointerEvent) => true, togglePreview: (_hidden: boolean) => true },
  setup(props, { expose, emit }) {
    const list = ref<HTMLElement>()
    const renaming=ref(false)
    const learnRoot=ref<HTMLElement>(), studyFilters=ref<HTMLDialogElement>(), learnCategoryQuery=ref(''), learnTagQuery=ref(''), refreshing=ref(false)
    const learnPage=ref(0),learnDirectorySearch=ref(''),learnShowMeaning=ref(false)
    let listScroll=0, pageScroll=0, listAnchor=''
    function scrollParent(): HTMLElement|null {
      let node:HTMLElement|null=learnRoot.value??null
      while(node){if(node.scrollHeight>node.clientHeight+1&&/auto|scroll/.test(getComputedStyle(node).overflowY))return node;node=node.parentElement}
      return document.scrollingElement as HTMLElement|null
    }
    function rememberList(){listScroll=list.value?.scrollTop??0;pageScroll=scrollParent()?.scrollTop??0}
    function backToEntries(){
      selected.value=''
      void nextTick(()=>{
        if(list.value)list.value.scrollTop=listScroll
        const parent=scrollParent();if(parent)parent.scrollTop=pageScroll
        if(listAnchor)[...list.value?.querySelectorAll<HTMLElement>('[data-entry-id]')??[]].find(el=>el.dataset.entryId===listAnchor)?.focus({preventScroll:true})
      })
    }
    async function refreshStudies(){
      if(refreshing.value)return
      refreshing.value=true
      try{await store.refresh()}catch(e){error.value=String(e)}finally{refreshing.value=false}
    }
    const categoryOpen=ref(false), categoryQuery=ref(''), propertiesOpen=ref(false), mobileList=ref(false), categoryManagement=ref(false), categoryDialog=ref<HTMLDialogElement>()
    const collapsed = ref(window.innerWidth < 1280)
    const fullPreview = ref(false), previewSize=ref('auto')
    watch(() => props.hidePreview, () => fullPreview.value = false)
    function closeDrawer() {
      drawer.value = false
      if (window.innerWidth < 1280) collapsed.value = true
    }
    const expanded = ref(false)
    const editBody = ref<HTMLElement>()
    function focusEditor() {
      closeDrawer()
      if (!draft.value) return
      expanded.value = true
      void nextTick(() => list.value?.querySelector('.qcard.open')?.scrollIntoView?.({ block: 'start' }))
    }
    const drawer = ref(false)
    const store = props.store
    const data = computed(() => {
      const snapshot = store.data.value!
      return props.learning ? {...snapshot, items:snapshot.items.filter(i => !i.hidden)} : snapshot
    })
    const initialSpace = data.value.spaces.find(w => w.id === props.initialWorkspace && !w.archived)
    const spaceId = ref(props.learning ? initialSpace?.id ?? '' : props.editorV2 ? '' : data.value.spaces[0]?.id)
    const space = computed(() => data.value.spaces.find(w => w.id === spaceId.value))
    const contrastSupported=ref(false),contrastOpen=ref(false),contrastDialog=ref<HTMLDialogElement>()
    const contrastAvailable=computed(()=>!props.learning&&contrastSupported.value&&space.value?.kind==='words'&&!space.value.archived)
    onMounted(async()=>{if(props.learning)return;const session=sameOriginSession();if(session)try{contrastSupported.value=await contrastEditorApi(session).capabilities()}catch{/* 旧服或未确认能力不开放 */}})
    watch(spaceId,()=>{contrastDialog.value?.close();contrastOpen.value=false})
    async function openContrastEditor(){if(!contrastAvailable.value||!canLeave())return;contrastOpen.value=true;await nextTick();contrastDialog.value?.showModal()}
    function contrastEditorDialog(){
      return h('dialog',{ref:contrastDialog,class:'ws-contrast-dialog','aria-label':'实词辨析组',onClose:()=>contrastOpen.value=false},contrastOpen.value&&contrastAvailable.value&&space.value?[
        h('header',{class:'ws-contrast-dialog-head'},[h('strong','实词辨析组'),h('button',{onClick:()=>contrastDialog.value?.close()},'关闭')]),
        h(ContrastGroupEditor,{key:space.value.id,enabled:true,workspaceId:space.value.id})
      ]:[])
    }
    const directory = ref(''), query = ref(''), tagIds = ref<string[]>([]), selected = ref('')
    const draft = ref<Entry>(), links = ref<string[]>([]), linkQuery = ref('')
    watch(editBody, () => growAll(editBody.value), { flush: 'post' })
    const dirty = ref(false), busy = ref(false), error = ref(''), creating = ref(false)
    const name = ref(''), icon = ref(''), kind = ref<Kind>('words')
    const color = ref(getComputedStyle(document.documentElement).getPropertyValue('--primary').trim())
    const state = ref<State>({ favorites: [], mastered: [], review: [], last: '' })
    try { Object.assign(state.value, JSON.parse(webState.getItem(store.progressKey) || '{}')) } catch { /* 空白记录 */ }
    function remember() {
      if (!props.learning) return
      try { webState.setItem(store.progressKey, JSON.stringify(state.value)) } catch { error.value = '本机记录保存失败' }
    }
    const filter = ref<'favorites' | 'review' | 'mastered' | ''>('')
    const folders = computed(() => data.value.folders.filter(f => f.workspaceId === spaceId.value))
    const tags = computed(() => data.value.tags.filter(t => t.workspaceId === spaceId.value))
    const storageKey = store.progressKey + ':drafts'
    const drafts = ref<Record<string,WorkspaceDraft>>({})
    if (!props.learning) try { drafts.value = JSON.parse(webState.getItem(storageKey) || '{}') }
    catch { error.value = '本机草稿读取失败' }
    const newEntry = ref('')
    const savedAt = ref(0)
    const rows = computed(() => [
      ...data.value.items.map(i => drafts.value[i.id]?.row ?? i),
      ...Object.values(drafts.value).filter(d => d.fresh && d.row.id !== newEntry.value).map(d => d.row),
    ])
    const published = (id: string) => data.value.items.find(i => i.id === id)
    function writeDrafts(next: Record<string,WorkspaceDraft>) {
      try {
        webState.setItem(storageKey, JSON.stringify(next))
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
    const changes = computed(() => Object.values(drafts.value).filter(d => d.row.workspaceId === spaceId.value))
    const actions = computed<WorkspaceActions>(() => ({
      count: changes.value.length + (dirty.value && draft.value && !drafts.value[draft.value.id] ? 1 : 0),
      busy: busy.value, dirty: dirty.value, savedAt: savedAt.value,
      pending: dirty.value || changes.value.some(d => d.pending),
      check, publish: publishWorkspace, syncDrafts, download: downloadDrafts,
    }))
    expose({ canLeave, saveLocal:flushLocal, collapsed, title: computed(() => space.value?.name), focusEditor, actions, home:()=>{if(canLeave()) reset('')} })
    let timer: number | undefined
    function downloadDrafts() {
      const drafts = changes.value.filter(d => !dirty.value || d.row.id !== draft.value?.id)
      const backup = { workspace: space.value, categories: folders.value, tags: tags.value, drafts,
        editing: dirty.value ? {row:draft.value, links:links.value} : undefined }
      const link = document.createElement('a')
      link.href = URL.createObjectURL(new Blob([JSON.stringify(backup, null, 2)], {type:'application/json'}))
      link.download = 'recite-drafts.json'
      link.click()
      window.setTimeout(() => URL.revokeObjectURL(link.href), 1000)
    }
    function flushLocal() {
      clearTimeout(timer)
      const row = draft.value
      if (!dirty.value || !row || props.learning) return true
      const id = row.id
      draftGeneration++
      const previous = drafts.value[id]
      const snapshot: WorkspaceDraft = JSON.parse(JSON.stringify({
        row: {...row, title:row.title.trim()}, links: links.value, version: previous?.version, pending:true,
        fresh: previous?.fresh ?? id === newEntry.value, base: previous?.base ?? JSON.stringify(published(id)),
      }))
      if (!writeDrafts({...drafts.value,[id]:snapshot})) return false
      dirty.value = false
      savedAt.value = Date.now()
      return true
    }
    if (!props.learning) watch([dirty, draft, links], () => {
      clearTimeout(timer)
      if (dirty.value) timer = window.setTimeout(flushLocal, 700)
    }, {deep:true})
    async function syncOne({row, links, fresh, base, version}: WorkspaceDraft) {
      const body = {row, links, fresh, base}
      const result = await store.commit({action:'draft', id:row.id, workspaceId:row.workspaceId, draftVersion:version, body})
      if (!writeDrafts({...drafts.value,[row.id]:{...body,version:result.cursor}})) throw new Error('本机草稿写入失败')
      return result.cursor
    }
    async function syncDrafts() {
      if (busy.value || !flushLocal()) return
      const pending = changes.value.filter(d => d.pending)
      if (pending.some(d => !d.row.title || conflicts.value.has(d.row.id))) {
        error.value = '请先补全标题并处理草稿冲突'
        return
      }
      draftGeneration++
      busy.value = true
      const job=beginEditorJob('workspace','同步工作集草稿',space.value?.name||'当前工作集')
      try {
        for (const d of pending) {
          error.value = '正在同步草稿 · ' + d.row.title
          await syncOne(d)
        }
        error.value = '草稿已同步'
        updateEditorJob(job,'success','已同步 '+pending.length+' 条草稿，尚未发布')
      } catch (e) {
        error.value = '已保存本机草稿，未确认同步。' + String(e)
        updateEditorJob(job,'failed',error.value)
        busy.value = false
        await fetchDrafts()
      } finally { busy.value = false }
    }
    function forget(id: string) {
      const next = {...drafts.value}
      delete next[id]
      return writeDrafts(next)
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
        newEntry.value = ''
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
      if (id === newEntry.value || local?.fresh) return finish()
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
    function metaText(row: Entry) {
      const folder = folders.value.filter(f => entryDirectoryIds(row).includes(f.id)).map(f => f.name).join('、')
      const names = tags.value.filter(t => row.tags.includes(t.id)).map(t => t.name)
      const value = [folder && '分类：'+folder, names.length ? '标签：'+names.join('、') : ''].filter(Boolean).join(' · ')
      return value
    }
    function meta(row:Entry){const value=metaText(row);return value?<small>{value}</small>:null}
    const tagLibrary = ref<HTMLDialogElement>()
    const tagQuery = ref('')
    const showTags = ref(false)
    const categoryCounts = computed(() => {
      const counts = new Map<string, number>()
      for (const row of rows.value) {
        if (row.workspaceId === spaceId.value) for (const id of entryDirectoryIds(row)) counts.set(id, (counts.get(id) ?? 0) + 1)
      }
      return counts
    })
    const totals = computed(() => {
      const counts = new Map<string, number>()
      for (const row of rows.value) counts.set(row.workspaceId, (counts.get(row.workspaceId) ?? 0) + 1)
      return counts
    })
    const folderRows = computed(() => {
      const children = new Map<string, typeof folders.value>()
      for (const f of folders.value) {
        const parent = f.parentId || ''
        if (!children.has(parent)) children.set(parent, [])
        children.get(parent)!.push(f)
      }
      const result: { folder: typeof folders.value[number]; depth: number }[] = []
      const seen = new Set<string>()
      function visit(folder: typeof folders.value[number], depth: number) {
        if (seen.has(folder.id)) return
        seen.add(folder.id)
        result.push({ folder, depth })
        for (const child of children.get(folder.id) ?? []) visit(child, depth + 1)
      }
      for (const root of children.get('') ?? []) visit(root, 0)
      for (const f of folders.value) visit(f, 0)
      return result
    })
    const visibility = ref('all')
    function matchingEntries(dir:string,selectedTags:string[],stateFilter:typeof filter.value){
      const ids = new Set([dir])
      if (props.learning && dir) for (const { folder: f } of folderRows.value) if (f.parentId && ids.has(f.parentId)) ids.add(f.id)
      return rows.value.filter(i => i.workspaceId === spaceId.value &&
        (visibility.value === 'all' || !!i.hidden === (visibility.value === 'hidden')) &&
        (!dir || entryDirectoryIds(i).some(id => ids.has(id))) && selectedTags.every(t => i.tags.includes(t)) &&
        (!stateFilter || state.value[stateFilter].includes(i.id)) &&
        (!query.value || (i.title + JSON.stringify(i.body)).includes(query.value.trim())))
    }
    const items = computed(()=>matchingEntries(directory.value,tagIds.value,filter.value))
    watch([spaceId,visibility,directory,query,tagIds,filter],()=>{if(props.learning){learnPage.value=0;listAnchor='';if(list.value)list.value.scrollTop=0}})
    watch(learnPage,()=>{if(list.value)list.value.scrollTop=0})
    const current = computed(() => data.value.items.find(i => i.id === selected.value))
    if(props.learning&&props.retainView){
      onMounted(async()=>{
        const saved=studyViews.get(store.progressKey)
        if(!saved || saved.space !== initialSpace?.id)return
        spaceId.value=saved.space;directory.value=saved.directory;query.value=saved.query;tagIds.value=[...saved.tags];filter.value=saved.filter;learnShowMeaning.value=saved.meaning
        await nextTick()
        learnPage.value=saved.page;listAnchor=saved.anchor;listScroll=saved.listY;pageScroll=saved.pageY
        await nextTick()
        if(list.value)list.value.scrollTop=listScroll
        const parent=scrollParent();if(parent)parent.scrollTop=pageScroll
      })
      onBeforeUnmount(()=>{
        if(!spaceId.value){studyViews.delete(store.progressKey);return}
        if(!selected.value)rememberList()
        studyViews.set(store.progressKey,{space:spaceId.value,directory:directory.value,query:query.value,tags:[...tagIds.value],filter:filter.value,page:learnPage.value,listY:listScroll,pageY:pageScroll,anchor:listAnchor,meaning:learnShowMeaning.value})
      })
    }
    watch([spaceId, visibility, directory, query, tagIds], () => {
      if (!props.learning && list.value) list.value.scrollTop = 0
    })
    function canLeave() { return !busy.value && flushLocal() }
    function reset(id: string) {
      drawer.value = false
      newEntry.value = ''
      savedAt.value = 0
      spaceId.value = id
      if(props.learning){listScroll=0;pageScroll=0;listAnchor='';learnPage.value=0;learnDirectorySearch.value='';learnCategoryQuery.value='';learnTagQuery.value=''}
      visibility.value = 'all'
      selected.value = directory.value = query.value = filter.value = ''
      tagIds.value = []
      expanded.value = false
      draft.value = undefined
      dirty.value = false
    }
    function open(row: Entry, edit = true) {
      if (!canLeave()) return
      expanded.value = edit && !props.learning
      error.value = ''
      if (spaceId.value !== row.workspaceId) reset(row.workspaceId)
      drawer.value = false
      if(props.learning&&!selected.value){rememberList();listAnchor=row.id}
      selected.value = row.id
      mobileList.value=false;propertiesOpen.value=false;renaming.value=!row.title
      if (props.learning) { state.value.last = row.id; remember(); return }
      newEntry.value = row.id ? '' : 'draft-' + crypto.getRandomValues(new Uint32Array(4)).join('-')
      if (!row.id) {
        selected.value = newEntry.value
        void nextTick(() => list.value?.scrollTo?.(0, 0))
      }
      draft.value = JSON.parse(JSON.stringify(row))
      if (newEntry.value) draft.value!.id = newEntry.value
      links.value = [...(drafts.value[row.id]?.links ?? linked(store, row.id))]
      linkQuery.value = ''
      dirty.value = !row.id
    }
    if (!props.learning) watch(() => items.value[0], first => {
      if (dirty.value || busy.value || newEntry.value || (expanded.value && editBody.value?.contains(document.activeElement))) return
      if (draft.value && items.value.some(i => i.id === draft.value?.id)) return
      if (first) open(first, false)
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
    function create(action: 'folder' | 'tag') {
      const title = prompt(action === 'tag' ? '标签名称' : '分类名称')?.trim()
      if (title) void save({ action, workspaceId: spaceId.value, title }, id => {
        if (action === 'folder') directory.value = id
        else tagQuery.value = ''
      })
    }
    function hasConflict(d: WorkspaceDraft) {
      if (conflicts.value.has(d.row.id)) return true
      const current = published(d.row.id)
      if (d.fresh || d.base === JSON.stringify(current)) return false
      // 升级前保存的草稿没有显示状态字段。
      return !current || current.hidden !== false || d.base !== JSON.stringify({...current, hidden:undefined})
    }
    function check() {
      if (busy.value || !space.value || !flushLocal()) return false
      const job=beginEditorJob('check','检查工作集待发布内容',space.value.name)
      const categories = new Set(folders.value.map(f => f.id))
      const tagSet = new Set(tags.value.map(t => t.id))
      const itemIds = new Set(data.value.items.map(i => i.id))
      for (const d of changes.value) {
        const issue = hasConflict(d) ? '云端版本已变化，请核对草稿' :
          d.row.tags.some(id => !tagSet.has(id)) ? '请检查已失效的标签' :
          d.links.some(id => !itemIds.has(id) || id === d.row.id) ? '请检查已失效的关联条目' :
          entryDirectoryIds(d.row).some(id => !categories.has(id)) ? '请选择有效分类' : workspaceIssue(space.value.kind, d.row)
        if (issue) {
          directory.value = query.value = ''
          tagIds.value = []
          open(d.row)
          focusEditor()
          error.value = '「' + (d.row.title || '未命名条目') + '」' + issue
          updateEditorJob(job,'failed',error.value)
          return false
        }
      }
      error.value = '检查通过 · ' + changes.value.length + ' 条待发布'
      updateEditorJob(job,'success',error.value)
      return true
    }
    async function publishWorkspace() {
      if (!check() || !space.value) return
      const batch = changes.value
      const kind = space.value.kind
      if (!batch.length) return
      draftGeneration++
      busy.value = true
      let done = 0
      const job=beginEditorJob('workspace','发布工作集',space.value.name)
      try {
        for (const d of batch) {
          const {row, links, fresh, version} = d
          error.value = '发布中 ' + (done + 1) + '/' + batch.length + ' · ' + row.title
          const body = {...row.body}
          if (kind === 'words') body.text = row.title
          if (kind === 'qa') body.prompt = row.title
          if (kind === 'map') body.name = row.title
          // 新条目先取得一次性草稿版本，响应丢失后重试不会重复创建。
          const draftVersion = fresh && !version ? await syncOne(d) : version
          const id = await store.edit({...row, body, action:'item', id:fresh ? undefined : row.id,
            draftId:row.id, draftVersion, links})
          done++
          if (!forget(row.id)) {updateEditorJob(job,'failed','服务端已提交 '+done+' 条；本地草稿清理失败，请先核对');return}
          const saved = published(id)
          if (draft.value?.id === row.id) {
            newEntry.value = ''
            selected.value = id
            draft.value = saved ? JSON.parse(JSON.stringify(saved)) : undefined
          }
          if (!saved || store.warning.value) throw new Error('请刷新并核对已提交的内容')
        }
        savedAt.value = 0
        error.value = '已发布到背诵库 · ' + done + ' 条'
        updateEditorJob(job,'success',error.value)
      } catch (e) {
        error.value = '已提交 ' + done + '/' + batch.length + ' 条，未确认的草稿已保留。' + String(e)
        updateEditorJob(job,'failed',error.value)
      } finally { busy.value = false }
    }
    function prevent(e: BeforeUnloadEvent) { if (!canLeave()) e.preventDefault() }
    window.addEventListener('beforeunload', prevent)
    function sync() {
      if (document.hidden) { flushLocal(); return }
      if (props.learning) void store.refresh()
      else if (!dirty.value && !busy.value) void store.refresh().then(fetchDrafts)
    }
    window.addEventListener('online', sync)
    document.addEventListener('visibilitychange', sync)
    onBeforeUnmount(() => {
      flushLocal()
      window.removeEventListener('beforeunload', prevent)
      window.removeEventListener('online', sync)
      document.removeEventListener('visibilitychange', sync)
    })
    const preview = ref<{current:string}>()
    const previewRows = computed(() => {
      const row = draft.value
      if (!row) return []
      if (!items.value.some(i => i.id === row.id)) return [row, ...items.value]
      return items.value.map(i => i.id === row.id ? row : i)
    })
    function openPreviewPage() {
      if (!space.value || !draft.value) return
      const tab = window.open('about:blank','_blank')
      if (!tab) { error.value = '浏览器阻止了预览窗口，请允许弹出窗口'; return }
      try {
        tab.opener = null
        const snapshot: PreviewSnapshot = {
          owner:store.progressKey, space:space.value, rows:previewRows.value,
          folders:folders.value, tags:tags.value, current:preview.value?.current ?? draft.value.id,
        }
        tab.sessionStorage.setItem(previewKey, JSON.stringify(snapshot))
        tab.location.replace(window.location.pathname + '?view=recite-preview')
      } catch {
        tab.close()
        error.value = '独立预览打开失败，请缩小筛选范围或检查浏览器存储空间'
      }
    }
    function startRename(){renaming.value=true;void nextTick(()=>{const input=editBody.value?.querySelector<HTMLInputElement>('[aria-label="条目名称"]');input?.focus();input?.select()})}
    function editor(row: Entry, type: Kind) {
      const body = row.body
      const saved = drafts.value[row.id]
      const conflict = saved && hasConflict(saved)
      return <section class="qbody ws-edit" ref={editBody}>
        {conflict && <p role="alert">云端版本已变化。另存本机副本可保留当前修改，再查看云端版本。
          <button disabled={busy.value} onClick={() => preserveCopy(row)}>另存本机副本</button></p>}
        <div class={props.editorV2&&type==="words"?"v4-word-editor":undefined} inert={busy.value}>
          {props.editorV2&&<><div class="v2-ws-title"><>{renaming.value?<input class="field v2-rename-input" aria-label="条目名称" value={row.title} onInput={e=>{row.title=(e.target as HTMLInputElement).value;dirty.value=true}} onBlur={()=>renaming.value=false} onKeydown={e=>{if(e.key==="Enter")(e.currentTarget as HTMLElement).blur()}}/>:<h2 onDblclick={()=>startRename()}>{row.title||"未命名条目"}</h2>}</><button onClick={()=>propertiesOpen.value=!propertiesOpen.value}>属性</button><button onClick={startRename}>修改名称</button></div><div class="v2-ws-meta">{meta(row)}</div></>}<div class="ws-properties" style={!props.editorV2||propertiesOpen.value?undefined:{display:'none'}}>
          <select class="field small" aria-label="所在分类" value={row.directoryId} onChange={e => {
              row.directoryId = (e.target as HTMLSelectElement).value
              if (body.additionalDirectoryIds) body.additionalDirectoryIds = body.additionalDirectoryIds.filter(id => id !== row.directoryId)
              dirty.value = true
            }}>
            {folders.value.map(f => <option value={f.id}>{f.name}</option>)}</select>
          {type === 'words' && <details class="ws-extra-categories">
            <summary>附加分类（{entryDirectoryIds(row).length - 1}）</summary>
            <div class="ws-tag-options" role="group" aria-label="附加分类">
              {folders.value.filter(f => f.id !== row.directoryId).map(f => <label key={f.id}>
                <input type="checkbox" checked={entryDirectoryIds(row).includes(f.id)} onChange={e => {
                  const selected = new Set(body.additionalDirectoryIds ?? [])
                  if ((e.target as HTMLInputElement).checked) selected.add(f.id)
                  else selected.delete(f.id)
                  body.additionalDirectoryIds = [...selected]
                  dirty.value = true
                }}/>{f.name}
              </label>)}
            </div>
          </details>}
          {tags.value.filter(t => row.tags.includes(t.id)).map(t => <button class="active" onClick={() => {
            row.tags = toggle(row.tags,t.id); dirty.value = true
          }}>{t.name} ×</button>)}
          <button onClick={() => { pending.value = [...row.tags]; search.value = ''; tagDialog.value?.showModal() }}>＋ 添加标签</button>
          <dialog ref={tagDialog} aria-label="添加标签">
            <h3>添加标签 · 已选 {pending.value.length}</h3><input placeholder="搜索标签" v-model={search.value}/>
            {search.value.trim() && !tags.value.some(t => t.name === search.value.trim()) &&
              <button disabled={busy.value} onClick={() => void save({ action:'tag', workspaceId:spaceId.value, title:search.value.trim() }, id => {
                if (!pending.value.includes(id)) pending.value.push(id)
                search.value = ''
              })}>＋ 新建并选中「{search.value.trim()}」</button>}
            {!search.value.trim() && <small>输入标签名可搜索或新建标签</small>}
            {error.value && <p role="alert">{error.value}</p>}
            <div class="ws-tag-options">
            {tags.value.filter(t => t.name.includes(search.value.trim())).map(t => <label key={t.id}>
              <input type="checkbox" checked={pending.value.includes(t.id)} onChange={() => pending.value = toggle(pending.value,t.id)}/>{t.name}</label>)}
            </div>
            <button onClick={() => tagDialog.value?.close()}>取消</button>
            <button class="accent" onClick={() => { row.tags = [...pending.value]; dirty.value = true; tagDialog.value?.close() }}>应用标签</button>
          </dialog>
          </div>
          {!props.editorV2&&<label>标题<input class="field" aria-label="条目名称" v-model={row.title} onInput={() => dirty.value = true}/></label>}
          {Object.entries(fields[type]).map(([key,label]) => <label key={key} class={["v4-word-field", "v4-field-"+key]}>{label}
            {props.editorV2&&type==='words'&&('pinyin'===key||'pronunciation'===key)?<input class="field" value={String(body[key]??'')} onInput={e=>{body[key]=(e.target as HTMLInputElement).value;dirty.value=true}}/>:<textarea class="field" rows={2} value={key === 'answers' ? body.answers?.join('\n') : String(body[key] ?? '')}
              onInput={e => {
                const el = e.target as HTMLTextAreaElement
                body[key] = key === 'answers' ? (el.value ? el.value.split('\n') : []) : el.value
                dirty.value = true
                grow(el)
              }} />}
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
          {(row.id === newEntry.value || drafts.value[row.id]?.fresh || published(row.id)?.canDelete) && <footer><button class="ws-danger" disabled={busy.value} onClick={() => deleteDialog.value?.showModal()}>删除条目</button></footer>}
          <dialog ref={deleteDialog} aria-label="删除条目">
            <h3>删除「{published(row.id)?.title ?? row.title}」？</h3>
            <p>{row.id === newEntry.value || drafts.value[row.id]?.fresh ? '删除未发布草稿及其已同步版本。' : '已发布条目及其草稿将被删除，学习端同步后不可见。'}
              自定义题和条目关联一并移除，其他条目、全局标签和题库保留。{dirty.value && '未保存修改将丢失。'}</p>
            <button autofocus onClick={() => deleteDialog.value?.close()}>取消</button>
            <button class="ws-danger" onClick={() => void remove(row)}>{row.id && uncertain.value === row.id ? '查询删除结果' : '确认删除'}</button>
          </dialog>
        </div>
      </section>
    }
    const checked = ref(new Set<string>())
    const canManage = (i: Entry) => !conflicts.value.has(i.id) && (i.canDelete || drafts.value[i.id]?.fresh)
    const manageable = computed(() => items.value.filter(canManage))
    const selectedDraft = computed(() => [...checked.value].some(id => drafts.value[id] || (dirty.value && draft.value?.id === id)))
    watch([spaceId, visibility, directory, query, tagIds, filter], () => checked.value.clear())
    async function changeItems(action: 'hide' | 'show' | 'deleteItems', ids: string[]) {
      if (!ids.length || !canLeave()) return
      const deleting = action === 'deleteItems'
      if (ids.some(id => conflicts.value.has(id) || (!deleting && drafts.value[id]) ||
          (!drafts.value[id]?.fresh && !published(id)?.canDelete))) {
        error.value = '请先处理选中条目的草稿或冲突'
        return
      }
      if (deleting && !confirm(`永久删除选中的 ${ids.length} 个条目及其草稿、自定义题、关联？此操作无法撤销。`)) return
      const remote = ids.filter(id => !drafts.value[id]?.fresh || drafts.value[id].version)
      const draftVersions = Object.fromEntries(remote.map(id => [id, drafts.value[id]?.version ?? 0]))
      function finish() {
        checked.value.clear()
        if (deleting) {
          const next = {...drafts.value}
          for (const id of ids) delete next[id]
          if (!writeDrafts(next)) return
        }
        if (remote.length && store.warning.value) return
        if (draft.value && ids.includes(draft.value.id)) {
          const updated = published(draft.value.id)
          if (updated && items.value.some(i => i.id === updated.id)) open(updated, expanded.value)
          else { draft.value = undefined; selected.value = ''; expanded.value = false }
        }
        error.value = (deleting ? '已删除' : action === 'hide' ? '已隐藏' : '已显示') + ' ' + ids.length + ' 个条目'
      }
      if (!remote.length) return finish()
      await save({action, workspaceId:spaceId.value, ids:remote, confirmDelete:deleting, draftVersions}, finish)
    }
    function entryMenu(e: MouseEvent, item?: Entry) {
      const options: Action[] = []
      if (item) {
        if (!busy.value && !(expanded.value && draft.value?.id === item.id)) options.push({label:'编辑条目', run:() => {
          if (draft.value?.id === item.id) expanded.value = true
          else open(item)
        }})
        if (!busy.value && canManage(item) && !drafts.value[item.id] && !(dirty.value && draft.value?.id === item.id)) options.push({
          label:item.hidden ? '显示' : '隐藏',
          run:() => changeItems(item.hidden ? 'show' : 'hide', [item.id]),
        })
        if (!busy.value && canManage(item)) options.push({label:'删除条目', danger:true,
          run:() => changeItems('deleteItems',[item.id])})
        return context.open(e, options)
      }
      if (folders.value.length && !busy.value) options.push(
        {label:'批量粘贴', run:() => importing.value = 'paste'},
        {label:'导入文件', run:() => importing.value = 'file'})
      context.open(e, options)
    }
    function batchMenu(e: MouseEvent) {
      const rows = manageable.value.filter(item => checked.value.has(item.id))
      const ids = rows.map(item => item.id)
      const blocked = busy.value || !ids.length || ids.length !== checked.value.size
      context.open(e, [
        {label:'批量显示', disabled:blocked || selectedDraft.value || !rows.some(i => i.hidden), run:() => changeItems('show',ids)},
        {label:'批量隐藏', disabled:blocked || selectedDraft.value || !rows.some(i => !i.hidden), run:() => changeItems('hide',ids)},
        {label:`批量删除（${ids.length}）`, danger:true, disabled:blocked, run:() => changeItems('deleteItems',ids)},
      ])
    }
    function entryCard(item: Entry, index: number) {
      const active = draft.value?.id === item.id
      const row = active ? draft.value! : item
      const editing = active && expanded.value
      if(props.editorV2&&!props.learning)return <WorkbenchRow key={row.id} class={['qcard','v2-entry-row',editing&&'open']} number={index<0?'＋':index+1} title={row.title||'（标题还没写）'} meta={[metaText(row),drafts.value[item.id]?.fresh?'未发布':item.hidden?'已隐藏':'',active&&dirty.value?'未保存':drafts.value[row.id]?'草稿':''].filter(Boolean).join(' · ')} active={active} selectable={index>=0&&canManage(item)} checked={checked.value.has(item.id)} disabled={busy.value} selectLabel={'选择条目 '+row.title} menuLabel={'条目操作 '+row.title} onToggle={()=>checked.value.has(item.id)?checked.value.delete(item.id):checked.value.add(item.id)} onSelect={()=>{if(!active)open(item);else{drawer.value=false;expanded.value=true;mobileList.value=false}}} onMenu={e=>entryMenu(e,item)}/>
      return <article key={row.id} onContextmenu={e => entryMenu(e,item)} class={['qcard', editing && 'open']}>
        <div class="ws-entry-head">
          {index >= 0 && canManage(item) && <div class="ws-row-actions">
            <label><input style="display:inline;width:auto" type="checkbox" aria-label={'选择条目 ' + item.title}
              checked={checked.value.has(item.id)} disabled={busy.value}
              onChange={() => checked.value.has(item.id) ? checked.value.delete(item.id) : checked.value.add(item.id)}/>
            </label>
            <button disabled={busy.value} aria-label={'条目操作 ' + item.title} onClick={e => entryMenu(e,item)}>⋯</button>
          </div>}
          <button class="qhead" aria-expanded={editing} onClick={() => {
            if (!active) open(item)
            else {
              drawer.value = false
              expanded.value = props.editorV2 ? true : !expanded.value
              if(props.editorV2)mobileList.value=false
            }
          }}>
            <span class="qno">{index < 0 ? '＋' : index + 1}</span>
            <span class="qtype lv1">{space.value && kinds[space.value.kind]}</span>
            <span class="qsum">
              <span class="stem-preview">{row.title || '（标题还没写）'}</span>
              <span class="qsub">
                {drafts.value[item.id]?.fresh ? '未发布' : item.hidden && '已隐藏'}
                {meta(row)}
                {active && dirty.value ? <span class="chip">未保存</span> : drafts.value[row.id] && <span class="chip">草稿</span>}
              </span>
            </span>
            <span aria-hidden="true">{editing ? '▴' : '▾'}</span>
          </button>
        </div>
        {!props.editorV2 && editing && space.value && editor(row, space.value.kind)}
      </article>
    }
    const archiveView = ref(false), menuId = ref(''), catalogQuery=ref('')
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
        if (!props.learning && action === 'deleteSpace' && spaceId.value === id) reset(data.value.spaces[0]?.id ?? '')
        error.value = action === 'deleteSpace' ? '工作集已删除' : action === 'restore' ? '已取消归档' : '已归档，可在归档列表查看'
        void nextTick(() => document.querySelector<HTMLElement>('.ws-home h2')?.focus())
      } catch (e) {
        pendingCheck.value = true
        error.value = '未确认操作结果，请联网刷新目录。' + String(e)
      } finally { busy.value = false }
    }
    function dashboard() {
      const spaces = data.value.spaces.filter(w => !!w.archived === archiveView.value)
      return <section class="ws-home">
        <div class="ws-line"><h2 tabindex="-1">{archiveView.value ? '归档列表' : '我的工作集'}</h2><div class="ws-learn-actions"><button disabled={refreshing.value} onClick={()=>void refreshStudies()}>{refreshing.value?'刷新中…':'刷新'}</button>
          <button onClick={() => archiveView.value = !archiveView.value}>{archiveView.value ? '返回总目录' : '归档列表'}</button></div></div>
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
        <div class="ws-grid">{spaces.map(w => {
          const list = data.value.items.filter(i => i.workspaceId === w.id)
          const count = list.filter(i => state.value.mastered.includes(i.id)).length
          return <article key={w.id} onContextmenu={e => manage(e,w.id)}
            onKeydown={e => { if (e.key === 'ContextMenu' || (e.shiftKey && e.key === 'F10')) manage(e,w.id) }}
            style={{ borderTopColor: w.color || 'var(--primary)' }}>
            <button aria-haspopup="dialog" aria-description="工作集操作，按 Shift+F10" onClick={() => reset(w.id)}><small>{kinds[w.kind]}</small><h3>{w.icon} {w.name}</h3>
            {list.length?<><progress value={count} max={list.length}/>　{count} / {list.length}</>:<span class="ws-empty">暂无条目</span>}</button>
            {(['favorites','review'] as const).map(k => <button onClick={() => { reset(w.id); filter.value = k }}>{k === 'favorites' ? '收藏' : '复习'} {list.filter(i => state.value[k].includes(i.id)).length}</button>)}<button aria-label={w.name+' 更多操作'} onClick={e=>manage(e,w.id)}>⋯</button>
          </article>
        })}</div></section>
    }
    function studyMenu(e: MouseEvent, row: Entry) {
      const keys = ['favorites','review','mastered'] as const
      context.open(e, keys.map((key, i) => ({
        label:state.value[key].includes(row.id) ? ['取消收藏','移出复习','取消掌握'][i] : ['收藏','加入复习','标记已掌握'][i],
        run:() => {
          state.value[key] = toggle(state.value[key], row.id)
          remember()
        },
      })))
    }
    function drill(row: Entry) {
      const pos = items.value.findIndex(i => i.id === row.id)
      const related = linked(store,row.id)
      return <section class="ws-home">
        <div class="ws-line">
          <button onClick={backToEntries}>← {space.value?.name}</button>
          {pos >= 0 && <span>{pos + 1} / {items.value.length}</span>}
        </div>
        <div onContextmenu={e => studyMenu(e,row)}><Study key={row.id} item={row} kind={space.value!.kind} metadata={meta(row) ?? undefined}/></div>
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
    const context = useActionMenu()
    const removing = ref<Folder>()
    const destination = ref('')
    const folderDialog = ref<HTMLDialogElement>()
    const affected = computed(() => data.value.items.filter(i => i.workspaceId === spaceId.value && i.directoryId === removing.value?.id))
    const affectedMemberships = computed(() => data.value.items.filter(i => i.workspaceId === spaceId.value &&
      entryDirectoryIds(i).includes(removing.value?.id ?? '')))
    const alternatives = computed(() => folders.value.filter(f => f.id !== removing.value?.id))
    function spaceMenu(e: MouseEvent, w: Space) {
      const options: Action[] = [
        {label:'下载供离线',disabled:busy.value,run:async()=>{try{await store.download(w.id);error.value='已下载供离线学习'}catch(e){error.value=String(e)}}},
        {label:w.archived ? '取消归档' : '归档（隐藏）', disabled:busy.value, run:() => {
          menuId.value = w.id
          void changeSpace(w.archived ? 'restore' : 'archive')
        }},
      ]
      const hasDraft = Object.values(drafts.value).some(d => d.row.workspaceId === w.id) ||
        (dirty.value && draft.value?.workspaceId === w.id)
      if (w.canDelete && !hasDraft) options.push({label:'删除工作集', danger:true, disabled:busy.value, run:() => {
        if (!canLeave()) return
        if (Object.values(drafts.value).some(d => d.row.workspaceId === w.id)) {
          error.value = '该工作集有本机草稿，请先发布或丢弃草稿'
          return
        }
        menuId.value = w.id
        deletion.value?.showModal()
      }})
      context.open(e, options)
    }
    function canRemoveFolder(id: string) {
      if (!id || busy.value || !folders.value.some(f => f.id === id)) return false
      const members = new Set(data.value.items.filter(i => i.workspaceId === spaceId.value && i.directoryId === id).map(i => i.id))
      if (members.size && folders.value.length < 2) return false
      const belongs = (row: Entry) => row.workspaceId === spaceId.value && (entryDirectoryIds(row).includes(id) || data.value.items.some(i => i.id === row.id && entryDirectoryIds(i).includes(id)))
      return !(dirty.value && draft.value && belongs(draft.value)) && !Object.values(drafts.value).some(d => belongs(d.row))
    }
    function folderMenu(e: MouseEvent, id: string) {
      const folder = folders.value.find(f => f.id === id)
      const options: Action[] = []
      if (e.target === e.currentTarget && !id && space.value && !busy.value) options.push({label:'新建分类', run:() => create('folder')})
      if (folder && canRemoveFolder(id)) options.push({label:'删除分类', danger:true, run:() => {
        if (!canLeave()) return
        removing.value = folder
        destination.value = alternatives.value[0]?.id ?? ''
        folderDialog.value?.showModal()
      }})
      context.open(e, options)
    }
    async function deleteFolder() {
      const folder = removing.value
      if (!folder || !canLeave() || folder.workspaceId !== spaceId.value) return
      const ids = new Set(affectedMemberships.value.map(i => i.id))
      const movedCount = affected.value.length
      folderDialog.value?.close()
      if (Object.values(drafts.value).some(d => d.row.workspaceId === folder.workspaceId &&
          (entryDirectoryIds(d.row).includes(folder.id) || ids.has(d.row.id)))) {
        error.value = '分类中有草稿，请先发布或丢弃草稿'
        return
      }
      const to = movedCount ? destination.value : undefined
      await save({action:'deleteFolder', id:folder.id, workspaceId:folder.workspaceId, directoryId:to, confirmDelete:true}, () => {
        if (store.warning.value || folders.value.some(f => f.id === folder.id)) return
        if (directory.value === folder.id) directory.value = to || ''
        if (draft.value && ids.has(draft.value.id)) {
          const moved = published(draft.value.id)
          if (moved) open(moved, expanded.value)
        }
        error.value = movedCount ? `分类已删除，已转移 ${movedCount} 个条目` : '分类已删除'
      })
    }
    function categoryBar() {
      const category = (id: string, name: string, count: number) =>
        <button key={id} class={['sb-item', directory.value === id && 'active']} aria-pressed={directory.value === id}
          onContextmenu={e => id ? folderMenu(e,id) : e.stopPropagation()} title={id ? '右键管理分类' : undefined} onClick={() => {directory.value = id;categoryOpen.value=false;categoryDialog.value?.close()}}>
          <span title={name}>{name}</span><small>{count}</small>
        </button>
      return <aside class="sheetbar ws-categories v2-categories" aria-label="分类" onContextmenu={e => folderMenu(e,'')}>
        <dialog ref={folderDialog} aria-label="删除分类" onContextmenu={e => { e.stopPropagation(); if (!nativeEditing(e)) e.preventDefault() }}>
          <h3>删除分类「{removing.value?.name}」？</h3>
          <p>仅删除分类，不会删除词条。附加分类关联将移除，子分类将上移一级。</p>
          {!!affected.value.length && (alternatives.value.length
            ? <label>将全部 {affected.value.length} 个条目（含隐藏条目）转移至
                <select value={destination.value} onChange={e => destination.value = (e.target as HTMLSelectElement).value}>{alternatives.value.map(f => <option value={f.id}>{f.name}</option>)}</select></label>
            : <p>该分类还有条目，请先新建一个接收分类。</p>)}
          <div class="ws-line"><button autofocus onClick={() => folderDialog.value?.close()}>取消</button>
            <button class="ws-danger" disabled={busy.value || (!!affected.value.length && !destination.value)}
              onClick={deleteFolder}>确认删除</button></div>
        </dialog>
        {props.editorV2&&<div class="v2-line"><input placeholder="搜索分类" v-model={categoryQuery.value}/><button onClick={()=>categoryDialog.value?.close()}>关闭</button></div>}<div class="sb-head"><span class="sb-title">分类</span><span class="sb-count">{folders.value.length} 个</span></div>
        <div class="sb-list">
          {category('', '全部分类', totals.value.get(spaceId.value) ?? 0)}
          {folders.value.filter(f=>!categoryQuery.value||f.name.includes(categoryQuery.value)).map(f => category(f.id, f.name, categoryCounts.value.get(f.id) ?? 0))}
        </div>
        {canRemoveFolder(directory.value) && <button class="sheet-add" aria-label="当前分类操作" onClick={e => folderMenu(e,directory.value)}>更多 ⋯</button>}
        <button class="sheet-add" disabled={!space.value || busy.value} onClick={() => create('folder')}>＋ 新建分类</button>
      </aside>
    }
    function tagFilter() {
      return <dialog class="ws-tag-library" ref={tagLibrary} aria-label="标签库" onClose={() => showTags.value = false}>
        <div class="ws-line"><h3>标签库 · 已选 {tagIds.value.length}</h3>
          <button disabled={busy.value} onClick={() => create('tag')}>＋ 新建标签</button></div>
        <input placeholder="搜索标签" v-model={tagQuery.value}/>
        <div class="ws-tag-options">{showTags.value && tags.value.filter(t => t.name.includes(tagQuery.value.trim())).map(t =>
          <button key={t.id} class={{active:tagIds.value.includes(t.id)}} aria-pressed={tagIds.value.includes(t.id)}
            onClick={() => tagIds.value = toggle(tagIds.value,t.id)}># {t.name}</button>)}</div>
        <div class="ws-line"><button onClick={() => tagIds.value = []}>清空筛选</button>
          <button class="accent" onClick={() => tagLibrary.value?.close()}>完成</button></div>
      </dialog>
    }
    const importing = ref<'file' | 'paste'>()
    function appendEntries(entries: Entry[]) {
      if (!entries.length || !canLeave()) return false
      const next = {...drafts.value}
      const added = entries.map(entry => {
        const id = 'draft-' + crypto.getRandomValues(new Uint32Array(4)).join('-')
        const row = {...entry,id}
        next[id] = {row,links:[],fresh:true,pending:true}
        return row
      })
      draftGeneration++
      if (!writeDrafts(next)) return false
      savedAt.value = Date.now()
      directory.value = query.value = ''
      tagIds.value = []
      open(added[0], false)
      error.value = '已追加 ' + added.length + ' 条本机草稿，尚未发布'
      return true
    }
    function entryControls(){if(props.learning)return h('div',{class:'ws-tools ws-learn-tools'},[h('span',items.value.length+' 条'),h('input',{placeholder:'搜索当前工作集','aria-label':'搜索当前工作集',value:query.value,onInput:(e:Event)=>query.value=(e.target as HTMLInputElement).value}),h('button',{onClick:openLearnFilters},'筛选 ⋯ '+(directory.value||tagIds.value.length||filter.value?' · 已设置':''))]);return <div class="ws-tools">{!props.editorV2&&<h3>条目 · {items.value.length}</h3>}{props.editorV2&&<button class="v2-cat-trigger" onClick={()=>{categoryQuery.value='';categoryDialog.value?.showModal()}}>分类：{folders.value.find(f=>f.id===directory.value)?.name||'全部分类'} ▾</button>}<input placeholder="搜索当前工作集" v-model={query.value}/>
        {contrastAvailable.value&&<button disabled={busy.value} onClick={()=>void openContrastEditor()}>实词辨析组</button>}
        {!props.learning && <button disabled={busy.value || !folders.value.length} aria-label="条目列表操作" onClick={e => entryMenu(e)}>更多 ⋯</button>}
        {!props.learning && <button class={['ws-tag-trigger', tagIds.value.length && 'active']} disabled={!space.value}
          onClick={() => { tagQuery.value = ''; showTags.value = true; tagLibrary.value?.showModal() }}>
          标签库{tagIds.value.length ? ' · ' + tagIds.value.length : ''}
        </button>}
        {!props.learning && <button class="accent" disabled={!folders.value.length} onClick={() => open({ id:'', title:'', workspaceId:spaceId.value, directoryId:directory.value || folders.value[0].id, tags:[...tagIds.value], body:(space.value?.kind === 'map' || space.value?.kind === 'outline') ? {nodes:[]} : space.value?.kind === 'pairs' ? {pairs:[]} : {} })}>{folders.value.length ? (space.value?.kind === 'outline' || space.value?.kind === 'map' ? '＋ 新建结构笔记' : '＋ 新建条目') : '请先创建分类'}</button>}
        {!props.learning && <select aria-label="条目显示状态" style="width:auto;margin:0" v-model={visibility.value}>
          <option value="all">全部状态</option><option value="shown">显示中</option><option value="hidden">已隐藏</option>
        </select>}
        {!props.learning && manageable.value.length > 0 && <div class="ws-line" style="flex-basis:100%">
          <button disabled={busy.value} onClick={() => checked.value = new Set(manageable.value.map(i => i.id))}>全选筛选结果</button>
          {!!checked.value.size && <>
            <button onClick={() => checked.value.clear()}>取消选择 · {checked.value.size}</button>
            {selectedDraft.value && <small>草稿发布后可切换显示状态</small>}
            <button disabled={busy.value} onClick={batchMenu} onContextmenu={batchMenu}>批量操作 ⋯</button>
          </>}
        </div>}
      </div>
    }
    function entryList() {
      const entries=()=> <>
      {!props.learning && draft.value && !items.value.some(i => i.id === draft.value?.id) && entryCard(draft.value, -1)}
      {!items.value.length && !dirty.value && <p class="ws-empty">暂无匹配条目</p>}
      {props.learning
        ? items.value.map(i => <button key={i.id} data-entry-id={i.id} class={{active:selected.value === i.id||listAnchor===i.id}} onContextmenu={e => studyMenu(e,i)} onClick={() => open(i)}>{i.title}{meta(i)}</button>)
        : <WorkspaceEntryList items={items.value} viewport={list.value} pinned={props.editorV2?undefined:expanded.value?draft.value?.id:undefined}>
            {({item, index}: {item: Entry; index: number}) => entryCard(item, index)}
          </WorkspaceEntryList>}
      </>
      if(props.editorV2&&!props.learning)return <WorkbenchPanel class="v2-ws-directory" title="条目目录" meta={items.value.length+' 条'} bodyClass="ws-list v2-ws-list" bodyRef={el=>{list.value=el??undefined}} v-slots={{default:entries}}/>
      return <nav class="ws-list v2-ws-list" ref={list} onContextmenu={e=>{if(!props.learning&&e.target===e.currentTarget)entryMenu(e)}}>{entryControls()}{entries()}</nav>
    }
    type LearnFilter = {directory:string; tags:string[]; state:typeof filter.value; meaning:boolean}
    const learnDraft=ref<LearnFilter>({directory:'',tags:[],state:'',meaning:false})
    const learnFilterPanel=ref<'category'|'tags'|''>('')
    function openLearnFilters(){
      learnDraft.value={directory:directory.value,tags:[...tagIds.value],state:filter.value,meaning:learnShowMeaning.value}
      learnCategoryQuery.value=learnTagQuery.value='';learnFilterPanel.value=''
      studyFilters.value?.showModal()
    }
    function applyLearnFilters(){
      directory.value=learnDraft.value.directory;tagIds.value=[...learnDraft.value.tags];filter.value=learnDraft.value.state;learnShowMeaning.value=learnDraft.value.meaning
      studyFilters.value?.close()
    }
    function learnFilters(){
      const d=learnDraft.value
      const categoryOptions=folderRows.value.filter(({folder:f})=>f.name.includes(learnCategoryQuery.value.trim()))
      const tagOptions=tags.value.filter(t=>t.name.includes(learnTagQuery.value.trim()))
      const option=(value:string,label:string)=>h('option',{value},label)
      const input=(label:string,model:{value:string})=>h('input',{'aria-label':label,placeholder:label,value:model.value,onInput:(e:Event)=>model.value=(e.target as HTMLInputElement).value})
      const button=(name:string,fn:()=>void,active?:boolean,cls?:string)=>h('button',{type:'button',class:[cls,active&&'active'],...(active===undefined?{}:{'aria-pressed':active}),onClick:fn},name)
      const name=folders.value.find(f=>f.id===d.directory)?.name||'全部分类'
      return h('dialog',{class:'ws-learn-filter v4-learn-filter',ref:(el:any)=>studyFilters.value=el as HTMLDialogElement,'aria-label':'工作集条目筛选'},[
        h('header',{class:'v4-filter-head'},[h('h3',learnFilterPanel.value==='category'?'选择分类':learnFilterPanel.value==='tags'?'选择标签':'筛选条目'),button(learnFilterPanel.value?'返回':'取消',()=>{if(learnFilterPanel.value)learnFilterPanel.value='';else studyFilters.value?.close()})]),
        h('div',{class:'v4-filter-body'},[
          learnFilterPanel.value==='category'?[input('搜索分类',learnCategoryQuery),h('div',{class:'ws-learn-filter-items'},[button('全部分类',()=>{d.directory='';learnFilterPanel.value=''},!d.directory),...categoryOptions.slice(0,60).map(({folder:f,depth})=>h('button',{key:f.id,class:{active:d.directory===f.id},'aria-pressed':d.directory===f.id,style:{paddingInlineStart:10+Math.min(depth,3)*12+'px'},onClick:()=>{d.directory=f.id;learnFilterPanel.value=''}},[f.name,h('small',String(categoryCounts.value.get(f.id)??0))])),categoryOptions.length>60?h('small','继续输入关键词定位其余分类'):null])]:
          learnFilterPanel.value==='tags'?[input('搜索标签',learnTagQuery),h('div',{class:'ws-learn-filter-tags'},tagOptions.slice(0,60).map(t=>button(t.name,()=>d.tags=toggle(d.tags,t.id),d.tags.includes(t.id)))),tagOptions.length>60?h('small','继续输入关键词定位其余标签'):null]:
          [h('label',['学习状态',h('select',{value:d.state,onChange:(e:Event)=>d.state=(e.target as HTMLSelectElement).value as typeof filter.value},[option('','全部状态'),option('favorites','收藏'),option('review','待复习'),option('mastered','已掌握')])]),h('div',{class:'v4-filter-row'},[h('b','分类'),button(name+' ▾',()=>learnFilterPanel.value='category')]),h('div',{class:'v4-filter-row'},[h('b','标签'),button((d.tags.length?d.tags.length+' 已选':'全部标签')+' ▾',()=>learnFilterPanel.value='tags')]),h('div',{class:'v4-filter-selected'},d.tags.map(id=>button((tags.value.find(t=>t.id===id)?.name||id)+' ×',()=>d.tags=d.tags.filter(t=>t!==id)))),space.value?.kind==='words'?h('div',{class:'v4-filter-row'},[h('b','列表摘要'),button(d.meaning?'标题 + 释义':'仅标题',()=>d.meaning=!d.meaning)]):null]
        ]),
        h('footer',{class:'v4-filter-footer'},[h('span',{role:'status'},'匹配 '+matchingEntries(d.directory,d.tags,d.state).length+' 条'),button('清除筛选',()=>{learnDraft.value={directory:'',tags:[],state:'',meaning:d.meaning};learnFilterPanel.value='';learnCategoryQuery.value=learnTagQuery.value=''}),button(learnFilterPanel.value?'确定选择':'应用筛选',()=>{if(learnFilterPanel.value)learnFilterPanel.value='';else applyLearnFilters()},undefined,'accent')])
      ])
    }
    function learnItem(i:Entry){
      const label=metaText(i)
      const marks=[state.value.favorites.includes(i.id)?'收藏':'',state.value.review.includes(i.id)?'待复习':'',state.value.mastered.includes(i.id)?'已掌握':''].filter(Boolean)
      return h('div',{key:i.id,class:['v4-learn-row',listAnchor===i.id&&'active'],onContextmenu:(e:MouseEvent)=>studyMenu(e,i)},[
        h('button',{'data-entry-id':i.id,onClick:()=>open(i),class:['v4-learn-main',listAnchor===i.id&&'active']},[h('b',i.title),label?h('small',label):null,learnShowMeaning.value&&space.value?.kind==='words'&&i.body.meaning?h('p',String(i.body.meaning)):null]),
        h('span',{class:'v4-learn-marks'},marks.join(' · ')||'未标记'),
        h('button',{class:'v4-learn-menu','aria-label':i.title+' 更多操作',onClick:(e:MouseEvent)=>studyMenu(e,i)},'⋯')
      ])
    }
    function learningDirectory(){
      const choice=folderRows.value.filter(({folder:f})=>f.name.includes(learnDirectorySearch.value.trim()))
      const pageCount=Math.max(1,Math.ceil(items.value.length/60))
      const page=Math.min(learnPage.value,pageCount-1)
      return h('div',{class:'ws-columns ws-learn-entry-grid v4-learn-directory'},[
        h('nav',{class:'ws-learn-directory','aria-label':'分类与标签'},[
          h('h3','分类'),h('input',{'aria-label':'快速搜索分类',placeholder:'搜索分类名称',value:learnDirectorySearch.value,onInput:(e:Event)=>learnDirectorySearch.value=(e.target as HTMLInputElement).value}),h('button',{class:{active:!directory.value},onClick:()=>{directory.value='';filter.value=''}},'全部内容'),
          ...choice.slice(0,40).map(({folder:f,depth})=>h('button',{key:f.id,class:{active:directory.value===f.id},style:{paddingLeft:10+Math.min(depth,4)*12+'px'},onClick:()=>directory.value=f.id},[(depth?'└ ':'')+f.name,h('small',String(categoryCounts.value.get(f.id)??0))])),
          choice.length>40?h('button',{onClick:()=>{openLearnFilters();learnFilterPanel.value='category'}},'查看全部分类 ›'):null,h('button',{onClick:()=>{openLearnFilters();learnFilterPanel.value='tags'}},'选择标签 ›')
        ]),
        entryControls() as any,
        h('div',{class:'v4-learn-list-wrap'},[
          h('nav',{class:'ws-list v2-ws-list',ref:(el:any)=>list.value=el instanceof HTMLElement?el:undefined},items.value.length?items.value.slice(page*60,(page+1)*60).map(learnItem):[h('p',{class:'ws-empty'},'暂无匹配条目'),h('button',{onClick:()=>{directory.value=query.value=filter.value='';tagIds.value=[]}},'清除筛选')]),
          h('footer',{class:'v4-learn-pager','aria-label':'条目分页'},[h('button',{disabled:page===0,onClick:()=>learnPage.value=page-1},'‹ 上一页'),h('label',['第 ',h('input',{type:'number',min:1,max:pageCount,'aria-label':'跳转到页',value:page+1,onChange:(e:Event)=>{const n=Number((e.target as HTMLInputElement).value);if(Number.isFinite(n))learnPage.value=Math.max(0,Math.min(pageCount-1,Math.floor(n)-1))}}),' / '+pageCount+' 页']),h('button',{disabled:page+1>=pageCount,onClick:()=>learnPage.value=page+1},'下一页 ›')])
        ])
      ])
    }
    function learningPage(){
      const message=error.value||store.warning.value
      return h('div',{class:'workspace-page ws-learn',ref:(el:any)=>learnRoot.value=el instanceof HTMLElement?el:undefined},[
        context.render() as any,
        h('dialog',{ref:(el:any)=>deletion.value=el as HTMLDialogElement,'aria-label':'确认删除工作集'},[
          h('h3','删除「'+(target.value?.name||'')+'」？'),
          h('p','将永久删除当前账号下该工作集的目录、条目、自定义题、标签、关联和云端草稿。同步后各设备不再显示该集。本机记录和其他设备离线文件不会被远程擦除。其他工作集与题库保留。'),
          h('button',{onClick:()=>deletion.value?.close(),autofocus:true},'取消'),h('button',{class:'ws-danger',disabled:busy.value,onClick:()=>void changeSpace('deleteSpace')},'确认删除')
        ]),
        space.value&&!current.value?h('header',[
          h('button',{onClick:()=>reset('')},'‹ 工作集目录'),h('b',space.value.name),message?h('span',{role:'status'},message):null
        ]):message?h('p',{role:'status'},message):null,
        !space.value?dashboard() as any:current.value?drill(current.value) as any:learningDirectory(),
        space.value&&!current.value?learnFilters():null
      ])
    }
    function directoryMenu() {
      return <>
        <h3>目录</h3>
        <button class={{active: !directory.value}} onClick={() => { directory.value = ''; filter.value = '' }}>全部内容</button>
        {folderRows.value.map(({ folder: f, depth }) =>
          <button key={f.id} class={{active: directory.value === f.id}} style={{paddingLeft: 10 + depth * 16 + 'px'}}
            onClick={() => directory.value = f.id}>{depth ? '└ ' : ''}{f.name}</button>)}
        <h3>标签</h3>{tags.value.map(t => <button key={t.id} class={{active:tagIds.value.includes(t.id)}} onClick={() => tagIds.value = toggle(tagIds.value,t.id)}># {t.name}</button>)}
      </>
    }
    return () => {
      if(props.learning)return learningPage() as any
      if(!props.editorV2) return<div ref={learnRoot} class={['workspace-page', props.learning && 'ws-learn']}
      onContextmenu={e => { if (!props.learning && !nativeEditing(e)) e.preventDefault() }}>
      {context.render()}
      {contrastEditorDialog()}
        <dialog ref={deletion} aria-label="确认删除工作集">
          <h3>删除「{target.value?.name}」？</h3>
          <p>将永久删除当前账号下该工作集的目录、条目、自定义题、标签、关联和云端草稿。同步后各设备不再显示该集。本机记录和其他设备离线文件不会被远程擦除。其他工作集与题库保留。</p>
          <button autofocus onClick={() => deletion.value?.close()}>取消</button>
          <button class="ws-danger" disabled={busy.value} onClick={() => changeSpace('deleteSpace')}>确认删除</button>
        </dialog>
      {(!props.learning||space.value&&!current.value||error.value||store.warning.value)&&<header class={{ "ws-status": !props.learning }}>
        {props.learning ? (space.value&&!current.value?<button onClick={() => reset('')}>‹ 工作集目录</button>:null) :
          <button class="ws-toggle" aria-expanded={drawer.value} onClick={() => drawer.value = !drawer.value}>{drawer.value ? '收起工作集' : '工作集'}</button>}
        {props.learning && space.value&&!current.value && <b>{space.value.name}</b>}<span role="status">{error.value || store.warning.value ||
          (dirty.value ? '尚未保存' : actions.value.count && savedAt.value ? '已保存本机草稿' : '')}</span></header>}
      {props.learning && !space.value ? dashboard() : props.learning && current.value ? drill(current.value) :
        <div class={['ws-columns', { 'ws-drawer': drawer.value, 'ws-fold': collapsed.value, 'ws-wide': props.hidePreview }]}>
          {!props.learning && !collapsed.value && <button class="drawer-mask" aria-label="关闭工作集列表" onClick={closeDrawer}/>}
          {props.learning ? <nav class="ws-learn-directory" aria-label="分类与标签">{directoryMenu()}</nav> : <nav class="ws-tree" aria-label="工作集">
            <div class="ws-line"><h3>工作集</h3><button class="accent" onClick={() => creating.value = !creating.value}>＋ 新建工作集</button></div>

            {creating.value && <form onSubmit={e => { e.preventDefault(); if (canLeave()) void save({ action:'space', title:name.value, kind:kind.value, icon:icon.value, color:color.value }, id => { reset(id); creating.value = false; name.value = '' }) }}>
              <select v-model={kind.value}>{Object.entries(kinds).filter(([k]) => k !== 'map').map(([k,n]) => <option value={k}>{n}</option>)}</select>
              <input required placeholder="名称" v-model={name.value}/><input placeholder="图标" v-model={icon.value}/><input type="color" v-model={color.value}/><button class="accent">创建</button>
            </form>}
            {data.value.spaces.map(w =>
              <div key={w.id} class="ws-space-row" onContextmenu={e => spaceMenu(e,w)}>
              <button class={['ws-space', spaceId.value === w.id && 'active']} aria-pressed={spaceId.value === w.id}
                onClick={() => {
                  if (spaceId.value !== w.id) {
                    if (!canLeave()) return
                    reset(w.id)
                  }
                  closeDrawer()
                }}>
                <span>{w.name}{w.archived && '（已归档）'}<small>{w.icon} {kinds[w.kind]} · {totals.value.get(w.id) ?? 0} 条</small></span>
              </button>
              <button aria-label={w.name + ' 工作集操作'} onClick={e => spaceMenu(e,w)}>⋯</button>
              </div>)}
          </nav>}
          {props.learning ? <>{entryList()}{learnFilters()}</> : <section class="ws-center">
            <div class="editor-body">{categoryBar()}{entryList()}</div>
            {tagFilter()}
            {importing.value && space.value && <WorkspaceImport paste={importing.value === 'paste'}
              target={{space:space.value, folders:folders.value, tags:tags.value, directory:directory.value, tagIds:tagIds.value}}
              append={appendEntries} onClose={() => importing.value = undefined}/>}
          </section>}
          {!props.learning && props.hidePreview && <button class="preview-fab" title="展开预览" onClick={() => emit('togglePreview', false)}>⟨</button>}
          {!props.learning && !props.hidePreview && <aside class={['ws-live', fullPreview.value && 'ws-full']}>
            <div class="pane-split" title="拖动调整预览宽度" onPointerdown={e => emit('splitDown', e)}/>
            <div class="ws-tabs"><b>学习预览</b>
              <button class="icon-btn pane-full" title="在新页面查看" disabled={!draft.value} onClick={openPreviewPage}>↗</button>
              <button class="icon-btn" title={fullPreview.value ? '退出全屏' : '全屏预览'} onClick={() => fullPreview.value = !fullPreview.value}>{fullPreview.value ? '⤡' : '⤢'}</button>
              <button class="icon-btn pane-collapse" title="收起预览" onClick={() => emit('togglePreview', true)}>⟩</button></div>
            {draft.value && space.value ? <WorkspacePreview ref={preview} space={space.value} rows={previewRows.value}
              folders={folders.value} tags={tags.value} initial={draft.value.id}/> : <p class="ws-empty">暂无可预览的条目</p>}
          </aside>}
        </div>}
    </div>
     return <div class={['workspace-page', props.learning ? 'ws-learn' : 'v2-ws-page']}
      onContextmenu={e => { if (!props.learning && !nativeEditing(e)) e.preventDefault() }}>
      {context.render()}
      {contrastEditorDialog()}
        <dialog ref={deletion} aria-label="确认删除工作集">
          <h3>删除「{target.value?.name}」？</h3>
          <p>将永久删除当前账号下该工作集的目录、条目、自定义题、标签、关联和云端草稿。同步后各设备不再显示该集。本机记录和其他设备离线文件不会被远程擦除。其他工作集与题库保留。</p>
          <button autofocus onClick={() => deletion.value?.close()}>取消</button>
          <button class="ws-danger" disabled={busy.value} onClick={() => changeSpace('deleteSpace')}>确认删除</button>
        </dialog>
      {space.value&&<WorkbenchContext title={space.value.name} back="返回工作集" onBack={()=>{if(canLeave())reset('')}} status={error.value||store.warning.value} v-slots={{
        scope:()=> <span class="wb-context-kind">{kinds[space.value!.kind]} · {totals.value.get(spaceId.value)??0} 条</span>,
        actions:()=> <><button class="ed-icon-only" title="学习预览" aria-label="学习预览" disabled={!draft.value} onClick={()=>emit('togglePreview',!props.hidePreview)}>{editorIconLabel("eye","学习预览")}</button><details class="v2-menu"><summary class="ed-icon-only" title="工作集操作" aria-label="工作集操作">{editorIconLabel("more","工作集操作")}</summary><div class="v2-popup"><button disabled={!actions.value.count} onClick={downloadDrafts}>下载草稿</button><button disabled={busy.value||!folders.value.length} onClick={()=>{importing.value='file'}}>导入文件</button><button disabled={busy.value||!folders.value.length} onClick={()=>{importing.value='paste'}}>批量粘贴</button></div></details></>
      }}/>}
      {!space.value?<WorkbenchCatalog title="背诵工作集" description="管理工作集及分类，打开后进入条目编辑。" nameLabel="工作集" rows={data.value.spaces.filter(w=>!!w.archived===archiveView.value&&w.name.includes(catalogQuery.value.trim())).map<CatalogRow>(w=>({
        id:w.id,name:w.name,type:kinds[w.kind],count:(totals.value.get(w.id)??0)+' 条 · '+data.value.folders.filter(f=>f.workspaceId===w.id).length+' 个分类',
        status:w.archived?'已归档':'可编辑',archived:w.archived,action:'编辑',disabled:!!w.archived,open:()=>{if(canLeave()){reset(w.id);collapsed.value=true}},menu:e=>spaceMenu(e,w)
      }))} query={catalogQuery.value} queryLabel="搜索工作集" onQuery={v=>catalogQuery.value=v} filter={archiveView.value?'archived':'all'} filters={[{value:'all',label:'全部工作集'},{value:'archived',label:'归档列表'}]} onFilter={v=>archiveView.value=v==='archived'} v-slots={{
        actions:()=> <button class="primary" onClick={()=>creating.value=!creating.value}>＋ 新建工作集</button>,
        compose:()=> <>{(error.value||store.warning.value)&&<p class="wb-notice" role="status">{error.value||store.warning.value}</p>}{creating.value&&<form class="wb-create-form v2-line" onSubmit={e=>{e.preventDefault();if(canLeave())void save({action:'space',title:name.value,kind:kind.value,icon:icon.value,color:color.value},id=>{reset(id);creating.value=false;name.value=''})}}><select v-model={kind.value}>{Object.entries(kinds).filter(([k])=>k!=='map').map(([k,n])=><option value={k}>{n}</option>)}</select><input required placeholder="名称" v-model={name.value}/><input placeholder="图标" v-model={icon.value}/><input type="color" v-model={color.value}/><button class="primary">创建</button><button type="button" onClick={()=>creating.value=false}>取消</button></form>}</>
      }}/>:
        <div class={['ws-columns', { 'ws-drawer': drawer.value, 'ws-fold': collapsed.value, 'ws-wide': props.hidePreview }]}>
          <section class="ws-center"><div class="toolbar wb-workbar v2-ws-workbar"><div class="tb-row"><div class="seg"><button class="seg-btn on">条目 {items.value.length}</button><button class="seg-btn" onClick={()=>{categoryQuery.value="";categoryDialog.value?.showModal()}}>分类 {folders.value.length}</button></div>{entryControls()}<EditorActions mode="recite" workspaceTitle={space.value?.name} workspace={actions.value}/></div></div>
            <div class={['v2-ws-edit-grid',mobileList.value&&'v2-ws-mobile-list']}><button class="v2-ws-list-toggle" onClick={()=>mobileList.value=!mobileList.value}>{mobileList.value?'返回正文':'条目目录'}</button>{entryList()}<WorkbenchSplitter storageKey="workspace-directory" label="调整条目目录宽度"/><WorkbenchPanel class="v2-ws-editor" title="条目正文" bodyClass="v2-ws-form" v-slots={{actions:()=>draft.value&&<><button class="ed-icon-only" title="上一条" aria-label="上一条" disabled={items.value.findIndex(i=>i.id===draft.value?.id)<=0} onClick={()=>{const i=items.value.findIndex(i=>i.id===draft.value?.id);if(i>0)open(items.value[i-1])}}>{editorIconLabel("back","上一条")}</button><button class="ed-icon-only" title="下一条" aria-label="下一条" disabled={items.value.findIndex(i=>i.id===draft.value?.id)<0||items.value.findIndex(i=>i.id===draft.value?.id)>=items.value.length-1} onClick={()=>{const i=items.value.findIndex(i=>i.id===draft.value?.id);if(i>=0&&i<items.value.length-1)open(items.value[i+1])}}>{editorIconLabel("next","下一条")}</button></>,default:()=>draft.value&&space.value?editor(draft.value,space.value.kind):<p class="wb-empty">请选择或新建条目</p>}}/><dialog ref={categoryDialog} aria-label="分类管理">{categoryBar()}</dialog></div>
            {tagFilter()}
            {importing.value && space.value && <WorkspaceImport paste={importing.value === 'paste'}
              target={{space:space.value, folders:folders.value, tags:tags.value, directory:directory.value, tagIds:tagIds.value}}
              append={appendEntries} onClose={() => importing.value = undefined}/>}
          </section>

          {!props.learning && !props.hidePreview && <aside class={['ws-live', fullPreview.value && 'ws-full',previewSize.value!=='auto'&&!fullPreview.value&&'wb-preview-size']} style={previewSize.value!=='auto'&&!fullPreview.value?{'--wb-preview-target':previewSize.value+'px'}:undefined}>

            <div class="ws-tabs"><b>本机草稿预览</b><select aria-label="预览容器宽度" value={previewSize.value} onChange={e=>previewSize.value=(e.target as HTMLSelectElement).value}>{["auto","320","390","768","1024","1440"].map(n=><option value={n}>{n==="auto"?"自动宽度":n+" px"}</option>)}</select>
              <button class="icon-btn pane-full" title="在新页面查看" disabled={!draft.value} onClick={openPreviewPage}>↗</button>
              <button class="icon-btn" title={fullPreview.value ? '退出全屏' : '全屏预览'} onClick={() => fullPreview.value = !fullPreview.value}>{fullPreview.value ? '⤡' : '⤢'}</button>
              <button class="icon-btn pane-collapse" title="收起预览" onClick={() => emit('togglePreview', true)}>⟩</button></div>
            {draft.value && space.value ? <WorkspacePreview ref={preview} space={space.value} rows={previewRows.value}
              folders={folders.value} tags={tags.value} initial={draft.value.id}/> : <p class="ws-empty">暂无可预览的条目</p>}
          </aside>}
        </div>}
    </div>
    }
  },
})
