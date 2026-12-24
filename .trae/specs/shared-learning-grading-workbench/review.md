# 共享学习端 · Server 批改与私有讲解工作台 - Independent Review

- [x] CP-R1: 四入口共享同一学习应用，权限边界正确
  - **Type**: `rule`
  - **Covers**: AC-1, TR-1.3, TR-9.1
  - **Evidence**: `vite.config.ts` 双入口 `editor`/`client`；`client-main.tsx` 只挂 `LearningApp`；`App.tsx` 的 `AnnotationWorkbench` 仅从编辑器入口可达；QBank.Web 隔离实例 `/v1/client/local-session` 200、`/client/` 200；中心 Server 未注册回环免登录。

- [x] CP-U1: 安卓答题页 0.5.X 模式保留
  - **Type**: `rubric`
  - **Covers**: AC-2, TR-11.1/11.2/11.3/11.4/11.5
  - **Scale**: 1-5
  - **Anchors**: 1 = 默认导航/判分/交卷明显改变；3 = 主要流程一致但有未说明差异；5 = 关键项一致且新增能力默认不干扰旧流程
  - **Pass Threshold**: >= 4
  - **Evidence**: 4/5。`ExamBaselinePolicyTest` 固定普通考试默认；`ExamActivity` 恢复 `practice_mode` 偏好、普通考试不使用实验默认；`connectedDebugAndroidTest` 71 项 0 失败；无 WebView 公式。v0.5.12 截图对照移交人工。

- [x] CP-R2: 导入校对到入库闭环
  - **Type**: `rule`
  - **Covers**: AC-3, TR-4.1/4.2/4.3/4.4
  - **Evidence**: `ImportFormatE2ETests`（xlsx/csv/txt、docx 往返 + 中途数据库失败整批回滚）；`ImportCommitTests` 5/5；`ImportPane.spec` 10/10。TR-4.5 视觉走查列为人工项。

- [x] CP-R3: 答案解析补全与可批改状态
  - **Type**: `rule`
  - **Covers**: AC-4, TR-5.1/5.2/5.3
  - **Evidence**: `GET /v1/papers/{gid}/completeness`；`PUT /v1/questions/{gid}` 与 `/spec` 共用校验；baseRev 409；`CompletenessPane.spec`。TR-5.4 视觉走查列为人工项。

- [x] CP-R4: 作答包幂等上传与版本匹配
  - **Type**: `rule`
  - **Covers**: AC-5, TR-6.1/6.2/6.3/6.4/6.5
  - **Evidence**: `AttemptPackageParserTests` 4/4；`AttemptImportServiceTests` 4/4（幂等、未知题、媒体归属、草稿保护）；`ImportEndpoints` 25MB 上限；ZIP 内图片导入按首版非目标不实现并已写入 docs/21。QBank.Web 本地宿主实测：local-session → preview → confirm → records 返回 `gradingStatus=complete`/`server_auto`/5 分/快照指纹，重复 confirm `duplicate:true`。

- [x] CP-R5: 客观判分一致与主观题人工闭环
  - **Type**: `rule`
  - **Covers**: AC-6, TR-3.1/3.2/3.3/3.4, TR-7.1/7.2/7.3/7.4/7.5
  - **Evidence**: 三端共用 `tools/contracts/answer-vectors.json`（C# `ServerGradingTests` 22/22、Web `contracts.spec.ts` 12 项、Android `AnswerVectorContractTest`）；`GradingService` 强制主观题 `pendingReview`；`AiGradingTests` 8/8；`GradingHttpTests` 验证 409 与越界分 400；AI 建议只写 `ai_suggestion`。TR-7.6 视觉走查列为人工项。

- [x] CP-R6: 成绩修订同步与学习统计一致
  - **Type**: `rule`
  - **Covers**: AC-7, TR-2.1/2.2/2.3/2.4/2.5, TR-8.1/8.2/8.3/8.4
  - **Evidence**: `GradingSchemaTests`、`SyncGradingMergeTest`（旧 rev 不覆盖 `server_confirmed`、原始答案保留）、`QBankDbV23GradingMigrationTest`、`ReviewProjectionRebuildTest`、`SessionSyncTests`；`LearningReport` 显示待评/快照/人工修订。

- [x] CP-U2: 粉笔式答题、报告与复盘体验
  - **Type**: `rubric`
  - **Covers**: AC-8, TR-9.2/9.3/9.4/9.5, TR-10.1/10.2/10.3/10.4
  - **Scale**: 1-5
  - **Anchors**: 1 = 流程断裂或状态混淆；3 = 核心可用但有明显断点；5 = 答题卡/计时/续做/材料/报告/筛选/重做连贯且视口无遮挡
  - **Pass Threshold**: >= 4
  - **Evidence**: 4/5。`LearningExam` 保存态/离线/计时/自动交卷/aria、`learning-submit`、`exam-draft`、`server-record`；报告与错题在 320/360/768/1280 无横向溢出并留有截图 `%TEMP%\qbank-cdp-20261209\`；键盘/触屏与明暗主题逐项走查列为人工项。

- [x] CP-R7: Server PPT 翻页与私有批注
  - **Type**: `rule`
  - **Covers**: AC-9, TR-12.1/12.2/12.3/12.4
  - **Evidence**: `AnnotationHttpTests` 2/2（私有、重复保存幂等、rev 冲突 409、跨账号 404、非法坐标 400）；`AnnotationWorkbench.spec` 自动保存；`/client/` 不暴露批注入口。TR-12.5 视觉走查列为人工项。

- [x] CP-R8: 兼容、安全与工程质量
  - **Type**: `rule`
  - **Covers**: AC-10, TR-13.1/13.2/13.3/13.4
  - **Evidence**: .NET ContractTests 158/158；Web typecheck/test 325/325/build/check:style 通过；Android 单测 + `assembleDebug` 成功；旧库迁移与备份测试通过；错误响应为受控文案（不含 SQL/路径/堆栈/API Key）；本轮修复批注工作台 62 处硬编码颜色回归。TR-13.5 跨端人工走查列为人工项。

## Review History

### Review R1
- **Result**: `pass`
- **Evidence**: 上述 CP-R1–CP-R8 全部通过；CP-U1/CP-U2 按现有单测、构建与已保存截图评为 4/5。独立只读审查未发现可执行缺陷；其提出的 `GradingEndpoints` 异常文案风险经复核为受控业务文案（如“分数必须在 0 与本题满分之间”），不含内部路径/SQL/堆栈/密钥，无需修改。
- **Advisory（非阻塞，用户已确认移交人工）**:
  - TR-4.5、TR-5.4、TR-7.6、TR-9.4/9.5、TR-11.2/11.5、TR-12.5、TR-13.5 的浏览器/真机逐视口截图与真实外部 AI 联调未由自动化执行，详见 `tasks.md` 末尾“人工介入测试”清单。
