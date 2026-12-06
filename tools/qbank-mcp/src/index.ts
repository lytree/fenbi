#!/usr/bin/env node
/**
 * fenbi-qbank MCP server
 *
 * 把手机 App 里那个「局域网编辑器」的 HTTP 接口包装成 MCP 工具，
 * 让 Claude Desktop / Cursor / Cherry Studio 这类客户端直接读写题库：
 * 读组、读题、加题、改题、删题、发布、回滚版本、申请删除整组。
 *
 * 传输用 stdio（客户端拉起本进程，一问一答），所以 **stdout 只能跑协议**，
 * 所有日志一律写 stderr。
 */
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js'
import { z } from 'zod'
import { configFromEnv, redact } from './config.js'
import { QbankClient } from './client.js'
import { PAPER_KINDS, PAPER_PROFILES, questionSchema, sheetSchema } from './schema.js'
import { lessonScriptSchema } from './lesson-schema.js'
import {
  addQuestions,
  auditSet,
  batchUpdateQuestions,
  disableQuestion,
  deleteSet,
  deleteWord,
  findSet,
  formatReciteSubjects,
  formatRecords,
  formatSets,
  getLessonScript,
  listVersions,
  publishSet,
  readReciteCards,
  readRecord,
  readSet,
  resetRecite,
  restoreQuestion,
  restoreVersion,
  saveLessonScript,
  saveReciteCards,
  saveWord,
  searchWords,
  setAnalysis,
  updateQuestion,
} from './tools.js'

const VERSION = '0.1.0'

const text = (value: string) => ({ content: [{ type: 'text' as const, text: value }] })
const failure = (e: unknown) => ({
  content: [{ type: 'text' as const, text: `出错了：${e instanceof Error ? e.message : String(e)}` }],
  isError: true,
})

/** 配置有问题不退出：让客户端能连上，调工具时再明确告诉它该配什么 */
let client: QbankClient | null = null
let configError: string | null = null
try {
  client = new QbankClient(configFromEnv())
  process.stderr.write(`[fenbi-qbank-mcp] 目标手机：${client.host}\n`)
  } catch (e) {
    // 这里的字会进模型上下文、也会被用户整段贴出来排障，口令必须打码
    configError = redact(e instanceof Error ? e.message : String(e))
    process.stderr.write(`[fenbi-qbank-mcp] ${configError}\n`)
  }

function need(): QbankClient {
  if (!client) throw new Error(configError ?? '还没配置手机地址')
  return client
}

const server = new McpServer({ name: 'fenbi-qbank', version: VERSION })

/* ------------------------------------------------------------------ 读 */

server.registerTool(
  'qbank_list_sets',
  {
    title: '列出题库里的所有组',
    description:
      '列出手机题库里现有的「组」（App 首页那一层标题），带卷数、题数、缺答案数，以及每份卷的名字。' +
      '任何操作之前先调它，拿到组名和 id。',
    inputSchema: {},
    annotations: { readOnlyHint: true },
  },
  async () => {
    try {
      const r = await need().listSets()
      return text(formatSets(r.sets, r.questionTotal))
    } catch (e) {
      return failure(e)
    }
  }
)

server.registerTool(
  'qbank_get_set',
  {
    title: '读一组的题目',
    description:
      '读某一组的题目（按卷、按卷面顺序），带题型、材料、选项、答案、解析。' +
      '默认每次 20 题，用 offset 翻页；题多的时候不要一次拉完，先看前 20 题。' +
      '默认不列已禁用的题（它们不参与卷面与统计）；要看 / 恢复禁用题时加 includeDisabled=true，' +
      '注意那时「第 N 题」按全部题算。' +
      '超长题干 / 解析会被截断并标出原文长度——要把内容原样写回题目时先加 full=true，' +
      '不要拿截断后的文本当原文去改题。' +
      '返回里的「【卷名】第 N 题」就是改题 / 禁用要用的 sheet + index。',
    inputSchema: {
      setId: z.number().int().positive().optional().describe('组 id；和 title 二选一'),
      title: z.string().optional().describe('组名；和 setId 二选一（支持唯一的部分匹配）'),
      sheet: z.string().optional().describe('只看这一张卷；不传就是全部卷'),
      offset: z.number().int().min(0).optional().describe('从第几题开始（0 开始数），默认 0'),
      limit: z.number().int().min(1).max(100).optional().describe('一次读几题，默认 20，最多 100'),
      onlyMissingAnalysis: z
        .boolean()
        .optional()
        .describe('只看还没有解析的题；补解析时先用它把缺口找出来'),
      full: z
        .boolean()
        .optional()
        .describe('返回完整原文、不截断（默认会截断并标注字数）；要按读到的内容回写时必须传 true'),
      includeDisabled: z
        .boolean()
        .optional()
        .describe('连已禁用的题一起读（默认不读）。恢复禁用题时先传它拿到序号'),
    },
    annotations: { readOnlyHint: true },
  },
  async (args) => {
    try {
      return text(await readSet(need(), args))
    } catch (e) {
      return failure(e)
    }
  }
)

const lessonLocatorFields = {
  setId: z.number().int().positive().optional().describe('组 id；与 title/group 二选一'),
  title: z.string().min(1).optional().describe('组名，沿用 qbank_get_set 的定位规则；group 是等价别名'),
  group: z.string().min(1).optional().describe('App 首页的组名；title 的别名'),
  sheet: z.string().min(1).optional().describe('卷名；与 paper 等价。省略时和现有单题工具一样取第一份卷'),
  paper: z.union([z.string().min(1), z.number().int().positive()]).optional()
    .describe('卷名或卷 id；sheet 的别名'),
  index: z.number().int().min(1).optional()
    .describe('第几题，从 1 开始，按 qbank_get_set 默认的启用题顺序；不用 questionId 时必填'),
  questionId: z.number().int().positive().optional()
    .describe('直接按题目 id 定位；不能再同时给 setId/title/group/sheet/paper/index'),
}

server.registerTool(
  'qbank_get_lesson_script',
  {
    title: '读一道题的共用讲解脚本',
    description:
      '读取单题共用 LessonScript（版本、contentVersion、steps、stepId、类型、optionKey、讲稿、隐藏与重点状态）。' +
      '定位方式一：questionId；方式二：setId/title/group + sheet/paper + index（index 从 1 开始）。' +
      '没有已保存脚本时返回按当前题目生成的默认草稿，草稿尚未保存。' +
      '只返回共用脚本，不返回个人书签、播放进度、笔迹、作答、AI 建议或最终分。',
    inputSchema: z.object(lessonLocatorFields).strict(),
    annotations: { readOnlyHint: true },
  },
  async (args) => {
    try {
      return text(await getLessonScript(need(), args))
    } catch (e) {
      return failure(e)
    }
  }
)

server.registerTool(
  'qbank_save_lesson_script',
  {
    title: '整份保存一道题的共用讲解脚本',
    description:
      '按 questionId 或 setId/title/group + sheet/paper + index 定位，并整份覆盖该题共用脚本。' +
      'script 必须是完整 LessonScript 对象（不是讲稿字符串、不是局部 patch），通常先调 qbank_get_lesson_script 读取。' +
      '保存前完整校验 version=1、正整数 questionId、64 位 contentVersion、1–100 步、唯一 stepId、' +
      '合法类型/字段、20000 字与 100KB 上限、questionId 归属及 optionKey 是否存在；任一错误整体拒绝，不发送保存。' +
      '只接受 script 内的共用讲解字段；禁止书签、当前进度、已看步骤、笔迹、会话状态、答案/作答字段、' +
      'AI 建议、得分与最终分，也不要在工具参数顶层传这些字段。' +
      '带 QBANK_KEY 时直接保存；无 key 时复用手机确认流程并轮询结果。不修改题目、个人状态、作答或成绩。',
    inputSchema: z.object({
      ...lessonLocatorFields,
      script: lessonScriptSchema.describe('完整 LessonScript JSON；questionId 必须与定位到的题目一致'),
    }).strict(),
    annotations: { destructiveHint: true },
  },
  async (args) => {
    try {
      return text(await saveLessonScript(need(), args))
    } catch (e) {
      return failure(e)
    }
  }
)

server.registerTool(
  'qbank_list_versions',
  {
    title: '列出版本存档',
    description:
      '列出某一组（或全部）的历史版本。每次覆盖发布 / 回滚之前，手机端会自动把旧内容存一版；' +
      '这里的 id 可以交给 qbank_restore_version 回滚。',
    inputSchema: {
      title: z.string().optional().describe('组名；不传就列全部'),
    },
    annotations: { readOnlyHint: true },
  },
  async (args) => {
    try {
      return text(await listVersions(need(), args.title))
    } catch (e) {
      return failure(e)
    }
  }
)

/* ------------------------------------------------------------------ 批改 */

server.registerTool(
  'qbank_list_records',
  {
    title: '列出作答记录（批改入口）',
    description:
      '列出手机上的作答记录（做完的、没做完的都在），带分数、正确率、用时。' +
      '要批改某次练习时先调它拿 recordId，再用 qbank_get_record 看逐题对错。' +
      '传 title 就只看某一组的记录。',
    inputSchema: {
      title: z.string().optional().describe('只列这一组（组名）的记录；不传就是全部'),
      limit: z.number().int().min(1).max(200).optional().describe('最多返回几条，默认 20'),
    },
    annotations: { readOnlyHint: true },
  },
  async (args) => {
    try {
      const c = need()
      const setId = args.title ? (await findSet(c, { title: args.title })).id : undefined
      const r = await c.listRecords(setId)
      const limit = Math.min(200, Math.max(1, Math.trunc(args.limit ?? 20)))
      return text(formatRecords(r.records.slice(0, limit), r.total))
    } catch (e) {
      return failure(e)
    }
  }
)

server.registerTool(
  'qbank_get_record',
  {
    title: '读一次作答的逐题对错',
    description:
      '读某次作答的逐题明细：题干、选项、你选的答案、正确答案、对错、得分、题目现有解析。' +
      '批改时先用 wrongOnly=true 只看错题；题多时用 offset / limit 翻页（默认 20 条）。' +
      '**只读**：不改分数、不改作答记录——AI 的批改是讲解和建议，最终分数仍归 App。',
    inputSchema: {
      recordId: z.number().int().positive().describe('qbank_list_records 里的 #id'),
      wrongOnly: z.boolean().optional().describe('只看错题（未答 / 有待补答案的题不算），默认 false'),
      offset: z.number().int().min(0).optional().describe('从第几条开始，默认 0'),
      limit: z.number().int().min(1).max(50).optional().describe('一次读几题，默认 20，最多 50'),
    },
    annotations: { readOnlyHint: true },
  },
  async (args) => {
    try {
      return text(await readRecord(need(), args))
    } catch (e) {
      return failure(e)
    }
  }
)

server.registerTool(
  'qbank_set_analysis',
  {
    title: '批量写入解析',
    description:
      '把解析写回题目并整组发布。一次传多条（通常 10–20 条），整组只重导一次。' +
      'index 从 1 开始，是 qbank_get_set 里显示的「第 N 题」；跨卷时在每条里带 sheet。' +
      '只要有一条 sheet/index 对不上，就整批不写并列出是哪些。' +
      '配合 qbank_get_set({ onlyMissingAnalysis: true }) 先找缺解析的题。',
    inputSchema: {
      title: z.string().min(1).describe('组名'),
      updates: z
        .array(
          z.object({
            sheet: z.string().optional().describe('卷名；不传就用第一张卷'),
            index: z.number().int().min(1).describe('第几题（从 1 开始）'),
            analysis: z.string().min(1).describe('解析正文（纯文本或 Markdown）'),
          })
        )
        .min(1)
        .max(50)
        .describe('要写入的解析，一次最多 50 条'),
    },
    annotations: { destructiveHint: true },
  },
  async (args) => {
    try {
      return text(await setAnalysis(need(), args))
    } catch (e) {
      return failure(e)
    }
  }
)

server.registerTool(
  'qbank_audit_set',
  {
    title: '体检：找出可能有错的题',
    description:
      '按 App 的导入口径和常见脏数据体检一组题：缺答案、选项不足两个、答案不在选项范围、' +
      '单选多答案、判断题答案写法不对、缺解析、解析里写的答案与字段不一致、题干重复、HTML 残留。' +
      '只报不改——拿到清单后自己判断怎么修，再用 qbank_batch_update_questions 一次写回。',
    inputSchema: {
      title: z.string().optional().describe('组名；和 setId 二选一'),
      setId: z.number().int().positive().optional().describe('组 id；和 title 二选一'),
      limit: z.number().int().min(1).max(200).optional().describe('最多列多少条，默认 60'),
    },
    annotations: { readOnlyHint: true },
  },
  async (args) => {
    try {
      return text(await auditSet(need(), args))
    } catch (e) {
      return failure(e)
    }
  }
)

server.registerTool(
  'qbank_batch_update_questions',
  {
    title: '批量修正题目内容',
    description:
      '按 sheet + index 一次改多道题，然后整组发布一次。patch 只传要改的字段（题干 / 选项 / 答案 / 解析…），' +
      '没传的保持原样；改选项要传完整的 options 数组。任何一条 sheet/index 对不上就整批不写。' +
      '典型用法：qbank_audit_set 出清单 → 逐条修 → 调这个工具一次写回。',
    inputSchema: {
      title: z.string().min(1).describe('组名'),
      updates: z
        .array(
          z.object({
            sheet: z.string().optional().describe('卷名；不传就用第一张卷'),
            index: z.number().int().min(1).describe('第几题（从 1 开始）'),
            patch: questionSchema.partial().describe('要改的字段，没传的保持原样'),
          })
        )
        .min(1)
        .max(50)
        .describe('要改的题目，一次最多 50 条'),
    },
    annotations: { destructiveHint: true },
  },
  async (args) => {
    try {
      return text(await batchUpdateQuestions(need(), args))
    } catch (e) {
      return failure(e)
    }
  }
)

/* ------------------------------------------------------------------ 写 */

server.registerTool(
  'qbank_add_questions',
  {
    title: '往一组里加题',
    description:
      '往指定组（组不存在就新建）的某一卷末尾追加题目，然后整组发布到 App。' +
      '这是加题的首选工具：只需要传新题，不用把整组题目回传。' +
      '发布是原地合并：原有的题目、练习记录与未交卷草稿都保留（题目内容会先自动存一个版本，可回滚）。',
    inputSchema: {
      title: z.string().min(1).describe('组名（App 首页那一层标题）'),
      sheet: z.string().optional().describe('卷名；不传就加到第一张卷，组是新建的则默认叫「试卷」'),
      profile: z.enum(PAPER_PROFILES).optional().describe('卷型 GENERAL/XINGCE/SHENLUN/CHINESE/MATH/ENGLISH/CUSTOM；新建卷或显式修改时传入'),
      configJson: z.union([z.record(z.unknown()), z.string()]).optional().describe('卷级 JSON 对象配置；未知键原样保留'),
      sourceKind: z.enum(PAPER_KINDS).optional().describe('来源卷种 real/mock/section/exercise/other；不传保留旧值'),
      examYear: z.string().optional().describe('考试年份显示值，如 2024、2024下半年'),
      examRegion: z.string().optional().describe('考试地区显示值，如 国考、浙江省考'),
      questions: z.array(questionSchema).min(1).describe('要追加的题目，按卷面顺序'),
    },
    annotations: { destructiveHint: true },
  },
  async (args) => {
    try {
      return text(await addQuestions(need(), args))
    } catch (e) {
      return failure(e)
    }
  }
)

server.registerTool(
  'qbank_update_question',
  {
    title: '改一道题',
    description:
      '把某一组的某道题按 patch 合并修改（只传要改的字段，比如 {"answer":"B"}），然后整组发布。' +
      'index 从 1 开始，是 qbank_get_set 里显示的「第 N 题」。改选项要传完整的 options 数组。',
    inputSchema: {
      title: z.string().min(1).describe('组名'),
      sheet: z.string().optional().describe('卷名；不传就是第一张卷'),
      index: z.number().int().min(1).describe('第几题（从 1 开始）'),
      patch: questionSchema.partial().describe('要改的字段，没传的保持原样'),
    },
    annotations: { destructiveHint: true },
  },
  async (args) => {
    try {
      return text(await updateQuestion(need(), args))
    } catch (e) {
      return failure(e)
    }
  }
)

server.registerTool(
  'qbank_disable_question',
  {
    title: '禁用一道题（不删除）',
    description:
      '把某组的某道题标记为禁用，然后整组发布。index 从 1 开始，按 qbank_get_set 里「启用的题」编号。' +
      '**题目不会被删除**：题干、选项、收藏、笔记、历史作答都留在手机里，只是不再出现在卷面、答题与统计中；' +
      '要恢复用 qbank_restore_question。一张卷至少要留一道启用的题，会拦下。',
    inputSchema: {
      title: z.string().min(1).describe('组名'),
      sheet: z.string().optional().describe('卷名；不传就是第一张卷'),
      index: z.number().int().min(1).describe('第几题（从 1 开始，按启用题编号）'),
    },
    annotations: { destructiveHint: true },
  },
  async (args) => {
    try {
      return text(await disableQuestion(need(), args))
    } catch (e) {
      return failure(e)
    }
  }
)

server.registerTool(
  'qbank_restore_question',
  {
    title: '启用一道被禁用的题',
    description:
      '把之前禁用的题重新启用，然后整组发布。index 从 1 开始，但要按 ' +
      'qbank_get_set({ includeDisabled: true }) 里的「第 N 题」算（含禁用题的全量顺序）。',
    inputSchema: {
      title: z.string().min(1).describe('组名'),
      sheet: z.string().optional().describe('卷名；不传就是第一张卷'),
      index: z.number().int().min(1).describe('第几题（从 1 开始，按含禁用题的全量顺序）'),
    },
    annotations: { destructiveHint: true },
  },
  async (args) => {
    try {
      return text(await restoreQuestion(need(), args))
    } catch (e) {
      return failure(e)
    }
  }
)

server.registerTool(
  'qbank_publish_set',
  {
    title: '整组发布（覆盖或新建）',
    description:
      '按标题把一整组卷发布到手机题库，等于网页上点「发布到 App」。' +
      '同名组已存在时必须显式传 replace=true，否则会失败并提示。' +
      '覆盖发布是**原地合并**：题目按 id 更新，练习记录与未交卷草稿全部保留；' +
      '这次没出现在 sheets 里的旧题只标为禁用（不删除），旧题目内容另存一版可回滚。' +
      '一般加题用 qbank_add_questions 就够了，这个工具用于批量导入或整组重写。',
    inputSchema: {
      title: z.string().min(1).describe('组名'),
      sheets: z.array(sheetSchema).min(1).describe('整组的卷与题目（会完整替换这一组）'),
      replace: z.boolean().optional().describe('同名组是否覆盖；默认 false'),
    },
    annotations: { destructiveHint: true },
  },
  async (args) => {
    try {
      return text(await publishSet(need(), args))
    } catch (e) {
      return failure(e)
    }
  }
)

server.registerTool(
  'qbank_restore_version',
  {
    title: '回滚到某一版',
    description:
      '把某一组恢复成历史版本里的样子。回滚本身也是一次覆盖，所以手机端会先把「现在」也存一版，' +
      '滚错了还能再滚回来。作答记录不会跟着回来。',
    inputSchema: {
      versionId: z.string().min(1).describe('qbank_list_versions 里那一行的 id'),
      title: z.string().optional().describe('回滚落到哪个组；不传就按版本里存的组名'),
    },
    annotations: { destructiveHint: true },
  },
  async (args) => {
    try {
      return text(await restoreVersion(need(), args))
    } catch (e) {
      return failure(e)
    }
  }
)

server.registerTool(
  'qbank_delete_set',
  {
    title: '删除一整组（要手机确认）',
    description:
      '删除一组试卷。**不会立即执行**：请求会发到手机上弹确认框，人在手机上点「确认删除」才真的删，' +
      '10 分钟没人理就作废。默认等 45 秒看结果；没等到就告诉用户去手机上点，稍后再调一次不会重复发请求。',
    inputSchema: {
      setId: z.number().int().positive().optional().describe('组 id；和 title 二选一'),
      title: z.string().optional().describe('组名；和 setId 二选一'),
      waitSeconds: z
        .number()
        .int()
        .min(0)
        .max(300)
        .optional()
        .describe('等手机确认多少秒，默认 45；传 0 表示发完就返回'),
    },
    annotations: { destructiveHint: true },
  },
  async (args) => {
    try {
      return text(await deleteSet(need(), args))
    } catch (e) {
      return failure(e)
    }
  }
)

/* ------------------------------------------------------------------ 背诵词库（政治 / 常识）+ 词条 */

server.registerTool(
  'qbank_recite_subjects',
  {
    title: '列出背诵内容（政治大纲 / 常识 / 词库）',
    description:
      '列出手机「背诵」Tab 下的内容块：政治理论大纲（统一库，标签 + 条目数）、常识卡片库' +
      '（分类 / 卡片数、是否有覆盖版），以及词条词库的总条数。' +
      '注意政治已经不是卡片：politics 只剩跳转用途，卡片读写工具只服务 common。',
    inputSchema: {},
    annotations: { readOnlyHint: true },
  },
  async () => {
    try {
      const c = need()
      const [{ subjects }, words] = await Promise.all([c.reciteSubjects(), c.listWords()])
      return text(formatReciteSubjects(subjects, words.total))
    } catch (e) {
      return failure(e)
    }
  }
)

server.registerTool(
  'qbank_recite_get_cards',
  {
    title: '读背诵卡片',
    description:
      '读常识的背诵卡片（按分类、关键词过滤，分页）。每张卡带 id 和分类，' +
      '政治已经改成统一库大纲（不是卡片），传 politics 会报错；' +
      '改卡 / 删卡要用这个 id。默认每次 10 张，最多 50；正文超长会截断并标注，' +
      '要按原文改写时先加 full=true。保存入口是 qbank_recite_save_cards（整份保存）。',
    inputSchema: {
      subject: z.enum(['politics', 'common']).describe('common = 常识（政治已改统一库，不是卡片）'),
      cat: z.string().optional().describe('只看某个分类（分类 id）'),
      q: z.string().optional().describe('关键词，搜正文 / 答案 / 备注 / 来源'),
      offset: z.number().int().min(0).optional().describe('从第几张开始，默认 0'),
      limit: z.number().int().min(1).max(50).optional().describe('一次读几张，默认 10，最多 50'),
      full: z.boolean().optional().describe('返回完整原文不截断；要按读到的内容改写时必须传 true'),
    },
    annotations: { readOnlyHint: true },
  },
  async (args) => {
    try {
      return text(await readReciteCards(need(), args))
    } catch (e) {
      return failure(e)
    }
  }
)

server.registerTool(
  'qbank_recite_save_cards',
  {
    title: '保存背诵词库（改 / 增 / 删卡，整份覆盖）',
    description:
      '修改政治 / 常识的背诵内容：按 id patch 卡片（text / answers / note / source / 换分类）、' +
      '新增卡片、删除卡片、加分类或改名，一次调用读整份改完再整份保存。' +
      '硬规则：正文里的 ____（四个下划线）数量必须与 answers 数量一致，任何一条不对整份都不保存。' +
      '带 QBANK_KEY 时直接落盘；没带 key 会等手机确认。删掉的卡在 App 里的收藏会失效（进度按 id 保留）。',
    inputSchema: {
      subject: z.enum(['politics', 'common']).describe('common = 常识（政治已改统一库，不是卡片）'),
      title: z.string().optional().describe('改弹层标题；不传保持原样'),
      intro: z.string().optional().describe('改弹层说明；不传保持原样'),
      patches: z
        .array(
          z.object({
            id: z.string().min(1).describe('卡片 id（qbank_recite_get_cards 输出里）'),
            patch: z.object({
              text: z.string().optional().describe('正文，____ 标填空位'),
              answers: z.array(z.string()).optional().describe('填空答案，按 ____ 出现顺序'),
              note: z.string().optional().describe('备注'),
              source: z.string().optional().describe('来源'),
              cat: z.string().optional().describe('改成这个分类 = 移动卡片'),
            }).describe('要改的字段，没传的保持原样'),
          })
        )
        .max(100)
        .optional()
        .describe('要改的卡片'),
      additions: z
        .array(
          z.object({
            cat: z.string().min(1).describe('放进哪个分类（分类 id）'),
            text: z.string().min(1).describe('正文，____ 标填空位（无填空也可以）'),
            answers: z.array(z.string()).default([]).describe('填空答案，数量必须等于正文里 ____ 的数量'),
            note: z.string().optional().describe('备注'),
            source: z.string().optional().describe('来源；默认「MCP」'),
          })
        )
        .max(100)
        .optional()
        .describe('要新增的卡片'),
      deletions: z.array(z.string()).max(100).optional().describe('要删除的卡片 id'),
      categories: z
        .object({
          add: z.array(z.object({
            name: z.string().min(1).describe('分类名'),
            group: z.string().optional().describe('所属二级分组；留空 = 未分组'),
          })).optional().describe('要新增的分类'),
          rename: z.array(z.object({
            id: z.string().min(1).describe('分类 id'),
            name: z.string().optional().describe('新分类名；不传不改名'),
            group: z.string().optional().describe('新分组（传空串 = 移到未分组）'),
          })).optional().describe('要改名的分类'),
        })
        .optional()
        .describe('分类维护'),
    },
    annotations: { destructiveHint: true },
  },
  async (args) => {
    try {
      return text(await saveReciteCards(need(), args))
    } catch (e) {
      return failure(e)
    }
  }
)

server.registerTool(
  'qbank_recite_reset',
  {
    title: '重置背诵词库为 App 内置内容',
    description:
      '删掉某块背诵内容（politics / common）的覆盖版，回到 APK 内置的那份。' +
      '带 QBANK_KEY 时直接执行；没带 key 会等手机确认。',
    inputSchema: {
      subject: z.enum(['politics', 'common']).describe('common = 常识（政治已改统一库，不是卡片）'),
    },
    annotations: { destructiveHint: true },
  },
  async (args) => {
    try {
      return text(await resetRecite(need(), args.subject))
    } catch (e) {
      return failure(e)
    }
  }
)

server.registerTool(
  'qbank_words_search',
  {
    title: '搜索词条词库',
    description:
      '搜 App「背诵 → 词库」的词条（成语 + 实词）：按关键词（词条 / 拼音 / 释义 / 标签）、' +
      '分类（idiom / word / other）和细分标签过滤。返回的 id 用于 qbank_word_save（改）和 qbank_word_delete（删）。',
    inputSchema: {
      q: z.string().optional().describe('关键词'),
      category: z.enum(['idiom', 'word', 'other']).optional().describe('分类；不传不限'),
      tag: z.string().optional().describe('细分标签，如「对比辨析」'),
      offset: z.number().int().min(0).optional().describe('从第几条开始，默认 0'),
      limit: z.number().int().min(1).max(50).optional().describe('一次读几条，默认 20，最多 50'),
    },
    annotations: { readOnlyHint: true },
  },
  async (args) => {
    try {
      return text(await searchWords(need(), args))
    } catch (e) {
      return failure(e)
    }
  }
)

server.registerTool(
  'qbank_word_save',
  {
    title: '新增 / 修改词条',
    description:
      '往词库加一个词条（不传 id）或修改既有词条（传 id）。拼音留空会按内置字表自动算；' +
      '改词条正文时拼音自动重算，手改过的拼音只在正文没变时保留。词条正文唯一，撞名会失败。' +
      '直接写库，不用手机确认。',
    inputSchema: {
      id: z.number().int().positive().optional().describe('词条 id；不传 = 新增'),
      text: z.string().min(1).describe('词条本体（不能与现有词条重名）'),
      pinyin: z.string().optional().describe('无声调全拼（空格分隔）；留空自动算'),
      category: z.enum(['idiom', 'word', 'other']).optional().describe('分类；留空按字数推测'),
      tag: z.string().optional().describe('细分标签，多段用 · 分隔'),
      meaning: z.string().optional().describe('释义'),
      example: z.string().optional().describe('例句'),
      source: z.string().optional().describe('出处'),
    },
    annotations: { destructiveHint: true },
  },
  async (args) => {
    try {
      return text(await saveWord(need(), args))
    } catch (e) {
      return failure(e)
    }
  }
)

server.registerTool(
  'qbank_word_delete',
  {
    title: '删除词条',
    description:
      '从词库删除一条词条（直接写库，不用手机确认）。id 从 qbank_words_search 拿。' +
      '删错可以再用 qbank_word_save 加回来。',
    inputSchema: {
      id: z.number().int().positive().describe('词条 id'),
    },
    annotations: { destructiveHint: true },
  },
  async (args) => {
    try {
      return text(await deleteWord(need(), args.id))
    } catch (e) {
      return failure(e)
    }
  }
)

/* ------------------------------------------------------------------ 启动 */

const transport = new StdioServerTransport()
await server.connect(transport)
process.stderr.write(`[fenbi-qbank-mcp] 已就绪（v${VERSION}）\n`)
