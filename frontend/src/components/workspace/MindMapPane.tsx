import { useActionMenu } from '../common/action-menu'
import { defineComponent, ref, watch } from 'vue'
import type { MindMapNode, MindMapTopic } from '../../types'
import {
  addMindMapChild, addMindMapPair, addMindMapRoot, addMindMapSibling, addMindMapTopic, askConfirm, askText, editCollection,
  markMindMapDirty, indentMindMapNode, loadMindMap, mindMapCount, mindMapIsOpen, mindmap,
  mindMapVisibleSections, moveMindMapNode, outdentMindMapNode, removeMindMapNode, removeMindMapPair,
  removeMindMapTopic, renameMindMapLabel, renameMindMapTopic, resetMindMap, saveMindMap,
  toggleMindMapNode, toggleMindMapTopic, updateMindMapNode, updateMindMapPair,
} from '../../store'

/** 树里命中关键字的次数（含主题名），用于搜索时只留命中的主题 */
function hitsOf(topic: MindMapTopic, kw: string): number {
  if (!kw) return 0
  const walk = (nodes: MindMapNode[]): number =>
    nodes.reduce(
      (n, x) => n + (x.text.toLowerCase().includes(kw) ? 1 : 0) + walk(x.children ?? []),
      0,
    )
  return (topic.name.toLowerCase().includes(kw) ? 1 : 0) + walk(topic.nodes)
}

/** 行内输入框跟着内容长高（导图的行都是一句话，不该出现滚动条） */
function grow(el: HTMLTextAreaElement) {
  el.style.height = 'auto'
  el.style.height = `${el.scrollHeight}px`
}

/**
 * 思维导图编辑器（只管大纲）。
 *
 * 内容是「板块 → 主题 → 树」三层：板块下拉筛选，一页书一张卡，卡里按层级缩进。
 * 树可以直接改字、加同/子节点、缩进反缩进、上下移动、删节点——原书导图从坐标还原出来，
 * 连线题被错落成父子关系是常事，这里就是给它收拾的手工位。
 *
 * **写入口只有大纲这一处**：图（markmap 画布）挪去了右栏「背诵预览」，那边看图、
 * 点节点跳回大纲，这边改字——一份数据一个写入口，不会出现「图改了、大纲没跟着变」。
 *
 * 整份读、整份写：整份保存直接写库。
 */
export default defineComponent({
  name: 'MindMapPane',
  setup() {
    const menu = useActionMenu()
    const query = ref('')
    watch(() => mindmap.collection, () => { query.value = '' })
    const kw = () => query.value.trim().toLowerCase()

    const modes = { list: '列表', graph: '导图', cards: '问答卡片' }
    const createSection = (mode: keyof typeof modes, name?: string, collection = mindmap.collection ?? '') => {
      const cat = mindmap.catalog
      if (!cat) return
      const id = 'section-' + Date.now().toString(36)
      cat.sections.unshift({ id, collection, name: name || '新' + modes[mode], mode, topics: [] })
      mindmap.collection = collection
      query.value = ''
      mindmap.section = id
      addMindMapTopic(id)
    }

    const chooseCollection = (name: string | null) => {
      query.value = ''
      mindmap.collection = name
      mindmap.section = 'all'
    }

    const beginLoad = () => { void loadMindMap() }
    if (!mindmap.catalog && !mindmap.loading) beginLoad()

    /** 加一个空节点后把光标送进去：新节点就是最后追加的那个 */
    const focusNew = () => {
      // 交给浏览器下一帧处理，等列表把新行渲染出来
      window.setTimeout(() => {
        const all = document.querySelectorAll<HTMLTextAreaElement>('.mm-text')
        const last = all[all.length - 1]
        if (last && !last.value) { last.focus(); grow(last) }
      }, 30)
    }

    const addSibling = (topic: MindMapTopic, path: number[]) => {
      if (addMindMapSibling(topic.id, path)) focusNew()
    }
    const addChild = (topic: MindMapTopic, path: number[]) => {
      if (addMindMapChild(topic.id, path)) focusNew()
    }
    const addRoot = (topic: MindMapTopic) => {
      if (addMindMapRoot(topic.id)) { toggleOpen(topic); focusNew() }
    }
    const toggleOpen = (topic: MindMapTopic) => {
      if (!mindmap.openTopics.includes(topic.id)) toggleMindMapTopic(topic.id)
    }

    const removeNode = async (topic: MindMapTopic, node: MindMapNode, path: number[]) => {
      const extra = mindMapCount(node.children ?? [])
      if (extra > 0) {
        const ok = await askConfirm(
          `删掉这个节点？`,
          `它下面还挂着 ${extra} 条要点，会一起删掉（保存后才真正落盘）。`,
          '一起删',
        )
        if (!ok) return
      }
      removeMindMapNode(topic.id, path)
    }

    /** 递归渲染：折叠的分支不下钻，所以一次只画看得见的行 */
    const renderNode = (
      topic: MindMapTopic,
      node: MindMapNode,
      path: number[],
      depth: number,
      siblings: number,
    ): any[] => {
      const kids = node.children ?? []
      const open = mindMapIsOpen(topic.id, path, depth)
      const index = path[path.length - 1]
      const rows: any[] = [
        <div key={path.join('.')} class={['mm-row', `d${Math.min(depth, 4)}`]} data-path={path.join('.')}
          onContextmenu={e => menu.open(e, [
            {label:open ? '收起分支' : '展开分支', disabled:!kids.length, run:() => toggleMindMapNode(topic.id, path, depth)},
            {label:'添加子节点', run:() => addChild(topic, path)},
            {label:'添加同级节点', run:() => addSibling(topic, path)},
            {label:'上移', disabled:index === 0, run:() => moveMindMapNode(topic.id, path, -1)},
            {label:'下移', disabled:index === siblings - 1, run:() => moveMindMapNode(topic.id, path, 1)},
            {label:'删除节点', danger:true, run:() => removeNode(topic, node, path)},
          ])}>
          <button
            class={['mm-twist', !kids.length && 'leaf']}
            title={kids.length ? (open ? '收起这一支' : '展开这一支') : '没有子节点'}
            onClick={() => kids.length && toggleMindMapNode(topic.id, path, depth)}
          >
            {kids.length ? (open ? '▾' : '▸') : '·'}
          </button>
          <textarea
            class="mm-text"
            rows={1}
            spellcheck={false}
            value={node.text}
            onInput={(e) => {
              const el = e.target as HTMLTextAreaElement
              updateMindMapNode(topic.id, path, el.value)
              grow(el)
            }}
            onFocus={(e) => grow(e.target as HTMLTextAreaElement)}
          />
          <div class="mm-ops">
            <button title="加一个子节点" onClick={() => addChild(topic, path)}>＋子</button>
            <button title="在后面加同级节点" onClick={() => addSibling(topic, path)}>＋同</button>
            <button
              title="降一级：挂到上一个节点下面"
              disabled={index === 0}
              onClick={() => indentMindMapNode(topic.id, path)}
            >→</button>
            <button
              title="升一级：变成父节点的兄弟"
              disabled={path.length < 2}
              onClick={() => outdentMindMapNode(topic.id, path)}
            >←</button>
            <button title="上移" disabled={index === 0} onClick={() => moveMindMapNode(topic.id, path, -1)}>↑</button>
            <button title="下移" onClick={() => moveMindMapNode(topic.id, path, 1)}>↓</button>
            <button class="danger" title="删掉这个节点（连它的子节点）" onClick={() => void removeNode(topic, node, path)}>删</button>
          </div>
        </div>,
      ]
      if (kids.length && open) {
        kids.forEach((kid, i) => rows.push(...renderNode(topic, kid, [...path, i], depth + 1, kids.length)))
      }
      return rows
    }

    return () => {
      const cat = mindmap.catalog
      if (!cat) {
        return (
          <div class="empty-state">
            <div class="empty-card">
              <h2>{mindmap.loading ? '读取中…' : '读不到导图'}</h2>
              {!mindmap.loading && <>
                <p>请确认已登录服务器，再重新加载背诵内容。</p>
                <button class="primary" onClick={beginLoad}>重新加载</button>
              </>}
            </div>
          </div>
        )
      }

      const k = kw()
      const sections = mindMapVisibleSections.value
        .map((s) => ({ ...s, topics: s.topics.filter((t) => !k || hitsOf(t, k) > 0) }))
        .filter((s) => !k || s.topics.length > 0)

      const shownTopics = sections.reduce((n, s) => n + s.topics.length, 0)
      const collections = [...new Set(cat.sections.map(s => s.collection ?? ''))]
      const groups = cat.sections.filter(s => mindmap.collection === null || (s.collection ?? '') === mindmap.collection)
      const moveGroup = (id: string, delta: number) => {
        const from = groups.findIndex(s => s.id === id)
        const target = groups[from + delta]
        if (!target) return
        const a = cat.sections.indexOf(groups[from])
        const b = cat.sections.indexOf(target)
        ;[cat.sections[a], cat.sections[b]] = [target, groups[from]]
        markMindMapDirty()
      }
      const totalTopics = groups.reduce((n, s) => n + s.topics.length, 0)

      return (
        <div class="editor-body">
          {menu.render()}
          <aside class="sheetbar recite-groups" aria-label="背诵分组">
            <div class="sb-head">
              <span class="sb-title">分组</span>
              {mindmap.section !== 'all' && <button class="lib-rename" aria-label="重命名当前分组" onClick={async () => {
                const group = groups.find(g => g.id === mindmap.section)
                if (!group) return
                const name = (await askText({ title: '重命名分组', value: group.name, rows: 1 }))?.trim()
                if (!name || name === group.name || name === '全部分组') return
                group.name = name
                markMindMapDirty()
              }}>✎</button>}
              <span class="sb-count">{groups.length} 组</span>
            </div>
            <div class="sb-list">
              {[{ id: 'all', name: '全部分组', mode: '', topics: null }, ...groups].map((group, index) => (
                <button key={group.id} class={['sb-item', mindmap.section === group.id && 'active']}
                  aria-pressed={mindmap.section === group.id}
                  onClick={() => { query.value = ''; mindmap.section = group.id }}>
                  <span class="group-index">{index || '∑'}</span>
                  <span class="sb-body">
                    <span class="nm-row"><span class="nm" title={group.name}>{group.name || '未命名分组'}</span></span>
                    <small>{group.topics ? ((group.mode === 'cards' ? '问答' : group.mode === 'list' ? '列表' : '导图') + ' · ') : ''}{group.topics?.length ?? totalTopics} 主题</small>
                  </span>
                </button>
              ))}
            </div>
            <button class="sheet-add" onClick={async () => {
              const name = await askText({ title: '新建背诵分组', label: '分组名称', rows: 1 })
              if (name?.trim()) createSection('list', name.trim())
            }}>＋ 新建分组</button>
          </aside>
          <div class="editor-main">
          <div class="toolbar mm-toolbar">
            <div class="tb-row">
              <select class="select" aria-label="背诵集" value={mindmap.collection === null ? 'all' : 'set:' + mindmap.collection}
                onChange={e => {
                  const value = (e.target as HTMLSelectElement).value
                  chooseCollection(value === 'all' ? null : value.slice(4))
                }}>
                <option value="all">全部背诵集</option>
                {collections.map(name => <option key={name} value={'set:' + name}>{name || '默认背诵集'}</option>)}
              </select>
              <button class="ghost sm" onClick={() => editCollection(false)}>＋ 背诵集</button>
              {mindmap.collection !== null && <button class="ghost sm" onClick={() => editCollection(true)}>改集名</button>}
            </div>
            <div class="tb-row">
              <input
                class="search"
                spellcheck={false}
                value={query.value}
                placeholder="搜主题 / 节点文字…"
                onInput={(e) => { query.value = (e.target as HTMLInputElement).value }}
              />
              {k ? <span class="pill">{shownTopics} 个主题命中</span> : null}
              {mindmap.dirty ? <span class="pill hot">有未保存改动</span> : null}
              <div class="toolbar-actions">
                <button class="ghost sm" onClick={() => createSection('list')}>＋ 列表</button>
                <button class="ghost sm" onClick={() => createSection('graph')}>＋ 导图</button>
                <button class="ghost sm" onClick={() => createSection('cards')}>＋ 卡片</button>
                <button
                  class="ghost sm"
                  title="把展开的主题都收起来"
                  onClick={() => { mindmap.openTopics = []; mindmap.openNodes = {} }}
                >全部收起</button>
                <button class="ghost sm" onClick={() => void resetMindMap()}>重置全部</button>
                <button class="primary sm" onClick={() => void saveMindMap()}>保存全部</button>
              </div>
            </div>
          </div>

          <div class="qlist rlist">
            {sections.length === 0
              ? <div class="empty-inline">{k ? '没有命中的主题' : '这份导图还没有内容'}</div>
              : sections.map((section) => (
                <div key={section.id} class="mm-section">
                  <div class="mm-section-head">
                    <span class="bar"></span>
                    <input class="nm" aria-label="分组名称" title={section.name} placeholder="未命名分组" value={section.name}
                      onInput={e => {
                        const source = cat.sections.find(s => s.id === section.id)!
                        source.name = (e.target as HTMLInputElement).value
                        markMindMapDirty()
                      }} />
                    <select class="select" aria-label="展示模式" value={section.mode ?? 'graph'}
                      onChange={e => {
                        const source = cat.sections.find(s => s.id === section.id)!
                        source.mode = (e.target as HTMLSelectElement).value as keyof typeof modes
                        markMindMapDirty()
                      }}>
                      <option value="graph">导图</option>
                      <option value="list">列表</option>
                      <option value="cards">问答卡片</option>
                    </select>
                    <select class="select" aria-label="分组所属背诵集" value={section.collection ?? ''}
                      onChange={e => {
                        const target = (e.target as HTMLSelectElement).value
                        cat.sections.find(s => s.id === section.id)!.collection = target
                        chooseCollection(target)
                        mindmap.section = section.id
                        markMindMapDirty()
                      }}>
                      {collections.map(name => <option key={name} value={name}>{name || '默认背诵集'}</option>)}
                    </select>
                    <button class="ghost sm" disabled={groups[0]?.id === section.id} title="上移分组" onClick={() => moveGroup(section.id, -1)}>↑</button>
                    <button class="ghost sm" disabled={groups[groups.length - 1]?.id === section.id} title="下移分组" onClick={() => moveGroup(section.id, 1)}>↓</button>
                    <button class="ghost sm" onClick={() => { query.value = ''; addMindMapTopic(section.id) }}>＋ {section.mode === 'cards' ? '卡片' : '主题'}</button>
                    <button class="ghost sm" disabled={cat.sections.length <= 1} onClick={async () => {
                      if (!await askConfirm('删除分组？', '保存后将删除「' + section.name + '」及其全部主题。', '删除')) return
                      cat.sections = cat.sections.filter(s => s.id !== section.id)
                      chooseCollection(null)
                      markMindMapDirty()
                    }}>删除分组</button>
                    <span class="mt">{section.topics.length} 主题</span>
                  </div>
                  {section.topics.map((topic) => {
                    const open = mindmap.openTopics.includes(topic.id)
                    const total = topic.nodes.reduce((n, x) => n + 1 + mindMapCount(x.children ?? []), 0)
                    const hits = hitsOf(topic, k)
                    return (
                      <div key={topic.id} class={['rcard', 'mm-card', open && 'open']} data-topic={topic.id} onContextmenu={e => menu.open(e, [
                        {label:open ? '收起' : '展开主题', run:() => toggleMindMapTopic(topic.id)},
                        {label:'新增中心主题', run:() => addRoot(topic)},
                        {label:'删除主题', danger:true, run:() => removeMindMapTopic(section.id, topic.id)},
                      ])}>
                        <div class="qhead" onClick={() => toggleMindMapTopic(topic.id)}>
                          <div class="rgrow">
                            <div class="mm-title">
                              <span class="tag">{topic.label}</span>
                              <span>{topic.name}</span>
                            </div>
                            <div class="rmeta">
                              <span class="tag">{total} 条</span>
                              {topic.nodes.length > 1 ? <span class="tag">{topic.nodes.length} 个中心主题</span> : null}
                              {topic.pairs.length ? <span class="tag">{topic.pairs.length} 组配对</span> : null}
                              {hits ? <span class="tag hot">命中 {hits}</span> : null}
                            </div>
                          </div>
                          <div class="ops" onClick={(e) => e.stopPropagation()}>
                            <button title="删掉这个主题（整棵树）" onClick={() => void removeMindMapTopic(section.id, topic.id)}>删除</button>
                          </div>
                        </div>

                        {open
                          ? (
                            <div class="rbody mm-body">
                              <select class="select" aria-label="主题所属分组" value={section.id} onChange={e => {
                                const target = cat.sections.find(s => s.id === (e.target as HTMLSelectElement).value)
                                const source = cat.sections.find(s => s.id === section.id)
                                if (!target || !source || target === source) return
                                source.topics = source.topics.filter(t => t.id !== topic.id)
                                target.topics.push(topic)
                                chooseCollection(target.collection ?? '')
                                mindmap.section = target.id
                                markMindMapDirty()
                              }}>
                                {cat.sections.map(s => <option key={s.id} value={s.id}>{s.collection || '默认背诵集'} / {s.name}</option>)}
                              </select>
                              <div class="rfield two">
                                <div>
                                  <label>{section.mode === 'cards' ? '问题（下方要点为答案）' : '主题名'}</label>
                                  <input
                                    value={topic.name}
                                    spellcheck={false}
                                    onInput={(e) => renameMindMapTopic(topic.id, (e.target as HTMLInputElement).value)}
                                  />
                                </div>
                                <div>
                                  <label>书页标签</label>
                                  <input
                                    value={topic.label}
                                    spellcheck={false}
                                    onInput={(e) => renameMindMapLabel(topic.id, (e.target as HTMLInputElement).value)}
                                  />
                                </div>
                              </div>

                              <div class="mm-tree">
                                {topic.nodes.length === 0
                                  ? (
                                    <div class="empty-inline">
                                      这一页没有节点
                                      <button class="ghost sm" onClick={() => addRoot(topic)}>＋ 中心主题</button>
                                    </div>
                                  )
                                  : topic.nodes.map((node, i) => renderNode(topic, node, [i], 0, topic.nodes.length))}
                              </div>

                              {topic.nodes.length > 0
                                ? (
                                  <div class="mm-foot">
                                    <button class="ghost sm" onClick={() => addRoot(topic)}>＋ 中心主题</button>
                                    <span class="hint">缩进 = 挂到上一个节点下面；书里一层层往右的要点靠这个还原</span>
                                  </div>
                                )
                                : null}

                              {section.mode === 'list' && <div class="mm-pairs">
                                <div class="mm-pairs-head">
                                  <span>自测题</span>
                                  <button class="ghost sm" onClick={() => {
                                    topic.questions ??= []
                                    topic.questions.push({ prompt: '', answer: '' })
                                    markMindMapDirty()
                                  }}>＋ 添加题目</button>
                                </div>
                                {topic.questions?.map((q, i) => (
                                  <div class="mm-pair" key={i}>
                                    <span class="idx">{i + 1}</span>
                                    <input placeholder="题干" value={q.prompt} onInput={e => {
                                      q.prompt = (e.target as HTMLInputElement).value
                                      markMindMapDirty()
                                    }} />
                                    <span class="arrow">→</span>
                                    <input placeholder="答案" value={q.answer} onInput={e => {
                                      q.answer = (e.target as HTMLInputElement).value
                                      markMindMapDirty()
                                    }} />
                                    <button class="danger" onClick={() => {
                                      topic.questions?.splice(i, 1)
                                      markMindMapDirty()
                                    }}>删除</button>
                                  </div>
                                ))}
                              </div>}
                              <div class="mm-pairs">
                                <div class="mm-pairs-head">
                                  <span>内涵连线</span>
                                  <span class="hint">左提法 / 右内涵，App 里点「开始配对」做自测</span>
                                  <button class="ghost sm" onClick={() => addMindMapPair(topic.id)}>＋ 一组</button>
                                </div>
                                {topic.pairs.map((pair, i) => (
                                  <div class="mm-pair" key={i}>
                                    <span class="idx">{i + 1}</span>
                                    <input
                                      value={pair.left}
                                      spellcheck={false}
                                      placeholder="提法"
                                      onInput={(e) => updateMindMapPair(topic.id, i, 'left', (e.target as HTMLInputElement).value)}
                                    />
                                    <span class="arrow">↔</span>
                                    <input
                                      value={pair.right}
                                      spellcheck={false}
                                      placeholder="内涵"
                                      onInput={(e) => updateMindMapPair(topic.id, i, 'right', (e.target as HTMLInputElement).value)}
                                    />
                                    <button class="ghost sm danger" onClick={() => removeMindMapPair(topic.id, i)}>删</button>
                                  </div>
                                ))}
                              </div>
                            </div>
                          )
                          : null}
                      </div>
                    )
                  })}
                </div>
              ))}
          </div>
          </div>
        </div>
      )
    }
  },
})
