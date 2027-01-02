import {poemProjection} from '../../shared/domain/poem-inline'
import PoemInlineControl from './PoemInlineControl'
import {clozeChoices,compatibleClozeValues} from '../../shared/domain/cloze-choices'
import {fillResponseBlanks} from '../../features/exam/exam'
import ClozeChoiceControl from './ClozeChoiceControl'
import TranslationSentenceControl, {canTranslateBySentence} from './TranslationSentenceControl'
import { ref } from 'vue'
import { clozeStatusText, exam, expectedBlankCount, isClozeQuestion, matchItems, gapScratchFor, updateGapScratch, fillAnswerText, responseSpec, type ExamResponse } from '../../features/exam/exam'
import { renderInline } from '../../shared/render/markdown'
import { isJudgeQuestionType } from '../../shared/render/qview'
import { toast } from '../../features/editor/paper-store'
import type { Question } from '../../types'
import {
  DEFAULT_PAPER_TEXT_CONFIG, acceptsLongTextEdit, longTextBasis, longTextHint, longTextLimitsText,
  longTextRulesFor, longTextStatus, longTextUnit, longTextWarning, type PaperTextConfig,
} from '../../shared/domain/longText'
import {
  englishBlankPlaceholder, englishInputAttrs, englishJudgeHint, englishWritingPlaceholder, isEnglishQuestion,
} from '../../shared/domain/englishInput'
import { numberInputMode, numberInputPlaceholder } from '../../shared/domain/numberInput'
import { isLongTextKind } from '../../shared/domain/spec'
import GridPaperTextarea from './GridPaperTextarea'
import OrderAnswerControl from './OrderAnswerControl'
import SevenGapAnswerControl from './SevenGapAnswerControl'
import {assignOrdinaryPair,clearOrdinaryPair,matchedLabel,occupiedBy,ordinaryMatchCompatible} from '../../shared/domain/ordinary-match'

const isMulti = (t: string): boolean => t === 'multi' || t === 'uncertain'

// 正式练习使用的输入控件，只有调用方能访问会话、写入记录或自动跳题。
export function useAnswerBlock(
  responseOf: (q: Question) => ExamResponse,
  locked: (q: Question) => boolean = () => false,
  onSinglePick?: (q: Question) => void,
  paperTextConfig: PaperTextConfig = DEFAULT_PAPER_TEXT_CONFIG,
) {
  const selectedLeft = ref<Record<number, string>>({})
  const blankFocus = ref<Record<number, number>>({})
  const blankRefs = new Map<number, (HTMLInputElement | null)[]>()

  const setBlankRef = (q: Question, i: number, el: HTMLInputElement | null) => {
    const list = blankRefs.get(q._uid) ?? []
    list[i] = el
    blankRefs.set(q._uid, list)
  }

  const focusBlank = (q: Question, i: number) => {
    const target = blankRefs.get(q._uid)?.[i]
    if (!target) return
    blankFocus.value = { ...blankFocus.value, [q._uid]: i }
    target.focus()
  }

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
    if(locked(q))return
    selectedLeft.value = { ...selectedLeft.value, [q._uid]: selectedLeft.value[q._uid] === left ? '' : left }
  }

  const pairRight = (q: Question, right: string) => {
    if(locked(q))return
    const left = selectedLeft.value[q._uid]
    if (!left) {
      toast('先点左边的项，再点右边的项来配对', '')
      return
    }
    if(!assignOrdinaryPair(matchItems(q),responseOf(q),left,right))return
    selectedLeft.value = { ...selectedLeft.value, [q._uid]: '' }
  }

  const clearPair = (q: Question, left?: string) => {
    if(locked(q)||!clearOrdinaryPair(matchItems(q),responseOf(q),left))return
    selectedLeft.value={...selectedLeft.value,[q._uid]:''}
  }

  const isTF = (q: Question) => isJudgeQuestionType(q.type)
  const glyph = (q: Question, key: string): string => {
    if (!isTF(q)) return key
    return key === 'A' ? '✓' : key === 'B' ? '✗' : key
  }

  /* ---------------------------------------------------------- 作答视图 */

  const longTextBlock = (
    q: Question,
    current: string,
    setValue: (value: string) => void,
    opts: { ariaLabel?: string; labelBase?: string; placeholder?: string; minRows?: number } = {},
  ) => {
    const rules = longTextRulesFor(q, paperTextConfig)
    const status = longTextStatus(rules, current)
    const limits = longTextLimitsText(rules)
    const hint = longTextHint(rules)
    const warning = longTextWarning(rules, status)
    const english = isEnglishQuestion(q, exam.paperProfile)
    const unit = longTextUnit(rules)
    const attrs = englishInputAttrs(english)
    const placeholder = english
      ? englishWritingPlaceholder()
      : opts.placeholder ?? (rules.mathTask ? '在此输入解答或证明步骤' : '在此输入作答内容')
    const ariaLabel = opts.ariaLabel ?? `${opts.labelBase ?? '长文'}答案 ${limits || hint}`.trim()
    const commit = (candidate: string, el?: HTMLTextAreaElement | null) => {
      if (!locked(q) && !acceptsLongTextEdit(current, candidate, rules)) {
        toast(`已达字数上限 ${rules.maxChars} ${unit}，本次输入未写入；请先精简`, '')
        if (el) el.value = current
        return
      }
      setValue(candidate)
    }
    return (
      <>
        <div class="exam-writing-hint">{hint}</div>
        {limits && <div class="exam-writing-limits">{limits}</div>}
        {rules.gridPaper
          ? (
            <GridPaperTextarea
              modelValue={current}
              cols={rules.gridCols}
              disabled={locked(q)}
              ariaLabel={ariaLabel}
              placeholder={placeholder}
              plainClass="exam-textarea"
              inputAttrs={attrs}
              minRows={Math.max(8, opts.minRows ?? 12)}
              onInput={(value: string, el: HTMLTextAreaElement) => commit(value, el)}
            />
          )
          : (
            <textarea
              {...attrs}
              class="exam-textarea"
              rows={opts.minRows ?? (rules.mathTask ? 5 : 6)}
              value={current}
              disabled={locked(q)}
              placeholder={placeholder}
              aria-label={ariaLabel}
              onInput={(e) => commit((e.target as HTMLTextAreaElement).value, e.target as HTMLTextAreaElement)}
            ></textarea>
          )}
        <div class="exam-hint">
          已写 {status.count} {unit} · {longTextBasis(rules)}
          {rules.minChars > 0 ? ` · 至少 ${rules.minChars}` : ''}
          {rules.maxChars > 0 ? ` · 最多 ${rules.maxChars}` : ''}
          {rules.recommendedChars > 0 ? ` · 建议 ${rules.recommendedChars}` : ''}
        </div>
        {warning ? <div class="exam-writing-warning" role="status">{warning}</div> : null}
      </>
    )
  }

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
    const projection=clozeChoices(spec,q),values=fillResponseBlanks(r)
    const poem=poemProjection(spec,q);if(poem&&!exam.submitted)return <PoemInlineControl key={q._uid} projection={poem} values={values} locked={locked(q)} onPick={(i,value)=>{if(!locked(q)){r.blanks=values.slice();while(r.blanks.length<poem.ids.length)r.blanks.push("");setBlank(q,i,value)}}}/>
    if(projection&&compatibleClozeValues(projection,values)&&!exam.submitted)return <ClozeChoiceControl key={q._uid} projection={projection} values={values} locked={locked(q)} onPick={(i,value)=>{if(!locked(q)){r.blanks=values.slice();while(r.blanks.length<projection.blanks.length)r.blanks.push('');setBlank(q,i,value)}}}/>
    const numeric = spec.kind === 'number' || !!spec.number
    if (isLongTextKind(spec.kind)) {
      const current = r.blanks[0] ?? r.text
      return longTextBlock(q, current, (value) => setBlank(q, 0, value), {
        ariaLabel: '长文填空',
        placeholder: '在此输入作答内容',
        minRows: 6,
      })
    }
    const english = isEnglishQuestion(q, exam.paperProfile)
    const judgeHint = english ? englishJudgeHint(spec) : ''
    const clozeStatus = isClozeQuestion(q) && !exam.submitted ? clozeStatusText(q, r) : ''
    if (count <= 1) {
      return (
        <>
          <input
            class="exam-input"
            type="text"
            {...englishInputAttrs(english)}
            inputmode={numeric ? numberInputMode(spec) : undefined}
            value={r.blanks[0] ?? ''}
            disabled={locked(q)}
            placeholder={numeric ? numberInputPlaceholder(spec) : english ? englishBlankPlaceholder(numeric) : '输入答案'}
            onInput={(e) => setBlank(q, 0, (e.target as HTMLInputElement).value)}
          />
          {english && judgeHint ? <div class="exam-input-hint">{judgeHint}</div> : null}
          {clozeStatus ? <div class="le-cloze-status" role="status">{clozeStatus}</div> : null}
        </>
      )
    }
    const shown = Math.min(r.blanks.length, count)
    const active = Math.min(Math.max(blankFocus.value[q._uid] ?? 0, 0), Math.max(shown - 1, 0))
    return (
      <div class="exam-blanks">
        {Array.from({ length: shown }, (_, i) => (
          <label class="exam-blank" key={i}>
            <span class="k">第 {i + 1} 空</span>
            <input
              class="exam-input"
              type="text"
              {...englishInputAttrs(english)}
              inputmode={numeric ? numberInputMode(spec) : undefined}
              enterkeyhint={i < shown - 1 ? 'next' : 'done'}
              value={r.blanks[i] ?? ''}
              disabled={locked(q)}
              aria-label={`第 ${i + 1} 空答案`}
              placeholder={numeric ? numberInputPlaceholder(spec) : english ? englishBlankPlaceholder(numeric) : ''}
              ref={(el: HTMLInputElement | null) => setBlankRef(q, i, el)}
              onFocus={() => { blankFocus.value = { ...blankFocus.value, [q._uid]: i } }}
              onKeydown={(e) => {
                if (e.key === 'Enter' && i < shown - 1) {
                  e.preventDefault()
                  focusBlank(q, i + 1)
                }
              }}
              onInput={(e) => setBlank(q, i, (e.target as HTMLInputElement).value)}
            />
          </label>
        ))}
        <div class="exam-blank-nav" role="group" aria-label="空位切换">
          <button type="button" class="ghost sm" disabled={active <= 0} onClick={() => focusBlank(q, active - 1)}>上一空</button>
          <button type="button" class="ghost sm" disabled={active >= shown - 1} onClick={() => focusBlank(q, active + 1)}>下一空</button>
        </div>
        {r.blanks.length < count && (
          <button class="ghost sm" onClick={() => {
            r.blanks = r.blanks.concat(Array(Math.min(count - r.blanks.length, 100)).fill(''))
          }}>继续显示空格（已显示 {r.blanks.length} / {count}）</button>
        )}
        {english && judgeHint ? <div class="exam-input-hint">{judgeHint}</div> : null}
        {clozeStatus ? <div class="le-cloze-status" role="status">{clozeStatus}</div> : null}
      </div>
    )
  }

  const SubjectiveBlock = ({ q }: { q: Question }) => {
    const r = responseOf(q)
    if(canTranslateBySentence(q,r.text))return <TranslationSentenceControl question={q} value={r.text} config={paperTextConfig} locked={locked(q)} onInput={value=>{if(!locked(q))r.text=value}}/>
    return longTextBlock(q, r.text, (value) => { r.text = value }, {
      labelBase: '主观',
      placeholder: '在此输入作答内容',
    })
  }

  const MatchBlock = ({ q }: { q: Question }) => {
    const scratch=gapScratchFor(q);if(scratch&&!locked(q))return <SevenGapAnswerControl question={q} response={responseOf(q)} scratch={scratch} locked={locked(q)} onScratch={v=>updateGapScratch(q,v)}/>
    const r = responseOf(q)
    const items = matchItems(q)
    if (!ordinaryMatchCompatible(items,r)) {
      return (
        <textarea
          class="exam-textarea"
          rows={4}
          value={r.text||Object.entries(r.pairs).map(([l,v])=>l+"="+v).join(";")} disabled={locked(q)} aria-label="配对文字作答"
          placeholder="每行一组：左项=右项"
          onInput={(e) => { if(!locked(q)){r.pairs={};r.text = (e.target as HTMLTextAreaElement).value} }}
        ></textarea>
      )
    }
    // The occupied right item remains selectable for explicit reassignment.
    const selected = selectedLeft.value[q._uid] ?? ''
    return (
      <div class="exam-match">
        <div class="exam-match-col">
          {items.lefts.map((left) => (
            <button
              type="button"
              key={left.id}
              class={['exam-match-left', selected === left.id && 'on', r.pairs[left.id] && 'paired']} disabled={locked(q)} aria-pressed={selected===left.id}
              onClick={() => togglePair(q, left.id)}
            >
              <span class="lt" innerHTML={renderInline(left.text)}></span>
              <span class="rt">{r.pairs[left.id] ? `→ ${matchedLabel(items.rights,r.pairs[left.id])}` : '未配对'}</span>
            </button>
          ))}
        </div>
        <div class="exam-match-col">
          {items.rights.map((right) => {
            const owner=occupiedBy(r,right.id)
            return <button type="button" key={right.id} class={['exam-match-right',owner&&'is-used']} disabled={locked(q)} onClick={()=>pairRight(q,right.id)}>
              <span innerHTML={renderInline(right.text)}></span>
              {owner&&<small>已用于 {matchedLabel(items.lefts,owner)}{locked(q)?'':'，可改配'}</small>}
            </button>
          })}
        </div>
        <div class="exam-match-footer">
          <button type="button" class="link-btn exam-match-unpair" disabled={locked(q)||!r.pairs[selected]} onClick={()=>clearPair(q,selected)}>解除选中配对</button>
          <button type="button" class="link-btn exam-match-clear" disabled={locked(q)||!Object.keys(r.pairs).length} onClick={()=>clearPair(q)}>全部清除</button>
        </div>
      </div>
    )
  }

  const OrderBlock=({q}:{q:Question})=><OrderAnswerControl question={q} response={responseOf(q)} locked={locked(q)}/>

  const AnswerBlock = ({ q }: { q: Question }) => {
    if (q.type === 'single' || q.type === 'multi' || q.type === 'uncertain' || isTF(q)) {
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
