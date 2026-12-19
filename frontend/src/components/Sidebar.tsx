import { computed, defineComponent, nextTick, ref, watchEffect, Teleport } from 'vue'
import type { PropType } from 'vue'
import type { PaperSetInfo } from '../types'
import {
  askConfirm, askText, loadReciteSubjects, loadSets, mindmap, newPaper, openReciteSubject,
  openSet, publishSetTree, recite, reorderSets, requestDeleteSet, setSetArchived, setTree, state, toast, ui,
} from '../store'
import { hasUnsavedLessonDrafts } from '../lesson-draft'

/** 左侧：题库模式 = App 里的「导入组」列表；背诵模式 = 词库 / 政治 / 常识 / 思维导图 四块内容 */
export default defineComponent({
  name: 'Sidebar',
  props: {
    /** 选中一组 / 一块背诵内容后，通知外层把抽屉收起来 */
    afterPick: { type: Function as PropType<() => void>, default: null },
  },
  setup(props) {
    /** 拖动中的套卷 id：jsdom 里没有 dataTransfer，靠它兜底 */
    const dragId = ref<number | null>(null)
    const hoverId = ref<number | null>(null)
    const hoverPos = ref<'before' | 'after' | 'inside'>('before')
    /** 收起的套卷 id：只影响这次编辑的显示 */
    const collapsedSets = ref<Set<number>>(new Set())
    const menu = ref<{ set: PaperSetInfo; x: number; y: number } | null>(null)
    const menuEl = ref<HTMLElement | null>(null)
    const closeMenu = () => { menu.value = null }
    const openMenu = async (event: MouseEvent, set: PaperSetInfo) => {
      if (!set.editable || !set.serverGid) return
      event.preventDefault()
      if (ui.busy) { toast('正在处理其他操作，请稍后再试'); return }
      menu.value = { set, x: event.clientX, y: event.clientY }
      await nextTick()
      const el = menuEl.value
      if (!el || !menu.value) return
      menu.value.x = Math.max(4, Math.min(event.clientX, window.innerWidth - el.offsetWidth - 4))
      menu.value.y = Math.max(4, Math.min(event.clientY, window.innerHeight - el.offsetHeight - 4))
      el.querySelector('button')?.focus({ preventScroll: true })
    }
    watchEffect(cleanup => {
      if (!menu.value) return
      const controller = new AbortController()
      const options = { signal: controller.signal, capture: true }
      document.addEventListener('pointerdown', e => {
        if (!menuEl.value?.contains(e.target as Node)) closeMenu()
      }, options)
      document.addEventListener('keydown', e => {
        if (e.key === 'Escape') { e.stopPropagation(); closeMenu() }
      }, options)
      document.addEventListener('scroll', closeMenu, options)
      window.addEventListener('resize', closeMenu, options)
      window.addEventListener('blur', closeMenu, { signal: controller.signal })
      cleanup(() => controller.abort())
    })

    /** 层级展开后的可见行：树按 DFS 摊平，depth 决定缩进 */
    const setRows = computed(() => {
      const out: { set: PaperSetInfo; depth: number; hasChildren: boolean }[] = []
      const walk = (nodes: ReturnType<typeof setTree>, depth: number) => {
        nodes.forEach((node) => {
          out.push({ set: node.set, depth, hasChildren: node.children.length > 0 })
          if (!collapsedSets.value.has(node.set.id)) walk(node.children, depth + 1)
        })
      }
      walk(setTree(state.sets), 0)
      return out
    })

    const toggleCollapsed = (id: number) => {
      const next = new Set(collapsedSets.value)
      if (!next.delete(id)) next.add(id)
      collapsedSets.value = next
    }

    const endDrag = () => {
      dragId.value = null
      hoverId.value = null
    }

    const readDrag = (e: DragEvent): number | null => {
      if (dragId.value !== null) return dragId.value
      const raw = e.dataTransfer?.getData('text/plain') || ''
      if (!raw.startsWith('set:')) return null
      const id = Number(raw.slice(4))
      return Number.isFinite(id) ? id : null
    }

    /** 只认把手：在组名上拖选文字不该变成排序 */
    const onDragstart = (e: DragEvent, s: PaperSetInfo) => {
      if (!(e.target as HTMLElement).closest('.grip')) return
      dragId.value = s.id
      e.dataTransfer?.setData('text/plain', `set:${s.id}`)
      if (e.dataTransfer) e.dataTransfer.effectAllowed = 'move'
      hoverId.value = null
    }

    const onDragover = (e: DragEvent, s: PaperSetInfo) => {
      if (readDrag(e) === null) return
      e.preventDefault()
      e.stopPropagation()
      const rect = (e.currentTarget as HTMLElement).getBoundingClientRect()
      const offset = (e.clientY - rect.top) / Math.max(rect.height, 1)
      hoverId.value = s.id
      // 上 / 下边缘 = 同级前后，中间 = 拖进这个套卷成为子套卷
      hoverPos.value = offset < 0.25 ? 'before' : offset > 0.75 ? 'after' : 'inside'
    }

    const onDragleave = (e: DragEvent, s: PaperSetInfo) => {
      const el = e.currentTarget as HTMLElement
      if (el.contains(e.relatedTarget as Node)) return
      if (hoverId.value === s.id) hoverId.value = null
    }

    const onDrop = (e: DragEvent, s: PaperSetInfo) => {
      const from = readDrag(e)
      if (from === null) return
      e.preventDefault()
      e.stopPropagation()
      const pos = hoverPos.value
      endDrag()
      // 本地立刻换位，服务端接着存；失败会自己回滚并提示
      void reorderSets(from, s.id, pos)
    }

    const create = async (parent?: PaperSetInfo) => {
      if (state.dirty || hasUnsavedLessonDrafts()) {
        const ok = await askConfirm('当前这组还有没保存的内容', '新建会丢掉刚才的题目或讲解改动，确定吗？', '丢掉改动')
        if (!ok) return
      }
      const name = await askText({
        title: parent ? `新建子套卷 · ${parent.title}` : '新建一组',
        label: parent
          ? '挂在当前套卷下面；套卷可以任意层级嵌套，子套卷也能再建子套卷'
          : '组名：App 首页最上面那一层标题，发布后还能在 App 里改',
        value: `新试卷-${new Date().toISOString().slice(5, 10)}`,
        rows: 1,
      })
      if (!name || !name.trim()) return
      newPaper(name.trim(), parent?.id ?? 0)
      props.afterPick?.()
      toast('点「＋ 新题」开始，加完发布到题库', 'ok')
    }

    const refresh = async () => {
      if (state.dirty || hasUnsavedLessonDrafts()) {
        const ok = await askConfirm('当前还有没保存的内容', '刷新会丢掉这些题目或讲解改动，确定吗？', '丢掉改动')
        if (!ok) return
      }
      try {
        const keepId = state.paper && state.paper.id > 0 ? state.paper.id : 0
        await loadSets()
        if (keepId) await openSet(keepId, { force: true })
        toast('列表已刷新', 'ok')
      } catch (e) {
        toast(e instanceof Error ? e.message : '刷新失败', 'err')
      }
    }

    const pick = async (id: number, editable: boolean) => {
      if (!editable) {
        toast('「未分组」里的卷不支持在线编辑，先在 App 里归到某个标题下', 'err')
        return
      }
      if (state.paper && state.paper.id === id) { props.afterPick?.(); return }
      try {
        await openSet(id)
        props.afterPick?.()
      } catch (e) {
        toast(e instanceof Error ? e.message : '打开失败', 'err')
      }
    }

    const refreshRecite = () => void loadReciteSubjects()

    /** 归档一整组：数据不删，只是从列表和 App 首页收起来，随时能恢复 */
    const archive = async (s: PaperSetInfo) => {
      if (state.paper?.id === s.id && state.dirty) {
        const ok = await askConfirm(
          '正在编辑的这一组还没发布',
          '归档后编辑器会关掉，这些没发布的改动不会保留。确定归档吗？',
          '归档',
        )
        if (!ok) return
      } else {
        const ok = await askConfirm(
          `归档「${s.title}」？`,
          '归档后这组不再出现在列表和 App 首页，题目、作答记录都保留，随时能恢复。',
          '归档',
        )
        if (!ok) return
      }
      await setSetArchived(s.id, true)
    }

    const restore = async (s: PaperSetInfo) => {
      const ok = await askConfirm(
        `恢复「${s.title}」？`,
        '恢复后这组回到编辑列表，App 首页也会重新显示。',
        '恢复',
      )
      if (!ok) return
      await setSetArchived(s.id, false)
    }

    return () => {
      if (state.mode === 'recite') {
        return (
          <aside class="sidebar">
            <div class="side-head">
              <button class="ghost sm" onClick={refreshRecite}>刷新</button>
            </div>
            <div class="side-list">
              <div
                class={['side-item', recite.subject === 'words' && 'active']}
                onClick={() => { void openReciteSubject('words'); props.afterPick?.() }}
              >
                <div>
                  <div class="nm">词库</div>
                  <div class="mt">{recite.wordsTotal || '…'} 条词条 · 逐条编辑</div>
                </div>
              </div>
              {recite.subjects.map((s) => (
                <div
                  key={s.id}
                  class={['side-item', recite.subject === s.id && 'active']}
                  title={s.intro}
                  onClick={() => { void openReciteSubject(s.id); props.afterPick?.() }}
                >
                  <div>
                    <div class="nm">{s.title}</div>
                    <div class="mt">
                      {s.kind === 'library'
                        ? `${s.tagCount ?? 0} 标签 · ${s.itemCount ?? 0} 条`
                        : `${s.categoryCount ?? 0} 分类 · ${s.cardCount ?? 0} 卡`}
                      {s.hasEdits ? <span class="tag">有覆盖版</span> : <span class="tag">内置</span>}
                    </div>
                  </div>
                </div>
              ))}
              <div
                class={['side-item', recite.subject === 'mindmap' && 'active']}
                title="原书 10 个板块的导图，按板块 / 主题 / 层级浏览和编辑"
                onClick={() => { void openReciteSubject('mindmap'); props.afterPick?.() }}
              >
                <div>
                  <div class="nm">思维导图</div>
                  <div class="mt">
                    {mindmap.catalog
                      ? `${mindmap.catalog.sections.length} 板块 · ${mindmap.catalog.topicCount ?? 0} 主题`
                      : '点开才读'}
                    {mindmap.catalog?.hasEdits ? <span class="tag">有覆盖版</span> : null}
                  </div>
                </div>
              </div>
              {recite.subjects.length === 0
                ? <div class="side-empty">读不到背诵内容<br />服务端模式确认已登录，局域网模式确认手机编辑器还开着</div>
                : null}
            </div>
            <div class="side-foot">
              <span class="dot"></span>
              <span>大纲 / 常识整份保存在当前数据源</span>
            </div>
          </aside>
        )
      }

      const archived = state.sets.filter((s) => s.archived)

      return (
        <aside class="sidebar">
          {menu.value && (
            <Teleport to="body">
              <div ref={menuEl} class="sheet-menu set-publish-menu" role="menu" aria-label={menu.value.set.title}
                style={{ left: `${menu.value.x}px`, top: `${menu.value.y}px` }}
                onContextmenu={e => e.preventDefault()}>
                <button type="button" role="menuitem" onClick={() => {
                  const target = menu.value?.set
                  closeMenu()
                  if (target) void publishSetTree(target)
                }}>批量发布全部试卷</button>
              </div>
            </Teleport>
          )}
          <div class="side-head">
            <button class="primary sm" onClick={() => { void create() }}>＋ 新建一组</button>
            <button class="ghost sm" onClick={refresh}>刷新列表</button>
          </div>

          <div class="side-list">
            {state.sets.length === 0
              ? <div class="side-empty">App 里还没有试卷<br />点上面「新建一组」开始</div>
              : setRows.value.length === 0
                ? <div class="side-empty">试卷都归档了<br />在下面「归档」里点「恢复」就能拿回来</div>
                : setRows.value.map(({ set: s, depth, hasChildren }) => (
                  <div
                    key={s.id}
                    class={[
                      'side-item',
                      'sortable',
                      state.paper?.id === s.id && 'active',
                      dragId.value === s.id && 'dragging',
                      hoverId.value === s.id && `drop-${hoverPos.value}`,
                    ]}
                    style={{ paddingLeft: `${12 + depth * 16}px` }}
                    title={`${s.title}（拖把手调整顺序；拖到条目中间可移入子套卷${s.serverGid ? '；右键批量发布' : ''}）`}
                    onContextmenu={e => openMenu(e, s)}
                    onClick={() => pick(s.id, s.editable)}
                    onDragstart={(e: DragEvent) => onDragstart(e, s)}
                    onDragover={(e: DragEvent) => onDragover(e, s)}
                    onDragleave={(e: DragEvent) => onDragleave(e, s)}
                    onDrop={(e: DragEvent) => onDrop(e, s)}
                    onDragend={endDrag}
                  >
                    <span
                      class="grip"
                      draggable={true}
                      title="拖动调整层级与顺序（服务端保存，跨设备一致）"
                    >⠿</span>
                    <button
                      class="fold"
                      title={hasChildren ? (collapsedSets.value.has(s.id) ? '展开子套卷' : '收起子套卷') : ''}
                      disabled={!hasChildren}
                      onClick={(e) => {
                        e.stopPropagation()
                        if (hasChildren) toggleCollapsed(s.id)
                      }}
                    >
                      {hasChildren ? (collapsedSets.value.has(s.id) ? '▸' : '▾') : '·'}
                    </button>
                    <div>
                      <div class="nm">{s.title}</div>
                      <div class="mt">
                        {s.paperCount} 卷 · {s.questionCount} 题
                        {s.missingAnswers ? ` · 缺 ${s.missingAnswers} 答案` : ''}
                        {s.disabledQuestions ? ` · 禁用 ${s.disabledQuestions}` : ''}
                        {s.editable ? null : <span class="tag">未归组</span>}
                      </div>
                    </div>
                    {s.editable
                      ? (
                        <div class="ops">
                          <button
                            title="在这个套卷下面新建子套卷"
                            onClick={(e) => {
                              e.stopPropagation()
                              void create(s)
                            }}
                          >
                            ＋子
                          </button>
                          <button
                            class="arch"
                            title="归档这一组：题目与记录都保留，随时能恢复"
                            onClick={(e) => {
                              e.stopPropagation()
                              void archive(s)
                            }}
                          >
                            归档
                          </button>
                          <button
                            title="删除这一组：卷和题一起删，练习记录保留"
                            onClick={(e) => {
                              e.stopPropagation()
                              requestDeleteSet(s.id, s.title)
                            }}
                          >
                            删除
                          </button>
                        </div>
                      )
                      : null}
                  </div>
                ))}

            {archived.length > 0
              ? (
                <div class="side-archive">
                  <div class="side-archive-head">
                    <span>归档（{archived.length}）</span>
                    <span class="hint">点「恢复」回到列表</span>
                  </div>
                  {archived.map((s) => (
                    <div key={s.id} class="side-item archived" title={s.title} onContextmenu={e => openMenu(e, s)}>
                      <div>
                        <div class="nm">{s.title}</div>
                        <div class="mt">
                          {s.paperCount} 卷 · {s.questionCount} 题
                          {s.disabledQuestions ? ` · 禁用 ${s.disabledQuestions}` : ''}
                        </div>
                      </div>
                      <div class="ops always">
                        <button
                          class="arch restore"
                          title="恢复到编辑列表与 App 首页"
                          onClick={(e) => {
                            e.stopPropagation()
                            void restore(s)
                          }}
                        >
                          恢复
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              )
              : null}
          </div>

          <div class="side-foot">
            <span class="dot"></span>
            <span>
              {setRows.value.length} 组 · 共 {state.questionTotal} 题
              {archived.length ? ` · 归档 ${archived.length}` : ''}
            </span>
          </div>
        </aside>
      )
    }
  },
})
