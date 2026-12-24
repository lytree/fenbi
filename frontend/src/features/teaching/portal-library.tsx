import { defineComponent, ref } from 'vue'
import {
  errorMessage, portalApi,
  type ImportCandidate, type ImportIssue, type ImportResult,
} from './portal-api'
import type { ServerLibrary, ServerPaperSummary, ServerSet } from '../../shared/api/server-api'
import {
  Badge, Empty, ErrorNotice, Field, Icon, Loading, Modal, PageHead, answerText,
} from './portal-ui'

function issueLine(issue: ImportIssue): string {
  if (issue.line) return `第 ${issue.line} 行`
  const match = issue.message?.match(/第\s*(\d+)\s*行/)
  return match ? `第 ${match[1]} 行` : '题目级'
}

export default defineComponent({
  name: 'PortalLibraryPage',
  setup() {
    const libraries = ref<ServerLibrary[]>([])
    const sets = ref<ServerSet[]>([])
    const papers = ref<ServerPaperSummary[]>([])
    const libraryGid = ref('')
    const setGid = ref('')
    const loading = ref(true)
    const loadingSets = ref(false)
    const loadingPapers = ref(false)
    const error = ref('')
    const contentError = ref('')

    const importMode = ref<'file' | 'text'>('file')
    const file = ref<File | null>(null)
    const fileName = ref('')
    const importText = ref('')
    const importing = ref(false)
    const importError = ref('')
    const importResult = ref<ImportResult | null>(null)

    const createOpen = ref(false)
    const newName = ref('')
    const createBusy = ref(false)
    const createError = ref('')
    const createLibrary = async () => {
      if (!newName.value.trim() || createBusy.value) return
      createBusy.value = true
      createError.value = ''
      try {
        const result = await portalApi.createTeachingLibrary(newName.value.trim())
        libraryGid.value = result.gid
        await loadLibraries()
        await loadSets()
        createOpen.value = false
      } catch (e) { createError.value = errorMessage(e) }
      finally { createBusy.value = false }
    }

    const changeVisibility = async () => {
      const library = libraries.value.find(l => l.gid === libraryGid.value)
      if (!library?.canManageVisibility || createBusy.value) return
      const next = library.visibility === 'teaching' ? 'private' : 'teaching'
      if (!window.confirm(next === 'teaching' ? `确认共享「${library.name}」？同机构教师可编辑，学生可下载已发布试卷。` : `确认将「${library.name}」设为私有？其他教师和学生将无法继续从服务器访问。`)) return
      createBusy.value = true
      contentError.value = ''
      try { await portalApi.setTeachingVisibility(library.gid, next); await loadLibraries() }
      catch (e) { contentError.value = errorMessage(e) }
      finally { createBusy.value = false }
    }
    const loadLibraries = async () => {
      loading.value = true
      error.value = ''
      try {
        libraries.value = await portalApi.libraries()
        if (libraries.value.length && !libraryGid.value) {
          libraryGid.value = libraries.value[0].gid
          await loadSets()
        }
      } catch (e) {
        error.value = errorMessage(e)
      } finally {
        loading.value = false
      }
    }

    const loadSets = async () => {
      if (!libraryGid.value) return
      loadingSets.value = true
      contentError.value = ''
      setGid.value = ''
      papers.value = []
      try {
        sets.value = await portalApi.sets(libraryGid.value)
      } catch (e) {
        contentError.value = errorMessage(e)
      } finally {
        loadingSets.value = false
      }
    }

    const loadPapers = async () => {
      if (!setGid.value) { papers.value = []; return }
      loadingPapers.value = true
      contentError.value = ''
      try {
        papers.value = await portalApi.papers(setGid.value)
      } catch (e) {
        contentError.value = errorMessage(e)
      } finally {
        loadingPapers.value = false
      }
    }

    const applyImportResult = async (result: ImportResult) => {
      const id = result.id || result.importId
      if (id && (result.status === 'parsing' || !result.candidates || !result.issues)) {
        try {
          const detail = await portalApi.importStatus(id)
          importResult.value = { ...result, ...detail, id }
          return
        } catch (e) {
          importError.value = `解析结果已提交，但读取详情失败：${errorMessage(e)}`
        }
      }
      importResult.value = result
    }

    const submitImport = async () => {
      if (importing.value) return
      importError.value = ''
      importResult.value = null
      if (importMode.value === 'file' && !file.value) {
        importError.value = '请先选择要导入的文件'
        return
      }
      if (importMode.value === 'text' && !importText.value.trim()) {
        importError.value = '请粘贴题目文本'
        return
      }
      importing.value = true
      try {
        const result = importMode.value === 'file' && file.value
          ? await portalApi.importFile(file.value)
          : await portalApi.importText(fileName.value.trim() || '粘贴题目.txt', importText.value)
        await applyImportResult(result)
      } catch (e) {
        importError.value = errorMessage(e)
      } finally {
        importing.value = false
      }
    }

    const candidates = () => importResult.value?.candidates ?? []
    const candidateQuestions = (): ImportCandidate[] => candidates().flatMap((candidate) =>
      Array.isArray(candidate.questions) && candidate.questions.length ? candidate.questions : [candidate])
    const nestedCandidates = () => candidates().some((candidate) => Array.isArray(candidate.questions))
    const issues = () => importResult.value?.issues ?? []
    const candidateCount = () => importResult.value?.candidateCount ?? candidates().length
    const issueCount = () => importResult.value?.issueCount ?? issues().length

    void loadLibraries()

    return () => (
      <div class="portal-page">
        <PageHead eyebrow="LIBRARY & IMPORT" title="题库导入与共享内容"
          description="查看共享题库结构，解析导入文件并检查问题；正式入库仍在高级编辑器完成。">
          <button class="portal-btn" onClick={() => {newName.value = ""; createError.value = ""; createOpen.value = true}}>新建教学题库</button>
          <a class="portal-btn portal-btn-primary" href="#/editor">
            <Icon name="edit" size={17} />打开高级题库编辑器
          </a>
        </PageHead>

                {createOpen.value ? <Modal title="新建教学题库" subtitle="同机构教师可协作编辑，学生只能读取已发布试卷。原私有题库不受影响。" busy={createBusy.value} onClose={() => {createOpen.value = false}}>
          <Field label="题库名称"><input class="portal-input" value={newName.value} onInput={e => {newName.value = (e.target as HTMLInputElement).value}} /></Field>
          {createError.value ? <ErrorNotice message={createError.value} /> : null}
          <button class="portal-btn portal-btn-primary" disabled={!newName.value.trim() || createBusy.value} onClick={() => void createLibrary()}>创建</button>
        </Modal> : null}
        <div class="portal-library-layout">
          <div class="portal-library-browser">
            <section class="portal-panel portal-filter-panel">
              <div class="portal-filters portal-filters-3">
                <Field label="题库">
                  <select class="portal-input portal-touch" value={libraryGid.value} disabled={loading.value || !libraries.value.length}
                    onChange={(event) => {
                      libraryGid.value = (event.target as HTMLSelectElement).value
                      void loadSets()
                    }}>
                    <option value="">请选择题库</option>
                    {libraries.value.map((item) => <option value={item.gid}>{item.name}</option>)}
                  </select>
                </Field>
                <Field label="题组">
                  <select class="portal-input portal-touch" value={setGid.value} disabled={loadingSets.value || !sets.value.length}
                    onChange={(event) => {
                      setGid.value = (event.target as HTMLSelectElement).value
                      void loadPapers()
                    }}>
                    <option value="">全部 / 选择题组</option>
                    {sets.value.map((item) => <option value={item.gid}>{item.title}</option>)}
                  </select>
                </Field>
                                {libraries.value.find(l => l.gid === libraryGid.value)?.canManageVisibility ?
                  <button class="portal-btn" disabled={createBusy.value} onClick={() => void changeVisibility()}>{libraries.value.find(l => l.gid === libraryGid.value)?.visibility === 'teaching' ? '设为私有' : '设为教学共享'}</button> : null}
                <div class="portal-library-count">
                  <span><b>{libraries.value.length}</b> 题库</span>
                  <span><b>{sets.value.length}</b> 题组</span>
                  <span><b>{papers.value.length}</b> 试卷</span>
                </div>
              </div>
            </section>

            {error.value ? <ErrorNotice message={error.value} retry={loadLibraries} /> : null}
            {contentError.value ? <ErrorNotice message={contentError.value}
              retry={() => setGid.value ? loadPapers() : libraryGid.value ? loadSets() : loadLibraries()} /> : null}
            {loading.value ? <Loading text="正在读取共享题库…" /> : null}

            {!loading.value && !error.value && !libraryGid.value ? (
              <section class="portal-panel"><Empty title="还没有共享题库"
                hint="可先上传导入文件，再到高级编辑器中创建题组、检查候选题目并发布。" /></section>
            ) : null}

            {loadingSets.value ? <Loading text="正在读取题组…" /> : null}
            {loadingPapers.value ? <Loading text="正在读取试卷…" /> : null}

            {!loading.value && libraryGid.value && !loadingSets.value && !setGid.value ? (
              <section class="portal-panel">
                <header class="portal-panel-head portal-panel-head-padded">
                  <div><h2>题组</h2><p>选择题组查看其中的共享试卷。</p></div>
                </header>
                {sets.value.length ? (
                  <div class="portal-set-grid">
                    {sets.value.map((item) => (
                      <button type="button" class={['portal-set-card', setGid.value === item.gid && 'is-active']}
                        onClick={() => { setGid.value = item.gid; void loadPapers() }}>
                        <span class="portal-set-title"><b>{item.title}</b>{item.archived ? <Badge tone="neutral" text="已归档" /> : null}</span>
                        <small>{item.source || '共享题组'}</small>
                        <span class="portal-set-meta">{item.paperCount} 卷 · {item.questionCount} 题</span>
                      </button>
                    ))}
                  </div>
                ) : <Empty title="这个题库还没有题组" />}
              </section>
            ) : null}

            {setGid.value && !loadingPapers.value ? (
              <section class="portal-panel portal-table-panel">
                <header class="portal-panel-head portal-panel-head-padded">
                  <div><h2>共享试卷</h2><p>{papers.value.length} 份；编辑与发布请使用高级编辑器。</p></div>
                  <a class="portal-text-btn" href="#/editor">前往编辑<Icon name="arrow" size={15} /></a>
                </header>
                {papers.value.length ? (
                  <div class="portal-table-scroll">
                    <table class="portal-table">
                      <thead><tr><th>试卷</th><th>题量</th><th>总分</th><th>时长</th><th>版本</th></tr></thead>
                      <tbody>{papers.value.map((paper) => (
                        <tr key={paper.gid}>
                          <td><b class="portal-table-primary">{paper.name}</b><small class="portal-table-sub">{paper.profile || '试卷'}</small></td>
                          <td>{paper.questionCount}</td>
                          <td>{paper.totalScore || '—'}</td>
                          <td>{paper.durationMin ? `${paper.durationMin} 分钟` : '—'}</td>
                          <td class="portal-numeric">r{paper.rev}</td>
                        </tr>
                      ))}</tbody>
                    </table>
                  </div>
                ) : <Empty title="这个题组还没有试卷" />}
              </section>
            ) : null}
          </div>

          <aside class="portal-panel portal-import-panel">
            <header class="portal-panel-head">
              <div><h2>导入解析</h2><p>Excel / CSV / Word / 文本，大小由服务端限制。</p></div>
              <span class="portal-import-icon"><Icon name="upload" size={20} /></span>
            </header>
            <div class="portal-segmented portal-full-segmented">
              <button type="button" class={[importMode.value === 'file' && 'is-active']}
                onClick={() => { importMode.value = 'file'; importError.value = '' }}>上传文件</button>
              <button type="button" class={[importMode.value === 'text' && 'is-active']}
                onClick={() => { importMode.value = 'text'; importError.value = '' }}>粘贴文本</button>
            </div>

            {importMode.value === 'file' ? (
              <label class="portal-file-drop">
                <input type="file" accept=".xlsx,.xls,.csv,.docx,.txt,.md"
                  onChange={(event) => {
                    const input = event.target as HTMLInputElement
                    file.value = input.files?.[0] ?? null
                  }} />
                <Icon name="upload" size={26} />
                <b>{file.value?.name || '选择或拖入题库文件'}</b>
                <span>{file.value ? `${Math.max(1, Math.round(file.value.size / 1024))} KB · 点击可重新选择` : '支持 xlsx / csv / docx / txt'}</span>
              </label>
            ) : (
              <div class="portal-form">
                <Field label="文件名（可选）">
                  <input class="portal-input portal-touch" value={fileName.value} placeholder="粘贴题目.txt"
                    onInput={(event) => { fileName.value = (event.target as HTMLInputElement).value }} />
                </Field>
                <Field label="题目文本">
                  <textarea class="portal-input portal-textarea portal-import-text" rows={9} value={importText.value}
                    placeholder={'1. 题干……\nA. 选项……\nB. 选项……\n答案：A'}
                    onInput={(event) => { importText.value = (event.target as HTMLTextAreaElement).value }} />
                </Field>
              </div>
            )}

            {importError.value ? <ErrorNotice message={importError.value} /> : null}
            <button type="button" class="portal-btn portal-btn-primary portal-touch portal-import-submit"
              disabled={importing.value} onClick={() => void submitImport()}>
              {importing.value ? <><span class="portal-spinner" />正在解析…</> : '上传并解析'}
            </button>

            {importResult.value ? (
              <section class="portal-import-result" aria-live="polite">
                <div class="portal-import-result-head">
                  <Badge status={importResult.value.status} />
                  <span>{importResult.value.fileName || file.value?.name || '文本导入'}</span>
                </div>
                {importResult.value.error ? <ErrorNotice message={importResult.value.error} /> : null}
                <div class="portal-import-counts">
                  <div><strong>{candidateCount()}</strong><span>{nestedCandidates() ? '候选方案' : '候选题目'}{nestedCandidates() ? ` · ${candidateQuestions().length} 题` : ''}</span></div>
                  <div><strong>{issueCount()}</strong><span>异常 / 提醒</span></div>
                </div>
                <p class="portal-import-note"><Icon name="warning" size={15} />解析结果不会直接写入题库。请进入高级编辑器选择候选、修正问题并发布。</p>

                {issues().length ? (
                  <div class="portal-issue-list">
                    <h3>逐行问题</h3>
                    {issues().map((issue, index) => (
                      <div class={['portal-issue', `is-${(issue.level || 'warn').toLowerCase()}`]}
                        key={`${issue.tempId}-${issue.code}-${index}`}>
                        <Badge tone={(issue.level || '').toLowerCase() === 'error' ? 'bad' : 'warn'}
                          text={issue.level === 'error' ? '错误' : '提醒'} />
                        <div><b>{issueLine(issue)}{issue.code ? ` · ${issue.code}` : ''}</b>
                          <span>{issue.message || '未提供详细说明'}</span></div>
                      </div>
                    ))}
                  </div>
                ) : null}

                {candidateQuestions().length ? (
                  <details class="portal-candidate-preview">
                    <summary>预览前 {Math.min(candidateQuestions().length, 20)} 道候选题目</summary>
                    {candidateQuestions().slice(0, 20).map((candidate: ImportCandidate, index) => (
                      <div class="portal-candidate" key={candidate.tempId || index}>
                        <b>{index + 1}. {answerText(candidate.stem) || '（无题干）'}</b>
                        <small>{candidate.type || '未识别题型'}{candidate.answer ? ` · 答案：${answerText(candidate.answer)}` : ''}</small>
                      </div>
                    ))}
                  </details>
                ) : null}
              </section>
            ) : null}
          </aside>
        </div>
      </div>
    )
  },
})
