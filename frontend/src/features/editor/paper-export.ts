import { contentPrefix, request, type ServerSession } from '../../shared/api/server-api'

export type PaperAnswerMode = 'student' | 'practice' | 'teacher'

export interface ExportJob {
  id: string
  status: 'queued' | 'ready' | 'failed'
  mode: PaperAnswerMode
  fingerprint: string
  pageCount: number
  errorCode?: string | null
  pdfUrl?: string | null
  pageUrlTemplate?: string | null
}

export interface RenderManifest {
  schemaVersion: number
  contentFingerprint: string
  answerMode: PaperAnswerMode
  title: string
  questions: unknown[]
  formulas: Array<{ key: string; tex: string; display: boolean }>
  resources: Array<{
    kind: 'formula' | 'image'
    reference: string
    key?: string
    url?: string
    status: string
    widthEm?: number
    heightEm?: number
    depthEm?: number
    baselineEm?: number
    errorCode?: string | null
  }>
  missingResources: string[]
}

export async function fetchManifest(session: ServerSession, gid: string, mode: PaperAnswerMode, signal?: AbortSignal): Promise<RenderManifest> {
  return request<RenderManifest>(session, `${contentPrefix()}/papers/${encodeURIComponent(gid)}/render-manifest?mode=${mode}`, { signal })
}

export async function startExport(session: ServerSession, gid: string, mode: PaperAnswerMode, signal?: AbortSignal): Promise<ExportJob> {
  return request<ExportJob>(session, `${contentPrefix()}/papers/${encodeURIComponent(gid)}/exports?mode=${mode}`, { method: 'POST', signal })
}

export async function pollExport(session: ServerSession, gid: string, id: string, signal?: AbortSignal): Promise<ExportJob> {
  for (let i = 0; i < 240; i++) {
    if (signal?.aborted) throw new DOMException('已取消', 'AbortError')
    const job = await request<ExportJob>(session, `${contentPrefix()}/papers/${encodeURIComponent(gid)}/exports/${encodeURIComponent(id)}`, { signal })
    if (job.status === 'ready' || job.status === 'failed') return job
    await new Promise(resolve => setTimeout(resolve, 500))
  }
  throw new Error('导出超时，请稍后重试')
}

async function authorizedBlob(session: ServerSession, path: string, signal?: AbortSignal): Promise<Blob> {
  const response = await fetch(`${session.baseUrl}${path}`, {
    headers: { authorization: `Bearer ${session.token}` }, signal,
  })
  if (response.status === 409) throw new Error('试卷内容已变化，请重新导出')
  if (!response.ok) throw new Error(`下载失败（${response.status}）`)
  return response.blob()
}

export async function downloadPdf(session: ServerSession, job: ExportJob, signal?: AbortSignal): Promise<void> {
  if (!job.pdfUrl) throw new Error('PDF 尚未就绪')
  const blob = await authorizedBlob(session, job.pdfUrl.replace(/^\/v1\/papers\//, `${contentPrefix()}/papers/`), signal)
  signal?.throwIfAborted()
  const url = URL.createObjectURL(blob)
  const anchor = document.createElement('a')
  anchor.href = url
  anchor.download = `qbank-${job.mode}.pdf`
  anchor.click()
  setTimeout(() => URL.revokeObjectURL(url), 60_000)
}

export async function fetchPageUrl(session: ServerSession, gid: string, job: ExportJob,
  page: number, signal?: AbortSignal): Promise<string> {
  const blob = await authorizedBlob(session,
    `${contentPrefix()}/papers/${encodeURIComponent(gid)}/exports/${encodeURIComponent(job.id)}/pages/${page}`, signal)
  signal?.throwIfAborted()
  return URL.createObjectURL(blob)
}
