import { createHash } from 'node:crypto'
import { z } from 'zod'

export const LESSON_STEP_TYPES = [
  'STEM', 'CONDITION', 'OPTION', 'ANSWER', 'ANALYSIS', 'KEY_POINT', 'FREE',
] as const

/**
 * 个人播放状态、笔迹、作答与评分字段绝不能混进共用脚本。
 * `showAnswer` / ANSWER 步骤是正常讲解内容，不在此列。
 */
export const LESSON_PRIVATE_FIELDS = [
  'bookmarks', 'currentStep', 'currentStepId', 'viewedStepIds', 'scriptMode',
  'progress', 'playbackState', 'lessonState', 'lessonStates',
  'strokes', 'strokesJson', 'inks', 'sessionKey',
  'answer', 'answers', 'answerJson', 'userAnswer', 'correctAnswer',
  'earned', 'selfEarned', 'score', 'finalScore', 'totalScore',
  'reviewStatus', 'selfAssessment',
  'aiSuggestion', 'aiSuggestionJson', 'aiSuggestions', 'aiGrading', 'aiResult',
] as const

const STEP_FIELDS = new Set([
  'stepId', 'type', 'title', 'text', 'optionKey', 'showAnswer',
  'showMaterial', 'isKeyPoint', 'hidden', 'script',
])
const SCRIPT_FIELDS = new Set(['version', 'questionId', 'contentVersion', 'updatedAt', 'steps'])

const rejectPrivateAndUnknownFields = (
  value: unknown,
  ctx: z.RefinementCtx,
  allowed: Set<string>,
  stepLevel: boolean,
) => {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return
  for (const field of LESSON_PRIVATE_FIELDS) {
    if (field in value) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: [field],
        message: stepLevel
          ? '播放状态、书签和笔迹不能放入讲解步骤'
          : '播放状态、书签、笔迹、作答、AI 建议和分数不能通过讲解脚本接口发布',
      })
    }
  }
  for (const field of Object.keys(value)) {
    if (!allowed.has(field) && !(LESSON_PRIVATE_FIELDS as readonly string[]).includes(field)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: [field],
        message: `未知字段：${field}；Android 会拒绝该脚本`,
      })
    }
  }
}

const findNestedPrivateFields = (value: unknown, path: (string | number)[] = []): (string | number)[] | null => {
  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i++) {
      const found = findNestedPrivateFields(value[i], [...path, i])
      if (found) return found
    }
  } else if (value && typeof value === 'object') {
    for (const [key, child] of Object.entries(value)) {
      if ((LESSON_PRIVATE_FIELDS as readonly string[]).includes(key)) return [...path, key]
      const found = findNestedPrivateFields(child, [...path, key])
      if (found) return found
    }
  }
  return null
}

export const lessonStepSchema = z.object({
  stepId: z.string().regex(/^[A-Za-z0-9_.-]{1,64}$/),
  type: z.enum(LESSON_STEP_TYPES),
  title: z.string().max(200).default(''),
  text: z.string().default(''),
  optionKey: z.string().max(8).default(''),
  showAnswer: z.boolean().default(false),
  showMaterial: z.boolean().default(false),
  isKeyPoint: z.boolean().default(false),
  hidden: z.boolean().default(false),
  script: z.string().default('').describe('人工讲稿；不会自动朗读或播放'),
}).passthrough().superRefine((step, ctx) => {
  rejectPrivateAndUnknownFields(step, ctx, STEP_FIELDS, true)
})

export const lessonScriptSchema = z.object({
  version: z.literal(1),
  questionId: z.number().int().positive(),
  contentVersion: z.string().regex(/^[a-f0-9]{64}$/, '必须是 64 位小写 SHA-256'),
  updatedAt: z.number().int().nonnegative().optional(),
  steps: z.array(lessonStepSchema).min(1).max(100),
}).passthrough().superRefine((script, ctx) => {
  rejectPrivateAndUnknownFields(script, ctx, SCRIPT_FIELDS, false)
  const nestedPrivatePath = findNestedPrivateFields(script.steps)
  if (nestedPrivatePath) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: nestedPrivatePath,
      message: '禁止在任意嵌套对象中写入书签、进度、笔迹、作答、AI 建议或最终分',
    })
  }
  const ids = new Set<string>()
  script.steps.forEach((step, index) => {
    if (ids.has(step.stepId)) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['steps', index, 'stepId'], message: `重复 stepId：${step.stepId}` })
    }
    ids.add(step.stepId)
  })
  const chars = script.steps.reduce((sum, s) => sum + s.title.length + s.text.length + s.script.length, 0)
  if (chars > 20_000) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['steps'], message: '标题、正文和讲稿合计不能超过 20000 字' })
  }
  const bytes = Buffer.byteLength(JSON.stringify(script), 'utf8')
  if (bytes > 100 * 1024) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, message: '讲解脚本 JSON 不能超过 100KB' })
  }
})

export type LessonScriptWire = z.infer<typeof lessonScriptSchema>

export function parseLessonScript(value: unknown): LessonScriptWire {
  return lessonScriptSchema.parse(value)
}

/** 生成指纹所需的最小题目内容；字段与 `/api/paper` 返回的题目一致。 */
export interface LessonQuestionContent {
  type?: string
  stem?: string
  material?: string
  options?: { key?: string; text?: string }[]
  answer?: string
  analysis?: string
  keywords?: string
  responseSpec?: unknown
  responseJson?: unknown
  gradingSpec?: unknown
  gradingJson?: unknown
}

function specForFingerprint(primary: unknown, alias: unknown): string {
  const value = primary ?? alias
  if (value == null) return ''
  if (typeof value === 'string') return value.trim()
  // 手机端把对象 spec 以 JSONObject.toString() 存库；JSON.stringify 对常见
  // JSON 对象会保留同样的插入顺序。服务端仍是最终校验者，图片路径等差异
  // 导致不一致时会返回 409，而不是覆盖题目。
  return JSON.stringify(value)
}

/**
 * 对齐 Android `LessonScripts.contentFingerprint`。
 *
 * 已保存脚本的 GET 响应会直接带 `currentContentVersion`，优先使用那个值；
 * 这里主要用于「还没有脚本」时生成第一份默认大纲所需的指纹。
 */
const ANDROID_TYPE_NAMES: Record<string, string> = {
  single: 'SINGLE',
  multi: 'MULTI',
  uncertain: 'UNCERTAIN',
  judge: 'TRUE_FALSE',
  truefalse: 'TRUE_FALSE',
  fill: 'FILL',
  subjective: 'SUBJECTIVE',
  match: 'MATCH',
  order: 'ORDER',
}

export function lessonContentFingerprint(q: LessonQuestionContent): string {
  const rawType = String(q.type ?? 'single').trim().toLowerCase()
  const type = ANDROID_TYPE_NAMES[rawType] ?? rawType.toUpperCase()
  const canonical = [
    `type=${type}\n`,
    `stem=${q.stem ?? ''}\n`,
    `material=${q.material ?? ''}\n`,
    ...(q.options ?? []).map((o) => `option=${o.key ?? ''}:${o.text ?? ''}\n`),
    `answer=${q.answer ?? ''}\n`,
    `analysis=${q.analysis ?? ''}\n`,
    `keywords=${q.keywords ?? ''}\n`,
    `response=${specForFingerprint(q.responseSpec, q.responseJson)}\n`,
    `grading=${specForFingerprint(q.gradingSpec, q.gradingJson)}\n`,
  ].join('')
  return createHash('sha256').update(canonical, 'utf8').digest('hex')
}
