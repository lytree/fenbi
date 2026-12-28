import {webState} from '../../shared/api/web-state'
import { useActionMenu } from '../common/action-menu'
import { computed, defineComponent, nextTick, onMounted, shallowRef, ref, watch } from 'vue'
import type { PropType } from 'vue'
import type {
  LibraryCatalog, LibraryItem, MindMapCatalog, MindMapNode, MindMapTopic, ReciteCard,
  ReciteCatalog, ReciteSubjectInfo, WordItem,
} from '../../types'
import { api } from '../../shared/api/api'
import { renderRecite } from '../../shared/render/markdown'
import { theme } from '../../shared/ui/theme'
import { paginate } from '../../features/learning/learning-stats'
import { currentOfflineOwner, loadCatalog, saveCatalog } from '../../features/learning/offline-db'
import { openLearningRecite, openTrainingList, openLearningContrast, type ReciteDomain } from '../../features/learning/learning-shell'
import { trainingTitles } from '../exam/TrainingList'
import {
  RECITE_DOMAIN_LABEL, commonCardKey, filterReciteRows, lastReciteItem, libraryItemKey,
  loadReciteProgress, reciteCounts, setReciteAction, wordKey, mindMapTopicKey,
  type ReciteFilter, type ReciteProgressData, type ReciteProgressRow,
} from '../../features/workspace/recite-model'
import ReciteDrill from '../workspace/ReciteDrill'
import WorkspacePage from '../workspace/WorkspacePage'
import { useWorkspaces } from '../../features/workspace/workspaces'
import MindMapGraph from '../workspace/MindMapGraph'

type PoliticsView = 'outline' | 'mindmap'

export interface ReciteRow extends ReciteProgressRow {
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

function outlineNodes(nodes: MindMapNode[], prefix = ''): { path: string; text: string; depth: number }[] {
  return nodes.flatMap((node, i) => {
    const path = prefix + i
    return [{ path, text: node.text, depth: path.split('.').length - 1 }, ...outlineNodes(node.children ?? [], path + '.')]
  })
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
    directoryOnly:Boolean,
    contrastAvailable:Boolean,
      embeddedNavigation:Boolean,
    initialItem: { type: String, default: '' },
    offlineLabel: { type: String, default: '' },
    pendingSync: { type: Number, default: 0 },
    onRetrySync: { type: Function as PropType<() => void>, default: undefined },
  },
  setup(props) {
    const menu = useActionMenu()
    function rowMenu(e: MouseEvent, row: ReciteRow) {
      menu.open(e, [
        {label:'背诵', run:() => openFocus(row)},
        {label:favoriteOf(row.key) ? '取消收藏' : '收藏', run:() => toggleFavorite(row)},
        {label:readOf(row.key) ? '取消已背' : '标记已背', run:() => toggleRead(row)},
      ])
    }
    const workspaces = useWorkspaces()
    const directoryLoading=ref(true)
    async function refreshDirectory(){directoryLoading.value=true;try{await workspaces.refresh()}finally{directoryLoading.value=false}}
    const domain = ref<ReciteDomain>(props.initialDomain)
    const politicsView = ref<PoliticsView>('outline')
    const search = ref('')
    const filter = ref<ReciteFilter>('all')
    const page = ref(1)
    const progress = ref<ReciteProgressData>(loadReciteProgress())
    const revealed = ref<Record<string, boolean>>({})
    const focusKey = ref('')
    const scope = shallowRef<ReciteRow[]>([])
    const category = ref('')
    const tags = ref<string[]>([])
    const initial = ref('')
    const blind = ref(false)
    const expanded = ref<string[]>([])
    const size = ref(18)
    try {
      const prefs = JSON.parse(webState.getItem('recite.display') || '{}')
      if (Array.isArray(prefs.expanded)) expanded.value = prefs.expanded
      if ([16, 18, 20, 24].includes(prefs.size)) size.value = prefs.size
    } catch { /* 使用默认显示设置 */ }
    watch([expanded, size], () => {
      try {
        webState.setItem('recite.display', JSON.stringify({ expanded: expanded.value, size: size.value }))
      } catch { /* 本次会话仍可调整 */ }
    })
    const collectionFilter = ref('all')
    const cardRevealed = ref(false)
    const sectionId = ref('')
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
    const owner = currentOfflineOwner()
    const cachePayload = (kind: string, payload: unknown) => {
      return saveCatalog(owner, `recite:${kind}`, [payload]).catch(() => {
        cacheNote.value = '本机保存失败，请检查浏览器存储空间。'
      })
    }
    const cachedPayload = async <T,>(kind: string): Promise<T | null> => {
      try {
        const row = await loadCatalog(owner, `recite:${kind}`)
        return (row?.items?.[0] as T) ?? null
      } catch {
        return null
      }
    }

    watch(() => props.initialDomain, (value) => {
      if (value !== domain.value) {
        domain.value = value
        category.value = initial.value = ''
        tags.value = []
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
      const answers = item.answers ?? []
      const tagNames = item.tags
        .map((tag) => libraryCatalog.value?.tags.find((t) => t.id === tag)?.name ?? tag)
        .filter(Boolean)
      return {
        key: libraryItemKey(item),
        domain: 'politics',
        title: stripMarkup(item.text).slice(0, 60) || '（未写正文）',
        subtitle: [item.source, tagNames[0]].filter(Boolean).join(' · '),
        text: item.text,
        answers,
        tags: tagNames.slice(0, 3),
        item,
        searchText: `${item.text} ${answers.join(' ')} ${item.source} ${tagNames.join(' ')}`,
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

    const visibleGroups = computed(() => (mindmapCatalog.value?.sections ?? []).filter(s =>
      collectionFilter.value === 'all' || collectionFilter.value === 'set:' + (s.collection ?? '')))
    const topicRows = computed<ReciteRow[]>(() => (mindmapCatalog.value?.sections ?? []).flatMap((section) => section.topics.map((topic) => {
      const nodes = outlineNodes(topic.nodes)
      const text = nodes.map(node => node.text).join(' ')
      return {
        key: mindMapTopicKey(topic),
        domain: 'politics' as const,
        title: topic.name || '（未命名主题）',
        subtitle: [section.collection, section.name, topic.label, `${nodes.length} 条`].filter(Boolean).join(' · '),
        text,
        answers: [] as string[],
        tags: [section.name, topic.label].filter(Boolean),
        topic,
        searchText: [topic.name, topic.label, section.collection, section.name, text].join(' '),
      }
    })))

    const allRows = computed<ReciteRow[]>(() => {
      if (domain.value === 'words') return wordRows.value
      if (domain.value === 'common') return commonRows.value
      return politicsView.value === 'mindmap' ? topicRows.value : libraryRows.value
    })
    const categories = computed(() => commonCatalog.value?.categories ?? [])
    const wordOptions = computed(() => {
      const matching = words.value.filter(w => !category.value || category.value === w.category)
      return [...new Set(matching.map(w => w.tag))].sort()
    })
    const candidates = computed(() => {
      if (domain.value === 'words') return wordRows.value.filter(({ word }) => word
        && (!category.value || word.category === category.value)
        && (!tags.value.length || tags.value.includes(word.tag)))
      if (domain.value === 'common' && category.value) {
        const ids = new Set(categories.value.filter(c => category.value === 'group:' + c.group
          || category.value === 'cat:' + c.id).map(c => c.id))
        return commonRows.value.filter(r => ids.has(r.card!.cat))
      }
      if (domain.value === 'politics' && politicsView.value === 'mindmap') {
        const topics = new Set(visibleGroups.value.filter(s => !sectionId.value || sectionId.value === s.id)
          .flatMap(s => s.topics))
        return topicRows.value.filter(row => row.topic && topics.has(row.topic))
      }
      return allRows.value
    })
    const matches = computed(() => filterReciteRows(candidates.value, {
      query: search.value,
      filter: filter.value,
    }, progress.value))
    const letters = computed(() => [...new Set(matches.value.map(r => r.word?.initial || '#'))].sort())
    const filteredRows = computed(() => domain.value === 'words' && initial.value
      ? matches.value.filter(r => (r.word?.initial || '#') === initial.value) : matches.value)
    const branches = computed(() => {
      const groups = new Map((libraryCatalog.value?.tags ?? []).filter(t => t.kind === 'topic')
        .map(t => [t.id, { id: t.id, name: t.name, rows: [] as ReciteRow[], done: 0 }]))
      groups.set('', { id: '', name: '未分类', rows: [], done: 0 })
      for (const row of filteredRows.value) {
        const group = groups.get(row.item?.tags.find(id => groups.has(id)) || '')!
        group.rows.push(row)
        if (readOf(row.key)) group.done++
      }
      return [...groups.values()].filter(g => g.rows.length)
    })
    const pageSize = computed(() => domain.value === 'words' ? 40 : 30)
    const paged = computed(() => paginate(filteredRows.value, page.value, pageSize.value))
    const counts = computed(() => reciteCounts(allRows.value, progress.value))
    const continueRows = computed(() => domain.value === 'politics'
      ? [...libraryRows.value, ...topicRows.value]
      : allRows.value)
    const continueRow = computed(() => lastReciteItem(
      search.value || filter.value !== 'all' || category.value || tags.value.length || initial.value
        ? filteredRows.value : continueRows.value, domain.value, progress.value,
    ))
    const isMindmap = computed(() => domain.value === 'politics' && politicsView.value === 'mindmap')
    const selectedTopic = computed<MindMapTopic | null>(() => {
      const id = selectedTopicId.value
      if (!isMindmap.value) return null
      return filteredRows.value.find(row => row.topic?.id === id)?.topic ?? filteredRows.value[0]?.topic ?? null
    })

    watch(selectedTopic, () => { cardRevealed.value = false })
    watch([search, filter, domain, politicsView, category, tags], () => { page.value = 1; initial.value = '' })
    watch(initial, () => { page.value = 1 })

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

    const visit = (row: ReciteRow) => {
      progress.value = setReciteAction({ key: row.key, domain: row.domain, action: 'visit' })
      openLearningRecite(row.domain, row.key, true)
    }
    const openFocus = (row: ReciteRow) => {
      if (row.topic) {
        politicsView.value = 'mindmap'
        selectedTopicId.value = row.topic.id
        pickedPath.value = ''
        visit(row)
        return
      }
      if (row.item) politicsView.value = 'outline'
      const list = filteredRows.value.some(r => r.key === row.key) ? filteredRows.value : allRows.value
      const anchor = row.item
      scope.value = !anchor ? list : list.filter(({ item }) => {
        if (!item || item.kind !== anchor.kind) return false
        if (anchor.kind === 'line' && anchor.context?.topic) return item.context?.topic === anchor.context.topic
        return anchor.source ? item.source === anchor.source : item.id === anchor.id
      })
      focusKey.value = row.key
    }
    const closeFocus = () => {
      const anchor = focusKey.value
      focusKey.value = ''
      openLearningRecite(domain.value, '', true)
      void nextTick(() => {
        const cards = document.querySelectorAll<HTMLElement>('.learning-recite [data-recitation]')
        Array.from(cards).find(card => card.dataset.recitation === anchor)?.scrollIntoView?.({ block: 'center' })
      })
    }
    const restoreItem = (key: string) => {
      if (!key) { focusKey.value = ''; return }
      if (focusKey.value && scope.value.some(row => row.key === key)) return
      const target = continueRows.value.find(row => row.key === key)
      if (target?.topic) {
        politicsView.value = 'mindmap'
        selectedTopicId.value = target.topic.id
      } else if (target) openFocus(target)
    }
    watch(() => props.initialItem, restoreItem)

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
          restoreItem(props.initialItem)
        }
      } catch (e) {
        error.value = e instanceof Error ? e.message : '读取背诵内容失败'
      } finally {
        loading.value = false
      }
    }

    onMounted(async () => {
      if (props.directoryOnly || props.initialDomain !== 'words') await refreshDirectory()
      if (workspaces.data.value || props.directoryOnly) return
      progress.value = loadReciteProgress()
      const [, bundle] = await Promise.all([loadSubjects(), api.reciteOffline()?.catch(() => null)])
      if (bundle && Array.isArray(bundle.library?.items) && Array.isArray(bundle.mindmap?.sections)
        && Array.isArray(bundle.common?.cards) && Array.isArray(bundle.words?.words)) {
        libraryCatalog.value = bundle.library
        mindmapCatalog.value = bundle.mindmap
        commonCatalog.value = bundle.common
        words.value = bundle.words.words
        loaded.value = { politics: true, common: true, words: true }
        selectedTopicId.value ||= bundle.mindmap.sections[0]?.topics[0]?.id ?? ''
        if (props.initialItem) restoreItem(props.initialItem)
        await Promise.all(Object.entries(bundle).map(([key, value]) => cachePayload(key, value)))
        return
      }
      await loadDomain(domain.value)
    })

    const answerCount = (row: ReciteRow) => (row.text.match(/_{2,}/g) ?? []).length

    const TagList = ({ row }: { row: ReciteRow }) => (
      <span class="lrc-tags">
        {row.tags.slice(0, 3).map((tag) => <span class="tag">{tag}</span>)}
        {row.text.includes('____') ? <span class="tag src">{answerCount(row)} 空</span> : null}
      </span>
    )

    const ListCard = ({ row }: { row: ReciteRow }) => (
      <article onContextmenu={e => rowMenu(e,row)} data-recitation={row.key} class={['lrc-card', readOf(row.key) && 'is-read']}>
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

    const FontSize = () => (
      <select aria-label="背诵字号" value={size.value}
        onChange={e => { size.value = Number((e.target as HTMLSelectElement).value) }}>
        {[16, 18, 20, 24].map(n => <option value={n}>字号 {n}</option>)}
      </select>
    )

    const Outline = () => {
      const auto = !!search.value.trim() || filter.value !== 'all'
      const allOpen = branches.value.every(g => expanded.value.includes(g.id))
      return (
        <div class="lrc-branches">
          <div class="lrc-toolbar">
            {!auto && <button class="ghost sm" onClick={() => {
              expanded.value = allOpen ? [] : branches.value.map(g => g.id)
            }}>{allOpen ? '全部收起' : '全部展开'}</button>}
            <button class="ghost sm" aria-pressed={blind.value} onClick={() => {
              blind.value = !blind.value
              revealed.value = {}
            }}>{blind.value ? '显示全部答案' : '遮答预览'}</button>
            <span class="lrc-count">点击正文{blind.value ? '揭答' : '开始背诵'}，单独标记进度</span>
          </div>
          {branches.value.map(g => {
            const open = auto || expanded.value.includes(g.id)
            return (
              <section key={g.id} class="lrc-branch">
                <button class="lrc-branch-head" aria-expanded={open} disabled={auto}
                  onClick={() => {
                    expanded.value = open ? expanded.value.filter(id => id !== g.id) : [...expanded.value, g.id]
                  }}>
                  <span>{open ? '▾' : '▸'}　{g.name}</span>
                  <progress value={g.done} max={g.rows.length} />
                  <small>{g.done} / {g.rows.length}</small>
                </button>
                {open && g.rows.map((r, i) => (
                  <div key={r.key}>
                    {r.item?.source && r.item.source !== g.rows[i - 1]?.item?.source &&
                      <h3>{r.item.context?.name || r.item.source}</h3>}
                    <article onContextmenu={e => rowMenu(e,r)} data-recitation={r.key} class={['lrc-card', readOf(r.key) && 'is-read']}>
                      <button class="lrc-card-main" style={{ paddingLeft: Math.min(6, r.item?.context?.depth || 0) + 'em' }}
                        onClick={() => blind.value && r.answers.length ? toggleReveal(r.key) : openFocus(r)}
                        innerHTML={renderRecite(r.text, r.answers, !blind.value || revealedOf(r.key))} />
                      <div class="lrc-card-actions">
                        <button class="ghost sm" onClick={() => openFocus(r)}>背诵</button>
                        <button class="ghost sm" aria-pressed={favoriteOf(r.key)} onClick={() => toggleFavorite(r)}>{favoriteOf(r.key) ? '已收藏' : '收藏'}</button>
                        <button class="ghost sm" aria-pressed={readOf(r.key)} onClick={() => toggleRead(r)}>{readOf(r.key) ? '已背' : '标记已背'}</button>
                      </div>
                    </article>
                  </div>
                ))}
              </section>
            )
          })}
        </div>
      )
    }

    const Filters = () => (
      <>
        {domain.value === 'common' && (
          <select aria-label="常识目录" value={category.value}
            onChange={e => { category.value = (e.target as HTMLSelectElement).value }}>
            <option value="">全部常识</option>
            {[...new Set(categories.value.map(c => c.group))].map(group => (
              <optgroup label={group || '未分组'}>
                {group && <option value={'group:' + group}>整组 · {group}</option>}
                {categories.value.filter(c => c.group === group).map(c => (
                  <option value={'cat:' + c.id}>{c.name} · {c.count ?? commonRows.value.filter(r => r.card?.cat === c.id).length}</option>
                ))}
              </optgroup>
            ))}
          </select>
        )}
        {domain.value === 'words' && (
          <>
            <select aria-label="词条分类" value={category.value}
              onChange={e => { category.value = (e.target as HTMLSelectElement).value; tags.value = [] }}>
              <option value="">全部词条</option>
              {Object.entries(WORD_CATEGORY).map(([key, label]) => <option value={key}>{label}</option>)}
            </select>
            <details class="lrc-tag-filter">
              <summary>标签 · {tags.value.length || '全部'}</summary>
              <div>
                <button class="ghost sm" onClick={() => { tags.value = [] }}>清空选择</button>
                {wordOptions.value.map(t => (
                  <label><input type="checkbox" checked={tags.value.includes(t)} onChange={() => {
                    tags.value = tags.value.includes(t) ? tags.value.filter(v => v !== t) : [...tags.value, t]
                  }} />{t || '未标注'}</label>
                ))}
              </div>
            </details>
            <select aria-label="拼音首字母" value={initial.value}
              onChange={e => { initial.value = (e.target as HTMLSelectElement).value }}>
              <option value="">全部首字母</option>
              {letters.value.map(letter => <option value={letter}>{letter}</option>)}
            </select>
          </>
        )}
      </>
    )

    return () => {
      if (workspaces.data.value) return <section class="learning-recite lrc-workspace-route">{props.contrastAvailable?<div class="lrc-toolbar"><button class="ghost sm" onClick={()=>openLearningContrast()}>实词辨析</button></div>:null}{!props.embeddedNavigation ? <div class="lrc-toolbar"><button class="ghost sm" onClick={()=>openTrainingList(true)}>‹ 返回专项训练</button><button class="ghost sm" disabled={directoryLoading.value} onClick={()=>void refreshDirectory()}>{directoryLoading.value?"刷新中…":"刷新工作集"}</button></div> : null}<WorkspacePage store={workspaces} learning initialWorkspace={props.directoryOnly ? props.initialItem : undefined} retainView={props.embeddedNavigation} /></section>
      if(props.directoryOnly)return <section class="learning-recite lrc-directory-state"><header class="lrc-head"><div><button class="ghost sm" onClick={()=>openTrainingList(true)}>‹ 返回专项训练</button><h1>背诵学习</h1>{props.contrastAvailable?<button class="ghost sm" onClick={()=>openLearningContrast()}>实词辨析</button>:null}</div></header><div class="learning-empty small" role="status"><h2>{directoryLoading.value?"正在加载工作集":"暂时没有可用的服务器工作集"}</h2><p>{workspaces.warning.value||"联网同步服务器目录后即可学习；已有缓存的工作集可离线使用。"}</p><button class="primary" disabled={directoryLoading.value} onClick={()=>void refreshDirectory()}>重新加载</button></div></section>
      const style = { '--recite-size': size.value + 'px' }
      if (focusKey.value) return (
        <div key="drill" class="learning-recite" style={style}>
          <div class="lrc-toolbar">
            <FontSize />
            <span class="lrc-count">← → 切换条目 · Esc 退出</span>
          </div>
          <ReciteDrill key={focusKey.value} rows={scope.value} anchor={focusKey.value}
            favorite={favoriteOf} onVisit={visit} onFavorite={toggleFavorite} onClose={closeFocus}
            onMark={(r: ReciteRow, done: boolean) => act(r, done ? 'read' : 'unread')} />
        </div>
      )
      const topic = selectedTopic.value
      const mode = topic && mindmapCatalog.value?.sections.find(s => s.topics.includes(topic))?.mode
      const listMode = mode === 'list'
      const cards = mode === 'cards'
      const collections = [...new Set(mindmapCatalog.value?.sections.map(s => s.collection ?? ''))]
      const nodes = topic ? outlineNodes(topic.nodes) : []
      return (
        <div key="catalog" class="learning-recite" style={style}>
          {menu.render()}
          <header class="lrc-head">
            <div>
              <button class="ghost sm" onClick={() => openTrainingList(true)}>‹ 返回专项训练</button>
              <h1>{trainingTitles[domain.value]}</h1>{domain.value==='words'&&props.contrastAvailable?<button class="ghost sm" onClick={()=>openLearningContrast()}>实词辨析</button>:null}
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
                ? <button class="ghost sm" onClick={() => openFocus(continueRow.value!)}>继续学习：{continueRow.value.title}</button>
                : null}
            </div>
          </header>
          {cacheNote.value ? <p class="lrc-offline-note" role="status">{cacheNote.value}</p> : null}

          {domain.value === 'politics' ? (
            <div class="lrc-subtabs" role="tablist" aria-label="政治内容视图">
              <button role="tab" aria-selected={politicsView.value === 'outline'}
                class={politicsView.value === 'outline' ? 'on' : ''}
                onClick={() => { politicsView.value = 'outline'; page.value = 1 }}>大纲</button>
              {['', ...collections.filter(Boolean)].map(name => {
                const value = name ? 'set:' + name : 'all'
                const active = politicsView.value === 'mindmap' && (collectionFilter.value === value ||
                  (!name && collectionFilter.value === 'set:'))
                return <button key={value} role="tab" aria-selected={active} class={active ? 'on' : ''}
                  onClick={() => {
                    politicsView.value = 'mindmap'
                    collectionFilter.value = value
                    sectionId.value = ''
                    selectedTopicId.value = ''
                    page.value = 1
                  }}>{name || '背诵集'}</button>
              })}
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
            <Filters />
            {!isMindmap.value && <FontSize />}
            {!isMindmap.value && filteredRows.value.length > 0 &&
              <button class="primary" onClick={() => openFocus(filteredRows.value[0])}>开始背诵</button>}
            <span class="lrc-count" aria-live="polite">{filteredRows.value.length} / {counts.value.total} 条</span>
          </div>

          {error.value ? (
            <div class="learning-empty" role="alert">{error.value}
              <button class="primary" onClick={() => void loadDomain(domain.value, true)}>重试</button>
            </div>
          ) : null}
          {loading.value && !allRows.value.length ? <div class="learning-loading" role="status">正在读取背诵内容…</div> : null}


          {isMindmap.value ? (
            <div class="lrc-mindmap">
              <div class="lrc-topic-list">
                <select aria-label="背诵集" value={collectionFilter.value} onChange={e => {
                  collectionFilter.value = (e.target as HTMLSelectElement).value
                  sectionId.value = ''
                }}>
                  <option value="all">全部背诵集</option>
                  {collections.map(name => <option key={name} value={'set:' + name}>{name || '默认背诵集'}</option>)}
                </select>
                <select aria-label="背诵板块" style={{ width: '100%' }} value={sectionId.value}
                  onChange={e => { sectionId.value = (e.target as HTMLSelectElement).value }}>
                  <option value="">全部分组</option>
                  {visibleGroups.value.map(s => <option key={s.id} value={s.id}>{s.name} · {s.mode === 'cards' ? '问答' : s.mode === 'list' ? '列表' : '导图'}</option>)}
                </select>
                {filteredRows.value.length ? filteredRows.value.map((topicRow) => (
                  <div onContextmenu={e => rowMenu(e,topicRow)} class={['lrc-topic', selectedTopic.value?.id === topicRow.topic?.id && 'on']} key={topicRow.key}>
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
                      <small>{nodes.length} 条要点</small>
                    </header>
                    {!listMode && !cards && <div class="lrc-graph">
                      <MindMapGraph key={topic.id} topic={topic} mode={theme.mode}
                        onPick={(path: number[]) => {
                          pickedPath.value = path.join('.')
                          void nextTick(() => document.querySelector('.lrc-outline .is-picked')?.scrollIntoView?.({ block: 'nearest' }))
                        }} />
                    </div>}
                    {cards && <button class="primary" aria-expanded={cardRevealed.value}
                      onClick={() => { cardRevealed.value = !cardRevealed.value }}>
                      {cardRevealed.value ? '隐藏答案' : '显示答案'}
                    </button>}
                    {(!cards || cardRevealed.value) && <ol class="lrc-outline">
                      {nodes.map(node => (
                        <li key={node.path} data-path={node.path} style={{ marginLeft: Math.min(6, node.depth) + 'em' }}
                          class={pickedPath.value === node.path ? 'is-picked' : ''}>
                          {listMode && <strong>{node.path.split('.').map(i => Number(i) + 1).join('.')}　</strong>}{node.text}
                        </li>
                      ))}
                    </ol>}
                    {listMode && topic.questions?.map((q, i) => (
                      <details key={topic.id + ':' + i} style={{ padding: '0.6em', overflowWrap: 'anywhere' }}>
                        <summary style={{ cursor: 'pointer' }}>自测 {i + 1} · {q.prompt}（查看答案）</summary>
                        <p>{q.answer}</p>
                      </details>
                    ))}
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

          {!isMindmap.value ? (
            <>
              {!loading.value && !error.value && !filteredRows.value.length ? (
                <div class="learning-empty">
                  {search.value || filter.value !== 'all'
                    ? '当前搜索 / 筛选下没有条目，试试清除条件。'
                    : `还没有可学习的${RECITE_DOMAIN_LABEL[domain.value]}内容。`}
                </div>
              ) : null}
              {domain.value === 'politics' ? <Outline /> : <div class="lrc-list">
                {paged.value.items.map((item) => <ListCard key={item.key} row={item} />)}
              </div>}
              {domain.value !== 'politics' && paged.value.pageCount > 1 ? (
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
