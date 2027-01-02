import { z } from 'zod'

/**
 * 与手机端 `LanEditorStore.toQuestion()` 一一对应的题目结构。
 *
 * 只有题干和选项是硬要求（服务端发布时会再校验一次：题干非空、选择题至少两个有内容的选项），
 * 其余都给默认值——AI 加题时不该被迫填「地区 / 年份 / 分值」这些它不知道的字段。
 */
export const QUESTION_TYPES = [
  'single', 'multi', 'uncertain', 'truefalse', 'fill', 'subjective', 'match', 'order',
] as const
export const PAPER_PROFILES = [
  'GENERAL', 'XINGCE', 'SHENLUN', 'CHINESE', 'MATH', 'ENGLISH', 'CUSTOM',
] as const
export const PAPER_KINDS = ['real', 'mock', 'section', 'exercise', 'other'] as const

export const optionSchema = z.object({
  key: z.string().trim().min(1).max(2).describe('选项字母，如 A'),
  text: z.string().describe('选项正文（可以是纯文本，也可以带 Markdown 图片）'),
}).passthrough()

type JsonObject = Record<string, unknown>

/** 空白字符串表示清除规格；否则必须是 JSON 对象或可解析为对象的 JSON 字符串。 */
function parseJsonObject(value: unknown): JsonObject | null {
  if (typeof value === 'string') {
    if (!value.trim()) return {}
    try {
      const parsed: unknown = JSON.parse(value)
      return parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed)
        ? parsed as JsonObject
        : null
    } catch {
      return null
    }
  }
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? value as JsonObject
    : null
}

const issue = (ctx: z.RefinementCtx, path: (string | number)[], message: string) => {
  ctx.addIssue({ code: z.ZodIssueCode.custom, path, message })
}

function finiteNonNegative(
  ctx: z.RefinementCtx,
  object: JsonObject,
  key: string,
  path: (string | number)[],
) {
  if (!(key in object) || object[key] === undefined) return
  const value = object[key]
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) {
    issue(ctx, [...path, key], `${key} 必须是有限非负数`)
  }
}

function validateResponseItems(
  ctx: z.RefinementCtx,
  object: JsonObject,
  key: 'lefts' | 'rights' | 'fragments',
) {
  if (object[key] === undefined) return
  const entries = object[key]
  if (!Array.isArray(entries)) {
    issue(ctx, [key], `${key} 必须是数组`)
    return
  }
  const ids = new Set<string>()
  entries.forEach((entry, index) => {
    if (typeof entry === 'string') {
      if (!entry.trim()) issue(ctx, [key, index], `${key}[${index}] 文本不能为空`)
      return
    }
    if (entry === null || typeof entry !== 'object' || Array.isArray(entry)) {
      issue(ctx, [key, index], `${key}[${index}] 必须是 {id,text} 或非空字符串`)
      return
    }
    const item = entry as JsonObject
    const id = typeof item.id === 'string' ? item.id.trim() : ''
    const text = typeof (item.text ?? item.content) === 'string' ? String(item.text ?? item.content).trim() : ''
    if (!id) issue(ctx, [key, index, 'id'], `${key}[${index}].id 不能为空`)
    if (!text) issue(ctx, [key, index, 'text'], `${key}[${index}].text 不能为空`)
    if (id) {
      if (ids.has(id)) issue(ctx, [key, index, 'id'], `${key} 存在重复 id：${id}`)
      else ids.add(id)
    }
  })
}

function responseSpecField(label: string) {
  return z.union([z.record(z.unknown()), z.string(), z.null()]).optional().describe(
    `${label}：版本化作答规格，JSON 对象或 JSON 字符串；version 若填写必须为 1`,
  ).superRefine((value, ctx) => {
    if (value === undefined || value === null) return
    const object = parseJsonObject(value)
    if (!object) {
      issue(ctx, [], `${label} 必须是 JSON 对象或可解析为 JSON 对象的字符串（空白表示清除）`)
      return
    }
    if (object.version !== undefined && object.version !== 1) {
      issue(ctx, ['version'], `${label}.version 若存在必须等于 1`)
    }
    const allowedKinds = ['single', 'multi', 'judge', 'text', 'blanks', 'number', 'longText', 'handwriting', 'match', 'order', 'subjective']
    if (object.kind !== undefined && !allowedKinds.includes(String(object.kind))) {
      issue(ctx, ['kind'], `${label}.kind 非法：${String(object.kind)}`)
    }
    if (object.taskKind !== undefined) {
      const tasks = ['general', 'summary', 'analysis', 'countermeasure', 'application', 'essay', 'translation', 'appreciation', 'calculation', 'proof']
      if (!tasks.includes(String(object.taskKind))) {
        issue(ctx, ['taskKind'], `${label}.taskKind 非法：${String(object.taskKind)}`)
      }
    }
    if (object.inputModes !== undefined) {
      if (!Array.isArray(object.inputModes)) {
        issue(ctx, ['inputModes'], `${label}.inputModes 必须是数组`)
      } else {
        object.inputModes.forEach((mode, index) => {
          if (mode !== 'text' && mode !== 'handwriting') {
            issue(ctx, ['inputModes', index], `${label}.inputModes 含非法值：${String(mode)}`)
          }
        })
      }
    }
    const charCount = object.charCount ?? 'including_punctuation'
    if (!['including_punctuation', 'excluding_punctuation'].includes(String(charCount))) {
      issue(ctx, ['charCount'], `${label}.charCount 非法：${String(charCount)}`)
    }
    if (object.hardMax !== undefined && typeof object.hardMax !== 'boolean') {
      issue(ctx, ['hardMax'], `${label}.hardMax 必须是布尔值`)
    }
    if (object.countUnit !== undefined && !['chars', 'words'].includes(String(object.countUnit))) {
      issue(ctx, ['countUnit'], `${label}.countUnit 非法：${String(object.countUnit)}`)
    }
    if (object.gridPaper !== undefined && typeof object.gridPaper !== 'boolean') {
      issue(ctx, ['gridPaper'], `${label}.gridPaper 必须是布尔值`)
    }
    if (object.gridCols !== undefined) {
      const cols = object.gridCols
      if (typeof cols !== 'number' || !Number.isInteger(cols) || cols < 10 || cols > 40) {
        issue(ctx, ['gridCols'], `${label}.gridCols 必须是 10–40 的整数`)
      }
    }
    if (object.expectedCount !== undefined) {
      const count = object.expectedCount
      if (typeof count !== 'number' || !Number.isInteger(count) || count <= 0) {
        issue(ctx, ['expectedCount'], `${label}.expectedCount 必须是正整数`)
      }
    }
    if (object.blankIds !== undefined) {
      if (!Array.isArray(object.blankIds)) {
        issue(ctx, ['blankIds'], `${label}.blankIds 必须是数组`)
      } else {
        const ids = new Set<string>()
        object.blankIds.forEach((id, index) => {
          if (typeof id !== 'string' || !id.trim()) {
            issue(ctx, ['blankIds', index], `${label}.blankIds[${index}] 不能为空`)
          } else if (ids.has(id)) {
            issue(ctx, ['blankIds', index], `${label}.blankIds 存在重复：${id}`)
          } else {
            ids.add(id)
          }
        })
        if (typeof object.expectedCount === 'number' && object.blankIds.length !== object.expectedCount) {
          issue(ctx, ['blankIds'], `${label}.blankIds 数量必须与 expectedCount 一致`)
        }
      }
    }
    validateResponseItems(ctx, object, 'lefts')
    validateResponseItems(ctx, object, 'rights')
    validateResponseItems(ctx, object, 'fragments')
    if (object.kind === 'order' && Array.isArray(object.fragments) &&
        typeof object.expectedCount === 'number' && object.fragments.length !== object.expectedCount) {
      issue(ctx, ['fragments'], `排序片段数必须与 expectedCount=${object.expectedCount} 一致`)
    }
    const min = object.minChars
    const max = object.maxChars
    for (const [key, number] of [['minChars', min], ['maxChars', max]] as const) {
      if (number === undefined) continue
      if (typeof number !== 'number' || !Number.isFinite(number) || number < 0) {
        issue(ctx, [key], `${label}.${key} 必须是非负有限数字`)
      }
    }
    if (typeof min === 'number' && Number.isFinite(min) &&
        typeof max === 'number' && Number.isFinite(max) && min >= 0 && max >= 0 && min > max) {
      issue(ctx, ['minChars'], `${label}.minChars 不能大于 maxChars`)
    }
    const numberSpec = object.number
    if (numberSpec !== undefined) {
      if (numberSpec === null || typeof numberSpec !== 'object' || Array.isArray(numberSpec)) {
        issue(ctx, ['number'], `${label}.number 必须是 JSON 对象`)
      } else {
        finiteNonNegative(ctx, numberSpec as JsonObject, 'toleranceAbs', ['number'])
        finiteNonNegative(ctx, numberSpec as JsonObject, 'toleranceRel', ['number'])
      }
    }
    // 兼容平铺写法；嵌套与平铺都校验，避免非法值绕过。
    finiteNonNegative(ctx, object, 'toleranceAbs', [])
    finiteNonNegative(ctx, object, 'toleranceRel', [])
  })
}

function gradingSpecField(label: string) {
  return z.union([z.record(z.unknown()), z.string(), z.null()]).optional().describe(
    `${label}：版本化评分规格，JSON 对象或 JSON 字符串；rubric 维度 id 不得重复`,
  ).superRefine((value, ctx) => {
    if (value === undefined || value === null) return
    const object = parseJsonObject(value)
    if (!object) {
      issue(ctx, [], `${label} 必须是 JSON 对象或可解析为 JSON 对象的字符串（空白表示清除）`)
      return
    }
    if (object.version !== undefined && object.version !== 1) {
      issue(ctx, ['version'], `${label}.version 若存在必须等于 1`)
    }
    const modes = ['auto', 'per_blank', 'manual', 'rubric']
    if (object.mode !== undefined && !modes.includes(String(object.mode))) {
      issue(ctx, ['mode'], `${label}.mode 非法：${String(object.mode)}`)
    }
    if (object.rubric === undefined) return
    if (!Array.isArray(object.rubric)) {
      issue(ctx, ['rubric'], `${label}.rubric 必须是数组`)
      return
    }
    const ids = new Set<string>()
    object.rubric.forEach((item, index) => {
      if (item === null || typeof item !== 'object' || Array.isArray(item)) {
        issue(ctx, ['rubric', index], `${label}.rubric[${index}] 必须是对象`)
        return
      }
      const rawId = (item as JsonObject).id
      const id = typeof rawId === 'string' ? rawId.trim() : ''
      if (!id) {
        issue(ctx, ['rubric', index, 'id'], `${label}.rubric[${index}].id 不能为空`)
      } else if (ids.has(id)) {
        issue(ctx, ['rubric', index, 'id'], `${label}.rubric 存在重复 id：${id}`)
      } else {
        ids.add(id)
      }
      const maxScore = (item as JsonObject).maxScore
      if (typeof maxScore !== 'number' || !Number.isFinite(maxScore) || maxScore <= 0) {
        issue(ctx, ['rubric', index, 'maxScore'], `${label}.rubric[${index}].maxScore 必须是有限正数`)
      }
    })
  })
}

export const questionSchema = z.object({
  type: z
    .enum(QUESTION_TYPES, {
      errorMap: () => ({ message: `type 必须是：${QUESTION_TYPES.join(' / ')}` }),
    })
    .default('single')
    .describe('题型：单选 / 多选 / 不定项 / 判断 / 填空 / 主观 / 配对 / 排序'),
  stem: z.string().min(1).describe('题干（必填，不能为空）'),
  options: z.array(optionSchema).default([]).describe('选项；判断题固定用「正确 / 错误」两项'),
  answer: z
    .string()
    .default('')
    .describe('答案：选择题写字母（多选用逗号，如 A,C）；判断题写「正确」或「错误」；配对/排序可写结构化 JSON'),
  material: z.string().default('').describe('材料（资料分析 / 阅读理解那段共用文字，连续几题相同即为一组）'),
  subject: z.string().default('').describe('科目/模块，如 言语理解 / 资料分析 / 判断推理；不是卷型 profile'),
  analysis: z.string().default('').describe('解析'),
  knowledge: z.string().default('').describe('知识点'),
  difficulty: z.union([z.string(), z.number()]).default('').describe('难度 1–3，或空'),
  region: z.string().default('').describe('地区'),
  source: z.string().default('').describe('来源'),
  year: z.union([z.string(), z.number()]).default('').describe('年份'),
  score: z.union([z.string(), z.number()]).default('').describe('分值；不填按题型默认（单选 1、多选 2、主观 10）'),
  keywords: z.string().default('').describe('关键词'),
  optionLayout: z.string().optional().describe('选项排布：空串/缺省单列，2x2 两列'),
  responseSpec: responseSpecField('responseSpec'),
  gradingSpec: gradingSpecField('gradingSpec'),
  responseJson: responseSpecField('responseJson（responseSpec 的旧字段别名）'),
  gradingJson: gradingSpecField('gradingJson（gradingSpec 的旧字段别名）'),
}).passthrough()

export const sheetSchema = z.object({
  id: z.number().int().positive().optional().describe('手机端卷 id；覆盖发布时原样带回'),
  name: z.string().trim().min(1).describe('卷名 = App 里的一张工作表'),
  profile: z.enum(PAPER_PROFILES, {
    errorMap: () => ({ message: `profile 必须是：${PAPER_PROFILES.join(' / ')}` }),
  }).optional().describe('学科卷型；缺省保留旧卷配置，新卷按 GENERAL'),
  configJson: z.union([z.record(z.unknown()), z.string(), z.null()]).optional().describe(
    '卷级配置 JSON 对象或 JSON 字符串；未知配置项原样保留',
  ).superRefine((value, ctx) => {
    if (value == null || parseJsonObject(value)) return
    issue(ctx, [], 'configJson 必须是 JSON 对象或可解析为 JSON 对象的字符串（空白表示默认配置）')
  }),
  sourceKind: z.enum(PAPER_KINDS, {
    errorMap: () => ({ message: `sourceKind 必须是：${PAPER_KINDS.join(' / ')}` }),
  }).optional().describe('来源卷种：真题 / 模拟 / 专项 / 练习 / 其他；缺省保留旧值，新卷 other'),
  examYear: z.string().optional().describe('考试年份显示值，如 2024、2024下半年；留空不填'),
  examRegion: z.string().optional().describe('考试地区显示值，如 国考、浙江省考；与题目 region 独立'),
  questions: z.array(questionSchema).min(1).describe('这份卷的题目，按卷面顺序'),
}).passthrough()

/**
 * 回传给手机端的题目结构。
 *
 * 比输入 schema 多两个可选字段：
 * - `id`：手机用它判断「这道题原来就在库里」，命中就原地 UPDATE，
 *   收藏 / 笔记 / 历史作答才不会因为一次改题被清空；
 * - `disabled`：这一题是否已禁用（题还在库里，只是不参与卷面与统计）。
 * 输入侧（新建题目）不接受这两个字段，所以挂在类型上而不是 zod schema 上。
 */
export type WireQuestion = z.infer<typeof questionSchema> & { id?: number; disabled?: boolean }
/** 回传给手机端的整组内容：卷 id 可选，题目用带 id / disabled 的版本 */
export type WireSheet = Omit<z.infer<typeof sheetSchema>, 'questions'> & {
  id?: number
  questions: WireQuestion[]
}

/** 手机端返回的题目：比输入多了 id / disabled，可能带旧字段 */
export interface StoredQuestion extends Partial<WireQuestion> {
  id?: number
  disabled?: boolean
  images?: string
  _uid?: number
  _issues?: unknown
}

export interface SetSummary {
  id: number
  title: string
  source: string
  paperCount: number
  questionCount: number
  missingAnswers: number
  /** 组里被禁用的题数（题还在，只是不参与卷面与统计） */
  disabledQuestions?: number
  editable: boolean
  papers: { id: number; name: string; questionCount: number; missingAnswers: number }[]
}

export interface SetsResponse {
  sets: SetSummary[]
  questionTotal: number
  paperTotal: number
}

export interface SetDetail {
  id: number
  title: string
  sheets: {
    id?: number
    name: string
    profile?: string
    configJson?: unknown
    sourceKind?: string
    examYear?: string
    examRegion?: string
    questions: StoredQuestion[]
    [key: string]: unknown
  }[]
  questionCount: number
  missingAnswers: number
  disabledQuestions?: number
}

export interface VersionInfo {
  id: string
  title: string
  /** publish = 发布前的旧版；restore = 回滚前的旧版 */
  reason: string
  savedAt: number
  paperCount: number
  questionCount: number
}

export interface PublishResult {
  ok: boolean
  setId: number
  title: string
  questionCount: number
  /** 组里被禁用的题数（题还在，只是不参与卷面与统计） */
  disabledQuestions?: number
  replaced: boolean
  version: VersionInfo | null
  papers: { name: string; questionCount: number }[]
}

/** 一次作答的摘要（批改入口） */
export interface RecordSummary {
  id: number
  paperId: number
  name: string
  paperName: string
  mode: string
  status: string
  startedAt: number
  submittedAt: number
  durationSec: number
  total: number
  answered: number
  correct: number
  partial: number
  score: number
  fullScore: number
}

/** 记录里的逐题明细：比题库里的题多了「用户怎么答的、对没对」 */
export interface RecordAnswer extends StoredQuestion {
  no: number
  userAnswer: string
  correct: boolean
  partial: boolean
  pending: boolean
  earned: number
  full: number
}

export interface RecordDetail extends RecordSummary {
  answers: RecordAnswer[]
}

/* ------------------------------------------------------------------ 背诵词库（政治 / 常识）+ 词条 */

/** 背诵内容的一块：政治 / 常识（App「背诵」Tab 下的两块背诵卡内容） */
export interface ReciteSubjectInfo {
  id: string
  /**
   * `library` = 政治理论统一库（App 政治页那份，标签 + 条目，只有网页编辑器能改）；
   * `cards` = 还活着的卡片库（现在只剩常识）。缺省按 cards 处理。
   */
  kind?: 'library' | 'cards'
  title: string
  intro: string
  updated: string
  /** 仅 cards */
  categoryCount?: number
  cardCount?: number
  /** 仅 library */
  tagCount?: number
  itemCount?: number
  /** 是否有网页 / AI 存过的覆盖版（false = 还是 App 内置那份） */
  hasEdits: boolean
}

export interface ReciteCategory {
  id: string
  name: string
  /** 二级分组标题，空串 = 未分组 */
  group: string
  count?: number
}

/** 一张背诵卡：正文用 ____ 标填空位，answers 按出现顺序一一对应 */
export interface ReciteCard {
  id: string
  cat: string
  text: string
  answers: string[]
  note: string
  source: string
}

export interface ReciteCatalog {
  subject: string
  title: string
  intro: string
  updated: string
  hasEdits: boolean
  categories: ReciteCategory[]
  cards: ReciteCard[]
}

export interface ReciteSaveResult {
  ok: boolean
  subject: string
  title?: string
  categoryCount?: number
  cardCount?: number
  updated?: string
  /** 仅重置：是否真的删过覆盖文件（false = 本来就没有） */
  reset?: boolean
}

/** 词库（词条）。与 App words 表一一对应 */
export interface WordItem {
  id: number
  text: string
  pinyin: string
  initial: string
  category: string
  tag: string
  meaning: string
  example: string
  source: string
}

export interface WordsResponse {
  words: WordItem[]
  total: number
  counts: Record<string, number>
  tags: { name: string; count: number }[]
}
