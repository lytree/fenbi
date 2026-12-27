# 21 Server 端 schema 与 API 契约

## 按请求定位代码

| 请求 | 处理位置 | 客户端应检查什么 |
|---|---|---|
| `POST /v1/imports` | [ImportEndpoints](../src/QBank.Server/Endpoints/Content/ImportEndpoints.cs) | HTTP 201 表示任务已创建。检查 `status`，解析失败也会返回任务。通过 `GET /v1/imports/{importId}` 查看详情，核对后再提交到 `POST /v1/imports/{importId}/commit`。 |
| `POST /v1/sync/push` | [SyncEndpoints](../src/QBank.Client/Endpoints/Sync/SyncEndpoints.cs) | 检查每个 `results` 元素，重试同一批次时复用幂等键。 |
| `GET /v1/grading/queue` | [GradingEndpoints](../src/QBank.Server/Endpoints/Support/GradingEndpoints.cs) | 人工确认使用题目作答的 `baseRev`，冲突处理见 [评分与同步](30-评分与同步.md)。 |
| `GET /v1/recite/v2/snapshot`、`GET /v1/recite/v2/changes`、`POST /v1/recite/v2/edit` | [WorkspaceEndpoints](../src/QBank.Server/Endpoints/Content/WorkspaceEndpoints.cs) | 编辑游标过期返回 `409 STALE`。保留草稿，刷新后核对改动。 |
| `POST /mcp`、`POST /v1/mcp` | [McpEndpoints](../src/QBank.Server/Endpoints/Support/McpEndpoints.cs) | 通过 `tools/list` 获取当前参数定义。 |

中心服务注册入口见 [Program.cs](../src/QBank.Server/Program.cs)，本机宿主见 [WebClientApp.cs](../src/QBank.Web/WebClientApp.cs)。共享代码不保证两个宿主开放相同的管理接口。

## 0 通用约定

| 项 | 约定 |
|---|---|
| 基础路径 | `/v1`，角色别名由 [RouteRoles.cs](../src/QBank.Server/Http/RouteRoles.cs) 按端点生成。 |
| 传输 | 部署地址由宿主配置。常规请求使用 UTF-8 JSON，导入可上传 multipart，手机备份直接发送 ZIP 字节。 |
| 认证 | 登录返回的 `accessToken` 或设备令牌放入 `Authorization: Bearer <token>`。 |
| 时间 | 毫秒 epoch（UTC），字段名统一 `*At` / `*_at` |
| ID | 跨设备按实体的 `gid` 关联，本地自增 ID 仅用于设备内映射。 |
| 修订 | 需要并发校验的更新使用 `baseRev`，具体检查条件见各端点。 |
| 变更序号 | 同步拉取通过 `nextCursor` 续页，单个实体的 `rev` 不能充当拉取游标。 |
| 幂等 | `/v1/sync/push` 可按账号和 `Idempotency-Key` 重放批次结果。其他接口单独核对。 |
| 分页 | 参数随端点变化。同步拉取使用 `cursor`、`limit`，按响应的 `hasMore` 判断是否续页。 |
| 错误体 | `{"error":{"code":"...","message":"...","details":{...}}}`，HTTP 状态码语义化 |
| 删除 | 题库内容可使用 `disabled`，记录删除走墓碑，云端备份文件支持直接删除。 |
| 载荷上限 | [Api.cs](../src/QBank.Server.Core/Http/Api.cs) 定义 `MaxJsonBytes` 和 `MaxFileBytes` 为 25 MiB、`MaxZipBytes` 为 50 MiB。端点可以另设限制，例如人工评分确认读取最多 1 MiB。 |

### 错误码

| code | HTTP | 含义 |
|---|---|---|
| `UNAUTHORIZED` | 401 | 需要登录或令牌无效 |
| `INVALID_CREDENTIALS` | 401 | 登录账号或密码不正确 |
| `NOT_FOUND` | 404 | gid 不存在或不可见 |
| `REVISION_CONFLICT` | 409 | `baseRev` 与服务端不一致，响应带服务端版本 |
| `FINGERPRINT_MISMATCH` | 409 | 讲解脚本 `contentVersion` 与题目当前指纹不一致 |
| `VALIDATION_FAILED` | 400 | 参数不符合契约。同步批次也可能在单项结果中返回此代码。 |
| `STALE` | 409 | 背诵工作集游标已过期 |
| `PAYLOAD_TOO_LARGE` | 413 | 超上限 |
| `RATE_LIMITED` | 429 | 限流，`details.retryAfterSec` |
| `INTERNAL` | 500 | 服务端异常，带 `requestId` |

**统一异常出口**（`Http/UnifiedExceptionMiddleware.cs`）：任何未处理异常都返回固定
`{"error":{"code":"INTERNAL","message":"服务器内部错误，请稍后重试","details":{"requestId":"..."}}}`
，同时响应头带 `X-Request-Id`。异常消息、SQL、文件路径、上游地址与请求正文只写服务端日志，
不进响应；已知的 `VALIDATION_FAILED` / `BAD_REQUEST` / `PAYLOAD_TOO_LARGE` 只回字段名或安全文案。
客户端断开（`RequestAborted`）返回 499，不记为 500。

## 1 服务端数据表（逻辑模型）

| 表 | 主键 | 关键字段 | 说明 |
|---|---|---|---|
| `accounts` | `id` | `identifier`、`passwordHash`、`createdAt`、`deletedAt` | [账号实体](../src/QBank.Server.Core/Data/Entities/Account.cs) |
| `devices` | `deviceId` | `accountId`、`tokenHash`、`lastSeenAt`、`revokedAt` | 设备与令牌 |
| `libraries` | `gid` | `accountId`、`name`、`visibility`(private/shared)、`rev` | 题库（对应端上「导入组」之上的一层，可先 1:1 映射到组） |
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
| `idempotency_keys` | (`accountId`,`key`) | `responseJson`、`createdAt` | [批次响应重放](../src/QBank.Server.Core/Data/Entities/IdempotencyKey.cs) |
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
| `/v1/auth/login` | POST | `{identifier, password}` | `{accountId, identifier, accessToken, expiresAt}` |
| `/v1/me` | GET | Bearer 令牌 | `{accountId, identifier}` |
| `/v1/devices` | POST | `{deviceName, platform, appVersion}` | 201，含 `deviceId`、`deviceToken`、`expiresAt` 和设备信息 |
| `/v1/devices` | GET | Bearer 令牌 | `devices` 数组，含设备信息、创建时间、最后活动时间和吊销时间 |
| `/v1/devices/{deviceId}` | DELETE | Bearer 令牌 | 吊销指定设备 |

[登录端点](../src/QBank.Client/Endpoints/Auth/AuthEndpoints.cs) 在凭据错误时返回 `401 INVALID_CREDENTIALS`。当前没有刷新令牌接口。设备令牌管理见 [DeviceEndpoints.cs](../src/QBank.Client/Endpoints/Auth/DeviceEndpoints.cs)。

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
- 拉取后按 `entity + gid` 逐条取详情（或在 `?expand=true` 时内联 `payload`），端上按 `rev` 幂等应用。
- 首次从 `cursor=0` 开始。`limit` 默认 200，范围 1 到 500。返回行数等于页大小时 `hasMore` 为真，最后一次请求可能返回空页。

### 6.2 幂等上行

`POST /v1/sync/push` 的请求体必须包含 `items` 数组。提供 `Idempotency-Key` 时，同账号重用已缓存的键会直接返回上次响应。新批次使用新键，即使只改了一项。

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
- 记录删除或草稿已因交卷关闭时，[SyncPush](../src/QBank.Server.Core/Domain/SyncPush.cs) 将迟到的 `draft_answer` 标为 `rejected`，单项错误为 `GONE`。
- `favorite` / `note` 冲突按 `updatedAt` 取较新，响应 `status: "merged"` 并回传胜出值。
- `lesson_state` / `lesson_ink` 按 `sessionKey` 唯一，冲突取较新。
- 批次内单项失败不影响其他项；端上对 `conflict` / `rejected` 入待处理队列。

### 6.3 同步状态

`GET /v1/sync/status?cursor=1020` 返回账号最近的变更序号 `latestSeq`、请求带入的 `deviceCursor` 和最近变更时间 `lastPushAt`。当前实现固定返回 `pendingConflicts: 0` 和 `lastPullAt: null`。判断是否有冲突应查看逐项推送结果及本地队列。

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

`POST /v1/imports` 接受 multipart 文件（字段名优先使用 `file`）或 JSON `{fileName, text}`。解析后返回 `importId`、`status`、`fileName`、`error`、`candidateCount` 和 `issueCount`。`ready` 表示可检查候选，`failed` 时先查看 `error`。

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

### 确认入库

向 `POST /v1/imports/{importId}/commit` 提交目标和题目。下面的请求使用第一组候选题新建试卷。

```json
{
  "target": { "paperName": "模拟练习" },
  "duplicateStrategy": "ask"
}
```

- 追加到已有试卷使用 `target.paperGid`。指定新卷归属时可传 `target.setGid` 或 `target.libraryGid`。
- [ImportCommitService.cs](../src/QBank.Server.Core/Domain/ImportCommitService.cs) 优先读取 `questions`，其次读取 `items`。二者都没提供时才使用首组候选。单次最多 20000 题。
- 顶层非零 `baseRev` 对应导入任务的 `updatedAt`。覆盖题目时，单题的 `duplicateOf` 和 `baseRev` 分别指向目标题和题目版本。
- 重复策略支持 `ask`、`skip`、`new`、`overwrite`。需要逐题选择时返回 HTTP 400 和 `DUPLICATE_CHOICE_REQUIRED`，检查 `error.details.results` 中的 `needs_choice`。版本冲突返回 HTTP 409。已确认的任务再次提交时重放原结果。

### 重复题与完整性检查

- `GET /v1/imports/{importId}/duplicates?paperGid=`：按 `paperGid` 限定目标试卷，返回题干匹配的候选与修订号。
- `GET /v1/papers/{paperGid}/completeness`：逐题 `contentComplete/answerReady/autoGradable/analysisMissing/rubricMissing/scoreValid/issues[]` 和汇总。缺答案、缺解析、主观题缺评分要点是可保存 warning；非法选项、答案、分值、response/grading 是 error。`PUT /v1/questions/{gid}` 保存完整题时拒绝 error，局部规格保存同样校验对应字段；旧客户端缺省字段仍兼容。

## 9 备份快照

[BackupEndpoints.cs](../src/QBank.Server/Endpoints/Support/BackupEndpoints.cs) 按账号管理两类备份。调用前先确认使用哪种格式，两类列表的字段名也不同。

| 路径 | 方法 | 行为 |
|---|---|---|
| `/v1/backups` | POST | 提交含 `library.sets` 的 JSON 备份，返回 `id`、`bytes`、`sha256`、`createdAt`。 |
| `/v1/backups` | GET | 返回 `backups` 元数据列表。 |
| `/v1/backups/{id}` | GET | 读取指定 JSON 快照。 |
| `/v1/backups/{id}/restore` | POST | 在服务端恢复指定快照，返回恢复时间和内容计数。 |
| `/v1/backups/files` | POST | 请求体直接传 ZIP 字节。空包返回 `400 EMPTY_BACKUP`，超过 50 MiB 返回 413。成功返回 201，包含 `id` 与 `snapshotId`。 |
| `/v1/backups/files` | GET | 返回 `snapshots` 文件列表。 |
| `/v1/backups/files/{id}` | GET / DELETE | 下载 ZIP 或删除当前账号的指定文件。删除成功返回 204。 |

手机文件恢复见 [Android 备份与恢复](10-备份与恢复.md)。迁移整套服务使用 [CLI 全量备份](server-backup.md)。

## 10 记录查询、作答包与批改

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

#### 主观题整体评分接口演进

以下为[全科主观题批改方案](30-评分与同步.md#全科主观题批改方案) 的拟议变更。上文的接口和错误码仍描述当前实现。

| 环节 | 新流程的兼容要求 |
|---|---|
| 完整性与预检 | 主观题缺少参考答案或量表不能阻止保存、发布、训练或批改。保留分值、题型、材料引用及答卷归属校验。有效图片可独立构成作答。 |
| 请求建议 | 沿用 `suggest` 及学习端对应入口。明确区分整题建议和历史逐点格式。按答卷版本读取题面、作答和有序私有附件，核对外发授权、模型能力及本次报告档位。 |
| 持久化 | 保存实际档位、整题建议分、理由及相应报告字段，校验建议分在零至满分之间。不得按分项求和替换模型总分，不以缺少量表为由拒绝请求。 |
| 人工确认 | `confirm` 和学习端自评按整题确认分及修订号提交，不要求分项得分。人工直接评分无需 AI 报告。新建议不得覆盖已确认分。历史量表数据按原格式读取。 |
| 批量与同步 | 逐题保存任务状态和失败原因。重复提交、超时后查询与用户主动重试分开处理。已成功题不重复调用。冲突返回最新修订供复核，旧端缺字段不得清空图片或报告。 |

申论专项原型的照片收件与授权验证范围见 [62 号实施记录](62-第五六阶段申论训练与图推空间实施记录.md)。现有试卷媒体、公开资源和作答包导入规则不授予原稿读取权限。

#### 整题评分与私有原稿开发接口（默认门禁）

2026-12-27 开发实现，验收状态见 30、62；本轮未发布。普通主观题新建议为 schemaVersion=3 / kind=holistic，suggestedScore 是整题模型建议，advisoryOnly=true；旧 schemaVersion=2 逐点报告保留。答卷 revision/已确认分不由建议覆盖。

- 编辑端 POST /v1/grading/records/{recordGid}/questions/{questionGid}/suggest/preview 与 /suggest；学习端 POST /v1/records/{recordGid}/questions/{questionGid}/ai-suggestion/preview 与 /ai-suggestion。同一输入 baseRev、includeMaterial、reportMode，预览返回目标服务/模型、实际档位、材料数、原稿页数/顺序、历史题面来源、有效期和一次性 previewToken。用户确认后才原样携带 token 发起。改变答卷、材料、模型或档位须重新确认。
- Android 本机未同步文字快照：POST /v1/ai/grade/preview 与 /v1/ai/grade，提交 recordGid、questionGid、baseRev、text、request.requestVersion=3 和 reportMode；后者携带预览 token。旧未授权 V2 请求明确拒绝；中心已绑定原稿时禁止文字代理忽略原图。/v1/ai/status 暴露 holisticGradePreview、gradingConfigured、gradingModel、supportsImages，不回读密钥。
- 批量 POST /v2/grading/jobs/preview、/v2/grading/jobs；items 按题包含 recordGid、questionGid、baseRev、可选 reportMode。预览不调用模型；精确重放只查询同一任务；重复/已成功题不重发，失败项重新预览后另批提交。旧 /retry 不再无授权重发。已恢复数据库或服务重启后旧授权失效、旧 queued/running 任务转 interrupted。人工确认使用当前 revision，409 返回最新结果。
- 可选评分本地优先配置 AI:Grading:Local:BaseUrl、ApiKey、Model、SupportsImages。未配置则使用已有评分网关，明确配置但不完整时不切换外部。视觉支持默认 false，接口不跟随到未经确认的重定向地址；缺页、不可读、模型不接受图像、超时、非法分数均返回固定错误，不截断原稿、不降级文字。
- 私有原稿 Training:EnablePrivateAnswerPages 默认关闭；/v1/private-answer-pages/status 返回能力/配额；已验证无计时 ongoing 记录、已冻结题目及归属方可通过 /v1/records/{recordGid}/questions/{questionGid}/private-pages 查询/上传原稿（PUT /{pageId}?baseRev=&order=&expectedPages=，raw PNG/JPEG），DELETE /{pageId}?baseRev=、PUT /order；GET /{pageId} 验证归属、冻结承诺和 SHA，no-store。旧计时记录无权威截止时钟不能收图。申论专用 S2 时钟只在默认关闭的专门 QA 入口验证。原稿存私有 BLOB/BYTEA，非普通题库文件接口。
- 专用 ZIP v1 Training:EnablePrivateAnswerPackages 默认关闭；GET /v1/private-answer-packages/status；POST /v1/private-answer-packages/export/{recordGid}/{questionGid}；POST /v1/private-answer-packages/preview 与 /import（raw application/zip，import 需 X-Private-Package-Sha256 确认）。只恢复同账号已有完全一致可信冻结页承诺的缺失字节；正常内容不覆盖、重复幂等、整批原子校验。跨账号ID映射及缺可信承诺的整历史迁移尚不允许，旧普通包显式拒绝而非悄悄丢原稿。
- S1/S2/S3/S4 与 G2/G3 的新 /v1/editor/essay-attempts、/v1/editor/papers/{paperGid}/essay、/v1/editor/questions/{gid}/scene 路径为兼容隔离 QA/editor 功能，配置开关默认关闭，不生成普通学习端别名、不自动开放训练。具体实现与验收见62。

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

[审计查询](../src/QBank.Server/Endpoints/Support/AuditEndpoints.cs) 使用 `GET /v1/audit`，按账号过滤，可传 `entity` 和 `action`。`cursor` 为上一页末行 ID，`limit` 默认 100，取值 1 到 500。响应包含 `items`、`nextCursor` 和 `hasMore`。

[限流器](../src/QBank.Server.Core/Http/RateLimits.cs) 按进程内固定分钟窗口计数。读请求每分钟 600 次，写请求 120 次，同步推送和检索各 60 次。触发限流时检查 HTTP 429 与 `error.details.retryAfterSec`。

## 14 版本与兼容

请求中的版本字段用途各异。题目更新核对实体 `rev`，工作集使用 `cursor`，导入确认使用任务 `updatedAt`。新增枚举时，检查 [共享契约](../tools/contracts/)、服务端、前端和 Android 消费逻辑。旧手机 MCP 工程的校验规则与当前服务端分开维护。

## 15 契约测试

服务端用例位于 [QBank.Server.ContractTests](../tests/QBank.Server.ContractTests/)。修改导入时查 `ImportCommitTests` 和 `ImportFormatE2ETests`，修改评分时查 `GradingHttpTests` 和 `ManualGradingTests`。前端、共享契约与旧 MCP 工程分别运行各自的测试，命令见 [构建与测试](06-构建与测试.md#自动化测试)。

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

## M1 个人学习独立同步（V1.X）

- `GET /v1/sync/status` 新增 `studyFeatures: {scope:"study-v1", schemaVersions:[1], entities:["calc_session"]}`。无此字段的旧服务继续支持旧接口，新学习数据本机保留。
- `GET /v1/sync/changes?scope=study-v1&expand=true&limit=200&cursor=0` 在分页前过滤学习实体，`nextCursor` 独立；不传 scope 的旧通道看不到学习实体，旧状态的 latestSeq 同样排除新增实体。
- `POST /v1/sync/push` 仍使用 results 按 index 返回，固定批次使用持久的 `Idempotency-Key` 及设备标识。学习批次以账号隔离，复用键但改变包返回 `IDEMPOTENCY_KEY_REUSED`；同 gid 同内容返回原修订和序号，异内容返回 `IMMUTABLE_SESSION`；墓碑拦截旧创建 `STUDY_SESSION_DELETED`。无效字段为 `VALIDATION_FAILED`，陈旧版本 conflict。
- `calc_session` payload 见 [JSON Schema](../tools/contracts/study-v1.schema.json) 与 [合成向量](../tools/contracts/study-vectors.json)。创建 baseRev=0，删除 op=upsert、payload 仅 schemaVersion 和 deletedAt，必须使用确认 rev。学习记录、变化、修订及收据均按当前认证账号隔离。
- `/v1/client/local-session` 本机宿主返回 accountId 和稳定 localSpaceId；中心端不注册此路由。计划、控时、辨析目前为保留合同，M1 不宣告支持，日汇总和导出作业不在此阶段上线。

### 2026-12-27 修订余项：学习端专用申论与跨中心签名原稿

以下均默认关闭，必须显式配置及按实际隔离验收开放，不使用正式数据测试。旧普通记录、通用同步、公开媒体和旧导入接口不因此获得新权限。

**S6 专用学习端**

- `GET /v1/client/essay-capabilities`：账号鉴权、no-store，`schemaVersion=1`、`scope=essay-training-v1`、`enabled`、`serverAuthority`，practice/simulation/privatePages/study/grading/recitation/statistics/studyAi 能力。旧服务器缺失或总门禁/任一基础子门禁关闭时，学习入口失败关闭。
- `Training:EnableEssayLearning` 默认 false；还明确要求 `EnableEssayConfigurationStorage`、`EnablePrivateAnswerPages`、`EnableEssayAttemptClock`、`EnableEssaySubmissionPreview`、`EnableEssayCatalogPreview`、`EnableEssayStudyPreview`、`EnableEssayGradingPreview`、`EnableEssayRecitationPreview` 同时开启。学习辅助 AI 另需 `EnableEssayStudyAiDispatch`，不因此默认外发或强制配置模型。
- `/v1/client/essay-attempts/...` 是显式专用路由组，复用 S2/S3/S4/S5 的所属账号、冻结配置、期限、原稿、修订、授权与候选范围校验；不是通用 editor 别名。总开关关停时禁止新的学习端预览/写入/入队，S4 子门禁关停才停止已明确授权的专用评分工作器。旧记录/同步路径不得读取 managed essay 私有内容。
- `GET /v1/client/essay-attempts/statistics` 返回 `schemaVersion`、`serverNow`、`modes[{mode,attempts,submitted,active}]` 与 `summary[{mode,questions,pending,confirmed,confirmedScore,confirmedFull,full}]`。仅确认的人评分计入 confirmedScore，不把建议分计入。
- Web 与本机桌面共享学习前端，但当前正式 Wails 只使用内嵌本机 SQLite；不得将不同中心误认成同一个数据源或自动转发本机凭据。

**签名原稿交换 v2（先恢复既有可信冻结记录）**

- `Training:EnablePrivateAnswerTransfers=false` 默认，同时要求私有原稿开关开启。GET `/v1/private-answer-transfers/status` 提供能力与限制；POST `/v1/private-answer-transfers/export/{recordGid}/{questionGid}`，JSON `{targetCenterId,targetAccountId}`；返回专用 ZIP 与完整 `X-Private-Package-Sha256`。POST `/preview` 和 `/import` 仅接受 raw application/zip，确认导入必须提供预检中的两个 SHA256：`X-Private-Package-Sha256` 与 `X-Private-Transfer-Commitment`，以及服务端 `X-Private-Transfer-Preview: previewToken`。HMAC票据绑定当前属主、包SHA、承诺、随机nonce与10min有效期，重启失效；`previewExpiresAt` 为 UTC 毫秒，`pages` 返回已验签的 pageId/order/sha256/contentType/byteLength/receivedAt。不自动重试、不仅核对文件名。已消费票据仅允许全部原图存在且严格一致的幂等读取，缺图须重新预检；未过期已用票据满1024个时429，不提前驱逐。GET `/provenance/{recordGid}/{questionGid}` 属主可读、no-store，停用交换后保留来源记录。
- 源/目标各自配置唯一 `Training:PrivateOriginalTransfer:CenterId`；源私钥 PEM 仅从安全服务配置获取（例如环境 secret `Training__PrivateOriginalTransfer__SigningPrivateKeyPem`），不写入仓库、日志或 ZIP。源 `Outgoing` 指定 SourceAccountId/TargetCenterId/TargetAccountId 精确映射，目标 `Incoming` 指定 SourceCenterId/SourceAccountId/TargetAccountId/SourcePublicKeyPem 独立可信公钥。目标不可从收到的包配置或信任密钥；通过独立可信渠道核对指纹。签名覆盖源/目标身份、冻结记录/题面/答案承诺、页序、时间及原始字节SHA256。
- 仅适用于目标已具备同一冻结记录身份、题面及答案指纹、已确认成绩或受到保护的待评状态。已有目标承诺时，仅补齐严格一致的缺失原图字节；缺承诺时必须经过可信签名并重新核验全部依赖。无效签名、错误目标/源映射、不同历史版本、冲突、部分或篡改包一律失败关闭；来源凭证单独保存，不误把源收件时间当作目标本地期限，不改变人工确认分或复核历史。重复原样可幂等，不允许把导入历史再次签发成另一来源。
- 本阶段**不等于空中心完整迁移**：需要冻结记录/题面、申论配置、原稿、成绩和复核历史的一体化可信包及目标依赖验证。旧普通学习备份/导入保护仍有效。在此之前不允许为迁移绕过保护或丢失原稿。同源 Web / 原生客户端优先，不扩大不必要的 CORS 授权。
**G7 专用本地模型候选**

- `Training:EnableVisualModelCandidates=false` 默认；单独 `Training:VisualModel:Endpoint`、`Training:VisualModel:Model`、可选 ApiKey。绝不复用或回退普通批改配置，只接受字面 `http://127.0.0.1:<port>`（port≥1024、`/v1/chat/completions` 或 `/chat/completions`），无代理、自动重定向、查询或凭据拼入 URL；单次20秒、128KiB 的响应上限。
- `GET /v1/editor/questions/{gid}/scene/model/info`，`POST .../preview`（questionRev/solidKind/scale），返回实际目标/模型/合成参数、授权token；`POST .../dispatch` 必须使用同范围未消费token，校验owner、源题修订/指纹、目标、模型、参数和配置，事务核销后才调用；模型失败或未知结果不自动重试，版本/配置变更不返回候选。
- 发送仅包含体型及尺度的合成建模指令，不发送题干、答案、材料、题目GID或账号。模型输出必须符合严格有限点坐标、三角面白名单；返回 `candidateOnly=true,publishAllowed=false,requiresHumanReview=true`，无保存/发布副作用。实际双库假模型与独立 Edge 验收确认取消0、明确授权1、重放拒绝、非法输出拒绝，真实外部模型未启用。
**普通完整答卷联合签名迁移 v3 / 权威来源快照 v2**

- 独立 Training:EnablePrivateRecordTransfers=false，须同时启用 EnablePrivateAnswerTransfers 和 EnablePrivateAnswerPages。GET /v1/private-record-transfers/status，POST /v1/private-record-transfers/export/{recordGid} JSON {targetCenterId,targetAccountId}，POST /v1/private-record-transfers/preview 与 /import raw application/zip。沿用之前明确预检的三确认字段（整包SHA、签名承诺SHA、短效预检票据），目标记录无或精确已迁入才可继续。预检同时给出 record/paper GID、题数/页数、逐页哈希及源目标身份、公钥指纹、正式 score/fullScore/待评题数、是否已导入。
- 窄协议只支持普通纯主观、不计时、完整纸卷（≤10题、≤40页），目标已拥有严格匹配的已发布可下载纸卷、全部历史题和题Rev/满分；源签名覆盖整份记录、题项/题面快照、答案、当前可信人工修订证明或待评0分状态、全部冻结原稿manifest/顺序/逐页原SHA。签名凭证与原日期保留，不伪造本地历史审核事件、不自动评分；单事务新建完整记录、题面/答案/原稿及来源凭证，发布常规同步变更供目标端读取。不同源目标、公钥、来源Revision、题纸卷内容、整包、墓碑/孤儿/已有不同记录、计时/复杂rubric/AI建议/媒体/managed essay等拒绝；不把其他卷或缺页结果悄悄忽略。该协议不支持导入没有匹配题库的完全空中心，也不承诺迁移所有题型。
- 新 online P2 GET /v1/private-answer-pages/status 提供 privateSnapshotVersion:2（authoritativeSnapshotVersion 同义）；新普通未完成 private-paper 的 record_item 同步可显式送 privateSnapshotVersion:2,sourceQuestionRev:<真实下载题Rev> 及已有题面内容。仅在开关启用、属主/题卷/题真实Rev/核心语义/有序选择与上传内容一致时，从真实服务题冻结规范 question DTO 和来源Rev，回执 result.value / GET record.items 提供规范 contentFingerprint、privateSnapshotVersion、sourceQuestionRev；GET record 还区分 item/answer.snapshotFingerprint 的语义指纹和 answer.snapshotContentDigest/manifest.questionFingerprint 的完整快照字节摘要，两者不可混淆。旧服务无能力与旧源Rev0保持原有安全作答，版本不可猜测，不合并到新记录证据，不改历史；新端缺真实下载源Rev失败关闭/提示重新下载。旧备份路径不能绕过 opt-in 门禁。
- Web 最新权威 producer 从真实下载题 DTO 保留题Rev/所属卷，新 capability 高可信冻结才用，旧路径不擅自升级。Android 旧下载模型没有持久化真实题Rev，暂不生成该声明；后续需新 schema 和下载/会话快照的原子证据存储，不使用 sync Rev/paper contentRev 代替。

**G6/G7 静态网格独立人工复核与冻结**

- Training:EnableVisualSceneStorage 和 Training:EnableVisualMeshSceneStorage 均需显式 true，默认false。沿用私有场景 /v1/editor/questions/{gid}/scene/static-mesh/draft、/publish；独立 POST /v1/editor/questions/{gid}/scene/static-mesh/review，明确 schemaVersion/baseQuestionRev/baseQuestionFingerprint/baseDraftRev/meshHash/reviewNote/confirmed。
- 新草稿/任何人工修改均未复核；服务器仅在 owner、准确题版/草稿CAS和网格SHA一致时生成独立人工复核信息并递增修订，且新保存使旧复核失效。复核后才能另行明确冻结，历史不可修改；伪造 review/data、外部资源、非法网格拒绝，已冻结旧版不被当前题更新覆盖。模型候选依然不自动存储或发布；静态网格学习端尚不开放。

### 2026-12-27 08:00 下一轮：权威题面、签名混合迁移及学习回放

- 私有原稿能力公布 `privateSnapshotVersion=2` 与 `authoritativeSnapshotQuestionTypes`。新 Android 下载端 v34 独立保存题源真实 rev、规范 DTO 与本地题面摘要，并按中心/账号/卷/题隔离；创建草稿时在同一事务冻结全部权威证据。旧记录和缺少真实证据的下载不能通过猜测 rev 升级；仍支持既有普通流程，禁止生成虚假的新权威快照。
- 普通不限时纯主观 v3 的 URL 不变；v4 另用 `/v1/private-mixed-record-transfers/{status,export/{recordGid},preview,import}`，须同时满足 `Training:EnablePrivateAnswerPages`、`Training:EnablePrivateAnswerTransfers`、独立默认关闭的 `Training:EnablePrivateMixedRecordTransfers`。混合仅支持至少一主观题和单选/多选/判断（judge 或 truefalse），客观分必须有服务端自动或人工正式评分证据，web_self 不可直接签出。精确同卷、源公钥固定/账号映射、完整页、冻结 SHA、预检票据与三确认请求头约束保留；不支持计时、managed essay、题面媒体、复杂 rubric、AI建议、修改/覆盖目标历史。新目标只创建一个完整记录，不回放模型或评分。v1–v3兼容不变。
- 申论专用能力新增 `recitationQueue`；`GET /v1/client/essay-attempts/recitation-queue?limit=&afterDue=&afterGid=` 仅当前账号、已提交、冻结配置一致且到期已入队摘录，按到期时间与 GID 稳定游标分页；学习辅助笔记仍按修订 CAS，迟到模型建议不得覆盖新版本。私有原稿收件必须验证真实 SHA/服务端 GET 回读，未知收件结果必须先核对后提交。
- 历史学习回放 `GET /v1/visual-scene-review/status` 在 `Training:EnableVisualSceneReview` 和独立默认关闭 `Training:EnableVisualMeshSceneReview` 同时开启才公布 static-mesh；`GET /v1/records/{recordGid}/questions/{questionGid}/visual-scene/static-mesh` 仅历史已交记录精确题版、冻结题面摘要、按时冻结人工复核、场景及网格 SHA 一致时读取。静态网格可在符合约束的已冻结历史里只读旋转/正交查看，不能重新学习当前题、实时修改或自动发布。旧 cube-net 合同不变。


### 2026-12-27 09:15 原生权威签名来源补充

新增独立默认关闭的 Training:EnablePrivateAndroidAuthoritativeRecordTransfers：普通不限时 v3/v4 源及目标分别需要开启才准入严格 Android v34 权威格式；status 公布 supportsAndroidAuthoritativeSource。要求 canonical android-private UUID 会话标识、真实空 submissionId（不造新值）、精确 privatePaper=true/privateSnapshotVersion=2 及全卷题GID顺序，真实四字段 settings、每题来源修订及冻结完整性。旧Web已支持的合法元数据不受额外gate影响；旧Rev0、错证、未冻结、缺页等仍严格拒绝。普通计时没有服务端权威截止证据，收图及可信重签的计时/矛盾时长预检拒绝；status显式 supportsTimedOrdinary=false。managed、题面复杂媒体、rubric及AI建议仍未支持。本轮SQLite/PG18.7定向8/8（Web v3/v4、Native v3/v4 正反证据），零失败/跳过。


09:50 原生客户端真实补验：Android 实际系统签出并以同一ZIP导入独立目标（原生v34的合成权威源；v4 4题6/26待评1，源committed rev3）。目标取消0、确认1，同记录全4答及原稿SHA，精确重开预检已存在、禁止重复且无写。实际旧Downloads提供者未授权，用户明确同意备用 MediaStore 下载目录保存（16MiB上限、纯内存待发、无额外权限和自动重发）；后来有授权的系统共享文件提供者保存亦通过。正式双门禁仍关闭。


### 2026-12-27 10:05 原生混合实际生产及复杂空间呈现

普通不限时 P2 权威v2能力不变；新增独立Android端默认关闭 private_mixed_practice_native_enabled。仅支持真实下载且全卷冻结、至少一主观题、一客观单/多/判断题，整卷顺序与题源修订严格核对；主观实际原稿独立收件，客观选答无图入口，完整原稿/无待发才交卷；本地暂计不伪造中心 gradingSource，明确 /v1/grading/records/{gid}/run 确定性正式评分后才可走既有v4签出。真实原生GID 429ba9e3-21dd-446c-bf56-5c285f6b63a3，四题源rev1，实际中心6/26；真实API正式判分与独立目标v4签名迁移通过，源目标rev3与四答/原稿一致，无模型。普通限时、复杂rubric等仍不扩大允许范围。

复杂空间历史回放API、人工复核、题版及SHA、冻结先于交卷、默认门禁不变。Web/桌面只在闭合简单正交凹柱（双层匹配/双盖完整/各侧墙闭合/深度可排序）与原凸体证明通过时提供实体呈现；开放、孔洞、任意非正交凹壳、材质/外部GLB、模糊深度回线框。真实Edge和Wails已核对上述行为，不改变服务端准入。


10:34 补验：第二份真实原生混合GID 624da586-0f37-42fa-8283-e6c1c60f4e0b 由实际Android作答/重开恢复，确认交卷及实际原生报告→明确中心正式判分6/26后，用原生客户端真实签出同包 SHA d254c064…d85d9。独立目标预检不写、确认新增一条、重复只读、原稿/冻结源及全部四答相同；源目标rev3，模型0。原生专用申论已收件页采用既有 DELETE/PUT order 原子修订CAS、同一账号与冻结保护；实际MuMu1编辑/冻结原件查看、严格60s两项通过，冻结后编辑409。原生/Edge/真实Wails凸体与闭合正交凹柱呈现一致，无历史准入扩展。

### 2026-12-27 14:38 非正交凹直柱客户端补验

服务端静态网格权威历史题版、SHA及人工核对、门禁、冻结资料合同均不变。Android/Web/Wails 三端仅增加严格闭合的同环平行双层、斜边凹直柱实体证明，完整盖面和侧面、近接触拒绝、深度端点一致才消隐。开放/孔洞/任意偏移层/自交/不可靠深度与材质继续回原线框；三端实测0历史/业务写。原生十题不限时权威混合卷原图实际丢回执重连，首PUT实际一次、第二原稿一次，正式判分一次；签名v4独立目标幂等无重复，模型0。详 docs/62 第10节，默认门禁不变。
### 2026-12-27 申论同账号三端联合验收

同一隔离 Wails 内嵌 SQLite 中心，真实 Edge、Android MuMu1、Windows Wails 共用合成 owner 和 record GID；Web 写入文字后桌面实际写入新版本，原生本机草稿 CAS 冲突、核对重绑后重新确认保存。Android 系统选图明确上传两页，交卷后冻结清单、原稿 SHA256 一致；桌面人工确认 13.5/20 后两端读取。S3 选段笔记 rev1→2→3，S5 冻结材料两种来源独立卡片、Android again 仍即时到期（reviewCount +1），Wails known 两次后到期 0，Edge 读回。独立合成库仅 1 次尝试/记录/答案、2 卡、1 人工评分修订、0 AI 授权和任务。申论契约定向 13 通过、7 显式跳过（未启用额外环境）；未宣称本轮三端 PostgreSQL 联合通过。运行门禁未变。

重跑发现并修复 Android 原稿上传确认与2秒轮询竞争；确认停留2300ms后再发送的两页真实验收及 S3/S5 完整回归均通过，新合成 GID 9a75e945-756a-4f6d-bbad-6bad0e1af9f2，人工评分13.5/20、笔记v3、两卡到期0，零模型/重复记录。


#### 2026-12-27 严格模拟三端联合收件验证

同一隔离 SQLite 中心/同账户/同 GID（9801049e-3464-4e9e-a55a-3a91f562fcd0），Android实际发起60秒整卷，Edge与Wails先后实际收件，Android确认第一题原稿。T+1.064s 中心冻结；第二题未收件页不计入答卷，迟到 PUT 与 DELETE 均409；第一题页与 frozenAnswerRev=1 不变。实际三端打开冻结原图，只读核验 records=1、attempts=1、answers=2、AI授权/作业0。未扩大契约、门禁、正式库或 PostgreSQL 验收范围。


#### 2026-12-27 多来源、跨答卷到期队列真实分页

隔离合成中心/同账号：真实 Edge/Wails/Android 创建三张人工确认评语摘录（含同题评语rev2→rev3及另一答卷），旧卡正文/摘要/版本不变，旧来源新创建409，精确重放无新增。其余30张由合成 API 规模种子从两个真实冻结材料段生成。三端实际 keyset 30+3/30+2，逐项核对唯一GID与有序笔记；已记住精确次日，再练一次仍即时到期。库2答卷、2尝试、33卡、AI授权/作业0。本轮不扩大 API、生产门禁或正式库范围。


严格计时补验：真实 Edge/Wails 分别在只读轮询请求暂停期间明确保存文字，中心仍独立收件，轮询旧回执不影响 CAS。三端实际同GID 0d25ba0e-b3ae-42fb-b322-b9ab331ae92f 于截止后冻结，迟到 PUT/DELETE 409，未收到原稿不计，冻结已收原稿版次与SHA不变。无契约/时钟/门禁变更。


### 2026-12-27 19:41 原生纯主观 v3 迁移补验

Android v3 原生独立客户端补齐：复用签名交换界面及有界内存读取，另设 private_subjective_transfer_native_enabled（默认 false），使用 /v1/private-record-transfers 独立能力，确认 schema=3、pure-subjective-only、requiresServerGradeEvidence=false；v3 预检既有响应无 questions，按完整连续原稿组核对全部题数，不混用 v4。签出需 Android 权威源门禁，导入需独立服务端 v3 门禁、固定源公钥/明确账号映射、精确题卷、整包 SHA、冻结承诺与预检票据。v4、计时及其他拒绝边界不变；不自动评分或重发。


### 2026-12-27 20:39 大包安全流式基础

大包流式审计（20:39）：现有 v3/v4 服务端 101 MiB 归档上限（100 MiB 原稿+1 MiB包开销）不等于真正流式解析。请求端按64KiB读取但累积 MemoryStream 再 ToArray；PrivateAnswerPackage 的严格中央目录/本地头解析接受 byte[]，每页解析后保留原稿字节；整卷导出同样先收集 raw 页列表再生成完整 ZIP。后续须独立默认关闭的大包能力、全局内存/并发及临时空间预算、严格可寻址加密暂存与逐页验证/原子写入，保持现有 SHA、冻结承诺、固定源公钥、owner锁、票据、解压预算及幂等语义。此轮不扩大任何中心端点或正式能力。
