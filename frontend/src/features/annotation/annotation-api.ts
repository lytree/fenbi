import { ServerRequestError, loadServerSession, request, type ServerSession } from '../../shared/api/server-api'
import type { AnnotationConflictDetails, AnnotationDto, AnnotationScope } from './annotation-model'
import type { LessonScript } from '../lesson/lesson'

/**
 * 工作台专用 API：只走 /v1/editor，不加入 client-api，也不在 /client/ 暴露。
 * request() 自动携带 Bearer；批注没有公开静态资源 URL。
 */

function session(): ServerSession {
  const current = loadServerSession()
  if (!current) throw new ServerRequestError('请先登录 Server 管理账号', 401, 'UNAUTHORIZED')
  return current
}

function queryString(scope: AnnotationScope): string {
  const query = new URLSearchParams()
  for (const [key, value] of Object.entries(scope)) {
    if (typeof value === 'number') query.set(key, String(value))
    else if (value) query.set(key, value)
  }
  return query.toString()
}

export async function loadAnnotation(scope: AnnotationScope): Promise<{
  annotation: AnnotationDto | null
  rev: number
  updatedAt: number
}> {
  return request(session(), `/v1/editor/annotations?${queryString(scope)}`)
}

export async function saveAnnotation(
  scope: AnnotationScope,
  payload: unknown,
  baseRev: number,
  options: { overwrite?: boolean } = {},
): Promise<{ ok: boolean; annotation: AnnotationDto; rev: number; updatedAt: number }> {
  return request(session(), '/v1/editor/annotations', {
    method: 'PUT',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      scope,
      baseRev,
      payload,
      ...(options.overwrite ? { conflictResolution: 'overwrite' } : {}),
    }),
  })
}

export async function deleteAnnotation(scope: AnnotationScope, baseRev: number): Promise<{ ok: boolean }> {
  return request(session(), `/v1/editor/annotations?${queryString(scope)}&rev=${baseRev}`, {
    method: 'DELETE',
  })
}

export interface AnnotationPaper {
  gid: string
  name: string
  questions: AnnotationQuestion[]
}

export interface AnnotationQuestion {
  gid: string
  paperGid: string
  position: number
  type: string
  stem: string
  material: string
  options: { key?: string; text?: string; k?: string; t?: string }[] | string[]
  answer: string
  analysis: string
  knowledge: string
  keywords?: string
  score?: number
  disabled?: boolean
  rev?: number
}

export interface AnnotationRecordDetail {
  gid: string
  paperGid: string
  paperName: string
  name: string
  status?: string
  submittedAt?: number
  answers: {
    questionGid: string
    position: number
    type: string
    stem: string
    material: string
    options: AnnotationQuestion['options']
    answer: string
    analysis: string
    knowledge: string
    keywords?: string
    snapshotFingerprint?: string
    snapshotVersion?: number
    snapshotAvailable?: boolean
    snapshotContentDigest?: string
    full?: number
    earned?: number
    userAnswer?: string
    responseJson?: unknown
    gradingJson?: unknown
    pendingReview?: boolean
    pending?: boolean
    reviewStatus?: string
  }[]
}

export async function loadAnnotationPaper(paperGid: string): Promise<AnnotationPaper> {
  return request(session(), `/v1/editor/papers/${encodeURIComponent(paperGid)}?includeDisabled=true`)
}

export async function loadAnnotationRecord(recordGid: string): Promise<AnnotationRecordDetail> {
  return request(session(), `/v1/records/${encodeURIComponent(recordGid)}?snapshotOnly=true`)
}

export async function loadAnnotationScript(questionGid: string): Promise<{
  script: LessonScript | null
  currentContentVersion?: string
  invalidOptionRefs?: string[]
}> {
  return request(session(), `/v1/lessons/${encodeURIComponent(questionGid)}`)
}

export interface AnnotationContext {
  paperGid: string
  paperName: string
  recordGid: string
  questionGid: string
  questionPaperGid: string
  recordContentFingerprint: string
  fingerprints: Record<string, string>
  snapshotFingerprints: Record<string, string>
  itemFingerprints: Record<string, string>
}

export async function loadAnnotationContext(target: {
  paperGid?: string
  recordGid?: string
  questionGid?: string
}): Promise<AnnotationContext> {
  const query = new URLSearchParams()
  if (target.paperGid) query.set('paperGid', target.paperGid)
  if (target.recordGid) query.set('recordGid', target.recordGid)
  if (target.questionGid) query.set('questionGid', target.questionGid)
  return request(session(), `/v1/editor/annotation-context?${query.toString()}`)
}

export function conflictDetails(error: unknown): AnnotationConflictDetails | null {
  if (!(error instanceof ServerRequestError) || error.status !== 409) return null
  return (error.details ?? null) as AnnotationConflictDetails | null
}

export function isConflict(error: unknown): boolean {
  return error instanceof ServerRequestError && error.status === 409
}

export function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : '批注保存失败'
}
