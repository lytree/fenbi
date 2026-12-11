import { defineComponent, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import {
  addSheet, askConfirm, askText, enabledCount, PROFILE_LABEL, removeSheet, renameSheet,
  setSheetProfile, state, switchSheet,
} from '../store'
import { PAPER_PROFILES } from '../types'
import PaperConfig from './PaperConfig'

/**
 * 工作表列表：一个工作表 = App 里的一份卷。
 *
 * 布局 V3 起改成编辑区顶部的横向标签条（见 styles.scss 末尾「工作表：横向标签条」），
 * 每张卷固定宽度、上下两行：卷名 + 题数，卷型 + 配置；两行都单行省略，不换行。
 * 卷次多到装不下时横向滚动，两端做渐隐提示，切卷会把选中的那张滚进视野。
 * 列表里不提供「全部」这种把多卷并在一起的选项——App 那边也是一份一份卷开的，并起来反而不像。
 */
export default defineComponent({
  name: 'SheetBar',
  setup() {
    /** 打开卷配置抽屉的是哪一张工作表；null = 关闭 */
    const configIndex = ref<number | null>(null)

    /** 标签条：溢出与否决定两端渐隐，滚到头的方向不再渐隐 */
    const listEl = ref<HTMLElement | null>(null)
    const overflow = ref(false)
    const atStart = ref(true)
    const atEnd = ref(true)

    const measure = () => {
      const el = listEl.value
      if (!el) return
      const max = el.scrollWidth - el.clientWidth
      overflow.value = max > 1
      atStart.value = el.scrollLeft <= 1
      atEnd.value = el.scrollLeft >= max - 1
    }

    let ro: ResizeObserver | null = null
    onMounted(() => {
      measure()
      // 只盯容器自身宽度（右栏收起 / 窗口缩放）；卷的增删由 watch 补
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

    /** 滚轮在标签条上直接横滚（Safari 不会把竖向滚轮转成横滚，滚动条又藏起来了） */
    const onWheel = (e: WheelEvent) => {
      const el = listEl.value
      if (!el || !overflow.value) return
      if (Math.abs(e.deltaY) <= Math.abs(e.deltaX)) return
      const before = el.scrollLeft
      el.scrollLeft = before + e.deltaY
      if (el.scrollLeft !== before) e.preventDefault()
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
      const removable = sheets.length > 1
      return (
        <aside class="sheetbar">
          <div class="sb-head">
            <span class="sb-title">工作表</span>
            <span class="sb-count">{sheets.length} 张</span>
          </div>

          <div
            class={[
              'sb-list',
              overflow.value && 'ovf',
              overflow.value && atStart.value && 'at-start',
              overflow.value && atEnd.value && 'at-end',
            ]}
            ref={listEl}
            onScroll={measure}
            onWheel={onWheel}
          >
            {sheets.map((s, i) => {
              const off = s.questions.filter((q) => q.disabled).length
              return (
                <div
                  key={i}
                  class={['sb-item', state.sheet === i && 'active']}
                  title={`${s.name}（双击改名）`}
                  onClick={() => switchSheet(i)}
                  onDblclick={() => rename(i)}
                >
                  <div class="nm">{s.name}</div>
                  <div class="mt" title={`${enabledCount(s)} 道题可用${off ? `，${off} 道已禁用` : ''}`}>
                    {enabledCount(s)} 题
                    {off ? <span class="off"> · 禁 {off}</span> : null}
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
                      class="sheet-config"
                      title="卷配置：卷型与卷级 configJson"
                      aria-label={`${s.name} 的卷配置`}
                      onClick={(e) => { e.stopPropagation(); configIndex.value = i }}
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
                </div>
              )
            })}
          </div>

          <button class="sheet-add" title="新建工作表（= App 里新的一份卷）" onClick={create}>
            ＋ 工作表
          </button>

          {configIndex.value !== null
            ? <PaperConfig index={configIndex.value} onClose={() => { configIndex.value = null }} />
            : null}
        </aside>
      )
    }
  },
})
