// 单题人工讲解脚本：只包含题目内容的播放步骤，不包含书签、进度或笔迹。
// 与 Android LessonScript JSON 对齐；未知字段在编辑时原样保留。

export type LessonStepType =
  | 'STEM'
  | 'CONDITION'
  | 'OPTION'
  | 'ANSWER'
  | 'ANALYSIS'
  | 'KEY_POINT'
  | 'FREE'

export interface LessonStep {
  stepId: string
  type: LessonStepType
  title: string
  text: string
  optionKey: string
  showAnswer: boolean
  showMaterial: boolean
  isKeyPoint: boolean
  hidden: boolean
  script: string
  [key: string]: unknown
}

export interface LessonScript {
  version: 1
  questionId: number
  contentVersion: string
  updatedAt: number
  steps: LessonStep[]
  [key: string]: unknown
}

export interface LessonQuestionRef {
  /** 尚未发布的新题没有 id；此时仍可生成默认大纲，但不能请求 / 保存。 */
  id?: number
  type: string
  options?: unknown
  answer?: string
  material?: string
  stem?: string
  analysis?: string
  keywords?: string
}

export const LESSON_STEP_TYPES: LessonStepType[] = [
  'STEM', 'CONDITION', 'OPTION', 'ANSWER', 'ANALYSIS', 'KEY_POINT', 'FREE',
]

export const LESSON_LIMITS = {
  scriptBytes: 100 * 1024,
  scriptChars: 20_000,
  stepIdLength: 64,
  steps: 100,
} as const

/** 新脚本还没有手机端指纹时的占位；Android 保存时会按当前题目重新计算。 */
export const UNKNOWN_CONTENT_VERSION = '0'.repeat(64)

/**
 * 个人播放状态 / 笔迹 / 评分字段绝不能进入保存载荷。
 * 响应里由 Android 附加的当前版本与失效引用列表也只是只读元数据。
 */
const LESSON_NON_WIRE_FIELDS = new Set([
  'bookmarks', 'currentStep', 'currentStepId', 'viewedStepIds', 'viewed_step_ids',
  'scriptMode', 'strokes', 'strokesJson', 'strokes_json', 'inks', 'lessonInks',
  'sessionKey', 'earned', 'selfEarned', 'aiSuggestionJson',
  'currentContentVersion', 'invalidOptionReferences',
])

export function emptyStep(index: number): LessonStep {
  return {
    stepId: `free_${Date.now().toString(36)}_${index}`,
    type: 'FREE',
    title: '',
    text: '',
    optionKey: '',
    showAnswer: false,
    showMaterial: false,
    isKeyPoint: false,
    hidden: false,
    script: '',
  }
}

export function defaultLessonSteps(q: LessonQuestionRef): LessonStep[] {
  const steps: LessonStep[] = [
    {
      stepId: 'stem', type: 'STEM', title: '题目', text: q.stem ?? '', optionKey: '',
      showAnswer: false, showMaterial: true, isKeyPoint: false, hidden: false, script: '',
    },
  ]
  const options = Array.isArray(q.options) ? q.options : []
  options.forEach((option, i) => {
    const key = typeof option === 'object' && option !== null
      ? String((option as Record<string, unknown>).key ?? String.fromCharCode(65 + i))
      : String.fromCharCode(65 + i)
    steps.push({
      stepId: `option_${key}`, type: 'OPTION', title: `选项 ${key}`, text: '', optionKey: key,
      showAnswer: false, showMaterial: false, isKeyPoint: false, hidden: false, script: '',
    })
  })
  if (q.answer?.trim()) {
    steps.push({
      stepId: 'answer', type: 'ANSWER', title: '答案', text: q.answer, optionKey: '',
      showAnswer: true, showMaterial: false, isKeyPoint: false, hidden: false, script: '',
    })
  }
  if (q.analysis?.trim()) {
    steps.push({
      stepId: 'analysis', type: 'ANALYSIS', title: '解析', text: q.analysis, optionKey: '',
      showAnswer: true, showMaterial: false, isKeyPoint: false, hidden: false, script: '',
    })
  }
  if (q.keywords?.trim()) {
    steps.push({
      stepId: 'keypoint', type: 'KEY_POINT', title: '考点与关键词', text: q.keywords, optionKey: '',
      showAnswer: false, showMaterial: false, isKeyPoint: true, hidden: false, script: '',
    })
  }
  return steps
}

/** 返回可直接展示给用户的中文错误；空数组表示通过。 */
export function validateLessonScript(input: unknown, q?: LessonQuestionRef): string[] {
  const errors: string[] = []
  if (!input || typeof input !== 'object' || Array.isArray(input)) return ['讲解脚本必须是 JSON 对象']
  const raw = input as Record<string, unknown>
  if (raw.version !== 1) errors.push('version 必须为 1')
  if (!Number.isSafeInteger(raw.questionId) || Number(raw.questionId) <= 0) {
    errors.push('questionId 必须为正整数')
  } else if (q?.id && Number(raw.questionId) !== q.id) {
    errors.push('questionId 与当前题目不一致')
  }
  if (typeof raw.contentVersion !== 'string' || !/^[a-f0-9]{64}$/.test(raw.contentVersion)) {
    errors.push('contentVersion 必须为 64 位小写 SHA-256')
  }
  if (!Array.isArray(raw.steps)) {
    errors.push('steps 必须是数组')
    return errors
  }
  if (raw.steps.length < 1 || raw.steps.length > LESSON_LIMITS.steps) {
    errors.push(`步骤数必须为 1–${LESSON_LIMITS.steps} 页`)
  }
  if (JSON.stringify(raw).length > LESSON_LIMITS.scriptBytes) errors.push('脚本 JSON 不能超过 100KB')

  const ids = new Set<string>()
  let totalChars = 0
  const validOptionKeys = new Set<string>()
  if (q && Array.isArray(q.options)) {
    q.options.forEach((option, i) => {
      if (typeof option === 'object' && option !== null) {
        const key = (option as Record<string, unknown>).key
        if (key != null) validOptionKeys.add(String(key))
      } else validOptionKeys.add(String.fromCharCode(65 + i))
    })
  }
  raw.steps.forEach((value, index) => {
    const at = `第 ${index + 1} 步`
    if (!value || typeof value !== 'object' || Array.isArray(value)) {
      errors.push(`${at}必须是对象`)
      return
    }
    const step = value as Record<string, unknown>
    const id = step.stepId
    if (typeof id !== 'string' || !/^[A-Za-z0-9_.-]{1,64}$/.test(id)) {
      errors.push(`${at} stepId 只能包含字母、数字、_ . -，且最长 64`)
    } else if (ids.has(id)) {
      errors.push(`${at} stepId 重复：${id}`)
    } else ids.add(id)
    if (!LESSON_STEP_TYPES.includes(step.type as LessonStepType)) {
      errors.push(`${at} type 非法：${String(step.type)}`)
    }
    for (const field of ['title', 'text', 'script'] as const) {
      if (step[field] != null && typeof step[field] !== 'string') {
        errors.push(`${at} ${field} 必须是字符串`)
      }
    }
    totalChars += String(step.script ?? '').length + String(step.text ?? '').length + String(step.title ?? '').length
    if (step.optionKey != null && typeof step.optionKey !== 'string') {
      errors.push(`${at} optionKey 必须是字符串`)
    } else if (step.optionKey && q && validOptionKeys.size > 0 && !validOptionKeys.has(String(step.optionKey))) {
      errors.push(`${at} 引用了不存在的选项 ${String(step.optionKey)}`)
    }
    for (const field of ['showAnswer', 'showMaterial', 'isKeyPoint', 'hidden'] as const) {
      if (step[field] != null && typeof step[field] !== 'boolean') {
        errors.push(`${at} ${field} 必须是布尔值`)
      }
    }
  })
  if (totalChars > LESSON_LIMITS.scriptChars) errors.push('讲稿与正文合计不能超过 20000 字')
  return errors
}

export function visibleSteps(script: LessonScript): LessonStep[] {
  return script.steps.filter(step => !step.hidden)
}

/** 讲稿三档：全文 / 仅重点 / 隐藏；只影响预览怎么显示，不改脚本内容。 */
export type LessonScriptMode = 'full' | 'key' | 'none'
export type LessonPreviewLayout = 'focus' | 'original' | 'teleprompter'

export const LESSON_SCRIPT_MODES: LessonScriptMode[] = ['full', 'key', 'none']
export const LESSON_PREVIEW_LAYOUTS: LessonPreviewLayout[] = ['focus', 'original', 'teleprompter']

/** 按档位取某一步要展示的讲稿；「仅重点」只显示标了脚本重点的步骤。 */
export function lessonScriptText(step: LessonStep, mode: LessonScriptMode): string {
  if (mode === 'none') return ''
  if (mode === 'key' && !step.isKeyPoint) return ''
  return step.script ?? ''
}

/** 预览按 Android 播放器的可见步骤顺序：隐藏步骤不出现，顺序保持原样。 */
export function lessonPreviewSteps(script: LessonScript | null): LessonStep[] {
  return script ? visibleSteps(script) : []
}

/** 选项引用在预览里的展示文本：优先取当前题目选项正文，失效引用只显示 key。 */
export function lessonOptionText(
  q: LessonQuestionRef | undefined,
  optionKey: string | undefined,
): string {
  if (!optionKey) return ''
  const options = q && Array.isArray(q.options) ? q.options : []
  const hit = options.find((option, i) => {
    if (typeof option === 'object' && option !== null) {
      return String((option as Record<string, unknown>).key ?? String.fromCharCode(65 + i)) === optionKey
    }
    return String.fromCharCode(65 + i) === optionKey
  })
  if (typeof hit === 'object' && hit !== null) {
    const text = (hit as Record<string, unknown>).text
    if (typeof text === 'string') return text
  }
  return ''
}

export function reorderStep(steps: LessonStep[], from: number, delta: number): LessonStep[] {
  const to = from + delta
  if (from < 0 || from >= steps.length || to < 0 || to >= steps.length) return steps
  const next = steps.slice()
  const [item] = next.splice(from, 1)
  next.splice(to, 0, item)
  return next
}

/** 复制步骤必须换稳定 id；个人书签 / 笔迹仍挂在原 id 上，不会被悄悄复制。 */
export function duplicateLessonStep(steps: LessonStep[], index: number): LessonStep | null {
  const source = steps[index]
  if (!source) return null
  let n = 1
  let stepId = `${source.stepId}_copy`
  const used = new Set(steps.map(s => s.stepId))
  while (used.has(stepId)) {
    n += 1
    stepId = `${source.stepId}_copy${n}`
  }
  // 64 位上限：保留后缀，截断原 id；若仍然撞 id 再换短前缀。
  if (stepId.length > LESSON_LIMITS.stepIdLength) {
    const suffix = `_copy${n > 2 ? n : ''}`
    const base = source.stepId.slice(0, LESSON_LIMITS.stepIdLength - suffix.length)
    stepId = `${base}${suffix}`
    while (used.has(stepId)) {
      n += 1
      const nextSuffix = `_c${n}`
      const nextBase = source.stepId.slice(0, LESSON_LIMITS.stepIdLength - nextSuffix.length)
      stepId = `${nextBase}${nextSuffix}`
    }
  }
  return { ...source, stepId }
}

/** 当前题目里真实存在的选项 key；没有选项的题型不限制 optionKey（由服务端最终校验）。 */
export function lessonOptionKeys(q?: LessonQuestionRef): string[] {
  if (!q || !Array.isArray(q.options)) return []
  return q.options.map((option, i) => {
    if (typeof option === 'object' && option !== null) {
      return String((option as Record<string, unknown>).key ?? String.fromCharCode(65 + i))
    }
    return String.fromCharCode(65 + i)
  })
}

/** 题目指纹变了，或 optionKey 已不在当前选项中，都提示人工检查；不自动重映射。 */
export function lessonReferenceWarnings(
  script: LessonScript | null,
  q: LessonQuestionRef,
  currentContentVersion?: string | null,
  serverInvalid?: string[] | null,
  optionsMatchPublishedQuestion = true,
): string[] {
  if (!script) return []
  const warnings: string[] = []
  const optionKeys = new Set(lessonOptionKeys(q))
  const invalidSteps = script.steps.filter(step =>
    optionsMatchPublishedQuestion && !!step.optionKey && optionKeys.size > 0 && !optionKeys.has(step.optionKey),
  )
  const invalidIds = new Set(invalidSteps.map(step => step.stepId))
  for (const id of serverInvalid ?? []) invalidIds.add(id)
  for (const step of script.steps) {
    if (!invalidIds.has(step.stepId)) continue
    warnings.push(`第 ${script.steps.indexOf(step) + 1} 步「${step.title || step.stepId}」引用的选项 ${step.optionKey || '已失效'} 不存在，请改选或清空 optionKey。`)
  }
  const versionChanged = !!currentContentVersion && script.contentVersion !== currentContentVersion
  if (versionChanged || invalidIds.size > 0) {
    warnings.unshift('题目内容已更新；旧讲解仍可查看，但请逐项检查题干、答案与选项引用。系统不会自动把旧引用改到同名或新顺序选项。')
  }
  return warnings
}

/** 只保留共用脚本字段，并剥离 Android 附加的只读元数据 / 个人状态。 */
export function sanitizeLessonScript(input: LessonScript): LessonScript {
  const clone = JSON.parse(JSON.stringify(input)) as LessonScript
  for (const key of Object.keys(clone)) {
    if (LESSON_NON_WIRE_FIELDS.has(key)) delete clone[key]
  }
  clone.steps = clone.steps.map((step) => {
    const next: LessonStep = { ...step }
    for (const key of Object.keys(next)) {
      if (LESSON_NON_WIRE_FIELDS.has(key)) delete next[key]
    }
    return next
  })
  return clone
}

/**
 * 以服务端脚本为底稿更新步骤，保留未知跨端字段；新脚本才使用默认大纲。
 * 没有题目 id（尚未发布）时不能请求 / 保存，由界面给出明确提示。
 */
export function draftLessonScript(
  q: LessonQuestionRef,
  saved: LessonScript | null | undefined,
  currentContentVersion?: string | null,
): LessonScript {
  if (saved && Array.isArray(saved.steps)) {
    return sanitizeLessonScript({
      ...saved,
      questionId: q.id ?? saved.questionId,
      steps: saved.steps.map(step => ({ ...step })),
    })
  }
  return {
    version: 1,
    questionId: q.id ?? 0,
    contentVersion: currentContentVersion || UNKNOWN_CONTENT_VERSION,
    updatedAt: Date.now(),
    steps: defaultLessonSteps(q),
  }
}
