import PoemBlankAuthor from './PoemBlankAuthor'
import { computed, defineComponent, ref, watch } from 'vue'
import type { PropType } from 'vue'
import type { Question } from '../../types'
import { setQuestionSpec, updateQuestion } from '../../store'
import {
  CHAR_COUNT_MODES, COUNT_UNITS, GRADING_MODES, GRADING_MODE_LABEL, GRID_COLS_MAX, GRID_COLS_MIN,
  INPUT_MODES, RESPONSE_KINDS, RESPONSE_KIND_LABEL, TASK_KINDS, TASK_KIND_LABEL, TOLERANCE_MODES,
  answerBlankCount, gradingSpecIssues, gradingSpecOf, inferResponseKind, isEmptySpec, itemsToSpec,
  patchGradingSpec, patchResponseSpec, responseSpecIssues, responseSpecOf, specItems, specObject,
  specSyntaxError, specText, splitAnswerBlanks, joinAnswerBlanks,
  type SpecItem, type SpecObject,
} from '../../shared/domain/spec'
import QTextField from '../common/QTextField'
import { wordTemplateFor } from '../../shared/domain/longText'

function isPlainObject(value: unknown): value is SpecObject {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function text(value: unknown): string {
  return value === undefined || value === null ? '' : String(value)
}

function numberValue(value: unknown): string {
  return typeof value === 'number' && Number.isFinite(value) ? String(value) : ''
}

/**
 * 结构化作答 / 评分规格编辑器。
 *
 * 表单与「高级：原始 JSON」双向同步：表单只追加/删除已知键，未知键原样保留；
 * 原始 JSON 输入非法时留在文本框里继续改，不会把半截内容写进题目。
 */
export default defineComponent({
  name: 'SpecEditor',
  props: {
    question: { type: Object as PropType<Question>, required: true },
  },
  setup(props) {
    const q = () => props.question
    const responseRaw = computed(() => responseSpecOf(q()))
    const gradingRaw = computed(() => gradingSpecOf(q()))
    const response = computed<SpecObject>(() => specObject(responseRaw.value) ?? {})
    const grading = computed<SpecObject>(() => specObject(gradingRaw.value) ?? {})

    const responseIssues = computed(() => responseSpecIssues(responseRaw.value, q()))
    const gradingIssues = computed(() => gradingSpecIssues(gradingRaw.value))

    /** 空规格 = 旧题，按题型懒推导展示，不强行补齐。 */
    const kind = computed<string>(() => {
      const declared = response.value.kind
      return typeof declared === 'string' && declared ? declared : inferResponseKind(q())
    })

    const items = (key: 'lefts' | 'rights' | 'fragments'): SpecItem[] => specItems(response.value[key])
    const numberSpec = computed<SpecObject>(() =>
      isPlainObject(response.value.number) ? response.value.number : {},
    )
    /** 「继承试卷」= 空值；只有明确选择才写键，避免与卷级默认混淆。 */
    const hardMaxValue = computed(() => typeof response.value.hardMax === 'boolean'
      ? String(response.value.hardMax) : '')
    const countUnitValue = computed(() => text(response.value.countUnit))
    const charCountValue = computed(() => text(response.value.charCount))

    const patch = (fields: SpecObject) => {
      setQuestionSpec(q(), 'responseSpec', patchResponseSpec(responseRaw.value, fields))
    }

    const applyWordTemplate = () => {
      const taskKind = text(response.value.taskKind) || 'general'
      const template = wordTemplateFor(taskKind, q().subject)
      const fields: SpecObject = {
        taskKind,
        minChars: template.minChars,
        maxChars: template.maxChars,
        recommendedChars: template.recommendedChars,
      }
      // 模板未声明计数单位时保持原值/继承，不能借模板把题目显式设置清掉。
      if (template.countUnit) fields.countUnit = template.countUnit
      patch(fields)
    }

    const patchNumber = (fields: SpecObject) => {
      const nextNumber = { ...numberSpec.value, ...fields }
      for (const key of Object.keys(fields)) {
        if (fields[key] === undefined || fields[key] === null || fields[key] === '') delete nextNumber[key]
      }
      // 平铺字段同步写一份：旧读取器与 Excel 模板只认 toleranceAbs / unit 这些。
      const flat: SpecObject = {}
      for (const key of ['toleranceAbs', 'toleranceRel', 'toleranceMode', 'unit', 'unitRequired', 'unitAliases']) {
        if (key in nextNumber) flat[key] = nextNumber[key]
      }
      setQuestionSpec(q(), 'responseSpec', patchResponseSpec(responseRaw.value, {
        number: Object.keys(nextNumber).length ? nextNumber : undefined,
        ...flat,
      }))
    }

    const setItems = (key: 'lefts' | 'rights' | 'fragments', next: SpecItem[]) => {
      patch({ [key]: itemsToSpec(next) })
    }

    const addItem = (key: 'lefts' | 'rights' | 'fragments') => {
      const current = items(key)
      const prefix = key === 'lefts' ? 'L' : key === 'rights' ? 'R' : 'F'
      let n = current.length + 1
      const used = new Set(current.map((item) => item.id))
      while (used.has(`${prefix}${n}`)) n += 1
      setItems(key, [...current, { id: `${prefix}${n}`, text: '' }])
    }

    const updateItem = (key: 'lefts' | 'rights' | 'fragments', index: number, patchItem: Partial<SpecItem>) => {
      const next = items(key).map((item, i) => (i === index ? { ...item, ...patchItem } : item))
      setItems(key, next)
    }

    const removeItem = (key: 'lefts' | 'rights' | 'fragments', index: number) => {
      setItems(key, items(key).filter((_, i) => i !== index))
    }

    const blankIdsText = computed(() => {
      const raw = response.value.blankIds
      return Array.isArray(raw) ? raw.map(String).join(', ') : ''
    })

    // 原始 JSON：编辑中不覆盖用户输入；失焦或表单改动后再同步格式化文本。
    const responseDraft = ref(specText(responseRaw.value))
    const gradingDraft = ref(specText(gradingRaw.value))
    const responseEditing = ref(false)
    const gradingEditing = ref(false)
    const responseDraftError = ref('')
    const gradingDraftError = ref('')

    watch(() => specText(responseRaw.value), (value) => {
      if (!responseEditing.value) responseDraft.value = value
    })
    watch(() => specText(gradingRaw.value), (value) => {
      if (!gradingEditing.value) gradingDraft.value = value
    })

    const onResponseRaw = (e: Event) => {
      const value = (e.target as HTMLTextAreaElement).value
      responseDraft.value = value
      const error = specSyntaxError(value)
      responseDraftError.value = error
      if (!error) setQuestionSpec(q(), 'responseSpec', specObject(value))
    }

    const onGradingRaw = (e: Event) => {
      const value = (e.target as HTMLTextAreaElement).value
      gradingDraft.value = value
      const error = specSyntaxError(value)
      gradingDraftError.value = error
      if (!error) setQuestionSpec(q(), 'gradingSpec', specObject(value))
    }

    // 缺省主观题由人工评分；仅明确保存的旧 auto 才标记为历史设置。
    const grammarMode = computed<string>(() => text(grading.value.mode) || (q().type === 'subjective' ? 'manual' : 'auto'))
    const rubric = computed<SpecItem[]>(() => specItems(grading.value.rubric).map((item, i) => ({
      id: item.id || `dim${i + 1}`,
      text: item.text,
    })))

    const rubricScores = computed<Record<string, string>>(() => {
      const out: Record<string, string> = {}
      const raw = grading.value.rubric
      if (Array.isArray(raw)) {
        raw.forEach((item, i) => {
          if (isPlainObject(item)) {
            const id = typeof item.id === 'string' ? item.id : `dim${i + 1}`
            out[id] = numberValue(item.maxScore)
          }
        })
      }
      return out
    })

    const setRubric = (next: { id: string; text: string; maxScore: string }[]) => {
      const payload = next.map((item) => ({
        id: item.id.trim(),
        text: item.text,
        maxScore: item.maxScore.trim() ? Number(item.maxScore) : undefined,
      }))
      setQuestionSpec(q(), 'gradingSpec', patchGradingSpec(gradingRaw.value, { rubric: payload }))
    }

    const updateRubric = (index: number, fields: Partial<{ id: string; text: string; maxScore: string }>) => {
      const next = rubric.value.map((item, i) => ({
        id: item.id,
        text: item.text,
        maxScore: rubricScores.value[item.id] ?? '',
        ...(i === index ? fields : {}),
      }))
      setRubric(next)
    }

    const templateRubric = () => {
      if (rubric.value.length) return
      const total = Number(q().score)
      if (!Number.isFinite(total) || total <= 0) return
      const kind = text(response.value.taskKind) || 'general'
      const labels: Record<string,string[]> = {
        summary:['要点1（填写具体事实与得分条件）','要点2','要点3','要点4','要点5'],
        analysis:['核心观点','材料依据','逻辑分析','结论表达'],
        countermeasure:['问题定位','对应措施','可行性','表达与条理'],
        application:['文种与格式','内容要点','针对性与可行性','语言表达'],
        essay:['立意与观点','论证与材料','结构与逻辑','语言与规范'],
        translation:['原意完整','关键语义','语言准确'],
        appreciation:['理解与观点','文本证据','表达分析'],
        calculation:['思路与公式','计算过程','结果及单位'],
        proof:['条件与依据','推导完整','结论'],
        general:['关键要点','推理或步骤','表达与结论'],
      }
      const names=labels[kind] ?? labels.general
      const share = Math.floor(total/names.length*100)/100 || total/names.length
      const values=names.map((label,i)=>({id:'point'+(i+1),text:label,maxScore:i===names.length-1?String(Number((total-share*(names.length-1)).toFixed(8))):String(share)}))
      setQuestionSpec(q(), 'gradingSpec', patchGradingSpec(gradingRaw.value, {mode:'rubric', rubric:values.map(v=>({...v,maxScore:Number(v.maxScore)}))}))
    }
    const addRubric = () => {
      const used = new Set(rubric.value.map((item) => item.id))
      let n = rubric.value.length + 1
      while (used.has(`dim${n}`)) n += 1
      setRubric([...rubric.value.map((item) => ({
        id: item.id, text: item.text, maxScore: rubricScores.value[item.id] ?? '',
      })), { id: `dim${n}`, text: '', maxScore: '1' }])
    }

    const removeRubric = (index: number) => {
      setRubric(rubric.value
        .map((item) => ({ id: item.id, text: item.text, maxScore: rubricScores.value[item.id] ?? '' }))
        .filter((_, i) => i !== index))
    }

    const checkbox = (checked: boolean, onChange: (value: boolean) => void, label: string) => (
      <label class="spec-check">
        <input type="checkbox" checked={checked} onChange={(e) => onChange((e.target as HTMLInputElement).checked)} />
        <span>{label}</span>
      </label>
    )

    const numberField = (
      label: string, value: string, onInput: (value: string) => void, step = 'any',
    ) => (
      <label class="spec-field">
        <span>{label}</span>
        <input
          class="field small"
          type="number"
          step={step}
          value={value}
          onInput={(e) => onInput((e.target as HTMLInputElement).value)}
        />
      </label>
    )

    const itemList = (key: 'lefts' | 'rights' | 'fragments', title: string) => {
      const list = items(key)
      return (
        <div class="spec-block">
          <div class="spec-block-head">
            <span>{title}</span>
            <button type="button" class="ghost sm" onClick={() => addItem(key)}>＋ 添加</button>
          </div>
          {list.length
            ? (
              <div class="spec-list">
                {list.map((item, i) => (
                  <div class="spec-list-row" key={`${key}-${i}`}>
                    <input
                      class="field small spec-id"
                      value={item.id}
                      placeholder="id"
                      aria-label={`${title} 第 ${i + 1} 项 id`}
                      onInput={(e) => updateItem(key, i, { id: (e.target as HTMLInputElement).value })}
                    />
                    <QTextField
                      modelValue={item.text}
                      profile="inline"
                      compact
                      rows={1}
                      showDiagnostics={false}
                      ariaLabel={`${title} 第 ${i + 1} 项文本`}
                      onUpdate:modelValue={(value: string) => updateItem(key, i, { text: value })}
                    />
                    <button type="button" class="ghost sm danger-text" onClick={() => removeItem(key, i)}>×</button>
                  </div>
                ))}
              </div>
            )
            : <div class="mini-hint">还没有条目；点「添加」逐项录入，答案引用这些 id。</div>}
        </div>
      )
    }

    return () => {
      const spec = response.value
      const responseKinds = RESPONSE_KINDS.map((k) => (
        <option value={k}>{RESPONSE_KIND_LABEL[k] ?? k}</option>
      ))
      const blanks = splitAnswerBlanks(q().answer)
      const declared = typeof spec.expectedCount === 'number' ? spec.expectedCount : 0
      const actual = answerBlankCount(q().answer)
      const isTextKind = kind.value === 'longText' || kind.value === 'subjective'
        || kind.value === 'text' || kind.value === 'handwriting'

      return (
        <div class="spec-editor" data-spec-editor={q()._uid}>
          <div class="spec-section">
            <div class="spec-section-head">
              <b>作答规格</b>
              {isEmptySpec(responseRaw.value)
                ? <span class="spec-badge">由题型懒推导</span>
                : null}
              <span class="mini-hint">未知字段原样保留</span>
            </div>

            <div class="spec-grid-row">
              <label class="spec-field">
                <span title="kind">作答类型</span>
                <select
                  class="field small"
                  value={kind.value}
                  onChange={(e) => patch({ kind: (e.target as HTMLSelectElement).value })}
                >
                  {responseKinds}
                </select>
              </label>
              {kind.value === 'blanks'
                ? (
                  <>
                    {numberField('expectedCount（空数）', numberValue(spec.expectedCount), (v) => patch({
                      expectedCount: v.trim() ? Number(v) : undefined,
                    }), '1')}
                    <label class="spec-field">
                      <span>空位编号（逗号分隔）</span>
                      <input
                        class="field small"
                        value={blankIdsText.value}
                        placeholder="如 b1, b2"
                        onInput={(e) => {
                          const list = (e.target as HTMLInputElement).value
                            .split(/[,，\s]+/).map((s) => s.trim()).filter(Boolean)
                          patch({ blankIds: list.length ? list : undefined })
                        }}
                      />
                    </label>
                  </>
                )
                : null}
            </div>

            {kind.value === 'blanks'
              ? (
                <div class="spec-block">
                  {q().type==="fill"&&!q().material.trim()&&!spec.poemInline&&!spec.cloze?<PoemBlankAuthor question={q()} onApply={value=>{updateQuestion(q(),"stem",value.masked);updateQuestion(q(),"answer",joinAnswerBlanks(value.answers));patch({version:1,kind:"blanks",expectedCount:value.ids.length,blankIds:value.ids,poemInline:value.poemInline})}}/>:null}
                  <div class="spec-block-head">
                    <span>按空填答案（每行一个空，可含 `|` 分隔的多个可接受写法）</span>
                    <span class={['spec-count', declared > 0 && actual > 0 && declared !== actual && 'bad']}>
                      声明 {declared || '未声明'} 空 · 答案 {actual} 空
                    </span>
                  </div>
                  <textarea
                    class="field"
                    rows={Math.max(3, blanks.length)}
                    spellcheck={false}
                    value={blanks.join('\n')}
                    placeholder={'第一空的答案\n第二空的答案'}
                    onInput={(e) => {
                      const parts = (e.target as HTMLTextAreaElement).value.split(/\r?\n/).map((s) => s.trim())
                      updateQuestion(q(), 'answer', joinAnswerBlanks(parts))
                    }}
                  />
                  <div class="spec-checks">
                    {checkbox(spec.cloze === true, (checked) => patch({
                      cloze: checked ? true : undefined,
                    }), '完形填空（保留完形标识：整卷交卷前可修改，不出分、不揭示答案）')}
                    {spec.cloze===true&&<label class="spec-field"><span>完形候选（可选，每行 空ID|选项ID:文字|选项ID:文字；原文须明确[1]、[2]等编号）</span><textarea class="field small" rows={4} aria-label="完形逐空候选配置" placeholder="b1|a:opens|b:opened" value={Array.isArray(spec.clozeChoices)?spec.clozeChoices.map(row=>{const r=specObject(row);return [r?.blankId??'',...(Array.isArray(r?.options)?r.options.map(o=>{const v=specObject(o);return (v?.id??'')+':'+(v?.text??'')}):[])].join('|')}).join('\n'):''} onChange={e=>{const raw=(e.target as HTMLTextAreaElement).value;patch({clozeChoices:raw.trim()?raw.split(/\r?\n/).map(line=>{const [blankId,...opts]=line.split('|');return {blankId,options:opts.map(x=>{const i=x.indexOf(':');return i<0?{id:x,text:''}:{id:x.slice(0,i),text:x.slice(i+1)}})}}):undefined})}}/></label>}
                  </div>
                </div>
              )
              : null}

            {kind.value === 'number' || Object.keys(numberSpec.value).length
              ? (
                <div class="spec-block">
                  <div class="spec-block-head"><span>数值判分</span><span class="mini-hint">数学 / 资料分析等数值题</span></div>
                  <div class="spec-grid-row">
                    {numberField('绝对容差', numberValue(numberSpec.value.toleranceAbs), (v) => patchNumber({
                      toleranceAbs: v.trim() ? Number(v) : undefined,
                    }))}
                    {numberField('相对容差', numberValue(numberSpec.value.toleranceRel), (v) => patchNumber({
                      toleranceRel: v.trim() ? Number(v) : undefined,
                    }))}
                    <label class="spec-field">
                      <span>容差模式</span>
                      <select
                        class="field small"
                        value={text(numberSpec.value.toleranceMode) || 'abs_or_rel'}
                        onChange={(e) => patchNumber({ toleranceMode: (e.target as HTMLSelectElement).value })}
                      >
                        {TOLERANCE_MODES.map((m) => (
                          <option value={m}>
                            {m === 'abs_or_rel' ? '绝对或相对' : m === 'abs' ? '仅绝对' : '仅相对'}
                          </option>
                        ))}
                      </select>
                    </label>
                    <label class="spec-field">
                      <span>标准单位</span>
                      <input
                        class="field small"
                        value={text(numberSpec.value.unit)}
                        placeholder="如 万元"
                        onInput={(e) => patchNumber({ unit: (e.target as HTMLInputElement).value })}
                      />
                    </label>
                    {checkbox(!!numberSpec.value.unitRequired, (v) => patchNumber({ unitRequired: v }), '必须带单位')}
                  </div>
                  <label class="spec-field">
                    <span>单位别名（每行 别名=标准单位）</span>
                    <textarea
                      class="field small"
                      rows={2}
                      spellcheck={false}
                      value={Object.entries(isPlainObject(numberSpec.value.unitAliases)
                        ? numberSpec.value.unitAliases as SpecObject : {})
                        .map(([alias, target]) => `${alias}=${text(target)}`).join('\n')}
                      placeholder={'元=万元'}
                      onInput={(e) => {
                        const map: Record<string, string> = {}
                        ;(e.target as HTMLTextAreaElement).value.split(/\r?\n/).forEach((line) => {
                          const i = line.indexOf('=')
                          if (i > 0) map[line.slice(0, i).trim()] = line.slice(i + 1).trim()
                        })
                        patchNumber({ unitAliases: Object.keys(map).length ? map : undefined })
                      }}
                    />
                  </label>
                </div>
              )
              : null}

            {isTextKind
              ? (
                <div class="spec-block">
                  <div class="spec-block-head"><span>长文作答</span></div>
                  <div class="spec-grid-row">
                    <label class="spec-field">
                      <span title="taskKind">题目类型</span>
                      <select
                        class="field small"
                        value={text(spec.taskKind) || 'general'}
                        onChange={(e) => patch({ taskKind: (e.target as HTMLSelectElement).value })}
                      >
                        {TASK_KINDS.map((k) => <option value={k}>{TASK_KIND_LABEL[k]} · {k}</option>)}
                      </select>
                    </label>
                    {spec.taskKind==='translation' && <label class="spec-field"><span>翻译分句（可选：每行 ID|题面原句）</span><textarea class="field small" aria-label="翻译分句配置" rows={3} value={Array.isArray(spec.translationSentences)?spec.translationSentences.map(item=>{const v=specObject(item);return (v?.id??'')+'|'+(v?.text??'')}).join('\n'):''} placeholder="s1|第一句原文" onChange={e=>{const raw=(e.target as HTMLTextAreaElement).value;patch({translationSentences:raw.trim()?raw.split(/\r?\n/).map(line=>{const i=line.indexOf('|');return i<0?{id:line,text:''}:{id:line.slice(0,i),text:line.slice(i+1)}}):undefined})}}/></label>}
                    {numberField('最少字数', numberValue(spec.minChars), (v) => patch({ minChars: v.trim() ? Number(v) : undefined }), '1')}
                    {numberField('最多字数', numberValue(spec.maxChars), (v) => patch({ maxChars: v.trim() ? Number(v) : undefined }), '1')}
                    {numberField('建议字数', numberValue(spec.recommendedChars), (v) => patch({
                      recommendedChars: v.trim() ? Number(v) : undefined,
                    }), '1')}
                    <label class="spec-field">
                      <span title="charCount">字数口径</span>
                      <select
                        class="field small"
                        value={charCountValue.value}
                        onChange={(e) => {
                          const value = (e.target as HTMLSelectElement).value
                          patch({ charCount: value ? value : undefined })
                        }}
                      >
                        <option value="">继承试卷</option>
                        {CHAR_COUNT_MODES.map((m) => (
                          <option value={m}>{m === 'including_punctuation' ? '含标点' : '不含标点'}</option>
                        ))}
                      </select>
                    </label>
                    <label class="spec-field">
                      <span title="countUnit">计数单位</span>
                      <select
                        class="field small spec-count-unit"
                        value={countUnitValue.value}
                        onChange={(e) => {
                          const value = (e.target as HTMLSelectElement).value
                          // 明确按字写 countUnit:"chars"，只有「继承试卷」才删除键。
                          patch({ countUnit: value ? value : undefined })
                        }}
                      >
                        <option value="">继承试卷</option>
                        {COUNT_UNITS.map((u) => (
                          <option value={u}>{u === 'words' ? '按英文词' : '按字'}</option>
                        ))}
                      </select>
                    </label>
                    <label class="spec-field">
                      <span title="hardMax">字数上限</span>
                      <select
                        class="field small spec-hard-max"
                        value={hardMaxValue.value}
                        onChange={(e) => {
                          const value = (e.target as HTMLSelectElement).value
                          // 明确「仅提醒」写 hardMax:false；只有「继承试卷」才删除键。
                          patch({ hardMax: value === '' ? undefined : value === 'true' })
                        }}
                      >
                        <option value="">继承试卷</option>
                        <option value="true">阻止超限输入（硬上限）</option>
                        <option value="false">仅提醒，不阻止</option>
                      </select>
                    </label>
                  </div>
                  <div class="spec-row-actions">
                    <button type="button" class="ghost sm spec-word-template" onClick={applyWordTemplate}>按题目类型套用示例字数（可改）</button>
                    <span class="mini-hint">只填充示例值，不强制；英语写作/翻译按词计数（80–120 词仅为示例）；翻译 / 赏析 / 计算 / 证明默认不限制字数。</span>
                  </div>
                  <div class="spec-checks">
                    {INPUT_MODES.map((mode) => {
                      const modes = Array.isArray(spec.inputModes)
                        ? spec.inputModes.map(String)
                        : ['text']
                      return checkbox(modes.includes(mode), (checked) => {
                        const next = checked
                          ? [...new Set([...modes, mode])]
                          : modes.filter((m) => m !== mode)
                        patch({ inputModes: next.length ? next : ['text'] })
                      }, mode === 'handwriting' ? '手写输入（App 端暂未开放作答）' : '文字输入')
                    })}
                    {checkbox(spec.gridPaper === true, (checked) => patch({
                      gridPaper: checked,
                    }), '使用作文格纸')}
                    {spec.gridPaper === true
                      ? numberField(`每行格数（${GRID_COLS_MIN}–${GRID_COLS_MAX}）`, numberValue(spec.gridCols), (v) => patch({
                        gridCols: v.trim() ? Number(v) : undefined,
                      }), '1')
                      : null}
                  </div>
                  <div class="mini-hint">字数上限选「继承试卷」才会跟随卷级设置；选「仅提醒」会明确写 hardMax:false。超过上限默认只提醒、不截断；选「阻止超限输入」后，会使字数超限的整次输入不写入，已超限的旧答案仍可删减。作文格纸仅用于按字计数的中文长文（每行默认 20 格），按英文词计数时不显示。</div>
                </div>
              )
              : null}

            {kind.value === 'match'
              ? (
                <>
                  {itemList('lefts', '左项（lefts）')}
                  {itemList('rights', '右项（rights）')}
                  <div class="mini-hint">{'答案填 JSON，如 [{"leftId":"L1","rightId":"R1"}]；条目 id 必须与这里一致。'}</div>
                </>
              )
              : null}

            {kind.value === 'order'
              ? (
                <>
                  {itemList('fragments', '排序片段（fragments）')}
                  <div class="mini-hint">{'答案填 JSON id 数组，如 ["F2","F1","F3"]；顺序即用户作答。'}</div>
                </>
              )
              : null}

            {kind.value === 'blanks' || isTextKind
              ? (
                <div class="spec-checks">
                  {checkbox(!!spec.caseSensitive, (v) => patch({ caseSensitive: v }), '区分大小写')}
                  {checkbox(spec.ignorePunctuation !== false, (v) => patch({ ignorePunctuation: v }), '忽略标点')}
                </div>
              )
              : null}

            {responseIssues.value.length
              ? (
                <div class="spec-issues" role="alert">
                  {responseIssues.value.map((issue, i) => (
                    <div class={issue.level === 'error' ? 'spec-issue e' : 'spec-issue w'} key={i}>
                      {issue.message}
                    </div>
                  ))}
                </div>
              )
              : null}

            <details class="spec-raw">
              <summary>高级：原始 JSON</summary>
              <textarea
                class={['field', 'spec-json', responseDraftError.value && 'bad-json']}
                data-field="response"
                rows={5}
                spellcheck={false}
                value={responseDraft.value}
                placeholder={'如 {"version":1,"kind":"match","expectedCount":3}'}
                onFocus={() => { responseEditing.value = true }}
                onBlur={() => {
                  responseEditing.value = false
                  responseDraft.value = specText(responseRaw.value)
                }}
                onInput={onResponseRaw}
              />
              <small class={responseDraftError.value ? 'spec-error' : ''}>
                {responseDraftError.value || '可留空；未知字段会原样保留。'}
              </small>
            </details>
          </div>

          <div class="spec-section">
            <div class="spec-section-head">
              <b>评分规格</b>
              {isEmptySpec(gradingRaw.value) ? <span class="spec-badge">由题型懒推导</span> : null}
              <span class="mini-hint">关键词只作提示，不等于最终分</span>
            </div>

            <div class="spec-grid-row">
              <label class="spec-field">
                <span title="mode">评分方式</span>
                <select
                  class="field small"
                  value={grammarMode.value}
                  onChange={(e) => {
                    const mode = (e.target as HTMLSelectElement).value
                    setQuestionSpec(q(), 'gradingSpec', patchGradingSpec(gradingRaw.value, { mode }))
                  }}
                >
                  {GRADING_MODES.map((m) => <option value={m} disabled={q().type==='subjective'&&m==='auto'}>{GRADING_MODE_LABEL[m]} · {m}{q().type==='subjective'&&m==='auto'?'（历史设置，不再自动计分）':''}</option>)}
                </select>
              </label>
              {q().type==='subjective' ? <span class="mini-hint">主观题按整题评分，关键词仅供参考。</span> : checkbox(!!grading.value.keywordHintsOnly, (v) => {
                setQuestionSpec(q(), 'gradingSpec', patchGradingSpec(gradingRaw.value, { keywordHintsOnly: v }))
              }, '关键词仅提示')}
            </div>

            <div class="spec-block">
              <div class="spec-block-head">
                <span>评分细则（可选）</span>
                {!rubric.value.length && <button type="button" class="ghost sm" onClick={templateRubric}>按题型生成空白量表</button>}
                <button type="button" class="ghost sm" onClick={addRubric}>＋ 添加维度</button>
              </div>
              {rubric.value.length > 0 && <div class="ge-rubric-summary">细则满分合计 {Object.values(rubricScores.value).reduce((n,v)=>n+Number(v||0),0)} / {q().score} · 供批改参考，整题建议分不按细则累加。已交卷题目使用原快照。</div>}
              {rubric.value.length
                ? (
                  <div class="spec-list">
                    {rubric.value.map((item, i) => (
                      <div class="spec-list-row" key={`rubric-${i}`}>
                        <input
                          class="field small spec-id"
                          value={item.id}
                          placeholder="id"
                          aria-label={`维度 ${i + 1} id`}
                          onInput={(e) => updateRubric(i, { id: (e.target as HTMLInputElement).value })}
                        />
                        <QTextField
                          modelValue={item.text}
                          profile="inline"
                          compact
                          rows={1}
                          showDiagnostics={false}
                          ariaLabel={`维度 ${i + 1} 说明`}
                          onUpdate:modelValue={(value: string) => updateRubric(i, { text: value })}
                        />
                        <input
                          class="field small spec-score"
                          type="number"
                          step="any"
                          value={rubricScores.value[item.id] ?? ''}
                          placeholder="满分"
                          aria-label={`维度 ${i + 1} 满分`}
                          onInput={(e) => updateRubric(i, { maxScore: (e.target as HTMLInputElement).value })}
                        />
                        <button type="button" class="ghost sm danger-text" onClick={() => removeRubric(i)}>×</button>
                      </div>
                    ))}
                  </div>
                )
                : <div class="mini-hint">参考答案和评分细则均可留空；整题最终分须由人工确认。</div>}
            </div>

            {gradingIssues.value.length
              ? (
                <div class="spec-issues" role="alert">
                  {gradingIssues.value.map((issue, i) => (
                    <div class={issue.level === 'error' ? 'spec-issue e' : 'spec-issue w'} key={i}>
                      {issue.message}
                    </div>
                  ))}
                </div>
              )
              : null}

            <details class="spec-raw">
              <summary>高级：原始 JSON</summary>
              <textarea
                class={['field', 'spec-json', gradingDraftError.value && 'bad-json']}
                data-field="grading"
                rows={4}
                spellcheck={false}
                value={gradingDraft.value}
                placeholder={'如 {"version":1,"mode":"rubric","rubric":[{"id":"d1","text":"观点","maxScore":5}]}'}
                onFocus={() => { gradingEditing.value = true }}
                onBlur={() => {
                  gradingEditing.value = false
                  gradingDraft.value = specText(gradingRaw.value)
                }}
                onInput={onGradingRaw}
              />
              <small class={gradingDraftError.value ? 'spec-error' : ''}>
                {gradingDraftError.value || '可留空；未知字段会原样保留。'}
              </small>
            </details>
          </div>
        </div>
      )
    }
  },
})
