import { computed, defineComponent, ref, watch } from 'vue'
import { usePanelFocus } from '../../shared/ui/panel-focus'
import type { PropType } from 'vue'
import { moveSheetToSet, ui, PROFILE_LABEL, setSheetConfig, setSheetMetadata, setSheetProfile, state } from '../../store'
import { PAPER_KINDS, PAPER_KIND_LABEL, PAPER_PROFILES } from '../../types'
import EssayConfigurationPane from './EssayConfigurationPane'
import { specObject, specSyntaxError, specText, type SpecObject } from '../../shared/domain/spec'

const MATERIAL_LAYOUTS = [
  ['', '跟随 App 默认'],
  ['inline', '随题内联'],
  ['popup', '弹出材料'],
  ['split', '答题页就地分屏'],
] as const

function isPlainObject(value: unknown): value is SpecObject {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

/**
 * 卷级配置抽屉：卷型 + 常用 configJson 键的结构化表单。
 *
 * 与 SheetBar 的卷型下拉共用同一个 `setSheetProfile`；配置只写本工作表的
 * `configJson`，不改题目、不改科目、不动作答记录。未知键原样保留。
 */
export default defineComponent({
  name: 'PaperConfig',
  props: {
    index: { type: Number, required: true },
    onClose: { type: Function as PropType<() => void>, required: true },
    returnFocus: { type: Function as PropType<() => HTMLElement | null | undefined> },
  },
  setup(props) {
    const drawerRef = ref<HTMLElement | null>(null)
    usePanelFocus(drawerRef, props.onClose, () => !!ui.modal, props.returnFocus)
    const targetId = ref(0)
    const sheet = computed(() => state.paper?.sheets[props.index] ?? null)
    const configOf = (): SpecObject => {
      const raw = sheet.value?.configJson ?? (isPlainObject(sheet.value?.config) ? sheet.value.config : null)
      return specObject(raw) ?? {}
    }
    const config = computed<SpecObject>(configOf)
    const rawDraft = ref(specText(config.value))
    const rawError = ref('')
    const editingRaw = ref(false)
    /** 批量修改：把来源卷种 / 年份 / 地区同步到本组所有卷 */
    const applyToAll = ref(false)

    watch(() => specText(config.value), (value) => {
      if (!editingRaw.value) rawDraft.value = value
    })

    const patch = (fields: SpecObject) => {
      const next: SpecObject = { ...config.value, ...fields }
      for (const key of Object.keys(fields)) {
        const value = fields[key]
        if (value === undefined || value === null || value === '') delete next[key]
      }
      setSheetConfig(props.index, Object.keys(next).length ? next : null)
    }

    const onRaw = (e: Event) => {
      const value = (e.target as HTMLTextAreaElement).value
      rawDraft.value = value
      const error = specSyntaxError(value)
      rawError.value = error
      if (!error) setSheetConfig(props.index, specObject(value))
    }

    const checkbox = (key: string, label: string) => (
      <label class="spec-check">
        <input
          type="checkbox"
          checked={!!config.value[key]}
          onChange={(e) => patch({ [key]: (e.target as HTMLInputElement).checked })}
        />
        <span>{label}</span>
      </label>
    )

    return () => {
      const s = sheet.value
      if (!s) return null
      const chars = typeof config.value.charCount === 'string' ? config.value.charCount : ''
      const layout = typeof config.value.materialLayout === 'string' ? config.value.materialLayout : ''
      const duration = typeof config.value.durationMin === 'number' ? String(config.value.durationMin) : ''
      const total = typeof config.value.totalScore === 'number' ? String(config.value.totalScore) : ''
      const note = typeof config.value.note === 'string' ? config.value.note : ''

      return (
        <div class="drawer-mask" onClick={(e) => { if (e.target === e.currentTarget) props.onClose() }}>
          <aside ref={drawerRef} class={['drawer', s.profile === 'SHENLUN' && 'essay-config-drawer']} role="dialog" aria-modal="true" tabindex={-1} aria-label={`${s.name} 的卷配置`}>
            <div class="drawer-head">
              <b>卷配置</b>
              <span class="mini-hint">{s.name}</span>
              <button class="icon-btn" title="关闭" aria-label="关闭卷配置" data-panel-initial="" onClick={props.onClose}>×</button>
            </div>

            <div class="drawer-body">
              {s.serverGid && state.paper?.publishBase ? (
                <section class="spec-section">
                  <div class="spec-section-head"><b>所属试卷分组</b><span class="mini-hint">当前为 {state.paper.name}</span></div>
                  <select class="select" aria-label="目标试卷分组" value={String(targetId.value)}
                    onChange={e => { targetId.value = Number((e.target as HTMLSelectElement).value) }}>
                    <option value="0">选择目标分组</option>
                    {state.sets.filter(group => group.id > 0 && group.id !== state.paper?.id && !group.archived)
                      .map(group => <option key={group.id} value={String(group.id)}>{group.title}</option>)}
                  </select>
                  <button type="button" class="ghost sm" disabled={!targetId.value || ui.busy || state.dirty}
                    onClick={async () => { if (await moveSheetToSet(props.index, targetId.value)) props.onClose() }}>移动工作表</button>
                  {state.dirty ? <p class="mini-hint">请先发布修改再移动</p> : null}
                </section>
              ) : null}
              <div class="spec-section">
                <div class="spec-section-head"><b>卷型</b><span class="mini-hint">只影响布局、工具与报告</span></div>
                <label class="spec-field">
                  <span>profile</span>
                  <select
                    class="field"
                    value={String(s.profile ?? 'GENERAL')}
                    onChange={(e) => setSheetProfile(props.index, (e.target as HTMLSelectElement).value)}
                  >
                    {PAPER_PROFILES.map((p) => <option value={p}>{PROFILE_LABEL[p]}</option>)}
                  </select>
                </label>
                <div class="mini-hint">改卷型不会批量改题目的科目 / 模块，也不会动作答记录。</div>
              </div>

              {s.profile === 'SHENLUN' && s.serverGid ? <EssayConfigurationPane key={s.serverGid} paperGid={s.serverGid} disabled={state.dirty || ui.busy} /> : null}
              <div class="spec-section">
                <div class="spec-section-head"><b>来源信息</b><span class="mini-hint">只影响筛选与开考默认值</span></div>
                <div class="spec-grid-row">
                  <label class="spec-field">
                    <span>卷种 sourceKind</span>
                    <select
                      class="field"
                      value={String(s.sourceKind ?? 'other')}
                      onChange={(e) => setSheetMetadata(
                        props.index,
                        { sourceKind: (e.target as HTMLSelectElement).value },
                        applyToAll.value,
                      )}
                    >
                      {PAPER_KINDS.map((kind) => <option value={kind}>{PAPER_KIND_LABEL[kind]}</option>)}
                    </select>
                  </label>
                  <label class="spec-field">
                    <span>考试年份 examYear</span>
                    <input
                      class="field"
                      value={String(s.examYear ?? '')}
                      placeholder="如 2024、2024下半年；留空不填"
                      onInput={(e) => setSheetMetadata(
                        props.index,
                        { examYear: (e.target as HTMLInputElement).value },
                        applyToAll.value,
                      )}
                    />
                  </label>
                  <label class="spec-field">
                    <span>考试地区 examRegion</span>
                    <input
                      class="field"
                      value={String(s.examRegion ?? '')}
                      placeholder="如 国考、浙江省考；留空不填"
                      onInput={(e) => setSheetMetadata(
                        props.index,
                        { examRegion: (e.target as HTMLInputElement).value },
                        applyToAll.value,
                      )}
                    />
                  </label>
                </div>
                <label class="spec-check">
                  <input
                    type="checkbox"
                    checked={applyToAll.value}
                    onChange={(e) => { applyToAll.value = (e.target as HTMLInputElement).checked }}
                  />
                  <span>把来源卷种 / 年份 / 地区应用到本组所有卷（批量修改）</span>
                </label>
                <div class="mini-hint">旧卷默认「其他」，不会按卷名猜真题；改元数据不重判历史成绩。</div>
              </div>

              <div class="spec-section">
                <div class="spec-section-head"><b>常用配置</b><span class="mini-hint">写入 configJson</span></div>
                <div class="spec-grid-row">
                  <label class="spec-field">
                    <span>材料布局</span>
                    <select
                      class="field"
                      value={layout}
                      onChange={(e) => patch({ materialLayout: (e.target as HTMLSelectElement).value })}
                    >
                      {MATERIAL_LAYOUTS.map(([value, label]) => <option value={value}>{label}</option>)}
                    </select>
                  </label>
                  <label class="spec-field">
                    <span>字数口径 charCount</span>
                    <select
                      class="field"
                      value={chars || 'including_punctuation'}
                      onChange={(e) => patch({ charCount: (e.target as HTMLSelectElement).value })}
                    >
                      <option value="including_punctuation">含标点</option>
                      <option value="excluding_punctuation">不含标点</option>
                    </select>
                  </label>
                  <label class="spec-field">
                    <span>计数单位 countUnit</span>
                    <select
                      class="field"
                      value={typeof config.value.countUnit === 'string' ? config.value.countUnit : 'chars'}
                      onChange={(e) => patch({
                        countUnit: (e.target as HTMLSelectElement).value === 'words' ? 'words' : undefined,
                      })}
                    >
                      <option value="chars">按字（默认）</option>
                      <option value="words">按英文词（英语卷）</option>
                    </select>
                  </label>
                  <label class="spec-field">
                    <span>默认时长（分钟）</span>
                    <input
                      class="field"
                      type="number"
                      min="0"
                      step="1"
                      value={duration}
                      placeholder="0 = 不限时"
                      onInput={(e) => {
                        const v = (e.target as HTMLInputElement).value.trim()
                        patch({ durationMin: v ? Number(v) : undefined })
                      }}
                    />
                  </label>
                  <label class="spec-field">
                    <span>总分建议</span>
                    <input
                      class="field"
                      type="number"
                      min="0"
                      step="any"
                      value={total}
                      placeholder="留空按题目分值合计"
                      onInput={(e) => {
                        const v = (e.target as HTMLInputElement).value.trim()
                        patch({ totalScore: v ? Number(v) : undefined })
                      }}
                    />
                  </label>
                </div>
                <div class="spec-checks">
                  {checkbox('hardMax', '字数上限硬限制')}
                  {checkbox('allowHandwriting', '允许手写作答（App 端暂未开放）')}
                  {checkbox('calculator', '允许计算器')}
                  {checkbox('scratch', '允许草稿纸')}
                </div>
                <label class="spec-field">
                  <span>卷级说明 note</span>
                  <textarea
                    class="field"
                    rows={2}
                    value={note}
                    placeholder="只给编辑器看的备注，不进 App 卷面"
                    onInput={(e) => patch({ note: (e.target as HTMLTextAreaElement).value })}
                  />
                </label>
              </div>

              <div class="spec-section">
                <div class="spec-section-head"><b>未知配置项</b><span class="mini-hint">原样保留</span></div>
                <div class="mini-hint">
                  {Object.keys(config.value).filter((key) =>
                    !['charCount', 'countUnit', 'hardMax', 'materialLayout', 'allowHandwriting', 'calculator', 'scratch',
                      'durationMin', 'totalScore', 'note'].includes(key),
                  ).join('、') || '暂无'}
                </div>
              </div>

              <details class="spec-raw" open>
                <summary>高级：原始 JSON</summary>
                <textarea
                  class={['field', 'spec-json', rawError.value && 'bad-json']}
                  rows={6}
                  spellcheck={false}
                  value={rawDraft.value}
                  placeholder='如 {"charCount":"excluding_punctuation","hardMax":true}'
                  onFocus={() => { editingRaw.value = true }}
                  onBlur={() => {
                    editingRaw.value = false
                    rawDraft.value = specText(config.value)
                  }}
                  onInput={onRaw}
                />
                <small class={rawError.value ? 'spec-error' : ''}>
                  {rawError.value || '可留空；未知配置项会原样保留。修改随「发布到题库」提交。'}
                </small>
              </details>
            </div>

            <div class="drawer-foot">
              <span class="mini-hint">{s.profile === 'SHENLUN' ? '普通卷配置需发布到题库；申论专用配置在面板独立保存。' : '改完点「发布到题库」才写进题库。'}</span>
              <button class="primary sm" onClick={props.onClose}>完成</button>
            </div>
          </aside>
        </div>
      )
    }
  },
})
