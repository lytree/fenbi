import { defineComponent, ref } from 'vue'
import { clientEnd } from '../platform'
import { closeTool, TYPE_SHORT } from '../store'
import { PAPER_KINDS, PAPER_KIND_LABEL } from '../types'
import {
  clearServerSession, loadServerSession, serverLibraries, serverLogin, serverPaper, serverPapers,
  serverSets, serverUpdatePaperMetadata, serverUploadLocalToRemote, type ServerLibrary, type ServerPaper,
  type ServerPaperSummary, type ServerSession, type ServerSet,
} from '../server-api'

/**
 * 中心服务端登录、浏览与试卷发布。
 *
 * 由服务端托管（`/web/`）时，这里也是编辑器的登录入口：登录成功后整页刷新，
 * 编辑器进入服务器模式，直接在「题库 / 组 / 卷 / 题」上编辑并发布。
 */
export default defineComponent({
  name: 'ServerPane',
  setup() {
    // 被服务端托管时，地址就是当前页面，省得用户手填
    const hosted = typeof window !== 'undefined' && window.location.pathname.startsWith('/web')
    const baseUrl = ref(hosted ? window.location.origin : '')
    const identifier = ref('')
    const password = ref('')
    const session = ref<ServerSession | null>(null)
    const libraries = ref<ServerLibrary[]>([])
    const sets = ref<ServerSet[]>([])
    const papers = ref<ServerPaperSummary[]>([])
    const paper = ref<ServerPaper | null>(null)
    const currentSet = ref<ServerSet | null>(null)
    const filterKind = ref('all')
    const filterYear = ref('')
    const filterRegion = ref('')
    const loading = ref(false)
    const error = ref('')
    // 本机（QBank.Web）→ 中心服务端：只在当前会话就是本机服务时出现。
    const remoteBaseUrl = ref('')
    const remoteIdentifier = ref('')
    const remotePassword = ref('')
    const uploading = ref(false)
    const uploadMessage = ref('')

    const fail = (e: unknown) => { error.value = e instanceof Error ? e.message : '请求失败' }

    const loadLibraries = async (s: ServerSession) => {
      libraries.value = await serverLibraries(s)
      sets.value = []
      papers.value = []
      paper.value = null
    }

    const boot = async () => {
      const saved = loadServerSession()
      if (!saved) return
      session.value = saved
      baseUrl.value = saved.baseUrl
      identifier.value = saved.identifier
      loading.value = true
      error.value = ''
      try {
        await loadLibraries(saved)
      } catch (e) {
        fail(e)
      } finally {
        loading.value = false
      }
    }
    void boot()

    const login = async () => {
      if (loading.value) return
      if (!baseUrl.value.trim() || !identifier.value.trim() || !password.value) {
        error.value = '把服务地址、账号、密码都填上'
        return
      }
      loading.value = true
      error.value = ''
      try {
        const s = await serverLogin(baseUrl.value, identifier.value, password.value)
        session.value = s
        password.value = ''
        await loadLibraries(s)
        // 由服务器托管（/web）时，登录成功直接重载进入「服务器模式」编辑器
        if (window.location.pathname.startsWith('/web')) window.location.reload()
      } catch (e) {
        fail(e)
      } finally {
        loading.value = false
      }
    }

    const logout = () => {
      clearServerSession()
      session.value = null
      libraries.value = []
      sets.value = []
      papers.value = []
      paper.value = null
      error.value = ''
      if (window.location.pathname.startsWith('/web')) window.location.reload()
    }

    const openLibrary = async (library: ServerLibrary) => {
      if (!session.value || loading.value) return
      loading.value = true
      error.value = ''
      try {
        sets.value = await serverSets(session.value, library.gid)
        papers.value = []
        paper.value = null
      } catch (e) {
        fail(e)
      } finally {
        loading.value = false
      }
    }

    const openSet = async (set: ServerSet) => {
      if (!session.value || loading.value) return
      loading.value = true
      error.value = ''
      try {
        currentSet.value = set
        papers.value = await serverPapers(session.value, set.gid, {
          sourceKind: filterKind.value,
          examYear: filterYear.value,
          examRegion: filterRegion.value,
        })
        paper.value = null
      } catch (e) {
        fail(e)
      } finally {
        loading.value = false
      }
    }

    const reloadPapers = async () => {
      if (!currentSet.value) return
      await openSet(currentSet.value)
    }

    const changePublication = async (item: ServerPaperSummary, state: string) => {
      if (!session.value || loading.value || clientEnd.value) return
      const payload = { published: state !== 'draft', allowDownload: state === 'download' }
      loading.value = true
      error.value = ''
      try {
        const result = await serverUpdatePaperMetadata(session.value, item.gid, item.rev, payload)
        Object.assign(item, payload, { rev: result.rev })
      } catch (e) {
        fail(e)
      } finally {
        loading.value = false
      }
    }

    const openPaper = async (summary: ServerPaperSummary) => {
      if (!session.value || loading.value) return
      loading.value = true
      error.value = ''
      try {
        paper.value = await serverPaper(session.value, summary.gid)
      } catch (e) {
        fail(e)
      } finally {
        loading.value = false
      }
    }

    const isLocalService = () => {
      const s = session.value
      if (!s) return false
      try {
        return new URL(s.baseUrl).origin === window.location.origin
      } catch {
        return false
      }
    }

    const uploadLocal = async () => {
      const s = session.value
      if (!s || uploading.value) return
      if (!remoteBaseUrl.value.trim() || !remoteIdentifier.value.trim() || !remotePassword.value) {
        error.value = '把目标服务地址、账号、密码都填上'
        return
      }
      uploading.value = true
      error.value = ''
      uploadMessage.value = ''
      try {
        const result = await serverUploadLocalToRemote(s, {
          baseUrl: remoteBaseUrl.value.trim(),
          identifier: remoteIdentifier.value.trim(),
          password: remotePassword.value,
        })
        uploadMessage.value = `已上传并恢复，快照 ${result.snapshotId}`
        remotePassword.value = ''
      } catch (e) {
        fail(e)
      } finally {
        uploading.value = false
      }
    }

    const listButton = (label: string, sub: string, onClick: () => void) => (
      <button type="button" class="srv-item" onClick={onClick}>
        <span class="srv-item-title">{label}</span>
        {sub ? <span class="srv-item-sub">{sub}</span> : null}
      </button>
    )

    return () => (
      <div class="server-pane" data-server-pane>
        {!session.value
          ? (
            <div class="srv-login">
              <div class="spec-section">
                <div class="spec-section-head">
                  <b>登录中心服务端</b>
                  <span class="mini-hint">登录后可浏览与编辑当前服务端题库</span>
                </div>
                <label class="spec-field">
                  <span>服务地址</span>
                  <input
                    class="field"
                    value={baseUrl.value}
                    placeholder="如 http://192.168.1.10:8787"
                    onInput={(e) => { baseUrl.value = (e.target as HTMLInputElement).value }}
                  />
                </label>
                <div class="spec-grid-row">
                  <label class="spec-field">
                    <span>账号</span>
                    <input
                      class="field"
                      value={identifier.value}
                      onInput={(e) => { identifier.value = (e.target as HTMLInputElement).value }}
                    />
                  </label>
                  <label class="spec-field">
                    <span>密码</span>
                    <input
                      class="field"
                      type="password"
                      value={password.value}
                      onKeydown={(e) => { if ((e as KeyboardEvent).key === 'Enter') void login() }}
                      onInput={(e) => { password.value = (e.target as HTMLInputElement).value }}
                    />
                  </label>
                </div>
                <div class="srv-actions">
                  <button class="primary sm" disabled={loading.value} onClick={() => void login()}>
                    {loading.value ? '登录中…' : '登录'}
                  </button>
                  <span class="mini-hint">本机服务：`dotnet run --project src/QBank.Web`</span>
                </div>
              </div>
            </div>
          )
          : (
            <>
              <div class="srv-head">
                <b>服务器题库</b>
                <span class="mini-hint">{session.value.identifier} @ {session.value.baseUrl}</span>
                <span class="grow"></span>
                <button class="ghost sm" onClick={() => { logout() }}>退出登录</button>
                <button class="ghost sm" onClick={() => closeTool()}>关闭</button>
              </div>

              <div class="srv-columns">
                <section class="srv-col">
                  <div class="srv-col-head">题库 {libraries.value.length}</div>
                  {libraries.value.map((library) => listButton(
                    library.name,
                    `组 ${library.setCount} · 卷 ${library.paperCount} · 题 ${library.questionCount}`,
                    () => void openLibrary(library),
                  ))}
                  {!libraries.value.length && !loading.value
                    ? <div class="srv-empty">服务端还没有题库，先从手机上传一份备份。</div>
                    : null}
                </section>

                <section class="srv-col">
                  <div class="srv-col-head">组 {sets.value.length}</div>
                  {sets.value.map((set) => listButton(
                    set.title,
                    `卷 ${set.paperCount} · 题 ${set.questionCount}`,
                    () => void openSet(set),
                  ))}
                  {!sets.value.length ? <div class="srv-empty">选一个题库看组</div> : null}
                </section>

                <section class="srv-col">
                  <div class="srv-col-head">卷 {papers.value.length}</div>
                  <div class="srv-filters">
                    <select
                      class="field"
                      value={filterKind.value}
                      onChange={(e) => {
                        filterKind.value = (e.target as HTMLSelectElement).value
                        void reloadPapers()
                      }}
                    >
                      <option value="all">全部卷种</option>
                      {PAPER_KINDS.map((kind) => (
                        <option value={kind}>{PAPER_KIND_LABEL[kind]}</option>
                      ))}
                    </select>
                    <input
                      class="field"
                      value={filterYear.value}
                      placeholder="年份"
                      onInput={(e) => { filterYear.value = (e.target as HTMLInputElement).value }}
                      onChange={() => void reloadPapers()}
                    />
                    <input
                      class="field"
                      value={filterRegion.value}
                      placeholder="地区"
                      onInput={(e) => { filterRegion.value = (e.target as HTMLInputElement).value }}
                      onChange={() => void reloadPapers()}
                    />
                  </div>
                  {papers.value.map((item) => (
                    <div key={item.gid} class="srv-paper-row">
                      {listButton(
                        item.name,
                        [
                          item.profile,
                          item.sourceKind ? item.sourceKind : '',
                          item.examYear || '',
                          item.examRegion || '',
                          `题 ${item.questionCount}`,
                          item.missingAnswers ? `缺答案 ${item.missingAnswers}` : '',
                        ].filter(Boolean).join(' · '),
                        () => void openPaper(item),
                      )}
                      {!clientEnd.value && item.published !== undefined && item.allowDownload !== undefined && (
                        <select
                          class="field"
                          aria-label={`《${item.name}》发布状态`}
                          disabled={loading.value}
                          value={!item.published ? 'draft' : item.allowDownload ? 'download' : 'locked'}
                          onChange={(event) => {
                            const select = event.target as HTMLSelectElement
                            const next = select.value
                            select.value = !item.published ? 'draft' : item.allowDownload ? 'download' : 'locked'
                            void changePublication(item, next)
                          }}
                        >
                          <option value="draft">草稿</option>
                          <option value="locked">已发布 · 禁止下载</option>
                          <option value="download">已发布 · 允许下载</option>
                        </select>
                      )}
                    </div>
                  ))}
                  {!papers.value.length ? <div class="srv-empty">选一个组看卷</div> : null}
                </section>
              </div>

              {isLocalService()
                ? (
                  <section class="spec-section">
                    <div class="spec-section-head">
                      <b>本机 → 中心服务端</b>
                      <span class="mini-hint">上传本机题库快照并恢复到目标服务端，目标端原有题库会被替换</span>
                    </div>
                    <label class="spec-field">
                      <span>目标服务地址</span>
                      <input
                        class="field"
                        value={remoteBaseUrl.value}
                        placeholder="如 https://qbank.example.com"
                        onInput={(e) => { remoteBaseUrl.value = (e.target as HTMLInputElement).value }}
                      />
                    </label>
                    <div class="spec-grid-row">
                      <label class="spec-field">
                        <span>账号</span>
                        <input
                          class="field"
                          value={remoteIdentifier.value}
                          onInput={(e) => { remoteIdentifier.value = (e.target as HTMLInputElement).value }}
                        />
                      </label>
                      <label class="spec-field">
                        <span>密码</span>
                        <input
                          class="field"
                          type="password"
                          value={remotePassword.value}
                          onInput={(e) => { remotePassword.value = (e.target as HTMLInputElement).value }}
                        />
                      </label>
                    </div>
                    <div class="srv-actions">
                      <button class="primary sm" disabled={uploading.value} onClick={() => void uploadLocal()}>
                        {uploading.value ? '上传中…' : '上传本机题库'}
                      </button>
                      {uploadMessage.value ? <span class="mini-hint">{uploadMessage.value}</span> : null}
                    </div>
                  </section>
                )
                : null}
            </>
          )}

        {error.value
          ? <div class="lesson-notice error" role="alert">{error.value}</div>
          : null}

        {paper.value
          ? (
            <section class="srv-paper">
              <div class="srv-paper-head">
                <b>{paper.value.name}</b>
                <span class="mini-hint">
                  卷型 {paper.value.profile}
                  {paper.value.sourceKind ? ` · 卷种 ${paper.value.sourceKind}` : ''}
                  {paper.value.examYear ? ` · ${paper.value.examYear}` : ''}
                  {paper.value.examRegion ? ` · ${paper.value.examRegion}` : ''}
                  {' '}· {paper.value.questions.length} 题
                  {paper.value.durationMin ? ` · ${paper.value.durationMin} 分钟` : ''}
                </span>
              </div>
              {paper.value.description
                ? <div class="srv-paper-desc">{paper.value.description}</div>
                : null}
              <div class="srv-questions">
                {paper.value.questions.map((q, index) => (
                  <article class="srv-q" key={q.gid}>
                    <div class="srv-q-head">
                      <span class="srv-q-no">{index + 1}</span>
                      <span class="srv-q-type">{TYPE_SHORT[q.type as keyof typeof TYPE_SHORT] ?? q.type}</span>
                      {q.disabled ? <span class="sr-badge">已禁用</span> : null}
                      {!q.answer.trim() ? <span class="sr-badge bad">缺答案</span> : null}
                    </div>
                    {q.material ? <div class="srv-material">{q.material}</div> : null}
                    <div class="srv-stem">{q.stem || '（缺题干）'}</div>
                    {q.options.length
                      ? (
                        <ol class="srv-options">
                          {q.options.map((option, i) => (
                            <li>
                              <b>{typeof option === 'string' ? String.fromCharCode(65 + i) : (option.key ?? String.fromCharCode(65 + i))}.</b>{' '}
                              {typeof option === 'string' ? option : (option.text ?? option.t ?? '')}
                            </li>
                          ))}
                        </ol>
                      )
                      : null}
                    <div class="srv-answer">答案：{q.answer || '（待补）'}</div>
                    {q.analysis ? <div class="srv-analysis">解析：{q.analysis}</div> : null}
                  </article>
                ))}
              </div>
            </section>
          )
          : null}

        {loading.value ? <div class="srv-loading">读取中…</div> : null}
      </div>
    )
  },
})
