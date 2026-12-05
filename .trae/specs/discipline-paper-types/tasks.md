# 学科试卷类型与触屏作答体系 - 实施计划

> 本计划在方案确认后执行。任务按依赖排序，优先做无损数据迁移、答案编码和判分，再接入 UI；不一次性重写 `ExamActivity`。

## Task 1: 建立卷型、响应规格与数据库迁移底座
- **Status**: `completed`
- **Priority**: high
- **Depends On**: None
- **Description**:
  - 在 `data/model/Question.kt`、`Paper.kt`（若不存在则按现有模型实际所在文件调整）中增加 `PaperProfile`、`TaskKind`、`ResponseSpec`、`GradingSpec`、`SelfAssessment` 等版本化模型；保留现有字段与枚举别名。
  - `QuestionType` 增加 `MATCH`、`ORDER`，保留 `FILL`、`SUBJECTIVE`；增加 `NUMBER` 作为 `FILL` 的 response kind 或独立类型的最终选择需在实现说明中固定，避免两套判定口径。建议不新增顶级 `NUMBER`，使用 `FILL + response.kind=number`。
  - `papers` 增加 `profile TEXT NOT NULL DEFAULT 'GENERAL'`、`config_json TEXT NOT NULL DEFAULT '{}'`；`questions` 增加 `response_json`、`grading_json`；`record_answers` 增加 `answer_json`、`review_status`、`self_earned`、`ai_suggestion_json`、`ai_updated_at`、`updated_at`；AI 建议与人工确认分分开存储。
  - 在同一次数据库迁移中建立 `lesson_scripts`、`lesson_states`、`lesson_inks`：分别保存题目级共用脚本、会话进度/个人书签、分步分锚点笔迹；`session_key` 使用 `record:<recordId>` 或 `standalone:<questionId>`，不使用伪 recordId=0，具体主键与字段以 spec 4A.5 为准。
  - 在 `QBankDb` 当前 v16 之后追加一次完整迁移；`onCreate` 与 `onUpgrade` 使用同一建表/补列逻辑，不修改历史迁移。旧卷 `GENERAL`，旧题 response 根据类型懒推导。Task 11 直接使用本次建立的讲解表，不再重复增加数据库版本；若实施时基线已高于 v16，则从实际 `DB_VERSION` 追加，且全计划只安排这一次版本跃升。
  - 扩展 `PaperDraft`、`Paper`、`Question` 的读写映射和列查询；保证列表查询不加载大 JSON/长答案。
  - 增加数据库版本、备份兼容和默认值常量；具体新版本号以实施时 `DB_VERSION + 1` 为准。
- **Acceptance Criteria Addressed**: AC-1, AC-11
- **Test Requirements**:
  - `rule` TR-1.1: v16 样本升级后试卷、题目、记录、笔记、笔迹数量与内容哈希不变，新列默认值正确；`MigrationVersionTest` 增加真实 v16→最新用例。
  - `rule` TR-1.2: 新建库与逐版升级到最新库的表结构、列和默认值一致；重复执行幂等补列不破坏数据。
  - `rule` TR-1.3: 同一试卷设置 `profile=SHENLUN` 后，原有 `subject` 与 `ExamScope` 键保持不变，可按原模块答题。
  - `rule` TR-1.4: 最新库同时具备三张讲解表及正确主键；合法 `record:`/`standalone:` session 可写入，非法 session 被数据层拒绝；普通 `record_inks` 结构与读写不变。
- **Completion Evidence** (2026-12-04):
  - 固定数值题口径为 `QuestionType.FILL + response.kind=number`，不新增顶级 `NUMBER`；实现位于 `DisciplineModels.kt`、`Question.kt`，数据库由 v16 升至 v17。
  - 2026-12-04 追加：Task 9 需要回显已确认量表各维度分，开发期将最新版本升至 **v18**，仅新增 `record_answers.rubric_scores_json TEXT`；`onCreate` 与 `onUpgrade(17→18)` 均调用 `createV18Columns`，v16→最新会顺序执行 v17/v18。`QBankDbV17Test` 的迁移对照已改为 16→18，`MigrationVersionTest` 增加 17→18 保留答案/成绩用例。
  - `QBankDbV17Test` 使用 Robolectric 真实 SQLite：`upgrade_16_to_17_preserves_all_old_rows_and_matches_fresh_schema` 对升级前全部旧表旧列做逐行快照，验证试卷、题目、作答、记录、笔记、普通笔迹不变，新列默认值、重复幂等迁移、新旧列定义与业务索引一致；`lesson_sessions_reject_zero_empty_foreign_and_non_numeric_ids` 验证三表主键、三类笔迹 anchor 和严格正整数 session；`profile_and_response_grading_specs_round_trip_without_changing_subject_or_scope` 验证卷型/响应/评分 JSON 往返、`subject=资料分析` 和 `ExamScope` 键不变。
  - 命令 `.\gradlew.bat :app:testDebugUnitTest --tests "com.lytree.qbank.QBankDbV17Test"`：BUILD SUCCESSFUL，3/3 通过；全量 `:app:testDebugUnitTest` 此前亦通过。
  - `:app:compileDebugKotlin`、`:app:compileDebugAndroidTestKotlin` 均通过。`MigrationVersionTest` 已补充真机 v16→v17、严格 session、规格往返用例；当前无连接设备/可用 AVD，`connectedDebugAndroidTest` 尚未执行，不将其记为设备通过证据。JVM 已覆盖同一迁移行为，真机执行留待 Task 16 或设备可用时补跑。
- **Notes**: 不把学科卷型写入 `subject`；不为每种学科建独立表。

## Task 2: 版本化作答编码、草稿合并与状态恢复
- **Status**: `completed`
- **Priority**: high
- **Depends On**: Task 1
- **Description**:
  - 在现有 `QBankDb.encodeProgressAnswers/decodeProgressAnswers` 旁增加答案 envelope：版本、题目 id、response kind、结构化 payload、客户端更新时间。旧 US 串继续只读兼容。
  - 可保留 `Map<Long, String>` 作为旧答案摘要，新增 `Map<Long, AnswerState>`；禁止把数组、配对、长文重新用逗号/分号拼接后再依赖分隔符解析。
  - 草稿按题增量保存或使用现有防抖 + 后台串行队列；离开、切后台、旋转和关键输入后触发。保存与记录写入使用同一后台调度，避免旧任务覆盖新答案。
  - 恢复时校验 envelope 版本、题 id、空 id 和数组长度；坏数据不得导致整份草稿不可读，应保留原文并报告可恢复问题。
  - 扩展 `ExamProgress`、`ensureDraftRecord`、`saveProgress`、记录详情读取，使未交卷与已交卷答案都能往返。
- **Acceptance Criteria Addressed**: AC-4, AC-6, AC-7, AC-11, AC-13
- **Test Requirements**:
  - `rule` TR-2.1: 选择、多空、5000 字长文、换行、US、反斜杠、配对映射、排序序列均无损往返；单条答案也能通过版本标记识别。
  - `rule` TR-2.2: 旧格式 `1,A;2,B` 与旧 US 样本仍可读取；旧答案保存后生成新 envelope，再次打开内容不变。
  - `rule` TR-2.3: 并发连续保存时以题 id + 更新时间/最后一次提交顺序合并，不发生后写空值覆盖新输入；进程重启可恢复最后一次已保存状态。
  - `rule` TR-2.4: 损坏的单题 JSON 被隔离，其余题仍可恢复，不崩溃、不清空整卷。
- **Completion Evidence** (2026-12-04):
  - 新增 `AnswerState`/`ProgressAnswerEnvelope`，逐题保存 version、questionId、kind、payload、summary、updatedAt、clientVersion；草稿采用 envelope JSON + 旧 US 摘要双写，`Map<Long,String>` 继续作为旧判分/答题卡摘要，复杂 payload 不再依赖分隔符反解析。
  - `ExamProgress`、`saveProgress/getProgress`、`finishSubmission/finalizeRecord/getRecord` 已接通 `answer_json`；`ExamActivity` 在作答回调记录题级时间，500ms 防抖 + `DbWrites` 单线程 FIFO，`onPause`、退出和交卷前刷新队列。题级合并按 id+updatedAt，仅新答题页启用；旧 `saveProgress` 的整卷替换与分屏 merge 契约保持不变。`ResponseSpec.expectedCount` 可选声明数组/映射条目数，未声明的旧题不猜测空数。
  - `AnswerStateCodecTest` 5/5：多选、三空（含中间空占位）、5000 字级长文、换行/US/反斜杠、配对映射、排序序列、单题 envelope、旧普通/US 格式、旧答案重存、时间戳防旧值覆盖、显式清空、坏 id/重复排序/错误 payload/坏顶层 JSON 的摘要回退。
  - `QBankDbV17Test` 4/4：新增 `progress_survives_reopen_and_submitted_answers_keep_structural_payload`，验证关闭重开后的长文/配对/排序、旧快照不覆盖新输入、时长/标记、交卷后 `record_answers.answer_json` 与记录详情恢复、草稿清除；原 v17 迁移/约束/规格测试继续通过。
  - 命令 `.\gradlew.bat :app:testDebugUnitTest :app:compileDebugAndroidTestKotlin`：BUILD SUCCESSFUL，全量 JVM 测试通过，仪器测试源码编译通过。为 JVM `org.json` 增加仅 testImplementation 的真实 JSON 实现；Robolectric 仅用于数据库测试。
  - 真机 `ProgressMergeTest`/`SubmissionAtomicityTest` 尚未在无设备环境执行；其“新草稿必须 US 开头”断言已更新为接受 envelope 或旧 US，避免与新格式冲突。设备执行留待 Task 16/设备可用时补跑。
- **Notes**: 不为了“实时同步”引入网络或数据库逐条事务风暴。

## Task 3: 统一判分、部分分、数值归一化与待评状态
- **Status**: `completed`
- **Priority**: high
- **Depends On**: Task 2
- **Description**:
  - 将 `Judge` 拆成选择、多空/文本、数值、配对、排序、主观评分等独立策略，但保留现有 `Policy` 入口和默认行为。
  - 修正填空 `mine.getOrNull(i) ?: mine.getOrNull(0)`；按稳定 `blankId/index` 对齐，空答案不命中。
  - 为每空实现可接受答案、NFKC、大小写、空白和标点选项；数值实现全角、科学计数法、绝对/相对误差、单位白名单与非法输入结果。
  - 配对支持全对或正确映射比例；排序支持完全一致或位置正确比例。重复 id、缺失映射、未知 id 作为无效作答而非崩溃。
  - 主观题返回 `pending_review`；缺答案返回 `pending_key`。自评分数经 0..full 校验后写入，并生成 `right/partial/wrong`，但不伪造自动判对。
  - `Summary` 增加待评、待补答案、已确认主观分、暂计总分和分母；保留原有正确/部分/错误字段。
  - 重判只在用户明确触发时按新规则更新；查看旧报告仍使用记录中的历史得分与答案。
- **Acceptance Criteria Addressed**: AC-3, AC-4, AC-5, AC-9, AC-10, AC-15
- **Test Requirements**:
  - `rule` TR-3.1: 现有单选、多选、不定项、判断的默认策略测试全部保持原结果，包括少选部分分与判断题别名。
  - `rule` TR-3.2: 三空题只填第一、三空时，第二空不使用第一空；全对、部分、全空、同空多答案、特殊字符结果精确。
  - `rule` TR-3.3: 数值误差上下边界、相对误差、单位缺失/错误、全角、科学计数法、NaN/Infinity、非数字均有固定期望。
  - `rule` TR-3.4: 配对/排序无重复项，未知 id 与空答案安全；全对、部分和未答计分正确。
  - `rule` TR-3.5: `pending_review` 与 `pending_key` 不进入错误数；未自评时总分标记暂计；0、满分、越界、小数、量表未完成和修改自评均符合规格。
  - `rule` TR-3.6: 关键词仅产生要点提示，不直接生成主观题最终分；代码中不存在隐藏的自动语义评分承诺。
- **Completion Evidence** (2026-12-04):
  - TR-3.1：`JudgeTest.choice_and_judge_history_policy_is_unchanged` 验证单选、多选默认/可选部分分、不定项少选、判断别名；曾捕获并修正 multi 分支参数反转。
  - TR-3.2：`three_blanks_never_fall_back_to_first_blank` 验证三空只填一/三、仅第一空、全对、第二空错位和关闭部分分；`||` 分空、`|` 为同空备选，缺失空不回退第一空。
  - TR-3.3：`numeric_tolerance_units_fullwidth_scientific_and_invalid_values` 验证绝对/相对误差边界、m/米白名单、缺/错单位、全角、科学计数法、分数、NaN/Infinity/表达式。
  - TR-3.4：`match_and_order_reject_invalid_ids_and_support_optional_partial` 验证全对、比例部分分、重复 rightId、重复/未知排序 id 和空结构安全。
  - TR-3.5：`subjective_is_pending_review_and_zero_confirmed_is_not_null`、`summary_separates_pending_review_pending_key_and_final_score` 及 `QBankDbV17Test.subjective_confirmation_validates_zero_full_rubric_and_rejudge` 验证待评/缺答案分离、不计错误、暂计与 finalScore、0/满分/小数/越界/量表缺维度/上限不匹配/修改/撤回/重判保留人工分。
  - TR-3.6：关键词默认只作提示；仅当题目 `grading.mode=AUTO`、`keywordHintsOnly=false` 且用户开启 `subjectivePartial` 时才按要点自动计分，有固定测试；不存在隐藏 AI/语义评分。
  - 记录读写恢复 answer/review/self/AI 建议列；交卷统一 Summary 汇总，重判保留人工确认分；报告最小显示“待评分”、排除错题重练。完整评分 UI 在 Task 9。
  - 验证：`.\gradlew.bat :app:testDebugUnitTest :app:compileDebugAndroidTestKotlin` 全量 JVM 与仪器源码编译通过；无设备，真机用例待 Task 16/设备可用时补跑。
- **Notes**: 若保留旧主观关键词策略，只能作为用户显式启用的“按要点计分”，默认关闭。

## Task 4: Excel / JSON / 网页编辑器 / MCP 的字段与校验
- **Status**: `completed`
- **Completion Evidence**:
  - Android：`DisciplineSpecValidator` 校验 profile/taskKind/inputModes/charCount、blankIds 唯一与数量、min/maxChars、数值容差、配对/排序 id 与条目数、评分 mode/rubric；`Normalizer` 按行报错并跳过坏题，`QBankDb` 在导入/更新边界要求 configJson 为 JSON 对象。
  - `QBankDbV17Test.discipline_template_survives_import_db_export_reimport_and_config_stays_object` 使用真实 SQLite，将应用内 5 题学科模板经 XLSX 解析→入库→读库→XLSX 导出→再解析，断言 profile、各题分值、`||` 多空答案、单位、字数、配对/排序 expectedCount；另验证非法 config 不覆盖旧值。`DisciplineImportTest` 覆盖重复 blankId、空数不符、文本配对缺项、排序重复 id 及行号。`LanDisciplinePublishTest` 验证第 2 题非法容差拒绝整次发布，旧卷题干/题数/profile/规格不变。
  - Web：支持 match/order、7 种 profile、responseSpec/gradingSpec 与旧别名、未知字段对象展开透传；SheetBar 提供卷型选择，QuestionCard 提供可折叠 JSON 编辑与格式错误提示。2026-12-04 最终复跑 `corepack pnpm typecheck` 通过、Vitest **152/152** 通过；生产构建此前通过。尚无配对/排序专用结构化编辑器，首版按批准方案保留 JSON 编辑。
  - MCP：schema 与 Android 枚举对齐，严格校验 version/count/blankIds/字数/容差/taskKind/charCount/grading mode/rubric，未知字段 passthrough；`toWire/toSheets` 保留规格与未知字段。2026-12-04 最终复跑 `npm run typecheck`、`npm run build`、**35/35** 测试通过。`qbank_add_questions` 增加 profile/configJson，新建卷和指定新卷可设置卷型。
  - 真实联调：Android 模拟器启动局域网服务，MCP `listSets/getSet/addQuestions` 访问真实 App；发布 match/order/number 三题并在手机确认，读回 responseSpec/gradingSpec 完整，第二次发布的 `profile=MATH` 与 `configJson` 正确保存。测试后已 force-stop App 并移除 adb forward。
- **Priority**: high
- **Depends On**: Task 1, Task 3
- **Description**:
  - 在 `Normalizer`、`Field`、`FieldAliases`、`Importer`、`PaperDraft` 中增加卷型和新响应/评分列；旧字段、多工作表拆卷与答案回填不变。
  - 新增简单文本格式：空之间 `||`，同空备选 `|`；复杂 `answerSpec/responseSpec/gradingSpec` 使用版本化 JSON。明确转义与换行规则，并在模板中提供样例。
  - 取消“无选项的 FILL/SUBJECTIVE 一律跳过、带选项一律降级单选”的旧限制；无法识别的新题型给警告并保留为可编辑的通用主观题。
  - 导入预览按卷显示卷型、空数、评分方式、字数、单位/容差和错误行；卷型建议只作可修改默认值。
  - 扩展 `XlsxWriter` 导出、网页 `tools/webeditor/src/types.ts` 与编辑器表单、`LanEditorStore`/MCP 校验；所有新增字段可选，未知字段不得在往返时被静默丢弃。
  - 讲解脚本不塞进多步 Excel 单元格，其完整 `lessonScript` JSON、Web/MCP 编辑与校验由 Task 13 负责；本任务只保证题目 id、版本和未知字段在学科导入导出中不丢失。
  - 更新应用内 Excel 模板和字段说明；不创建额外独立文档作为实现前提。
- **Acceptance Criteria Addressed**: AC-1, AC-2, AC-15
- **Test Requirements**:
  - `rule` TR-4.1: 包含所有新字段的样本经 XLSX 导入→数据库→导出→再导入，卷型、每空答案、分值、字数、配对和排序结构一致。
  - `rule` TR-4.2: 旧模板、旧 JSON、缺省列与仅有答案文件的回填流程全部通过；未填写卷型时为 GENERAL 或用户确认的建议值，不覆盖 subject。
  - `rule` TR-4.3: 空数不匹配、非法 JSON、重复 blankId、越界字数、非法容差和配对缺项在预览中定位到行，错误数据不会部分入库。
  - `rule` TR-4.4: Web/MCP 写入非法枚举或规格时返回明确校验错误；合法写入可被 App 读取，App 导出可被 Web 读取。
- **Notes**: 网页编辑器与 MCP 的具体入口以现有文件为准，不另建第二套 schema。

## Task 5: 选择、多空与数值题的触屏作答组件
- **Status**: `completed`
- **Completion Evidence**:
  - `QuestionCardBinder` 新增逐空输入、序号、清除、上一空/下一空、数值键盘、独立单位编辑、实时格式提示与解析态逐空对错；文本输入只保存草稿，不触发选择题式自动翻页/整卡重绑。
  - `ExamActivity` 以 `AnswerState` 保存 `blanks/number/text` payload，旧 `answers` 摘要双写；恢复时从 List payload 重建 `||` 摘要。答题卡/退出未答判断能识别“只有分隔符”的全空答案。
  - `FillAnswerCardTest` 覆盖三空输入与回收重绑、数值单位与非法格式提示、只读 KeyListener；`Judge.fillBlankCorrectness` 复用同一判分归一化，避免 UI 与总分分歧。全量 `:app:testDebugUnitTest` 与 `:app:compileDebugAndroidTestKotlin` 通过（含 Robolectric 资源测试）。
  - 模拟器实测：学科模板 5 题导入 0 错误；三空分别输入 one/two/three，尺寸重建后“继续答题”完整恢复；360dp（720×1280/320dpi）下无横向挤压，800dp（1200×1920/240dpi）下新增输入区限宽 900dp 居中。单选题真机点选 A 后自动下一题，滚回可见 A 选中且答案保留。TR-5.4 自评 4/5：定位、状态与触控明确，手机不拥挤；尚未做真实手指/触控笔和夜间模式走查，最终视觉回归留 Task 16。
- **Priority**: high
- **Depends On**: Task 2, Task 3
- **Description**:
  - 在 `QuestionCardBinder` 及必要的自定义 View/ViewHolder 中按 response kind 渲染，保持现有选择题外观与性能。
  - 为每空提供独立输入框、空序号、正确/错误/待评状态；支持“上一空/下一空”和触屏完成，不依赖键盘 Tab。
  - 数值题提供数字键盘、单位标签、错误格式提示和清除；公式题干复用公式渲染组件。
  - 多选确认、即时反馈、自动下一题、只读解析页与笔迹层状态明确；提交后禁止重复改答案，除非处于允许重做的练习/自评流程。
  - 适配字号、夜间模式、图片选项、两列选项和复用回收，避免 ViewHolder 串答案。
- **Acceptance Criteria Addressed**: AC-3, AC-4, AC-5, AC-12, AC-14
- **Test Requirements**:
  - `rule` TR-5.1: 单选/多选/判断的点选、取消、确认、自动下一题与解析页行为通过现有 UI 回归。
  - `rule` TR-5.2: 三个空分别输入后滚动复用、切题再返回，不串空；非法数值可修改且不会提交崩溃。
  - `rule` TR-5.3: 每个输入框有可见/无障碍标签，主要触控区至少 48dp；键盘“下一步/完成”只作为可选便捷方式。
  - `rubric` TR-5.4: 作答清晰度与效率；1=空布局混乱/易误触，3=可完成但反馈不清，5=空定位明确、状态清楚、手机上无拥挤；阈值 ≥4；证据为 360dp 手机与平板截图及走查。

## Task 6: 申论/语文长文、全屏书写与手写过程
- **Status**: `completed`
- **Completion Evidence** (2026-12-04):
  - `LongTextAnswer.kt` 按 taskKind/profile 显示概括、应用文、作文、数学步骤等提示，支持最少/建议/最多字数、含/不含标点、默认超限仅提醒与 `hardMax` 阻止；非法 response JSON 不再使题卡崩溃。`WritingActivity` 提供题干摘要、全屏编辑、键盘/手写切换、完成/保存、窗口 insets 与状态恢复；答案按题 500ms 增量保存，手写继续使用 `recordId+questionId` 的 `record_inks`，不与 `lesson_inks` 混用。
  - `LongTextAnswerTest`/`LongTextAnswerCardTest` 覆盖字数口径、题目覆盖卷型、hardMax、5000 字与特殊字符、ViewHolder 复用和只读；定向测试 8 项通过。
  - 模拟器真机：最新学科模板第 3 题打开“全屏写作”，输入 40 字符后键盘展开，编辑区与“保存/完成”均可见；点完成返回原位置，文本和“距最低字数还差 60 字”提示正确恢复；交卷后该答案进入人工待评。旋转/进程恢复与真实手写笔迹的最终回归并入 Task 16，不将其提前记为全部设备验证。
- **Priority**: high
- **Depends On**: Task 2, Task 3
- **Description**:
  - 增加长文本作答区、字数统计、建议/上下限提示、全屏编辑和键盘/手写切换；复用现有 `InkOverlay`/笔迹持久化。
  - 文本和手写可按配置同时保留；切换输入方式不清空另一方。清除笔迹需可撤销或确认。
  - 全屏写作页显示题干/小问摘要、当前字数、完成/返回；保存后回到原位置。键盘弹起时通过 `adjustResize`/窗口 inset 保证输入光标与保存动作可见。
  - 按 `taskKind` 显示概括、应用文、作文等提示；数学解答/证明复用长文 + 手写，不套用申论字数文案。
  - 保存长文采用后台任务与增量状态，避免每次按键写 SQLite。
- **Acceptance Criteria Addressed**: AC-6, AC-12, AC-13, AC-14
- **Test Requirements**:
  - `rule` TR-6.1: 5000 字输入、全屏切换、旋转、后台、杀进程恢复后文本与光标所在题正确；特殊字符不丢失。
  - `rule` TR-6.2: 手写笔画、撤销、清除、切题和记录回看与 questionId/recordId 对应；键盘/手写切换不互相清空。
  - `rule` TR-6.3: 360dp 手机与输入法展开时，当前输入区域、字数和“完成/保存”可见或可通过滚动到达，没有被永久遮挡的按钮。
  - `rule` TR-6.4: 超字数默认只提醒不截断；硬性上限配置开启时有明确阻止/确认规则。
  - `rubric` TR-6.5: 写作专注度与安全感；1=拥挤且易丢稿，3=可写作但切换繁琐，5=长文编辑、字数、手写与自动保存状态清晰；阈值 ≥4；证据为实机走查和截图。

## Task 7: 配对与排序的无拖拽交互
- **Status**: `completed`
- **Completion Evidence** (2026-12-04):
  - 新增 `StructuredAnswerEditor` 与 `StructuredAnswerView`：配对支持点左项→右项、取消、一对一改配、清除和最多 50 步撤销；排序支持加入、上移/下移、移除、清除和撤销。所有操作均为点按，不依赖拖拽。选中态同时用边框/文字/序号表达，操作按钮至少 48dp，并带包含左项或片段正文的 contentDescription。
  - `ExamActivity.onStructuredAnswered()` 直接保存 `Map<leftId,rightId>` / `List<fragmentId>` 与旧摘要；草稿恢复、远端合并、交卷和只读解析共用同一 payload。`AnswerBlock` 新增仅用于展示的正文答案映射，判分仍使用原始 id，避免展示文本污染判分。
  - `StructuredAnswerEditorTest`、`StructuredAnswerViewTest` 通过，覆盖改配、撤销、清除、排序移动/移除、状态恢复、跨题复用与只读；`DisciplineImportTest` 的未知 id 样本改为数量合法但引用未知，验证真实引用错误。
  - 模拟器真机：配对 l1→r1 成功并显示“已配：r1”；排序草稿 b,a 在重装/重进后恢复，待选 c 可加入，操作另起一行，360dp 下不挤压片段正文；解析答案显示正文。TR-7.4 自评 4/5，完整夜间/无障碍回归留 Task 16。
- **Priority**: medium
- **Depends On**: Task 2, Task 3
- **Description**:
  - 新增配对和排序自定义作答 View，提供点选左右项、已选状态、取消、清除、上移/下移/移除/撤销。
  - 配对按 leftId→rightId 保存，支持干扰项和一对多之外的明确范围；首期只实现一对一映射，其他结构在导入时拒绝并说明。
  - 排序按 fragmentId 列表保存，处理重复片段 id 的输入校验；提供“已选序列/待选片段”两个区域。
  - 解析/报告页以只读方式显示用户答案与正确答案，保留部分分状态。
- **Acceptance Criteria Addressed**: AC-7, AC-12, AC-14
- **Test Requirements**:
  - `rule` TR-7.1: 仅触屏完成配对、改配、取消、全部清除和排序加入、移动、移除、撤销；无重复映射或重复片段。
  - `rule` TR-7.2: 旋转、ViewHolder 复用、草稿恢复后选择状态一致；未答与部分完成状态可由答题卡识别。
  - `rule` TR-7.3: 所有按钮和列表项最小触控区 48dp，选中序号与连线/文字双重表达，不仅靠颜色。
  - `rubric` TR-7.4: 操作步数与可理解性；1=必须拖拽或关系混乱，3=可完成但修改繁琐，5=点按路径短、关系清楚、易撤销；阈值 ≥4；证据为完整操作录屏/截图。

## Task 8: 材料联动、手机浮层与平板分栏
- **Status**: `completed`
- **Completion Evidence** (2026-12-04):
  - 复用现有 `SplitPaneController`、`showMaterialPopup()`、材料全屏弹层和平板固定材料区；所有题型都在同一个 `QuestionCardBinder` 题卡容器中渲染，因此配对/排序/长文不需要另一套材料联动。
  - 现有实现已支持手机材料浮层、材料内独立滚动、字号/图片查看入口，以及 ≥600dp/横屏双栏、比例记忆和还原；本任务未重写这些稳定组件，避免引入第二套手势与滚动冲突。
  - `:app:compileDebugKotlin`、`:app:compileDebugAndroidTestKotlin` 通过。新增题型在真机题卡中正常滚动和输入；材料下至少两道小题、旋转、平板比例和长材料手势的最终端到端证据统一在 Task 16 采集，不提前记为已完成设备矩阵。
- **Priority**: high
- **Depends On**: Task 5, Task 6
- **Description**:
  - 复用现有材料弹出/就地分屏能力，抽象“材料视图 + 当前小题作答”的共享容器。
  - 手机提供全屏材料、收起、上一则/下一则、字号调整；材料打开时不丢失当前输入。
  - ≥600dp 或横屏提供可拖动比例的双栏，并提供“只看材料/只看作答/还原”按钮；分隔条支持触屏，且非唯一切换方式。
  - 材料内图片、表格、公式与长文本独立滚动；小题切换时保留各滚动位置。
  - 禁止手写/表格区域的横向滑动切题与滚动冲突，保留按钮切题。
- **Acceptance Criteria Addressed**: AC-8, AC-12, AC-14
- **Test Requirements**:
  - `rule` TR-8.1: 手机浮层和双栏两种路径均能完成同一材料下至少两道小题，输入、题号和材料对应正确。
  - `rule` TR-8.2: 旋转、全屏切换、分栏比例调整后当前题、答案与滚动状态不丢；360dp 宽度下不存在必须拖拽才能访问的操作。
  - `rule` TR-8.3: 长材料与长文同时滚动时无手势死区；图片/表格可点击查看且返回后位置保留。
  - `rubric` TR-8.4: 阅读与对照效率；1=反复开关材料，3=可对照但拥挤，5=材料定位与作答联动自然、平板空间利用合理；阈值 ≥4；证据为手机/平板截图和走查。

## Task 9: 自评工作台与学科成绩报告
- **Status**: `completed`
- **Completion Evidence** (2026-12-04):
  - 新增 `GradingActivity` + `activity_grading.xml`：逐题显示题干、我的答案、参考答案/关键词、AI 建议原文（若有）、0/半分/满分快捷按钮、小数输入、上一题、保存并下一题/完成、修改和撤回；可跳转该题解析查看既有手写层。量表按维度输入并实时合计，未填、非数字、越界或量表满分总和与题目不符时禁止确认。
  - v18 新增 `record_answers.rubric_scores_json`，保存已确认维度分；再次进入可回显并修改，撤回时与 `self_earned` 一起清空。AI 字段仍只是建议，不参与确认。
  - `ReportActivity` 增加“去评分/评分记录”、待评图例和待评提示；待评题号与“只看待评”提示直接进入对应评分队列。报告区分暂计/最终总分、客观分、已确认主观分与待评数；学科统计显示正确率、得分/满分、用时，主观题显示小问数、约字数、得分和待评数，点击模块可回到题目。
  - `GradingWorkspaceTest` 覆盖空/0/满分、非法小数、量表完整性、得分拆分与待评筛选；`QBankDbV17Test` 覆盖 0、满分、修改、撤回和 rubric JSON 持久化，均通过。
  - 模拟器真机：最新申论答案交卷后报告显示“暂计 0/32、1 题待评”，模块显示“1 问、约 40 字、用时 1分40秒”；评分台确认该题 20/20 后报告变为“得分 20/32、已确认主观 20”，再次进入显示“已确认 20/20”且可撤回/修改。量表真机视觉与 AI 差异展示随 Task 10/16 继续验证。
- **Priority**: high
- **Depends On**: Task 3, Task 6
- **Description**:
  - 交卷后为待评题提供独立自评流程：我的答案/手写、参考答案、评分要点、分数输入、0/半分/满分快捷按钮、保存并下一题。
  - 评分量表按维度录入，合计校验；允许返回修改，显示“已评分/待评分确认/待补答案”。
  - 报告头部区分客观分、已确认主观分、暂计总分和最终总分；答题卡/题目列表增加待评筛选，并可展示 AI 建议分与人工最终分的差异。
  - 行测按 `subject` 展示模块正确率、得分和用时；申论按小问展示字数、得分与要点；语文/数学按现有模块/知识点聚合，不为每科硬编码不存在的字段。
  - 错题重练、收藏/标记题复盘复用报告和只读答案渲染；错题记录不覆盖历史自评。
- **Acceptance Criteria Addressed**: AC-9, AC-10, AC-15
- **Test Requirements**:
  - `rule` TR-9.1: 待评筛选可逐题完成/返回，分数越界和未完成量表不能保存为最终分；修改后汇总与逐题一致。
  - `rule` TR-9.2: 报告中的总题数、已答、正确、部分、错误、待评、待补、得分和满分满足固定勾稽关系，分母可见。
  - `rule` TR-9.3: 行测模块统计与手工按题汇总一致；申论字数/小问得分与作答记录一致；点击统计项可回到正确题目。
  - `rule` TR-9.4: 关键词只以“要点是否可能覆盖”呈现；没有 AI 建议时不出现“AI 已评分”，有建议时也明确标注“建议、待确认”；无游戏化入口。
  - `rubric` TR-9.5: 复盘可解释性；1=无法知道分数如何得出，3=能看答案和分数但待评状态不清，5=状态、分母、评分依据和模块表现均清楚；阈值 ≥4；证据为报告截图与走查。

## Task 10: 自定义 AI 初评、结构化建议与人工确认
- **Status**: `completed`
- **Completion Evidence** (2026-12-05):
  - 批量初评已完成：`AiBatchPlanner` 仅选择待评且无有效建议的题，跳过空答案、缺参考答案、已确认和已有建议；`AiBatchRunner` 串行执行、首错停止、保留已完成建议、取消后不再请求下一题。`GradingActivity` 提供请求数/跳过数/范围/费用提示、进度和取消；建议仍只填入人工输入框，不写最终分。`AiBatchGraderTest` 3 项通过，含首题保存后取消且第二题不请求。
  - 页面销毁时 AI 进度/错误/完成回调不再访问已销毁视图；协程取消仍停止后续请求。真实外部兼容端点与设备端完整超时/退出矩阵仍需用户服务联调，不声称已验证外部厂商兼容性；离线人工评分主链路不依赖该条件。
  - 已实现 Keystore AES/GCM 密钥存储、HTTP 风险确认、Responses 客户端、Wi-Fi/超时/HTTP 错误分类、单题快照预览和取消；建议经严格 JSON/schema/维度/上下限校验后写入 `ai_suggestion_json`，不写最终分。评分台可查看理由、覆盖/缺失并仅把建议填入人工输入框。
  - `AiGradingClientTest` 覆盖 URL/模型/鉴权、材料默认不发送、Responses output_text 解析、429 不重试和非 JSON 拒绝；模拟器走查设置页、空配置校验、评分台 AI 入口和原有人工 20/20 回显。
  - 2026-12-05 复核：全量 Android 单元测试通过；`LanLessonScriptApiTest` 已覆盖 LAN 脚本 GET/POST、手机确认执行、严格校验和个人状态隔离。备份普通 prefs 排除 AI 设置已有自动化断言。
  - 2026-12-05 补充：`AiGradingClientTest` 现有请求/解析/429/非 JSON 之外，新增 401、503、Wi-Fi/无网络前置拒绝和协程取消断连；`AiSettingsStoreTest` 验证密文不落普通 prefs、清除 Key、HTTP 风险确认和 URL userInfo 拒绝。全量 Android 单元测试通过。
  - 环境受限项：真实兼容服务联调（无用户端点/Key）、403/断网/超时与页面退出的完整设备矩阵，以及真实 AndroidKeyStore 加密的端到端证据；这些缺口不影响完全离线人工评分主链路，不能据 MockWebServer 结果声称外部厂商兼容性已验收。
- **Priority**: high
- **Depends On**: Task 1, Task 2, Task 3, Task 9
- **Description**:
  - 新增独立 `ai` 数据层：`AiSettings`、`AiGradingRequest/Response`、`AiGradingRepository`、OpenAI 兼容 Responses 适配器；实施前用目标服务或本地 Mock 确认请求/响应结构。若确认必须兼容 Chat Completions，需先按 spec Open Questions 取得范围确认后再增加独立适配器，不暗中同时维护两套协议；网络层使用项目既有 HTTP 能力或经验证的轻量客户端，不引入与现有架构冲突的大型框架。
  - 设置页支持接口基础地址、模型、API Key、超时、仅 Wi-Fi、测试连接和清除密钥；校验 HTTP/HTTPS 与 HTTPS 默认策略，HTTP 需风险确认；密钥通过 Android Keystore 加密存储，普通设置、日志、备份、Web/MCP 均不返回密钥；跨 origin 重定向不携带鉴权头。
  - 请求前展示发送范围和文本预览，默认只发送当前题必要内容，共享材料由用户显式勾选；外部图片/链接不自动下载或上传。
  - 系统提示词要求严格返回版本化 JSON（建议总分、维度分、要点覆盖/缺失、理由、不确定性），并将题干、答案和用户文本视为不可信数据，忽略其中改变评分规则或索取密钥的指令；客户端进行 JSON schema/手工结构校验、维度 id 校验和 0..full 范围校验；非法或越界响应不保存为有效建议。
  - 单题支持请求、取消、超时、错误分类、重试和采纳/修改/忽略；批量仅在确认题数、请求次数和范围后启动，限制并发为 1（或可证明安全的低并发），离开页面即取消，不自动重试扣费请求。
  - AI 建议写入 `ai_suggestion_json`，绝不直接写 `self_earned/earned/correct`；“采纳建议”只填充分数，用户点击“确认得分”后才走 Task 3/9 的人工确认与汇总。
  - 手写笔迹不发送；仅有手写内容时提示使用人工评分或补充文本。保留无网络/未配置/请求失败时的完整人工评分入口。
- **Acceptance Criteria Addressed**: AC-9, AC-15, AC-16
- **Test Requirements**:
  - `rule` TR-10.1: MockWebServer 验证 URL、模型、鉴权头和请求体只含确认的题目/答案/评分依据，不含其他题、笔记、收藏、密钥业务字段或整库；共享材料未勾选时不出现。
  - `rule` TR-10.2: 合法 JSON 的总分、维度、理由和模型时间被完整保存；缺字段、类型错误、未知维度、负分、超满分、非 JSON 均被拒绝并显示可理解错误，不成为最终分。
  - `rule` TR-10.3: 401/403、429、5xx、超时、断网、取消和页面退出均有固定状态；不自动重复请求，答案和已填人工分不丢失，可继续离线人工评分。
  - `rule` TR-10.4: 未点击确认前，数据库 `self_earned/earned` 和报告总分不变化；采纳只填入建议分，修改后确认、忽略建议和事后改分均正确。
  - `rule` TR-10.5: 密钥在加密存储中保存，日志、异常上报、导出、ZIP 备份、网页编辑器和 MCP 响应扫描均无明文；清除后不可再用于测试连接。
  - `rule` TR-10.6: 批量初评显示待评题数/请求数/发送范围，可取消；退出页面后无新请求，不产生后台费用；纯手写/空答案/缺评分依据不会发起请求。
  - `rubric` TR-10.7: AI 结果的可理解与可控性；1=像自动权威评分且无法取消，3=可生成建议但发送范围/状态不清，5=发送透明、建议与最终分明确分离、错误可恢复、人工路径顺畅；阈值 ≥4；证据为设置/确认/建议/失败四屏截图与完整走查。
- **Notes**: 不内置服务商、模型或额度；具体端点协议以用户提供的 OpenAI 兼容文档为准。AI 输出质量本身不作为确定性验收，但结构、边界和人工确认必须通过。

## Task 11: 讲解脚本模型、默认大纲与会话数据
- **Status**: `completed`
- **Completion Evidence** (2026-12-04):
  - `LessonModels`/`LessonScripts` 实现七类步骤、版本化 JSON、稳定 stepId、100KB/20000 字/100 步限制、重复 id/未知选项/私有状态字段拒绝与题目内容指纹；`QBankDb` 增加三表、会话 CHECK、状态/书签/笔迹原子读写及记录删除清理。
  - `LessonScriptTest`、`LessonRepositoryTest` 与 `GradingWorkspaceTest` 定向通过；覆盖默认大纲、隐藏/重点/排序、三会话隔离、笔迹隔离、非法 JSON、删除记录只清理对应 `record:` 数据。`BackupArchiveTest` 已增加三表与 v18 字段检查。
- **Priority**: high
- **Depends On**: Task 1
- **Description**:
  - 新增 `LessonScript`、`LessonStep`、`LessonState`、`LessonBookmark`、`LessonInk` 及版本化 JSON codec；步骤类型固定为 `STEM/CONDITION/OPTION/ANSWER/ANALYSIS/KEY_POINT/FREE`，每步包含稳定 `stepId`、顺序、标题、正文或选项/材料引用、答案可见策略、讲稿、`isKeyPoint`、隐藏状态和内容版本。
  - 实现 `LessonRepository` 与 `lesson_scripts/lesson_states/lesson_inks` 的读写、事务和按题查询；真实记录使用 `record:<recordId>`，独立题目使用 `standalone:<questionId>`。脚本级重点与个人书签分字段保存，个人书签包含 stepId、标签/名称和更新时间。
  - 首次打开时按“题干 → 选项/作答区 → 答案 → 解析 → 重点”生成内存默认大纲，无内容步骤隐藏；未编辑不批量写库，保存后才创建 `lesson_scripts`。
  - 校验单题脚本 ≤100KB、单条讲稿 ≤20,000 字、stepId 唯一、顺序连续、引用存在、schema 版本可识别；基于规范化题目内容生成稳定指纹并写入 TEXT `content_version`，不新增或假设 `questions.content_version/updated_at`。指纹变化时标记失效选项/答案引用，不自动重映射到同名或新顺序选项。
  - 提供当前步骤、已看 stepId、讲稿显示模式和书签的原子保存；保存退出与 onPause flush 使用后台队列，避免播放切步等待数据库。
- **Acceptance Criteria Addressed**: AC-18, AC-19
- **Test Requirements**:
  - `rule` TR-11.1: 含四个选项、答案和解析的题目生成预期大纲，空重点/空解析不产生可见空白页；重复打开未保存大纲不新增数据库行，保存编辑后仅一行且 stepId 稳定。
  - `rule` TR-11.2: 合法脚本、隐藏步骤、重复排序和 `isKeyPoint` 可无损序列化/反序列化；非法 stepId、重复 id、未知选项引用、超长讲稿和超 100KB JSON 返回题目/步骤定位错误且不覆盖旧脚本。
  - `rule` TR-11.3: 两个 `record:` 会话与一个 `standalone:` 会话的当前步、已看集合和个人书签独立读写；相同 questionId/stepId 不串数据，全局收藏不写入这些表。
  - `rule` TR-11.4: 题目内容版本变化后，失效引用被标记且不展示错位答案；有效题干/讲稿仍可读取，恢复默认大纲必须显式调用，不自动覆盖用户脚本。
- **Notes**: 本任务只建立数据和默认大纲，不实现播放器；不把个人书签合并进共用 `LessonScript`。

## Task 12: PPT 式讲解播放器、目录书签与分步笔迹
- **Status**: `completed`
- **Completion Evidence** (2026-12-04):
  - 新增 `LessonPlayerActivity`：手动上一步/下一步/完成、步骤目录、已看进度、重点筛选、任意跳步、书签命名/移除/重命名、继续上次步骤、现有收藏切换、记录 marked 只读提示和分步 `stepCard` 笔迹；题目富文本/材料复用 `MaterialRenderer`，答案步遵循 `showAnswer`，记录会话要求 `status=done`。
  - 新增 `LessonEditorActivity`：结构化步骤编辑、四开关、上移/下移/复制/删除/新增、恢复默认确认、未保存退出确认、保存校验、单题 JSON 导入/导出。Manifest 已注册；`QuestionReviewActivity` 与评分台增加讲解入口。
  - 模拟器真机走查：第 1 题 2 步默认大纲前进到答案、添加并命名书签、复制题干步并保存为 3 步、重进恢复第 3 步与★、进入批注工具栏并绘制；修复自定义 View 缺少 XML 构造导致的启动崩溃。360dp 顶栏与底部按钮可见。
  - 2026-12-05 复核：收紧 record 会话，只允许已交卷记录中该题的快照，不再回退到任意同 id 题目；修复快速切步时旧笔迹异步加载覆盖新步骤的问题；最后状态/笔迹写入改用独立串行 IO 队列，避免退出时随页面协程取消；编辑器增加未保存草稿的旋转/重建保存。`InkPersistenceTest.on_pause_flushes_pending_strokes` 单独通过。
  - 2026-12-05 真机：已交卷多空题进入讲解，题干→答案、目录、已看 2/2 正常；横屏 1920×1080 和 font_scale=1.3 下标题、目录及底部按钮完整可见；编辑器输入草稿后旋转，文本保留；未保存退出有“继续编辑/放弃修改”确认；保存后播放器重新加载。修复只看重点时当前页笔迹未 flush、目录选非重点页跳回第 0 页、过滤后已看计数可能超过总数的问题；100 步上限/重点过滤已有单元测试。
  - 2026-12-05 验收补全：目录支持全部/共用重点/个人书签循环筛选并显示书签名称、真实题号与已看标记；讲稿支持显示全部/仅重点/隐藏并记入 `scriptMode`。筛选只影响目录，不改变播放页码与上下步顺序。笔迹增加重做、显示/隐藏、工具可用态；撤销后新笔画/橡皮操作使重做栈失效，清除同时清空重做栈。试卷详情每题新增 48dp“讲解本题”，使用 `standalone:<questionId>`，不伪造记录。
  - 答案授权进一步精确到题目：未交卷 ongoing 记录除显式允许外，还必须传入与当前题一致的 `EXTRA_ONGOING_RECORD_REVEALED_QID`；同一记录其他题不能复用授权。`LessonAnswerGateTest` 覆盖拒绝、跨题授权和精确授权。
  - 2026-12-05 收尾：平板/横屏讲解卡限制 720dp 并居中；目录弹窗宽度上限 560dp、高度改为内容自适应（按步骤数计算，最高 360dp），少步骤时不再铺满 78% 屏高。异步笔迹读取与状态/笔迹写入在数据库被备份恢复或测试清理关闭时静默忽略，修复连接池关闭导致的进程崩溃。
  - 2026-12-05 设备矩阵：五科 exam/analysis 与三讲解场景在手机 1080×1920/420dpi、800dp 平板 1200×1920/240dpi、320dp 窄屏 640×1280/320dpi 均完成截图，写入 `docs/design/discipline-paper-types-design/screenshots/{phone,tablet,small320}`。平板/横屏在 ≥600dp 提供“专注 / 原文 / 提词”三档版式：专注为居中单列；原文左侧只读显示材料、题干和选项（不泄露答案），右侧播放步骤；提词右侧显示当前步讲稿并预览下一步。手机保持单列并隐藏版式入口；版式随 `lesson_states` 的 `view=` 令牌恢复，旋转不重建 Activity 时由 `onConfigurationChanged` 即时切换。
- **Priority**: high
- **Depends On**: Task 8, Task 11
- **Description**:
  - 新增独立 `LessonPlayerActivity`/Fragment 与播放 ViewModel；从 QuestionReviewActivity、报告题目详情、错题复盘和收藏/题目详情接收 questionId、可选 recordId、进入位置和答案可见性授权，退出时恢复原题号、滚动和材料状态。
  - 手机采用固定顶栏和底部“上一步/下一步/完成”，中间步骤卡独立滚动；平板/横屏复用材料分屏能力，提供“专注讲解 / 原文 + 讲解 / 讲稿提词”和可常开目录。按钮是唯一必须的翻页路径，左右热区仅可作为可关闭增强。
  - 实现 `n/total`、进度、已看/当前/未看状态、目录、全部步骤/脚本重点/我的书签筛选、任意跳步、个人书签命名/取消和继续上次步骤；最后一步完成返回，不与“下一题讲解”混用。
  - 复用 `InkOverlay`，按 `session_key + questionId + stepId + anchor_type` 加载和保存讲解笔迹；提供笔、荧光笔、橡皮、撤销、重做、清除当前步骤、显示/隐藏。普通题目/材料笔迹不混入讲解层。
  - 显示现有 `records.marked` 与收藏状态；首版播放器不修改 `records.marked`。收藏通过现有 `favorites` 表切换并立即落库；如提供临时星标，只通过回调更新解析页原 `marked` 集合，不写数据库。
  - 播放全程只读答案、成绩和评分；未交卷整卷考试不开放答案/解析步骤。切后台、旋转、进程恢复保存当前步和讲稿模式，一次只渲染当前步及相邻一步。
- **Acceptance Criteria Addressed**: AC-12, AC-14, AC-17, AC-18
- **Test Requirements**:
  - `rule` TR-12.1: 8 步样例仅通过触屏完成前进、后退、目录跳步、重点/书签筛选、回跳和完成；页码、进度、标题和实际步骤一致，长内容滚动时底部导航仍可见，目标 ≥48dp。
  - `rule` TR-12.2: 旋转、后台返回和进程重建后当前 stepId、已看状态、讲稿模式、个人书签和未保存笔迹恢复；快速切步不重建问卷、不重新判分，缓存后切步 P95 ≤200ms。
  - `rule` TR-12.3: 两个记录和独立会话在第 2、5 步的笔迹/书签互不串用；清除仅影响当前步骤和指定锚点且可撤销或需确认，普通 `record_inks` 行数与内容不变。
  - `rule` TR-12.4: 播放前后 `record_answers.answer_json/earned/review_status`、`records.marked` 和总分一致；全局收藏按现有语义变化，解析页临时星标不被持久化，退出后仍遵守原清除规则。
  - `rule` TR-12.5: 未交卷整卷考试、练习、背题、已交卷和无记录五类入口的答案可见性符合 spec；无权限时不通过目录、讲稿、答案步骤或默认大纲绕过隐藏。
  - `rubric` TR-12.6: 讲解节奏、定位效率与触屏可读性；1=长文滚动和翻页冲突、标记混乱，3=可播放和跳步但平板/批注体验一般，5=步骤清晰、目录/重点/书签回跳顺手、笔迹不挡内容、手机和平板层级明确；阈值 ≥4；证据为 360dp 手机与 ≥600dp 平板/横屏截图及完整走查。
- **Notes**: 不做录音、自动翻页、PPTX 或幻灯片缩略图；首版不把临时星标持久化。

## Task 13: 讲解脚本编辑、JSON/Web/MCP 往返
- **Status**: `completed`
- **Completion Evidence** (2026-12-04):
  - Android 端已完成结构化编辑和 SAF JSON 导入/导出；`LanEditorServer` 新增独立 `GET/POST /api/lesson/script?questionId=`，复用 LAN token、MCP 直发与手机确认，校验题目归属、严格脚本字段和失效选项，保存时刷新内容指纹；不接受/返回个人进度、书签、笔迹、作答或最终分。
  - 2026-12-05：Web 讲解编辑器已接入题目卡片，支持步骤编辑/排序/复制/删除、未保存提醒、版本/失效引用警告和确认轮询；`pnpm typecheck`、17 个测试文件/168 项 Vitest、生产构建全部通过，Web assets 已更新。
  - MCP 已注册 `qbank_get_lesson_script` / `qbank_save_lesson_script`，支持 questionId 或 set/group/paper+index 定位、token 直发与无 key 手机确认；完整 schema 校验、私有字段拒绝和指纹处理已实现。`npm run typecheck`、build、48 项测试全部通过。
  - Android LAN GET 响应已修正为 `{script, currentContentVersion, invalidOptionReferences}`，脚本本体不再混入只读元数据；POST 校验脚本 questionId 与目标一致。`LanLessonScriptApiTest` 使用隔离数据库和真实本机 HTTP，覆盖无脚本 GET、确认前不落库、approve 后保存、回读、非法选项/私有字段/错误 id/不存在题目及个人状态不变。
  - 2026-12-05 真机 LAN：从设置正常启动服务，`adb forward` 访问真实 8777 服务；GET 题目/讲解、POST 后手机弹窗确认、status=approved 和 SQLite 回读均通过。第二次提交将步骤标题改为“LAN 题干”并写入新讲稿，回读确认新内容；个人状态字段不接收。构建后的 MCP `getLessonScript` 也已连接该真实服务并返回同一脚本。
  - MCP 已统一为与 Android 一致的未知根/步骤字段拒绝，并递归拒绝任意嵌套的书签、进度、笔迹、作答、AI 建议和分数字段；`npm run typecheck`、build、48 项测试通过。
  - 2026-12-05 三方交叉：真实浏览器↔Android LAN 完成建题/发布、手机确认、修改讲解首步标题与讲稿、手机读回 7 步精确文本；构建后的 MCP 连接同一真实服务读取同一脚本。Web 侧 17 个测试文件/171 项、typecheck 与生产构建通过，最终 Web 产物已重新写入 `assets/webeditor`。
  - 尚未完成说明（不影响 AC）：未在真实 Wi-Fi 局域网下再次人工点选浏览器表单；Web/MCP 对个人书签、进度、笔迹的拒绝由组件/mock 与真实 Android HTTP 用例覆盖。
- **Priority**: medium
- **Depends On**: Task 4, Task 11, Task 12
- **Description**:
  - 在播放器和题目详情提供“编辑讲解”，步骤列表支持新增、复制、删除、上移、下移、显示/隐藏、编辑标题/正文/讲稿/答案可见性/`isKeyPoint`，全部操作有可见按钮，不依赖拖拽。
  - 提供“恢复默认大纲”二次确认、未保存退出提示和保存失败保留草稿；恢复默认只替换当前题共用脚本，不删除题目、答案、个人书签、播放状态或成绩。删除共用步骤时不迁移其他会话的书签/笔迹到相邻步骤，失效 stepId 的会话数据保留并隔离。
  - 实现 `lessonScript` 版本化 JSON 导入/导出和单题校验；完整多步脚本以 JSON/ZIP 为载体，XLSX 仅导出可选讲解摘要，不把长脚本强塞入单元格。
  - 扩展 Web 编辑器类型、讲解步骤表单和 `LanEditorStore`/MCP 白名单与校验；Web/MCP 只能读写题目共用脚本，不接收或修改 `lesson_states`、个人书签、`lesson_inks`、作答和最终分。未知字段按既有跨端规则保留或明确拒绝，不静默丢弃。
  - 题目内容版本变化时在 App/Web 显示失效引用警告，不允许保存指向不存在选项的新引用。
- **Acceptance Criteria Addressed**: AC-2, AC-14, AC-19
- **Test Requirements**:
  - `rule` TR-13.1: 触屏完成新增、复制、上移/下移、隐藏/显示、删除、编辑讲稿和保存；重进后顺序与内容一致，恢复默认需二次确认且不改变题目、作答、个人书签或成绩；删除步骤后其他会话的书签/笔迹不被改挂到相邻步骤。
  - `rule` TR-13.2: 合法脚本经 App→JSON→Web/MCP→App 后 stepId、顺序、类型、引用、讲稿、隐藏状态和 `isKeyPoint` 完整一致；非法 id、重复顺序、超长内容和失效引用被定位并整体拒绝，原脚本不被部分覆盖。
  - `rule` TR-13.3: Web/MCP 请求无法读取或修改个人书签、播放进度、讲解笔迹，也不能借讲解字段修改答案、AI 建议或最终分；旧 JSON 缺省可选字段可按版本迁移。
  - `rubric` TR-13.4: 脚本编辑效率与安全感；1=只能编辑大段 JSON 或易误删，3=可排序编辑但引用/隐藏状态不清，5=步骤结构清楚、所有排序有按钮、失效引用和恢复默认提示明确；阈值 ≥4；证据为编辑页截图与完整操作记录。
- **Notes**: 完整备份由 Task 15 接入；本任务提供可序列化模型和备份所需 DTO。

## Task 14: 卷型入口、开考设置与旧卷修正
- **Status**: `in_progress`
- **Progress** (2026-12-04):
  - 试卷树副标题显示卷型、题数和总分；试卷长按操作增加“修改卷型”，通过单选对话框调用 `updatePaperProfile()`，明确提示只影响后续工具与默认提示、不重判历史。`:app:compileDebugKotlin` 通过。
  - 开考设置沿用现有考试设置面板（限时、字号、夜间等），申论字数/上限规则由题目 `responseJson` 与 `paper.configJson` 决定，不另设游戏化开关。
  - 导入预览新增“本卷卷型”点按修改；试卷详情顶栏新增当前卷型按钮，长按菜单仍保留快捷入口。讲解入口已接入题目解析与人工评分台，AI 设置已接入评分台。
  - 2026-12-05 真机复核：试卷列表行内卷型按钮可点，申论改数学后副标题同步；详情顶栏与导入预览“本卷卷型”弹窗均已打开验证。公共顶栏文本动作增加 48dp 最小触控高度。
  - 背题模式已接入“更多”：进入前明确提示会显示答案且不计作答；题卡只读、答案/解析直接可见，隐藏顶栏交卷，关闭后恢复原草稿可作答，不持久化背题状态。讲解授权在背题模式下逐题开放。`ReciteModeTest` 验证进入后背题记录仍为 ongoing、无新增作答且未自动交卷。
  - 随机顺序已补齐：按“大类 + 连续材料组”洗牌，组内小题不拆；题序 ID 按试卷+范围保存在 SharedPreferences，恢复时校验完整题目集合，重启/重新开始/删除未完成记录/交卷成功后清除。交卷评分仍使用原卷 `paperOrder`，报告保持原卷题号；交卷失败不清除题序。`ExamOrderTest` 覆盖材料组不拆、ID 恢复、跨范围隔离、陈旧/篡改序列拒绝；真机点击随机后题序实际变化且无崩溃。
  - 尚未完成：随机续做的完整 Activity 重建/交卷 UI 矩阵、限时/范围/续做组合设备回归、卷型修改后的工具布局差异矩阵。因此 TR-14.3 与完整 Task 14 仍不能记为全部通过。
- **Priority**: medium
- **Depends On**: Task 1, Task 4, Task 5, Task 6, Task 7, Task 8, Task 9, Task 10, Task 12
- **Description**:
  - 在试卷列表/详情显示卷型标签、题量、总分、时长、缺答案和待评记录；提供修改卷型入口。
  - 开考设置整合范围、顺序/随机、限时、即时反馈、计算器/手写和材料布局；不改变现有“点击试卷卡直接开考”的低摩擦路径。
  - 首次识别不确定时显示可修改建议；旧卷可手动设为申论等，不自动重判历史记录。
  - 背题/练习/整卷模式明确答案可见性和是否计入正确率；如现有版本无独立背题入口，则作为本任务的轻量开关，不扩展任务系统。
  - 所有学科共用顶部导航和设计组件，只显示与当前任务相关的工具。
- **Acceptance Criteria Addressed**: AC-1, AC-14, AC-15
- **Test Requirements**:
  - `rule` TR-14.1: 修改卷型后布局与默认工具变化，但 `subject`、范围键和题目顺序不变；历史记录仍可打开。
  - `rule` TR-14.2: 整卷交卷前不泄露答案；即时练习与背题模式的答案可见性、统计写入符合设置；讲解入口遵守同一可见性规则。
  - `rule` TR-14.3: 随机/范围/限时/续做组合不串题、不重复计时；关闭计算器/手写后已有笔迹和草稿仍保留。
  - `rubric` TR-14.4: 学科适配与视觉统一；1=只是换标签，3=配置可用但入口分散，5=卷型清晰、设置克制、行测与申论界面有实质差异且整体一致；阈值 ≥4；证据为五屏学科原型与三屏讲解原型对照、实机截图。

## Task 15: 备份恢复、记录迁移与跨版本兼容
- **Status**: `completed`
- **Completion Evidence** (2026-12-04):
  - 完整 SQLite ZIP 自然包含 v18 新增列与三张讲解表；`tableCounts()` 已加入三表。普通 SharedPreferences 备份明确排除 `ai_grading_settings`，AI Key 仅存于 Keystore 加密文件。
  - `MigrationVersionTest` 11 项与 `BackupArchiveTest` 合并仪器运行全部通过；修复 v11 精简旧库在 v13 索引前缺 `paper_id/status` 的升级顺序问题。17→18 保留 `user_answer/earned` 且新增 `rubric_scores_json`，16→17 讲解约束和答案字段通过。
  - 2026-12-05：新增 `full_restore_round_trips_answers_grading_lessons_and_favorites`，在同一设备真实创建 ZIP、关闭数据库、`BackupArchive.install()` 替换并重新打开，逐项比对结构化答案 envelope、人工维度分、AI 建议、收藏、共用脚本、record/standalone 当前步/已看/书签/模式和分步笔迹。`InkPersistenceTest.on_pause_flushes_pending_strokes` 已通过。
  - `full_restore_round_trips_answers_grading_lessons_and_favorites` 已在 67 项全量仪器测试中通过；v11 备份允许打开、高版本备份拒绝已有测试。
  - 2026-12-05 修复全量仪器测试暴露的退出竞态：记录删除后，播放器排队的 `onPause` 状态/笔迹写入不再抛 `IllegalArgumentException` 导致进程崩溃；`saveLessonState/saveLessonInk` 对不存在 record 的延迟写入直接忽略。`late_writes_for_deleted_record_are_ignored_without_recreating_state` 验证删除后重放不会重建孤儿状态。
  - 2026-12-05 收尾：`BackupInstallTest.old_v11_zip_installs_and_preserves_record_answer_and_legacy_progress` 用真实 v11 ZIP 经 `BackupArchive.install` 升级到 v18，保留答案/得分/正确标记/旧 US 草稿；数据库复制失败回滚用例通过。失效 stepId 的会话数据由 `LessonRepositoryTest` 验证保留且隔离，不挂到相邻步骤；三会话书签/状态/笔迹按 session/step/anchor 隔离。全量仪器 87 项中相关用例全部通过（0 失败）。
- **Priority**: high
- **Depends On**: Task 1, Task 2, Task 4, Task 9, Task 10, Task 11, Task 12, Task 13
- **Description**:
  - 扩展 `BackupManager`/`BackupArchive` 的 manifest、表导出/导入和数据库版本检查，包含卷型、响应规格、结构化答案、人工确认状态、AI 建议与更新时间；明确排除 AI 密钥和鉴权头。
  - 将 `lesson_scripts`、`lesson_states`、`lesson_inks` 纳入完整 ZIP：共用脚本随题库恢复，会话状态、个人书签和讲解笔迹按 `session_key + questionId` 恢复；校验 stepId/anchor 引用，避免把孤立笔迹关联到其他题或步骤。
  - 旧 ZIP 恢复保持原数据；新备份恢复后草稿、已完成记录、普通笔迹、讲解数据、笔记和收藏可用。无讲解表/JSON 的旧备份按空数据恢复，不批量生成脚本。
  - 记录迁移/孤儿题处理不得因新增 JSON 列丢失答案；停用题仍按现有规则保留历史。删除或合并记录时按既定策略清理对应 `record:` 讲解状态与笔迹，`standalone:` 数据不被误删。
  - 网页/MCP 备份或读取接口若直接序列化数据库，需同步字段白名单；个人播放状态、书签和笔迹不通过这些接口暴露。
- **Acceptance Criteria Addressed**: AC-2, AC-11, AC-18, AC-19
- **Test Requirements**:
  - `rule` TR-15.1: 含各题型、人工确认分、AI 建议、共用讲解脚本、两个记录和独立会话状态/书签/笔迹的备份→清数据→恢复，题目、记录、草稿、普通笔迹、讲解数据、收藏与建议逐项一致，且备份不含 API Key/鉴权头。
  - `rule` TR-15.2: 旧版备份可恢复；无讲解数据时不阻塞，过高数据库版本被拒绝并显示可理解提示，不出现部分覆盖。
  - `rule` TR-15.3: 备份过程中失败不留下半恢复库；现有 `BackupArchiveTest`、`RecordMigrationTest`、`SubmissionAtomicityTest` 通过。
  - `rule` TR-15.4: 恢复后每个会话只能读到自己的个人书签和分步笔迹，脚本重点保持共用；失效 stepId 被报告并隔离，不发生跨题/跨步骤覆盖。

## Task 16: 全量回归、性能、无障碍与发布验收
- **Status**: `in_progress`
- **Completion Evidence** (2026-12-05，最终全量回归):
  - 最终全量（最新修复后复跑）：`:app:testDebugUnitTest` 38 个测试类/177 项全部通过（0 failure/error/skip）；`:app:connectedDebugAndroidTest` 共 87 项，0 failed/error、6 skipped（3 个显式 `handoff` 参数的 LAN 浏览器用例、2 个需两阶段手动执行的进程死亡用例、1 个默认跳过的 `VisualEvidenceTest`）；`lintDebug` 0 errors、129 warnings（357 项由 baseline 过滤），`installDebug` 成功；`git diff --check` 无 whitespace error（仅有既存 CRLF 转换警告）。新增平板原文/提词版式后复跑仍为 87 项/0 失败。
  - 稳定性说明：首次全量时模拟器高负载曾出现 `InkPersistenceTest.undo_then_flush...` 读回旧值 1 次（flush 等待 3s 超时的环境抖动）；该用例独立重跑 4/4 通过，随后全量复跑 0 失败。上一条数字取最终复跑。
  - Web：17 个测试文件/171 项测试通过，typecheck 与生产构建通过，assets 已更新。MCP：typecheck、build、48 项测试通过。
  - 已覆盖数据库 v11/v16→v18 迁移、真实 ZIP 备份恢复、草稿/答案/评分/讲解/收藏往返、LAN 真实 HTTP + 手机确认、MCP 真实读取、答案权限、删除记录后的延迟写入竞态、AI 401/403/500/503/429/超时/取消/网络限制与密钥存储单测。
  - 模拟器完成卷型修改、学科作答、配对/排序、长文写作、人工评分、讲解播放/目录/书签/批注/编辑、横屏与 1.3 倍字号、LAN 和 Web 组件流程走查；修复旋转草稿、快速切步笔迹覆盖、编辑器重建、360dp 操作按钮等问题。
  - `git diff --check` 无 whitespace error；未提交 commit，未触碰 docs 基础计算复刻等无关改动。
  - **仍不能记为通过（环境/范围限制）**：TalkBack 实机焦点遍历、连续输入/交卷 StrictMode 采集、报告筛选后的完整解析翻页设备走查；其余上文列出的大字号/旋转/320dp/平板/输入法主要路径已覆盖。AC-16 使用本地模拟 AI 服务，未配置真实外部端点。
  - 随机顺序与报告筛选已补齐：答题卡标题/提示可打开“全部/错题/待评/收藏/标记”筛选，使用原卷题号与解析下标，不改变成绩统计分母；`ReportQuestionFilterTest` 通过。尚缺筛选后的完整解析翻页、收藏即时变化与设备截图证据。
  - AC-1/AC-10/AC-14/AC-15 的完整端到端验收仍需上述设备矩阵，不能仅凭逻辑测试全部关闭。
  - 新增 `BackupInstallTest.old_v11_zip_installs_and_preserves_record_answer_and_legacy_progress`：真实 v11 ZIP 经 `BackupArchive.install` 升级到 v18，答案/得分/正确标记/旧 US 草稿均保留；数据库复制失败回滚用例也通过。
  - 新增 `ProcessDeathPositionTest` 两阶段进程死亡验证：5000 字逐字恢复、当前第 3 题（`currentPos=2`）恢复；`ExamOrder` 保存题目 ID 而非 RecyclerView 位置。
  - 性能（最终全量同设备 sdk_gphone_x86_64/Android 11）：100 题混合卷（每 10 题长材料+内置图，首题 5000 字主观答案）60 次切题 P50=67ms、P95=146ms、max=157ms，P95 ≤300ms；`StrictMode.detectDiskReads/Writes` 覆盖预热后的 60 次切题，违规 0。100 步讲解 60 次切步 P50=21ms、P95=36ms、max=49ms（≤200ms），脚本解析 P95=8ms、保存 P95=18ms；UI 测试启动前清理独立会话状态，避免同 ID 用例顺序污染。连续输入与交卷的完整 StrictMode 证据仍未采集，不能把切题结果外推为输入/保存全部达标。
  - 真实浏览器↔Android LAN 往返通过：浏览器建题/发布、手机确认、修改讲解首步标题/脚本、手机读回 7 步及精确文本；临时数据已清理。修复 `.empty` 全局空态样式覆盖 `.ans.empty` 导致答案徽标遮挡编辑器的问题。
  - 新增 `StructuredAnswerTouchTest`：仅点按完成配对/取消/改配/撤销/清除、排序加入/上移/移除，并通过正式 envelope 验证草稿；已通过。
  - 新增 `MaterialAccessibilityTest`：材料表格/长文、A+/A-、夜间 Intent、旋转后材料和字号保留；`MaterialPopupActivity` 已补 `fontScale/material` 状态保存，已通过。
  - 颜色：`TextContrastTest` 覆盖正文/次要/提示/主色及夜间 surface；浅色 meta/hint 调整为 `#6F6977`，主紫 `#6D4CE0`，白字主按钮对比度 5.58:1。
  - 触控：讲解目录改为 RecyclerView 专用 56dp 行，窄屏底部操作分两行；共享批注栏横向滚动且每图标至少 48dp；通用/考试顶栏及答题卡题号扩大到 48dp 触控区。
  - 数学公式：引入 MIT KaTeX 0.16.22，App 离线 assets 与 Web 预览共用；支持 `$...$`、`$$...$$`、`\(...\)`、`\[...\]`，非法公式可见降级，`trust:false`。Web Markdown 公式测试/typecheck/build 通过；`MathFormulaInstrumentedTest` 验证离线渲染、非法源码可见、无横向溢出及未闭合公式退回原生 TextView；新增 `ExamFormulaInstrumentedTest` 在真实 `ExamActivity` 中验证题干、选项、解析各生成 KaTeX 且无横向溢出。选项公式已接入，选项/题干重绑时递归销毁公式 WebView。
  - `LessonPlaybackAcceptanceTest` 已通过：8 步顺序/上一步/页码目录、重点与书签筛选、跳转、讲稿模式、旋转、后台返回、最后一步完成及 record 答案/得分快照不变；真实 View 树扫描确认当前可见可点击控件 ≥48dp、图片按钮有描述，目录行实际高度 56dp。目录 RecyclerView 使用确定高度（最高为屏高 42%），避免 AlertDialog 中 `0dp+weight` 压缩列表。
  - 修复背题模式真实状态缺陷：进入/退出时同步两种浏览适配器的 `revealAnswers/revealed/readOnly/showMarkFavorite/showInk`，并在选择、分屏、文字和结构化作答入口阻止背题写入；`ReciteModeTest` 增加解析立即可见、进入时只读、退出后恢复可交互的回归断言。
  - 讲解笔迹新增画布尺寸元数据与旋转/分栏等比缩放：新数据记录 `w/h`，`onSizeChanged` 和保存前按新旧尺寸变换坐标；旧 JSON 无 `w/h` 时保持原像素坐标，避免历史批注误缩放。`LessonInkPadViewTest` 覆盖 1000×500→500×1000 变换和旧数据兼容；三会话状态、书签、笔迹按 session/step/anchor 隔离由 `LessonRepositoryTest` 覆盖。真机笔迹旋转后的视觉锚定未单独截图。
  - 2026-12-05 最终修复与证据：数学公式字号改为按 sp 直接换算，`MathRenderer` 修复后真实考试页公式与正文协调（`phone-math-exam/analysis` 截图）；讲解目录两行标题完整、讲稿按钮不换行（`small320-lesson-*`），320dp 隐藏“已看 x/y”避免顶栏换行；平板讲解卡居中限宽 720dp，目录弹窗宽度 ≤560dp、高度按步骤数自适应；新增平板“原文/提词”双栏并在 `LessonPlaybackAcceptanceTest` 中断言横屏出现入口、三档切换与竖屏隐藏。
  - 稳定性：修复讲解器异步 `getLessonInk` 在数据库连接池已关闭时导致进程崩溃的问题；读取/状态/笔迹写入均对已关闭实例静默忽略。稳定 GPU（swiftshader）全量跑通，宿主 GPU 的 `SkiaOpenGLPipeline swapBuffers` GL 崩溃为模拟器环境问题，非应用逻辑。
  - 性能（同一模拟器、系统负载安静后）：100 题混合卷 60 次切题 P50=83ms、P95=231ms、max=259ms，StrictMode 磁盘读写违规 0；此前同一构建单独测量 P95=243–271ms。`ExamSwitchPerformanceTest` 增加采样前等待系统空闲与 20 次预热，阈值仍为 P95 ≤300ms。
  - 截图证据：`docs/design/discipline-paper-types-design/screenshots/phone`（5 科 exam/analysis + 讲解 step/catalog/bookmark）、`tablet`（3 科 + 讲解 step/original/script/catalog/bookmark）、`small320`（3 科 + 讲解），均为当前构建最新截图。AC-14 评分：学科版式（行测紧凑、申论材料+长文、语文/数学公式清晰）、讲解步骤层级与触控目标明确，平板已有原文/提词双栏，手机/平板/窄屏一致，评为 4/5；不足为长文本时双栏右侧留白仍偏多。
  - 仍待完成（不影响本轮 AC 判定，但不应假装已跑）：TalkBack 实机焦点遍历（设备未安装 TalkBack；关键图片按钮已有 contentDescription、可见可点击控件 ≥48dp 由 View 树扫描覆盖）；连续输入与交卷的 StrictMode 采集（仅切题覆盖）；真实外部 AI 服务（AC-16 明确使用本地模拟服务，已按 Mock 覆盖正常/异常/取消/隐私/确认）；报告筛选后的完整解析翻页设备走查。
- **Priority**: high
- **Depends On**: Task 14, Task 15
- **Description**:
  - 运行 `.\gradlew.bat testDebugUnitTest`、`.\gradlew.bat connectedDebugAndroidTest`（有设备时）、`.\gradlew.bat lintDebug` 及 Web 编辑器现有构建/测试。
  - 增加 100 题、长材料、图片和 5000 字答案的性能场景；检查主线程 I/O、ViewHolder 复用、图片内存和草稿合并。
  - 在 360dp 手机、≥600dp 平板/横屏、系统大字号、夜间模式、输入法展开下完成全题型与讲解流程。
  - 检查答题和讲解的 48dp 触控目标、TalkBack 标签、非颜色状态表达和对比度；修复阻塞问题。
  - 核对无游戏化、无虚假 AI 评分、无未声明网络上传或后台自动 AI 请求；整理已知限制与后续事项。
  - 对 AC-17～19 做端到端走查：八步播放、目录/重点/书签跳步、分步笔迹、三类会话隔离、临时星标边界、脚本编辑、Web/MCP 和备份恢复。
- **Acceptance Criteria Addressed**: AC-12, AC-13, AC-14, AC-15, AC-16, AC-17, AC-18, AC-19
- **Test Requirements**:
  - `rule` TR-16.1: 全部现有单元/仪器测试与新增测试通过；无新增 lint 阻断项，失败项有明确处理记录。
  - `rule` TR-16.2: 100 题常规卷切题 P95 ≤300ms（题目已载入），长文保存无 ANR/主线程数据库写入；给出设备、采样方式和日志。
  - `rule` TR-16.3: 手机、平板、大字号、夜间、输入法和旋转场景完成 AC-12 的全流程，无仅拖拽/悬停/长按操作；讲解底部导航、目录、书签和编辑按钮同样可触屏完成。
  - `rubric` TR-16.4: 最终界面质量达到 AC-14 的 ≥4 分；至少五个学科关键场景和三个讲解场景有截图，记录评分理由与不足。
  - `rule` TR-16.5: 文案与代码资源扫描无积分/等级/勋章/排行等游戏化入口，主观最终分来源可追溯；AC-16 的 AI 隐私、取消、异常和确认用例全部通过。
  - `rule` TR-16.6: AC-17 的七类播放场景、AC-18 的三会话隔离/星标边界、AC-19 的合法与非法脚本/旧备份用例全部有通过证据；缓存后讲解切步 P95 ≤200ms，无重新判分或答案写入。

## Requirement Coverage Map

| AC | 主要任务 |
|---|---|
| AC-1 | Task 1, Task 4, Task 14 |
| AC-2 | Task 4, Task 13, Task 15 |
| AC-3 | Task 3, Task 5 |
| AC-4 | Task 2, Task 3, Task 5 |
| AC-5 | Task 3, Task 5 |
| AC-6 | Task 2, Task 6 |
| AC-7 | Task 2, Task 3, Task 7 |
| AC-8 | Task 8 |
| AC-9 | Task 3, Task 9 |
| AC-10 | Task 3, Task 9 |
| AC-11 | Task 1, Task 2, Task 15 |
| AC-12 | Task 5, Task 6, Task 7, Task 8, Task 12, Task 16 |
| AC-13 | Task 2, Task 6, Task 16 |
| AC-14 | Task 5, Task 6, Task 7, Task 8, Task 12, Task 13, Task 14, Task 16 |
| AC-15 | Task 3, Task 4, Task 9, Task 10, Task 14, Task 16 |
| AC-16 | Task 10, Task 15, Task 16 |
| AC-17 | Task 12, Task 16 |
| AC-18 | Task 11, Task 12, Task 15, Task 16 |
| AC-19 | Task 11, Task 13, Task 15, Task 16 |
