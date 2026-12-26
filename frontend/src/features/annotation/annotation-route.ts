/** `/web/?annotation=1` 独立工作台定位参数；不使用 /client 路由。 */

export interface AnnotationRouteQuery {
  paperGid: string
  recordGid: string
  questionGid: string
  lessonStep: number
}

export function readAnnotationQuery(search = window.location.search): AnnotationRouteQuery | null {
  const params = new URLSearchParams(search)
  if (params.get('annotation') !== '1') return null
  const paperGid = params.get('paperGid') ?? ''
  const recordGid = params.get('recordGid') ?? ''
  const questionGid = params.get('questionGid') ?? ''
  if (!paperGid && !recordGid && !questionGid) return null
  const step = Number(params.get('step') ?? '-1')
  return {
    paperGid,
    recordGid,
    questionGid,
    lessonStep: Number.isInteger(step) ? step : -1,
  }
}

export function annotationHref(target: {
  paperGid?: string
  recordGid?: string
  questionGid?: string
  step?: number
}): string {
  if (!target.paperGid && !target.recordGid && !target.questionGid) return '/web/'
  const params = new URLSearchParams({ annotation: '1' })
  if (target.paperGid) params.set('paperGid', target.paperGid)
  if (target.recordGid) params.set('recordGid', target.recordGid)
  if (target.questionGid) params.set('questionGid', target.questionGid)
  if (target.step !== undefined && target.step >= 0) params.set('step', String(target.step))
  return `/web/?${params.toString()}`
}

export function updateAnnotationQuery(target: {
  paperGid?: string
  recordGid?: string
  questionGid?: string
  step?: number
}): void {
  const href = annotationHref(target)
  window.history.replaceState(null, '', href)
}
