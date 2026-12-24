import { ref } from 'vue'
import { expectedBlankCount, matchItems, orderItems, displayOrder, fillAnswerText, responseSpec, type ExamResponse } from '../../features/exam/exam'
import { renderInline } from '../../shared/render/markdown'
import { toast } from '../../features/editor/paper-store'
import type { Question } from '../../types'

const isMulti = (t: string): boolean => t === 'multi' || t === 'uncertain'

// 试答和正式练习共用输入控件，只有调用方能访问会话、写入记录或自动跳题。
export function useAnswerBlock(
  responseOf: (q: Question) => ExamResponse,
  locked: (q: Question) => boolean = () => false,
  onSinglePick?: (q: Question) => void,
) {
  const selectedLeft = ref<Record<number, string>>({})

  const pickOption = (q: Question, key: string) => {
    // 已判题的单选 / 判断不能改答案；多选确认前仍可自由增减。
    if (locked(q)) return
    const r = responseOf(q)
    if (isMulti(q.type)) {
      const set = new Set(r.text ? r.text.split(',').filter(Boolean) : [])
      if (set.has(key)) set.delete(key)
      else set.add(key)
      r.text = [...set].sort().join(',')
    } else {
      r.text = key
      onSinglePick?.(q)
    }
  }

  const setBlank = (q: Question, i: number, value: string) => {
    if (locked(q)) return
    const r = responseOf(q)
    r.blanks[i] = value
    r.text = fillAnswerText(r.blanks)
  }

  const togglePair = (q: Question, left: string) => {
    selectedLeft.value = { ...selectedLeft.value, [q._uid]: selectedLeft.value[q._uid] === left ? '' : left }
  }

  const pairRight = (q: Question, right: string) => {
    const left = selectedLeft.value[q._uid]
    if (!left) {
      toast('先点左边的项，再点右边的项来配对', '')
      return
    }
    const r = responseOf(q)
    for (const [l, value] of Object.entries(r.pairs)) {
      if (value === right) delete r.pairs[l]
    }
    r.pairs[left] = right
    selectedLeft.value = { ...selectedLeft.value, [q._uid]: '' }
  }

  const clearPair = (q: Question, left: string) => {
    const r = responseOf(q)
    delete r.pairs[left]
  }

  const moveOrder = (q: Question, i: number, delta: number) => {
    const r = responseOf(q)
    if(locked(q))return
    const to = i + delta
    const next = displayOrder(q,r)
    if (to < 0 || to >= next.length) return
    const [item] = next.splice(i, 1)
    next.splice(to, 0, item)
    r.order = next
    r.text = ''
  }

  const resetOrder = (q: Question) => {
    if(locked(q))return
    const r=responseOf(q);r.order=[];r.text=''
  }

  const isTF = (q: Question) => q.type === 'truefalse'
  const glyph = (q: Question, key: string): string => {
    if (!isTF(q)) return key
    return key === 'A' ? '✓' : key === 'B' ? '✗' : key
  }

  /* ---------------------------------------------------------- 作答视图 */

  const ChoiceBlock = ({ q }: { q: Question }) => {
    const r = responseOf(q)
    const selected = new Set(r.text.split(',').filter(Boolean).map((x) => x.toUpperCase()))
    const opts = q.options.filter((o) => o.text.trim())
    return (
      <div class={['pv-opts', isMulti(q.type) && 'multi', isTF(q) && 'tf', q.optionLayout === '2x2' && !isTF(q) && 'two'].filter(Boolean).join(' ')}>
        {opts.map((o) => (
          <button
            type="button"
            key={o.key}
            class={['pv-opt', 'exam-opt', selected.has(o.key.toUpperCase()) && 'on']}
            aria-pressed={selected.has(o.key.toUpperCase())}
            disabled={locked(q)}
            onClick={() => pickOption(q, o.key.toUpperCase())}
          >
            <span class="pv-key">{glyph(q, o.key.toUpperCase())}</span>
            <span class="pv-text" innerHTML={renderInline(o.text)}></span>
          </button>
        ))}
      </div>
    )
  }

  const FillBlock = ({ q }: { q: Question }) => {
    const r = responseOf(q)
    const count = expectedBlankCount(q)
    const spec = responseSpec(q)
    const numeric = spec.kind === 'number' || !!spec.number
    if (count <= 1) {
      return (
        <input
          class="exam-input"
          type="text"
          inputmode={numeric ? 'decimal' : undefined}
          value={r.blanks[0] ?? ''}
          placeholder={numeric ? '输入数值（可带单位）' : '输入答案'}
          onInput={(e) => setBlank(q, 0, (e.target as HTMLInputElement).value)}
        />
      )
    }
    return (
      <div class="exam-blanks">
        {Array.from({ length: Math.min(r.blanks.length, count) }, (_, i) => (
          <label class="exam-blank" key={i}>
            <span class="k">第 {i + 1} 空</span>
            <input
              class="exam-input"
              type="text"
              inputmode={numeric ? 'decimal' : undefined}
              value={r.blanks[i] ?? ''}
              onInput={(e) => setBlank(q, i, (e.target as HTMLInputElement).value)}
            />
          </label>
        ))}
        {r.blanks.length < count && (
          <button class="ghost sm" onClick={() => {
            r.blanks = r.blanks.concat(Array(Math.min(count - r.blanks.length, 100)).fill(''))
          }}>继续显示空格（已显示 {r.blanks.length} / {count}）</button>
        )}
      </div>
    )
  }

  const SubjectiveBlock = ({ q }: { q: Question }) => {
    const r = responseOf(q)
    const spec = responseSpec(q)
    const min = Number(spec.minChars)
    const max = Number(spec.maxChars)
    const recommended = Number(spec.recommendedChars)
    const chars = r.text.trim().length
    return (
      <>
        <textarea
          class="exam-textarea"
          rows={6}
          value={r.text}
          placeholder="在这里作答；交卷后主观题由本人评分"
          onInput={(e) => { r.text = (e.target as HTMLTextAreaElement).value }}
        ></textarea>
        <div class="exam-hint">
          已写 {chars} 字
          {Number.isFinite(min) && min > 0 ? ` · 至少 ${min}` : ''}
          {Number.isFinite(max) && max > 0 ? ` · 最多 ${max}` : ''}
          {Number.isFinite(recommended) && recommended > 0 ? ` · 建议 ${recommended}` : ''}
        </div>
      </>
    )
  }

  const MatchBlock = ({ q }: { q: Question }) => {
    const r = responseOf(q)
    const items = matchItems(q)
    if (!items.lefts.length || !items.rights.length) {
      return (
        <textarea
          class="exam-textarea"
          rows={4}
          value={r.text}
          placeholder="每行一组：左项=右项"
          onInput={(e) => { r.text = (e.target as HTMLTextAreaElement).value }}
        ></textarea>
      )
    }
    const used = new Set(Object.values(r.pairs))
    const selected = selectedLeft.value[q._uid] ?? ''
    return (
      <div class="exam-match">
        <div class="exam-match-col">
          {items.lefts.map((left) => (
            <button
              type="button"
              key={left.id}
              class={['exam-match-left', selected === left.id && 'on', r.pairs[left.id] && 'paired']}
              onClick={() => togglePair(q, left.id)}
            >
              <span class="lt" innerHTML={renderInline(left.text)}></span>
              <span class="rt">{r.pairs[left.id] ? `→ ${r.pairs[left.id]}` : '未配对'}</span>
            </button>
          ))}
        </div>
        <div class="exam-match-col">
          {items.rights.map((right) => (
            <button
              type="button"
              key={right.id}
              class="exam-match-right"
              disabled={used.has(right.id)}
              onClick={() => pairRight(q, right.id)}
            >
              <span innerHTML={renderInline(right.text)}></span>
              <i>{right.id}</i>
            </button>
          ))}
        </div>
        {Object.keys(r.pairs).length
          ? (
            <button
              class="link-btn"
              onClick={() => {
                for (const left of Object.keys(r.pairs)) clearPair(q, left)
              }}
            >
              全部清除
            </button>
          )
          : null}
      </div>
    )
  }

  const OrderBlock = ({ q }: { q: Question }) => {
    const r = responseOf(q)
    const items = orderItems(q)
    if (!items.length) {
      return (
        <textarea
          class="exam-textarea"
          rows={4}
          value={r.text}
          placeholder="按顺序填写片段 id，用逗号分隔"
          onInput={(e) => { r.text = (e.target as HTMLTextAreaElement).value }}
        ></textarea>
      )
    }
    const labels = new Map(items.map((x) => [x.id, x.text]))
    const shown=displayOrder(q,r)
    return (
      <div class="exam-order">
        {shown.map((id, i) => (
          <div class="exam-order-row" key={id}>
            <span class="n">{i + 1}</span>
            <span class="t">{labels.get(id) || id}</span>
            <button class="ghost sm" disabled={locked(q) || i === 0} onClick={() => moveOrder(q, i, -1)}>↑</button>
            <button class="ghost sm" disabled={locked(q) || i === shown.length - 1} onClick={() => moveOrder(q, i, 1)}>↓</button>
          </div>
        ))}
        <button class="link-btn" disabled={locked(q)} onClick={()=>{r.order=shown.slice();r.text=''}}>使用当前顺序</button>
        <button class="link-btn" disabled={locked(q)} onClick={() => resetOrder(q)}>恢复题面顺序（未答）</button>
      </div>
    )
  }

  const AnswerBlock = ({ q }: { q: Question }) => {
    if (q.type === 'single' || q.type === 'multi' || q.type === 'uncertain' || q.type === 'truefalse') {
      return <ChoiceBlock q={q} />
    }
    if (q.type === 'fill') return <FillBlock q={q} />
    if (q.type === 'subjective') return <SubjectiveBlock q={q} />
    if (q.type === 'match') return <MatchBlock q={q} />
    if (q.type === 'order') return <OrderBlock q={q} />
    return <SubjectiveBlock q={q} />
  }
  return AnswerBlock
}
