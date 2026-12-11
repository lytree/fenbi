import { learningApi } from './learning-api'
import type { LearningRecordSummary } from './learning-api'
import { hasLearningDraft } from './learning-session'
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
  const gids = recordQuestionGids(
    detail.selection,
    detail.answers.map((answer) => answer.gid),
  )
  if (!gids.length) throw new Error('这条记录没有可用于重练的题目')
  const baseTitle = record.name || record.paperName || '练习记录'
  const paperContext = {
    paperGid: detail.paperGid || record.paperGid,
    paperName: detail.paperName || record.paperName,
  }
  if (mode === 'practice') {
    return {
      gids,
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
  const sessionId = record.clientSessionId || detail.clientSessionId || ''
  const localDraft = await hasLearningDraft(sessionId)
  return {
    gids,
    title: baseTitle,
    options: {
      preset: (detail.preset as LearningStartOptions['preset']) || 'paper_practice',
      ...paperContext,
      sessionId: localDraft ? sessionId : undefined,
      resume: localDraft,
      scope: localDraft ? undefined : `record-retry:${record.gid}`,
      sourceKey: localDraft ? undefined : `record-retry:${record.gid}`,
    },
    needsFreshPractice: !localDraft,
  }
}
