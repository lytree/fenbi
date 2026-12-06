/**
 * 单题人工讲解播放器的全局状态。
 *
 * 播放器是只读的：只读服务端保存的讲解脚本，不碰书签、进度与笔迹；
 * 脚本没保存过时按题目内容生成一份默认大纲，和编辑器里的草稿口径一致。
 */
import { reactive } from 'vue'

export interface LessonTarget {
  id?: number
  gid?: string
  type: string
  stem: string
  material: string
  options: { key: string; text: string }[]
  answer: string
  analysis: string
  keywords?: string
}

export const lessonPlayer = reactive({
  open: false,
  target: null as LessonTarget | null,
})

export function openLesson(target: LessonTarget): void {
  lessonPlayer.target = target
  lessonPlayer.open = true
}

export function closeLesson(): void {
  lessonPlayer.open = false
  lessonPlayer.target = null
}
