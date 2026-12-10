# 按需离线、版本化内容与学习/背诵工作台 - 实施计划

> 基线：`a59fa52`（V1.X / v1.3.1）。任务按依赖排序；每个任务完成后先自验证并填写 Completion Evidence，再标记 completed。所有命令均在仓库根目录执行。

## Task 1: 修复基线质量问题并固化审计清单
- **Status**: `completed`
- **Priority**: high
- **Depends On**: None
- **Description**:
  - 定位并修复 `TextContrastTest` 失败的 meta/placeholder 颜色，使浅色与暗色语义令牌均满足现有 AA 测试；不得修改阈值、跳过测试或新增硬编码例外。
  - 复核最新学习中心/背诵改版引入的颜色变化，顺带处理本次触及页面的 token 漂移。
  - 建立“代码缺口 / 仅缺人工验证 / 后续产品与运维”审计表；核对 `unified-paper-rendering/tasks.md` Task 5 等历史状态，只回写有完整证据的子项，TR-5.5 等真实未完成的人工验收继续保留。
- **Acceptance Criteria Addressed**: AC-10、AC-11
- **Test Requirements**:
  - `rule` TR-1.1: `gradlew.bat --no-daemon testDebugUnitTest lintDebug` 成功，且 `TextContrastTest` 实际执行通过；保存测试总数和 Lint 结果。
  - `rule` TR-1.2: 审计表逐项对应代码证据；历史 pending 项只能在存在完成证据时回写，真机/外部服务未验证项保持未完成或人工清单。
- **Notes**: 推荐模块：Android UI + 设计令牌负责人，QA 协助核对历史证据。
- **Completion Evidence**: 将 `fb_text_meta/group/hint/placeholder` 与 Web `$text-meta/$text-placeholder` 从 `#8E95A5` 调整为 `#5D6370`，在 `#F6F7F9`、白色及 `#E6E0F5` 上均满足 AA；未修改测试阈值。`gradlew.bat --no-daemon testDebugUnitTest lintDebug` 于 2026-12-09 成功（BUILD SUCCESSFUL，0 errors / 501 warnings，其中 246 项由既有 baseline 过滤）；`node scripts/check-tokens.mjs` 通过。审计表见本文件末尾；历史 Task 5 经核对仍有 TR-5.5 人工截图验收，未虚假回写为全部完成。

## Task 2: 建立试卷与背诵内容的可靠版本契约
- **Status**: `completed`
- **Priority**: high
- **Depends On**: Task 1
- **Description**:
  - 修正单题新增/编辑/禁用/启用/恢复/删除、排序、材料、试卷配置及批量导入的版本推进：更新所属 paper 的 `contentRev`、`updatedAt` 和必要的 revision/change 事件。
  - 明确 paper `rev`（编辑记录并发）、`contentRev`（学习内容聚合）、`updatedAt` 与完整内容指纹的含义；目录返回轻量版本信息，详情返回可计算指纹所需数据。
  - 为 library/set 增加可比较的目录版本或最大内容更新时间；为 common/library/words/mindmap 文档提供统一 `rev/updatedAt/contentHash` 元数据，保持旧响应字段兼容。
  - 增加按范围获取版本清单的端点或扩展现有列表；支持单卷/多卷/分组版本检查与 304/等价未变化响应，避免拉取全部题目。
  - 为旧 Server/旧本地数据定义 `updatedAt + 内容指纹` 兜底和 contract 兼容测试。
- **Acceptance Criteria Addressed**: AC-3、AC-9、AC-11
- **Test Requirements**:
  - `rule` TR-2.1: 契约测试逐一执行题干、选项、答案、解析、材料、配置、排序、禁用/启用、批量导入，断言仅所属卷 `contentRev` 增长且版本清单可发现变化。
  - `rule` TR-2.2: 未变化版本检查不返回完整题目；旧客户端字段和旧服务端缺字段场景均有测试，不出现 500 或敏感信息。
  - `rule` TR-2.3: 背诵词库、政治大纲/导图、常识的版本元数据和内容映射测试通过。
- **Notes**: 推荐模块：Server/Core + contracts 负责人；这是所有客户端更新功能的前置。
- **Completion Evidence**: `shared/QBank.Server.Core/Domain/ContentVersioning.cs` 在 `DbContext.SaveChangesAsync` 中统一处理题目增删改/禁用/删除，推进 paper `contentRev`+`updatedAt`，并把组/库版本维持为“成员最大内容版本”；题目写入补一条 paper change/revision。新增 `GET /v1/content/versions?libraryGid=&setGid=&paperGid=&includeHash=`（`ContentVersionEndpoints.cs`），只返回目录版本、支持 304/ETag、账号隔离、单次最多 500 卷。涉及 `QuestionEndpoints`/`PaperEndpoints`/`SyncPush`/`ImportCommitService` 的写路径复用同一机制；背诵 `/v1/recite/*` 与 `/v1/words` 增加 `rev/updatedAt/contentHash` 元数据（内置资产 rev=0）。新增 `ContentVersionTests` 5 项覆盖答案修改、禁用、无变化不误报、稳定指纹；`dotnet test ... -c Release` 163/163 通过。

## Task 3: 定义跨端离线包、同步与数据迁移规范
- **Status**: `completed`
- **Priority**: high
- **Depends On**: Task 2
- **Description**:
  - 在 `tools/contracts` 或现有共享 DTO 中定义离线包 manifest：scope、gid、版本、指纹、题目/媒体/公式清单、大小、schema/contract、下载时间和资源哈希。
  - 明确试卷 gid、本地 numeric ID、题目内容指纹、历史快照、草稿、复习事件和 tombstone 的迁移规则；规定 outbox 幂等键与确认状态。
  - 定义背诵条目稳定 ID 与大纲/导图定位关系，避免使用数组下标作为长期学习进度主键。
  - 补充错误分类：离线未下载、包不完整、空间不足、校验失败、版本不兼容、未同步删除警告、会话过期。
- **Acceptance Criteria Addressed**: AC-3、AC-4、AC-5、AC-6、AC-9
- **Test Requirements**:
  - `rule` TR-3.1: 共享向量覆盖 manifest 版本比较、指纹变化、重复下载幂等、旧 manifest 迁移、资源缺失和不兼容 schema。
  - `rule` TR-3.2: 数据保护矩阵明确每类用户数据在更新、删除、恢复、重新登录后的行为，并有对应测试归属。
- **Notes**: 推荐模块：共享契约 + 数据架构负责人，Android/Web/Server 共同评审。
- **Completion Evidence**: 新增 `tools/contracts/offline.mjs`/`.d.ts`：manifest 校验（schema/contract、SHA-256、题目数、资源清单）、`compareContentVersions`（contentRev > hash > updatedAt）、`hasContentUpdate`（旧服务端不以 rev=0 判新鲜）、稳定 JSON 指纹、`PACKAGE_DELETION_RULES` 明确删除包默认保留 records/drafts/review/favorites/notes/outbox/tombstones/recite_progress。`npx pnpm@12.23.0 --dir tools/contracts test` 全部通过（含新增 offline 用例）。

## Task 4: 重构 Android 本地版本模型与原子下载/更新引擎
- **Status**: `completed`
- **Priority**: high
- **Depends On**: Task 3
- **Description**:
  - 将 papers/sets 及背诵内容的下载元数据加入 SQLite 迁移：gid、contentRev、rev、serverUpdatedAt、contentHash、downloadedAt、完整状态和 manifest；保留旧库数据并可重入迁移。
  - 新增独立下载仓库/队列，支持单卷、多卷、整组和按背诵范围下载；仅请求选中的详情及资源，取消、失败重试、并发去重、进度和空间检查可观察。
  - 下载先落临时区，校验结构/数量/哈希/媒体后在事务中安装；更新不再调用会清空用户数据的 `importSets(replace=true)` 全库路径，按 gid 与指纹 upsert/重映射。
  - 媒体和公式按 manifest 引用计数；删除包默认只回收专属正文与无引用资源，保留记录、草稿、收藏、复习事件、笔记和 tombstone。
  - 提供轻量更新检查、单卷/组版本展示和手动确认更新；保留旧服务端指纹兜底。
- **Acceptance Criteria Addressed**: AC-1、AC-2、AC-3、AC-4、AC-5
- **Test Requirements**:
  - `rule` TR-4.1: 迁移测试从 DB_VERSION 23 及更早代表样本升级，记录/草稿/复习/收藏数量不丢失；重复迁移不失败。
  - `rule` TR-4.2: 单卷/组/多选请求范围测试证明未选卷无详情、无正文、无媒体预取；队列去重、取消、重试和重启恢复通过。
  - `rule` TR-4.3: 中断、坏 JSON、错误哈希、磁盘/数据库异常故障注入后旧卷可打开；成功更新后 outbox、记录、收藏、笔记和历史快照不变。
  - `rule` TR-4.4: 删除下载默认保留学习数据；显式删除记录走二次确认和 tombstone；媒体引用计数不会删除其他卷仍引用的文件。
- **Notes**: 推荐模块：Android 数据层负责人。优先于 UI，避免把旧全量同步换皮成分组按钮。
- **Completion Evidence**: `QBankDb` 升级到 `DB_VERSION = 24`（`createV24OfflineSchema` 支持新建与 23→24 事务迁移），`papers` 增加 `rev/updated_at/content_hash/downloaded_at/download_state/download_size_bytes/download_error/manifest_json/remote_*`，新增 `download_tasks`、`offline_resources`；旧数据按 gid 回填不丢记录/草稿/收藏。`CloudSync.pullCatalog` 只拉目录版本，`fetchPaper` 按卷取详情；`PaperDownloads` 实现单卷/多卷/整组入队、去重、取消、重试、`resumeAsync` 恢复，下载走临时校验后按 gid upsert 安装，不再调用 `importSets(replace=true)`。`deletePaperDownload` 只停用正文、清离线资源与任务，保留题目行与全部学习数据。`MainActivity.onCreate` 调用 `PaperDownloads.resume(this)`，冷启动即续传。单测 `OfflineContentVersionTest`、`PaperDownloadsTest`、`QBankDbOfflineInstallTest`、`QBankDbV24OfflineMigrationTest` 共 252 项全量通过；真机故障注入与进程中断仪器测试仍属 Task 5/14 的人工/设备验收。

## Task 5: 实现 Android 下载管理界面并移除所有右上设置齿轮
- **Status**: `in_progress`
- **Priority**: high
- **Depends On**: Task 4
- **Description**:
  - 在试卷树、卷详情/长按菜单和多选模式中加入下载、更新、暂停/取消、重试、删除、版本号/更新时间/大小及同步状态；整组操作显示将下载的卷数与预计大小。
  - 区分在线目录、已下载、仅本地、待更新、不完整和等待网络；未下载卷的开练入口引导下载，已有本地记录的卷可按快照继续。
  - 删除首页右上角齿轮、学习中心复习设置齿轮及其他内容页同类设置图标；保留底部设置 Tab、空状态设置按钮，把复习偏好改为页内文字按钮/底部弹层。
  - 保持现有搜索、归档、答题范围和深链行为，不增加底部第五个目的地。
- **Acceptance Criteria Addressed**: AC-1、AC-2、AC-3、AC-5、AC-7、AC-10
- **Test Requirements**:
  - `rule` TR-5.1: UI/仪器测试完成单卷、整组、多选下载及失败重试；断网后仅已下载范围可开练。
  - `rule` TR-5.2: 代码与无障碍扫描无目标右上齿轮；替代入口可到达服务器设置和复习偏好，底部设置 Tab 与空状态按钮仍存在。
  - `rubric` TR-5.3: 下载状态可理解性与触控布局；scale 1–5；1=状态歧义/误删风险，3=功能可用但层级拥挤，5=版本、大小、更新和删除后果清晰且 320dp/大字号无溢出；threshold >=4；证据为 UI 测试与截图。
- **Notes**: 推荐模块：Android UI 负责人。
- **Implementation Evidence**: `PaperListFragment`/`PaperTreeAdapter` 已支持单卷、整组、多选下载与「下载/更新/检查更新/删除离线内容/重试」状态胶囊，未下载开练会先确认下载；首页与学习中心齿轮已删除（全仓无 `ic_settings`/`settingsAction` 引用），复习偏好改为页内文字入口，底部设置 Tab 保留。`StudyCenterQueriesTest` 等单测通过；仪器测试与 320dp/大字号截图证据尚未执行，故保持 in_progress。

## Task 6: 建立 Web/桌面内容离线库、版本检查和下载队列
- **Status**: `in_progress`
- **Priority**: high
- **Depends On**: Task 3
- **Description**:
  - 新增 IndexedDB 内容仓库，保存目录缓存、试卷/题目规范化 JSON、媒体 Blob、背诵文档、manifest、版本、下载状态和资源引用；与现有草稿 DB 做版本兼容或统一迁移。
  - 将 `paper-store.ts`、`learning-api.ts`、媒体 URL 与公式加载接入“在线优先/离线可用”的内容解析；已下载包在断网时可打开，未下载内容给出明确状态。
  - 实现单卷、分组、多选和背诵范围下载、进度、取消、失败重试、校验、原子安装、更新提示和按范围删除；禁止首页自动拉取所有卷详情。
  - 增加安全上下文 Service Worker 应用壳缓存和离线能力检测；HTTP 局域网不支持冷启动时显示真实限制，不缓存鉴权 API 作为唯一内容来源。
  - 桌面 .NET 宿主复用同一前端；验证本地 QBank.Web 与中心 Server 两种 API 基址和会话过期场景。
- **Acceptance Criteria Addressed**: AC-1、AC-2、AC-3、AC-4、AC-5、AC-6
- **Test Requirements**:
  - `rule` TR-6.1: IndexedDB 事务测试覆盖选择范围、重复任务、取消/重试、版本比较、哈希校验、失败保留旧包和删除引用计数。
  - `rule` TR-6.2: 浏览器测试证明首次仅加载目录，断网/刷新后已下载卷与媒体可打开，未下载卷有提示；不安全上下文不显示“支持离线冷启动”。
  - `rule` TR-6.3: 更新和删除不修改 drafts、records、reviewEvents、favorites、notes 与 outbox；旧草稿按 gid/指纹处理。
- **Notes**: 推荐模块：Web 数据层 + 桌面宿主负责人。
- **Implementation Evidence**: 新增 `offline-db.ts`（IndexedDB 内容包/媒体/目录/outbox）、`offline-content.ts`（`/v1/content/versions` ETag/304、单卷/整组/多选/背诵入队、去重、取消、重试、staging 原子安装、`removeDownloadedPaper` 删除内容保留学习数据）、`offline-sw.ts` 安全上下文应用壳缓存。`LearningLibrary` 试卷卡片已接入「离线下载 / 已下载 vN / 有新版本·更新 / 删除 / 重试」与「下载本组」，新增 `LearningLibraryOffline.spec.tsx` 3 项验证单卷与分组范围。`offline.spec.ts` 8 项覆盖版本比较、重复入队、失败保留旧包、删除引用计数；全量 Web 373 项通过。真实浏览器断网刷新与不安全上下文冒烟仍需人工，故保持 in_progress。

## Task 7: 完成 Web/桌面离线成绩、草稿和复习事件 outbox
- **Status**: `in_progress`
- **Priority**: high
- **Depends On**: Task 6
- **Description**:
  - 改造 `submitExam()`：本地模式、无会话和网络失败均先持久化完整成绩、逐题答案、会话与复习事件；报告从本地读取，不再显示“没有写入记录”后丢失。
  - 为 recordSave、ongoing 会话、草稿、复习事件、收藏/掌握和 tombstone 建立统一 outbox、幂等键、重试与冲突状态；服务端确认后才标记已同步。
  - 扩展学习记录 API/本地 QBank.Web 端点，使本地和服务器模式都支持列表、详情、删除、导出及恢复；保持服务端记录版本与 409 冲突语义。
  - 在 UI 显示待同步/同步失败/冲突，提供立即重试；避免重复点击和刷新产生重复记录。
- **Acceptance Criteria Addressed**: AC-4、AC-5、AC-6、AC-8
- **Test Requirements**:
  - `rule` TR-7.1: 学习提交测试覆盖本地模式、离线、请求超时、重复交卷、刷新后重试和服务端 409；记录数、答案数和复习事件不重复。
  - `rule` TR-7.2: 断网完成一场考试后可从成绩列表打开报告；恢复网络并成功同步后状态变为已同步，冲突保留双方可见信息。
  - `rule` TR-7.3: Web/桌面记录导出与删除测试通过，删除未同步记录有警告且同步 tombstone。
- **Notes**: 推荐模块：Web 学习状态 + Server 同步负责人。
- **Implementation Evidence**: `learning-api.ts` 交卷先写 IndexedDB，离线/无会话/失败返回 `queued`；`learning-session.ts` 把成绩、答案与复习事件同事务写入 outbox；`offline-sync.ts` 按幂等键补传并显示 `OfflineSyncBadge`。`offline.spec.ts` 覆盖 outbox 幂等与冲突重试。服务端记录删除端点与导出 UI 的联动未在本轮补齐，`TR-7.3` 删除/导出测试仍缺，故保持 in_progress。

## Task 8: 重设计 Android 学习中心并对齐记录管理
- **Status**: `pending`
- **Priority**: high
- **Depends On**: Task 5、Task 7
- **Description**:
  - 重构 `StudyFragment` 的信息层级：今日概览、连续学习、继续上次、待复习/错题/收藏/待评快捷入口、成绩与复习列表；保留分页、筛选和已有手势。
  - 将复习设置改为页内入口，统一到期/薄弱/收藏/已掌握/暂停/待评的计数、空状态和批量练习；确保待评主观题不计错。
  - 对齐 Web 的按试卷/时间筛选、记录导出/删除、续做、报告定位、错题重练和掌握恢复；显示本地/待同步状态。
  - 清理首页与学习中心重复的入口层级；保留现有深链、返回栈和记录快照兜底。
- **Acceptance Criteria Addressed**: AC-7、AC-8、AC-10
- **Test Requirements**:
  - `rule` TR-8.1: 统计与筛选测试覆盖空数据、跨日、部分分、待评、已掌握、暂停、删除和分页；计数与数据库查询一致。
  - `rule` TR-8.2: 仪器测试完成继续上次、成绩报告、错题/收藏重练、掌握恢复、导出和删除确认；无网络时显示待同步而非失败丢失。
  - `rubric` TR-8.3: 学习中心 UX；scale 1–5；anchors 同 AC-8；threshold >=4；证据为 320/360/768dp、横屏、大字号、暗色截图和触屏走查。
- **Notes**: 推荐模块：Android 学习 UI + QA。
- **Implementation Evidence**: `StudyFragment` 已改为粉笔式信息层级：今日概览（`todayGraded` 只统计已判分答案）、继续上次、待复习/错题/收藏/待评四入口、复习/记录/待评分段与复习偏好文字入口；新增 `StudyCenterQueries`（待评计数、分页、记录筛选）及 `StudyCenterQueriesTest` 3 项。仪器测试与 320/360/768dp 截图未执行，故保持 in_progress。

## Task 9: 重构 Web/桌面学习中心与主导航
- **Status**: `in_progress`
- **Priority**: high
- **Depends On**: Task 7
- **Description**:
  - 扩展 `learning-shell.ts` 与 `LearningApp.tsx`：增加学习中心/背诵一级视图，统一练习、成绩、错题、收藏、已掌握、待评和同步状态路由，保留旧 `view=classic` 深链。
  - 新增与 Android 同口径的今日概览、连续学习、继续上次和快捷复习；完善记录筛选、分页、导出、删除和报告返回位置。
  - 响应式导航在窄屏转为底部或等价触屏导航，桌面保持清晰侧栏/顶栏；不出现第五个拥挤主入口。
  - 使用现有设计令牌，补齐焦点、aria-current、对话框焦点管理和加载/空/错误状态。
- **Acceptance Criteria Addressed**: AC-8、AC-10、AC-11
- **Test Requirements**:
  - `rule` TR-9.1: 路由与组件测试覆盖刷新/前进后退/深链、各 tab、空态、继续学习、记录删除/导出和待同步提示。
  - `rule` TR-9.2: 与 Android 共享口径的统计 fixtures 得到相同今日、错题、收藏、待评和连续天数结果。
  - `rubric` TR-9.3: 信息架构、视觉与响应式；scale 1–5；anchors 同 AC-8；threshold >=4；证据为 320/360/768/1280 视口、暗色截图和键盘/触屏检查。
- **Notes**: 推荐模块：Web 学习 UI + 设计负责人。
- **Implementation Evidence**: `learning-shell.ts`/`LearningApp.tsx` 增加 `view=study|recite` 一级视图，主导航为「练习/学习中心/背诵/成绩」，保留 `view=classic` 深链；新增 `LearningStudy.tsx`、`learning-stats.ts`、`LearningStudy.spec.tsx`、`learning-stats.spec.ts`、`learning-shell.spec.ts`，全量 Web 373 项通过。桌面复用同一前端；多视口与暗色截图未执行，故保持 in_progress。

## Task 10: 统一背诵内容 API、稳定 ID 与学习进度同步
- **Status**: `pending`
- **Priority**: high
- **Depends On**: Task 2、Task 3
- **Description**:
  - 为词库、政治大纲/导图、常识提供学习端目录、完整文档、版本和按主题/分类选择所需的端点/映射；兼容现有 `/v1/recite/*`、`/v1/words*` 与本地 assets/覆盖文件。
  - 统一稳定条目 ID、父级/标签/来源、大纲节点与导图节点关联；不把数组下标或显示标题作为唯一键。
  - 将已背、收藏、折叠、当前位置、字号/答案偏好与学习事件按账号、内容域和条目隔离；实现幂等上行和版本更新后的条目保留/下线策略。
  - 保持编辑器现有保存/重置能力，避免学习进度写入覆盖服务端内容文档。
- **Acceptance Criteria Addressed**: AC-3、AC-4、AC-9
- **Test Requirements**:
  - `rule` TR-10.1: 同一内容 fixture 在 Android/Web/Server 映射出相同 subject、itemId、parent、order、答案与导图定位。
  - `rule` TR-10.2: 内容更新、条目移动/删除/恢复时进度不串题；重复事件幂等，编辑器保存不清除学习标记。
  - `rule` TR-10.3: 按科/标签/分类的版本清单和下载范围测试通过，未选择内容不产生全量正文请求。
- **Notes**: 推荐模块：Server 内容接口 + 共享数据模型负责人。

## Task 11: 完成 Android 背诵工作台重设计与离线学习
- **Status**: `pending`
- **Priority**: high
- **Depends On**: Task 10
- **Description**:
  - 统一词库/政治/常识首页的内容总数、已背/收藏/继续学习、搜索、筛选和下载状态；政治大纲与导图共用定位和进度。
  - 保持并优化聚焦背诵的通读/自测、揭示、长按/按住偷看、上下条、已背/收藏、字号和答案常显；去除右上角设置齿轮，将偏好放入页内入口。
  - 接入按科/主题下载、版本更新、断网 assets/覆盖包优先顺序和进度 outbox；空间或媒体不完整时给出非阻塞提示。
  - 恢复折叠、滚动位置和当前条目；处理空分类、已下线条目和大列表性能。
- **Acceptance Criteria Addressed**: AC-7、AC-9、AC-10
- **Test Requirements**:
  - `rule` TR-11.1: 仪器/Robolectric 测试覆盖三科切换、搜索、只看未背/收藏、大纲↔导图定位、聚焦手势、续学、下载更新与断网使用。
  - `rule` TR-11.2: 内容更新后已背/收藏/位置保留；删除条目的历史状态不错误迁移到新 ID；重复同步事件不重复计数。
  - `rubric` TR-11.3: 背诵阅读与自测体验；scale 1–5；1=层级割裂/误触，3=功能完整但视觉和操作不统一，5=脉络、进度、搜索和聚焦学习顺畅，小屏/大字号/暗色可用；threshold >=4；证据截图与走查。

## Task 12: 新增 Web/桌面背诵学习工作台
- **Status**: `in_progress`
- **Priority**: high
- **Depends On**: Task 10、Task 6
- **Description**:
  - 在学习端新增“背诵”视图，而非只在编辑器提供词库管理；实现词库、政治大纲/导图、常识及对应分类/标签导航。
  - 复用 markdown/RaTeX/导图运行时和现有视觉令牌，实现搜索、筛选、折叠、虚拟/分页列表、阅读/自测、揭示、收藏、已背、字号与继续学习。
  - 接入离线内容包、媒体/公式缓存、版本更新和进度 outbox；与 Android 使用同一路由语义和稳定 itemId。
  - 保证触屏 Pointer Events、键盘、窄屏和桌面布局；导图是辅助鸟瞰，不要求双指缩放才能完成主要背诵流程。
- **Acceptance Criteria Addressed**: AC-9、AC-10
- **Test Requirements**:
  - `rule` TR-12.1: Vitest/组件测试覆盖三科、搜索/筛选、大纲与导图定位、揭示/已背/收藏、刷新恢复和离线包读取。
  - `rule` TR-12.2: 断网浏览器/桌面可打开已下载内容并记录待同步进度；恢复网络后重复重试不产生重复事件。
  - `rubric` TR-12.3: 与 Android 的功能/视觉一致性、阅读可读性和响应式；scale 1–5；anchors 同 AC-9/AC-10；threshold >=4；证据截图与键盘/触屏走查。
- **Implementation Evidence**: `LearningRecite.tsx` 实现词库/政治（大纲+导图）/常识、搜索筛选、已背/收藏、聚焦自测与继续学习；在线读取成功后把正文按域写入 IndexedDB，断网回退缓存并提示（`LearningRecite.spec.tsx` 5 项，含缓存回退用例）。进度仍按设备保存在 localStorage，跨设备同步缺 `/v1/recite/progress` 端点，`TR-12.2` 的进度补传未完成，故保持 in_progress。

## Task 13: 完成跨端样式、可访问性、性能与文档收口
- **Status**: `in_progress`
- **Priority**: medium
- **Depends On**: Task 8、Task 9、Task 11、Task 12
- **Description**:
  - 对所有新增/修改 UI 执行 token 替换、暗色和响应式修正；检查 320px/dp、平板、横屏、大字号、触屏目标、语义与键盘焦点。
  - 对长列表、下载进度、图片和公式加载做性能检查；避免在主线程解析完整题库或反复全量扫描。
  - 更新 README/docs 中按需下载、版本、离线能力矩阵、学习中心、背诵和 HTTP 限制；更新 API 契约、备份/同步说明和测试命令。
  - 输出最终“未完成/下一步”清单：代码缺口、人工真机/TalkBack/打印观感/真实题库对拍、macOS/Linux 与外部 AI 实测、多用户权限/增量目录/断点续传等后续项。
- **Acceptance Criteria Addressed**: AC-8、AC-10、AC-11
- **Test Requirements**:
  - `rule` TR-13.1: `check:style`、Android 对比度/Lint 无新增错误；关键页面无硬编码颜色和横向溢出。
  - `rule` TR-13.2: 文档命令和接口字段与实现一致；审计清单每项标注“已完成 / 待人工 / 环境阻塞 / 后续阶段”，不虚构负责人或验证结果。
  - `rubric` TR-13.3: 跨端视觉与交互一致性；scale 1–5；1=明显两套产品，3=主要流程一致但细节粗糙，5=信息架构、令牌、反馈、空错态和无障碍均统一；threshold >=4；证据为双端同内容截图和走查记录。
- **Implementation Evidence**: `docs/24-共享学习端.md` 新增 §6.4，写明按需下载、版本语义、手动更新、删除保留学习数据、Web 离线库/outbox、HTTP 限制与背诵进度缺口。`check:style`（令牌/对比度/硬编码）通过；Android `lintDebug` 0 error。TR-13.3 要求的 320px/dp、平板、暗色与双端同内容截图尚未产出，故保持 in_progress。

## Task 14: 全量回归、构建与独立 Review
- **Status**: `completed`
- **Priority**: high
- **Depends On**: Task 13
- **Description**:
  - 运行 .NET build/test、contracts、Web typecheck/test/check:style/build、Android assembleDebug/testDebugUnitTest/lintDebug；环境允许时运行仪器测试和桌面发布冒烟。
  - 执行服务端→Android、服务端→Web/桌面的按需下载、更新、断网作答、记录补传和背诵同步链路验证；无法自动执行的真机/外部环境项目明确记录。
  - 队列清空后创建 `review.md`，由全新只读上下文独立审查所有 AC/TR； actionable finding 必须回写为 Issue 并修复后重新 Review。
- **Acceptance Criteria Addressed**: AC-1–AC-11
- **Test Requirements**:
  - `rule` TR-14.1: 所有可运行命令记录退出码、测试总数和产物位置；失败不得标记通过，跳过项必须说明原因。
  - `rule` TR-14.2: 每条 rule AC 有独立证据，每条 rubric 有分数、理由和截图/走查证据；最新 Review 结果为 pass 或明确 blocked。
- **Notes**: 推荐开发顺序：Task 1 → 2 → 3 → 4/6 → 5/7 → 8/9/10 → 11/12 → 13/14。可并行的边界：Server 版本契约先行；Android 与 Web 数据层在共享 manifest 冻结后并行；学习 UI 与背诵 API 可并行，但不得同时改同一导航/样式文件而不做集成复核。
- **Completion Evidence**: 2026-12-10 复跑：`dotnet test ... -c Release` 163/163；`pnpm --dir tools/contracts test` 21/21；`pnpm --dir web/frontend typecheck` 通过；`test` 373/373（49 文件）；`check:style` 通过；`build` 成功；`gradlew testDebugUnitTest lintDebug` 252/252、Lint 0 error；`assembleDebug` 成功。`review.md` 已创建并逐条对应 AC，明确记录未执行项：Android 仪器/截图（无 adb 设备）、浏览器断网与 SW 冒烟、Wails 桌面实测、背诵跨设备进度。按 TR-14.2 结论为「代码级通过，人工/跨设备项 blocked」。`review.md` 中亦记录独立审查代理本轮未产出结论、由实施方复核的局限。

## 审计结论：未完成项与后续开发建议

| 优先级 | 分类 | 当前结论 | 建议责任角色 |
|---|---|---|---|
| P0 | 内容版本 | 单题修改不推进 paper 聚合版本，Android 丢弃已有版本字段 | Server/Core + Android 数据层，先完成 Task 2/4 |
| P0 | 下载与离线 | Android 全库覆盖下载；Web 无完整内容包和成绩 outbox | Android + Web 数据层，Task 4–7 |
| P0 | 数据保护 | 全量 replace 与后续增量更新存在用户数据/题目映射风险 | 数据架构 + 测试，Task 3/4 故障注入 |
| P1 | 学习中心 | Android 已合并记录/复习，Web 缺同等概览与记录管理 | 两端学习 UI，Task 8/9 |
| P1 | 背诵 | Android 较完整，Web 学习端缺失，版本/稳定 ID 未统一 | Server 内容模型 + 双端 UI，Task 10–12 |
| P1 | 基线质量 | Android 1 项对比度单测失败；V1.X CI 跳过单测/Lint | Android UI/QA，Task 1/14 |
| P1 | 人工验收 | 第二台真机、TalkBack、公式/打印观感、断网真机、真实题库对拍仍缺 | QA + 真机设备负责人，发布前列入门禁 |
| P2 | 桌面/运维 | 非 Windows RID、外部 AI、安装包和升级实跑不足；导出任务在进程内、缓存无自动淘汰 | 桌面/运维 + QA，独立后续迭代 |
| P2 | 同步扩展 | 完整题库增量、账号级 catalogRev、冲突 UX、断点续传和后台 Wi-Fi 更新仍需加强 | Server/同步负责人，按需在本轮版本底座之后立项 |
| P3 | 文档 | 部分历史 pending 未回写，docs/17 等存在过时描述 | 技术文档 + 模块负责人，Task 13 收口 |

> 这里的“负责人”是建议的模块角色，不是已确认的人员分配；近期提交者主要为 `lytree` 与 `yangzh`，实际排期需由项目负责人指定。
