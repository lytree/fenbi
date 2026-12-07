import { defineComponent, ref } from 'vue'
import {
  addSheet, askConfirm, askText, enabledCount, PROFILE_LABEL, removeSheet, renameSheet,
  setSheetProfile, state, switchSheet,
} from '../store'
import { PAPER_PROFILES } from '../types'
import PaperConfig from './PaperConfig'

/**
 * 工作表列表：一个工作表 = App 里的一份卷。
 *
 * 原来是一条横排标签，卷一多就挤成一条细长条、还得横向滚；现在改成编辑区左侧的竖排列表，
 * 一眼能看到所有卷和各自的题数，点一条切卷，双击改名，✕ 删除（发布后生效）。
 * 列表里不提供「全部」这种把多卷并在一起的选项——App 那边也是一份一份卷开的，并起来反而不像。
 */
export default defineComponent({
  name: 'SheetBar',
  setup() {
    /** 打开卷配置抽屉的是哪一张工作表；null = 关闭 */
    const configIndex = ref<number | null>(null)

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
      return (
        <aside class="sheetbar">
          <div class="sb-head">
            <span class="sb-title">工作表</span>
            <span class="sb-count">{sheets.length}</span>
          </div>

          <div class="sb-list">
            {sheets.map((s, i) => (
              <div
                key={i}
                class={['sb-item', state.sheet === i && 'active']}
                title="双击改名"
                onClick={() => switchSheet(i)}
                onDblclick={() => rename(i)}
              >
                <div class="nm">{s.name}</div>
                <select
                  class="sheet-profile"
                  aria-label={`${s.name} 的卷型`}
                  title="卷型只影响 App 的布局、工具与报告，不改变科目/模块"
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
                  ⚙ 配置
                </button>
                <div class="mt">
                  {enabledCount(s)} 题
                  {s.questions.filter((q) => q.disabled).length > 0
                    ? <span class="off"> · 禁用 {s.questions.filter((q) => q.disabled).length}</span>
                    : null}
                  {sheets.length > 1
                    ? (
                      <span
                        class="x"
                        title="删除工作表"
                        onClick={(e) => { e.stopPropagation(); drop(i) }}
                      >
                        ✕
                      </span>
                    )
                    : null}
                </div>
              </div>
            ))}
          </div>

          <button class="sheet-add" onClick={create}>＋ 工作表</button>

          {configIndex.value !== null
            ? <PaperConfig index={configIndex.value} onClose={() => { configIndex.value = null }} />
            : null}
        </aside>
      )
    }
  },
})
