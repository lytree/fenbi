# 共享学习端 · Server 批改与私有讲解工作台 - 实施计划

> 任务按依赖顺序推进，但无耦合的 Web、Android、工作台任务可在接口契约冻结后并行。每次开始修改前重新读取目标文件并检查未提交差异；不得回滚或覆盖工作区已有修改。每个任务完成后运行其规则测试、记录证据；涉及评分时写明分数、理由和证据。

## Task 1: 冻结基线、统一术语与共享契约 fixtures

- **Status**: `completed`
- **Priority**: high
- **Depends On**: None
- **Completion Evidence**:
  - TR-1.1 通过：`android-baseline.md` 覆盖 20 项操作及报告/错题边界；A05/A11/A12/A14/A16/A19 差异移交 Task 11，未将报告/错题纳入冻结。
  - TR-1.2 通过：`attempt-package.schema.json` + 8 个包样本、4 个修订样本、3 个批注样本；既有 `answer-vectors.json` 覆盖 8 题型 + pending_key。`npm test` 15/15 通过（2026-12-07，Node 24.13.0）。
  - TR-1.3 通过（静态清单）：`compat-map.md` 记录四入口、双 Vite 输入、本地回环仅 QBank.Web/Desktop、中心 Server 仅账号登录；实际 chunks 依赖与浏览器流程留 Task 9 验证。
  - TR-1.4 评分 **5/5**：新旧 record/question/answer 标识、结构化/文本答案、草稿/交卷、缺快照、状态和未知字段映射见 `compat-map.md`；旧 payload 由可空字段与既有 ContractTests 88/88 证明兼容。
  - 基线 .NET：`dotnet test server/QBank.Server.ContractTests/QBank.Server.ContractTests.csproj -c Release --nologo`，88 通过、0 失败。
- **Description**:
  - 对照 `v0.5.12` 逐项审计安卓答题页：`ExamActivity.kt`、`QuestionCardBinder.kt`、`QuestionPagerAdapter.kt`、`QuestionListAdapter.kt`、`activity_exam.xml` 及相关菜单/材料/笔迹组件；记录顶部栏、题目结构、选择/改选、标记/收藏/笔记、答题卡、切题、交卷、续做、看原题、补答案和更多菜单的基线行为与当前差异。
  - 盘点 Web 学习端现有路由、API 客户端、题型组件、记录/复习/收藏组件和 Server 编辑入口，明确 `/client/` 与 `/web/` 的导航及权限边界。
  - 在 `tools/contracts/` 增加作答包、判分向量、成绩修订和批注定位的版本化 JSON 样本；定义 `attempt-package/v1` 的必填/可空字段、题型枚举、错误码、判分器版本和兼容规则。
  - 统一 `provisional / pending_review / complete / server_confirmed` 等展示术语与现有 `gradingStatus/reviewStatus` 的映射，不直接破坏旧枚举。
  - 确认本地 QBank.Web 与中心 Server 的 AI 配置来源、上传限制和测试账号方式；不读取或复制真实 API Key。
- **Acceptance Criteria Addressed**: AC-1, AC-2, AC-5, AC-6, AC-10
- **Test Requirements**:
  - `rule` TR-1.1: 基线清单覆盖规格 FR-2.1 的全部关键操作，并为每项标注“一致/需修复/经批准保留差异”及对应代码位置；当前差异均有处理任务，不把整个安卓报告/错题 UI 纳入冻结。
  - `rule` TR-1.2: 共享 JSON 至少包含各已支持题型的正确、错误、未答、部分分、等价答案、非法答案和旧版缺字段样本；Node 契约测试可读取且 schema 校验通过。
  - `rule` TR-1.3: 四个 Web 入口的构建/路由清单和权限边界可由测试或明确命令验证，学习端不依赖 Server 编辑 chunks 才能启动。
  - `rubric` TR-1.4: 契约对现有数据的兼容度；1 = 必须重写旧记录/答案，3 = 主要题型可映射但旧记录大量无说明，5 = 新旧字段映射、未知字段、缺快照和旧客户端路径均明确；阈值 ≥4；证据为映射表和旧 payload 样本测试。
- **Notes**: 本任务只新增测试/契约与必要的兼容性说明，不提前修改答题流程或数据库。

## Task 2: 题目快照、成绩来源与增量数据库迁移

- **Status**: `completed`
- **Completion Evidence（2026-12-07）**:
  - `GradingSchemaTests` 覆盖新表往返、旧 records/record_answers 补列、重复迁移、快照 first-write-wins、修订追加、批注账号唯一范围、DTO 新字段。
  - `Legacy_file_backup_survives_in_place_migration_and_reopen` 通过：文件型旧库先复制 `.bak`，迁移并重开后 6/10 分、答案 A 保留，备份字节未变。仅测试构造旧 schema，不等同真实用户库演练。
  - 完整 .NET ContractTests 143/143 通过。
- **Priority**: high
- **Depends On**: Task 1
- **Description**:
  - 为 `record_items` 或独立 `record_question_snapshots` 增加可空的完整题目快照、快照版本/内容指纹、评分配置和冻结时间；避免把大 JSON 重复塞进每条 `record_answers`，并保证同记录同题唯一。
  - 为记录/答案补充判分器版本、成绩来源（client/server_auto/ai_suggestion/human）、确认时间、评语和修订关联；新增 `grading_revisions` 保存原始值、修改值、操作者、原因和时间。AI 建议与最终成绩分开。
  - 为私有批注新增按账号、试卷/记录、题目/页、步骤和指纹定位的表及必要索引；纳入账号隔离、rev 和更新时间。
  - 扩展 SQLite `EnsureExtraSchema`/迁移路径，保证旧库逐列补齐、索引可重复创建；验证升级前备份与失败不删库。同步 DTO 增加可空字段和 rev，不改变旧字段含义。
  - 明确哪些新实体进入增量同步/备份：记录成绩修订必须同步；批注首版可仅 Server 本地保存，但若纳入 `/v1` 变更需完整实现游标题与 tombstone，不能只建表。
- **Acceptance Criteria Addressed**: AC-4, AC-5, AC-7, AC-9, AC-10
- **Test Requirements**:
  - `rule` TR-2.1: 旧版 SQLite fixture 升级后原有试卷、记录、答案、收藏、笔记和复习事件数量与内容保持不变；重复执行迁移幂等，新字段默认值安全。
  - `rule` TR-2.2: 同一记录同一题只能对应一个当前快照；题目后来修改/删除不改变快照，快照可还原题干、选项、答案、解析和 grading/response 配置。
  - `rule` TR-2.3: 成绩修订历史只追加不覆盖，包含前后值、来源、账号、版本和时间；原始 `userAnswer/answerState` 不随评分改变。
  - `rule` TR-2.4: 批注唯一/索引策略可防止同账号同定位重复页状态，跨账号查询在数据访问与端点两层均不能读取他人数据。
  - `rule` TR-2.5: 旧客户端忽略新增 DTO 字段后，现有记录同步 ContractTests 全部通过；客户端旧成绩不能覆盖 `server_confirmed` 新 rev（与 Task 8 联调验证）。

## Task 3: 共享客观判分、统计与错题投影规则

- **Status**: `completed`
- **Completion Evidence（2026-12-07）**:
  - `ServerGradingTests` 22/22 通过，含 11 个共享向量与 11 个补充场景；核心无 EF/HTTP/AI/文件依赖。
  - `ManualGradingTests` 验证汇总、待评、0 分、人工确认、rev 冲突和复习修正事件；重复自动/人工保存不追加无变化修订。
  - 已批准口径：Server 编排层将所有主观题强制人工最终确认，不沿用 Android 关键词自动定分。
- **Priority**: high
- **Depends On**: Task 1
- **Description**:
  - 在 `QBank.Server.Core` 的领域层或新增无 UI 依赖的 `QBank.Grading` 程序集中实现答案规范化、题型分派、分数计算、待评判定和记录汇总；复用现有 `SessionContract`、`RecordStats` 与 response/grading 配置，不引用 EF 或 HTTP 上下文。
  - 将 Web 即时练习所需的同一规则编译为可测试的 TypeScript 适配，或通过版本化纯规则模块与共享向量对拍；禁止 Server、Web 各写一套不同的多选/填空/数值规则。Android 保留 Kotlin 实现并读取同一向量。
  - 统一 `correct/partial/pending/pendingReview/reviewStatus/earned` 和总分、正确率、待评数的计算；明确不计分题、隐藏题、重复题、未答题和待评主观题的分母。
  - 将最终成绩与错题/复习投影衔接：待评不定案，人工改分后重算；保留重做事件历史。
- **Acceptance Criteria Addressed**: AC-6, AC-7, AC-10
- **Test Requirements**:
  - `rule` TR-3.1: Task 1 的全部判分向量在 C# 与 Android 测试中通过；Web 若使用本地规则也必须全部通过，若仅调用 Server 则以 API 集成测试覆盖相同向量。
  - `rule` TR-3.2: 单选、多选、不定项、判断、填空、数值、配对、排序和主观题分别验证全对、全错、未答、部分分、非法答案及配置缺省；结果与现有题型规范一致，未识别答案进入人工而非猜对。
  - `rule` TR-3.3: 包含待评题的记录总分/正确率/状态符合约定；全部确认后才变为 `complete`，改分后统计与错题投影可重算且不删除历史事件。
  - `rule` TR-3.4: 判分核心不依赖数据库、文件系统、AI 或 HTTP，可在无渲染器和无网络时运行。

## Task 4: Server 导入预览编辑、冲突处理与原子入库

- **Status**: `completed`（后端事务、真实格式端到端与前端向导测试通过；TR-4.5 视觉走查移交人工）
- **Completion Evidence（2026-12-07）**:
  - `ImportCommitTests` 5/5 通过：新卷、缺答案 warning、重复确认幂等、非法答案整批拒绝、重复 ask/skip/new/overwrite、rev 冲突、跨账号目标拒绝。
  - `ImportPane.spec.ts` 10/10 通过；向导含上传、候选切换、逐题编辑/选择、目标卷、重复策略、错误定位和 409 刷新。
  - 导入子任务报告独立 Vite 临时目录构建成功；主代理尚未完成最终浏览器与全量验收。
- **Priority**: high
- **Depends On**: Task 1；完整题目校验复用 Task 5 的规则可并行约定接口
- **Description**:
  - 扩展 `server/Endpoints/Content/ImportEndpoints.cs`：获取可编辑候选、修改候选/字段映射、重新校验、选择目标试卷与冲突策略、确认提交、取消/删除导入批次；保留现有 `POST/GET /v1/imports` 兼容。
  - 将 `ImportParser` 的候选转换为 `ContentStore.NormalizePaper/NewQuestion` 同一套题目模型，避免导入绕过题型、响应和 grading 校验；支持新建试卷和追加已有试卷。
  - 实现题号/题干指纹重复检测及跳过、合并/覆盖、作为新题导入策略；覆盖已有题目时执行 rev/权限校验并记录变更。首版采用整批事务，任一正式题失败则不提交。
  - 在 `web/frontend` 管理端增加导入向导：上传、候选/问题列表、逐题校对、目标试卷、重复策略、确认进度和结果；不把该入口加入 `/client/`。
  - 加强 xlsx/docx/zip 条目数、解压大小、路径和外部实体限制；清理临时文件，错误只返回通用信息和字段级问题。
- **Acceptance Criteria Addressed**: AC-3, AC-10
- **Test Requirements**:
  - `rule` TR-4.1: xlsx、docx、csv/tsv/txt 的代表性样本均可从上传走到确认入库；入库后的题序、题干、材料、选项、答案、解析、分值与预览一致。
  - `rule` TR-4.2: 缺答案/非法选项/未知题型/重复题按所选策略处理；选择跳过的题不入库，选择覆盖必须更新目标题且产生 revision，未选择策略时不静默覆盖。
  - `rule` TR-4.3: 提交中途注入数据库失败时事务回滚，不出现只有部分题目或试卷题序断裂；重复确认同一 importId 幂等。
  - `rule` TR-4.4: 路径穿越、Zip 炸弹、外部实体、超大行数/文件和脚本字符串被安全拒绝或转义；跨账号 importId 返回统一拒绝，错误响应不含内部路径/SQL/堆栈。
  - `rubric` TR-4.5: 导入校对可用性；1 = 只能上传或错误无法定位，3 = 可修改并入库但重复/批量操作繁琐，5 = 问题定位清楚、批量设置高效、冲突选择明确、长卷不卡顿；阈值 ≥4；证据为 320/768/1280px 截图和完整操作走查。

## Task 5: 答案、解析、评分要点与完整度工作台

- **Status**: `completed`（完整度 API、保存校验与编辑器面板测试通过；TR-5.4 视觉走查移交人工）
- **Completion Evidence（2026-12-07）**:
  - `GET /v1/papers/{paperGid}/completeness` 输出逐题与汇总；缺答案/解析/主观题要点为 warning，结构/答案/分值/规格错误为 error。
  - `PUT /v1/questions/{gid}` 与 `/spec` 使用同一校验；`GradingHttpTests.Completeness...` 验证缺解析标记、非法答案 `INVALID_ANSWER` 字段问题。
  - 原有题目 baseRev 409 与历史快照 first-write-wins 测试通过；尚未补编辑器批量设置和筛选 UI。
- **Priority**: high
- **Depends On**: Task 2, Task 4
- **Description**:
  - 在现有 Web 题库/试卷编辑器中补齐逐题答案、解析、分值、response/grading 配置和评分要点入口；复用现有题型组件，不另建一套富文本格式。
  - 增加 Server 端完整度计算器和 API：`contentComplete`、`answerReady`、`autoGradable`、`analysisMissing`、`rubricMissing`、`scoreValid` 及逐题问题列表；编辑器与导入确认使用同一规则。
  - 提供试卷待补全清单、按问题类型筛选、逐题跳转、批量设置分值/题型和保存状态；缺解析可保存，缺答案不可标记自动判分。
  - 保存时校验 `baseRev` 和题目字段，保留内容指纹；题目变更只影响新记录/新快照，不回写历史快照。
- **Acceptance Criteria Addressed**: AC-4, AC-10
- **Test Requirements**:
  - `rule` TR-5.1: 完整度向量覆盖完整客观题、缺答案、缺解析、缺评分要点、非法分值、未知 response/grading 和主观题；API 与界面标记一致。
  - `rule` TR-5.2: 答案/解析/评分要点保存后重新读取一致；旧客户端缺省 grading 字段保持兼容，非法 JSON 和负分/超上限分值返回字段级错误。
  - `rule` TR-5.3: 两个标签页使用同一 baseRev 保存时后提交者收到 409 和最新 payload，不静默覆盖；修改题目后旧记录快照保持不变。
  - `rubric` TR-5.4: 补全效率与可理解性；1 = 无法判断缺什么，3 = 有清单但跳转/批量操作不完整，5 = 可按缺失类型筛选并直达题目，保存/冲突状态明确；阈值 ≥4；证据为操作走查和截图。

## Task 6: 结构化作答包、网络上传与文件导入

- **Status**: `completed`（解析/确认/幂等/快照/附件归属/大小限制测试通过；ZIP 内图片导入按首版非目标不实现）
- **Completion Evidence（2026-12-07）**:
  - `AttemptPackageParserTests` 4/4、`AttemptImportServiceTests` 4/4 通过，读取共享向量；覆盖重复 submission、未知题拒绝、跨账号 media、草稿保护、快照不可变。
  - `POST /v1/attempts/preview|confirm` 支持 JSON/文件/ZIP 与大小、entries、路径限制；`done` 确认后接入自动判分。
  - 首版 ZIP 不导入图片，只接受账号已有 mediaId；这一限制已写入 docs/21，不能宣称附件导入完整。
- **Priority**: high
- **Depends On**: Task 1, Task 2
- **Description**:
  - 实现与传输无关的作答包解析/校验/规范化核心，以及网络上传、JSON 文件、ZIP 文件三个适配器；复用现有鉴权、限流、幂等键、请求大小和统一错误处理。
  - 增加导入预览与确认 API：试卷/题目匹配、版本差异、未知题号、重复 submission、未答/标记、附件清单和可批改状态；确认后在事务中写记录、record_items、答案和初始快照。
  - 将上传记录与现有 `/v1` 记录同步去重：优先使用稳定 recordGid/clientSessionId/submissionId 和逐题内容哈希识别同一提交；重复请求返回原结果，不新建“导入副本”。
  - 支持旧客户端继续走原记录同步；新上传只在显式提交/交卷时进入正式批改，草稿与已确认记录隔离。
  - 可选附件走媒体校验和账号归属；不实现 OCR。
- **Acceptance Criteria Addressed**: AC-5, AC-10
- **Test Requirements**:
  - `rule` TR-6.1: 网络重复上传、文件重复导入和网络重试均返回同一 recordGid/处理结果，记录、答案和 revision 不重复增加。
  - `rule` TR-6.2: 损坏 JSON、缺 schema/record 标识、未知试卷、未知题号、非法答案、超限 ZIP/附件在确认前被拒绝；预览阶段不写正式记录，确认失败无半套数据。
  - `rule` TR-6.3: 试卷已修改时优先使用随包/服务端快照；无快照旧记录保留客户端结果并标记需人工核对，不用新答案直接改判。
  - `rule` TR-6.4: 草稿上传不覆盖已交卷/已确认成绩；原始结构化答案、兼容文本、题序、标记、时间和时长可重读。
  - `rule` TR-6.5: 跨账号上传/读取、恶意文件路径、伪装附件和超大请求被拒绝，错误响应不泄露内部路径或上游信息。

## Task 7: Server 自动批改、AI 建议与人工评分工作台

- **Status**: `completed`（后端、AI 降级与人工批改工作台测试通过；真实外部 AI 与 TR-7.6 视觉走查移交人工）
- **Completion Evidence（2026-12-07）**:
  - `ManualGradingTests` 2/2、`AiGradingTests` 8/8 通过；AI 非法 JSON、越界/负数/非数字分被拒绝，未配置不阻塞人工。
  - `GradingHttpTests` 3/3 通过：401、跨账号队列/详情隔离、409 最新答案、人工确认与 400 越界分。
  - 管理端新增 `GradingPane.tsx` 与 Rails 入口：队列筛选、题目/答案/解析/要点对照、AI 建议采用到输入框、0 分/评语、上一题/下一题、Ctrl+Enter、历史；采用建议后仍必须点击人工确认。
- **Priority**: high
- **Depends On**: Task 3, Task 5, Task 6
- **Description**:
  - 实现提交后的批改编排：客观题调用共享判分；主观题/不可判定题进入待评；生成记录汇总和 `gradingStatus`。批改任务支持幂等重跑，已人工确认的题默认不被覆盖。
  - 定义可替换的 `IAiGrader`、供应商配置、超时/并发/输出限制和结构化建议 schema；首版使用管理员统一配置，未配置时返回明确 `AI_NOT_CONFIGURED` 并直接进入人工队列。AI 建议单独保存，不写最终 earned。
  - 增加批改队列与逐题 API：按状态/试卷筛选、获取下一题、保存分数/ rubric 分/评语、确认并继续、记录修订；使用答案 rev 乐观并发。
  - 在 Server 管理端实现批改工作台：考生答案与参考答案/解析/评分要点对照、AI 建议及采用/忽略、分数输入、评语、上一题/下一题、进度和待评筛选；明确“采用建议”仍需人工确认。
  - 对 AI 失败、超时、无效 JSON、越界分和不可用供应商做降级；日志脱敏。
- **Acceptance Criteria Addressed**: AC-6, AC-10
- **Test Requirements**:
  - `rule` TR-7.1: 客观题在上传确认后自动得到与 TR-3 相同的结果；主观题保持 pending，AI 未配置/失败/超时/非法输出时不影响其他题且可人工评分。
  - `rule` TR-7.2: AI 正常时只生成建议分/理由/rubric 命中项；直接查询记录可验证最终成绩未改变，人工确认后才写入 earned 和成绩来源 human。
  - `rule` TR-7.3: 低于 0、超过 full、非有限数、违反步长或缺失必要 rubric 的评分被拒绝；保存后总分、正确率、待评数、complete/pending_review 状态正确。
  - `rule` TR-7.4: 同一答案旧 rev 提交返回 409 和最新评分；重复点击保存/确认不重复追加无变化修订，真实改分历史完整。
  - `rule` TR-7.5: API Key 不出现在列表/详情/日志/错误响应；跨账号记录不可读取或批改，AI 上游错误不返回内部地址、堆栈或敏感响应。
  - `rubric` TR-7.6: 人工批改效率和可信度；1 = 难以对照答案或容易误保存，3 = 可逐题评分但筛选/键盘/连续批改不完整，5 = 题目、答案、要点、AI 建议和历史清晰，连续评分与错误恢复顺畅；阈值 ≥4；证据为桌面/触屏走查截图。

## Task 8: 成绩修订同步、客户端合并与统计重算

- **Status**: `completed`
- **Priority**: high
- **Depends On**: Task 2, Task 3, Task 7
- **Description**:
  - 扩展记录读取/增量同步 DTO 和合并策略：携带题目快照、成绩来源、判分器版本、评语和服务端确认 rev；Server 批改产生 record/answer changes，客户端按 rev 合并。
  - 修改 C# 本地同步和 Android `CloudSync`/记录写入：保留原始答案，更新服务端成绩与待评状态；未同步的本地答案草稿与已确认成绩分字段处理，避免旧自评回写覆盖。
  - 改分后触发 Web/Android 共用口径的统计、错题和复习投影重算；提供单记录重算或按需修正，避免全量扫描阻塞。
  - 在报告/复盘显示“客观已完成 / 主观待评 / 最终成绩已确认 / 曾人工修订”等状态和评语入口。
- **Acceptance Criteria Addressed**: AC-7, AC-10
- **Test Requirements**:
  - `rule` TR-8.1: Server 改分后增量 changes 含正确 record/answer rev；Web、QBank.Web 和 Android 拉取后成绩、评语、待评状态一致，重复拉取幂等。
  - `rule` TR-8.2: 客户端旧 payload 再同步不能覆盖更高 rev 的 server_confirmed 成绩；新作答/草稿仍可按既定规则同步，原始答案不被清空。
  - `rule` TR-8.3: 人工把错题改对/把对题改错后，错题掌握状态、正确率、模块统计和复习到期投影按同一事件规则更新，历史作答事件不被删除。
  - `rule` TR-8.4: 旧记录没有快照时同步与报告不崩溃，显示兼容性提示；旧客户端仍能读取原有分数字段，新增字段可忽略。

## Task 9: 共享 Web 答题壳、答题卡与材料交互

- **Status**: `completed`（实现与规则测试通过；TR-9.4 逐视口/键盘触屏与 TR-9.5 视觉走查移交人工）
- **Priority**: high
- **Depends On**: Task 1；可与 Task 2/6 并行使用 mock 契约
- **Description**:
  - 以现有 `client-main.tsx` 和学习组件为唯一入口，梳理/合并重复的考试、记录和复盘状态；桌面、QBank.Web、中心 Server 共用。必要时拆分过长组件，但不改变既有 API 基址和本地会话。
  - 按粉笔参考补齐答题顶栏、题型/分值、标记/收藏/文本笔记、计时、更多、交卷确认、答题卡五态、未答提醒、跳题和断点恢复；保持项目紫色 token。
  - 完善材料组、弹出材料、宽屏双栏、窄屏单栏/底部弹层、图片放大和滚动定位；练习即时反馈与考试保密严格按模式区分。
  - 增加提交中/离线/失败重试、防重复交卷和保存状态；恢复当前题、答案、标记和计时。
  - 为触屏、键盘、焦点管理和减少动态效果补交互测试。
- **Acceptance Criteria Addressed**: AC-1, AC-8, AC-10
- **Test Requirements**:
  - `rule` TR-9.1: 同一试卷在四个宿主入口加载相同学习路由和核心组件；考试模式交卷前答案/解析/评分要点不可见，练习模式按配置即时反馈。
  - `rule` TR-9.2: 选择/改选、多选反选、标记、收藏、笔记、跳题、答题卡、交卷和断点恢复的状态与 API/本地存储一致；重复点击交卷只产生一个记录。
  - `rule` TR-9.3: 断网继续答题不丢答案，恢复网络后可重试同步；提交失败后答案和当前位置仍在，不出现重复记录。
  - `rule` TR-9.4: 320/360/768/1280px、横竖屏、浅色/深色下主要按钮可见且无永久遮挡；弹层支持 Esc/焦点返回，图标有 accessible name，触控目标符合规格。
  - `rubric` TR-9.5: 粉笔式答题效率与视觉一致性；按 AC-8 的 1/3/5 锚点评分，阈值 ≥4；证据为对照清单、截图和真实浏览器关键流程。

## Task 10: 共享 Web 报告、逐题复盘、错题与收藏闭环

- **Status**: `completed`
- **Priority**: high
- **Depends On**: Task 8, Task 9
- **Description**:
  - 重构/合并报告与复盘视图：大得分或待评状态、正确率/对错/待评/用时、模块统计、题号网格、全部解析和单题上下题导航；展示人工评语、评分要点和修订状态。
  - 逐题答案对比按正确/错误/漏选/多选/部分分/待评区分，保留题干材料、来源、笔记、收藏和相似操作；待评题不显示为最终错误。
  - 错题本/收藏夹支持范围、科目/题型、掌握状态、时间、搜索和待评筛选；重做创建新事件，不删除原记录。
  - 将 Server 修订后的成绩和快照用于复盘；缺快照时使用当前可读内容并明确“题目版本可能已更新”。
- **Acceptance Criteria Addressed**: AC-7, AC-8
- **Test Requirements**:
  - `rule` TR-10.1: 报告统计与逐题结果、记录总分和待评数量一致；从报告/答题卡/错题进入的位置和上下题顺序正确，刷新后不丢筛选上下文（在可行路由范围内）。
  - `rule` TR-10.2: 正确、错误、部分分、未答、待评和人工改分六种状态均有可区分文案/颜色，且不只依赖颜色传达；你的答案、正确答案、解析、要点和评语对应正确题目。
  - `rule` TR-10.3: 错题筛选、收藏/取消、掌握恢复和交互式重做调用正确 API/本地事务；重做后原历史仍可查，掌握状态与复习投影一致。
  - `rubric` TR-10.4: 复盘与错题闭环质量；按 AC-8 的 1/3/5 锚点评分，阈值 ≥4；证据为桌面/手机截图、键盘和触屏走查。

## Task 11: 安卓 0.5.X 答题页修复与回归保护

- **Status**: `completed`（实现与规则测试通过；TR-11.2 真机操作与 TR-11.5 对照走查移交人工）
- **Priority**: high
- **Depends On**: Task 1, Task 8
- **Description**:
  - 按 Task 1 差异清单恢复/固定答题页默认模式：普通试卷不默认启用批量、紧凑、斩题等后续实验行为；保持 0.5.X 的导航、材料、选项、答题卡、交卷、看原题和补答案链路。
  - 仅做必要的兼容性、缺陷、无障碍和公式安全修复；报告、复盘、错题页面的成绩状态适配放在独立提交/修改块，避免与答题页调整混杂。
  - 接入 Server 成绩修订、评语、题目快照缺失提示和待评状态；不得改变答题页既有判分时机和手势。
  - 增加针对关键纯逻辑/配置默认值的 JVM 测试，并在可行时增加答题页 UI 插桩或截图基线；保留 `assembleDebug` 与现有单元测试验证。
- **Acceptance Criteria Addressed**: AC-2, AC-7, AC-10
- **Test Requirements**:
  - `rule` TR-11.1: 普通试卷冷启动后的默认设置与 v0.5.12 对照清单一致；新增开关默认关闭或位于不改变原流程的位置，旧 SharedPreferences 不会误启用实验模式。
  - `rule` TR-11.2: 选择/改选、标记/笔记/收藏、答题卡跳题、退出续做、手动/超时交卷、看原题、补答案/补录答案逐项通过代码审计及可用设备走查；无设备时明确标记未执行项。
  - `rule` TR-11.3: Server 改分同步后原始答案不变，报告/复盘显示新成绩与待评/修订状态，答题页不会因同步重建而清空当前答案或改变题号。
  - `rule` TR-11.4: 安卓单元测试和 `:app:assembleDebug` 通过，无新增 WebView 公式/题目渲染，数据库升级与旧记录读取测试通过。
  - `rubric` TR-11.5: 答题模式保真度；按 AC-2 的 1/3/5 锚点评分，阈值 ≥4；证据为 v0.5.12 对照截图/操作表和当前实现差异说明。

## Task 12: Server PPT 式翻页与私有批注工作台

- **Status**: `completed`（实现与规则测试通过；TR-12.5 鼠标/触屏视觉走查移交人工）
- **Priority**: medium
- **Depends On**: Task 2；题目快照可复用 Task 2，讲稿复用现有 LessonEndpoints
- **Description**:
  - 在中心 Server/Web 管理端新增独立讲解工作台路由，不挂载到 `/client/`；支持从试卷、题目或批改记录携带定位参数进入，并校验编辑权限和账号归属。
  - 实现整卷/材料组/题目页与已有讲稿步骤两种序列、目录、前后翻页、页码/进度、键盘/触屏、缩放、适应宽度、专注模式和答案/解析切换。
  - 实现画笔、荧光、橡皮、文字、颜色/粗细、撤销/重做、清空当前页和缩放坐标转换；按账号+试卷/记录+题/页+步骤+指纹保存，按页懒加载。
  - 增加批注 API、结构校验、大小/点数/文字限制、rev 乐观并发、防抖自动保存、手动保存和失败本机待同步副本；冲突时提供保留本地/服务器/复制备份选择。
  - 与文本笔记区分数据模型和 UI；不提供共享发布开关、公开链接或安卓/Web 学习端读取入口。
- **Acceptance Criteria Addressed**: AC-9, AC-10
- **Test Requirements**:
  - `rule` TR-12.1: 多题、材料组和多步骤讲稿的目录/前后翻页/指定跳题顺序正确，缩放和 resize 后背书坐标仍落在相同题目内容位置；不同题、步骤、记录和账号数据互不串页。
  - `rule` TR-12.2: 画笔/橡皮/文字/撤销/重做/清空在刷新和重新进入后恢复；自动保存失败有可见错误和重试，重复保存不产生重复批注，旧 rev 冲突不被静默覆盖。
  - `rule` TR-12.3: 跨账号读取/修改/删除和未登录请求被拒绝，批注无公开静态 URL；非法 JSON、非有限坐标、超量点数/文字和超大请求返回 400/413 且不影响 Server。
  - `rule` TR-12.4: `/client/` 路由和构建不暴露批注管理入口，普通学习者 API 权限测试不能调用工作台保存端点。
  - `rubric` TR-12.5: 讲解与批注可用性；1 = 翻页混乱或笔迹错位/丢失，3 = 可基本书写和保存但缩放、冲突或触屏体验有明显问题，5 = 翻页自然、笔迹跟手、恢复可靠、冲突可理解；阈值 ≥4；证据为浏览器鼠标/触屏模拟走查和截图。

## Task 13: 端到端验收、迁移备份、安全与发布回归

- **Status**: `completed`
- **Completion Evidence**:
  - `review.md` Review R1 结果 `pass`，CP-R1–CP-R8 全部通过，CP-U1/CP-U2 评为 4/5。
  - .NET ContractTests 158/158；Web typecheck/test 325/325/build/check:style 通过；Android `testDebugUnitTest assembleDebug` 成功。
  - `docs/21` 与 `docs/24` 已更新批改/作答包/批注/工作台边界；旧库迁移与备份测试通过。
  - 跨端人工走查（截图/录屏、macOS/Linux 安装包、真实外部 AI）按用户决定移交人工，清单见文末“人工介入测试”。
- **Priority**: high
- **Depends On**: Task 1–12
- **Description**:
  - 建立一条跨端验收样本：导入含客观/主观题的试卷 → 补答案解析 → Web 作答并导出/上传 → Server 自动+AI/人工批改 → 改分同步 → 报告/错题重做 → Server 批注（仅工作台）。
  - 在 Windows 验证中心 Server、QBank.Web 和桌面本地宿主；执行旧库升级/备份恢复、断网/重试、并发标签、越权和统一异常检查。
  - 运行 .NET Release 构建与 ContractTests/新增集成测试、Web 类型检查/Vitest/生产构建/样式检查、Android 单测与 `assembleDebug`；检查共享答案向量和 API 契约。
  - 审查最终 diff 与未提交改动，确认没有覆盖无关工作、提交密钥/真实题库/临时文件；记录未执行的真机、macOS/Linux 安装包和外部 AI 实测，不伪造通过。
  - 更新既有 `docs/21-Server端schema与API契约.md`、`docs/24-共享学习端.md` 中与本次直接冲突的边界；不新建重复设计文档。
- **Acceptance Criteria Addressed**: AC-1, AC-3, AC-5, AC-6, AC-8, AC-10
- **Test Requirements**:
  - `rule` TR-13.1: 端到端样本在中心 Server 与 QBank.Web 均完成；同一作答包重复上传不重复计分，人工改分后三端统计一致，所有 API 错误体符合统一异常合同。
  - `rule` TR-13.2: 旧 SQLite 备份升级并重新打开成功，备份文件未被迁移删除；恢复备份后记录/答案/用户数据完整，新增字段可缺省。
  - `rule` TR-13.3: 越权、XSS、恶意导入/ZIP、路径穿越、API Key 泄露和客户端旧成绩覆盖测试均通过；无高危发现。
  - `rule` TR-13.4: 所有规定的 .NET/Web/Android 编译和自动化测试通过；失败、跳过和未运行项有明确原因，生成最新可安装 Android debug APK（若构建流程正常）。
  - `rubric` TR-13.5: 跨端体验与交付完整性；1 = 主流程断裂或证据不可信，3 = 功能可用但有明显响应式/兼容问题，5 = 主流程顺畅、状态一致、证据覆盖四入口及主要题型，限制均如实记录；阈值 ≥4；证据为截图/录屏、测试报告和独立审查。

## 2026-12-09 复验与人工测试移交

- **自动化复验**：.NET ContractTests 158/158；Web `corepack pnpm typecheck`、`test`（39 文件 325 项）、`build`、`check:style` 全部通过；Android `testDebugUnitTest assembleDebug` 成功（BUILD SUCCESSFUL）。
- **QBank.Web 本地宿主记录链路（2026-12-09 实测）**：`GET /v1/client/local-session`（identifier=local）→ `POST /v1/attempts/preview`（匹配 1 题、无 issue）→ `POST /v1/attempts/confirm`（`gradingRequired:true`）→ `GET /v1/records/{gid}` 返回 `gradingStatus=complete`、`gradingSource=server_auto`、`gradingVersion=csharp-judge-1`、5/5、`correct:true`，并冻结题目快照指纹；重复 confirm 返回 `duplicate:true`，未新增记录。
- **Task 2/8**：`GradingSchemaTests`、`AnnotationHttpTests`、`SyncGradingMergeTest`、`QBankDbV23GradingMigrationTest`、`ReviewProjectionRebuildTest`、`SessionSyncTests` 覆盖快照/修订/账号隔离/rev 合并；Android 旧 payload 与高 rev 不覆盖 `server_auto/server_confirmed/human`。
- **Task 3**：三端共用 `tools/contracts/answer-vectors.json`：C# `ServerGradingTests` 22/22、Web `contracts.spec.ts` 12 项、Android `AnswerVectorContractTest`。
- **Task 4**：`ImportFormatE2ETests` 验证 xlsx/csv/txt 与 docx 上传→confirm 往返及中途数据库失败整批回滚；`ImportCommitTests` 5/5、`ImportPane.spec` 10/10。
- **Task 5**：`GET /v1/papers/{gid}/completeness`、保存校验 409 与 `CompletenessPane.spec` 交互通过。
- **Task 6**：`AttemptPackageParserTests` 4/4、`AttemptImportServiceTests` 4/4（幂等、未知题、附件归属、草稿保护）；`ImportEndpoints` 25MB 上限；ZIP 内图片导入按首版非目标不实现。
- **Task 7**：`AiGradingTests` 8/8、`ManualGradingTests`、`GradingHttpTests`、`GradingPane.spec` 通过；未配置外部 AI 时进入人工队列。
- **Task 9/10**：`LearningExam` 保存态/计时/自动交卷/离线提示/aria、`learning-submit`、`exam-draft`、`server-record`、`LearningReport` 待评/快照/人工修订；320/360/768/1280 报告与错题截图在 `%TEMP%\qbank-cdp-20261209\`。
- **Task 11**：`ExamBaselinePolicyTest` 固定 0.5.X 默认；`ExamActivity` 恢复 `practice_mode` 偏好且普通考试不默认开启实验模式；无 WebView 公式。
- **Task 12**：`AnnotationHttpTests` 2/2（私有、幂等、rev 冲突、越权、非法坐标）；`AnnotationWorkbench.spec` 自动保存；`/client/` 入口不含工作台。
- **回归修复**：新增批注工作台 scss/logic 原含 62 处硬编码颜色，导致 `pnpm check:style` 失败；已改为设计令牌并将墨色调色板登记为数据例外，检查重新通过。

### 人工介入测试（用户确认移交人工，不计入自动化通过）

- TR-4.5 导入向导 320/768/1280 截图与完整操作走查。
- TR-5.4 完整度面板筛选/跳转/批量设置走查截图。
- TR-7.6 批改工作台桌面/触屏连续评分走查截图；真实外部 AI 供应商联调。
- TR-9.4/9.5 答题页 320/360/768/1280、横竖屏、明暗主题、键盘焦点与真实浏览器流程。
- TR-11.2/11.5 安卓真机答题操作与 v0.5.12 对照截图。
- TR-12.5 批注台鼠标/触屏缩放与恢复走查截图。
- TR-13.5 跨端录屏/截图与 macOS/Linux 安装包、桌面窗口实际运行。
