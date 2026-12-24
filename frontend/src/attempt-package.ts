/** 从记录详情生成可移植 attempt-package/v1；不携带账号、令牌或设备信息。 */
export interface RecordDetailLike {
  gid: string
  clientSessionId?: string
  submissionId?: string
  paperGid?: string
  paperName?: string
  status?: string
  sessionMode?: string
  sourceType?: string
  startedAt?: number
  submittedAt?: number
  durationSec?: number
  contentFingerprint?: string
  markedJson?: string
  marked?: unknown
  answers?: Array<{
    questionGid?: string
    /** 本地 RecordAnswer 使用 no；服务端 DTO 使用 position。 */
    position?: number
    no?: number
    userAnswer?: string
    answerStateJson?: unknown
    answerState?: unknown
    spentSec?: number
    marked?: boolean
    snapshot?: {
      content?: unknown
      contentFingerprint?: string
    } | null
    snapshotFingerprint?: string
  }>
}

function parseJson(value: unknown): unknown {
  if (typeof value !== 'string') return value
  if (!value) return undefined
  try { return JSON.parse(value) } catch { return undefined }
}

export function buildAttemptPackage(record: RecordDetailLike, now = Date.now(), client = 'web') {
  if (!record.gid || !record.paperGid) throw new Error('记录缺少 recordGid 或 paperGid，无法导出')
  if (!record.answers?.length) throw new Error('记录没有作答明细，无法导出')
  // 同一记录重复导出必须使用相同 submissionId；Server 据此幂等，不会生成导入副本。
  const submissionId = record.submissionId || `export:${record.gid}`
  const marked = parseJson(record.markedJson ?? record.marked)
  const normalizedAnswers = record.answers.map((a, index) => {
    const questionGid = a.questionGid || (a as { gid?: string }).gid || ''
    const position = typeof a.position === 'number' ? a.position : (a.no ?? index)
    return { ...a, questionGid, position }
  })
  if (normalizedAnswers.some((a) => !a.questionGid))
    throw new Error('部分题目缺少服务端 gid，无法跨客户端导出；请先同步题库')
  const snapshots = normalizedAnswers.flatMap((a) => {
    if (!a.snapshot?.content) return []
    return [{
      questionGid: a.questionGid,
      fingerprint: a.snapshot.contentFingerprint || a.snapshotFingerprint || '',
      content: a.snapshot.content,
    }]
  })
  return {
    schemaVersion: 1,
    packageType: 'attempt-package',
    submissionId,
    exportedAt: now,
    producer: { client, version: '1.0', gradingVersion: 'csharp-judge-1' },
    record: {
      recordGid: record.gid,
      clientSessionId: record.clientSessionId || '',
      paperGid: record.paperGid,
      paperName: record.paperName || '',
      status: record.status || 'done',
      sessionMode: record.sessionMode || 'exam',
      sourceType: record.sourceType || 'paper',
      startedAt: record.startedAt || 0,
      submittedAt: record.submittedAt || 0,
      durationSec: record.durationSec || 0,
      contentFingerprint: record.contentFingerprint || '',
      ...(marked !== undefined ? { marked } : {}),
    },
    answers: normalizedAnswers.map((a) => ({
      questionGid: a.questionGid,
      position: a.position,
      ...(a.answerStateJson || a.answerState
        ? (() => {
            const state = parseJson(a.answerStateJson ?? a.answerState)
            if (!state || typeof state !== 'object' || Array.isArray(state)) return {}
            return { answerState: { version: 1, ...state as Record<string, unknown> } }
          })()
        : {}),
      userAnswer: a.userAnswer ?? '',
      ...(a.marked !== undefined ? { marked: !!a.marked } : {}),
      ...(typeof a.spentSec === 'number' ? { spentSec: a.spentSec } : {}),
    })),
    ...(snapshots.length ? { questionSnapshots: snapshots } : {}),
  }
}

export function downloadAttemptPackage(record: RecordDetailLike): void {
  const pkg = buildAttemptPackage(record)
  const blob = new Blob([JSON.stringify(pkg, null, 2)], { type: 'application/json' })
  const url = URL.createObjectURL(blob)
  const anchor = document.createElement('a')
  anchor.href = url
  anchor.download = `attempt-${record.gid}.json`
  anchor.rel = 'noopener'
  document.body.appendChild(anchor)
  anchor.click()
  anchor.remove()
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}
