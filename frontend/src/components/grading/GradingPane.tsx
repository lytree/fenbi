import {frozenWritingWordReview} from '../../shared/domain/longText'
import {readableTranslation} from '../../shared/domain/translation-sentences'
import {confirmGradingAction} from '../../features/editor/grading-confirmation'
import { computed, defineComponent, onMounted, ref, watch } from 'vue'
import {
  loadServerSession, serverConfirmGrade, serverGradingQueue, serverGradingRecord,
  serverSuggestGrade, serverPreviewGrade, serverPreviewAiJob, serverPreviewAttempt, serverConfirmAttempt, serverCreateAiJob,
  type GradingQueueItem, type ServerSession,
} from '../../shared/api/server-api'
import { renderStem } from '../../shared/render/markdown'
import { beginEditorJob, updateEditorJob } from '../../features/editor/editor-jobs'
import GradingEvidence from './GradingEvidence'
import GradingJobsPanel from './GradingJobsPanel'
import PrivateAnswerPagesPanel from './PrivateAnswerPagesPanel'
import { gradeSuggestion, REPORT_MODE_LABEL } from '../../features/editor/grading-evidence'
import { gradeDispatchConfirmation, validReportScore, type GradeModeChoice } from '../../features/editor/grading-dispatch'

type Filter = 'pending' | 'confirmed' | 'pending_key' | 'all'

const suggestionOf = gradeSuggestion

function answerText(raw: unknown): string {
  if (typeof raw === 'string') return raw
  if (raw == null) return '（未作答）'
  try {
    if (typeof raw === 'object' && raw !== null) {
      const state = raw as Record<string, unknown>
      if (typeof state.text === 'string') return state.text || '（未作答）'
      if (Array.isArray(state.keys)) return state.keys.join('、')
    }
    return JSON.stringify(raw, null, 2)
  } catch { return String(raw) }
}

/** Server 管理端批改台；不挂载到 /client/。AI 建议只能填入输入框，必须人工确认。 */
export default defineComponent({
  name: 'GradingPane',
  setup() {
    const session = ref<ServerSession | null>(loadServerSession())
    const filter = ref<Filter>('pending')
    const items = ref<GradingQueueItem[]>([])
    const total = ref(0)
    const offset = ref(0)
    const limit = 100
    const paper = ref('')
    const record = ref('')
    let generation = 0
    let selection = 0
    const drafts = new Map<string, { score: string; comment: string; rev: number }>()
    const keyOf = (item: GradingQueueItem) => JSON.stringify([item.recordGid, item.questionGid])
    const index = ref(0)
    const loading = ref(false)
    const saving = ref(false)
    const suggesting = ref(false)
    const error = ref('')
    const notice = ref('')
    const score = ref('')
    const comment = ref('')
    const baseRev = ref(0)
    const history = ref<Record<string, unknown>[]>([])
    const aiConfigured = ref(false)
    const includeMaterial = ref(true)
    const reportMode = ref<GradeModeChoice>('')
    const batchRunning = ref(false)
    const jobsRefresh = ref(0)
    const packageFile = ref<File | null>(null)
    const importingPackage = ref(false)
    const packagePreview = ref('')

    const current = computed(() => items.value[index.value] ?? null)
    const suggestion = computed(() => suggestionOf(current.value?.aiSuggestionJson))
    const content = computed(() => current.value?.snapshot?.content ?? current.value?.currentQuestion ?? null)
    const evidenceSource = computed(() => current.value?.evidenceSource
      ?? (current.value?.snapshot ? 'snapshot' : current.value?.currentQuestion ? 'current' : 'missing'))
    const progress = computed(() => items.value.length ? `${index.value + 1} / ${items.value.length}` : '0 / 0')
    const full = computed(() => Number(current.value?.pending && !current.value.full
      ? content.value?.score ?? 0 : current.value?.full ?? content.value?.score ?? 0))
    const rubric = computed(() => {
      const raw = content.value?.gradingJson
      try {
        const spec = typeof raw === 'string' ? JSON.parse(raw) : raw
        if (!Array.isArray(spec?.rubric)) return []
        const rows = spec.rubric as { id: string; label?: string; name?: string; text?: string; maxScore: number }[]
        return rows.every(r => r?.id && Number.isFinite(r.maxScore) && r.maxScore > 0) ? rows : []
      } catch { return [] }
    })
    // 切题回填也会同步触发监听。冲突期间保留草稿原版本，避免下一次输入掩盖服务端变更。
    watch([score, comment], () => {
      const item = current.value
      if (item && !resetting) drafts.set(keyOf(item), { score: score.value, comment: comment.value, rev: conflict.value ? drafts.get(keyOf(item))!.rev : baseRev.value })
    }, { flush: 'sync' })
    let resetting = false
    const conflict = ref(false)
    const syncEditor = (item: GradingQueueItem | null) => {
      const seq = ++selection
      resetting = true
      aiConfigured.value = false
      score.value = item?.reviewStatus === 'confirmed'
        ? String(item.earned)
        : item?.selfEarned != null ? String(item.selfEarned) : ''
      comment.value = item?.comment ?? ''
      baseRev.value = item?.rev ?? 0
      const draft = item && drafts.get(keyOf(item))
      conflict.value = !!draft && draft.rev !== baseRev.value
      if (draft) {
        score.value = draft.score
        comment.value = draft.comment
      }
      resetting = false
      history.value = []
      if (item?.recordGid) {
        void serverGradingRecord(session.value!, item.recordGid).then((detail) => {
          // 快速切题时，上一题迟到的响应不能替换当前题的评分历史。
          if (seq !== selection) return
          history.value = detail.revisions.filter((r) => r.questionGid === item.questionGid).slice(0, 20)
          aiConfigured.value = detail.aiConfigured
        }).catch(() => { /* 历史加载失败不阻塞评分 */ })
      }
    }

    const load = async (start = offset.value): Promise<void> => {
      const seq = ++generation
      if (!session.value) { error.value = '请先在「服务器」中登录'; return }
      loading.value = true
      error.value = ''
      try {
        const status = filter.value === 'all' ? undefined : filter.value
        const res = await serverGradingQueue(session.value, { status, limit, offset: start, paperGid: paper.value, recordGid: record.value })
        if (seq !== generation) return
        if (!res.items.length && start > 0) return await load(Math.max(0, start - limit))
        offset.value = start
        items.value = res.items
        total.value = res.total
        index.value = Math.min(index.value, Math.max(0, res.items.length - 1))
        syncEditor(current.value)
      } catch (e) {
        if (seq !== generation) return
        error.value = e instanceof Error ? e.message : '读取待评队列失败'
      } finally { if (seq === generation) loading.value = false }
    }

    watch([filter, paper, record], () => { index.value = 0; items.value = []; void load(0) })
    watch(index, () => { notice.value = ''; syncEditor(current.value) })
    onMounted(load)

    const select = (next: number) => {
      if (loading.value || next < 0 || next >= items.value.length) return
      if (!saving.value) index.value = next
    }

    const applySuggestion = () => {
      const s = suggestion.value
      if (typeof s?.score === 'number' && Number.isFinite(s.score)) {
        score.value = String(s.score)
      }
      if (s?.reason && !comment.value.trim()) comment.value = `AI 建议：${s.reason}`
      notice.value = '已填入建议分；请核对后点击“确认成绩”，AI 不会直接定分。'
    }

    const requestSuggestion = async () => {
      if (!current.value || !session.value || suggesting.value || saving.value || conflict.value) return
      const target = current.value
      const auth = session.value
      const rev = baseRev.value
      const selected = reportMode.value
      const options = {includeMaterial:includeMaterial.value,...(selected?{reportMode:selected}:{})}
      suggesting.value = true
      error.value = ''
      try {
        const preview = await serverPreviewGrade(auth,target.recordGid,target.questionGid,rev,options)
        const prompt=gradeDispatchConfirmation(preview,[{recordGid:target.recordGid,questionGid:target.questionGid,baseRev:rev}],options.includeMaterial,selected,false)
        if (target!==current.value || baseRev.value!==rev || loadServerSession()?.token!==auth.token || loadServerSession()?.baseUrl!==auth.baseUrl) throw new Error('作答或账号已变化，请重新预览。')
        if (!await confirmGradingAction(prompt,'AI 外发授权','授权本次')) return
        if(target!==current.value||baseRev.value!==rev||loadServerSession()?.token!==auth.token||loadServerSession()?.baseUrl!==auth.baseUrl)throw Error('确认期间记录或账号变化，请重新预览')
        const res = await serverSuggestGrade(auth,target.recordGid,target.questionGid,rev,{...options,previewToken:preview.previewToken})
        const updated = res.answer as unknown as GradingQueueItem
        if (target !== current.value) { await load(); return }
        const draft = drafts.get(keyOf(target))
        if (draft) draft.rev = updated.rev ?? baseRev.value
        items.value[index.value] = { ...target, ...updated }
        baseRev.value = Number(updated.rev ?? baseRev.value)
        notice.value = 'AI 建议已生成，最终成绩仍需人工确认。'
        syncEditor(current.value)
      } catch (e) {
        error.value = e instanceof Error ? e.message : 'AI 暂不可用，请直接人工评分'
      } finally { suggesting.value = false }
    }

    const runBatch = async () => {
      if (batchRunning.value || suggesting.value || saving.value || !session.value) return
      const auth=session.value
      const scope=items.value.filter(x=>x.pendingReview && x.reviewStatus!=='confirmed' && !gradeSuggestion(x.aiSuggestionJson))
      if(!scope.length) {error.value='当前页没有无建议的待评题';return}
      const selected=reportMode.value, options={includeMaterial:includeMaterial.value,...(selected?{reportMode:selected}:{})}
      const requestItems=scope.map(x=>({recordGid:x.recordGid,questionGid:x.questionGid,baseRev:x.rev}))
      batchRunning.value=true;error.value=''
      try {
        const preview=await serverPreviewAiJob(auth,requestItems,options)
        const prompt=gradeDispatchConfirmation(preview,requestItems,options.includeMaterial,selected,true)
        if(loadServerSession()?.token!==auth.token||loadServerSession()?.baseUrl!==auth.baseUrl) throw new Error('账号已变化，请重新预览。')
        if(!await confirmGradingAction(prompt,'批量外发授权','授权本次'))return
        if(loadServerSession()?.token!==auth.token||loadServerSession()?.baseUrl!==auth.baseUrl||requestItems.some(x=>!items.value.some(y=>y.recordGid===x.recordGid&&y.questionGid===x.questionGid&&y.rev===x.baseRev)))throw Error('确认期间批量范围变化，请重新预览')
        const job=await serverCreateAiJob(auth,requestItems,{...options,previewToken:preview.previewToken})
        jobsRefresh.value++
        notice.value='已加入服务器任务：'+job.total+' 道，跳过 '+job.skipped+' 道。离开页面后继续运行。'
      }catch(e){error.value=e instanceof Error?e.message:'批量任务创建失败'}
      finally{batchRunning.value=false}
    }
    const confirmBatch=async()=>{
      if(!session.value || saving.value || suggesting.value || batchRunning.value)return
      const auth=session.value
      const scope=items.value.flatMap(x=>{
        const s=gradeSuggestion(x.aiSuggestionJson)
        if(!x.pendingReview||x.reviewStatus==='confirmed'||!s||!validReportScore(s.score,x.full)||drafts.has(keyOf(x)))return []
        return [{item:x,score:s.score,comment:s.reason??''}]
      })
      if(!scope.length){error.value='当前页没有可直接确认的有效建议（含未保存评分草稿的题需逐题核对）';return}
      const skipped=items.value.length-scope.length
      if(!await confirmGradingAction('确认当前页 '+scope.length+' 道建议为正式成绩？\n'+scope.map(x=>'第 '+(x.item.position+1)+' 题 '+x.score+'/'+x.item.full).join('\n')+'\n跳过 '+skipped+' 道：无有效建议、已确认或有草稿。'))return
      saving.value=true;error.value=''
      let ok=0;const failed:string[]=[]
      try{
        for(const x of scope){
          const a=x.item
          if(loadServerSession()?.token!==auth.token||loadServerSession()?.baseUrl!==auth.baseUrl){failed.push('账号已变化，停止剩余确认');break}
          try{await serverConfirmGrade(auth,a.recordGid,a.questionGid,{score:x.score,comment:x.comment,baseRev:a.rev});ok++}
          catch(e){failed.push('第 '+(a.position+1)+' 题：'+(e instanceof Error?e.message:'确认失败'))}
        }
        await load()
        notice.value='确认 '+ok+' 道；跳过 '+skipped+' 道；失败 '+failed.length+' 项。'
        if(failed.length)error.value=failed.join('；')
      }finally{saving.value=false}
    }

    const confirm = async (goNext: boolean) => {
      if (!current.value || !session.value || saving.value || suggesting.value || loading.value || conflict.value) return
      if (!score.value.trim()) { error.value = '请输入得分，零分请明确填写 0'; return }
      const target = current.value
      const numeric = Number(score.value)
      if (!Number.isFinite(numeric) || numeric < 0 || numeric > full.value + 1e-9) {
        error.value = `请输入 0–${full.value} 之间的分数`
        return
      }
      saving.value = true
      error.value = ''
      notice.value = ''
      const job = beginEditorJob('grading','确认成绩',target.paperGid || '当前答卷')
      try {
        await serverConfirmGrade(session.value, current.value.recordGid, current.value.questionGid, {
          score: numeric, comment: comment.value, baseRev: baseRev.value,
        })
        updateEditorJob(job,'success','服务器已确认，评分修订已保存')
        drafts.delete(keyOf(target))
        if (target !== current.value) { await load(); return }
        notice.value = '成绩已确认并写入修订历史。'
        const wasLast = index.value >= items.value.length - 1
        if (filter.value === 'pending') {
          items.value.splice(index.value, 1)
          total.value = Math.max(0, total.value - 1)
          if (offset.value + items.value.length < total.value) await load()
          else if (!items.value.length) { syncEditor(null); if (total.value) await load() }
          else {
            index.value = Math.min(index.value, items.value.length - 1)
            syncEditor(current.value)
          }
        } else {
          await load()
        }
        if (goNext && filter.value !== 'pending' && !wasLast && index.value + 1 < items.value.length) index.value++
      } catch (e) {
        error.value = e instanceof Error ? e.message : '保存失败'
        updateEditorJob(job,'failed',error.value+'；请核对服务端评分后再试')
        if (e instanceof Error && 'status' in e && (e as { status?: number }).status === 409) await load()
      } finally { saving.value = false }
    }

    const previewPackage = async () => {
      if (!packageFile.value || !session.value) { error.value = '请先选择 JSON 或 ZIP 作答包并登录'; return }
      importingPackage.value = true
      error.value = ''
      try {
        const result = await serverPreviewAttempt(session.value, packageFile.value) as {
          preview?: { paperName?: string; matchedCount?: number; unmatchedCount?: number; existingRecord?: boolean; alreadySubmitted?: boolean }
          issues?: Array<{ message?: string }>
        }
        const p = result.preview
        packagePreview.value = p
          ? `匹配试卷：${p.paperName || ''}；可匹配 ${p.matchedCount ?? 0} 题，未匹配 ${p.unmatchedCount ?? 0} 题${p.existingRecord ? '；该提交/记录已存在，确认会按幂等规则返回或保护已确认成绩' : ''}`
          : '预览完成'
        if (result.issues?.length) packagePreview.value += `；${result.issues.map((i) => i.message).filter(Boolean).join('；')}`
      } catch (e) { error.value = e instanceof Error ? e.message : '预览失败' }
      finally { importingPackage.value = false }
    }

    const confirmPackage = async () => {
      if (!packageFile.value || !session.value || importingPackage.value) return
      importingPackage.value = true
      error.value = ''
      notice.value = ''
      try {
        const result = await serverConfirmAttempt(session.value, packageFile.value)
        notice.value = result.duplicate
          ? `该作答包已导入，返回原记录 ${result.recordGid}，不会重复计分。`
          : `已导入记录 ${result.recordGid}；客观题已自动判分，主观题进入待评。`
        packageFile.value = null
        packagePreview.value = ''
        filter.value = 'pending'
        await load()
      } catch (e) { error.value = e instanceof Error ? e.message : '导入失败' }
      finally { importingPackage.value = false }
    }

    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') { e.preventDefault(); void confirm(false) }
      if (e.altKey && e.key === 'ArrowDown') { e.preventDefault(); select(index.value + 1) }
      if (e.altKey && e.key === 'ArrowUp') { e.preventDefault(); select(index.value - 1) }
    }

    return () => (
      <section class="grading-pane" aria-label="人工批改" onKeydown={onKey}>
        <header class="grading-toolbar">
          <div>
            <strong>批改工作台</strong>
            <span class="mini-hint">客观题自动判分；主观题由 AI 提供建议、人工最终确认。共 {total.value} 条</span>
          </div>
          <label>
            筛选
            <select disabled={saving.value} value={filter.value} onChange={(e) => { filter.value = (e.target as HTMLSelectElement).value as Filter }}>
              <option value="pending">待人工评阅</option>
              <option value="pending_key">待补标准答案</option>
              <option value="confirmed">已确认</option>
              <option value="all">全部作答</option>
            </select>
          </label>
          <button type="button" class="btn" onClick={() => void load()} disabled={loading.value || saving.value}>刷新</button>
        {current.value && <button class="btn" disabled={saving.value} onClick={() => { paper.value = paper.value ? '' : current.value!.paperGid ?? ''; record.value = '' }}>{paper.value ? '全部试卷' : '仅本卷'}</button>}
          {current.value && <button class="btn" disabled={saving.value} onClick={() => { record.value = record.value ? '' : current.value!.recordGid }}>{record.value ? '全部记录' : '仅本次作答'}</button>}
          {!current.value && (paper.value || record.value) && <button class="btn" onClick={() => { paper.value = ''; record.value = '' }}>清除范围</button>}
          {(offset.value > 0 || total.value > limit) && <div>
            <button class="btn" disabled={!offset.value || saving.value || loading.value} onClick={() => void load(offset.value - limit)}>上一页</button>
            {offset.value + 1}–{offset.value + items.value.length}
            <button class="btn" disabled={offset.value + items.value.length >= total.value || saving.value || loading.value} onClick={() => void load(offset.value + limit)}>下一页</button>
          </div>}
        </header>
        {session.value && <GradingJobsPanel session={session.value} refreshKey={jobsRefresh.value} onChanged={()=>{if(!saving.value&&!suggesting.value&&!loading.value)void load()}}/>}
        <details class="grading-package-import">
          <summary>从文件导入作答包（JSON / ZIP）</summary>
          <div class="grading-package-row">
            <input type="file" accept=".json,.zip,application/json,application/zip"
              aria-label="选择结构化作答包"
              onChange={(e) => { packageFile.value = (e.target as HTMLInputElement).files?.[0] ?? null; packagePreview.value = '' }} />
            <button type="button" class="btn" disabled={importingPackage.value || !packageFile.value}
              onClick={() => void previewPackage()}>预览匹配</button>
            <button type="button" class="btn primary" disabled={importingPackage.value || !packageFile.value}
              onClick={() => void confirmPackage()}>确认导入并批改</button>
          </div>
          {packagePreview.value && <p class="mini-hint" role="status">{packagePreview.value}</p>}
          <p class="mini-hint">重复 submissionId 返回原记录；ZIP 首版只读取 manifest.json，不导入包内图片，附件须为当前账号已有 mediaId。</p>
        </details>
        {!session.value && <p class="form-error">请先在「服务器」工具登录后再批改。</p>}
        {error.value && <p class="form-error" role="alert">{error.value}</p>}
        {notice.value && <p class="form-ok" role="status">{notice.value}</p>}
        {loading.value ? <p class="mini-hint">正在读取…</p> : current.value ? (
          <div class="grading-grid">
            <nav class="grading-questions" aria-label="待评题目">
              <div class="grading-progress">{progress.value}</div>
              <div class="grading-question-list">
                {items.value.map((item, i) => (
                  <button type="button" key={`${item.recordGid}:${item.questionGid}`}
                    class={['grading-question', i === index.value && 'on']}
                    aria-current={i === index.value ? 'true' : undefined}
                    onClick={() => select(i)}>
                    <small>{item.paperName} · {item.recordGid.slice(-6)}</small><span>第 {item.position + 1} 题</span>
                    <small>{item.pending ? '缺答案' : item.pendingReview ? '待评' : item.reviewStatus === 'confirmed' ? '已确认' : `${item.earned}/${item.full}`}</small>
                  </button>
                ))}
              </div>
            </nav>
            <article class="grading-answer-sheet">
              <div class="grading-meta">
                <span>{current.value.paperName || '未命名试卷'}</span>
                <span>第 {current.value.position + 1} 题 · 满分 {full.value}</span>
                <span>rev {baseRev.value}</span>
              </div>
              {evidenceSource.value === 'current' ? (
                <p class="grading-evidence-warning" role="note">本题没有历史快照，以下为当前题库内容，题目可能已更新；原始作答和既有成绩保持不变。</p>
              ) : evidenceSource.value === 'missing' ? (
                <p class="grading-evidence-warning" role="note">缺少历史快照和当前题目，无法核对参考答案；请谨慎评分或先补录题目。</p>
              ) : null}
              <div class="grading-columns">
                <section>
                  <h4>题目与参考答案</h4>
                  {content.value?.material && <div class="grading-material" innerHTML={renderStem(String(content.value.material))} />}
                  <div class="grading-stem" innerHTML={renderStem(content.value?.stem || '（快照缺少题干，请核对题库）')} />
                  {Array.isArray(content.value?.options) && (
                    <ol class="grading-options">
                      {(content.value.options as Array<string | { key?: string; text?: string }>).map((option, i) => {
                        const text = typeof option === 'string' ? option : option.text ?? ''
                        const key = typeof option === 'object' ? option.key : ''
                        return <li key={i}>{key || String.fromCharCode(65 + i)}. <span innerHTML={renderStem(text)} /></li>
                      })}
                    </ol>
                  )}
                  <div class="grading-reference"><b>参考答案：</b><span innerHTML={renderStem(String(content.value?.answer || (rubric.value.length ? '（按评分量表评阅）' : content.value?.keywords ? '（按评分要点评阅）' : content.value?.type==='subjective'?'（无参考答案，可人工评阅）':'（缺失）')))} /></div>
                  <div class="grading-reference"><b>解析：</b><span innerHTML={renderStem(String(content.value?.analysis || '（暂无）'))} /></div>
                  <div class="grading-reference"><b>评分要点：</b>{content.value?.keywords || (rubric.value.length ? rubric.value.map(r => (r.text || r.label || r.name || r.id) + ' / ' + r.maxScore + ' 分').join('；') : '（暂无）')}</div>
                </section>
                <section>
                  <h4>考生答案</h4>
                  <pre class="grading-user-answer">{readableTranslation(current.value.snapshot?.content,current.value.userAnswer??'')??answerText(current.value.answerStateJson ?? current.value.userAnswer)}</pre>
                  {frozenWritingWordReview(current.value.snapshot?.content,current.value.userAnswer??'')&&<p class="grading-word-review">{frozenWritingWordReview(current.value.snapshot?.content,current.value.userAnswer??'')}</p>}
                  {content.value?.type==="subjective"&&<PrivateAnswerPagesPanel key={keyOf(current.value)} recordGid={current.value.recordGid} questionGid={current.value.questionGid} answerRev={current.value.rev}/>}
                  {suggestion.value && (
                    <div class="grading-ai">
                      <GradingEvidence suggestion={suggestion.value} answer={current.value.userAnswer || ''} full={full.value} />
                      <button type="button" class="btn" disabled={saving.value} onClick={applySuggestion}>采用到评分草稿</button>
                    </div>
                  )}
                  <div class="ge-actions"><label><input type="checkbox" checked={includeMaterial.value} onChange={e => { includeMaterial.value = (e.target as HTMLInputElement).checked }} />发送材料（可选）</label><label>本次报告模式<select aria-label="批改报告模式" value={reportMode.value} disabled={suggesting.value||batchRunning.value} onChange={e=>reportMode.value=(e.target as HTMLSelectElement).value as GradeModeChoice}><option value="">按配置</option>{Object.entries(REPORT_MODE_LABEL).map(([k,v])=><option key={k} value={k}>{v}</option>)}</select></label><small>先预览题干、作答、参考资料及真实模型，再确认外发。</small></div>
                  <button type="button" class="btn" disabled={suggesting.value || !aiConfigured.value || !current.value.pendingReview || batchRunning.value || !!suggestion.value}
                    title={aiConfigured.value ? '仅生成建议，不直接定分' : '管理员未配置 Server AI，可直接人工评分'}
                    onClick={() => void requestSuggestion()}>
                    {suggesting.value ? '正在请求 AI…' : '生成 AI 建议'}
                  </button>
                  <button type="button" class="btn" disabled={!aiConfigured.value || suggesting.value || saving.value || batchRunning.value} onClick={() => void runBatch()}>当前页批量初评</button>
                  <button type="button" class="btn" disabled={saving.value || suggesting.value || batchRunning.value} onClick={() => void confirmBatch()}>确认当前页有效 AI 建议</button>{batchRunning.value && <span>正在提交任务…</span>}
                </section>
              </div>
              {conflict.value && <div role="alert">评分版本已更新，当前显示本地草稿。服务器得分 {current.value.earned}，评语 {current.value.comment || '无'}
                <button class="btn" onClick={() => { drafts.delete(keyOf(current.value!)); syncEditor(current.value) }}>采用服务器</button>
                <button class="btn" onClick={() => { drafts.get(keyOf(current.value!))!.rev = baseRev.value; conflict.value = false }}>保留草稿继续核对</button>
              </div>}
              <div class="grading-score-box">
                <label>得分（0–{full.value}）
                  <input disabled={saving.value} type="number" min="0" max={full.value} step="0.5" value={score.value}
                    onInput={(e) => { score.value = (e.target as HTMLInputElement).value }} />
                </label>
                <label class="grading-comment">教师评语
                  <textarea disabled={saving.value} rows={3} value={comment.value} maxlength={4000}
                    onInput={(e) => { comment.value = (e.target as HTMLTextAreaElement).value }}
                    placeholder="说明扣分原因、评分要点或订正建议" />
                </label>
              </div>
              <footer class="grading-actions">
                <button type="button" class="btn" disabled={index.value <= 0} onClick={() => select(index.value - 1)}>上一题</button>
                <button type="button" class="btn" disabled={index.value >= items.value.length - 1} onClick={() => select(index.value + 1)}>下一题</button>
                <button class="btn" disabled={saving.value} onClick={() => { score.value = '0' }}>零分</button>
                <button class="btn" disabled={saving.value} onClick={() => { score.value = String(full.value) }}>满分</button>
                <span class="spacer" />
                <button type="button" class="btn primary" disabled={saving.value || suggesting.value || conflict.value} onClick={() => void confirm(false)}>确认成绩（Ctrl+Enter）</button>
                <button type="button" class="btn" disabled={saving.value || suggesting.value || conflict.value} onClick={() => void confirm(true)}>保存并继续</button>
              </footer>
              {!!history.value.length && (
                <details class="grading-history">
                  <summary>这道题的评分修订（{history.value.length}）</summary>
                  <ol>
                    {history.value.map((h, i) => (
                      <li key={i}>{String(h.createdAt ?? '')} · {String(h.source ?? '')} · rev {String(h.answerRev ?? '')} · {String(h.comment || h.reason || '')}</li>
                    ))}
                  </ol>
                </details>
              )}
            </article>
          </div>
        ) : <div class="empty-state"><p>当前筛选下没有作答。</p><span class="mini-hint">正式提交的结构化作答包和记录同步会进入这里。</span></div>}
      </section>
    )
  },
})
