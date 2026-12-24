# 共享契约兼容映射（Task 1）

## 1. 四个学习入口

| 入口 | 托管/入口 | 会话 | 编辑与工作台边界 |
|---|---|---|---|
| Desktop | Wails.Net 启动内嵌 QBank.Web，打开 `baseUrl + "/client/"` | 仅本机回环 `MapLocalSessionEndpoints()` | 不显示导入/批改/讲解管理；“题库管理”可由用户主动进入 `/web/` |
| Web Client | 静态构建 `client.html` → `/client/`，API 指向同源 QBank.Web/中心 Server | 本地回环自动会话或 Server 登录 | 同一 `client-main.tsx`、`FullView client:true`、`CLIENT_PANES` |
| QBank.Web | `WebClientApp` 映射 Client + Editor + LocalSession，`UseWebEditor(assetsPath)` | 有回环免登录；不可被中心复用 | 学习与管理是不同入口，不把编辑组件挂进 client 路由 |
| 中心 QBank.Server | `Program.cs` 映射 Client + Editor，`UseWebEditor()` | 仅账号 Bearer；**不映射** LocalSession | 同一份学习构建；Task 4+ 的导入/批改和 Task 12 讲解只进 `/web/` 管理端 |

`vite.config.ts` 只有 `editor` 与 `client` 两个输入；两者共享题型、判分、记录、复习组件。验收所说“不依赖编辑 chunks”指学习首屏不同时加载编辑器入口，并不禁止共享题目展示模块；实施 Task 9 时需检查实际产物依赖，避免把管理页状态和额外大依赖带入首屏。

## 2. 作答包与旧记录

| 新概念/字段 | 旧来源 | 兼容规则 |
|---|---|---|
| `schemaVersion=1`, `submissionId` | 旧客户端没有 | 新包必填；网络重试用同一 id。旧 `/v1/records` 不强行伪造该字段，继续走原同步幂等 |
| `record.recordGid` | `RecordRow.Gid` / Android 本地稳定 gid | 必填；与 `clientSessionId` 一起用于去重，不能每次导入新建 gid |
| `record.status=done/ongoing` | `RecordRow.Status`；Android `done/ongoing/abandoned` | 只有 `done` 且显式提交进入正式批改；`ongoing` 只更新草稿，不覆盖已确认成绩 |
| `record.paperGid` | 旧记录可能只有本地 `paperId` 或 `paperName` | 优先 gid；仅有本地 id 时由所属账号/设备映射，无法唯一匹配则预览要求选择试卷，不猜 |
| `answers[].questionGid` | `RecordAnswerRow.QuestionId` / `record_items.question_id` / 题号 | 先 gid，再快照中的稳定题号；本地数字 id 不得跨设备直接当服务端题 id |
| `answerState` | `answer_state_json`；旧客户端为空 | 判分主输入；缺失时由 `userAnswer` 按现有规则转换，无法结构化的答案保留原文并人工处理 |
| `userAnswer` | `RecordAnswerRow.UserAnswer` | 只作兼容文本/展示；任何批改不得改写 |
| `position` | `RecordItemRow.Position` | 从 0 开始；同卷重复题以 questionGid + position 消歧 |
| `questionSnapshots` | 旧包/旧记录无 | 可空；新记录冻结完整题目。旧记录无快照时不用新答案直接改判 |
| `clientResult` | 旧记录 `earned/correct/...` | 仅作迁移参考，不是 Server 最终成绩；缺标准答案/题目版本缺失时保留并标记核对 |
| `attachments` | 无统一合同 | 可选，首版只作人工证据；必须校验路径、哈希、大小、媒体归属，不做 OCR |

未知顶层/题目字段允许保留，以便向前兼容；未知 `answerState.kind`、未知题型或无法恢复的映射进入问题清单，不得静默丢弃或判对。

## 3. 成绩状态术语

| 展示术语 | 现有持久化映射 | 含义 |
|---|---|---|
| `provisional` | 已交卷但存在缺答案 `pending=true`，或旧记录无完整评分 | 当前分数仅供参考，仍有待补答案/核对项；不是最终成绩 |
| `pending_review` | `gradingStatus=pending_review`；题目 `pendingReview=true/reviewStatus=pending_review` | 主观题或不可自动判定题等待人工；未确认的 0 分不是答错 |
| `pending_key` | 题目 `pending=true`；Android `status=pending_key` | 缺标准答案/评分规格，需补答案或人工核对；与主观待评分开 |
| `complete` | `gradingStatus=complete`，无待评/待键题 | 评分流程完成；不代表所有题都正确 |
| `server_confirmed` | 新增成绩来源 + 更高 record/answer rev；人工 `reviewStatus=confirmed` | Server 已确认的最终/当前有效成绩；旧客户端自评不得覆盖 |
| `revised` | 新增 grading revision 历史 | 成绩曾被人工修改；当前值仍存于原记录/答案，历史只追加 |

`not_required` 继续用于无需评分的背题等场景；`reviewStatus=confirmed` 只表示该题人工确认，不能在还有其他待评题时把整条记录标成 `complete`。正确率/得分率的分母须排除 `pending=true` 的缺标准答案题；`pendingReview` 单独计数，不能简单并入答错。

## 4. AI、上传限制与账号

- 当前 Server/QBank.Web 没有可复用的服务端 AI 配置或 `IAiGrader`；Android 的 AI 设置不能当作 Server 密钥来源。Task 7 新增管理员配置（建议 `Ai:BaseUrl/Model/ApiKey/TimeoutSeconds`），默认空 = 未配置、直接人工。不得读取本机真实密钥写入测试或文档。
- 现有 `Api.MaxJsonBytes=25 MiB`、`MaxZipBytes=50 MiB`、`MaxFileBytes=25 MiB`，Kestrel 已使用 Zip 上限。作答包沿用并增加答案数/附件数/解压后总量限制；预览请求与确认请求都必须重新鉴权和校验。
- 首版数据归属为当前账号。本地回环自动会话只在 QBank.Web/Desktop 注册；中心 Server 不注册。所有跨账号访问统一拒绝，不因为知道 recordGid/importId/annotationId 就放行。

## 5. Task 1 证据与遗留

- Android 对照清单：`android-baseline.md`（20 项，静态 Git 对照，非真机证据）。Task 11 必须处理其中 A05/A11/A12/A14/A16/A19 的差异或记录经用户批准的保留理由；报告/错题文件不在冻结范围。
- 共享合同：`attempt-package.schema.json`、`attempt-package-vectors.json`、既有 `answer-vectors.json`。`npm test` 15/15 通过；.NET ContractTests 88/88 通过。
- 现有答案向量已覆盖 single/multi/uncertain/judge/fill/match/order/subjective 和 pending_key；Task 3 需补未答、错误、部分分、非法配置和记录汇总向量。
- 未执行：四入口浏览器实测、Android 真机走查、AI 外部服务调用。它们分别留给 Task 9/11/7，不能在 Task 1 标记完成。
