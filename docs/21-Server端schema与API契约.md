# 21 Server 端 schema 与 API 契约

[docs/README](README.md)「当前架构」中 Server 侧的落地细化：数据表、字段与端上模型的映射、API 请求/响应契约、错误码、幂等与冲突、分页与限流。与 [20 三端拆分与同步设计](20-三端拆分与同步设计.md) 配套阅读。

字段命名尽量沿用安卓端现有模型与 `tools/qbank-mcp` 的 zod schema，避免三端漂移。

> **实现状态（2026-12-07）**：已落地身份与内容读写、讲解脚本、同步 push/changes/status、修订历史、检索与查重、记录读取、审计、**限流（读 600/min、写 120/min、push 60/min、检索 60/min）**、备份快照；**§3 设备管理 `/v1/devices`**、**§8 导入解析与确认入库 `/v1/imports`**（csv / tsv / txt / xlsx / docx，异常码对齐 Web 预览）、**§10 作答包、Server 判分与人工确认**、**§11 AI 代理 `/v1/ai/grade`**（原有学习讲解配置 `AI:BaseUrl` / `AI:ApiKey` / `AI:Model`；主观题批改建议另用 `QBANK_AI_*`）、**§12 MCP 网关 `POST /mcp`**（Streamable HTTP JSON-RPC）均已接入。新功能的验证边界以 `.trae/specs/shared-learning-grading-workbench/tasks.md` 的证据为准。

## 0 通用约定

| 项 | 约定 |
|---|---|
| 基础路径 | `/v1`；按角色另提供 `/v1/editor/**`（编辑 / 预览）与 `/v1/client/**`（作答 / 同步）别名，均指向同一实现；破坏性变更升 `/v2`，旧版至少保留 90 天 |
| 传输 | HTTPS only；请求体 JSON（UTF-8），上传走 multipart 或预签名 URL |
| 认证 | `Authorization: Bearer <deviceToken>`；令牌按设备签发、可吊销、可轮换 |
| 时间 | 毫秒 epoch（UTC），字段名统一 `*At` / `*_at` |
| ID | 服务端 `gid` 用 UUIDv7（时间有序）；端上本地自增 `id` 不跨设备，仅用于本地映射 |
| 修订 | 内容实体带 `rev`（服务端递增整数）；写操作必须带 `baseRev` |
| 变更序号 | 每账号一条全局递增 `seq`（bigint），用于增量拉取游标 |
| 幂等 | 写请求带 `Idempotency-Key`（建议 `deviceId + 本地批次号`），服务端保留 24h |
| 分页 | `?cursor=<opaque>&limit=<n>`，响应 `nextCursor`（无则到底）；`limit` 默认 50、上限 500 |
| 错误体 | `{"error":{"code":"...","message":"...","details":{...}}}`，HTTP 状态码语义化 |
| 软删 | 统一 `disabled: true` + 变更条目 `op: "disable"`，不做物理删除 |
| 载荷上限 | 单请求 JSON ≤ 2MB；单条题目 ≤ 256KB；讲解脚本 ≤ 100KB（沿用端上上限） |

### 错误码

| code | HTTP | 含义 |
|---|---|---|
| `AUTH_REQUIRED` | 401 | 未登录或令牌缺失 |
| `TOKEN_REVOKED` | 401 | 设备令牌已吊销 |
| `FORBIDDEN` | 403 | 无该题库/资源的访问或写权限 |
| `NOT_FOUND` | 404 | gid 不存在或不可见 |
| `REVISION_CONFLICT` | 409 | `baseRev` 与服务端不一致，响应带服务端版本 |
| `FINGERPRINT_MISMATCH` | 409 | 讲解脚本 `contentVersion` 与题目当前指纹不一致 |
| `VALIDATION_FAILED` | 422 | 字段或枚举非法，`details.issues[]` 逐条给出 |
| `IDEMPOTENCY_REPLAY` | 409 | 同一 `Idempotency-Key` 载荷不同 |
| `PAYLOAD_TOO_LARGE` | 413 | 超上限 |
| `RATE_LIMITED` | 429 | 限流，`details.retryAfterSec` |
| `QUOTA_EXCEEDED` | 402/429 | 存储或调用配额用尽 |
| `INTERNAL` | 500 | 服务端异常，带 `requestId` |

**统一异常出口**（`Http/UnifiedExceptionMiddleware.cs`）：任何未处理异常都返回固定
`{"error":{"code":"INTERNAL","message":"服务器内部错误，请稍后重试","details":{"requestId":"..."}}}`
，同时响应头带 `X-Request-Id`。异常消息、SQL、文件路径、上游地址与请求正文只写服务端日志，
不进响应；已知的 `VALIDATION_FAILED` / `BAD_REQUEST` / `PAYLOAD_TOO_LARGE` 只回字段名或安全文案。
客户端断开（`RequestAborted`）返回 499，不记为 500。

## 1 服务端数据表（逻辑模型）

| 表 | 主键 | 关键字段 | 说明 |
|---|---|---|---|
| `accounts` | `accountId` | `email`/`phone`、`status`、`createdAt` | 账号 |
| `devices` | `deviceId` | `accountId`、`tokenHash`、`lastSeenAt`、`revokedAt` | 设备与令牌 |
| `libraries` | `gid` | `ownerAccountId`、`name`、`visibility`(private/shared)、`rev` | 题库（对应端上「导入组」之上的一层，可先 1:1 映射到组） |
| `paper_sets` | `gid` | `libraryGid`、`parentGid`、`title`、`source`、`createdAt`、`sortOrder`、`rev` | 导入组（套卷）；`parent_gid` 为空 = 顶层，套卷可以任意层级嵌套；`sort_order` 是同级内的列表次序，拖一次同级重编号，属于列表偏好、不进内容版本 |
| `papers` | `gid` | `setGid`、`name`、`description`、`mode`、`durationMin`、`totalScore`、`profile`、`configJson`、`sourceKind`、`examYear`、`examRegion`、`contentRev`、`published`、`allowDownload`、`disabled`、`rev`、`updatedAt` | 试卷；`sourceKind` ∈ real/mock/section/exercise/other，旧卷 `other`，不按卷名猜 |
| `questions` | `gid` | `paperGid`(可多对多时改关联表)、`position`、`type`、`stem`、`material`、`optionsJson`、`answer`、`analysis`、`knowledge`、`difficulty`、`region`、`subject`、`source`、`year`、`score`、`keywords`、`optionLayout`、`responseJson`、`gradingJson`、`disabled`、`rev`、`updatedAt` | 题目 |
| `paper_questions` | (`paperGid`,`questionGid`) | `position` | 多对多（错题重练复用题目行时必需） |
| `revisions` | (`entity`,`gid`,`rev`) | `payloadJson`、`actorDeviceId`、`createdAt` | 内容修订历史，用于冲突对比与回滚 |
| `changes` | `seq` | `accountId`、`entity`、`gid`、`op`(upsert/disable/enable)、`rev`、`updatedAt`、`actorDeviceId` | 增量变更流 |
| `records` | `gid` | `accountId`、`clientSessionId`、`submissionId`、`sessionMode`、`sourceType`、`sourceKey`、`preset`、`gradingStatus`、`gradingVersion`、`gradingSource`、`gradedAt`、`settingsJson`、`selectionJson`、`contentFingerprint`、`lastPosition`、`lastSavedAt`、`paperKindSnapshot`、`profileSnapshot`、`paperGid`、`name`、`mode`、`status`、`scope`、`startedAt`、`submittedAt`、`durationSec`、`score`、`fullScore`、`correctRate`、`markedJson`、`rev` | 作答记录（原始答案不可被评分覆盖）；`(accountId, clientSessionId)` 非空时唯一，`(accountId, submissionId)` 局部唯一 |
| `record_answers` | (`recordGid`,`questionGid`) | `userAnswer`、`earned`、`full`、`correct`、`partial`、`pending`、`pendingReview`、`reviewStatus`、`selfEarned`、`rubricScoresJson`、`aiSuggestionJson`、`answerStateJson`、`gradingVersion`、`gradingSource`、`gradedAt`、`comment`、`rev` | 逐题结果；已确认成绩受服务端来源保护 |
| `record_question_snapshots` | (`recordGid`,`questionGid`) | `contentJson`、`schemaVersion`、`contentFingerprint`、`sourceQuestionRev`、`frozenAt` | 交卷/首次批改时冻结题干、选项、答案、解析、分值和 grading/response；first-write-wins |
| `grading_revisions` | `id` | `accountId`、`recordGid`、`questionGid`、`answerRev`、`beforeJson`、`afterJson`、`source`、`actorAccountId`、`model`、`gradingVersion`、`reason`、`createdAt` | 只追加的评分/建议/人工修订历史；AI 建议不改变最终成绩 |
| `lesson_annotations` | `id` / 账号+试卷+记录+题+页+步骤+指纹 | `accountId`、`payloadJson`、`rev`、`updatedAt` | 当前账号私有的 Server 讲解批注，不进入学习端同步或公开分享 |
| `record_items` | (`recordGid`,`questionGid`) | `position`、`sourcePaperGid`、`sourcePaperNameSnapshot`、`sourceSubjectSnapshot`、`sourceProfileSnapshot`、`sourcePaperKindSnapshot`、`sourceScopeKey`、`contentFingerprint`、`rev` | 会话题集与来源快照；同会话题目唯一、position 连续 |
| `draft_answers` | (`recordGid`,`questionGid`) | `answerJson`、`marked`、`spentSec`、`baseRev`、`rev`、`dirty`、`localUpdatedAt`、`deviceId` | 按题合并的草稿；同一题按 rev 冲突 |
| `review_events` | `id` / (`accountId`,`dedupeKey`) | `eventId`、`eventType`、`outcome`、`recordGid`、`questionGid`、`recordAnswerRev`、`actionId`、`occurredAt`、`accountSeq`、`deviceId`、`payloadJson` | 追加式复习事件；`accountSeq` 服务端分配 |
| `review_preferences` | (`accountId`,`key`) | `value`、`rev`、`updatedAt` | 账号级复习偏好（如 `includePartialWrong`） |
| `record_tombstones` | `recordGid` | `accountId`、`clientSessionId`、`deletedAt`、`rev` | 删除墓碑；删除记录时同事务补 withdraw 事件 |
| `favorites` / `notes` | (`accountId`,`questionGid`) | `value`、`updatedAt` | 收藏与笔记（按题目 gid 合并） |
| `lesson_scripts` | `questionGid` | `version`、`contentVersion`、`stepsJson`、`rev`、`updatedAt` | 共享讲解脚本 |
| `lesson_states` | (`accountId`,`sessionKey`,`questionGid`) | `currentStepId`、`viewedStepIdsJson`、`bookmarksJson`、`scriptMode`、`updatedAt` | 私有播放状态（仅备份/同步，不对 Web 暴露） |
| `lesson_inks` | (`accountId`,`sessionKey`,`questionGid`,`stepId`,`anchorType`) | `contentVersion`、`strokesJson`、`updatedAt` | 私有笔迹 |
| `snapshots` | `snapshotId` | `accountId`、`deviceId`、`manifestJson`、`objectKey`、`bytes`、`sha256`、`encrypted`、`createdAt`、`expiresAt` | 备份快照 |
| `imports` | `importId` | `accountId`、`objectKey`、`status`、`candidatesJson`、`issuesJson`、`createdAt` | 导入解析任务 |
| `idempotency_keys` | (`accountId`,`key`) | `requestHash`、`responseJson`、`createdAt` | 幂等去重 |
| `audit_logs` | `id` | `accountId`、`deviceId`、`action`、`entity`、`gid`、`result`、`createdAt` | 审计（不记作答正文） |

索引建议：`changes(accountId, seq)`、`questions(paperGid, position)`、`records(accountId, submittedAt desc)`、`lesson_scripts(questionGid)`，检索另建全文索引（先 `LIKE`/前缀，规模上来再 FTS）。

## 2 与安卓端模型的字段映射

| 端上模型 | 端上字段 | 服务端字段 | 备注 |
|---|---|---|---|
| `PaperSet` | `id` / `title` / `source` / `createdAt` / `parentId` | `paper_sets.gid` / `title` / `source` / `createdAt` / `parent_gid` | 端上 `id` 走本地映射表；`parentId` 0 = 顶层 |
| `Paper` | `id`、`setId`、`profile`、`configJson`、`sourceKind`、`examYear`、`examRegion`、`contentRev`、`disabled`、`durationMin`、`totalScore`、`mode` | `papers.*` 同名 + `rev` | `profile` 枚举沿用 `PaperProfile.code`；`sourceKind` 存小写 code，API 接受大写并规范化；`examYear/examRegion` 是可编辑显示值，与题目 `year/region` 独立 |
| `Question` | `type.code`、`options[{k,t}]`、`optionLayout`、`responseJson`、`gradingJson`、`disabled` | `questions.*` 同名 | 选项落库为 `optionsJson`；API 出入参用 `options:[{key,text}]`（与 MCP `optionSchema` 一致） |
| `ResponseSpec` | `version`、`kind`、`taskKind`、`minChars`、`maxChars`、`recommendedChars`、`inputModes`、`charCount`、`expectedCount`、`blankIds`、`lefts`、`rights`、`fragments`、`number`、`caseSensitive`、`ignorePunctuation` | `questions.responseJson` | 保持端上 JSON 结构，服务端只做 schema 校验不重排字段 |
| `GradingSpec` | `version`、`mode`、`rubric[{id,text,maxScore}]`、`keywordHintsOnly` | `questions.gradingJson` | 同上 |
| `LessonScript` | `version`、`questionId`、`contentVersion`、`steps[]`、`updatedAt` | `lesson_scripts.*` | `questionId` 在服务端为 `questionGid`；`steps[]` 字段与 `lesson-schema.ts` 完全一致 |
| `LessonState` / `LessonInk` | `sessionKey`、`currentStepId`、`viewedStepIds`、`bookmarks`、`scriptMode` / `strokesJson`、`anchorType` | `lesson_states` / `lesson_inks` | `sessionKey` 保留 `record:<recordGid>` 与 `standalone:<questionGid>` 两种形态 |
| `ExamRecord` / `AnswerResult` | `status`、`scope`、`marked`、`results[]`、`reviewStatus`、`selfEarned`、`rubricScoresJson`、`aiSuggestionJson`、`answerState` | `records` / `record_answers` | `scope` 沿用 `s:<qid>` / `m:<qid>`；`marked` 存 JSON 数组 |
| `AnswerState` | `kind`、`payload`(String/List/Map)、`summary`、`updatedAt` | `record_answers.answerStateJson` | `kind` 枚举沿用端上常量 |
| `BackupArchive.Manifest` | 包标记、`versionName`、`versionCode`、`device`、`createdAt`、`counts`、`totalBytes`、校验值 | `snapshots.manifestJson` | 快照复用现有备份包格式 |

**不同步**：`Policy`（判分策略，端上唯一实现）、AI 设置与密钥、旧进度表 `exam_progress`。新草稿走 `draft_answer`（`recordGid + questionGid`），旧 `exam_progress` 只保留本机兼容读取。

### 2.1 记录字段精确口径（2026-12-05 契约核查）

共享枚举、JSON Schema 与向量位于 [`tools/contracts/`](../tools/contracts/)。新会话字段在 v21 / `syncContractVersion=2` 增量加入；下表描述当前兼容字段，不能把计划字段当成旧 Server 已支持。

| 概念 | Android | Web / API | Server | 统一口径 |
|---|---|---|---|---|
| 会话题目顺序 | `AnswerResult` 本身无 position；交卷时按当前题序写 `record_answers.position` | `RecordAnswerDto.position` | `record_answers.position` | 从 0 开始的会话位置，不是 `Question.id`，也不是原卷 `paper_questions.position`；报告必须按它排序 |
| 原始作答摘要 | `AnswerResult.userAnswer` | `userAnswer` | `user_answer` | 旧判分/可读摘要；复杂题型不能只靠它恢复，需同时读 `answerState` |
| 结构化作答 | `AnswerResult.answerState`（envelope 内 `kind/payload/summary`） | `answerStateJson`（JSON 字符串/对象按 API 输出解析） | `answer_state_json` | 恢复答案优先使用它；缺失时才走旧 `userAnswer` 兼容解析 |
| 客观得分 | `earned/full` | `earned/full` | `earned/full` | 自动判分结果；主观题未确认时 `earned=0` 不代表最终 0 分 |
| 人工确认分 | `selfEarned` + `reviewStatus=CONFIRMED` | `selfEarned/reviewStatus` | `self_earned/review_status` | `selfEarned=null` 是未评，`0.0` 是已确认 0 分；报告使用 `effectiveEarned` |
| 待人工评分 | `pendingReview`，由主观题已作答且未确认产生 | `pendingReview` 布尔；记录列表另有聚合 `pendingReview` 数量 | `pending_review` 0/1 + `review_status` | 详情逐题是布尔；列表/记录头是整数题数，不能当成同一个类型 |
| 缺标准答案 | `pending=true`，`status=pending_key` | `pending` | `pending` 0/1 | 不是答错，不进入错题；与未作答 `blank` 分开 |
| 正确/部分/错误 | `correct/partial`；历史 `status` 可为 `right/partial/wrong/blank` | `correct/partial`，状态兼容 `right` | `correct/partial` 0/1 | 新规范状态 `correct/partial/wrong/pending_review/pending_key/blank`；`right` 仅作旧别名，不批量改写历史 |
| 记录状态 | `ExamRecord.status=ongoing/done/abandoned` | 记录列表按 `status` 显示 | `records.status` 原样保存 | `done` 表示已交卷，不等于评分完成；评分完成度由 `grading_status` / 待评数表示 |
| 范围 | `scope`：空串整卷、`s:<qid>` 大类、`m:<qid>` 材料 | `scope` | `records.scope` | 旧范围键继续兼容；新动态来源使用 `source_type/source_key/selection`，不把错题伪装成 `s:` 范围 |
| 记录计数 | `totalCount/answeredCount/correctCount/partialCount` | 列表 `total/answered/correct/partial/pendingReview` | 从 `record_answers` 聚合，不依赖记录冗余列 | 未答、待评、缺答案单列；正确率新口径为 `correct/(correct+partial+wrong)`，旧 `correctRate` 不批量重算 |
| 试卷元数据 | `Paper.profile/configJson` | `profile/configJson` | 同名字段 | `sourceKind/examYear/examRegion/contentRev` 是新增卷种元数据；`subject` 仍是题目模块，不是来源卷种 |

未知字段在 Web/MCP 与同步往返中必须保留。Server 不重新判分，也不根据答案文本自动确认主观题。

## 3 身份与设备

| 端点 | 方法 | 请求 | 响应 |
|---|---|---|---|
| `/v1/auth/login` | POST | `{identifier, password}` 或 `{provider, code}` | `{accountId, accessToken, refreshToken, expiresAt}` |
| `/v1/auth/refresh` | POST | `{refreshToken}` | 同上 |
| `/v1/devices` | POST | `{deviceName, platform, appVersion}` | `{deviceId, deviceToken}` |
| `/v1/devices` | GET | — | `{devices:[{deviceId,deviceName,lastSeenAt,revokedAt}]}` |
| `/v1/devices/{deviceId}` | DELETE | — | 吊销令牌 |

## 4 题库内容读写

| 端点 | 方法 | 说明 |
|---|---|---|
| `/v1/libraries` | GET / POST | 列出 / 新建题库 |
| `/v1/sets?libraryGid=` | GET | 导入组（套卷）列表，带 `parentGid` / `sortOrder`；按 `sort_order` 升序，没排过的（0）按 `updatedAt` 倒序，端上按 `parentGid` 拼树。`libraryGid` 可省 → 返回全账号的组（跨题库的整体次序只有一次查询才对得上，端上要拼全量时用这个） |
| `/v1/sets/order` | POST | `{items:[{gid, parentGid}]}`：数组次序 = 同级次序，`parentGid` 决定挂到哪个父套卷（空 = 顶层）；每级各自重编号 0..n-1；父级不存在、挂到自己下面或成环返回 400；不传的组排在后面，不认识的 gid 忽略；不动 `rev` / `contentRev`。兼容旧格式 `{setGids:[...]}`（只排序、不改层级） |
| `/v1/papers?setGid=&sourceKind=&examYear=&examRegion=&profile=&subject=&includeDisabled=` | GET | 学习端仅列出 `published && allowDownload && !disabled` 的卷，带题量、缺答案数和这三个标记。其他筛选按 AND 组合，`includeDisabled` 不放宽试卷限制 |
| `/v1/papers/{paperGid}` | GET | 学习端按列表同一条件取卷，不可下载返回 404。`includeDisabled=true` 仅影响卷内题目 |
| `/v1/editor/papers`、`/v1/editor/papers/{paperGid}` | GET | 所属账号管理自己的试卷，含草稿与禁止下载的卷。列表默认隐藏停用卷 |
| `/v1/editor/papers/{paperGid}/config` | PUT | 传 `{baseRev,payload:{published,allowDownload}}`。两个布尔值依次为 false/false（草稿）、true/false（已发布但禁止下载）、true/true（已发布且允许下载）。新卷和迁移时没有发布记录的旧卷默认草稿。撤回不删除已有离线副本 |
| `/v1/papers/{paperGid}` | PUT | 整卷覆盖写（带 `baseRev`；`sourceKind` 非法返回 400） |
| `/v1/papers/metadata` | PUT | 批量改 `sourceKind` / `examYear` / `examRegion`，逐卷 `baseRev` 冲突返回 409，不动题目与成绩 |
| `/v1/papers/{paperGid}/questions` | POST | 追加题目 |
| `/v1/questions/{questionGid}` | GET / PUT | 单题读写（带 `baseRev`） |
| `/v1/questions/{questionGid}` | DELETE | 语义为 `disable`（软删） |
| `/v1/questions/{questionGid}/enable` | POST | 恢复 |
| `/v1/papers/{paperGid}/config` | PUT | 只改 `profile` / `configJson` / `sourceKind` / `examYear` / `examRegion`（不动 `subject` 与题目） |
| `/v1/questions/{questionGid}/spec` | PUT | 只改 `responseJson` / `gradingJson` |
| `/v1/revisions/{entity}/{gid}` | GET | 修订历史（用于冲突对比与回滚） |

**写请求体**：`{ "baseRev": 12, "payload": { ...实体字段... }, "clientUpdatedAt": 1730000000000 }`

**成功响应**：`{ "gid": "...", "rev": 13, "updatedAt": 1730000000123 }`

**冲突响应（409 `REVISION_CONFLICT`）**：

```json
{
  "error": {
    "code": "REVISION_CONFLICT",
    "message": "baseRev=12 已被服务端 rev=14 取代",
    "details": { "gid": "...", "serverRev": 14, "serverPayload": { }, "serverUpdatedAt": 1730000000500 }
  }
}
```

端上处理：保留本地改动为「待合并草稿」，提供并排对比与三选一（采用服务端 / 采用本地 / 手工合并），不做自动三路合并。

## 5 讲解脚本

| 端点 | 方法 | 说明 |
|---|---|---|
| `/v1/lessons/{questionGid}` | GET | 返回 `{saved, script, currentContentVersion, invalidOptionRefs[]}`；`saved=null` 表示尚无脚本 |
| `/v1/lessons/{questionGid}` | PUT | 整份替换（必须完整 `LessonScript`），服务端按端上 `LessonScripts.validate` 等价规则校验 |
| `/v1/papers/{paperGid}/lessons/export` | GET | 批量导出本卷脚本（zip） |

校验规则（与端上、mcp 一致）：`version === 1`；`questionId`（服务端为 `questionGid`）必须匹配；`contentVersion` 为 64 位小写 SHA-256 且等于当前题目指纹，否则 `FINGERPRINT_MISMATCH`；`steps` 1–100；`stepId` 正则 `^[A-Za-z0-9_.-]{1,64}$` 且唯一；`type` ∈ `STEM|CONDITION|OPTION|ANSWER|ANALYSIS|KEY_POINT|FREE`；`optionKey` 必须存在于题目选项；`title+text+script` 合计 ≤ 20000 字；整份 JSON ≤ 100KB；拒绝未知字段与私有字段（`bookmarks`/`currentStepId`/`viewedStepIds`/`scriptMode`/`strokes*`/`sessionKey`/`answer*`/`earned`/`selfEarned`/`score`/`reviewStatus`/`aiSuggestion*` 等，与 `LESSON_PRIVATE_FIELDS` 对齐）。

私有状态（`lesson_states` / `lesson_inks`）只出现在同步与快照中，**不提供任何 Web/MCP 读写端点**。

## 6 同步

### 6.1 增量拉取

`GET /v1/sync/changes?cursor=<seq>&limit=200`

```json
{
  "changes": [
    { "seq": 1024, "entity": "question", "gid": "...", "op": "upsert", "rev": 13, "updatedAt": 1730000000123, "actorDeviceId": "..." },
    { "seq": 1025, "entity": "paper", "gid": "...", "op": "disable", "rev": 7, "updatedAt": 1730000000200, "actorDeviceId": "..." }
  ],
  "nextCursor": "1025",
  "hasMore": true
}
```

- `entity` ∈ `library | set | paper | question | lesson_script | favorite | note | record | record_answer | record_item | draft_answer | review_event | review_preference | record_tombstone | lesson_state | lesson_ink`。
- 拉取后按 `entity + gid` 逐条取详情（或在 `?expand=1` 时内联 `payload`），端上按 `rev` 幂等应用。
- 首次同步 `cursor=0`；游标失效返回 `410`（`CURSOR_EXPIRED`），端上走全量对账。

### 6.2 幂等上行

`POST /v1/sync/push`（带 `Idempotency-Key`）

```json
{
  "batchId": "dev01-000123",
  "items": [
    { "entity": "question", "gid": "...", "op": "upsert", "baseRev": 12, "clientUpdatedAt": 1730000000000, "payload": { } },
    { "entity": "record", "gid": "...", "op": "upsert", "baseRev": 0, "clientUpdatedAt": 1730000000100, "payload": { } },
    { "entity": "favorite", "gid": "qid", "op": "upsert", "baseRev": 3, "clientUpdatedAt": 1730000000200, "payload": { "value": true } }
  ]
}
```

响应逐条给结果：

```json
{
  "results": [
    { "index": 0, "status": "applied", "rev": 13, "seq": 1026 },
    { "index": 1, "status": "conflict", "serverRev": 9, "serverPayload": { } },
    { "index": 2, "status": "rejected", "error": { "code": "VALIDATION_FAILED", "details": { "issues": [ ] } } }
  ],
  "serverTime": 1730000000300
}
```

规则：

- `record` / `record_answer` / `record_item` 仅允许 `op: upsert` 且 `baseRev` 为 0（首次）或当前修订；历史记录不可覆盖。`record` 带非空 `clientSessionId` 重试时返回原 `recordGid`（`status: merged`），内容不同返回 `conflict`。
- `draft_answer` 的 gid 为 `recordGid:questionGid`，不同题独立合并；同一题 `baseRev` 不匹配时默认 `conflict` 并回传服务端值，显式 `resolution: use_cloud|use_local` 才清冲突。相同时间戳也不能静默覆盖。
- `review_event` 的 gid 必须等于 `eventId`，以 `(accountId, dedupeKey)` 幂等；`accountSeq` 由服务端按账号递增分配，重复上行返回原 `accountSeq` 且 `seq=0`。
- `review_preference` 按 key 乐观锁；`record_tombstone` 与删除的 `record` 同一批次上行，服务端删记录/答案/会话题集/草稿并自动补 `withdraw:<record>:<question>` 复习事件，增量拉取会推送该事件。
- 删除后到达的 `draft_answer` 返回 `410 GONE`，不能复活已删除会话。
- `favorite` / `note` 冲突按 `updatedAt` 取较新，响应 `status: "merged"` 并回传胜出值。
- `lesson_state` / `lesson_ink` 按 `sessionKey` 唯一，冲突取较新。
- 批次内单项失败不影响其他项；端上对 `conflict` / `rejected` 入待处理队列。

### 6.3 同步状态

`GET /v1/sync/status` → `{ "latestSeq": 1026, "deviceCursor": 1020, "pendingConflicts": 2, "lastPushAt": ..., "lastPullAt": ... }`，供设置页展示。

## 7 检索与查重

`GET /v1/search?q=&type=&profile=&subject=&difficulty=&missing=answer|analysis&includeDisabled=&paperGid=&cursor=&limit=`

```json
{
  "items": [
    { "questionGid": "...", "paperGid": "...", "paperName": "...", "type": "single", "subject": "资料分析",
      "snippet": "...", "missingAnswer": false, "missingAnalysis": true, "disabled": false, "updatedAt": 1730000000000 }
  ],
  "nextCursor": null,
  "total": 128
}
```

`GET /v1/dedupe?paperGid=&scope=paper|library&threshold=0.82&cursor=&limit=`

```json
{
  "groups": [
    { "similarity": 0.91, "questions": [ { "questionGid": "...", "paperName": "...", "stemSnippet": "..." }, { "questionGid": "...", "paperName": "...", "stemSnippet": "..." } ] }
  ],
  "nextCursor": null
}
```

查重只读，不自动禁用；相似度算法（字符二元组 Dice + 关键词覆盖率）可先在端上或服务端单测中固定用例。

## 8 导入解析服务

`POST /v1/imports`（multipart 上传或 `{objectKey}`）→ `{importId, status:"parsing"}`
`GET /v1/imports/{importId}` → 候选与异常：

```json
{
  "status": "ready",
  "candidates": [
    { "strategy": "standard_blocks", "score": 0.86, "questionCount": 40, "issues": 3,
      "questions": [ { "tempId": "t1", "type": "single", "stem": "...", "options": [ ], "answer": "A", "analysis": "..." } ] }
  ],
  "issues": [
    { "tempId": "t7", "level": "error", "code": "ANSWER_OUT_OF_RANGE", "message": "答案 D 超出选项范围" },
    { "tempId": "t9", "level": "warn", "code": "BLANK_COUNT_MISMATCH", "message": "答案可解析为 3 空，规格声明 2 空" }
  ]
}
```

异常码（对齐端上与 Web 预览）：`MISSING_STEM`、`MISSING_OPTIONS`、`MISSING_ANSWER`、`ANSWER_OUT_OF_RANGE`、`SINGLE_WITH_MULTI_ANSWER`、`MULTI_WITH_SINGLE_ANSWER`、`JUDGE_UNMAPPABLE`、`ANSWER_MARK_IN_STEM`、`OPTIONS_STUCK`、`BLANK_COUNT_MISMATCH`。

选定候选后仍可由 Web/端上组装成试卷，走第 4 节写接口；Server 管理端另提供原子确认入库：

- `POST /v1/imports/{importId}/commit`：`{targetPaperGid?, targetSetGid?, title?, duplicateStrategy:"ask|skip|new|overwrite", decisions?, baseRev?}`。新建或追加试卷；`ask` 遇到重复题干返回 `needs_choice`，`overwrite` 必须带 `duplicateOf/baseRev` 且 rev 匹配；整批事务，结构错误不建卷，重复确认已完成 import 幂等返回。
- `GET /v1/imports/{importId}/duplicates?paperGid=`：返回同账号目标卷/题库中的疑似重复题及 rev。
- `GET /v1/papers/{paperGid}/completeness`：逐题 `contentComplete/answerReady/autoGradable/analysisMissing/rubricMissing/scoreValid/issues[]` 和汇总。缺答案、缺解析、主观题缺评分要点是可保存 warning；非法选项、答案、分值、response/grading 是 error。`PUT /v1/questions/{gid}` 保存完整题时拒绝 error，局部规格保存同样校验对应字段；旧客户端缺省字段仍兼容。

## 9 备份快照

| 端点 | 方法 | 说明 |
|---|---|---|
| `/v1/backups` | POST | 申请上传：`{bytes, sha256, encrypted, manifest}` → 返回 `{snapshotId, uploadUrl, expiresAt}`（预签名） |
| `/v1/backups/{snapshotId}` | PUT | 直传对象存储（预签名 URL，不带业务头） |
| `/v1/backups/{snapshotId}/commit` | POST | 校验 `sha256` 与 `manifest` 后置为可用 |
| `/v1/backups` | GET | 列表：`{snapshots:[{snapshotId,createdAt,bytes,device,versionName,counts,encrypted,expiresAt}]}` |
| `/v1/backups/{snapshotId}/download` | GET | 预签名下载 |
| `/v1/backups/{snapshotId}` | DELETE | 删除（保留策略之外的手动删除） |

- `manifest` 复用 `BackupArchive.Manifest` 字段；服务端只存元数据与对象，不解析内容（加密模式下也不校验内部结构，仅校验 `sha256`）。
- 保留策略由账号配额决定（默认最近 10 份 + 每日 1 份保留 30 天），超出返回 `QUOTA_EXCEEDED`。
- 恢复在端上完成：下载 → 校验 → 走现有 `BackupManager` 恢复流程；恢复前自动生成一份本地备份。

## 10 记录只读（Web）

`GET /v1/records?paperGid=&setId=&status=&limit=&offset=` → 列表（`gid`、`clientSessionId`、`paperName`、`sessionMode`、`sourceType`、`preset`、`paperKindSnapshot`、`status`、`score`、`fullScore`、`correctRate`、`submittedAt`、`pendingReviewCount`）
`GET /v1/records/{recordGid}` → 详情（含 `results[]`、`reviewStatus`、`selfEarned`、`rubricScoresJson`、`answerState`）

记录与学习草稿仍可经 `/v1/sync/push` 上行；此外 Server 管理端提供显式批改能力。普通客户端不能通过同步伪造 `server_auto/server_confirmed/human` 来源，也不能覆盖这些来源已确认的分数、评语、rubric 和原始答案。

### 10.0 作答包与 Server 批改

`attempt-package/v1` 的 JSON Schema、正反向样本位于 `tools/contracts/`。网络 JSON、单个 `.json` 或含 `manifest.json` 的 `.zip` 均可：

- `POST /v1/attempts/preview`：只校验和匹配，不写正式记录；返回未知题、版本差异、重复 submission、附件和可批改状态。
- `POST /v1/attempts/confirm`：同一账号 `submissionId` 重试幂等；未知当前题不会因携带快照而自动并入。首次写入冻结题目快照，同记录同题快照 first-write-wins。`done` 确认后执行客观题自动判分，主观题与不可判定答案进入待评；`ongoing` 草稿不覆盖已确认成绩。ZIP 限制 50MB、解压总量 100MB、200 entries，路径必须安全；首版不导入 ZIP 内图片，附件仅接受当前账号已有 `mediaId`。

批改端点均要求登录且按记录所属账号隔离：

| 端点 | 说明 |
|---|---|
| `GET /v1/grading/queue?paperGid=&recordGid=&status=pending\|confirmed\|pending_key&limit=&offset=` | 逐题队列，含考生答案、快照、建议、评语和答案 rev |
| `GET /v1/grading/records/{recordGid}` | 记录、答案、最近 500 条评分修订与 `aiConfigured` |
| `POST /v1/grading/records/{recordGid}/run` | 幂等重跑自动判分，默认保留人工确认 |
| `POST /v1/grading/records/{recordGid}/questions/{questionGid}/suggest` | 生成 AI 建议并追加 `ai_suggestion` 历史，不改最终分 |
| `POST /v1/grading/records/{recordGid}/questions/{questionGid}/confirm` | `{score,comment,rubricScoresJson?,baseRev}`；0 是有效分，越界/非有限数拒绝；旧 rev 返回 409 与最新答案 |

汇总口径：正确率 `correct/(correct+partial+wrong)`；未答、`pendingReview`、`pendingKey` 不进分母。`pendingKey` 暂排除出 score/fullScore，`pendingReview` 保留满分但不计对错。存在任一待评/缺答案时记录为 `pending_review` 且成绩 provisional，全部完成才是 `complete`。人工改分追加 `review_event` 修正事件（新 `recordAnswerRev`），不删除原始事件。

AI 使用管理员环境变量 `QBANK_AI_BASE_URL`、`QBANK_AI_MODEL`、`QBANK_AI_API_KEY`、可选 `QBANK_AI_TIMEOUT_SECONDS`，走 OpenAI 兼容 `/chat/completions`。未配置返回 503 `AI_NOT_CONFIGURED`，上游失败/超时/非法 JSON/越界分返回 502 `AI_UNAVAILABLE`，均可直接人工评分。密钥不回读，上游响应、地址和堆栈不进入客户端错误体。

### 10.1 会话与复习端点

- `GET /v1/records/{recordGid}` 额外返回会话头（`clientSessionId/sessionMode/sourceType/preset/gradingStatus/settingsJson/selectionJson/contentFingerprint/lastPosition`）、`items[]`（按 position）与 `drafts[]`。
- `GET /v1/favorites` → `{ items: [{ questionGid, rev, updatedAt }] }`；只返回 value=1 的收藏，Web 复习中心据此与手机收藏合并。
- `GET /v1/review/events?sinceSeq=&limit=` → `{ events[], nextSeq, hasMore }`；按 `accountSeq` 升序，跨设备重放与 Android/Web 固定阶梯一致。
- `GET /v1/review/preferences` → `{ preferences: {key: value}, items[] }`。
- `PUT /v1/review/preferences` `{ preferences: {includePartialWrong: true, ...}, deviceId }` 逐键 `rev+1`，写入 `changes` 与 `revisions`。
- `GET /v1/review/queue?view=due|weak|favorite|mastered|suspended&includePartial=&now=` → `{ view, includePartial, count, items[] }`；服务端只重放事件、不重新判分，`favorite` 读 `favorites` 表。事件 `payload.timeZone` 存在时按该时区加天，缺失回退 UTC。

### 10.2 记录统计与导出

`GET /v1/records/stats?paperGid=&setId=&status=` → 与列表同筛选口径的聚合：

```json
{
  "records": 2, "answers": 3, "answered": 3, "correct": 1, "partial": 1,
  "pendingReview": 1, "earned": 3, "full": 6, "score": 4, "fullScore": 6,
  "bySessionMode": [{ "key": "exam", "records": 1, "score": 3, "fullScore": 4 }],
  "bySourceType": [{ "key": "paper", "records": 1 }],
  "byPaperKind": [{ "key": "real", "records": 1 }],
  "byModule": [{ "key": "言语理解", "records": 1, "answers": 1, "correct": 1, "earned": 2, "full": 2 }]
}
```

- 旧记录 `sessionMode/sourceType/paperKindSnapshot` 为空时分别回退 `mode/paper/other`，不按卷名猜真题。
- 模块按题目 `subject` 聚合；找不到题目行的答案归入空模块，保证各模块 `answers` 之和等于 `answers` 总数。
- 账号隔离：所有查询强制 `account_id`，越权 GID 返回 0 条。

Android 报告页「导出」支持 JSON/CSV（`RecordExport`）：两类文件都包含模板、来源、设置、题序、暂计/最终分、逐题状态与待评；CSV 一题一行并做 RFC 4180 转义。导出不含 API Key、设备令牌或鉴权头，也不按当前原卷重判。

## 11 AI 代理（可选）

`POST /v1/ai/grade`

```json
{ "recordGid": "...", "questionGid": "...", "includeMaterial": true, "text": "用户作答文本", "timeoutSec": 30 }
```

响应：`{ "suggestion": { "score": 8.5, "dimensions": [ ], "coveredPoints": [ ], "reason": "..." }, "model": "...", "requestId": "..." }`

约束：仅在用户显式开启代理时可用；密钥加密托管、不进日志、不进备份、不可回读；不自动重试扣费请求；限流与配额按账号；建议永不等于最终分（`selfEarned` 只能由端上人工确认写入）。

## 12 MCP 网关

服务端直接托管 MCP（Streamable HTTP JSON-RPC 2.0），地址 `POST /mcp`（等价 `/v1/mcp`）：

- **传输**：JSON-RPC 2.0，支持 `initialize` / `ping` / `tools/list` / `tools/call`；通知（无 `id`）返回 202。
- **认证**：`Authorization: Bearer <设备令牌>`，与 `/v1` 同一套令牌；`initialize`、`tools/list` 可匿名，`tools/call` 必须登录。
- **工具名**沿用 `tools/qbank-mcp`，入参改为服务端 gid；工具调用直接复用领域层（`ContentStore` / `RecordStore` / `LessonScripts`），不绕 HTTP。
- **写操作**统一 `RecordChange` + `RecordRevision` + `Audit`，工具层不做物理删除。

| 工具 | 作用 | 对应契约 |
|---|---|---|
| `qbank_list_libraries` | 列题库（组数 / 卷数 / 题数） | §4 |
| `qbank_list_sets` | 列导入组 | §4 |
| `qbank_list_papers` | 列试卷（题数 / 缺答案数） | §4 |
| `qbank_get_paper` | 整卷 + 全部题目 | §4 |
| `qbank_get_question` | 单题 | §4 |
| `qbank_search_questions` | 关键词 / 题型 / 科目 / 缺项检索 | §7 |
| `qbank_add_questions` | 卷尾追加题目 | §4 |
| `qbank_update_question` | 单题局部字段（`baseRev` 可选） | §4 |
| `qbank_batch_update_questions` | 批量改题（任一失败整批不写） | §4 |
| `qbank_disable_question` / `qbank_restore_question` | 软删 / 恢复 | §4 |
| `qbank_publish_paper` | 整卷覆盖写（可整卷换题） | §4 |
| `qbank_audit_paper` | 体检：缺答案 / 缺解析 / 选项不足 / 答案越界 / 单选多答案 / 重复题干 | §8 异常码 |
| `qbank_list_records` / `qbank_get_record` | 作答记录只读 | §10 |
| `qbank_get_lesson_script` / `qbank_save_lesson_script` | 讲解脚本读写 | §5 |
| `qbank_list_revisions` | 修订历史 | §4 |
| `qbank_list_audit` | 审计日志 | §13 |

私有状态（书签、播放进度、笔迹、AI 建议、最终分）不暴露任何工具；AI 建议仍只作为建议，最终分只能由端上人工确认。

## 13 审计与限流

- `GET /v1/audit?cursor=&limit=`：`{items:[{id,action,entity,gid,result,deviceId,createdAt}]}`，只记元数据，不记作答正文与密钥。
- 限流：读 600/min、写 120/min、同步 push 60/min、检索 60/min、上传按带宽；超限返回 `RATE_LIMITED` + `retryAfterSec`。
- 配额：存储（快照 + 图片）、AI 调用次数按账号；超限 `QUOTA_EXCEEDED`。

## 14 版本与兼容

- 载荷带 `schemaVersion`（当前 1）；服务端只增字段、不删不改语义；端上忽略未知字段。
- 枚举扩展（题型、卷型、`taskKind`、`GradingMode`、步骤类型）必须三端同步发布：Server 校验 → MCP schema → Web 表单 → Android 模型，未同步前新值返回 `VALIDATION_FAILED`。
- 端上旧版本可继续访问 `/v1` 至少 90 天；破坏性变更走 `/v2`。

## 15 契约测试

- **单一 schema 源**：Server 与 MCP 共用同一份 zod；Android 以同名 fixture 单测对齐（含 `contentVersion` 指纹算法）。
- **契约用例集**：多空、数值+单位、配对、排序、主观+量表、讲解脚本（含失效 `optionKey`、私有字段、超限）各一组，三端结论必须一致。
- **同步用例**：冲突（`baseRev` 过期）、幂等重放、游标失效、软删传播、记录不可变、评分修订追加。
- **快照用例**：上传校验失败、`sha256` 不匹配、加密模式、保留策略清理、恢复回滚。
- CI 增加 Server 契约测试与 `tools/qbank-mcp`、`tools/webeditor` 测试 job。

## 16 局域网自动发现（UDP 广播 + mDNS）

手机与电脑在同一 Wi-Fi 时，安卓端不必再手输 IP。服务端同时开两条「被找到」的路，
客户端按「UDP / mDNS 并行 → 同网段扫描」依次尝试，任何一条通就够。

### 16.1 UDP 广播（客户端最快路径）

- **端口**：UDP `48787`（`Discovery:Port` 覆盖）；`Discovery:Enabled=false` 关闭，绑定失败只记 warning，不影响 HTTP 服务。
- **探测包**：ASCII `QBANK/1 DISCOVER`，客户端发往各在用网卡的广播地址与 `255.255.255.255`。
- **应答**（单播回探测来源）：

```json
{"app":"qbank","proto":1,"name":"LYTREE","version":"1.2.0",
 "port":8787,"tls":false,"ports":[{"port":8787,"tls":false}]}
```

- `port` 取自 Kestrel 实际监听地址，不写死 8787；客户端用「报文源 IP + port」拼 `http://<源 IP>:<port>`，因此经过 NAT / 多网卡也不需要服务端上报自身 IP。
- `app=qbank` 是唯一判据：同网段别的服务回包一律丢弃。

### 16.2 mDNS / DNS-SD（给现成工具用）

- **服务类型**：`_qbank._tcp.local`；`Discovery:MdnsEnabled=false` 关闭，`Discovery:Name` 覆盖实例名（默认机器名）。
- **记录**：PTR（类型 → 实例）、SRV（实例 → `<实例>.local` + 实际端口）、TXT、A / AAAA（各网卡地址）。
- **TXT**：`app=qbank`、`proto=1`、`version=<服务端版本>`、`tls=0|1`（库另加 `txtvers=1`）。
- 实例名里的非字母数字字符替换成 `-`（上限 63），避免中文机器名 / 空格让部分解析器报错。
- 同时听 http 与 https 时优先广告 **http**：局域网里自签证书会让客户端先撞证书错误。
- 进程退出时发一次 TTL=0 的 goodbye；5353 被占用 / 无网卡时只记 warning，UDP 与手填地址照常。
- 验证（装了 Bonjour 或 avahi-utils 的机器）：

```bash
dns-sd -B _qbank._tcp            # macOS / Windows(Bonjour)
avahi-browse -rt _qbank._tcp     # Linux
```

### 16.3 客户端

- 先并行跑「UDP 广播」与「系统 `NsdManager` 浏览 `_qbank._tcp`」（浏览期间持 MulticastLock，2 秒上限，最多解析 4 个实例）；
- 都没有结果再按 /24 逐个试 `TCP 8787`；
- 所有候选最后都要 `GET /healthz` 且 `ok=true` 才算数，`app` / `name` / `version` 用于选择列表与「发现但连不上」判断。这条校验不依赖服务端版本，老服务端也能被扫到。

### 16.4 部署

- 服务端须监听 `0.0.0.0`（只听 `127.0.0.1` 时手机连不上，启动日志会告警）。
- 防火墙放行 **UDP 48787**（广播）、**UDP 5353**（mDNS 组播）、**TCP 8787**。
- 实现：服务端 `src/QBank.Server/Http/DiscoveryService.cs`（UDP）与 `src/QBank.Server/Http/MdnsAdvertiserService.cs`（mDNS），共用 `DiscoveryEndpoints` 解析监听端口；安卓端 `data/cloud/ServerDiscovery.kt`（设置页「自动发现局域网服务器」）。
