/** 与 Server 契约（docs/21）对应的 JSON 约定 */
export type QuestionType =
  | 'single' | 'multi' | 'uncertain' | 'truefalse' | 'fill' | 'subjective' | 'match' | 'order'

export const PAPER_PROFILES = [
  'GENERAL', 'XINGCE', 'SHENLUN', 'CHINESE', 'MATH', 'ENGLISH', 'CUSTOM',
] as const
export type PaperProfile = (typeof PAPER_PROFILES)[number]

export const PAPER_KINDS = ['real', 'mock', 'section', 'exercise', 'other'] as const
export type PaperKind = (typeof PAPER_KINDS)[number]
export const PAPER_KIND_LABEL: Record<PaperKind, string> = {
  real: '真题',
  mock: '模拟',
  section: '专项',
  exercise: '练习',
  other: '其他',
}

/** 复杂规格可直接传对象，也可传 JSON 字符串；旧字段 responseJson/gradingJson 同义。 */
export type SpecJson = Record<string, unknown> | string

export interface OptionItem {
  key: string
  text: string
}

export interface QIssue {
  field?: string
  level: 'error' | 'warn'
  message: string
}

export interface Question {
  _uid: number
  _issues?: QIssue[] | null
  type: QuestionType
  subject: string
  material: string
  images: string
  stem: string
  options: OptionItem[]
  answer: string
  analysis: string
  knowledge: string
  difficulty: string
  region: string
  source: string
  year: string
  score: string | number
  keywords: string
  /**
   * 选项排布（**每题独立**，只有网页编辑器能改）：
   * 空串 = 单列 1×4（默认）；'2x2' = 两列两行。只影响文字选项。
   */
  optionLayout: string
  /** 版本化作答 / 评分规格；手机端也接受 responseJson / gradingJson。 */
  responseSpec?: SpecJson | null
  gradingSpec?: SpecJson | null
  responseJson?: SpecJson | null
  gradingJson?: SpecJson | null
  /**
   * 笔记（App 端按题目 id 写，网页只读展示）：解析页 / 记录详情里铺一张笔记行。
   * 发布时原样带回手机端，手机侧不认识这个字段就忽略——笔记本来就挂在题目 id 上。
   */
  note?: string
  /**
   * 已禁用：题还在手机库里（行、作答记录都留着），只是不参与卷面、答题与统计。
   * 编辑器的「删除」实际写的就是这个标记，随时能启用回来。
   */
  disabled?: boolean
  id?: number
  /** 服务端题目 gid：交卷写记录、读讲解脚本时用 */
  serverGid?: string
  /** Verified download provenance; absent on legacy/local questions, never inferred. */
  serverQuestionRev?: number
  serverQuestionPaperGid?: string
}

/** Web 端的一张工作表 = App 里的一份卷 */
export interface Sheet {
  /** 手机端的卷 id：发布时带回去，卷名改过也能认出是同一卷（记录才挂得稳） */
  id?: number
  name: string
  /** 学科卷型，缺省由手机端按旧卷 / GENERAL 处理。 */
  profile?: PaperProfile | string | null
  /** 卷级配置，JSON 对象或 JSON 字符串。 */
  configJson?: SpecJson | null
  config?: Record<string, unknown> | null
  /** 来源卷种：真题 / 模拟 / 专项 / 练习 / 其他；缺省 other，不按卷名猜。 */
  sourceKind?: PaperKind | string | null
  /** 考试年份显示值（如 2024、2024下半年）；空表示未填。 */
  examYear?: string
  /** 考试地区显示值（如 国考、浙江省考）；与题目的 region 独立。 */
  examRegion?: string
  /** 内容修订/指纹版本。 */
  contentRev?: number
  questions: Question[]
  /** 服务端卷 gid：在线练习交卷时写记录用 */
  serverGid?: string
  /** 建议时长（分钟）与总分，来自服务端卷头 */
  durationMin?: number
  totalScore?: number
  /** 未声明的卷字段同样不能在往返中丢失。 */
  [key: string]: unknown
}

export type Publication = 'draft' | 'locked' | 'download'

export interface PublishBase {
  gid: string
  libraryGid: string
  rev: number
  papers: { gid: string; rev: number; publication?: Publication; questions: { gid: string; rev: number }[] }[]
}

export interface EditorPaper {
  publishBase?: PublishBase
  draftId?: string
  draftOwner?: string
  id: number
  name: string
  sheets: Sheet[]
  /** 发布到哪个父套卷下面；0 = 顶层。已有组以服务端 parentId 为准 */
  parentId?: number
}

export interface SetPaperInfo {
  serverGid?: string
  published?: boolean
  durationMin?: number
  totalScore?: number
  sourceKind?: string | null
  subjectiveCount?: number
  id: number
  name: string
  questionCount: number
  missingAnswers: number
}

export interface PaperSetInfo {
  id: number
  serverGid?: string
  title: string
  source: string
  paperCount: number
  questionCount: number
  missingAnswers: number
  /** 组里被禁用的题数（题还在，只是不参与卷面与统计） */
  disabledQuestions?: number
  editable: boolean
  /** 已归档：侧栏收进「归档」区，不再出现在编辑列表里；数据都还在 */
  archived: boolean
  /** 服务端存的列表次序（越小越靠前）；拖一次就整串重编号，跨设备一致 */
  sortOrder?: number
  /** 父套卷的本地数字 id；0 = 顶层。套卷可以任意层级嵌套 */
  parentId?: number
  papers: SetPaperInfo[]
}

export interface Issue extends QIssue {
  sheet: number
  index: number
}

export type Filter =
  | 'all' | 'issue' | 'noanswer' | 'noanalysis' | 'noknowledge' | 'image' | 'group'

/**
 * 难度筛选：值直接对齐题目字段 `difficulty`（'1' 易 / '2' 中 / '3' 难），
 * `none` 表示未标注（空串或 0）。
 */
export type DifficultyFilter = 'all' | '1' | '2' | '3' | 'none'

/** 题库概览：当前工作表的题量、难度分布与缺项计数（只统计未禁用题）。 */
export interface BankOverview {
  total: number
  difficulty: { value: DifficultyFilter; label: string; count: number }[]
  missingAnswer: number
  missingAnalysis: number
  missingKnowledge: number
}

/** 编辑视图：题目卡列表 / 以材料为中心的编辑模式 / 拖拽分组板 */
export type EditorView = 'list' | 'material' | 'board'

/** 按题型筛（单选 / 判断 / 填空 …） */
export type TypeFilter = 'all' | QuestionType

/**
 * 按一级题型筛（复用「科目」）。值是归一后的大类名（「行测·资料分析」→「资料分析」），
 * 所以选项只能从当前这卷里现算；'all' = 不限，没填一级的题单独一项。
 */
export type SubjectFilter = string

export interface Group {
  start: number
  end: number
  material: string
}

/** 传给手机端的结构：前端临时字段（_uid/_issues）不出去；未知跨端字段仍可访问。 */
export type WireQuestion = Omit<Question, '_uid' | '_issues'> & {
  [key: string]: unknown
}

export interface WireSheet {
  id?: number
  name: string
  profile?: PaperProfile | string | null
  configJson?: SpecJson | null
  config?: Record<string, unknown> | null
  sourceKind?: PaperKind | string | null
  examYear?: string
  examRegion?: string
  questions: WireQuestion[]
  [key: string]: unknown
}

/** 版本存档：覆盖发布 / 回滚之前自动存的一份旧内容 */
export interface VersionInfo {
  id: string
  title: string
  /** publish = 发布前的旧版；restore = 回滚前的旧版 */
  reason: string
  savedAt: number
  paperCount: number
  questionCount: number
}

/** 删除请求在手机上的处理结果 */
/** 一组试卷的图片资源（按组编号分目录） */
export interface ResourceFile {
  /** 题目里的相对路径，如 images/12/xxx.png */
  path: string
  name: string
  size: number
  mtime: number
}

/** 图片迁移的结果统计 */
export interface MigrationReport {
  ok: boolean
  /** 整理了几个组 */
  sets: number
  /** 扫了多少道题 */
  questions: number
  /** 实际改写并写回题库的题数 */
  updated: number
  /** 复制进组目录的图片张数 */
  moved: number
  /** 本来就在组目录里的引用数 */
  reused: number
  /** 引用找不到文件的处数 */
  missing: number
  /** 图片根目录下没被任何题引用的散图数量（不搬，留给人工判断） */
  orphans: number
}

/* ------------------------------------------------------------------ 背诵词库（政治 / 常识） */

/**
 * 网页左侧「背诵」列表里的一项。
 *
 * `kind` 决定点开是哪种编辑器：
 * - `library`：政治理论统一库（大纲页那份，标签 + 条目）；
 * - `cards`：还活着的卡片库（现在只剩常识）。
 */
export interface ReciteSubjectInfo {
  id: string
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
  /** 是否有网页 / AI 存过的覆盖内容（false = 还是 App 内置那份） */
  hasEdits: boolean
}

export interface ReciteCategory {
  id: string
  name: string
  /** 二级分组标题，空串 = 未分组 */
  group: string
  /** 该分类下的卡片数（服务端算好） */
  count?: number
}

/** 一张背诵卡：正文用 ____ 标填空，answers 按顺序对应每个空 */
export interface ReciteCard {
  id: string
  cat: string
  text: string
  answers: string[]
  note: string
  source: string
}

/** 整份词库（服务端整读整写，编辑在前端做完一次提交） */
export interface ReciteCatalog {
  subject: string
  title: string
  intro: string
  updated: string
  hasEdits: boolean
  categories: ReciteCategory[]
  cards: ReciteCard[]
}

/** 保存 / 重置成功后的摘要 */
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

/* ------------------------------------------------------------------ 政治理论大纲（统一库） */

/** 大纲的一级分支：内容标签（话题）或来源标签（只能用来筛） */
export interface LibraryTag {
  id: string
  name: string
  kind: 'topic' | 'source'
  /** 命中的条目数（服务端算好，保存时按条目重算） */
  count?: number
}

/**
 * 大纲里的一条内容。正文用 `____` 标挖空，`answers` 按顺序对应每个空——
 * 个数必须相等，否则 App 里会显示成没有答案的下划线（保存前会拦）。
 */
export interface LibraryItem {
  id: string
  /** card = 一句话一条；line = 导图还原出来的行（历史数据，编辑器不再新建） */
  kind: 'card' | 'line'
  context?: { topic?: string; name?: string; depth?: number }
  text: string
  answers: string[]
  /** 来自哪一节，大纲里作视觉分段的小标题 */
  source: string
  /** 命中的标签 id，内容标签在前、来源标签在后 */
  tags: string[]
}

/** 整份统一库（服务端整读整写，编辑在前端做完一次提交） */
export interface LibraryCatalog {
  version: number
  title: string
  intro: string
  updated: string
  hasEdits: boolean
  itemCount?: number
  tags: LibraryTag[]
  items: LibraryItem[]
}

/** 保存 / 重置成功后的摘要 */
export interface LibrarySaveResult {
  ok: boolean
  itemCount?: number
  tagCount?: number
  updated?: string
  /** 仅重置：是否真的删过覆盖文件（false = 本来就没有） */
  reset?: boolean
}

/* ------------------------------------------------------------------ 词库（词条） */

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
  /** 分类计数：idiom / word / other */
  counts: Record<string, number>
  /** 标签清单（含条数），「未标注」name 为空串 */
  tags: { name: string; count: number }[]
}

/* ------------------------------------------------------------------ 思维导图 */

/**
 * 导图的一个节点：一句话 + 它下面挂的要点。
 *
 * 树只由 children 表达（旧资产是扁平 outline + level 字段，深层一多就分不清缩进
 * 到底代表哪一级）。叶子节点不写 children，省体积。
 */
export interface MindMapNode {
  text: string
  body?: string
  children?: MindMapNode[]
}

/** 书页下半部「内涵连线」的一组对应：提法 ↔ 内涵 */
export interface MindMapPair {
  left: string
  right: string
}

/** 一页书 = 一个主题 */
export interface MindMapTopic {
  id: string
  /** 源 PDF 页码（书页号 + 2），对照扫件用 */
  page?: number
  /** 列表上的小标签，如「书页 02」 */
  label: string
  name: string
  /** 节点数（服务端算好；编辑后前端重算，只作展示） */
  nodeCount?: number
  nodes: MindMapNode[]
  /** 连线题单独存：新树把它们错还原成了父子，配对关系以这里为准 */
  pairs: MindMapPair[]
  questions?: { prompt: string, answer: string }[]
}

/** 书里的一个大板块 */
export interface MindMapSection {
  collection?: string
  mode?: 'list' | 'graph' | 'cards'
  id: string
  name: string
  nodeCount?: number
  topics: MindMapTopic[]
}

/** 整份导图（服务端整读整写，编辑在前端做完一次提交） */
export interface MindMapCatalog {
  version: number
  title: string
  intro: string
  updated: string
  hasEdits: boolean
  topicCount?: number
  nodeCount?: number
  sections: MindMapSection[]
}

/** 保存 / 重置成功后的摘要 */
export interface MindMapSaveResult {
  ok: boolean
  sectionCount?: number
  topicCount?: number
  nodeCount?: number
  updated?: string
  /** 仅重置：是否真的删过覆盖文件（false = 本来就没有） */
  reset?: boolean
}
