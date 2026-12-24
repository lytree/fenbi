import { useActionMenu } from '../common/action-menu'
import { computed, defineComponent, onUnmounted, ref } from 'vue'
import type { LibraryItem } from '../../types'
import type { LibraryGroup } from '../../store'
import { renderRecite } from '../../shared/render/markdown'
import {
  addLibraryItem, askConfirm, askText, markLibraryDirty, toast, library, libraryBlankCount, libraryGroups, libraryItemIssue,
  libraryIssueCount, libraryMainTag, libraryShowMore, libraryShown, librarySources,
  librarySourceTags, libraryTopicTags, libraryVisibleItems, loadLibrary, moveLibraryItemToTag,
  removeLibraryItem, resetLibrary, saveLibrary, toggleLibraryItem, ui, updateLibraryItemAnswer,
  updateLibraryItemSource, updateLibraryItemText,
} from '../../store'

/** 行内输入框跟着内容长高：大纲的正文是一句话到一段话，不该出滚动条 */
function grow(el: HTMLTextAreaElement) {
  el.style.height = 'auto'
  el.style.height = `${el.scrollHeight}px`
}

/**
 * 政治理论大纲编辑器（统一库 `recite_library.json`）。
 *
 * 这一份就是 App 政治页看到的内容：**按内容标签分段，每段一句一条**，
 * 正文用 `____` 标挖空、答案按顺序排在下面。页面上的两件事：
 *
 * - 读：搜索 / 按标签筛 / 按节筛，正文里挖空显示成编号方格（跟 App 大纲页一致）；
 * - 改：点一条展开，改正文（挖空数变了答案数组自动跟着变）、改答案、换标签、删条目。
 *
 * 1400 多条不可能一次铺满，每段先出 30 条，点「显示更多」再放一页。
 */
export default defineComponent({
  name: 'LibraryPane',
  setup() {
    const menu = useActionMenu()
    if (!library.catalog && !library.loading) void loadLibrary()

    const query = ref(library.query)
    const topics = computed(() => {
      const items = library.catalog?.items ?? []
      const counts = new Map<string, number>()
      for (const item of items) {
        for (const tag of item.tags) counts.set(tag, (counts.get(tag) ?? 0) + 1)
      }
      return [
        { id: 'all', name: '全部主题', count: items.length },
        ...libraryTopicTags.value.map(t => ({ ...t, count: counts.get(t.id) ?? 0 })),
      ]
    })
    let timer: number | undefined
    onUnmounted(() => window.clearTimeout(timer))
    const editTopic = async (id?: string) => {
      const cat = library.catalog
      if (!cat || ui.busy) return
      const topic = libraryTopicTags.value.find(t => t.id === id)
      if (id && !topic) return
      const name = (await askText({
        title: topic ? '重命名主题' : '新增主题', label: '主题名称', value: topic?.name ?? '', rows: 1,
      }))?.trim()
      if (name === undefined || name === topic?.name || cat !== library.catalog) return
      if (!name || name === '全部主题' || libraryTopicTags.value.some(t => t.name.trim() === name)) {
        toast(name ? '主题名称已存在' : '请输入主题名称', 'err')
        return
      }
      if (topic) {
        topic.name = name
      } else {
        const key = 'topic-' + Date.now().toString(36)
        cat.tags.push({ id: key, name, kind: 'topic' })
        library.tag = key
        library.source = 'all'
        window.clearTimeout(timer)
        query.value = library.query = ''
      }
      markLibraryDirty()
    }
    const onQuery = (e: Event) => {
      const v = (e.target as HTMLInputElement).value
      query.value = v
      // 搜一次要扫 1400 条的正文，按字实时过滤会掉帧
      window.clearTimeout(timer)
      timer = window.setTimeout(() => { library.query = v }, 150)
    }

    const confirmRemove = async (item: LibraryItem) => {
      const ok = await askConfirm(
        '删掉这一条？',
        `「${item.text.slice(0, 40)}${item.text.length > 40 ? '…' : ''}」\n\n保存后才真正从大纲里消失。`,
        '删掉',
      )
      if (ok) removeLibraryItem(item.id)
    }

    const Row = (item: LibraryItem, index: number) => {
      const open = library.expanded.includes(item.id)
      const issue = libraryItemIssue(item)
      const blanks = libraryBlankCount(item.text)
      const tag = libraryMainTag(item)
      return (
        <div class={['lib-item', open && 'open', issue && 'bad']} key={item.id} onContextmenu={e => menu.open(e, [
          {label:open ? '收起' : '编辑条目', run:() => toggleLibraryItem(item.id)},
          {label:'删除条目', danger:true, disabled:ui.busy, run:() => confirmRemove(item)},
        ])}>
          <div class="lib-sum" role="button" tabindex={0} aria-expanded={open}
            onKeydown={(e) => {
              if (e.key === 'Enter' || e.key === ' ') {
                e.preventDefault()
                toggleLibraryItem(item.id)
              }
            }} onClick={() => toggleLibraryItem(item.id)}>
            <span class="lib-index" title={issue ?? undefined}>{issue ? '!' : String(index + 1).padStart(2, '0')}</span>
            <span
              class="lib-text"
              // 折叠时按 App 的样子显示挖空（编号方格），点开才是可编辑的原文
              innerHTML={item.text.trim()
                ? renderRecite(item.text, item.answers, false)
                : '<i class="rcp-hint-inline">（还没写正文）</i>'}
            />
            <span class="lib-tags">
              {item.source && <span class="lib-source" title={item.source}>{item.source}</span>}
              {item.tags.filter(t => t !== tag).map((t) => {
                const name = library.catalog?.tags.find((x) => x.id === t)?.name ?? t
                return <span class="tag src">{name}</span>
              })}
            </span>
            {blanks > 0 && <span class="lib-count">{blanks} 空</span>}
          </div>

          {open
            ? (
              <div class="lib-edit">
                <div class="lib-fields">
                  <label class="rfield">
                    <span>正文</span>
                    <textarea
                      rows={2}
                      spellcheck={false}
                      value={item.text}
                      placeholder="用 ____（四个下划线）标挖空"
                      onInput={(e) => {
                        const el = e.target as HTMLTextAreaElement
                        updateLibraryItemText(item.id, el.value)
                        grow(el)
                      }}
                      onFocus={(e) => grow(e.target as HTMLTextAreaElement)}
                    />
                  </label>

                  <div class="lib-answers">
                    {item.answers.length
                      ? item.answers.map((a, i) => (
                        <label class="lib-answer">
                          <span class="ridx">{i + 1}</span>
                          <input
                            value={a}
                            placeholder="填这个空的答案"
                            onInput={(e) => updateLibraryItemAnswer(item.id, i, (e.target as HTMLInputElement).value)}
                          />
                        </label>
                      ))
                      : <div class="mini-hint">这条没有挖空，正文会整句显示（不遮答案）</div>}
                  </div>

                  <div class="lib-fields-row">
                    <label class="rfield">
                      <span>所属标签</span>
                      <select
                        value={tag}
                        onChange={(e) => moveLibraryItemToTag(item.id, (e.target as HTMLSelectElement).value)}
                      >
                        {libraryTopicTags.value.map((t) => (
                          <option value={t.id}>{t.name}</option>
                        ))}
                      </select>
                    </label>
                    <label class="rfield">
                      <span>来源（节）</span>
                      <input
                        value={item.source}
                        placeholder="如 第四节 重要文件"
                        onInput={(e) => updateLibraryItemSource(item.id, (e.target as HTMLInputElement).value)}
                      />
                    </label>
                  </div>

                  {issue ? <div class="lib-issue">{issue}</div> : null}

                  <div class="lib-actions">
                    <button class="ghost sm danger" onClick={() => void confirmRemove(item)}>删掉这条</button>
                    <span class="grow" />
                    <button class="ghost sm" onClick={() => toggleLibraryItem(item.id)}>收起</button>
                  </div>
                </div>
              </div>
            )
            : null}
        </div>
      )
    }

    const Group = (group: LibraryGroup) => {
      const shown = libraryShown(group)
      const key = group.tag?.id ?? '_none'
      const rest = group.items.length - shown.length
      return (
        <section class="lib-group" key={key}>
          <div class="lib-group-head">
            <span class="bar" />
            <span class="nm">{group.tag?.name ?? '未归类'}</span>
            <span class="mt">{group.items.length} 条</span>
            <span class="grow" />
            <button class="ghost sm" onClick={() => addLibraryItem(group.tag?.id)}>＋ 加一条</button>
          </div>
          {shown.map(Row)}
          {rest > 0
            ? (
              <button class="ghost sm lib-more" onClick={() => libraryShowMore(key)}>
                显示更多（还剩 {rest} 条）
              </button>
            )
            : null}
        </section>
      )
    }

    return () => {
      const cat = library.catalog
      const issues = libraryIssueCount()
      return (
        <div class="lib-pane">
          {menu.render()}
          <nav class="lib-topics" aria-label="政治理论主题">
            <div class="lib-topic-title">主题目录
              <button class="ghost sm" disabled={!cat || ui.busy} onClick={() => editTopic()}>＋ 新增</button>
            </div>
            {topics.value.map(topic => (
              <div class="lib-topic-row" key={topic.id} onContextmenu={e => menu.open(e, [
                {label:'重命名主题', disabled:topic.id === 'all' || ui.busy, run:() => editTopic(topic.id)},
              ])}>
                <button class="lib-topic" aria-pressed={library.tag === topic.id}
                  onClick={() => { library.tag = topic.id }}>
                  <span>{topic.name}</span><small>{topic.count}</small>
                </button>
                {topic.id !== 'all' && <button class="lib-rename" title={'重命名主题「' + topic.name + '」'}
                  aria-label={'重命名主题「' + topic.name + '」'} disabled={ui.busy}
                  onClick={() => editTopic(topic.id)}>✎</button>}
              </div>
            ))}
          </nav>
          <div class="lib-toolbar">
            <input
              class="search"
              value={query.value}
              spellcheck={false}
              placeholder="搜索正文、答案或节名"
              onInput={onQuery}
            />
            <select
              class="select lib-topic-select"
              title="按内容标签筛"
              value={library.tag}
              onChange={(e) => { library.tag = (e.target as HTMLSelectElement).value }}
            >
              {topics.value.map((t) => (
                <option key={t.id} value={t.id}>{t.name}（{t.count} 条）</option>
              ))}
            </select>
            <select
              class="select"
              title="按来源（书里的节）筛"
              value={library.source}
              onChange={(e) => { library.source = (e.target as HTMLSelectElement).value }}
            >
              <option value="all">全部来源</option>
              {librarySources.value.map((src) => (
                <option value={src}>{src}</option>
              ))}
            </select>
            <span class="filter-info">
              筛出 {libraryVisibleItems.value.length} / {(cat?.items ?? []).length} 条
              {cat?.hasEdits ? ' · 有覆盖版' : ' · 内置'}
              {library.dirty ? ' · 有未保存改动' : ''}
              {issues ? ` · ${issues} 处待改` : ''}
            </span>
            <span class="grow" />
            <div class="lib-topic-tools">
              <button class="ghost sm" disabled={!cat || ui.busy} onClick={() => editTopic()}>＋ 主题</button>
              {library.tag !== 'all' && <button class="ghost sm" disabled={ui.busy} onClick={() => editTopic(library.tag)}>改主题名</button>}
            </div>
            <button class="ghost sm" onClick={() => addLibraryItem(library.tag === 'all' ? undefined : library.tag)}>＋ 新条目</button>
            <button class="ghost sm danger" onClick={() => void resetLibrary()}>重置内置</button>
            <button
              class="primary sm"
              disabled={ui.busy || !library.dirty}
              onClick={() => void saveLibrary()}
            >
              保存
            </button>
          </div>

          {library.loading && !cat
            ? <div class="side-empty">正在读大纲…</div>
            : !cat
            ? <div class="side-empty">读不到大纲<br />确认服务端已登录（工具条「服务器」）</div>
            : libraryVisibleItems.value.length === 0
            ? <div class="side-empty">这个筛选下没有条目</div>
            : <div class="lib-groups" key={JSON.stringify([library.tag, library.source, library.query])}>{libraryGroups.value.map(Group)}</div>}
        </div>
      )
    }
  },
})
