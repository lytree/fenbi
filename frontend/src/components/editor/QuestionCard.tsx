import { defineComponent, onMounted, onUpdated, ref } from 'vue'
import { editorIcon, editorIconLabel } from './EditorActionIcon'
import type { PropType } from 'vue'
import type { Group, Question } from '../../types'
import {
  CHOICE, DIFFICULTY_LEVELS, TYPE_LABEL, TYPE_SHORT, addOption, addQuestion, adoptPreviousMaterial,
  isSelected, toggleSelected, ansSet, ansValues, legacyJudgeChoice, legacyJudgeWarning, currentQuestions,
  isExpanded, localIssues, markDirty, state,
  removeOption, setQuestionType, toggleAnswer,
  toggleExpand, ungroupMaterial, updateQuestion,
} from '../../store'
import { askText, askConfirm } from '../../store'
import { editorDisplayType } from '../../features/editor/paper-store'
import { grow, growAll } from '../../shared/core/util'
import { plain } from '../../shared/render/markdown'
import QTextField from '../common/QTextField'
import { LEVEL1_NAMES, LEVEL_NONE, level1Of, level2NamesOf, level2Of } from '../../shared/domain/xingce'
import LessonEditor from '../lesson/LessonEditor'
import SpecEditor from './SpecEditor'
import MaterialEvidenceEditor from './MaterialEvidenceEditor'
import { hasScoringBasis, scoringBasisLabel } from '../../shared/domain/spec'

/**
 * 一道题的卡片。折叠时只有一行摘要（几百道题也不卡），展开才长出输入框。
 * 材料不在这里编辑——它属于「材料组」，由列表顶部的组头统一改（材料必须逐行重复，
 * 组头改一次等于把组内每道题的材料都改掉，正好对上 App 的卷面派生规则）。
 */
export default defineComponent({
  name: 'QuestionCard',
  props: {
    question: { type: Object as PropType<Question>, required: true },
    index: { type: Number, required: true },
    group: { type: Object as PropType<Group | null>, default: null },
    /** 题目列表里才给拖拽把手：其它视图（材料模式）拖动会和编辑操作打架 */
    sortable: { type: Boolean, default: false },
    focused:Boolean, onUnlink:Function as PropType<()=>void>,
  },
  setup(props) {
    const root = ref<HTMLElement | null>(null)
    const attributes=ref(false)
    const activeOption=ref<string|null>(null)

    const growThis = () => {
      growAll(root.value)
    }
    onMounted(growThis)
    onUpdated(growThis)

    const onHeadClick = (e: MouseEvent) => {
      if ((e.target as HTMLElement).closest('button, input, textarea, select, details, summary, .qgrip')) return
      toggleExpand(props.question._uid)
    }

    const field = (name: keyof Question) => (e: Event) => {
      const el = e.target as HTMLInputElement | HTMLTextAreaElement
      updateQuestion(props.question, name, el.value)
      grow(el as HTMLTextAreaElement)
    }

    async function changeType(e:Event) {
      const select=e.target as HTMLSelectElement
      const q=props.question, prev=q.type, next=select.value as Question['type']
      if(prev===next)return
      select.value=prev
      const destroys=next==='truefalse'&&(q.options.some(o=>o.text.trim())||q.answer.trim())
      if(destroys&&!await askConfirm('切换为判断题？','现有选项将转换为正确 / 错误。A、B 答案对应转换；其他答案需重新核对。请先导出草稿以保留原选项。','确认转换'))return
      setQuestionType(q,next)
      select.value=q.type
    }
    const addMaterial = async () => {
      const text = await askText({
        title: '给这题加材料',
        label: '材料渲染在题干上方：支持 Markdown 表格、图片；同一段材料的多道题要挨在一起',
        value: '',
        rows: 8,
        okText: '用这段材料',
      })
      if (text === null) return
      updateQuestion(props.question, 'material', text)
    }

    return () => {
      const q = props.question
      const open = props.focused || isExpanded(q._uid)
      const issues = localIssues(q)
      const hasError = issues.some((i) => i.level === 'error')
      const hasWarn = !hasError && issues.length > 0
      const optCount = q.options.filter((o) => o.text.trim()).length
      const legacyChoice = legacyJudgeChoice(q)
      const usesChoices = CHOICE.includes(q.type) || legacyChoice
      const legacyWarning = legacyJudgeWarning(q)
      const answers = ansSet(q)
      const group = props.group
      const hasImage = /!\[.*?\]\(/.test(`${q.material}${q.stem}${q.options.map((o) => o.text).join('')}`)

      const typeOptions = (Object.keys(TYPE_LABEL) as (keyof typeof TYPE_LABEL)[]).map((t) => (
        <option value={t} selected={editorDisplayType(q.type) === t}>{TYPE_LABEL[t]}</option>
      ))
      // 行测题型两级：一级取科目（行测·资料分析 → 资料分析），二级取知识点
      const lv1 = level1Of(q)
      const lv2 = level2Of(q)
      const hasTypeTree = !!lv1 || !!lv2
      const lv1ListId = `xc-lv1-${q._uid}`
      const lv2ListId = `xc-lv2-${q._uid}`
      // 折叠态直接标出难度 / 知识点 / 来源年份，不用展开逐个看
      const diff = DIFFICULTY_LEVELS.find((d) => d.value === q.difficulty)
        ?? DIFFICULTY_LEVELS.find((d) => d.label === q.difficulty)
      const sourceYear = [q.source.trim(), q.year.trim()].filter(Boolean).join(' · ')

      return (
        <article
          ref={root}
          class={['qcard', props.focused&&'v2-focused-card', open && 'open', hasError && 'bad', hasWarn && 'warn', q.disabled && 'disabled']}
          data-uid={q._uid}
          onFocusin={() => { state.focused = q._uid }}
        >
          {!props.focused&&<div class="qhead" onClick={onHeadClick}>
            {props.sortable
              ? (
                <span
                  class="qgrip"
                  title="按住拖动调整顺序；拖到材料组头上可并入该材料"
                  draggable={true}
                >⠿</span>
              )
              : null}
            <input type="checkbox" aria-label={`选择第${props.index+1}题`} checked={isSelected(q._uid)}
              onClick={e => e.stopPropagation()} onChange={() => toggleSelected(q._uid)}/>
            <span class="qno">{props.index + 1}</span>
            {hasTypeTree
              ? (
                <>
                  <span class="qtype lv1">{lv1 || LEVEL_NONE}</span>
                  <span class={['qtype', 'lv2', !lv2 && 'none']}>{lv2 || LEVEL_NONE}</span>
                </>
              )
              : <span class={['qtype', q.type]}>{TYPE_SHORT[editorDisplayType(q.type)]}</span>}
            <div class="qsum">
              <div class="stem-preview">
                {q.stem.trim() ? plain(q.stem, 120) : <span class="ph">（题干还没写）</span>}
              </div>
              <div class="qsub">
                {q.answer.trim()
                  ? <span class="ans">答案 {q.answer}</span>
                  : <span class={["ans", hasScoringBasis(q) ? "" : "empty"]}>{hasScoringBasis(q) ? scoringBasisLabel(q) : "待补答案"}</span>}
                {optCount ? <span>{optCount} 选项</span> : null}
                {hasTypeTree ? <span class="chip">{TYPE_SHORT[editorDisplayType(q.type)]}</span> : null}
                {diff ? <span class={['chip', 'diff', `d${diff.value}`]}>{diff.label}</span> : null}
                {!hasTypeTree && q.knowledge.trim()
                  ? <span class="chip" title={q.knowledge.trim()}>{q.knowledge.trim()}</span>
                  : null}
                {sourceYear ? <span class="chip" title="来源 / 年份">{sourceYear}</span> : null}
                {group ? <span class="chip">材料组</span> : null}
                {hasImage ? <span class="chip">有图</span> : null}
                {q.disabled ? <span class="chip off">已隐藏</span> : <span class="chip">显示中</span>}
              </div>
            </div>
            <div class="badges">
              {hasError ? <span class="badge e" title="有错误，发布时会被拦下">!</span> : null}
              {issues.length
                ? <span class="badge w" title={issues[0].message}>{issues.length}</span>
                : null}
            </div>
            <div class="qacts"><button class="ed-icon-only" data-question-menu title={`第${props.index+1}题操作`} aria-label={`第${props.index+1}题操作`}>{editorIcon("more")}</button></div>
          </div>

          }{open
            ? (
              <div class="qbody">
                {props.focused&&<div class="v2-line v4-question-meta"><button onClick={()=>attributes.value=!attributes.value}>属性 {attributes.value?"▴":"▾"}</button><small>{lv1||"未分类"} · {lv2||"未标二级题型"}</small>{!group&&<><button onClick={addMaterial}>＋ 加材料</button>{props.index>0&&(currentQuestions()[props.index-1]?.material||"").trim()&&<button onClick={()=>adoptPreviousMaterial(q)}>沿用上一题材料</button>}</>}</div>}<div class={["row",props.focused&&"v2-prop-row"]} style={props.focused&&!attributes.value?{display:"none"}:undefined}>
                  <label>作答</label>
                  <select
                    class="field small" style="max-width:110px" aria-label="作答类型"
                    onChange={e=>void changeType(e)}
                  >
                    {typeOptions}
                  </select>
                  <label>一级题型</label>
                  <input
                    class="field small" style="max-width:180px" value={q.subject} list={lv1ListId}
                    placeholder="如 言语理解与表达 / 资料分析"
                    onInput={field('subject')}
                  />
                  <label>二级题型</label>
                  <input
                    class="field small" style="max-width:160px" value={q.knowledge} list={lv2ListId}
                    placeholder="如 逻辑填空 / 增长量"
                    onInput={field('knowledge')}
                  />
                  <label>难度</label>
                  <select
                    class="field small" style="max-width:86px" aria-label="难度" value={q.difficulty}
                    onChange={field('difficulty')}
                  >
                    <option value="">未标</option>
                    <option value="1">易</option>
                    <option value="2">中</option>
                    <option value="3">难</option>
                  </select>
                  <datalist id={lv1ListId}>
                    {LEVEL1_NAMES.map((n) => <option value={n} />)}
                  </datalist>
                  <datalist id={lv2ListId}>
                    {level2NamesOf(q.subject).map((n) => <option value={n} />)}
                  </datalist>
                </div>

                {!props.focused&& (group
                  ? (
                    <div class="mgroup">
                      <span class="t">材料组</span>
                      <span>与第 {group.start + 1}–{group.end + 1} 题共用，材料在上面那段里改</span>
                      <span class="grow"></span>
                      <button onClick={() => props.onUnlink ? props.onUnlink() : ungroupMaterial(q)}>移出材料组</button>
                    </div>
                  )
                  : (
                    <div class="mgroup">
                      <span class="t">无材料</span>
                      <span>这题按独立题处理</span>
                      <span class="grow"></span>
                      <button onClick={addMaterial}>＋ 加材料</button>
                      {props.index > 0 && (currentQuestions()[props.index - 1]?.material || '').trim()
                        ? <button onClick={() => adoptPreviousMaterial(q)}>沿用上一题材料</button>
                        : null}
                    </div>
                  ))}

                <div class="row" style="align-items:flex-start">
                  <label style="padding-top:6px">题干</label>
                  <div style="flex:1;min-width:0">
                    <QTextField
                      modelValue={q.stem}
                       responsiveToolbar={props.focused}
                      profile="block"
                      ariaLabel="题干"
                      dataField="stem"
                      paraClass="pv-stem-p"
                      placeholder="题干必填。多段内容直接回车换行；截图可以直接 Ctrl+V 贴进来"
                      onUpdate:modelValue={(value: string) => updateQuestion(q, 'stem', value)}
                    />
                    <span class="mini-hint">图片以 ![](images/…) 保存，发布时换成手机里的绝对路径</span>
                  </div>
                </div>

                {usesChoices?<><div class="opts-head">
                  <span class="lbl">选项</span>
                  <button
                    class={['opt-layout', q.optionLayout === '2x2' && 'on']}
                    title="只改这一题：单列 1×4 / 两列 2×2，手机答题页按这个值排"
                    onClick={() => updateQuestion(q, 'optionLayout', q.optionLayout === '2x2' ? '' : '2x2')}
                  >
                    {q.optionLayout === '2x2' ? '两列 2×2' : '单列 1×4'}
                  </button>
                </div>
                <div class={["opts",props.focused&&"v4-options"]}>
                  {q.options.map((o, index) => (
                    <div class={["opt",props.focused&&activeOption.value===o.key&&"v4-option-active"]} key={o.key}>
                      <button
                        class={['opt-key', answers.includes(o.key) && 'on']}
                        title="点一下设为正确答案"
                        onClick={() => toggleAnswer(q, o.key)}
                      >
                        {o.key}
                      </button>
                      <QTextField
                        modelValue={o.text}
                        profile="inline"
                        compact
                        showToolbar={!props.focused||activeOption.value===o.key}
                        rows={1}
                        ariaLabel={`选项 ${o.key}`}
                        dataField={`option-${index}`}
                        placeholder={`选项 ${o.key} 的内容，可直接粘贴截图`}
                        onUpdate:modelValue={(value: string) => { o.text = value; markDirty() }}
                      />
                      <div class="opt-tools">
                        {props.focused&&<button type="button" class="v4-option-edit ed-icon-only" aria-label={"选项 "+o.key+" 富文本工具"} aria-expanded={activeOption.value===o.key} title="展开或收起图片、公式、分屏和预览工具" onClick={()=>activeOption.value=activeOption.value===o.key?null:o.key}>{editorIcon(activeOption.value===o.key?"collapse":"more")}</button>}
                        {q.options.length > 2
                          ? <button class="ed-icon-only" title="删除该选项" aria-label="删除该选项" onClick={() => removeOption(q, o.key)}>{editorIconLabel("close","✕")}</button>
                          : null}
                      </div>
                    </div>
                  ))}
                </div>
                {!legacyChoice && q.options.length < 8
                  ? <button class="opt-add" data-field="add-option" onClick={() => addOption(q)}>＋ 加一个选项</button>
                  : null}</>:q.options.some(o=>o.text.trim())?<details class="more wb-retained-options"><summary>原选项已保留（当前题型不使用选择项）</summary>{q.options.filter(o=>o.text.trim()).map(o=><p key={o.key}>{o.key}. {o.text}</p>)}</details>:null}

                <div class="ansrow">
                  <span class="lbl">答案</span>
                  {usesChoices
                    ? ansValues(q).map((v) => (
                      <button
                        class={['ans-chip', answers.includes(v) && 'on']}
                        data-field="answer"
                        onClick={() => toggleAnswer(q, v)}
                      >
                        {v}
                      </button>
                    ))
                    : q.type === 'subjective'
                      ? (
                        <div style="flex:1;min-width:0;max-width:820px">
                          <QTextField
                            modelValue={q.answer}
                            profile="reference"
                            rows={2}
                            ariaLabel="主观题参考答案"
                            dataField="answer"
                            placeholder="参考答案支持公式、列表和图片；仅用于展示或人工评分"
                            onUpdate:modelValue={(value: string) => updateQuestion(q, 'answer', value)}
                          />
                        </div>
                      )
                      : (
                        <input
                          class="field" style="max-width:420px" value={q.answer}
                          data-field="answer"
                          placeholder={q.type === 'match'
                            ? '配对答案如 L1=R1;L2=R2，条目在作答规格中声明'
                            : q.type === 'order'
                              ? '排序答案填 JSON id 数组，如 ["A","C","B"]；条目声明在 responseSpec'
                              : '多空用 || 分隔，同一空的备选用 | 分隔'}
                          onInput={field('answer')}
                        />
                      )}
                  {q.type === 'multi' || q.type === 'uncertain'
                    ? <span class="mini-hint">可多选，入库是 A,C</span>
                    : null}
                  {editorDisplayType(q.type) === 'truefalse'
                    ? <span class="mini-hint">入库是 正确 / 错误</span>
                    : null}
                  {q.type === 'match' || q.type === 'order'
                    ? <span class="mini-hint">不使用 A/B/C 选项；结构化条目与答案由 JSON 规格维护</span>
                    : null}
                  {legacyWarning && <span class="mini-hint" role="status">{legacyWarning}</span>}
                  {q.answer
                    ? <button class="ans-clear" onClick={() => updateQuestion(q, 'answer', '')}>清空</button>
                    : null}
                </div>

                <div class="row" style="align-items:flex-start">
                  <label style="padding-top:6px">解析</label>
                  <div style="flex:1;min-width:0">
                    <QTextField
                      modelValue={q.analysis}
                       responsiveToolbar={props.focused}
                      profile="block"
                      ariaLabel="解析"
                      dataField="analysis"
                      placeholder="可以整段留空，之后在 App 里也能补；支持公式、表格和图片"
                      onUpdate:modelValue={(value: string) => updateQuestion(q, 'analysis', value)}
                    />
                  </div>
                </div>

                <LessonEditor question={q} />

                <details class="more">
                  <summary>更多字段（地区 / 来源 / 年份 / 分值 / 得分点）</summary>
                  <div class="grid">
                    <input class="field" value={q.region as string} placeholder="地区" onInput={field('region')} />
                    <input class="field" value={q.source as string} placeholder="来源" onInput={field('source')} />
                    <input class="field" value={q.year as string | number} placeholder="年份" onInput={field('year')} />
                    <input class="field" value={String(q.score ?? '')} placeholder="分值" onInput={field('score')} />
                    <input class="field" value={q.keywords} placeholder="得分点（主观题用 ; 分隔）" onInput={field('keywords')} />
                  </div>
                </details>

                <SpecEditor question={q} />
                <MaterialEvidenceEditor question={q} />

                <div class="qfoot">
                  <button class="ghost sm" onClick={() => addQuestion(props.index)}>在下方插入一题</button>
                  <button class="ghost sm" data-question-menu>更多操作 ⋯</button>
                </div>
              </div>
            )
            : null}
        </article>
      )
    }
  },
})
