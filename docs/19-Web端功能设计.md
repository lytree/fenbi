# 19 Web 端功能设计

中心服务端托管的 Web 编辑器（`tools/webeditor`，`/web/`）与配套 MCP（`tools/qbank-mcp`，现由服务端 `POST /mcp` 提供）的功能设计。
本文只描述设计，不含实现；落地顺序见 [分期与验收](#7-分期与验收)。

> **实现状态（2026-12-05）**：S1 结构化作答 / 评分规格编辑器、S2 卷配置抽屉 + 讲解播放预览 + optionKey 下拉、S3 手机侧 `/api/search` `/api/dedupe` 与 Web 本组/全库检索、S4 导入预览工作台（九类异常可见 / 可就地修 / 可跳过 + 整批撤销）、S5 Web 在线练习（作答 / 交卷 / 报告）+ 单题讲解播放器 + 记录错题重练均已落地；Web 与 MCP 测试已接入 CI。
>
> **架构更新（2026-12）**：编辑入口已迁到中心服务端 `/web/`，手机侧 `/api` 与确认队列随局域网编辑器下线。现行实现默认走服务器模式（`server-api.ts` / `server-edit.ts`），`api.ts` 的局域网分支仅用于本地直连调试；文中「手机确认」相关设计仅在该调试分支有效。
>
> **背诵恢复（2026-12-06）**：Web 端服务器模式恢复背诵工作区（词库 / 政治 / 常识 / 思维导图）。内置资产随服务端发布，用户编辑后的整份覆盖存 `recite_docs`，接口为 `/v1/recite/*`、`/v1/library*`、`/v1/mindmap*`、`/v1/word*`；Android 端同步恢复「背诵」Tab。

关联文档：[12 局域网编辑器](12-局域网编辑器.md)、[13 MCP 接入](13-MCP接入.md)、[14 材料多题编辑模式](14-材料多题编辑模式.md)、[17 Markdown 解析与两端一致性评估](17-markdown解析与两端一致性评估.md)。

## 0 现状基线

已有能力：

- 组 / 卷树（`components/Sidebar.tsx`）、卷头与卷型下拉（`components/SheetBar.tsx`）
- 卷内搜索与题型 / 难度筛选、题库概览（题量 / 难度分布 / 缺项，点选即筛）（`App.tsx`）
- 题目卡、材料多题编辑、分组板（`components/QuestionCard.tsx`、`MaterialList.tsx`、`GroupBoard.tsx`）
- 校验汇总与跳转（`components/IssuePane.tsx`）
- 粘贴 / Excel 导入（`importx.ts`、`paste.ts`）
- 资源与图片（`components/ResourcePane.tsx`）、版本存档（`components/VersionPane.tsx`）
- 记录只读（`components/RecordsPane.tsx`）、整页只读视图（`components/FullView.tsx`）
- 讲解脚本编辑（`components/LessonEditor.tsx`、`lesson.ts`、`lesson-draft.ts`）
- 写操作一律「网页申请 + 手机确认」（`api.ts` 的 `needConfirm`、`LanEditorConfirm`）

已确认的短板：

- 卷型只有下拉，卷级 `configJson` 无编辑入口
- `responseSpec` / `gradingSpec` 只是原始 JSON 文本框（`QuestionCard.tsx` 高级字段）
- 搜索仅限当前卷，且在前端整卷过滤
- 讲解脚本无播放预览，`optionKey` 为自由文本
- 校验三处各自实现：webeditor `localIssues`、MCP zod、Android `LessonScripts` + `DisciplineSpecValidator`
- `tools/webeditor`、`tools/qbank-mcp` 的测试未进 CI

## 1 目标与非目标

**目标**：把 Web 端从「题目文本编辑器」升级为结构化题库工作台，覆盖卷型与卷级配置、结构化作答 / 评分规格、讲解脚本编排与预览、全库检索与查重、导入预览与异常修复，并让校验规则三端同源。

**非目标**：

- 不在 Web 端改分、自评或覆盖既有记录；不展示个人书签 / 播放进度 / 笔迹
- Web 在线练习只产生新记录（与 Android 走同一条 `/v1/sync/push` 上行），不回写题库内容
- 不做 AI 自动批改与讲稿生成，保持人工讲解定位
- 不把导入权威搬到浏览器，App 仍是导入与写库的唯一权威
- 不引入在线依赖，保持零依赖与离线可用
- 不做游戏化、排行榜等激励机制

## 2 设计原则

1. **单一 schema 源**：题型、卷型、`ResponseSpec`、`GradingSpec`、`LessonScript` 的枚举与校验只定义一次，Web 与 MCP 复用同一份 zod，Android 用同名字段与同口径单测对齐。
2. **写权限不升级**：新增写能力一律「申请 → 手机确认」；既有直写例外仅 `/api/note`。
3. **私有状态不跨端**：书签、播放进度、笔迹、`scriptMode` 不出现在任何 Web / MCP 读写接口。
4. **答案可见性不因 Web 放宽**：Web 可编辑答案与讲稿（题库内容），但不能触发任何记录级揭示或评分。
5. **大卷不卡**：超过阈值的检索与过滤下沉到手机侧接口，前端不再整卷扫描。

## 3 功能设计

### 3.1 卷型与卷级配置面板（新增）

- **入口**：卷头卷型下拉旁增加「卷配置」按钮，打开抽屉。
- **内容**：`profile`（GENERAL / XINGCE / SHENLUN / CHINESE / MATH / ENGLISH / CUSTOM）；`configJson` 以结构化表单呈现（材料布局、字数口径、是否允许手写、计算器 / 草稿开关、默认时长与总分建议），保留「高级：原始 JSON」折叠区，二者双向同步。
- **校验**：卷型枚举与配置键白名单同源；未知键只警告不丢弃，沿用 `store.ts` 序列化时「保留未知字段」的策略。
- **边界**：改卷型不批量改 `subject`；不改题目、不动作答记录。

### 3.2 结构化作答 / 评分规格编辑器（新增，替换裸 JSON 框）

按题型给出专用表单，替代当前「高级字段手填 JSON」：

| 题型 / 规格 | 表单内容 |
|---|---|
| `FILL` 多空 | `expectedCount`、`blankIds`、每空可接受答案（`|` 分隔）、大小写 / 标点开关；答案区按空分行编辑，实时提示空数是否一致 |
| 数值填空 | `kind=number`、`toleranceAbs` / `toleranceRel` / `toleranceMode`、`unit`、`unitRequired`、`unitAliases` |
| 主观 / 长文 | `taskKind`、`minChars` / `maxChars` / `recommendedChars`、`charCount` 口径、`inputModes`（含 handwriting，并标注「App 端暂未开放手写作答」） |
| `MATCH` / `ORDER` | 左项 / 右项 / 片段的 `id + text` 列表编辑器；答案区改为点选映射 / 拖序生成 id 序列，不再要求手写 JSON（对齐 `StructuredAnswerView` 的点按模型） |
| 评分规格 | `mode`（auto / per_blank / manual / rubric）、`rubric` 维度（id / text / maxScore）、`keywordHintsOnly`，并明确「关键词只作提示，不等于最终分」 |

- **校验**：实时 + 提交前双校验；错误分级（error 拦发布 / warn 仅提示），并入 `IssuePane`。
- **边界**：空数与答案不一致时不静默拆分，给出「答案可解析为 N 空 / 规格声明 M 空」冲突项；旧题（空 JSON）显示「由题型懒推导」标记，不强制补齐。

### 3.3 讲解脚本工作台（扩展 LessonEditor）

- **步骤编排**：类型下拉；`optionKey` 改为从当前题目选项下拉选择（替代自由文本）；`showAnswer` / `showMaterial` / `isKeyPoint` / `hidden` 保留；支持增删改移、复制、恢复默认大纲（对齐 `LessonEditorActivity`）。
- **播放预览（新增，只读）**：右侧预览区按 Android 播放器的可见步骤顺序渲染（题干 / 材料 / 选项 / 答案 / 解析 / 重点 / 自由页 + 人工讲稿），支持「讲稿：全文 / 仅重点 / 隐藏」三档与「专注 / 原文 / 提词」三档版式，用于编辑自检；不落任何个人状态。
- **一致性护栏**：显示 `contentVersion` 与当前题目指纹是否一致；失效 `optionKey` 引用逐条列出并可一键修正；保存前执行与 Android 等价的校验（步骤数 1–100、stepId 正则、100KB / 20000 字上限、拒绝私有字段）。
- **导入 / 导出**：单题脚本 JSON 导出与导入（校验失败整份拒绝）；支持批量导出本卷全部脚本为 zip；不以 Excel 列承载完整脚本。
- **边界**：Web 不读写书签、进度、笔迹；脚本保存仍走手机确认（`KIND_SAVE_LESSON`）。

### 3.4 全库检索与查重（新增）

- 新增手机侧 `GET /api/search`（关键词、题型、卷型、模块、难度、缺答案 / 缺解析、是否禁用、分页），Web 搜索框升级为「本卷 / 全库」两档。
- 查重：同卷 / 跨卷近似题干检测（字符二元组 + 相似度阈值），以「疑似重复组」列表呈现，支持并排对比后决定禁用或保留。
- 性能：结果分页 + 服务端排序，避免千题前端扫描。

### 3.5 导入预览与异常修复（增强）

- 粘贴 / Excel 导入保留现有解析，但结果送入预览工作台：逐题表格 + 异常分类（缺题干、选择题缺选项、缺答案、答案越界、单选多答案、多选单答案、判断答案无法映射、题干残留答案标记、选项粘连、空数冲突）。
- 修复动作仅限「就地改字段 / 标记跳过 / 整批撤销」，不做自动局部重排，避免为一题毁整卷。
- 权威性：预览通过后仍走既有发布 + 手机确认；App 侧导入器保持不变。

### 3.6 记录与报告（只读 + 练习入口）

- `RecordsPane` 只读展示成绩与逐题对错，并展示「待评分 / 待补答案」计数；可从记录发起错题重练。
- 详情页提供「错题重练」：只挑已判、答错且作答过的题重新组卷；交卷后另存一条 `sourceType=wrong` 的新记录，开考时固化题集。
- 每道题提供「讲解」入口和收藏星标；收藏独立于记录 marked，答对不会自动取消。
- 人工评分、AI 建议触发仍只在 Android 评分台；Web 不新增人工改分入口，只能查看服务端已确认结果。

### 3.6.1 Web 在线练习与讲解播放器（新增）

- **入口**：编辑器卷头「练习本卷」；记录详情的「错题重练」。
- **作答**（`exam.ts`、`components/ExamOverlay.tsx`）：按卷面顺序渲染，支持单选 / 多选 / 不定项 / 判断 / 多空填空（含数值容差与单位）/ 主观题 / 配对 / 排序；答题卡跳题、用时计时、交卷前未答确认。
- **判分**：对齐 Android `engine/Judge.kt`（选择集合比对、判断宽松归一、多空按空给分、配对 / 排序按命中比例、主观题默认转人工），报告中逐题给出对错、得分、你的答案与参考答案。
- **记录**：交卷后通过 `/v1/sync/push` 写 `record` + `record_answer`，与 Android 同链路；非服务端模式只在页面出报告，不落记录。
- **讲解播放器**（`components/LessonPlayer.tsx`）：按服务端脚本的可见步骤顺序分步翻页，支持目录、重点跳转、讲稿「全文 / 仅重点 / 隐藏」与版式「专注 / 原文 / 提词」；脚本未保存时按题目内容生成默认大纲。不读写书签、进度、笔迹。

### 3.7 校验同源与契约测试（工程）

- 抽出共享 schema（复用 `tools/qbank-mcp/src/schema.ts` 与 `lesson-schema.ts`），webeditor 与 MCP 同时引用；Android 侧以同名 fixture 单测对齐（含内容指纹算法）。
- 契约测试：一份 fixture（多空 / 数值 / 配对 / 排序 / 主观 / 讲解脚本）分别跑 Web 校验、MCP 校验、Android `LessonScripts.validate` 与 `DisciplineSpecValidator`，三者结论必须一致。
- CI 增补 `tools/webeditor`（`vitest run`）与 `tools/qbank-mcp` 测试 job，纳入分支推送门禁。

### 3.8 渲染一致性（公式 / 表格 / 图表）

- Web 预览与 App 统一 KaTeX 版本与 `trust:false` 策略。
- 预览区标注与 App 可能有差异的位置（裸表格、chart、行内格式），以 [17 Markdown 解析与两端一致性评估](17-markdown解析与两端一致性评估.md) 的缺口清单作为已知差异表。

### 3.9 开考模板、浏览器草稿与复习中心（2026-12）

- **开考模板**（`src/session.ts`）：整卷考试 / 即时练习 / 背题 / 错题重练 / 收藏重练 / 到期复习 / 本次错题重练七种入口，与 Android `SessionPolicy` 同口径解析 `mode/source/settings`。
  - 考试交卷前不揭示答案与解析；练习和复习需「确认本题」后揭示；背题只读、不建记录、不写成绩与复习。
- **浏览器草稿**（`src/exam-draft.ts`）：IndexedDB 按 `clientSessionId` 保存结构化答案、标记与位置，localStorage 只存指向当前会话的指针；500ms 防抖，刷新/意外关闭后恢复。IndexedDB 不可用或配额失败时在答题页显示导出提示，不静默丢稿。
- **跨端会话**：开考即用稳定 gid（`web-<clientSessionId>`）在服务端建 `ongoing` 记录；作答按 `recordGid:questionGid` + `baseRev` 上行 `draft_answer`。同题 409 时保留本机并提示「保留本机 / 使用云端」，显式 `use_local` 才覆盖；交卷复用同一 gid。
- **复习中心**（`src/review.ts`、`components/ReviewPane.tsx`）：到期 / 薄弱 / 收藏 / 已掌握 / 不再复习五视图；固定阶梯 `[1,2,4,7,15,30]`，支持包含部分正确、单题暂停/恢复、取消收藏。事件按 `recordGid:questionGid:answerRev` 去重，删除来源记录写撤回。
- **统计**：服务端 `GET /v1/records/stats` 按模板 / 来源 / 卷种 / 模块聚合；Web 记录页只展示逐条明细，聚合数字以该接口为准。

## 4 接口契约增量

手机侧新增接口；写接口统一沿用现有 `needConfirm` + `/api/publish/status` 轮询模型，不新造确认机制。

| 接口 | 方法 | 用途 | 权限 |
|---|---|---|---|
| `/api/search` | GET | 全库检索（关键词 / 题型 / 卷型 / 模块 / 状态 / 分页） | 登录只读 |
| `/api/dedupe` | GET | 近似题干查重候选 | 登录只读 |
| `/api/paper/config` | POST | 写卷型与 `configJson` | 手机确认 |
| `/api/question/spec` | POST | 写单题 `responseSpec` / `gradingSpec` | 手机确认（或随发布走） |
| `/api/lesson/export` | GET | 批量导出本卷讲解脚本 | 登录只读 |
| `/api/schema` | GET | 下发枚举与版本，避免前端硬编码 | 登录只读 |

## 5 安全与权限

- 保持两层门（登录 + 手机确认）；新增写接口一律进确认队列，AI 仍需 `X-Lan-Key`。
- 只读分享（`FullView`）使用一次性只读 token，不可推导写接口；所有接口做 Origin / Referer 与请求体上限校验（沿用现有 413 策略）。
- 讲解脚本接口继续拒绝私有字段（书签、进度、笔迹、作答、评分、AI 建议），与 `lesson-schema.ts` 的 `LESSON_PRIVATE_FIELDS` 保持一致。

## 6 交互与适配

- 桌面浏览器为主，平板可用：可点区域不小于 48dp，抽屉与预览区在窄窗口折叠为标签页。
- 长任务（发布、批量导出、查重）显示进度与可取消入口；失败保留错误原因与重试按钮，不清空已编辑内容。
- 编辑态与预览态分离：预览只读，不产生脏数据；离开页面前对未保存修改做确认。

## 7 分期与验收

| 分期 | 范围 | 验收 |
|---|---|---|
| S1 规格可视化 | 3.2 + 3.7 校验同源 + CI 补测 | 多空 / 数值 / 配对 / 排序 / 主观五类题可全程不碰裸 JSON 完成编辑；三端校验结论一致 |
| S2 卷型与讲解预览 | 3.1 + 3.3 | 改卷型不动 `subject`；预览与 Android 播放器可见步骤顺序、讲稿三档一致；保存后 `contentVersion` 与指纹一致 |
| S3 检索与查重 | 3.4 | 千题卷搜索不整卷扫描、响应稳定；查重可并排对比 |
| S4 导入预览与记录边界 | 3.5 + 3.6 | 九类异常全部可见可修；记录只读，但可发起错题重练与收藏，不提供人工改分 |
| S5 Web 开考与练习 | 3.6.1 + 3.9 | 八类题型可作答交卷并出报告；草稿刷新可恢复；六种开考模板与复习中心可用 |

## 8 风险

- 三端 schema 收敛会触碰现有透传逻辑，需保留「未知字段不丢」的兼容策略。
- 讲解预览与 Android 渲染差异（公式 / 表格）易被误认为缺陷，需在 UI 明示。
- 全库检索下沉到手机侧会增加 SQLite 查询与索引成本，需评估大题库耗时。
- 查重阈值过松会刷屏、过紧会漏判，先只读展示，不做自动禁用。
