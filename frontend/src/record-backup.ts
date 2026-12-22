import type { OfflineRecord } from './offline-db'

type Row = Record<string, unknown>
function rows(value: unknown): Row[] {
  if (!Array.isArray(value) || value.some(r => !r || typeof r !== 'object' || Array.isArray(r))) {
    throw new Error('备份数据不完整，无法恢复')
  }
  return value
}

function parse(value: unknown) {
  if (typeof value !== 'string' || !value) return value
  try { return JSON.parse(value) } catch { return value }
}

function camel(row: Row): Row {
  return Object.fromEntries(Object.entries(row).map(([k, v]) =>
    [k.replace(/_([a-z])/g, (_, c: string) => c.toUpperCase()), v]))
}

// V1 Android used local SQLite keys. Never resolve an unqualified numeric ID against another device.
function androidRecords(data: Row, records: Row[], versionId: string) {
  const ids = new Set(records.map(r => r.id))
  if (ids.size !== records.length || records.some(r => !Number.isSafeInteger(r.id))) throw new Error('旧备份记录编号无效')
  function group(table: string) {
    const groups = new Map<unknown, Row[]>()
    for (const r of rows(data[table])) {
      if (!ids.has(r.record_id)) throw new Error('旧备份存在孤立的作答数据')
      if (!groups.has(r.record_id)) groups.set(r.record_id, [])
      groups.get(r.record_id)!.push(camel(r))
    }
    return (id: unknown) => groups.get(id) ?? []
  }
  const questions = group('session_questions'), items = group('session_items')
  const answers = group('record_answers'), drafts = group('draft_answers')
  const times = group('record_question_times'), inks = group('record_inks')
  return records.filter(r => !r.deleted_at).map(raw => {
    const id = raw.id
    const gid = raw.gid || `legacy:${versionId}:record:${id}`
    const frozen = new Map(questions(id).map(q => [q.id, q]))
    const byId = new Map(items(id).map(item => [item.questionId, item]))
    const qgid = (qid: unknown) => byId.get(qid)?.questionGid || frozen.get(qid)?.gid || `legacy:${versionId}:q:${qid}`
    const snapshot = (qid: unknown) => {
      const q = frozen.get(qid)
      return q && { ...q, options: parse(q.options), responseJson: parse(q.responseJson), gradingJson: parse(q.gradingJson) }
    }
    const mapped = (r: Row) => ({ ...r, questionGid: qgid(r.questionId) })
    return {
      ...camel(raw), gid, paperGid: '', rev: raw.server_rev ?? 0, total: raw.total_count, answered: raw.answered_count,
      markedJson: String(raw.marked || '').split(',').filter(Boolean).map(n => qgid(Number(n))),
      answers: answers(id).map(a => ({
        ...mapped(a), questionSnapshot: snapshot(a.questionId), snapshotVersion: frozen.has(a.questionId) ? 1 : 0,
        answerStateJson: parse(a.answerJson), rev: a.answerRev, correct: !!a.correct, partial: !!a.partial,
        pending: !!a.pending, pendingReview: !!a.pendingReview,
      })),
      items: items(id).map(i => ({ ...mapped(i), questionSnapshot: snapshot(i.questionId),
        sourcePaperKindSnapshot: i.paperKindSnapshot, sourceProfileSnapshot: i.profileSnapshot, pinnedRight: !!i.pinnedRight })),
      drafts: drafts(id).filter(d => !d.deletedAt).map(d => ({ ...mapped(d), marked: !!d.marked })),
      times: times(id).map(mapped),
      inks: inks(id).filter(i => !i.deletedAt).map(i => ({ ...i, questionGid: qgid(i.targetId) })),
    }
  })
}

export function portableRecord(row: Row): Row {
  const { owner, id, syncState, restored, localCreatedAt, localUpdatedAt, ...record } = row
  const marked = parse(record.markedJson ?? record.marked)
  if (marked && typeof marked === 'object') record.markedJson = Array.isArray(marked) ? marked : marked.gids ?? []
  const seen = new Set<string>()
  return { ...record, answers: rows(record.answers).map((answer, index) => {
    const questionGid = String(answer.questionGid || answer.gid || `legacy:${record.gid}:q:${index}`)
    if (!questionGid.trim() || seen.has(questionGid)) throw new Error('题目编号无效或重复')
    seen.add(questionGid)
    const parsed = parse(answer.answerStateJson ?? answer.answerState)
    const state = parsed?.version === 1 ? { ...parsed } : parsed
    if (state?.version === 1 && state.payload !== undefined) {
      delete state.questionId
      const key = state.kind === 'match' ? 'pairs' : ['blanks', 'order'].includes(state.kind) ? state.kind : 'text'
      state[key] = state.payload
    }
    return { ...answer, questionGid, position: answer.position ?? index, answerStateJson: state }
  }) }
}

export function readRecordBackup(data: Row, versionId: string, count: number): OfflineRecord[] {
  if ((data?.schemaVersion !== 1 && data?.schemaVersion !== 2) || !['web', 'android'].includes(String(data.source))) {
    throw new Error('不支持此备份格式')
  }
  const records = rows(data.records)
  if (records.length !== count) throw new Error('备份记录数不匹配')
  const result = data.schemaVersion === 1 && data.source === 'android'
    ? androidRecords(data, records, versionId) : records
  if (result.some(r => typeof r.gid !== 'string' || !r.gid.trim()) ||
    new Set(result.map(r => r.gid)).size !== result.length) throw new Error('备份记录标识无效或重复')
  return result.map(portableRecord) as OfflineRecord[]
}
