/**
 * 题目 PPT 播放器的全局状态。
 *
 * 支持单题与整套题两种入口：所有题只在打开时建立轻量索引，讲稿仍由播放器
 * 按当前题按需读取。播放是只读的，不写书签、进度或笔迹。
 */
import { reactive } from 'vue'
import type { LessonDeckOptions, LessonTarget } from './lesson-deck'
import { clientEnd } from '../../shared/core/platform'

export type { LessonTarget } from './lesson-deck'

export const lessonPlayer = reactive({
  open: false,
  title: '题目讲解',
  questions: [] as LessonTarget[],
  questionIndex: 0,
})

export function openLesson(target: LessonTarget, options: LessonDeckOptions = {}): void {
  openLessonDeck([target], options)
}

export function openLessonDeck(questions: LessonTarget[], options: LessonDeckOptions = {}): void {
  // 学习端不提供讲解：入口已隐藏，这里再兜一层，避免旧链接或快捷键把播放器叫起来。
  if (clientEnd.value) return
  if (!questions.length) return
  const startIndex = Math.min(Math.max(options.startIndex ?? 0, 0), questions.length - 1)
  lessonPlayer.questions = questions
  lessonPlayer.questionIndex = startIndex
  lessonPlayer.title = options.title || (questions.length > 1 ? '整套题讲解' : '单题讲解')
  lessonPlayer.open = true
}

export function closeLesson(): void {
  lessonPlayer.open = false
  lessonPlayer.questions = []
  lessonPlayer.questionIndex = 0
}
