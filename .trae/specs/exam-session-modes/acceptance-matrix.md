# 验收矩阵（AC-S1 ~ AC-S15）

> 只列可复跑的命令、测试名与已保存证据。证据强度：**强** = 自动测试直接断言；**中** = 契约/代码审计 + 邻近测试；**弱** = 仅界面截图或人工走查，发布前需补。

| AC | 关键实现 | 测试 / 命令 | 证据 | 强度 |
|---|---|---|---|---|
| S1 卷种元数据与组合筛选 | `PaperKind`、`PaperFilter/queryPapers`、Server `papers.source_kind` 等、Web 来源信息面板、Excel 模板可选列 | `PaperMetadataQueryTest`（SQL 手工结果对照、旧卷 OTHER、改元数据不动题目/成绩）；`QBank.Server.ContractTests.PaperMetadataTests`；Web `sheetSchema` / `importx.spec.ts` | [tasks.md Task 2](tasks.md) | 强 |
| S2 六种开考模板行为一致 | `engine/SessionPolicy.kt`、`tools/webeditor/src/session.ts`、`ExamActivity` 入口解析 | `SessionPolicyTest`（七模板 × 计时 × 顺序 × launchDefaults）；Web `session.spec.ts`；`SessionRepositoryTest` | [tasks.md Task 4](tasks.md) | 强 |
| S3 动态题集快照与来源追踪 | `session_items`、`SessionRepository.createSession`、Web `collectReviewQuestions` → `startExam` | `SessionRepositoryTest`（去重/排序/停用题可读/放弃）；Web `review.spec.ts` 集合覆盖；`QBankDbV21SessionMigrationTest` | [tasks.md Task 3/8](tasks.md) | 强 |
| S4 多空/配对/排序/主观触屏闭环 | `Judge.kt`、`ExamActivity` 结构化作答、Web `exam.ts`、评分台 | Android `JudgeTest`、`StructuredAnswerTouchTest`（真实点按/旋转/清除）；Web `exam.spec.ts`、`answer-vectors.json` 三端 | [android-instrumented.json](evidence/android-instrumented.json) | 强 |
| S5 草稿隔离、崩溃恢复与旧进度迁移 | `draft_answers`、`SessionDraftTest`、`QBankDb` v21/v22、`ExamActivity` 500ms 防抖 | `SessionDraftTest`；`QBankDbV21SessionMigrationTest`；`DraftStrictModeTest`（5000 字 + 交卷 StrictMode 0 违规） | [draft-strictmode.json](evidence/draft-strictmode.json) | 强 |
| S6 跨设备草稿冲突可处理 | Web 逐题「保留本机 / 使用云端」；Android 本机优先（保留 dirty，以云端 rev 为新基线后重推） | `SessionSyncTests`（两客户端合并、409、use_local/use_cloud、幂等）；`SyncPayloadTest`（dirty 不被云端覆盖）；Web `server-record.spec.ts` | [ongoing-record.json](evidence/ongoing-record.json)、[draft-sync.json](evidence/draft-sync.json) | 强（未用第二台物理设备） |
| S7 待评/缺答案/未答不进错题 | `wrongQuestionIds(includePartial)`、Web `review.ts` 过滤 | Web `review.spec.ts`（pending/blank/背题排除）；Android `SessionRepositoryTest` | [tasks.md Task 8](tasks.md) | 强 |
| S8 间隔复习与撤回重建 | `ReviewScheduler`、`review_events/state`、复习中心五视图 | `ReviewVectorContractTest`；Web `review.spec.ts`（12 向量、乱序、撤回、DST）；`ReviewProjectionRebuildTest`（坏投影纠正 + 幂等） | [tasks.md Task 9](tasks.md) | 强 |
| S9 历史成绩与内容变更隔离 | `content_fingerprint`、报告只读历史结果 | `SessionFingerprintTest`；`ReportActivity` 指纹提示；`SubmissionAtomicityTest` | [android-instrumented.json](evidence/android-instrumented.json) | 强 |
| S10 三端契约一致与旧端降级 | `tools/contracts`、Android/Server 契约解析、Web 降级提示 | contracts 9 项；`AnswerVectorContractTest`；`SessionContractTest`；Server 71 项；新增旧客户端默认值测试与统一异常出口测试 | [task10-audit.json](evidence/task10-audit.json) | 强 |
| S11 备份、恢复与同步幂等 | `BackupArchive` manifest contractVersion + 表计数、恢复后重建投影、sync push 幂等 | `BackupArchiveTest`、`BackupInstallTest`、`SessionSyncTests`、`ReviewProjectionRebuildTest` | [android-instrumented.json](evidence/android-instrumented.json) | 强 |
| S12 全触屏、响应式与可访问性 | 44/48dp 点击区、配对/排序按钮化、软键盘回滚、容器查询 | Playwright 4 档视口 + 13 次 axe 0 违规 + 软键盘；`StructuredAnswerTouchTest`；`FlowVisualEvidenceTest` | [browser-evidence.json](evidence/browser-evidence.json)、[keyboard-360.json](evidence/keyboard-360.json)、[android-screens](evidence/android-screens) | 强（Android TalkBack 未单独走查） |
| S13 性能与可靠性 | 切题 P95、讲解切步、复习查询、草稿保存、交卷耗时 | `ExamSwitchPerformanceTest` p50 64 / p95 174 / max 205ms；`LessonPerformanceTest` p95 32ms；`ReviewQueryPerformanceTest` 1000 题 due 2 / wrong 3 / review 2ms；`DraftStrictModeTest` 74ms 且 0 主线程写库 | [draft-strictmode.json](evidence/draft-strictmode.json)、[review-query-performance.json](evidence/review-query-performance.json) | 强 |
| S14 界面与信息架构质量 | 开考面板、复习中心、报告导出、来源信息、空态 | Web 编辑器/开考/复习/报告 1280/768/360/320 截图；Android 手机/平板/320dp 的考试/解析/讲解/报告/复习截图 | [evidence](evidence/)、[android-screens](evidence/android-screens) | 中（视觉人工复核，无自动像素基线） |
| S15 无游戏化与隐私边界 | 无打卡/积分/排行榜；服务端无请求体日志；审计仅元数据；MCP 无改分工具；500 只回固定文案 + requestId | 代码审计 + `task10-audit.json`；`UnifiedExceptionMiddlewareTests`（异常消息/SQL/密钥/路径不出现在响应）；`ReviewPane.spec.tsx` 空态；MCP 工具清单 | [task10-audit.json](evidence/task10-audit.json) | 强 |

## 复跑命令

```powershell
# Android 单测 / 仪器（需启动 fenbi-test AVD）
.\gradlew.bat :app:testDebugUnitTest
.\gradlew.bat :app:connectedDebugAndroidTest

# Server
dotnet test server\QBank.Server.ContractTests\QBank.Server.ContractTests.csproj

# Web / MCP / 共享契约
corepack pnpm test -- --run  # cwd: tools/webeditor
corepack pnpm typecheck       # cwd: tools/webeditor
corepack pnpm build           # cwd: tools/webeditor
corepack pnpm test -- --run  # cwd: tools/qbank-mcp
corepack pnpm test           # cwd: tools/contracts
```

## 未覆盖 / 发布前待办

- 第二台物理 Android 与浏览器同时在线走查（当前用 Server/Web 测试等价覆盖）。
- Android TalkBack 全链路读屏走查（尺寸/对比度/触屏已覆盖）。

