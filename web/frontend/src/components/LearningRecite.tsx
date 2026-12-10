import { computed, defineComponent, nextTick, onMounted, onUnmounted, ref, watch } from 'vue'
import type { PropType } from 'vue'
import type {
  LibraryCatalog, LibraryItem, MindMapCatalog, MindMapNode, MindMapTopic, ReciteCard,
  ReciteCatalog, ReciteSubjectInfo, WordItem,
} from '../types'
import { api } from '../api'
import { renderRecite, renderRich } from '../markdown'
import { theme } from '../theme'
import { paginate } from '../learning-stats'
import { currentOfflineOwner, loadCatalog, saveCatalog } from '../offline-db'
import { openLearningRecite, type ReciteDomain } from '../learning-shell'
import {
  RECITE_DOMAIN_LABEL, commonCardKey, filterReciteRows, lastReciteItem, libraryItemKey,
  loadReciteProgress, reciteCounts, setReciteAction, wordKey, mindMapTopicKey,
  type ReciteFilter, type ReciteProgressData, type ReciteProgressRow,
} from '../recite-model'
import MindMapGraph from './MindMapGraph'

type PoliticsView = 'outline' | 'mindmap'

interface ReciteRow extends ReciteProgressRow {
  title: string
  subtitle: string
  text: string
  answers: string[]
  tags: string[]
  word?: WordItem
  item?: LibraryItem
  card?: ReciteCard
  topic?: MindMapTopic
}

const WORD_CATEGORY: Record<string, string> = { idiom: '成语', word: '实词', other: '其他' }

function stripMarkup(text: string): string {
  return (text || '')
    .replace(/!\[[^\]]*\]\([^)]*\)/g, ' ')
    .replace(/[#>*`|~]/g, ' ')
    .replace(/_{2,}/g, '____')
    .replace(/\s+/g, ' ')
    .trim()
}

function nodeTextCount(nodes: MindMapNode[]): number {
  return nodes.reduce((n, node) => n + 1 + nodeTextCount(node.children ?? []), 0)
}

/**
 * 背诵一级视图：词库 / 政治（大纲 + 导图）/ 常识。
 *
 * 正文、挖空和表格复用现有 markdown 渲染，导图复用只读 MindMapGraph；进度只落本机
 * localStorage，并用稳定条目 ID 隔离。服务端进度与离线包尚未提供统一端点，通过
 * `pendingSync / offlineLabel` 预留展示位，不在这里伪造已同步状态。
 */
export default defineComponent({
  name: 'LearningRecite',
  props: {
    initialDomain: { type: String as PropType<ReciteDomain>, default: 'politics' },
    initialItem: { type: String, default: '' },
    offlineLabel: { type: String, default: '' },
    pendingSync: { type: Number, default: 0 },
    onRetrySync: { type: Function as PropType<() => void>, default: undefined },
  },
  setup(props) {
    const domain = ref<ReciteDomain>(props.initialDomain)
    const politicsView = ref<PoliticsView>('outline')
    const search = ref('')
    const filter = ref<ReciteFilter>('all')
    const page = ref(1)
    const progress = ref<ReciteProgressData>(loadReciteProgress())
    const revealed = ref<Record<string, boolean>>({})
    const focusKey = ref('')
    const focusHeading = ref<HTMLElement | null>(null)
    const selectedTopicId = ref('')
    const pickedPath = ref('')

    const subjects = ref<ReciteSubjectInfo[]>([])
    const words = ref<WordItem[]>([])
    const libraryCatalog = ref<LibraryCatalog | null>(null)
    const commonCatalog = ref<ReciteCatalog | null>(null)
    const mindmapCatalog = ref<MindMapCatalog | null>(null)
    const loaded = ref<Record<ReciteDomain, boolean>>({ words: false, politics: false, common: false })
    const loading = ref(false)
    const error = ref('')
    const cacheNote = ref('')

    /**
     * 背诵正文按域缓存到 IndexedDB：在线读取成功后顺手落缓存，断网时回退到上次内容。
     * 进度标记独立存放在 localStorage，内容刷新不会清掉已背/收藏。
     */
    const cachePayload = (kind: string, payload: unknown) => {
      void saveCatalog(currentOfflineOwner(), `recite:${kind}`, [payload]).catch(() => {})
    }
    const cachedPayload = async <T,>(kind: string): Promise<T | null> => {
      try {
        const row = await loadCatalog(currentOfflineOwner(), `recite:${kind}`)
        return (row?.items?.[0] as T) ?? null
      } catch {
        return null
      }
    }

    watch(() => props.initialDomain, (value) => {
      if (value !== domain.value) {
        domain.value = value
        page.value = 1
        search.value = ''
        filter.value = 'all'
        focusKey.value = ''
        if (!loaded.value[value]) void loadDomain(value)
      }
    })

    const subjectTitle = (d: ReciteDomain) => {
      const hit = subjects.value.find((s) => (d === 'politics' && s.kind === 'library') || (d === 'common' && s.kind === 'cards'))
      return hit?.title || RECITE_DOMAIN_LABEL[d]
    }

    const wordRows = computed<ReciteRow[]>(() => words.value.map((word) => ({
      key: wordKey(word),
      domain: 'words',
      title: word.text || '（新词条）',
      subtitle: [word.pinyin, WORD_CATEGORY[word.category] ?? word.category, word.tag].filter(Boolean).join(' · '),
      text: word.text,
      answers: word.meaning ? [word.meaning] : [],
      tags: [WORD_CATEGORY[word.category] ?? word.category, word.tag].filter(Boolean),
      word,
      searchText: `${word.text} ${word.pinyin} ${word.meaning} ${word.example} ${word.tag} ${word.source}`,
    })))

    const libraryRows = computed<ReciteRow[]>(() => (libraryCatalog.value?.items ?? []).map((item) => {
      const tagNames = item.tags
        .map((tag) => libraryCatalog.value?.tags.find((t) => t.id === tag)?.name ?? tag)
        .filter(Boolean)
      return {
        key: libraryItemKey(item),
        domain: 'politics',
        title: stripMarkup(item.text).slice(0, 60) || '（未写正文）',
        subtitle: [item.source, tagNames[0]].filter(Boolean).join(' · '),
        text: item.text,
        answers: item.answers,
        tags: tagNames.slice(0, 3),
        item,
        searchText: `${item.text} ${item.answers.join(' ')} ${item.source} ${tagNames.join(' ')}`,
      }
    }))

    const commonRows = computed<ReciteRow[]>(() => (commonCatalog.value?.cards ?? []).map((card) => {
      const category = commonCatalog.value?.categories.find((c) => c.id === card.cat)
      const categoryLabel = category ? (category.group ? `${category.group} · ${category.name}` : category.name) : card.cat
      return {
        key: commonCardKey(card),
        domain: 'common',
        title: stripMarkup(card.text).slice(0, 60) || '（未写正文）',
        subtitle: [categoryLabel, card.source].filter(Boolean).join(' · '),
        text: card.text,
        answers: card.answers,
        tags: [categoryLabel, card.source].filter(Boolean),
        card,
        searchText: `${card.text} ${card.answers.join(' ')} ${card.note} ${card.source} ${categoryLabel}`,
      }
    }))

    const topicRows = computed<ReciteRow[]>(() => (mindmapCatalog.value?.sections ?? []).flatMap((section) => section.topics.map((topic) => ({
      key: mindMapTopicKey(topic),
      domain: 'politics' as const,
      title: topic.name || '（未命名主题）',
      subtitle: [section.name, topic.label, `${nodeTextCount(topic.nodes)} 条`].filter(Boolean).join(' · '),
      text: topic.nodes.map((n) => n.text).join(' '),
      answers: [] as string[],
      tags: [section.name, topic.label].filter(Boolean),
      topic,
      searchText: [topic.name, topic.label, section.name, ...topic.nodes.map((n) => n.text)].join(' '),
    }))))

    const allRows = computed<ReciteRow[]>(() => {
      if (domain.value === 'words') return wordRows.value
      if (domain.value === 'common') return commonRows.value
      return politicsView.value === 'mindmap' ? topicRows.value : libraryRows.value
    })
    const filteredRows = computed(() => filterReciteRows(allRows.value, {
      query: search.value,
      filter: filter.value,
    }, progress.value))
    const pageSize = computed(() => domain.value === 'words' ? 40 : 30)
    const paged = computed(() => paginate(filteredRows.value, page.value, pageSize.value))
    const counts = computed(() => reciteCounts(allRows.value, progress.value))
    const continueRows = computed(() => domain.value === 'politics'
      ? [...libraryRows.value, ...topicRows.value]
      : allRows.value)
    const continueRow = computed(() => lastReciteItem(continueRows.value, domain.value, progress.value))
    const focusRow = computed(() => allRows.value.find((row) => !row.topic && row.key === focusKey.value) ?? null)
    const isMindmap = computed(() => domain.value === 'politics' && politicsView.value === 'mindmap')
    const selectedTopic = computed<MindMapTopic | null>(() => {
      const id = selectedTopicId.value
      const fromAll = topicRows.value.find((row) => row.topic?.id === id)?.topic
      return fromAll ?? filteredRows.value.find((row) => row.topic)?.topic
        ?? topicRows.value[0]?.topic ?? null
    })

    watch([search, filter, domain, politicsView], () => { page.value = 1 })
    watch(() => props.initialItem, (value) => {
      if (!value) return
      const target = allRows.value.find((row) => row.key === value)
      if (!target) return
      if (target.topic) {
        politicsView.value = 'mindmap'
        selectedTopicId.value = target.topic.id
      } else {
        focusKey.value = value
      }
    })

    const readOf = (key: string) => progress.value.items[key]?.read === true
    const favoriteOf = (key: string) => progress.value.items[key]?.favorite === true
    const revealedOf = (key: string) => revealed.value[key] === true

    const act = (row: ReciteRow, action: 'read' | 'unread' | 'favorite' | 'unfavorite') => {
      progress.value = setReciteAction({ key: row.key, domain: row.domain, action })
    }

    const toggleRead = (row: ReciteRow) => {
      act(row, readOf(row.key) ? 'unread' : 'read')
    }

    const toggleFavorite = (row: ReciteRow) => {
      act(row, favoriteOf(row.key) ? 'unfavorite' : 'favorite')
    }

    const toggleReveal = (key: string) => {
      revealed.value = { ...revealed.value, [key]: !revealedOf(key) }
    }

    const openFocus = (row: ReciteRow) => {
      if (row.topic) {
        selectedTopicId.value = row.topic.id
        pickedPath.value = ''
        progress.value = setReciteAction({ key: row.key, domain: 'politics', action: 'visit' })
        openLearningRecite('politics', row.key, true)
        return
      }
      focusKey.value = row.key
      revealed.value = { ...revealed.value, [row.key]: false }
      progress.value = setReciteAction({ key: row.key, domain: row.domain, action: 'visit' })
      openLearningRecite(row.domain, row.key, true)
      void nextTick(() => focusHeading.value?.focus())
    }

    const closeFocus = () => {
      focusKey.value = ''
      openLearningRecite(domain.value, '', true)
    }

    const stepFocus = (delta: number) => {
      if (!focusRow.value) return
      const list = filteredRows.value
      if (!list.length) return
      const index = list.findIndex((row) => row.key === focusKey.value)
      const next = list[index < 0 ? 0 : (index + delta + list.length) % list.length]
      if (next) openFocus(next)
    }

    const resume = () => {
      if (continueRow.value) {
        if (continueRow.value.topic) {
          politicsView.value = 'mindmap'
          selectedTopicId.value = continueRow.value.topic.id
          openLearningRecite('politics', continueRow.value.key, true)
        } else {
          openFocus(continueRow.value)
        }
      }
    }

    const switchDomain = (next: ReciteDomain) => {
      if (domain.value === next) return
      domain.value = next
      page.value = 1
      search.value = ''
      filter.value = 'all'
      focusKey.value = ''
      selectedTopicId.value = ''
      openLearningRecite(next, '')
      if (!loaded.value[next]) void loadDomain(next)
    }

    const loadSubjects = async () => {
      try {
        const result = await api.reciteSubjects()
        subjects.value = result.subjects ?? []
        cachePayload('subjects', result)
      } catch {
        // 断网时退回上次目录；正文接口会给出更具体的错误。
        const cached = await cachedPayload<{ subjects?: ReciteSubjectInfo[] }>('subjects')
        if (cached?.subjects) subjects.value = cached.subjects
      }
    }

    const loadDomain = async (target: ReciteDomain, force = false) => {
      if (loaded.value[target] && !force) return
      loading.value = true
      error.value = ''
      cacheNote.value = ''
      let usedCache = false
      try {
        if (target === 'words') {
          try {
            const result = await api.words({})
            words.value = result.words ?? []
            cachePayload('words', result)
          } catch (e) {
            const cached = await cachedPayload<{ words?: WordItem[] }>('words')
            if (!cached) throw e
            words.value = cached.words ?? []
            usedCache = true
          }
        } else if (target === 'politics') {
          try {
            const [library, mindmap] = await Promise.all([api.library(), api.mindmap()])
            libraryCatalog.value = library
            mindmapCatalog.value = mindmap
            cachePayload('library', library)
            cachePayload('mindmap', mindmap)
          } catch (e) {
            const [library, mindmap] = await Promise.all([
              cachedPayload<LibraryCatalog>('library'),
              cachedPayload<MindMapCatalog>('mindmap'),
            ])
            if (!library || !mindmap) throw e
            libraryCatalog.value = library
            mindmapCatalog.value = mindmap
            usedCache = true
          }
          if (!selectedTopicId.value) selectedTopicId.value = mindmapCatalog.value?.sections[0]?.topics[0]?.id ?? ''
        } else {
          try {
            const catalog = await api.reciteCatalog('common')
            commonCatalog.value = catalog
            cachePayload('common', catalog)
          } catch (e) {
            const cached = await cachedPayload<ReciteCatalog>('common')
            if (!cached) throw e
            commonCatalog.value = cached
            usedCache = true
          }
        }
        loaded.value = { ...loaded.value, [target]: true }
        if (usedCache) {
          cacheNote.value = '当前网络不可用，正在显示本机缓存的背诵内容；联网后会重新读取最新版本，已背与收藏不会丢失。'
        }
        if (props.initialItem && props.initialDomain === target) {
          const initial = allRows.value.find((row) => row.key === props.initialItem)
          if (initial?.topic) {
            politicsView.value = 'mindmap'
            selectedTopicId.value = initial.topic.id
          } else if (initial) {
            focusKey.value = props.initialItem
          }
        }
      } catch (e) {
        error.value = e instanceof Error ? e.message : '读取背诵内容失败'
      } finally {
        loading.value = false
      }
    }

    const onKey = (e: KeyboardEvent) => {
      if (!focusKey.value) return
      const target = e.target as HTMLElement
      if (['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName) || target.isContentEditable) return
      if (e.key === 'Escape') { e.preventDefault(); closeFocus() }
      if (e.key === 'ArrowLeft') { e.preventDefault(); stepFocus(-1) }
      if (e.key === 'ArrowRight') { e.preventDefault(); stepFocus(1) }
    }

    onMounted(async () => {
      progress.value = loadReciteProgress()
      window.addEventListener('keydown', onKey)
      await loadSubjects()
      await loadDomain(domain.value)
    })
    onUnmounted(() => window.removeEventListener('keydown', onKey))

    const answerCount = (row: ReciteRow) => (row.text.match(/_{2,}/g) ?? []).length

    const TagList = ({ row }: { row: ReciteRow }) => (
      <span class="lrc-tags">
        {row.tags.slice(0, 3).map((tag) => <span class="tag">{tag}</span>)}
        {row.text.includes('____') ? <span class="tag src">{answerCount(row)} 空</span> : null}
      </span>
    )

    const ListCard = ({ row }: { row: ReciteRow }) => (
      <article class={['lrc-card', readOf(row.key) && 'is-read']}>
        <button class="lrc-card-main" onClick={() => openFocus(row)}
          aria-label={`${readOf(row.key) ? '已背' : '未背'}，${row.title}`}>
          <span class="lrc-card-title">{row.title}</span>
          {row.subtitle ? <small>{row.subtitle}</small> : null}
          <TagList row={row} />
        </button>
        <div class="lrc-card-actions">
          {row.topic
            ? <button class="ghost sm" onClick={() => { selectedTopicId.value = row.topic!.id }}>看导图</button>
            : <button class={['ghost', 'sm', readOf(row.key) && 'on']} aria-pressed={readOf(row.key)}
              onClick={() => toggleRead(row)}>{readOf(row.key) ? '已背' : '标记已背'}</button>}
          <button class={['ghost', 'sm', favoriteOf(row.key) && 'on']} aria-pressed={favoriteOf(row.key)}
            onClick={() => toggleFavorite(row)}>{favoriteOf(row.key) ? '已收藏' : '收藏'}</button>
        </div>
      </article>
    )

    const FocusPanel = ({ row }: { row: ReciteRow }) => {
      const revealedValue = revealedOf(row.key)
      return (
        <section class="lrc-focus" aria-label="聚焦背诵">
          <header class="lrc-focus-head">
            <div>
              <span class="lrc-kicker">{RECITE_DOMAIN_LABEL[row.domain]} · {filter.value === 'all' ? '聚焦' : '筛选结果'}</span>
              <h2 ref={focusHeading} tabindex={-1}>{row.title}</h2>
              <small>{row.subtitle}</small>
            </div>
            <button class="ghost sm" onClick={closeFocus}>退出聚焦</button>
          </header>

          <div class="lrc-focus-body">
            {row.word ? (
              <div class="lrc-word">
                <b>{row.word.text}</b>
                {row.word.pinyin ? <span>{row.word.pinyin}</span> : null}
                {revealedValue ? (
                  row.word.meaning
                    ? <div class="lrc-rich" innerHTML={renderRich(row.word.meaning, 'lrc-p')} />
                    : <p class="lrc-hint">这条还没有释义</p>
                ) : <p class="lrc-hint">先回想释义，再点“显示答案”核对。</p>}
                {revealedValue && row.word.example ? <p class="lrc-example">例句：{row.word.example}</p> : null}
              </div>
            ) : (
              <div class={['lrc-card-body', revealedValue && 'is-revealed']}
                innerHTML={renderRecite(row.text, row.answers, revealedValue)} />
            )}

            {revealedValue && !row.word && row.answers.length ? (
              <ol class="lrc-answers">
                {row.answers.map((answer, index) => (
                  <li><span>{index + 1}</span>{answer || '（未填）'}</li>
                ))}
              </ol>
            ) : null}
            {revealedValue && row.card?.note ? <p class="lrc-note">{row.card.note}</p> : null}
            {row.card?.source ? <p class="lrc-source">来源：{row.card.source}</p> : null}
          </div>

          <nav class="lrc-focus-nav" aria-label="聚焦背诵操作">
            <button class="ghost" onClick={() => stepFocus(-1)}>‹ 上一条</button>
            {row.word || answerCount(row)
              ? <button class="primary" onClick={() => toggleReveal(row.key)}>
                {revealedValue ? '隐藏答案' : '显示答案'}
              </button>
              : null}
            <button class={['ghost', readOf(row.key) && 'on']} aria-pressed={readOf(row.key)}
              onClick={() => toggleRead(row)}>{readOf(row.key) ? '已背' : '标记已背'}</button>
            <button class={['ghost', favoriteOf(row.key) && 'on']} aria-pressed={favoriteOf(row.key)}
              onClick={() => toggleFavorite(row)}>{favoriteOf(row.key) ? '已收藏' : '收藏'}</button>
            <button class="ghost" onClick={() => stepFocus(1)}>下一条 ›</button>
          </nav>
        </section>
      )
    }

    return () => {
      const row = focusRow.value
      const topic = selectedTopic.value
      return (
        <div class="learning-recite">
          <header class="lrc-head">
            <div>
              <h1>背诵</h1>
              <p aria-live="polite">
                {subjectTitle(domain.value)} · 已背 {counts.value.read} / {counts.value.total} · 收藏 {counts.value.favorite}
              </p>
            </div>
            <div class="lrc-sync">
              {props.offlineLabel ? <span class="ls-offline">{props.offlineLabel}</span> : null}
              {props.pendingSync > 0
                ? <button class="ghost sm" onClick={() => props.onRetrySync?.()}>待同步 {props.pendingSync}</button>
                : null}
              {continueRow.value
                ? <button class="ghost sm" onClick={resume}>继续学习：{continueRow.value.title}</button>
                : null}
            </div>
          </header>
          {cacheNote.value ? <p class="lrc-offline-note" role="status">{cacheNote.value}</p> : null}

          <div class="lrc-domains" role="tablist" aria-label="背诵内容">
            {(['words', 'politics', 'common'] as ReciteDomain[]).map((key) => (
              <button key={key} role="tab" aria-selected={domain.value === key}
                class={domain.value === key ? 'on' : ''} onClick={() => switchDomain(key)}>
                {RECITE_DOMAIN_LABEL[key]}
                {key === 'words' && loaded.value.words ? ` ${words.value.length}` : ''}
              </button>
            ))}
          </div>

          {domain.value === 'politics' ? (
            <div class="lrc-subtabs" role="tablist" aria-label="政治内容视图">
              <button role="tab" aria-selected={politicsView.value === 'outline'}
                class={politicsView.value === 'outline' ? 'on' : ''}
                onClick={() => { politicsView.value = 'outline'; page.value = 1 }}>大纲</button>
              <button role="tab" aria-selected={politicsView.value === 'mindmap'}
                class={politicsView.value === 'mindmap' ? 'on' : ''}
                onClick={() => { politicsView.value = 'mindmap'; page.value = 1 }}>导图</button>
            </div>
          ) : null}

          <div class="lrc-toolbar">
            <input type="search" value={search.value} placeholder="搜索正文、答案或标签" aria-label="搜索背诵内容"
              onInput={(e) => { search.value = (e.target as HTMLInputElement).value }} />
            <select value={filter.value} aria-label="按学习状态筛选"
              onChange={(e) => { filter.value = (e.target as HTMLSelectElement).value as ReciteFilter }}>
              <option value="all">全部</option>
              <option value="unread">只看未背</option>
              <option value="read">只看已背</option>
              <option value="favorite">只看收藏</option>
            </select>
            <span class="lrc-count" aria-live="polite">{filteredRows.value.length} / {counts.value.total} 条</span>
          </div>

          {error.value ? (
            <div class="learning-empty" role="alert">{error.value}
              <button class="primary" onClick={() => void loadDomain(domain.value, true)}>重试</button>
            </div>
          ) : null}
          {loading.value && !allRows.value.length ? <div class="learning-loading" role="status">正在读取背诵内容…</div> : null}

          {row ? <FocusPanel row={row} /> : null}

          {!row && isMindmap.value ? (
            <div class="lrc-mindmap">
              <div class="lrc-topic-list">
                {filteredRows.value.length ? filteredRows.value.map((topicRow) => (
                  <div class={['lrc-topic', selectedTopic.value?.id === topicRow.topic?.id && 'on']} key={topicRow.key}>
                    <button class="lrc-topic-main" onClick={() => openFocus(topicRow)}>
                      <b>{topicRow.title}</b><small>{topicRow.subtitle}</small>
                    </button>
                    <button class={['ghost', 'sm', readOf(topicRow.key) && 'on']} aria-pressed={readOf(topicRow.key)}
                      onClick={() => toggleRead(topicRow)}>{readOf(topicRow.key) ? '已背' : '标记已背'}</button>
                  </div>
                )) : <p class="ls-empty-inline">没有命中的导图主题。</p>}
              </div>
              <div class="lrc-topic-detail">
                {topic ? (
                  <>
                    <header>
                      <span class="tag">{topic.label}</span>
                      <h2>{topic.name}</h2>
                      <small>{nodeTextCount(topic.nodes)} 条要点</small>
                    </header>
                    <div class="lrc-graph">
                      <MindMapGraph key={topic.id} topic={topic} mode={theme.mode}
                        onPick={(path: number[]) => { pickedPath.value = path.join('.') }} />
                    </div>
                    <ol class="lrc-outline">
                      {topic.nodes.map((node, index) => (
                        <li key={`${index}:${node.text}`} data-path={String(index)}
                          class={pickedPath.value === String(index) ? 'is-picked' : ''}>
                          {node.text}
                        </li>
                      ))}
                    </ol>
                    <div class="lrc-focus-nav">
                      <button class={['ghost', readOf(mindMapTopicKey(topic)) && 'on']}
                        aria-pressed={readOf(mindMapTopicKey(topic))}
                        onClick={() => toggleRead({ ...topicRowOf(topic), key: mindMapTopicKey(topic), domain: 'politics' })}>
                        {readOf(mindMapTopicKey(topic)) ? '已背' : '标记已背'}
                      </button>
                      <button class={['ghost', favoriteOf(mindMapTopicKey(topic)) && 'on']}
                        aria-pressed={favoriteOf(mindMapTopicKey(topic))}
                        onClick={() => toggleFavorite({ ...topicRowOf(topic), key: mindMapTopicKey(topic), domain: 'politics' })}>
                        {favoriteOf(mindMapTopicKey(topic)) ? '已收藏' : '收藏'}
                      </button>
                    </div>
                  </>
                ) : <p class="ls-empty-inline">这份导图还没有主题。</p>}
              </div>
            </div>
          ) : null}

          {!row && !isMindmap.value ? (
            <>
              {!loading.value && !error.value && !filteredRows.value.length ? (
                <div class="learning-empty">
                  {search.value || filter.value !== 'all'
                    ? '当前搜索 / 筛选下没有条目，试试清除条件。'
                    : `还没有可学习的${RECITE_DOMAIN_LABEL[domain.value]}内容。`}
                </div>
              ) : null}
              <div class="lrc-list">
                {paged.value.items.map((item) => <ListCard key={item.key} row={item} />)}
              </div>
              {paged.value.pageCount > 1 ? (
                <nav class="ls-pager" aria-label="背诵分页">
                  <button class="ghost sm" disabled={paged.value.page <= 1}
                    onClick={() => { page.value = Math.max(1, paged.value.page - 1) }}>‹ 上一页</button>
                  <span aria-live="polite">第 {paged.value.page} / {paged.value.pageCount} 页 · 共 {paged.value.total} 条</span>
                  <button class="ghost sm" disabled={paged.value.page >= paged.value.pageCount}
                    onClick={() => { page.value = Math.min(paged.value.pageCount, paged.value.page + 1) }}>下一页 ›</button>
                </nav>
              ) : null}
            </>
          ) : null}
        </div>
      )

      function topicRowOf(value: MindMapTopic): ReciteRow {
        return topicRows.value.find((entry) => entry.topic?.id === value.id)
          ?? {
            key: mindMapTopicKey(value), domain: 'politics', title: value.name, subtitle: '',
            text: '', answers: [], tags: [], topic: value, searchText: value.name,
          }
      }
    }
  },
})
