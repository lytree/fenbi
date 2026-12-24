import { defineComponent } from 'vue'
import { dedupeUi, openDedupeHit, runDedupe, state } from '../../store'

/**
 * 题干查重结果。
 *
 * 只给「疑似重复」分组，不自动合并、不自动删题：
 * 用户点「定位」跳回题目，人工判断保留哪一条。
 */
export default defineComponent({
  name: 'DedupePane',
  setup() {
    return () => {
      const result = dedupeUi.result
      return (
        <div class="dedupe-pane" data-dedupe-pane>
          <div class="dp-toolbar">
            <div class="seg sm">
              {(['paper', 'set'] as const).map((scope) => (
                <button
                  class={['seg-btn', dedupeUi.scope === scope && 'on']}
                  onClick={() => {
                    dedupeUi.scope = scope
                    dedupeUi.result = null
                    void runDedupe()
                  }}
                >
                  {scope === 'paper' ? '本卷' : '本组'}
                </button>
              ))}
            </div>
            <label class="spec-field">
              <span>相似度阈值</span>
              <select
                class="field small"
                value={String(dedupeUi.threshold)}
                onChange={(e) => {
                  dedupeUi.threshold = Number((e.target as HTMLSelectElement).value)
                  dedupeUi.result = null
                  void runDedupe()
                }}
              >
                <option value="0.6">0.60（更宽）</option>
                <option value="0.72">0.72（推荐）</option>
                <option value="0.85">0.85（更严）</option>
              </select>
            </label>
            <button class="ghost sm" disabled={dedupeUi.loading} onClick={() => void runDedupe()}>
              {dedupeUi.loading ? '查重中…' : '重新查重'}
            </button>
            <span class="grow"></span>
            <span class="mini-hint">
              {result ? `扫描 ${result.scanned} 题 · 阈值 ${result.threshold}` : ''}
            </span>
          </div>

          {dedupeUi.error
            ? <div class="lesson-notice error" role="alert">{dedupeUi.error}</div>
            : null}

          {!result && !dedupeUi.loading
            ? <div class="sr-empty">选择范围后开始查重；只提示疑似重复，不会自动改题。</div>
            : null}

          {result && result.groups.length === 0
            ? <div class="sr-empty">没有发现相似度超过 {result.threshold} 的题干。</div>
            : null}

          {result && result.groups.length
            ? (
              <div class="dp-groups">
                {result.groups.map((group, gi) => (
                  <section class="dp-group" key={gi}>
                    <div class="dp-group-head">
                      <b>疑似重复组 {gi + 1}</b>
                      <span class="dp-score">{Math.round(group.similarity * 100)}%</span>
                      <span class="mini-hint">{group.items.length} 条</span>
                    </div>
                    {group.items.map((item) => (
                      <div class="dp-item" key={`${item.paperId}-${item.questionId}`}>
                        <div class="dp-item-main">
                          <div class="dp-meta">
                            {item.paperName || '未命名卷'} · 第 {item.position + 1} 题
                          </div>
                          <div class="dp-stem">{item.stem}</div>
                        </div>
                        <button
                          class="ghost sm"
                          disabled={state.paper?.id === undefined}
                          onClick={() => openDedupeHit(item.paperId, item.questionId)}
                        >
                          定位
                        </button>
                      </div>
                    ))}
                  </section>
                ))}
              </div>
            )
            : null}

          <div class="mini-hint">
            查重只读：不合并、不删除、不改答案。定位后请人工确认保留哪一条。
          </div>
        </div>
      )
    }
  },
})
