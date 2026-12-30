import { editorNavigationOwner, paperIdentity, readNavigation, writeNavigation } from '../../features/editor/editor-navigation'
import { Teleport, defineComponent, nextTick, onBeforeUnmount, onMounted, ref, watch, watchEffect } from 'vue'
import {
  addSheet, askConfirm, askText, enabledCount, moveSheet, PROFILE_LABEL, removeSheet, renameSheet,
  changePublication, moveSheetToSet, publicationLabels, setSheetProfile, setTree, state, switchSheet, ui,
} from '../../store'
import { PAPER_PROFILES, type Publication } from '../../types'
import { clientEnd } from '../../shared/core/platform'
import { hasUnsavedLessonDrafts } from '../../features/lesson/lesson-draft'
import { loadServerSession } from '../../shared/api/server-api'
import PaperConfig from '../editor/PaperConfig'

/**
 * 工作表列表：一个工作表 = App 里的一份卷。
 *
 * 布局 V4 起改成编辑区左侧的竖向列表（见 styles.scss 「工作表：竖向列表」）：
 * 一行一张卷，左把手拖动排序，右边是卷名 / 题数 / 卷型 / 配置。
 * 这里的次序就是发布后 App 里的卷序，拖完立刻标脏，发布时按数组下标写 position。
 * 窄到装不下一条竖列时（编辑器容器 < 620px）自动退回上方的横向标签条。
 * 列表里不提供「全部」这种把多卷并在一起的选项——App 那边也是一份一份卷开的，并起来反而不像。
 */
export default defineComponent({
  name: 'SheetBar',
  props:{compact:Boolean},
  setup(props) {
    const compactOpen=ref(false), sheetQuery=ref('')
    const navigationOwner=editorNavigationOwner()
    const queryKey=()=>{const identity=paperIdentity(state.paper,state.sets);return identity?'sheets.'+JSON.stringify(identity):''}
    let activeQueryKey=''
    watch(queryKey,key=>{
      activeQueryKey=key
      const saved=key?readNavigation<string>(navigationOwner,key):null
      sheetQuery.value=typeof saved==='string'?saved:''
    },{immediate:true,flush:'sync'})
    watch(sheetQuery,query=>{
      if(props.compact&&activeQueryKey)writeNavigation(navigationOwner,activeQueryKey,query)
    },{flush:'sync'})
    const batch = ref(false)
    const selected = ref(new Set<string>())
    const resetBatch = () => { batch.value = false; selected.value.clear() }
    watch(() => state.paper, resetBatch)
    const statuses = () => Object.entries(publicationLabels).map(([value, label]) =>
      <option key={value} value={value}>{label}</option>)
    /** 打开卷配置抽屉的是哪一张工作表；null = 关闭 */
    const configIndex = ref<number | null>(null)
    const sheetbarRef = ref<HTMLElement | null>(null)
    let configOrigin: HTMLElement | null = null
    const openConfig = (index: number, trigger?: HTMLElement) => {
      configOrigin = trigger ?? sheetbarRef.value?.querySelector<HTMLElement>(`.sheet-config[data-sheet-index="${index}"]`) ?? null
      configIndex.value = index
    }
    const menu = ref<{ index: number, x: number, y: number, choosingSet: boolean } | null>(null)
    const menuEl = ref<HTMLElement | null>(null)
    const closeMenu = () => { menu.value = null }
    const openMenu = async (e: MouseEvent, index: number) => {
      e.preventDefault()
      if (ui.busy) return closeMenu()
      menu.value = { index, x: e.clientX, y: e.clientY, choosingSet: false }
      await positionMenu()
    }
    const positionMenu = async () => {
      await nextTick()
      const el = menuEl.value
      if (!el || !menu.value) return
      menu.value.x = Math.max(4, Math.min(menu.value.x, window.innerWidth - el.offsetWidth - 4))
      menu.value.y = Math.max(4, Math.min(menu.value.y, window.innerHeight - el.offsetHeight - 4))
      el.scrollTop = 0
      el.querySelector<HTMLButtonElement>('button:enabled')?.focus({ preventScroll: true })
    }
    const showSetChoices = (show: boolean) => {
      if (!menu.value) return
      menu.value.choosingSet = show
      void positionMenu()
    }
    const setTargets = () => {
      const targets: { id: number, path: string }[] = []
      const walk = (nodes: ReturnType<typeof setTree>, parent = '') => {
        for (const { set, children } of nodes) {
          const path = parent ? `${parent} / ${set.title}` : set.title
          if (set.id > 0 && set.id !== state.paper?.id && set.serverGid && set.editable) {
            targets.push({ id: set.id, path })
          }
          walk(children, path)
        }
      }
      walk(setTree(state.sets))
      return targets
    }
    const setChoices = (index: number) => {
      const targets = setTargets()
      return <>
        <button type="button" onClick={() => showSetChoices(false)}>‹ 返回</button>
        <hr />
        <div class="sheet-menu-label">{targets.length ? '选择目标套卷' : '暂无可切换的套卷'}</div>
        {targets.map(({ id, path }) => (
          <button key={id} type="button" disabled={ui.busy} onClick={() => {
            closeMenu()
            void moveSheetToSet(index, id)
          }}>{path}</button>
        ))}
      </>
    }
    watch(() => state.paper?.sheets.slice(), closeMenu)
    watchEffect((cleanup) => {
      if (!menu.value) return
      const outside = (e: Event) => {
        if (!menuEl.value?.contains(e.target as Node)) closeMenu()
      }
      const escape = (e: KeyboardEvent) => {
        if (e.key === 'Escape') closeMenu()
      }
      const controller = new AbortController()
      const options = { capture: true, signal: controller.signal }
      document.addEventListener('pointerdown', outside, options)
      document.addEventListener('focusin', outside, options)
      document.addEventListener('scroll', outside, options)
      document.addEventListener('keydown', escape, options)
      window.addEventListener('resize', closeMenu, options)
      // 捕获阶段会收到菜单按钮的 blur，导致切换焦点时在 click 前卸载菜单。
      window.addEventListener('blur', closeMenu, { signal: controller.signal })
      cleanup(() => controller.abort())
    })

    /** 列表：溢出与否决定两端渐隐，滚到头的方向不再渐隐 */
    const listEl = ref<HTMLElement | null>(null)
    const overflow = ref(false)
    const atStart = ref(true)
    const atEnd = ref(true)

    /** 拖动中的工作表下标（jsdom 里没有 dataTransfer，靠它兜底）；用 ref 让「拖动中」的样式立刻生效 */
    const dragIndex = ref<number | null>(null)

    /** 拖到哪张卷的上 / 下边 */
    const hoverIndex = ref<number | null>(null)
    const hoverPos = ref<'before' | 'after'>('before')

    /** 列表当前是横排还是竖排：宽屏竖列、窄屏退回上方横条，落点判断得跟着换轴 */
    const isHorizontal = (): boolean => {
      const el = listEl.value
      if (!el) return false
      const dir = typeof getComputedStyle === 'function' ? getComputedStyle(el).flexDirection : ''
      return dir.startsWith('row')
    }

    const measure = () => {
      const el = listEl.value
      if (!el) return
      // 竖排看 scrollHeight，横排退回时看 scrollWidth——按列表实际的排布方向量
      const horizontal = isHorizontal()
      const maxY = el.scrollHeight - el.clientHeight
      const maxX = el.scrollWidth - el.clientWidth
      overflow.value = horizontal ? maxX > 1 : maxY > 1
      atStart.value = horizontal ? el.scrollLeft <= 1 : el.scrollTop <= 1
      atEnd.value = horizontal
        ? el.scrollLeft >= maxX - 1
        : el.scrollTop >= maxY - 1
    }

    let ro: ResizeObserver | null = null
    onMounted(() => {
      measure()
      // 只盯容器自身尺寸（右栏收起 / 窗口缩放）；卷的增删由 watch 补
      if (typeof ResizeObserver !== 'undefined' && listEl.value) {
        ro = new ResizeObserver(measure)
        ro.observe(listEl.value)
      }
    })
    onBeforeUnmount(() => { ro?.disconnect(); ro = null })

    watch(
      () => state.paper?.sheets.length ?? 0,
      () => nextTick(measure),
    )

    const clearHover = () => {
      hoverIndex.value = null
    }

    const readDrag = (e: DragEvent): number | null => {
      if (dragIndex.value !== null) return dragIndex.value
      const raw = e.dataTransfer?.getData('text/plain') || ''
      if (!raw.startsWith('sheet:')) return null
      const i = Number(raw.slice(6))
      return Number.isFinite(i) ? i : null
    }

    const endDrag = () => {
      dragIndex.value = null
      clearHover()
    }

    const onItemDragstart = (e: DragEvent, index: number) => {
      // 只认把手：在卷名 / 卷型下拉里拖选不该变成排序
      if (!(e.target as HTMLElement).closest('.sb-grip')) return
      dragIndex.value = index
      e.dataTransfer?.setData('text/plain', `sheet:${index}`)
      if (e.dataTransfer) e.dataTransfer.effectAllowed = 'move'
      clearHover()
    }

    /** 竖排落在上半 = 插到它前面，下半 = 插到它后面；横排退回时改看左右 */
    const dropPosition = (e: DragEvent): 'before' | 'after' => {
      const rect = (e.currentTarget as HTMLElement).getBoundingClientRect()
      const before = isHorizontal()
        ? e.clientX < rect.left + rect.width / 2
        : e.clientY < rect.top + rect.height / 2
      return before ? 'before' : 'after'
    }

    const onItemDragover = (e: DragEvent, index: number) => {
      if (readDrag(e) === null) return
      e.preventDefault()
      e.stopPropagation()
      hoverIndex.value = index
      hoverPos.value = dropPosition(e)
    }

    const onItemDragleave = (e: DragEvent, index: number) => {
      const el = e.currentTarget as HTMLElement
      if (el.contains(e.relatedTarget as Node)) return
      if (hoverIndex.value === index) hoverIndex.value = null
    }

    const onItemDrop = (e: DragEvent, index: number) => {
      const from = readDrag(e)
      if (from === null) return
      e.preventDefault()
      e.stopPropagation()
      const pos = dropPosition(e)
      endDrag()
      if (from === index) return
      // 「插到这张后面」= 目标下标 + 1；从前面往后拖时，自己先被摘掉，目标下标要减一
      let to = pos === 'before' ? index : index + 1
      if (from < to) to -= 1
      if (from === to) return
      moveSheet(from, to)
    }

    /** 切到不在视野里的那一张时，把它滚进来（否则点了没反馈） */
    watch(
      () => state.sheet,
      () => nextTick(() => {
        const el = listEl.value?.querySelector('.sb-item.active') as HTMLElement | null
        if (el && typeof el.scrollIntoView === 'function') {
          el.scrollIntoView({ block: 'nearest', inline: 'nearest' })
        }
        measure()
      }),
    )

    const create = async () => {
      const name = await askText({
        title: '新建工作表',
        label: '一个工作表 = App 里的一份试卷，表名就是卷名',
        value: `卷${(state.paper?.sheets.length ?? 0) + 1}`,
        rows: 1,
      })
      if (name && name.trim()) addSheet(name.trim())
    }

    const rename = async (index: number) => {
      const current = state.paper?.sheets[index]?.name ?? ''
      const name = await askText({
        title: '重命名工作表',
        label: '卷名（App 里显示的名字）',
        value: current,
        rows: 1,
      })
      if (name && name.trim()) renameSheet(index, name)
    }

    const drop = async (index: number) => {
      const sheet = state.paper?.sheets[index]
      if (!sheet || (state.paper?.sheets.length ?? 0) <= 1) return
      const ok = await askConfirm(
        '停用这张工作表？',
        `「${sheet.name}」里的 ${enabledCount(sheet)} 道题会从卷面隐藏（发布后生效）。` +
          '题目和作答记录都留在手机里：再建一个同名工作表发布一次，或从右栏「版本」回滚，就能拿回来。',
        '停用',
      )
      if (ok) removeSheet(index)
    }

    return () => {
      if (!state.paper) return null
      const sheets = state.paper.sheets
      const base = !clientEnd.value && state.paper.publishBase
      const permissions = new Map(base ? base.papers.map(p => [p.gid, p.publication]) : [])
      const available = sheets.flatMap(s => s.serverGid && permissions.get(s.serverGid) ? [s.serverGid] : [])
      const checked = available.filter(gid => selected.value.has(gid))
      const removable = sheets.length > 1
      const i = menu.value?.index ?? -1
      const menuGid = sheets[i]?.serverGid
      const current = menuGid && permissions.get(menuGid)
      const online = !!current && !!loadServerSession()
      const useSelection = online && batch.value && menuGid && selected.value.has(menuGid)
      const last = sheets.length - 1
      const action = (label: string, run: () => void, disabled = false, danger = false) => !disabled && (
        <button type="button" class={{danger}} onClick={() => { closeMenu(); run() }}>{label}</button>
      )
      return (
        <aside ref={sheetbarRef} class={["sheetbar",props.compact&&"v2-sheet-picker"]}>
          {props.compact&&<button class="v2-sheet-trigger" aria-expanded={compactOpen.value} onClick={()=>{compactOpen.value=!compactOpen.value}}><b>{sheets[state.sheet]?.name}</b><small>{sheets[state.sheet]?.questions.length??0} 题 · 选择</small></button>}<div class={props.compact?"v2-sheet-popup":"sb-body-wrap"} style={props.compact&&!compactOpen.value?{display:"none"}:undefined}>{props.compact&&<div class="v2-line"><input placeholder="搜索工作表" aria-label="搜索工作表" v-model={sheetQuery.value}/><button onClick={()=>compactOpen.value=false}>关闭</button></div>}<div class="sb-head">
            <span class="sb-title">工作表</span>
            <span class="sb-count">{batch.value ? `${checked.length}/${available.length}` : `${sheets.length} 张`}</span>
            {available.length > 0 && (
              <button type="button" class="link-btn sb-batch" disabled={ui.busy}
                onClick={() => batch.value ? resetBatch() : batch.value = true}>
                {batch.value ? '退出' : '批量修改'}
              </button>
            )}
          </div>
          {batch.value && (
            <div class="sb-batch-tools">
              <label><input type="checkbox" disabled={ui.busy}
                checked={checked.length === available.length}
                indeterminate={checked.length > 0 && checked.length < available.length}
                onChange={e => { selected.value = new Set((e.target as HTMLInputElement).checked ? available : []) }}
              />全选本组</label>
              <select class="sb-publication" aria-label="批量修改发布状态" value="" disabled={ui.busy || !checked.length}
                onChange={e => {
                  const select = e.target as HTMLSelectElement
                  const target = select.value as Publication
                  select.value = ''
                  void changePublication(checked, target, true)
                }}>
                <option value="" disabled>设置发布状态</option>
                {statuses()}
              </select>
            </div>
          )}

          <div
            class={[
              'sb-list',
              overflow.value && 'ovf',
              overflow.value && atStart.value && 'at-start',
              overflow.value && atEnd.value && 'at-end',
            ]}
            ref={listEl}
            onScroll={measure}
            onDragend={endDrag}
          >
            {sheets.map((s, i) => { if(props.compact&&sheetQuery.value&&!s.name.includes(sheetQuery.value))return null;
              const gid = s.serverGid
              const status = gid && permissions.get(gid)
              const off = s.questions.filter((q) => q.disabled).length
              return (
                <div
                  key={s.id ?? `sheet-${i}`}
                  class={[
                    'sb-item',
                    state.sheet === i && 'active',
                    dragIndex.value === i && 'dragging',
                    hoverIndex.value === i && `drop-${hoverPos.value}`,
                  ]}
                  title={`${s.name}（双击改名；右键更多操作；拖左侧把手调整卷序）`}
                  onContextmenu={(e) => openMenu(e, i)}
                  onClick={() => {switchSheet(i);if(props.compact&&!batch.value)compactOpen.value=false}}
                  onDblclick={() => rename(i)}
                  onDragstart={(e: DragEvent) => onItemDragstart(e, i)}
                  onDragover={(e: DragEvent) => onItemDragover(e, i)}
                  onDragleave={(e: DragEvent) => onItemDragleave(e, i)}
                  onDrop={(e: DragEvent) => onItemDrop(e, i)}
                >
                  {batch.value && gid && status ? (
                    <input type="checkbox" aria-label={`选择工作表 ${s.name}`} checked={selected.value.has(gid)}
                      disabled={ui.busy} onClick={e => e.stopPropagation()} onDblclick={e => e.stopPropagation()}
                      onChange={e => {
                        if ((e.target as HTMLInputElement).checked) selected.value.add(gid)
                        else selected.value.delete(gid)
                      }} />
                  ) : <span
                    class="sb-grip"
                    draggable={true}
                    title="拖动调整卷序（发布后 App 里的卷序也按这个来）"
                  >⠿</span>}

                  <div class="sb-body">
                    <div class="nm-row">
                      <div class="nm">{s.name}</div>
                      <div class="mt" title={`${enabledCount(s)} 道题可用${off ? `，${off} 道已禁用` : ''}`}>
                        {enabledCount(s)} 题
                        {off ? <span class="off">·禁 {off}</span> : null}
                      </div>
                    </div>

                    <div class="sb-tools">
                      <select
                        class="sheet-profile"
                        aria-label={`${s.name} 的卷型`}
                        title={`卷型：只影响 App 的布局、工具与报告，不改变科目/模块（当前 ${PROFILE_LABEL[s.profile ?? 'GENERAL'] ?? ''}）`}
                        value={String(s.profile ?? 'GENERAL')}
                        onClick={(e) => e.stopPropagation()}
                        onChange={(e) => {
                          e.stopPropagation()
                          setSheetProfile(i, (e.target as HTMLSelectElement).value)
                        }}
                      >
                        {PAPER_PROFILES.map((p) => <option value={p}>{PROFILE_LABEL[p]}</option>)}
                      </select>
                      <button
                        type="button"
                        class="sheet-config" data-sheet-index={i}
                        title="卷配置：所属试卷分组、卷型与卷级 configJson"
                        aria-label={`${s.name} 的卷配置`}
                        onClick={(e) => { e.stopPropagation(); openConfig(i, e.currentTarget as HTMLElement) }}
                      >
                        ⚙
                      </button>
                      {removable
                        ? (
                          <span
                            class="x"
                            title="停用这张工作表（发布后生效）"
                            onClick={(e) => { e.stopPropagation(); drop(i) }}
                          >
                            ✕
                          </span>
                        )
                        : null}
                    </div>
                    {gid && status ? (
                      <span class={['sb-status', status]} title="右键修改发布状态">{publicationLabels[status]}</span>
                    ) : base && <span class="mini-hint">{gid ? '发布状态不可用' : '提交到题库后可设置下载权限'}</span>}
                  </div>
                </div>
              )
            })}
          </div>

          {menu.value && !ui.busy && sheets[i] && (
            <Teleport to="body">
              <div ref={menuEl} class={['sheet-menu', current && 'has-publication', menu.value.choosingSet && 'set-choices']} role="group" aria-label={sheets[i].name}
                style={{ left: menu.value.x + 'px', top: menu.value.y + 'px' }}
                onContextmenu={(e) => e.preventDefault()}>
                {menu.value.choosingSet ? setChoices(i) : <>
                  {!useSelection && <>
                    {action('重命名', () => rename(i))}
                    {action('卷配置', () => { openConfig(i) })}
                    {online && !state.dirty && !hasUnsavedLessonDrafts() && setTargets().length > 0 &&
                      <button type="button" onClick={() => showSetChoices(true)}>切换关联套卷</button>}
                    {action('向上移动', () => moveSheet(i, i - 1), i === 0)}
                    {action('向下移动', () => moveSheet(i, i + 1), i === last)}
                    {action('移到顶部', () => moveSheet(i, 0), i <= 1)}
                    {action('移到底部', () => moveSheet(i, last), i >= last - 1)}
                  </>}
                  {menuGid && online && (!batch.value || useSelection) && (
                    <>
                      {!useSelection && <hr />}
                      <div class="sheet-menu-label">{useSelection ? `修改已选 ${checked.length} 张的发布状态` : '发布状态'}</div>
                      {(Object.keys(publicationLabels) as Publication[]).map(target => {
                        const active = useSelection ? checked.every(gid => permissions.get(gid) === target) : current === target
                        return !active && (
                          <button key={target} type="button" aria-pressed={false}
                            title="仅修改服务端已保存的试卷，不提交题目修改"
                            onClick={() => {
                              closeMenu()
                              void changePublication(useSelection ? checked : [menuGid], target, !!useSelection)
                            }}>{publicationLabels[target]}</button>
                        )
                      })}
                    </>
                  )}
                  {!useSelection && removable && <><hr />{action('停用工作表', () => drop(i), false, true)}</>}
                </>}
              </div>
            </Teleport>
          )}
          <button class="sheet-add" title="新建工作表（= App 里新的一份卷）" onClick={create}>
            ＋ 工作表
          </button>

          {/* 卷配置抽屉是 position: fixed 的整屏浮层；传送到 body，
              免得被 .editor 的布局隔离关在纸卷里（容器查询要用 containment） */}
          {configIndex.value !== null
            ? (
              <Teleport to="body">
                <PaperConfig index={configIndex.value} returnFocus={() => configOrigin} onClose={() => { configIndex.value = null }} />
              </Teleport>
            )
            : null}
        </div></aside>
      )
    }
  },
})
