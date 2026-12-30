import { Teleport, defineComponent, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { usePanelFocus } from '../../shared/ui/panel-focus'
import { currentSheet, ui } from '../../features/editor/paper-store'
import { openStudio } from '../../features/lesson/lecture-model'
import { loadServerSession, type ServerSession } from '../../shared/api/server-api'
import {
  downloadPdf, fetchManifest, fetchPageUrl, pollExport, startExport,
  type ExportJob, type PaperAnswerMode, type RenderManifest,
} from '../../features/editor/paper-export'

export const paperExportState = ref<{ open: boolean; gid: string; title: string }>({ open: false, gid: '', title: '' })

export function openPaperExport(gid: string, title: string): void {
  if (!gid) return
  paperExportState.value = { open: true, gid, title }
}

export default defineComponent({
  name: 'PaperExportDialog',
  setup() {
    const mode = ref<PaperAnswerMode>('student')
    const busy = ref(false)
    const phase = ref<'render' | 'preview' | 'download'>('render')
    const error = ref('')
    const job = ref<ExportJob | null>(null)
    const manifest = ref<RenderManifest | null>(null)
    const pages = ref<string[]>([])
    const showPreview = ref(false)
    const zoom = ref(1)
    const dialog = ref<HTMLElement | null>(null)
    type Owner = { session: ServerSession; gid: string; mode: PaperAnswerMode }
    type Operation = Owner & { controller: AbortController; pending: string[] }
    let active: Operation | null = null
    let readyOwner: Owner | null = null
    const revoke = (urls: string[]) => urls.forEach(url => URL.revokeObjectURL(url))
    const sameSession = (a: ServerSession, b: ServerSession | null) => !!b && a.baseUrl === b.baseUrl && a.identifier === b.identifier && a.accountId === b.accountId && a.token === b.token
    const owns = (owner: Owner) => paperExportState.value.open && paperExportState.value.gid === owner.gid && mode.value === owner.mode && sameSession(owner.session, loadServerSession())
    const current = (op: Operation) => active === op && !op.controller.signal.aborted && owns(op)
    const cancel = () => {
      const op = active; active = null
      op?.controller.abort()
      if (op) { revoke(op.pending); op.pending = [] }
      busy.value = false
    }
    const clearPages = () => { revoke(pages.value); pages.value = []; showPreview.value = false; zoom.value = 1 }
    const reset = () => { cancel(); clearPages(); readyOwner = null; job.value = null; manifest.value = null; error.value = '' }
    const close = () => { paperExportState.value.open = false; reset() }
    usePanelFocus(dialog, close, () => !!ui.modal, undefined, () => paperExportState.value.open)
    const begin = (owner: Owner, kind: typeof phase.value): Operation => {
      cancel()
      const op = { ...owner, controller: new AbortController(), pending: [] }
      active = op; phase.value = kind; busy.value = true; error.value = ''
      return op
    }
    const finish = (op: Operation) => {
      // Partial preview URLs belong to this operation until ownership transfers.
      revoke(op.pending); op.pending = []
      if (active !== op) return
      active = null; busy.value = false
      if (!owns(op)) { reset(); if (paperExportState.value.open) error.value = '登录或试卷已变化，请重新导出' }
    }
    const fail = (op: Operation, e: unknown, fallback: string) => {
      if (current(op) && (e as Error)?.name !== 'AbortError') error.value = (e as Error)?.message || fallback
    }
    const run = async () => {
      reset()
      const session = loadServerSession(), gid = paperExportState.value.gid
      if (!session || !gid) { error.value = '请先登录中心 Server'; return }
      const op = begin({ session, gid, mode: mode.value }, 'render'), signal = op.controller.signal
      try {
        const info = await fetchManifest(op.session, op.gid, op.mode, signal)
        if (!current(op)) return
        if (info.answerMode !== op.mode) throw new Error('答案模式已变化，请重新导出')
        manifest.value = info
        const started = await startExport(op.session, op.gid, op.mode, signal)
        if (!current(op)) return
        if (started.mode !== op.mode || started.fingerprint !== info.contentFingerprint) throw new Error('试卷内容已变化，请重新导出')
        job.value = started
        const ready = await pollExport(op.session, op.gid, started.id, signal)
        if (!current(op)) return
        if (ready.id !== started.id || ready.mode !== op.mode || ready.fingerprint !== info.contentFingerprint) throw new Error('试卷内容已变化，请重新导出')
        if (ready.status !== 'ready') throw new Error(ready.errorCode === 'RENDERER_UNAVAILABLE' ? 'Server 未安装 Typst' : '排版失败，请查看 Server 日志')
        job.value = ready; readyOwner = op
      } catch (e) { fail(op, e, '导出失败'); if (current(op)) { job.value = null; readyOwner = null } }
      finally { finish(op) }
    }
    const getReady = () => {
      if (!readyOwner || !job.value || job.value.status !== 'ready') return null
      if (!owns(readyOwner)) { reset(); error.value = '登录或试卷已变化，请重新导出'; return null }
      return { owner: readyOwner, job: job.value }
    }
    const preview = async () => {
      const ready = getReady(); if (!ready) return
      const op = begin(ready.owner, 'preview')
      try {
        for (let page = 1; page <= ready.job.pageCount; page++) {
          if (!current(op)) return
          const url = await fetchPageUrl(op.session, op.gid, ready.job, page, op.controller.signal)
          if (!current(op)) { URL.revokeObjectURL(url); return }
          op.pending.push(url)
        }
        if (!current(op)) return
        revoke(pages.value); pages.value = op.pending; op.pending = []; showPreview.value = true
      } catch (e) { fail(op, e, '预览失败') }
      finally { finish(op) }
    }
    const savePdf = async () => {
      const ready = getReady(); if (!ready) return
      const op = begin(ready.owner, 'download')
      try { await downloadPdf(op.session, ready.job, op.controller.signal) }
      catch (e) { fail(op, e, '下载失败') }
      finally { finish(op) }
    }
    const selectMode = (value: PaperAnswerMode) => { if (mode.value !== value && !busy.value) { mode.value = value; void run() } }
    const checkSession = () => {
      const owner = active ?? readyOwner
      if (owner && !owns(owner)) { reset(); if (paperExportState.value.open) error.value = '登录状态已变化，请重新导出' }
    }
    watch(() => [paperExportState.value.open, paperExportState.value.gid] as const, ([open, gid], old) => {
      if (!open) { reset(); return }
      if (!old?.[0] || old[1] !== gid) { mode.value = 'student'; void run() }
    }, { immediate: true, flush: 'sync' })
    onMounted(() => window.addEventListener('storage', checkSession))
    onBeforeUnmount(() => { window.removeEventListener('storage', checkSession); close() })

    return () => {
      const state = paperExportState.value
      if (!state.open) return null
      const missing = manifest.value?.resources.filter(r => r.status === 'missing') ?? []
      const failed = manifest.value?.resources.filter(r => r.status === 'error') ?? []
      return (
        <Teleport to="body">
        <div class="modal-mask" onPointerdown={e => { if (e.target === e.currentTarget) close() }}>
          <div ref={dialog} class="modal paper-export-dialog" role="dialog" aria-modal="true" aria-label="A4 整卷导出" tabindex={-1}>
            <h3>A4 打印 / PDF · {state.title}</h3>
            <div class="mbody">
              <div class="seg paper-export-modes" role="group" aria-label="答案模式">
                {([['student', '学生版'], ['practice', '练习解析版'], ['teacher', '教师版']] as const).map(([value, label]) => (
                  <button key={value} class={['seg-btn', mode.value === value && 'on']} disabled={busy.value}
                    aria-pressed={mode.value === value} onClick={() => selectMode(value)}>{label}</button>
                ))}
              </div>
              <p class="paper-export-hint">使用 Server 统一 Typst 排版；答题内容、选项和材料保持原生态页面，不影响日常作答。</p>
              {manifest.value ? <p class="paper-export-fingerprint">内容指纹：{manifest.value.contentFingerprint.slice(0, 12)} · 公式 {manifest.value.formulas.length} 个</p> : null}
              {missing.length || failed.length ? (
                <div class="paper-export-warning" role="status">
                  {missing.length ? `${missing.length} 张图片未导入或不可访问，将显示占位提示；` : ''}
                  {failed.length ? `${failed.length} 个公式排版失败，将显示原始 TeX；` : ''}
                  其余内容仍可导出。
                </div>
              ) : null}
              {error.value ? <div class="form-error" role="alert">{error.value}</div> : null}
              {busy.value ? <p class="paper-export-progress" aria-live="polite">{phase.value === 'render' ? '正在生成 PDF，请稍候…' : phase.value === 'preview' ? '正在读取逐页预览…' : '正在下载 PDF…'}</p> : null}
              {!busy.value && job.value?.status === 'ready' ? <p role="status" class="paper-export-fingerprint">PDF 已就绪 · {job.value.pageCount} 页</p> : null}
              {showPreview.value && pages.value.length ? (
                <>
                  <div class="seg sm paper-export-zoom" role="group" aria-label="预览缩放">
                    {[0.75, 1, 1.25].map(z => (
                      <button key={z} class={['seg-btn', zoom.value === z && 'on']}
                        aria-pressed={zoom.value === z} onClick={() => { zoom.value = z }}>{Math.round(z * 100)}%</button>
                    ))}
                  </div>
                  <div class="paper-export-preview" style={{ '--pe-zoom': String(zoom.value) } as Record<string, string>}>
                    {pages.value.map((url, i) => (
                      <figure key={url}><img src={url} alt={`第 ${i + 1} 页`} /><figcaption>第 {i + 1} 页</figcaption></figure>
                    ))}
                  </div>
                </>
              ) : null}
            </div>
            <div class="mfoot">
              <button class="ghost sm" data-panel-initial="" onClick={close}>关闭</button>
              {currentPaperGid()===paperExportState.value.gid && <button class="ghost sm" onClick={()=>{
                const sheet=currentSheet()
                if(!sheet)return
                try{openStudio(sheet,paperExportState.value.gid)}
                catch(e){error.value=e instanceof Error?e.message:'无法生成讲解课件'}
              }}>制作 PPTX</button>}
              {/* 失败后不必关掉重开：服务端可能只是暂时没装工具或超时，直接重跑同一次导出 */}
              {error.value && !busy.value ? (
                <button class="ghost sm" onClick={() => void run()}>重试</button>
              ) : null}
              <button class="ghost sm" disabled={busy.value || job.value?.status !== 'ready'} onClick={() => void preview()}>
                {showPreview.value ? '刷新预览' : '逐页预览'}
              </button>
              <button class="primary sm" disabled={busy.value || job.value?.status !== 'ready'} onClick={() => void savePdf()}>下载 PDF</button>
            </div>
          </div>
        </div>
        </Teleport>
      )
    }
  },
})

export function currentPaperGid(): string {
  const sheet = currentSheet() as unknown as { serverGid?: string; paperGid?: string } | null
  return sheet?.serverGid || sheet?.paperGid || ''
}
