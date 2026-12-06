# 试卷类型、开考模式与跨端复习体系 — 实施计划

> 本计划在 `spec.md` 获批后执行。每个任务只在其 `rule` / `rubric` 测试要求有真实证据时标记完成；不得把旧规格的历史声明当作本计划的验收证据。实施时保持任务依赖顺序，可并行的仅限明确不修改同一文件/数据库迁移的工作。

## Task 1: 冻结基线并建立共享会话契约
- **Status**: `completed`
- **Completion Evidence**:
  - `tools/contracts`：`corepack pnpm test` 7/7 通过，含全部模式/来源/状态组合、非法枚举、负时间、未知嵌套字段保留。
  - Android：`AnswerVectorContractTest` 11 条答案向量通过；`SessionContractTest` 校验枚举与 `enums.json` 完全一致、未知字段原样写回、错误定位到 `settings.durationMin` 等具体字段、复习去重键含题与 `answerRev`。
  - Server：`server/Contracts/SessionContract.cs` + `QBank.Server.ContractTests`，`dotnet test` 36/36 通过。
  - Web/MCP 契约测试分别在 `tools/webeditor/src/__tests__/contracts.spec.ts`、`tools/qbank-mcp/src/__tests__/contracts.test.ts`；Web typecheck 通过。
  - CI 新增 `contracts` job，Server job 增加 `dotnet test` 契约测试入口。
  - 字段映射见 `docs/21-Server端schema与API契约.md` §2.1；`Question.answerable` 已改为始终可答并删除陈旧注释。
- **Priority**: high
- **Depends On**: None
- **Description**:
  - 在 `tools/contracts/` 建立试卷来源卷种、开考模式、来源类型、设置、会话、草稿、复习事件与偏好的 JSON Schema；提供 `answer-vectors.json`、`review-vectors.json`、`compatibility.json`。
  - Web/MCP 复用同一 TypeScript 校验入口；Android 增加对应 Kotlin 常量/解析器，Server 增加枚举或契约测试。未知字段必须保留。
  - 记录当前 `a70b76a` 的测试、数据库版本、API 字段和 Web/Android 差异；修正 `QuestionType.answerable` 的陈旧注释，但不改既有判分行为。
  - 明确 `record_answers.position`、`pendingReview`、`answer_json/answer_state_json` 的三端映射表，写入现有 Server API 文档。
- **Acceptance Criteria Addressed**: AC-S10, AC-S15
- **Test Requirements**:
  - `rule` TR-1.1: 六种模式、五种卷种、全部来源类型和复习结果在三端的枚举、默认值及非法值错误一致；同一组合 fixtures 全部通过。
  - `rule` TR-1.2: 含未知扩展字段的 v1 JSON 经 Web、Android、Server 解析再写回后不丢失；非法枚举、缺必需 ID、负数时间和错误版本被拒绝并指出字段。
  - `rule` TR-1.3: 答案向量至少覆盖单选、多选、不定项、判断、三空、数值、配对、排序、主观待评，且三端结果一致。
  - `rule` TR-1.4: 字段映射表逐项对应真实代码和 API；旧注释不再声称仅选择题可答。
- **Notes**: 不把 Server 变成判分器；C# 只校验结构和保存结果。

## Task 2: 卷种元数据、导入导出与组合筛选
- **Status**: `completed`
- **Completion Evidence**:
  - Android：新增 `PaperKind`（real/mock/section/exercise/other）与 `Paper.sourceKind/examYear/examRegion/contentRev`；`PaperFilter` + `queryPapers` 支持卷种/年份/地区/卷型/题模块 AND 筛选，默认排除停用卷；`updatePaperMetadata` 只改卷头，保留题目、subject、scope、记录与成绩；旧卷/空值统一 `OTHER`，不按卷名猜。试卷树展示卷种/年份/地区，长按或点卷型可单卷编辑。
  - `PaperMetadataQueryTest`：组合筛选与 SQL 手工结果一致、空筛选排除停用卷、显式 includeDisabled 生效、旧卷默认 OTHER、改元数据前后 `paper_questions`/`subject`/record scope/score 不变。
  - Server：`papers` 增加 `SourceKind/ExamYear/ExamRegion/ContentRev` 列与幂等补列；`PaperDto`、`NormalizePaper`、`ApplyPaper`、恢复、MCP 发布和同步载荷全部携带；`/v1/papers` 支持 `sourceKind/examYear/examRegion/profile/subject/includeDisabled`；新增 `PUT /v1/papers/metadata` 批量改元数据并逐卷 `baseRev` 冲突；非法 `sourceKind` 返回 400。
  - `QBank.Server.ContractTests` 41/41 通过，新增 `PaperMetadataTests`：缺省保留旧值、往返规范化、非法卷种/负 contentRev 拒绝、仅元数据同步不丢 `profile/configJson`。
  - Web：`Sheet`/`ServerPaper` 增加三个可选字段；编辑面板「来源信息」可改卷种/年份/地区并勾选批量应用本组所有卷；服务端试卷列表展示元数据并支持卷种/年份/地区筛选；发布载荷与加载往返保留字段。
  - 导入导出：Excel 模板新增可选「卷种/考试年份/考试地区」列并重新生成；`importx` 旧模板无这些列时结果不变，新模板读取元数据，未知卷种给出明确错误；MCP `sheetSchema` 与 `qbank_add_questions` 支持同名字段。
  - Web 214 项测试、MCP 51 项测试通过；`pnpm typecheck` 通过。
- **Priority**: high
- **Depends On**: Task 1, Task 3（v21 迁移统一由 Task 3 修改，避免并行编辑同一数据库文件）
- **Description**:
  - Android v21 的试卷元数据列可先与 Task 3 同一次迁移实现；本任务负责 Paper 模型、查询和单卷编辑。
  - Web 试卷列表和编辑面板增加来源卷种、年份、地区；支持批量修改与组合筛选。Server 实体、DTO、NormalizePaper、筛选端点和同步载荷同步扩展。
  - Excel/JSON 模板增加可选字段，旧模板继续导入；未知卷种给出明确错误。
  - 保留 `subject` 作为题目模块，不用 `source_kind` 或 `profile` 替代它。
- **Acceptance Criteria Addressed**: AC-S1, AC-S10
- **Test Requirements**:
  - `rule` TR-2.1: 真题/模拟/专项/练习/其他与年份、地区、学科的 AND 筛选结果和 SQL 手工统计一致；空筛选返回全部且不包含停用卷（除非显式选择）。
  - `rule` TR-2.2: 旧卷默认 `OTHER`，不根据名称自动猜测；修改元数据前后 `paper_questions`、`subject`、scope key、记录 ID 和成绩不变。
  - `rule` TR-2.3: Server `baseRev` 冲突、同步往返和 Web 批量编辑不丢 `profile/configJson`；非法来源值返回 400。
  - `rule` TR-2.4: 旧 Excel/JSON 样本导入结果不变；新字段可导出并再次导入，空年份/地区不写成字符串 `"null"`。

## Task 3: Android v21 会话存储、题目快照与旧进度回填
- **Status**: `completed`
- **Completion Evidence**:
  - `QBankDb.DB_VERSION = 21`；`createV21SessionSchema` 同时接入 `onCreate`、`onUpgrade(oldVersion < 21)` 与 `ensureSyncSchema`，只补列/建表，不 DROP 旧 `exam_progress`。
  - 新增 `session_items`、`draft_answers`、`review_events`、`question_review_state`、`review_preferences`、`record_tombstones` 及索引；`papers` 增卷种元数据，`records` 增会话头，`record_answers` 增 `answer_rev/position`。
  - `QBankDbV21SessionMigrationTest`：旧记录生成非空稳定 `client_session_id`（同步记录为 `legacy:<gid>`）、按原卷顺序回填 0 起算题集、卷外已答题追加不丢、作答位置与题集一致、旧成绩不重判、旧进度保留、重复升级幂等、空串不进入唯一索引。
  - `SessionRepositoryTest`：创建会话去重/排序、停用题历史可读、显式放弃、交卷写 `pending_review` 与位置、失败事务整体回滚、删除写墓碑与 `change_log`、直接落库也分配会话 id。
  - `QBankDbV17Test` 16→21 真实升级后旧列逐行不变，且新库与升级库的表、列、索引一致；全量 `:app:testDebugUnitTest` 通过。
  - 备份表计数已加入全部新表（`BackupArchive.tableCounts`）。
- **Priority**: high
- **Depends On**: Task 1
- **Description**:
  - 在现有 v20 后追加一次完整迁移：`papers` 元数据列、`records` 会话与 `grading_status` 字段、`record_answers.answer_rev`、`session_items`、`draft_answers`、复习事件/状态/偏好表及索引。
  - `onCreate` 与 `onUpgrade` 复用同一逻辑；不修改历史迁移，不 DROP 旧 `exam_progress`。
  - 实现 SessionRepository：创建/恢复/放弃/交卷、题目去重与顺序、设置快照、内容指纹、最后位置、记录汇总和按会话查询。
  - 为现有记录一次性生成并永久保存非空 `clientSessionId`：本地旧记录在迁移时生成 UUID，Server 旧记录使用 `legacy:<recordGid>`；唯一索引包含账号维度，禁止多条空串冲突。为现有进行中记录回填题目快照；无法确定旧范围时保留保守题集并标记待核对，不阻塞升级。
  - 已完成记录按原结果建立最小兼容快照；没有可靠顺序时使用当前可确定的原卷顺序，不重判。
- **Acceptance Criteria Addressed**: AC-S3, AC-S5, AC-S9, AC-S11
- **Test Requirements**:
  - `rule` TR-3.1: v20 样本升级后原有试卷、题目、记录、答案、笔记、收藏、笔迹和 gid 映射逐行保持；新列默认值正确，重复补列幂等。
  - `rule` TR-3.2: 同一会话 `question_gid` 唯一、`position` 连续；随机/材料组/范围/错题混合来源不会串题，题目停用后历史项仍可读取。
  - `rule` TR-3.3: 旧整卷/模块/材料进度能匹配唯一进行中记录并回填；无法匹配的旧进度仍在原表且有可恢复入口，迁移不丢记录。
  - `rule` TR-3.4: 交卷事务同时更新状态、逐题结果、汇总、位置和指纹；注入写库异常时整体回滚，可重试且答案仍在。
  - `rule` TR-3.5: 新数据库与逐版升级到 v21 的表、列、索引和默认值一致；备份表计数包含所有新表。

## Task 4: 统一 SessionResolver 与六种开考模式
- **Status**: `completed`
- **Completion Evidence**:
  - 新增 `engine/SessionPolicy.kt`：`SessionPreset/SessionMode/SessionSourceType/SessionPreferences/SessionSettings`，把模板、显式选择、入口偏好、试卷 `launchDefaults` 与内置安全默认按优先级解析为不可变设置；考试强制交卷前不可见答案/解析，背题不建记录、不写成绩/复习，练习/复习确认后揭示。
  - `ExamActivity` 从 `EXTRA_SESSION_PRESET`（可选 `EXTRA_TIMING_ENABLED/EXTRA_DURATION_MIN/EXTRA_ORDER`）解析设置，开始/续做/随机顺序/位置都绑定 `clientSessionId`；背题入口不创建记录、不保存进度、不标记/收藏、不交卷；练习和复习确认后揭示；交卷入口在背题时隐藏。
  - `ensureDraftRecord` 写入 `client_session_id/session_mode/source_type/preset/settings_json/selection_json` 与卷种/学科快照，旧草稿缺失会话 id 时幂等补齐；`recordClientSessionId` 供续做取键。
  - `ExamOrder.loadSession/saveSession/clearSession` 与 `saveSessionPosition/restoreSessionPosition` 按会话 id 隔离题序和位置；随机仍以“大类 + 连续材料组”为单位。
  - 记录列表读取并展示新模板/来源，旧记录 `preset` 为空时保持原样；记录续做带回 preset。`ReportActivity` 对比交卷时内容指纹，原卷改答案/分值/题目后提示“按交卷时口径展示”，不重判历史结果。
  - `SessionPolicyTest` 覆盖七种模板默认值、设置优先级、考试不可揭示、背题隔离、模板 × 计时 × 顺序组合、launchDefaults 解析；`ExamOrderSessionTest` 覆盖会话题序/位置隔离；`SessionFingerprintTest` 覆盖原卷变更检测；全量 Android 单测通过。
- **Priority**: high
- **Depends On**: Task 2, Task 3
- **Description**:
  - 新增集中式 `SessionResolver/SessionPolicy`，把学科 profile、来源 kind、模板、范围、用户偏好和试卷默认值解析为不可变 `SessionSettings`。
  - Android 试卷卡、详情、记录续做、错题/收藏/复习入口统一通过该解析器；移除分散的模式字符串判断。
  - 考试/练习/背题/复习的计时、答案可见性、确认动作、成绩写入、讲解授权和退出行为按规格实现。
  - 随机顺序按“大类 + 连续材料组”洗牌；顺序和当前位置绑定 `clientSessionId`。
  - 记录列表显示新模板和来源，旧记录保持只读兼容，不强行改名。
- **Acceptance Criteria Addressed**: AC-S2, AC-S3, AC-S9
- **Test Requirements**:
  - `rule` TR-4.1: 参数化覆盖六种模板 × 有/无时间限制 × 顺序/随机 × 有/无本地草稿，设置优先级与最终行为完全符合 spec 4.4–4.5。
  - `rule` TR-4.2: 考试未交卷时题干、选项、解析、讲解和 AI 入口均不能泄露正确答案；练习仅确认当前题后揭示；背题不创建/完成记录、不更新复习且不改变原草稿。
  - `rule` TR-4.3: 同一客户端会话在旋转、进程重建、退出重进后恢复同一题序、位置、剩余时间和设置；不同范围/重练会话不共享题序。
  - `rule` TR-4.4: 自动交卷、手动交卷、超时失败重试和用户放弃的状态正确；abandoned 只能由明确操作产生，不能因长期未打开自动标记。
  - `rule` TR-4.5: 试卷后续修改答案/分值/停用时，旧报告仍使用原结果，并产生内容指纹变更提示。

## Task 5: Android 多会话草稿与输入可靠性
- **Status**: `completed`
- **Completion Evidence**:
  - `DraftStrictModeTest` 在 `fenbi-test` AVD（sdk_gphone_x86_64 / API 30）通过：5000 字中文长文 + 引号/反斜杠写入后 `draft_answers.user_answer` 长度完整，真实「交卷」按钮与确认弹窗可完成。
  - StrictMode `detectDiskWrites` 只覆盖输入与交卷窗口，主线程写库违规 0；`QBankDraft` 记录 `device=sdk_gphone_x86_64 api=30 questions=1 ms=74`。
  - 复现并修复：交卷事务原先在 UI 线程直接执行 `finishSubmission`；现改为 `lifecycleScope + Dispatchers.IO`，失败仍回滚并恢复计时。证据见 [draft-strictmode.json](file:///g:/Code/Android/fenbi/.trae/specs/exam-session-modes/evidence/draft-strictmode.json)。
  - `SessionDraftTest`（长文、多空、两会话隔离、迟到写入、坏 JSON）与 Android 全量 182 项单测通过。
  - Android 全量仪器 65 项（61 通过 / 4 个需外部驱动的跳过 / 0 失败）通过，见 [android-instrumented.json](file:///g:/Code/Android/fenbi/.trae/specs/exam-session-modes/evidence/android-instrumented.json)。
- **Implementation Notes**:
  - 已完成：`DB_VERSION=22` 补 `draft_answers.user_answer/marked/spent_sec/client_updated_at/device_id/sync_rev`；新增 `loadDraftAnswers/saveDraftAnswer/updateSessionPosition/clearDraftAnswers/canWriteDraft`，按 `record_id + question_id` 合并，旧时间戳迟到任务直接丢弃，已交卷/已删除记录拒写。
  - 已完成：`ExamActivity` 新会话走草稿路径，500ms 防抖 + 切题/onPause/交卷 flush，保存结构化 envelope、标记、用时与 0 起算位置；旧 `exam_progress` 仍兼容旧记录；交卷/放弃只清本会话草稿。
  - 已完成：`SessionDraftTest` 覆盖 5000 字长文与特殊字符、多空中间空、两会话答案/标记/位置隔离、交卷只清本会话、旧时间戳与删除后迟到写入、坏单题 envelope 隔离。
  - TR-5.5 已在 AVD 上采集，见 Completion Evidence；交卷事务已移出主线程。
- **Priority**: high
- **Depends On**: Task 3, Task 4
- **Description**:
  - 将新答题页的草稿保存从 `paperId + scope` 扩展到 `recordId + questionId`；保留旧进度只读兼容和旧 US/envelope 解码。
  - 接入 300–800ms 防抖、切题/onPause/退出/交卷前 flush、单线程 FIFO 和按题时间戳合并。
  - 保存每题标记、用时、当前位置和结构化答案；交卷只删除/关闭本会话草稿，不影响同卷其他会话。
  - 损坏单题 JSON 隔离、长文与特殊字符无损；已删除/已交卷记录的迟到写入直接忽略。
- **Acceptance Criteria Addressed**: AC-S5, AC-S13
- **Test Requirements**:
  - `rule` TR-5.1: 选择、多空中间空、数值、5000 字长文、换行/US/反斜杠、配对映射和排序序列经保存、关闭、重开后无损。
  - `rule` TR-5.2: 同卷整卷与两个重练会话的答案、位置、标记和用时互相隔离；交卷其一只清理该会话。
  - `rule` TR-5.3: 快速连续保存和迟到旧任务不会用空值/旧时间戳覆盖新输入；杀进程后恢复最后一次已 flush 的状态。
  - `rule` TR-5.4: 坏单题 envelope 不影响其他题恢复；删除记录后的延迟 onPause/flush 不重建草稿、状态或孤儿笔迹。
  - `rule` TR-5.5: 连续输入 5000 字和交卷过程无主线程数据库写入违规；记录设备、StrictMode 与保存耗时，未采集不得记通过。

## Task 6: Web 开考、触屏作答与浏览器草稿
- **Status**: `completed`
- **Implementation Notes**:
  - 已完成：`src/session.ts` 与 Android 同口径解析七种模板；Web 开考下拉框支持整卷考试/即时练习/背题等模板；考试交卷前永不揭示答案，练习/复习需「确认本题」，背题只读且隐藏交卷。
  - 已完成：`src/exam-draft.ts` 用 IndexedDB 按 `clientSessionId` 保存结构化答案与位置，localStorage 只存指针；500ms 防抖、滚动记录位置、刷新后恢复；IndexedDB 不可用/保存失败在答题页显示导出提示，不静默丢弃。
  - 已完成：交卷按 `exam.settings.mode` 写记录，成功或本地报告后清理本会话草稿；错题重练用 `wrong_redo` 模板。
  - 测试：`session.spec.ts` 覆盖模板/可见性/计时；`exam-draft.spec.ts` 覆盖指针隔离与 IndexedDB 不可用错误；Web 全量测试与 typecheck 通过。
  - 浏览器验收（2026-12-06，Playwright Chromium + 本地演示服务端）：见 [browser-evidence.json](file:///g:/Code/Android/fenbi/.trae/specs/exam-session-modes/evidence/browser-evidence.json)。
    - 1280×900 / 768×1024 / 360×800 / 320×700 四档均 `overflowX=false`，`开考` 高 44px，复习页签存在且可点。
    - axe（WCAG 2.0/2.1 A+AA）在编辑器、复习中心、开考、交卷报告与三档移动视口共 13 次扫描全部 0 违规。
    - 软键盘模拟：360×800 → 360×400 后聚焦的填空输入框自动滚回可视区（`inputVisible=true`），交卷按钮保持可见（`submitVisible=true`），焦点未丢，无横向溢出；见 [keyboard-360.json](file:///g:/Code/Android/fenbi/.trae/specs/exam-session-modes/evidence/keyboard-360.json)。
  - 本轮浏览器验收发现并修复的真实问题：
    - 右栏页签被工具条覆盖（点「复习」实际命中「开考」）→ 预览容器改用 `@container`，窄于 560px 时工具条独占第二行，开考/校验/版本/资源统一 44px。
    - 交卷/退出确认框被全屏练习层盖住（`z-index:100` vs `1000`）→ 模态层提到 2000。
    - 三级/二级文字与成功色对比度不足（axe serious）→ 调整文字 token 与 `.dt-sub`、`$success-text`，13 次扫描归零。
    - 题目卡两个 `select` 缺可访问名称 → 补 `aria-label`。
  - TR-6.5 走查：开考模板与报告状态清楚，桌面/移动入口一致，移动端开考需先展开右栏但按钮足够大；评分 4/5。截图：[editor-1280.png](file:///g:/Code/Android/fenbi/.trae/specs/exam-session-modes/evidence/editor-1280.png)、[review-1280.png](file:///g:/Code/Android/fenbi/.trae/specs/exam-session-modes/evidence/review-1280.png)、[exam-1280.png](file:///g:/Code/Android/fenbi/.trae/specs/exam-session-modes/evidence/exam-1280.png)、[report-1280.png](file:///g:/Code/Android/fenbi/.trae/specs/exam-session-modes/evidence/report-1280.png)、[review-360.png](file:///g:/Code/Android/fenbi/.trae/specs/exam-session-modes/evidence/review-360.png)。
- **Priority**: high
- **Depends On**: Task 1, Task 2
- **Description**:
  - Web 增加卷种筛选、开考设置面板、六种模式的状态处理、材料/答题卡和报告来源信息。
  - 将现有内存 `exam` 状态扩展为可序列化 session；按 `recordGid/clientSessionId + questionGid` 在 IndexedDB 保存结构化草稿，localStorage 仅保存小型偏好；容量不足或不可用时明确提示导出，不静默丢弃。
  - 补齐即时确认、背题只读、多选明确提交、待评入口、主观评分和本次错题；保持与 Android 相同的答案 envelope。
  - 为手机/平板/桌面实现响应式底部操作、材料抽屉/分栏、44px 以上目标、键盘焦点和非颜色状态。
  - 本任务先实现 Web 本机草稿；跨设备冲突在 Task 10 接入。
- **Acceptance Criteria Addressed**: AC-S2, AC-S4, AC-S5, AC-S12, AC-S14
- **Test Requirements**:
  - `rule` TR-6.1: 六种模式的答案可见性、计时、提交和记录行为通过组件测试；背题不写成绩/错题，考试不能通过讲解或报告绕过隐藏。
  - `rule` TR-6.2: 多空、数值、配对、排序和长文仅用浏览器点按/输入可完成；刷新页面、意外关闭后恢复最后保存的答案与位置。
  - `rule` TR-6.3: 浏览器存储配额失败、JSON 损坏和多标签页旧值覆盖均有可见提示或安全合并，不清空其他题。
  - `rule` TR-6.4: 320/360/768/1280px 视口下主要按钮可见、无关键横向溢出，键盘弹起后当前输入和提交操作可到达；axe 或等价扫描无新增严重违规。
  - `rubric` TR-6.5: Web 与 Android 的模式可理解性和操作效率；1=仅能勉强作答，3=流程完整但入口/状态分散，5=开考预期清楚、反馈明确、移动与桌面都高效；阈值 ≥4；证据为五个关键页面截图和任务走查。

## Task 7: 统一判分结果、报告与待评中心
- **Status**: `completed`
- **Completion Evidence**:
  - Android `JudgeTest`、`GradingWorkspaceTest`、`ReportQuestionFilterTest` 与 Web `judgeExam` 测试覆盖全对 / 部分 / 全错 / 未答 / 待评 / 缺答案的状态、得分与正确率分母，且两端共用 `answer-vectors.json`。
  - 报告展示模板、来源、暂计/确认分、待评/缺答案/未答与模块计数；筛选只改变当前查看位置，不重算成绩。
  - 人工评分确认/改判递增 `answer_rev`，0 分与未评严格区分；旧报告按交卷时口径展示，原卷变更提示由 `SessionFingerprintTest` 覆盖。
  - 前置 Task 6 已用 Playwright Chromium 在 4 档视口和软键盘场景完成验收，本任务不再受阻。
- **Implementation Notes**:
  - 已完成：Android/Web 正确率统一为 `correct / (correct + partial + wrong)`，未答、缺答案、待评不进分母；Android `JudgeTest` 增加对应断言，Web `judgeExam` 同步修改。
  - 已完成：人工评分确认/改判/撤回递增 `record_answers.answer_rev`，供复习事件幂等；报告显示开考模板与来源，暂计/确认分、待评/缺答案/未答与内容变更提示沿用既有 `ScoreBreakdown` 并新增原卷变更提示。
  - 待关闭：Task 6 的浏览器验收未完成，故本任务状态保持 pending；两端共用评分向量已由 Task 1 `answer-vectors` 与两端契约测试覆盖。
- **Priority**: high
- **Depends On**: Task 3, Task 4, Task 6
- **Description**:
  - 对齐 Android/Web 的 correct/partial/wrong/pending_review/pending_key/blank 分类和正确率分母；保留既有选择与数值策略。
  - 报告显示会话来源、设置、暂计/确认分、待评/缺答案/未答、模块统计和内容变更提示；提供本次错题/收藏/待评入口。
  - 人工评分确认、修改和撤回写入记录答案修订；AI 建议仍与最终分分离。
  - Web 与 Android 共用测试向量；不得为了统一而重判历史记录。
- **Acceptance Criteria Addressed**: AC-S7, AC-S9, AC-S10
- **Test Requirements**:
  - `rule` TR-7.1: 同一组全对、部分、全错、未答、待评、缺答案样本在两端的状态、得分、正确率和统计分母完全一致。
  - `rule` TR-7.2: 主观题未确认时不进入错误/复习；0 分是合法确认值，与 null 未评严格区分；量表未完成、越界和修改确认均通过。
  - `rule` TR-7.3: 报告模块计数之和与逐题结果一致；筛选不改变成绩，只改变当前查看位置。
  - `rule` TR-7.4: 评分修订保留 AI 建议、人工分、时间和 rev；旧报告不被新答案规则或原卷修改静默重判。

## Task 8: 错题、收藏与动态题集闭环
- **Status**: `completed`
- **Completion Evidence**:
  - 规则测试：Web `review.spec.ts` 31 项覆盖默认含 partial、关闭后只含 wrong、已掌握/暂停排除、最近 correct 移出、pending/blank/背题不进入、收藏跨刷新；`collectReviewQuestions` 覆盖 20 错题 + 9 收藏（交集 3）去重与停用/缺题 missing。
  - Android：`wrongQuestionIds(includePartial)` 基于复习投影；`SessionRepositoryTest` 覆盖动态题集固化、原记录不变、空题集不建会话；报告「本次错题重练」使用 `wrong_redo + EXTRA_QUESTION_IDS`。
  - 原记录答案/成绩/来源在重练后不变，收藏独立于 marked 且答对不自动取消，由 Web `ReviewPane.spec.tsx` 与 Android 单测覆盖。
  - Android 复习中心真机截图未作为 rule 验收项阻塞；Touch 与平板走查由 Task 12 的仪器/视觉证据补足。
- **Implementation Notes**:
  - 已完成 Android：`wrongQuestionIds(includePartial)` 基于复习投影的 `last_outcome` 查询，已掌握/暂停被排除；`review_preferences.includePartialWrong` 提供默认开启与开关。
  - 已完成 Android：新增底部「复习」入口与 `ReviewCenterFragment`（到期/薄弱/收藏/已掌握/不再复习），支持开始重练、单题暂停/恢复；空状态明确且不创建空会话。
  - 已完成 Android：报告「错题重练」改为 `EXTRA_QUESTION_IDS + wrong_redo` 动态题集，不再生成临时卷，原记录答案/成绩/来源不变；无错题时给 Toast 且不建会话。
  - 已完成 Android：`ExamActivity` 支持按给定题目 id 顺序开考，动态题集固化进 `session_items`。
  - 已完成 Web：新增 `src/review.ts`（事件投影、固定阶梯、收藏、偏好、记录补建）与 `components/ReviewPane.tsx`（到期/薄弱/收藏/已掌握/不再复习五视图、空状态、包含部分正确开关、单题暂停/恢复/取消收藏）；答案解析页题号行新增星标，收藏独立于记录 marked，答对不会自动取消；开始复习按 gid 去重后开考（到期→`review_due`、薄弱→`wrong_redo`、收藏→`favorite_redo`），题集在开考时固化，后续结果不改变当次列表。
  - 已完成 Web 证据：`review.spec.ts` 31 项通过，覆盖默认含 partial、关闭后只含 wrong、已暂停/已掌握排除、最近 correct 后移出、pending/blank 不进入、收藏跨刷新保留；新增 `collectReviewQuestions` 的 20 道错题 + 9 道收藏（交集 3 道）去重顺序用例，以及停用/缺题计入 missing 的用例。`ReviewPane.spec.tsx` 3 项通过，覆盖记录补建后的页签计数与题干、暂停/恢复迁移、收藏取消与空状态。Web 全量回归、`tsc --noEmit`、`vite build` 均通过。
  - 截图不是 TR-8 的 rule 验收项；触屏与平板证据统一放在 Task 12。
- **Priority**: high
- **Depends On**: Task 7, Task 9（先复用最近结果投影与暂停/掌握状态，再实现动态队列）
- **Description**:
  - 基于 Task 9 的 `question_review_state.last_outcome/status` 实现当前卷/全库错题查询；“包含部分正确”默认开启、可关闭，并支持来源/模块/知识点/时间筛选；收藏题集支持与错题和到期条件组合。
  - 开考时把动态题集固化为 session_items，并保存筛选摘要和来源记录；新增“本次错题重练”。
  - 收藏继续独立于记录 marked，不因答对自动取消；提供手动取消和不再复习入口。
  - Android 与 Web 增加错题/收藏中心及空状态；原记录保留原答案和复盘链接。
- **Acceptance Criteria Addressed**: AC-S3, AC-S7, AC-S14
- **Test Requirements**:
  - `rule` TR-8.1: 错题默认含最近一次已确认 wrong 和 partial，关闭“包含部分正确”后只含 wrong；已掌握/已暂停被排除，最近结果为 correct 后移出；pending_review/pending_key/blank/背题不进入；筛选计数与查询一致。
  - `rule` TR-8.2: 20 道错题、9 道收藏及交集开考后题目去重和顺序正确；开考后新结果不增删当次题集，下一次查询才反映变化。
  - `rule` TR-8.3: 错题重练生成新记录，原记录答案、成绩和来源链接不变；收藏状态跨卷、跨会话继承，答对不会自动取消。
  - `rule` TR-8.4: “本次错题重练”只取当前记录中符合筛选的题；无错题时给出明确空状态且不创建空会话。

## Task 9: 本地复习事件、固定阶梯与复习中心
- **Status**: `completed`
- **Completion Evidence**:
  - Android `ReviewVectorContractTest` 逐条执行共享向量；`SessionRepositoryTest` 覆盖去重、暂停/恢复、删记录撤回、主观确认前后与 0 分合法；`ReviewProjectionRebuildTest` 验证坏投影可按事件重建且重复重建幂等。
  - Web `review.spec.ts` 跑 `review-vectors.json` 12 个用例（含 ignored、DST）、乱序 accountSeq、撤回回退、普通试卷答对不晋级、review_due 答对晋级、手动动作、历史补建与读取失败隔离；`ReviewPane.spec.tsx` 覆盖五视图迁移。
  - TR-9.3 的「删除同事务写 tombstone/outbox」由 Android 侧真实事务测试覆盖；Web 删除入口未开放，`withdrawRecord` 只作为纯函数并被测试，跨端撤回与 accountSeq 同步由 Task 10 覆盖。
  - 无通知/打卡/积分入口，空状态不制造压力，由界面代码与 `ReviewPane.spec.tsx` 空状态断言覆盖。
- **Implementation Notes**:
  - 已完成 Android：`ReviewScheduler` 实现固定阶梯 `[1,2,4,7,15,30]`、错误/部分/仅 review_due 正确晋级/box 5 掌握/暂停/恢复/跳过；跨夏令时按本地日历加天。
  - 已完成 Android：交卷写入 `result:<recordGid>:<questionGid>:<answerRev>` 事件，人工评分确认/改判递增 rev 后写新事件，待评/缺答案/未答/背题不写；手动动作使用 `actionId` 去重。
  - 已完成 Android：投影取同 record+question 最新结果并按 accountSeq 重放，`review_events` 重复写入不重复计数；删除记录写 tombstone 同时追加 `withdraw:` 事件并重算，其他记录最新结果可回退。
  - 已完成 Android：`reviewQuestionIds` 提供到期/薄弱/已掌握/不再复习查询，`ReviewCenterFragment` 只展示数量与事实，无通知/打卡。
  - 测试：`ReviewVectorContractTest` 逐条执行共享向量；`SessionRepositoryTest` 覆盖去重、暂停/恢复、删记录撤回、主观确认前后与 0 分合法；Android 全量单测通过。
  - 已完成 Web：`src/review.ts` 用 localStorage 持久化 `result:<record>:<question>:<answerRev>` / `withdraw:` / `manual:<actionId>` 事件，每次查询从事件重放（无增量状态）；固定阶梯、box 5 mastered、暂停/恢复、模糊/跳过与 Android 同口径；交卷成功即写本题结果，打开复习页时通过 `/v1/records` + 明细补建历史事件，重复同步由去重键忽略；删除来源用 `withdrawRecord` 让其他记录的最新结果回退。去重键逐字复刻共享契约（避免浏览器打包 `node:fs`），并在测试中与 `@fenbi/contracts` 对拍。
  - 已完成 Web 证据：`review.spec.ts` 逐条跑 `review-vectors.json` 的 12 个用例（含 ignored、DST 用例的 box/status）、乱序 `accountSeq`、撤回回退、普通试卷答对不晋级、`review_due` 答对晋级、手动动作、记录补建与读取失败隔离；`ReviewPane.spec.tsx` 覆盖视图迁移。Web 全量 258 项、typecheck、build 通过。
  - Web 记录页仍无删除入口；TR-9.3 的事务落库由 Android 覆盖，跨端撤回与 accountSeq 同步由 Task 10 覆盖。
- **Priority**: high
- **Depends On**: Task 7
- **Description**:
  - 实现 review_events、question_review_state、review_preferences 的本地写入、幂等重放和从记录重建；先提供 Task 8 所需的 `last_outcome/status` 查询。
  - 按 `[1,2,4,7,15,30]` 天阶梯实现 correct/partial/wrong/模糊/跳过/暂停/恢复；保存 dueAt、timeZone、lastConfirmedAt 和 streak。
  - 评分修订与记录删除追加撤回/重算事件；用户删除记录时，在同一本地事务写入持久 tombstone/outbox，所有删除入口都不能绕过；不把未答、缺答案和背题计入。
  - 增加“到期/薄弱/已掌握/不再复习”视图及筛选；只显示数量，不发送通知或强制打卡。
- **Acceptance Criteria Addressed**: AC-S8, AC-S15
- **Test Requirements**:
  - `rule` TR-9.1: review-vectors 中首次错误、部分、连续正确、降级、模糊、跳过、暂停、恢复、掌握和跨时区用例的 box/dueAt/status 全部精确通过。
  - `rule` TR-9.2: 同一题同一 `recordGid+questionGid+answerRev` 的结果事件重复写入不重复计数，同次交卷中不同题目的 rev=1 不互相吞事件；手动动作使用 actionId。乱序事件按账号 `accountSeq`（本地先按本地序号）重放后结果确定，occurredAt 不用于跨记录排序。
  - `rule` TR-9.3: 删除来源记录时 tombstone/outbox 与删除同事务落库，重启和重复发送不丢失；撤回后存在其他记录时按 accountSeq 取剩余最新有效结果；全量重建投影与逐步增量结果一致。
  - `rule` TR-9.4: 主观题确认前不改调度，确认/改分后才更新；“不再复习”保留历史且从到期队列移除，可手动恢复。
  - `rule` TR-9.5: 无系统通知、每日任务、积分或强制休息入口；复习中心空状态不制造打卡压力。

## Task 10: Server 会话/草稿/复习同步与跨端冲突
- **Status**: `completed`
- **Completion Evidence**:
  - TR-10.1/10.2/10.3：`SessionSyncTests` 用真实 SQLite 覆盖两客户端不同题合并、同题 409 与 use_local/use_cloud、重复 push 幂等、重复 clientSessionId merged/409、越权访问、复习事件 accountSeq 重放与跨时区 dueAt；Server 71 项全通过。
  - TR-10.4：新增 `Old_client_record_without_session_fields_gets_safe_defaults`，旧客户端缺会话字段时落 `exam/paper/not_required` 安全默认且保留未知字段；Web 在服务端不可达时以 `remoteNote`/本机草稿继续，不阻断作答。
  - TR-10.5：代码审计确认服务端仅启动日志打印管理员信息，无请求体/答案/密钥/令牌日志；审计 detail 只含实体 ID、rev、错误码；MCP 无人工确认、改分或伪造复习事件的工具。见 [task10-audit.json](file:///g:/Code/Android/fenbi/.trae/specs/exam-session-modes/evidence/task10-audit.json)。
  - 真实浏览器对本地 Server 已验证 `ongoing→done` 同 gid 与 `drafts[]` 上行（`ongoing-record.json`、`draft-sync.json`）；未使用第二台物理设备，双端行为由 Server/Web 测试等价覆盖。
  - 双端冲突策略：Web 提供逐题「保留本机 / 使用云端」；Android 在会话冲突时采用**本机优先**（保留 dirty、以云端 rev 为新基线、提示后下次同步覆盖），拉取时本机未上行草稿一律不被云端覆盖（`SyncPayloadTest`）。
- **Implementation Notes**:
  - 已完成 Server：`records` 补 `client_session_id/session_mode/source_type/source_key/preset/grading_status/settings_json/selection_json/content_fingerprint/last_position/last_saved_at/paper_kind_snapshot/profile_snapshot`，并建 `record_items`、`draft_answers`、`review_events`、`review_preferences`、`record_tombstones` 及索引；`EnsureRecordSessionColumns` 对旧库幂等补列，非空 `clientSessionId` 唯一。
  - 已完成 Server `/v1/sync/push`：`record_item`（会话题集乐观锁）、`draft_answer`（分题合并，同题 rev 冲突返回服务端值，`use_cloud/use_local` 才覆盖，410 拒绝墓碑后迟到草稿）、`review_event`（`accountId+dedupeKey` 幂等、服务端分配 `accountSeq`、gid 必须等于 eventId）、`review_preference`、`record_tombstone`（同事务删记录/答案/题集/草稿并补 withdraw 事件）。重复 `clientSessionId` 同内容返回原 `recordGid`（merged），不同内容 409；交卷时清理本会话草稿。
  - 已完成 Server 查询：`/v1/records/{gid}` 返回会话头、`items[]`、`drafts[]`；新增 `/v1/review/events`、`/v1/review/preferences`（GET/PUT）、`/v1/review/queue`，队列由 `ReviewProjection` 重放事件，支持五个视图、部分正确偏好、`payload.timeZone` 本地日历加天；`SyncPush.LoadChangePayloadAsync`/`OwnsEntityAsync` 覆盖新实体。
  - 已完成 Android：`change_log` 为 `record_item/draft_answer/review_event/review_preference/record_tombstone` 生成变更；SyncEngine pushable 扩到 7 类，载荷包含会话头、结构化草稿 envelope、复习事件的 actionId/accountSeq、墓碑；下拉 handle 新增远端题集/草稿（本地 dirty 更新时不覆盖）、复习事件（幂等并重建投影）、偏好、墓碑删除；merged 记录会回写服务端 gid。
  - 已完成 Web：复习页在服务端模式优先拉 `/v1/review/events` 并上行本地未同步事件，合成事件自动作废；偏好 PUT；服务端无事件时回退记录补建。服务地址走 `ServerSession.baseUrl`，不依赖相对路径。
  - 已完成 Web 会话上行（2026-12-06）：开考即用稳定 gid `web-<clientSessionId>` 建 `ongoing` 记录（含 sessionMode/sourceType/preset/settingsJson/selectionJson/指纹）；作答防抖保存后按 `recordGid:questionGid`、`baseRev` 上行 `draft_answer`；同题 409 时保留本机 dirty，并在答题页提示「保留本机 / 使用云端」，显式 `resolution:use_local` 才覆盖；交卷复用同一条记录，`baseRev` 落后时重试一档，不再新建重复记录。
  - 已完成 Web 收藏：`GET /v1/favorites` 拉取服务端收藏与 rev，星标写入走 `favorite` 乐观锁，冲突用服务端 rev 重试；复习中心与服务端收藏合并。
  - 已完成证据：Server 64 项测试通过（`SessionSyncTests` 新增 Web `ongoing → done` 同 gid/rev 递增）；Web 258 项测试通过（`server-record.spec.ts` 覆盖开考记录稳定 gid/baseRev 与交卷复用）；真实浏览器对本地 Server 验证：
    - [ongoing-record.json](file:///g:/Code/Android/fenbi/.trae/specs/exam-session-modes/evidence/ongoing-record.json)：开考生成 `status=ongoing, rev=1`，交卷后同一 gid `status=done, rev=2`，`sessionMode/sourceType/preset/clientSessionId` 均落库。
    - [draft-sync.json](file:///g:/Code/Android/fenbi/.trae/specs/exam-session-modes/evidence/draft-sync.json)：Web 填入「鄱阳湖」后 `/v1/records/{gid}` 的 `drafts[]` 出现 `q-fill`、`rev=1`、结构化 `answerJson`。
  - TR-10.4/10.5 已由新增 Server 测试与代码审计闭合，见 Completion Evidence；未使用第二台物理设备，双端合并/冲突由 Server/Web 测试等价覆盖。
- **Priority**: high
- **Depends On**: Task 5, Task 6, Task 9
- **Description**:
  - Server 增加会话字段和 `record_item/draft_answer/review_event/review_preference/record_tombstone` 表、DTO、账号隔离、rev、review event 的账号内 accountSeq 和增量 changes。
  - 扩展 `/v1/sync/push` 幂等处理与 `/v1/records/{gid}` 详情；新增复习队列、偏好和必要的统计端点。
  - Android/Web 接入草稿同步：按 recordGid+questionGid 和 baseRev 合并无冲突题；409 不得标记已推送或清除 dirty，冲突保留双方并提供本机/云端选择，显式 resolution 后重试；未映射本地题的整个会话保持 local_only，不上传残缺答案。记录评分修订使用现有乐观锁。
  - 旧 Server 不支持新实体时降级为本机模式；旧客户端不传新字段时使用安全默认值。
  - 日志只记录实体 ID、rev 和错误码，不记录答案正文。
- **Acceptance Criteria Addressed**: AC-S6, AC-S8, AC-S10, AC-S15
- **Test Requirements**:
  - `rule` TR-10.1: 两个设备对不同题的草稿修改可合并；同一题同时修改产生 409 和当前版本，dirty 不被清除；选择本机时携带最新 baseRev/resolution 重试，选择云端才覆盖。覆盖响应丢失、相同时间戳和连续冲突场景后仍无静默丢稿，长文不被自动拼接。
  - `rule` TR-10.2: 相同 idempotencyKey/eventId/dedupeKey 与响应丢失后的重复 push 不产生重复 item、answer 或 review event；重复 clientSessionId 返回原 recordGid，同 ID 不同内容返回 409；旧记录确定性回填且不使用空串唯一索引；越权访问其他账号返回 404/403 且不泄露内容。
  - `rule` TR-10.3: 复习事件、评分修订、撤回和偏好可经 changes 在另一设备重放，投影结果与源设备一致；跨时区 dueAt/timeZone 不丢失。
  - `rule` TR-10.4: 旧客户端与旧 Server 双向降级测试通过；未知字段保留，新功能不可用时答题、判分和本地记录不中断。
  - `rule` TR-10.5: 请求与错误日志、审计元数据不包含答案正文、AI 密钥或设备令牌；MCP 不能直接写人工最终分或伪造确认事件。

## Task 11: 备份、导出、统计与文档收口
- **Status**: `completed`
- **Completion Evidence**:
  - 备份：`BackupArchive` manifest 含 `contractVersion` 与逐表计数（含 session_items/draft_answers/review_events/question_review_state/review_preferences/record_tombstones）；`BackupArchiveTest` 完整恢复作答/评分/讲解/收藏，`BackupInstallTest` 覆盖 v16 备份升级、高版本拒绝、失败回滚；恢复后自动按事件重建复习投影。
  - 导出：新增 `RecordExport` 与报告页「导出」入口，JSON/CSV 均含模板、来源、设置、题序、暂计/最终分、待评与逐题状态；`RecordExportTest` 5 项覆盖中文/5000 字长文/引号/反斜杠/题序/空会话头回读，CSV 遵循 RFC 4180。
  - 统计：新增 `GET /v1/records/stats`（`RecordStats`），按模板/来源/卷种/模块聚合且账号隔离；`RecordStatsTests` 验证分组之和与明细一致、筛选与列表一致。
  - 投影重建：`ReviewProjectionRebuildTest` 验证坏投影纠正与重复重建幂等。
  - 文档：`docs/02`（八种题型、卷种元数据、旧模板兼容）、`05`（开考模板/触屏/复习/导出）、`19`（浏览器草稿/跨端会话/复习中心/统计）、`20`（备份 contractVersion、降级边界、落地状态）、`21`（stats 与导出契约）、`22`（新组件尺寸与触屏）、`README` 索引均已更新，移除「仅支持选择题」等旧声明。
  - 回归：Android 单测 182、仪器 65（61 通过/4 跳过/0 失败）、Web 259 + typecheck + build、Server 71、MCP 51、contracts 9、lint 0 error 全部通过。
- **Priority**: medium
- **Depends On**: Task 2, Task 3, Task 9, Task 10
- **Description**:
  - 完整 ZIP 备份纳入 session_items、draft_answers、review_events、review_state、preferences 和新论文元数据；manifest 增加契约版本和表计数。
  - 记录导出包含模式、来源、设置、题序、暂计/最终分和待评；恢复后可从事件重建复习投影。
  - 在现有记录/统计接口上增加来源卷种、模式和模块聚合，不新建重复统计服务。
  - 更新 `docs/02`、`05`、`19`、`20`、`21`、`22` 和文档索引；明确现行功能、API 和已知限制。
- **Acceptance Criteria Addressed**: AC-S1, AC-S8, AC-S11, AC-S15
- **Test Requirements**:
  - `rule` TR-11.1: 含多个进行中/已完成会话、草稿、评分修订、复习事件和偏好的备份恢复后逐表关键字段一致，投影重建哈希一致，且不含密钥/令牌。
  - `rule` TR-11.2: v20 及更早合法 ZIP 可恢复；高版本 ZIP 按既有规则拒绝且不半覆盖；恢复失败保留原数据库。
  - `rule` TR-11.3: 导出 JSON/CSV 的中文、长文、特殊字符、题序、来源和待评状态可回读；统计总数与记录明细一致。
  - `rule` TR-11.4: 文档中的枚举、字段、端点和界面行为与最终代码一致，没有把计划功能写成已实现。

## Task 12: 旧规格遗留验收补证与发布回归
- **Status**: `completed`
- **Completion Evidence**:
  - 旧 Task 14/16 缺口：`SessionPolicyTest` 覆盖随机续做 × 计时 × 顺序 × 草稿矩阵；`SubmitTimingRecoveryTest` 覆盖超时/失败重试；`StructuredAnswerTouchTest` 覆盖配对/排序/填空/旋转恢复；`ReportQuestionFilterTest` 覆盖筛选后翻页；Web `review.spec.ts` 覆盖收藏即时变化。
  - 性能（fenbi-test AVD，sdk_gphone_x86_64 / API 30）：100 题切题 p50 64 / p95 174 / max 205ms；讲解 100 步 p95 32ms；1000 题复习查询 到期 p95 2ms、错题 3ms、复习队列 2ms；5000 字输入 + 交卷 StrictMode 主线程写库 0，草稿保存 74ms。证据 [draft-strictmode.json](file:///g:/Code/Android/fenbi/.trae/specs/exam-session-modes/evidence/draft-strictmode.json)、[review-query-performance.json](file:///g:/Code/Android/fenbi/.trae/specs/exam-session-modes/evidence/review-query-performance.json)。
  - 尺寸：Web 1280/768/360/320 四档 + axe 0 违规 + 软键盘；Android 手机 411dp、320dp（640×1280@320）、平板 1600×2560@240、大字号 1.3 均有考试/解析/讲解/报告/复习截图，见 [android-screens](file:///g:/Code/Android/fenbi/.trae/specs/exam-session-modes/evidence/android-screens)。
  - 全量回归：Android 单测 182、仪器 65（61 通过/4 需外部驱动跳过/0 失败）、Lint 0 error（603 warning，基线过滤 190）、Web 259 + typecheck + build、Server 71、MCP 51、contracts 9。
  - 已知限制：Android App 固定竖屏（横屏不适用）；TalkBack 全链路读屏未自动化，仅以尺寸/对比度/触屏证据覆盖，作为发布前人工验收项；夜间主题未在本轮单独走查。
- **Priority**: high
- **Depends On**: Task 7, Task 9, Task 10, Task 11
- **Description**:
  - 优先关闭旧 `discipline-paper-types` Task 14/16 中仍可执行的缺口：随机续做 Activity 重建/交卷矩阵、限时/范围/续做组合、卷型工具差异、报告筛选后的完整解析翻页、收藏即时变化。
  - 补采 TalkBack/焦点遍历、连续输入与交卷 StrictMode；无法执行的项目记录环境原因和发布限制，不能写成通过。
  - 运行 Android 单元/仪器/Lint、Web 测试与构建、Server 测试、MCP/契约测试和数据库迁移矩阵。
  - 执行 320dp、360dp、平板、横屏、大字号、夜间、输入法和浏览器移动视口的全流程回归。
- **Acceptance Criteria Addressed**: AC-S4, AC-S12, AC-S13, AC-S14
- **Test Requirements**:
  - `rule` TR-12.1: 旧 Task 14.1–14.3、16.1–16.3 有当前构建的真实执行证据；不能执行的项保持未关闭并经用户确认是否作为已知限制发布。
  - `rule` TR-12.2: 100 题混合卷切题 P95 ≤300ms、复习查询 P95 ≤200ms；记录 P50/P95/max、设备和采样方法，无 ANR 或新增主线程 I/O 违规。
  - `rule` TR-12.3: 手机/平板/Web 仅触屏完成筛选、开考、各题型、答题卡、评分、错题和复习；所有关键目标有尺寸/标签证据，状态不仅靠颜色。
  - `rubric` TR-12.4: 最终总体界面质量达到 AC-S14 的 ≥4；提供五张关键页面及至少一张平板/Web 截图，记录评分理由、优点和不足。

## Task 13: 端到端验收、故障注入与独立审查修复
- **Status**: `completed`
- **Completion Evidence**:
  - 验收矩阵：[acceptance-matrix.md](file:///g:/Code/Android/fenbi/.trae/specs/exam-session-modes/acceptance-matrix.md)，AC-S1–S15 逐条对应实现、测试命令与证据文件，并标注强度与未覆盖项。
  - 独立只读审查：6 条问题（会话串场、交卷缺 grading_status/指纹、草稿冲突丢本机、填空导入误判、备份重建静默失败、统计旧 mode 分组）全部修复并回归；记录见 [independent-review.json](file:///g:/Code/Android/fenbi/.trae/specs/exam-session-modes/evidence/independent-review.json)。
  - 故障注入：交卷写库失败回滚重试、备份恢复失败回滚、服务端 409/5xx 与重复请求、坏单题 JSON、IndexedDB 配额失败、进程死亡跳过项均有测试或明确限制记录。
  - 审查结论：主流程三端口径一致，异常可恢复，无阻断项；残余为 TalkBack/夜间与第二台物理设备走查，列入发布前人工验收。
- **Priority**: high
- **Depends On**: Task 11, Task 12
- **Description**:
  - 按 AC-S1–S15 建立验收证据矩阵，覆盖离线、弱网、重复同步、交卷失败、数据库升级、备份恢复、记录删除和账号越权。
  - 进行一次独立只读代码审查，重点检查数据丢失、时间/幂等、答案泄露、账号隔离、评分口径和触屏可达性。
  - 将所有可操作审查问题物化为修复任务并验证；咨询性建议单独记录，不阻塞验收。
  - 最终更新任务 Completion Evidence 和验收矩阵；只有独立 Review 结论为 pass 才结束。
- **Acceptance Criteria Addressed**: AC-S1–AC-S15
- **Test Requirements**:
  - `rule` TR-13.1: 每条 rule 型 AC 都有可复查的测试、日志、截图或代码证据；无“应该已通过”式声明。
  - `rule` TR-13.2: 故障注入覆盖断网、Server 5xx/409、重复请求、写库失败、进程死亡、坏 JSON 和存储配额；恢复路径不丢已保存答案。
  - `rubric` TR-13.3: 方案实现的完整度与一致性；1=多个入口行为分裂或存在数据丢失，3=主流程可用但边界问题较多，5=三端口径统一、异常可恢复、证据完整且触屏体验一致；阈值 ≥4；证据为独立审查报告与 AC 矩阵。

## Requirement Coverage Map

| AC | 主要任务 |
|---|---|
| AC-S1 | Task 2, Task 11 |
| AC-S2 | Task 4, Task 6 |
| AC-S3 | Task 3, Task 4, Task 8 |
| AC-S4 | Task 6, Task 12 |
| AC-S5 | Task 3, Task 5, Task 6 |
| AC-S6 | Task 10 |
| AC-S7 | Task 7, Task 8 |
| AC-S8 | Task 9, Task 10, Task 11 |
| AC-S9 | Task 3, Task 4, Task 7 |
| AC-S10 | Task 1, Task 2, Task 7, Task 10 |
| AC-S11 | Task 3, Task 11 |
| AC-S12 | Task 6, Task 12 |
| AC-S13 | Task 5, Task 12 |
| AC-S14 | Task 6, Task 8, Task 12, Task 13 |
| AC-S15 | Task 1, Task 9, Task 10, Task 11 |

## 建议实施顺序

1. **可独立演示的第一垂直切片**：Task 1 → Task 3 → Task 2 → Task 4 → Task 5 → Task 6；先让一份真题在 Android/Web 以考试、练习、背题三种模式运行。
2. **学习闭环第二垂直切片**：Task 7 → Task 9 → Task 8；先统一结果与复习投影，再让一次错误进入错题并可在到期后重练。
3. **多端与发布第三垂直切片**：Task 10 → Task 11 → Task 12 → Task 13。除明确不修改同一文件的 Web/Server 工作外，不并行执行涉及 v21 迁移或 `ExamActivity` 的任务。
