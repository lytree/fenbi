import { learningApi } from './learning-api'
import type { LearningRecordSummary } from './learning-api'
import { loadDraft } from '../exam/exam-draft'
import { answerToQuestion } from './learning-model'
import type { Question } from '../../types'
import type { LearningStartOptions } from './learning-session'

/** 记录中的 selection/answers 可能是 JSON 字符串或对象。 */
export function recordQuestionGids(selection: unknown, answerGids: string[] = []): string[] {
  let value = selection
  if (typeof value === 'string') {
    try { value = JSON.parse(value) } catch { value = null }
  }
  const gids = value && typeof value === 'object' && !Array.isArray(value)
    ? (value as { questionGids?: unknown }).questionGids
    : null
  const selected = Array.isArray(gids)
    ? gids.filter((gid): gid is string => typeof gid === 'string' && !!gid)
    : []
  return selected.length ? selected : answerGids.filter(Boolean)
}

export interface RecordResumeRequest {
  gids: string[]
  questions: Question[]
  title: string
  options: LearningStartOptions
  /** 服务端有会话号，但本机没有可用草稿。 */
  needsFreshPractice: boolean
}

/**
 * 构造未完成记录的续做参数。只有本机确实存在该 clientSessionId 的草稿时才显式恢复；
 * 其他设备或已清理浏览器的答案无法凭服务端摘要取回，只能按原题开始新练习。
 */
export async function prepareRecordResume(
  record: LearningRecordSummary,
  mode: 'resume' | 'practice',
): Promise<RecordResumeRequest> {
  const detail = await learningApi.record(record.gid)
  const sessionId = record.clientSessionId || detail.clientSessionId || ''
  const draft = mode === 'resume' && sessionId ? await loadDraft(sessionId).catch(() => null) : null
  const gids = draft?.questionGids?.length ? draft.questionGids : recordQuestionGids(
    detail.selection, detail.answers.map((answer) => answer.gid),
  )
  const saved = new Map(detail.answers.filter(a => a.stem || a.material).map(a => [a.gid, a]))
  let questions = draft?.questions ?? []
  if (!questions.length && gids.length) {
    // 历史快照优先，只有缺失的题才读当前题库，避免改题后续做时整卷被替换。
    const missing = gids.filter(gid => !saved.has(gid))
    const live = new Map<string, Question>()
    if (missing.length) {
      const { loadQuestionSheetsForGids } = await import('../editor/paper-store')
      const { collectReviewQuestions } = await import('./review')
      const sheets = await loadQuestionSheetsForGids(missing)
      for (const q of collectReviewQuestions(missing, sheets).questions) {
        live.set(q.serverGid || `local:${q.id}`, q)
      }
    }
    // 请求结果可能跨卷且顺序不同，按会话题序组装并尽量沿用草稿里的控件标识。
    questions = gids.flatMap((gid, index) => {
      const answer = saved.get(gid)
      const q = answer ? answerToQuestion(answer, index) : live.get(gid)
      const uid = draft?.questionIdentities?.find(item => item.gid === gid)?.uid
      return q ? [{ ...q, _uid: uid ?? index + 1 }] : []
    })
  }
  if (!gids.length) throw new Error('这条记录没有可用于重练的题目')
  const baseTitle = record.name || record.paperName || '练习记录'
  const paperContext = {
    paperGid: detail.paperGid || record.paperGid,
    paperName: detail.paperName || record.paperName,
  }
  if (mode === 'practice') {
    return {
      gids,
      questions,
      title: `${baseTitle} · 重练`,
      options: {
        preset: (detail.preset as LearningStartOptions['preset']) || 'paper_practice',
        ...paperContext,
        scope: `record-retry:${record.gid}`,
        sourceKey: `record-retry:${record.gid}`,
      },
      needsFreshPractice: true,
    }
  }
  const localDraft = !!draft
  return {
    gids,
    questions,
    title: baseTitle,
    options: {
      preset: (detail.preset as LearningStartOptions['preset']) || 'paper_practice',
      ...paperContext,
      sessionId: localDraft ? sessionId : undefined,
      resume: localDraft,
      ...(localDraft&&detail.sourceKey==='private-paper'?{overrides:{timingEnabled:false,durationMin:0}}:{}),
      scope: localDraft ? undefined : `record-retry:${record.gid}`,
      sourceKey: localDraft ? (detail.sourceKey === 'private-paper' ? 'private-paper' : undefined) : `record-retry:${record.gid}`,
    },
    needsFreshPractice: !localDraft,
  }
}
