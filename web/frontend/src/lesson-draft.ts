import { reactive } from 'vue'
import type { LessonScript } from './lesson'

/**
 * 按网页题目的临时 `_uid` 保留未保存讲解草稿。
 *
 * 折叠卡片、筛选导致组件卸载时不丢输入；保存成功后才移除。题目发布 / 切换试卷时
 * 由 store 统一清空，避免把上一组的草稿带到新的临时 uid。
 */
const drafts = new Map<number, LessonScript>()

/** 响应式集合只用于卡片上的「讲解未保存」标记与离页提醒。 */
export const lessonDraftState = reactive({ dirtyUids: new Set<number>() })

export function getLessonDraft(uid: number): LessonScript | undefined {
  return drafts.get(uid)
}

export function hasLessonDraft(uid: number): boolean {
  return drafts.has(uid)
}

export function cacheLessonDraft(uid: number, script: LessonScript): void {
  drafts.set(uid, script)
  lessonDraftState.dirtyUids.add(uid)
}

export function clearLessonDraft(uid: number): void {
  drafts.delete(uid)
  lessonDraftState.dirtyUids.delete(uid)
}

export function hasUnsavedLessonDrafts(): boolean {
  return lessonDraftState.dirtyUids.size > 0
}

export function clearAllLessonDrafts(): void {
  drafts.clear()
  lessonDraftState.dirtyUids.clear()
}
