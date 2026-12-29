import { defineComponent, onBeforeUnmount, ref, watch } from 'vue'
import { currentSheet } from '../../features/editor/paper-store'
import { openStudio } from '../../features/lesson/lecture-model'
import { loadServerSession } from '../../shared/api/server-api'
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
    const error = ref('')
    const job = ref<ExportJob | null>(null)
    const manifest = ref<RenderManifest | null>(null)
    const pages = ref<string[]>([])
    const showPreview = ref(false)
    /** 逐页预览缩放：只改图片显示宽度，放大后由容器横向滚动 */
    const zoom = ref(1)
    let controller: AbortController | null = null

    const close = () => {
      controller?.abort()
      paperExportState.value.open = false
      pages.value.forEach(url => URL.revokeObjectURL(url))
      pages.value = []
      job.value = null
      manifest.value = null
      error.value = ''
      showPreview.value = false
    }

    const run = async () => {
      const session = loadServerSession()
      const target = paperExportState.value
      if (!session || !target.gid) { error.value = '请先登录中心 Server'; return }
      controller?.abort()
      controller = new AbortController()
      busy.value = true
      error.value = ''
      job.value = null
      pages.value.forEach(url => URL.revokeObjectURL(url))
      pages.value = []
      try {
        manifest.value = await fetchManifest(session, target.gid, mode.value)
        const started = await startExport(session, target.gid, mode.value)
        job.value = started
        const ready = await pollExport(session, target.gid, started.id, controller.signal)
        job.value = ready
        if (ready.status !== 'ready') throw new Error(ready.errorCode === 'RENDERER_UNAVAILABLE' ? 'Server 未安装 Typst' : '排版失败，请查看 Server 日志')
      } catch (e) {
        if ((e as Error).name !== 'AbortError') error.value = (e as Error).message || '导出失败'
      } finally { busy.value = false }
    }

    const preview = async () => {
      const session = loadServerSession()
      const current = job.value
      if (!session || !current || current.status !== 'ready') return
      busy.value = true
      error.value = ''
      try {
        const urls: string[] = []
        for (let page = 1; page <= current.pageCount; page++)
          urls.push(await fetchPageUrl(session, paperExportState.value.gid, current, page, controller?.signal))
        pages.value = urls
        showPreview.value = true
      } catch (e) { error.value = (e as Error).message }
      finally { busy.value = false }
    }

    const savePdf = async () => {
      const session = loadServerSession()
      if (!session || !job.value) return
      busy.value = true
      try { await downloadPdf(session, job.value, controller?.signal) }
      catch (e) { error.value = (e as Error).message }
      finally { busy.value = false }
    }

    watch(() => paperExportState.value.open, open => { if (open) void run() })
    watch(mode, () => { if (paperExportState.value.open) void run() })
    onBeforeUnmount(() => controller?.abort())

    return () => {
      const state = paperExportState.value
      if (!state.open) return null
      const missing = manifest.value?.resources.filter(r => r.status === 'missing') ?? []
      const failed = manifest.value?.resources.filter(r => r.status === 'error') ?? []
      return (
        <div class="modal-mask" onPointerdown={e => { if (e.target === e.currentTarget) close() }}>
          <div class="modal paper-export-dialog" role="dialog" aria-modal="true" aria-label="A4 整卷导出">
            <h3>A4 打印 / PDF · {state.title}</h3>
            <div class="mbody">
              <div class="seg paper-export-modes" role="group" aria-label="答案模式">
                {([['student', '学生版'], ['practice', '练习解析版'], ['teacher', '教师版']] as const).map(([value, label]) => (
                  <button key={value} class={['seg-btn', mode.value === value && 'on']} disabled={busy.value}
                    onClick={() => { mode.value = value }}>{label}</button>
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
              {busy.value ? <p class="paper-export-progress" aria-live="polite">正在生成 PDF 和逐页预览，请稍候…</p> : null}
              {showPreview.value && pages.value.length ? (
                <>
                  <div class="seg sm paper-export-zoom" role="group" aria-label="预览缩放">
                    {[0.75, 1, 1.25].map(z => (
                      <button key={z} class={['seg-btn', zoom.value === z && 'on']}
                        onClick={() => { zoom.value = z }}>{Math.round(z * 100)}%</button>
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
              <button class="ghost sm" onClick={close}>关闭</button>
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
      )
    }
  },
})

export function currentPaperGid(): string {
  const sheet = currentSheet() as unknown as { serverGid?: string; paperGid?: string } | null
  return sheet?.serverGid || sheet?.paperGid || ''
}
