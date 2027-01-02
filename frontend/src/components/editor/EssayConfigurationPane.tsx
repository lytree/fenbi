import { defineComponent, ref } from 'vue'
import { loadServerSession, request } from '../../shared/api/server-api'
import './essay-configuration.scss'

type Material = { gid: string; revision: number; title: string; paragraphIds: string[]; paragraphs?: { id: string; text: string }[] }
type Point = { id: string; text: string; maxCentipoints: number }
type ConfigQuestion = { gid: string; revision: number; kind: string; materialGids: string[]; minWords: number; maxWords: number; fullCentipoints: number; rubric?: Point[]; referenceAnswers?: string[]; formatHint?: string; answerFormat?: "notice-v1"|null }
type Config = { gid: string; revision: number; durationMinutes: number; materials: Material[]; questions: ConfigQuestion[] }
type Question = { gid: string; rev: number; position: number; type: string; score: number; stem: string }
type Issue = { questionGid?: string; position?: number; field: string; code: string }
type State = { draftRev: number; paperRev: number; paperContentRev: number; durationMinutes: number; configuration?: Config | null; stale: boolean; publishedRevision?: number | null; publishedStale: boolean; readyToPublish: boolean; issues: Issue[]; questions: Question[] }
const kinds = [['', '请选择题型'], ['summary', '归纳概括'], ['analysis', '综合分析'], ['countermeasure', '提出对策'], ['application', '贯彻执行'], ['essay', '文章写作']]
const value = (e: Event) => (e.target as HTMLInputElement).value
const numberValue = (e: Event, blank = 0) => value(e) === '' ? blank : Number(value(e))
const clone = <T,>(x: T): T => JSON.parse(JSON.stringify(x))
const gid = () => crypto.randomUUID()
const initialQuestion = (q: Question): ConfigQuestion => ({
  gid: q.gid, revision: q.rev, kind: '', materialGids: [], minWords: -1, maxWords: 0,
  fullCentipoints: Math.round(q.score * 100), rubric: [], referenceAnswers: [],
})
const issueLabel: Record<string, string> = {
  INVALID_MATERIALS: '请添加并完善材料',
  INVALID_MATERIAL_VERSION: '材料标题或段落标识无效',
  INVALID_PARAGRAPH_BODY: '材料段落正文或顺序无效',
  MISSING_PARAGRAPH_BODY: '请补齐材料正文',
  MISSING_KIND: '请选择申论题型',
  INVALID_MATERIAL_LINK: '请选择有效的关联材料',
  INVALID_WORD_LIMIT: '请输入有效的字数上下限',
  INVALID_ANSWER_FORMAT: '仅应用文可启用通知四栏格式',
  INVALID_FULL_SCORE: '满分无效',
  INVALID_RUBRIC: '选填的评分点须有效，且分值合计不超过满分',
  INVALID_REFERENCE: '选填的参考答案不能只有空白',
  NOT_SUBJECTIVE: '试卷含非主观题，不可发布申论配置',
  MISSING_QUESTION_CONFIGURATION: '题目未配置',
  QUESTION_VERSION_CHANGED: '题面版本已变化，请核对',
  QUESTION_SCORE_MISMATCH: '配置满分与题面满分不一致',
  QUESTION_NOT_IN_PAPER: '题目已不在当前试卷',
  INVALID_DURATION: '请填写有效的模拟时长',
}
export default defineComponent({
  name: 'EssayConfigurationPane',
  props: { paperGid: { type: String, required: true }, disabled: Boolean },
  setup(props) {
    const opened = ref(false)
    const loading = ref(false)
    const error = ref('')
    const info = ref('')
    const remote = ref<State | null>(null)
    const draft = ref<Config | null>(null)
    const dirty = ref(false)
    const reviewed = ref(false)
    const touched = new Set<string>()
    const path = () => '/v1/editor/papers/' + encodeURIComponent(props.paperGid) + '/essay'
    const call = <T,>(suffix: string, method?: string, payload?: unknown) => {
      const session = loadServerSession()
      if (!session) throw new Error('请登录中心服务')
      return request<T>(session, path() + suffix, method ? {
        method, headers: { 'content-type': 'application/json' }, body: JSON.stringify(payload),
      } : undefined)
    }
    const change = () => { dirty.value = true; info.value = '' }
    const materialChange = (m: Material) => {
      if (!touched.has(m.gid)) { m.revision++; touched.add(m.gid) }
      m.paragraphIds = (m.paragraphs ?? []).map(p => p.id)
      change()
    }
    const load = async () => {
      if (props.disabled || loading.value) return
      opened.value = true; loading.value = true; error.value = ''; info.value = ''
      try {
        const r = await call<State>('/configuration')
        remote.value = r
        draft.value = r.configuration ? clone(r.configuration) : {
          gid: props.paperGid, revision: r.paperContentRev, durationMinutes: r.durationMinutes || 0,
          materials: [], questions: r.questions.map(initialQuestion),
        }
        reviewed.value = !r.stale
        dirty.value = false; touched.clear()
      } catch (e) { error.value = e instanceof Error ? e.message : '读取配置失败' }
      finally { loading.value = false }
    }
    const rebase = () => {
      if (!draft.value || !remote.value) return
      const d = draft.value, r = remote.value
      d.revision = r.paperContentRev
      d.questions = r.questions.map(q => {
        const prev = d.questions.find(x => x.gid === q.gid)
        return prev ? { ...prev, revision: q.rev, fullCentipoints: Math.round(q.score * 100) } : initialQuestion(q)
      })
      reviewed.value = true; change()
    }
    const save = async () => {
      const d = draft.value, r = remote.value
      if (!d || !r || !reviewed.value || props.disabled || loading.value) return
      loading.value = true; error.value = ''; info.value = ''
      try {
        const response = await call<{ draftRev: number; readyToPublish: boolean; issues: Issue[] }>('/configuration', 'PUT', {
          schemaVersion: 1, baseRev: r.paperRev, baseDraftRev: r.draftRev, configuration: d,
        })
        r.draftRev = response.draftRev; r.issues = response.issues; r.readyToPublish = response.readyToPublish
        r.stale = false; dirty.value = false; touched.clear(); info.value = '配置已保存。'
      } catch (e) { error.value = e instanceof Error ? e.message : '保存失败' }
      finally { loading.value = false }
    }
    const publish = async () => {
      const r = remote.value
      if (!r || !r.readyToPublish || dirty.value || props.disabled || loading.value || r.stale) return
      loading.value = true; error.value = ''; info.value = ''
      try {
        const result = await call<{ publishedRevision: number }>('/publish', 'POST', {
          schemaVersion: 1, baseRev: r.paperRev, baseDraftRev: r.draftRev,
        })
        r.publishedRevision = result.publishedRevision; r.publishedStale = false
        info.value = '申论配置快照已发布；正式训练入口尚未开放。'
      } catch (e) { error.value = e instanceof Error ? e.message : '发布失败' }
      finally { loading.value = false }
    }
    const shift = (a: string[], i: number, direction: number) => {
      const j = i + direction
      if (j < 0 || j >= a.length) return
      const previous = a[i]; a[i] = a[j]; a[j] = previous; change()
    }
    return () => {
      const d = draft.value, r = remote.value
      const locked = loading.value || props.disabled
      return <section class="spec-section essay-configuration" aria-label="申论专用配置">
        <div class="spec-section-head"><b>申论专用配置</b><span class="mini-hint">与普通卷配置分开保存</span></div>
        {!opened.value ? <button type="button" class="ghost sm" disabled={locked} onClick={load}>配置申论训练</button> : null}
        {props.disabled ? <p class="mini-hint">请先发布普通题面修改，再维护申论配置。</p> : null}
        {error.value ? <p role="alert" class="spec-error">{error.value}</p> : null}
        {info.value ? <p role="status">{info.value}</p> : null}
        {opened.value && !d ? <button type="button" class="ghost sm" disabled={locked} onClick={load}>重新加载</button> : null}
        {d && r ? <>
          <p class="mini-hint">草稿 v{r.draftRev} · {r.publishedRevision ? '快照 v' + r.publishedRevision + (r.publishedStale ? '（旧题面）' : '') : '尚未发布'}。参考答案、评分点均独立选填；只在交卷后评分。</p>
          {r.stale && !reviewed.value ? <><p role="alert">试卷内容已变化。请核对当前题面、材料和题型，确认后再将旧配置绑定到当前版本。</p>
            <button type="button" class="ghost sm" disabled={locked} onClick={rebase}>核对后绑定当前题面</button></> : null}
          <fieldset disabled={locked}>
            <legend>材料与时长</legend>
            <label class="spec-field"><span>整卷模拟时长（分钟）</span><input class="field" type="number" min="1" max="360" value={d.durationMinutes || ''} onInput={e => { d.durationMinutes = numberValue(e); change() }} /></label>
            {d.materials.map((m, i) => <div class="spec-section" key={m.gid}>
              <label class="spec-field"><span>材料 {i + 1} 标题</span><input class="field" value={m.title} onInput={e => { m.title = value(e); materialChange(m) }} /></label>
              {(m.paragraphs ?? []).map((p, j) => <div key={p.id}>
                <label class="spec-field"><span>第 {j + 1} 段</span><textarea class="field" rows={3} value={p.text} onInput={e => { p.text = value(e); materialChange(m) }} /></label>
                <button type="button" class="ghost sm" onClick={() => { m.paragraphs!.splice(j, 1); materialChange(m) }}>删除段落</button>
              </div>)}
              <button type="button" class="ghost sm" onClick={() => { (m.paragraphs ??= []).push({ id: gid(), text: '' }); materialChange(m) }}>添加段落</button>
              <button type="button" class="ghost sm" onClick={() => { d.materials.splice(i, 1); for (const q of d.questions) q.materialGids = q.materialGids.filter(id => id !== m.gid); change() }}>删除材料</button>
            </div>)}
            <button type="button" class="ghost sm" onClick={() => { const id = gid(); touched.add(id); d.materials.push({ gid: id, revision: 1, title: '', paragraphIds: [], paragraphs: [] }); change() }}>添加材料</button>
          </fieldset>
          <fieldset disabled={locked}>
            <legend>逐题人工配置</legend>
            {r.questions.map(a => {
              const q = d.questions.find(x => x.gid === a.gid)
              return <div class="spec-section" key={a.gid}>
                <p><b>第 {a.position + 1} 题 · {a.score} 分</b> {a.stem}</p>
                {!q ? <p class="spec-error">未配置，请先核对并绑定当前题面。</p> : <>
                  <label class="spec-field"><span>申论题型</span><select class="field" value={q.kind} onChange={e => { q.kind = value(e); if(q.kind!=="application")q.answerFormat=null; change() }}>{kinds.map(([key, label]) => <option value={key}>{label}</option>)}</select></label>
                  {(q.kind==='application'||q.formatHint!==undefined)?<label class="spec-field"><span>公开格式要求（选填，不包含答案）</span><textarea class="field" aria-label="公开格式要求" maxlength={500} rows={3} value={q.formatHint??''} placeholder="例如：通知标题、正文、落款、日期（由出题人确定）" onInput={e=>{const v=value(e);if(v.trim())q.formatHint=v;else delete q.formatHint;change()}}/></label>:null}
                  {q.kind==="application"?<label class="spec-field"><span>答案输入格式</span><select class="field" aria-label="答案输入格式" value={q.answerFormat??""} onChange={e=>{q.answerFormat=value(e)==="notice-v1"?"notice-v1":null;change()}}><option value="">普通文本</option><option value="notice-v1">通知四栏（标题、称谓、正文、落款）</option></select></label>:null}
                  <div class="spec-grid-row">
                    <label class="spec-field"><span>最少字数</span><input class="field" type="number" min="0" value={q.minWords < 0 ? '' : q.minWords} onInput={e => { q.minWords = numberValue(e, -1); change() }} /></label>
                    <label class="spec-field"><span>最多字数</span><input class="field" type="number" min="1" value={q.maxWords || ''} onInput={e => { q.maxWords = numberValue(e); change() }} /></label>
                  </div>
                  <p>关联材料（按顺序）</p>
                  {q.materialGids.map((id, i) => <div key={id}>
                    <span>{i + 1}. {d.materials.find(m => m.gid === id)?.title || '材料未找到'}</span>
                    <button type="button" class="ghost sm" aria-label={'上移材料 ' + (i + 1)} disabled={i === 0} onClick={() => shift(q.materialGids, i, -1)}>↑</button>
                    <button type="button" class="ghost sm" aria-label={'下移材料 ' + (i + 1)} disabled={i === q.materialGids.length - 1} onClick={() => shift(q.materialGids, i, 1)}>↓</button>
                    <button type="button" class="ghost sm" onClick={() => { q.materialGids.splice(i, 1); change() }}>移除</button>
                  </div>)}
                  <select class="field" value="" aria-label="添加关联材料" onChange={e => { if (value(e)) q.materialGids.push(value(e)); change(); (e.target as HTMLSelectElement).value = '' }}>
                    <option value="">添加关联材料</option>
                    {d.materials.filter(m => !q.materialGids.includes(m.gid)).map(m => <option value={m.gid}>{m.title || '未命名材料'}</option>)}
                  </select>
                  <p>参考答案（选填）</p>
                  {(q.referenceAnswers ?? []).map((answer, i) => <div key={i}>
                    <label class="spec-field"><span>参考答案 {i + 1}</span><textarea class="field" rows={3} value={answer} onInput={e => { q.referenceAnswers![i] = value(e); change() }} /></label>
                    <button type="button" class="ghost sm" onClick={() => { q.referenceAnswers!.splice(i, 1); change() }}>删除参考答案</button>
                  </div>)}
                  <button type="button" class="ghost sm" onClick={() => { (q.referenceAnswers ??= []).push(''); change() }}>添加参考答案</button>
                  <p>评分点（选填；仅供评分参考）</p>
                  {(q.rubric ?? []).map((p, i) => <div key={p.id}>
                    <input class="field" aria-label={'评分点 ' + (i + 1)} value={p.text} onInput={e => { p.text = value(e); change() }} />
                    <label>分值 <input class="field" type="number" min="0.01" step="0.01" value={p.maxCentipoints / 100 || ''} onInput={e => { p.maxCentipoints = Math.round(numberValue(e) * 100); change() }} /></label>
                    <button type="button" class="ghost sm" onClick={() => { q.rubric!.splice(i, 1); change() }}>删除评分点</button>
                  </div>)}
                  <button type="button" class="ghost sm" onClick={() => { (q.rubric ??= []).push({ id: gid(), text: '', maxCentipoints: 0 }); change() }}>添加评分点</button>
                </>}
              </div>
            })}
          </fieldset>
          {r.issues.length ? <ul aria-label="配置检查问题">{r.issues.map(i => <li>{i.position !== null && i.position !== undefined ? '第 ' + (i.position + 1) + ' 题：' : ''}{issueLabel[i.code] || i.code}</li>)}</ul> : null}
          {r.paperContentRev < 1 ? <p class="mini-hint">当前旧卷没有有效内容版本，请先在题库发布当前题面。</p> : null}
          <div class="essay-actions">
          <button type="button" class="ghost sm" disabled={locked} onClick={load}>{dirty.value ? '放弃未保存修改并重新加载' : '重新加载配置'}</button>
          <button type="button" class="primary sm" disabled={locked || !reviewed.value || (!dirty.value && r.draftRev > 0)} onClick={save}>保存草稿并检查</button>
          <button type="button" class="ghost sm" disabled={locked || dirty.value || !r.readyToPublish || r.stale} onClick={publish}>发布申论配置快照</button>
          </div>
          {dirty.value ? <p class="mini-hint">尚有未保存修改。</p> : null}
        </> : null}
      </section>
    }
  },
})