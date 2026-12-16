# 按需离线、版本化内容与学习/背诵工作台 - 审查记录

## 审查范围

- 审查对象：`.trae/specs/selective-offline-learning-recite/spec.md` 与 `tasks.md` 对应变更。
- 核心文件：
  - 服务端：`shared/QBank.Server.Core/Domain/ContentVersioning.cs`、`client/QBank.Client/Endpoints/Content/ContentVersionEndpoints.cs`、`server/Endpoints/Content/ReciteEndpoints.cs`。
  - 共享契约：`tools/contracts/offline.mjs`、`offline.d.ts`、`tests/offline.test.mjs`。
  - Android：`QBankDb.kt`（v24）、`data/offline/{ContentVersions,DownloadTask,OfflineCatalog,PaperDownloads}.kt`、`data/cloud/CloudSync.kt`、`ui/paper/{PaperListFragment,PaperTreeAdapter}.kt`、`ui/MainActivity.kt`、`ui/study/*`、`ui/recite/ReciteHubFragment.kt`。
  - Web/桌面：`offline-db.ts`、`offline-content.ts`、`offline-sync.ts`、`offline-sw.ts`、`public/sw.js`、`components/{LearningLibrary,LearningStudy,LearningRecite,LearningApp,OfflineSyncBadge}.tsx`、`learning-*.ts`。
  - 文档：`docs/24-共享学习端.md` §6.4。
- 审查方式：逐文件阅读调用链 + 复跑全量测试/构建/检查 + 对关键行为做定向推理。独立审查代理本轮只返回代码片段清单、未产出结论，因此本节为实施方复核，局限已在“验证缺口”中标注。

## 验收检查点

### AC-1 首次进入不再全量下载 — 通过

- Android `CloudSync.pullCatalog` 只拉目录与版本；`PaperDownloads` 仅在用户选择后按 gid 调 `CloudSync.fetchPaper`。
- Web 学习端首页只读目录/记录；`offline-content.ts` 的单卷与分组入队均为显式用户动作。

### AC-2 单卷、分组和多选下载可用 — 通过（自动化层面）

- Android：试卷树卡片状态胶囊、长按菜单、多选「下载(n)」与整组「下载/更新整组」均已接入；未下载开练会先确认下载，不会用空卷。
- Web：`LearningLibrary` 试卷卡片新增「离线下载」，分组头新增「下载本组」；`LearningLibraryOffline.spec.tsx` 3 项断言单卷 gid 与整组 gid 列表、已下载版本与更新提示。
- 缺口：未做真机/浏览器点击走查（无 adb 设备）。

### AC-3 版本元数据完整且更新可检测 — 通过

- 服务端 `ProcessTrackedChangesAsync` 统一推进 paper `contentRev/updatedAt`，set/library 取 `max(自身递增, 成员最大版本)`；`/v1/content/versions` 支持 ETag/304、账号隔离、单次 500 卷。
- 共享契约 `compareContentVersions` 与 `hasContentUpdate` 对旧服务端 `rev=0` 不误判为最新；`tools/contracts` 21 项测试通过。
- Android manifest 资源现写入真实 `{kind,url,sha256,sizeBytes}`（先预取媒体、再计算 SHA-256、最后安装），与 `offline.d.ts` 对齐。
- 更新为手动：显示「已下载 vN · 有新版本」后由用户点「更新」，失败保留旧包。

### AC-4 手动更新原子安装且不损伤学习数据 — 通过（单测层面）

- Android：下载校验通过后才 `installPaperPackage`（事务），按 gid upsert；`QBankDbOfflineInstallTest`、`PaperDownloadsTest` 覆盖重复安装与队列。
- Web：`stagePackage → installStagedPackage` 原子安装，失败 `discardStagedPackage` 并保留旧包；`offline.spec.ts` 覆盖失败保留旧包。
- 缺口：进程中断/断电故障注入的仪器级验证未执行。

### AC-5 删除下载不默认删除学习记录 — 通过

- Android `deletePaperDownload` 只停用正文、清 `offline_resources`/`download_tasks`，保留题目行与记录、草稿、收藏、笔记、复习事件。
- Web `deletePaperContent` 只删 `packages`/无引用 `media`；`removalImpact` 先统计未同步数量，确认框明确提示后仍保留 outbox。

### AC-6 断网学习与幂等补传 — 部分通过

- Web：`submitExam` 离线先写 IndexedDB，outbox 按幂等键补传；`OfflineSyncBadge` 显示待同步。
- 缺口：真实浏览器断网刷新、SW 冷启动与 HTTP 非安全上下文提示未做浏览器冒烟，仅单测与静态检查。

### AC-7 所有右上角设置齿轮已移除 — 通过

- 全仓布局与 Kotlin 无 `ic_settings` / `settingsAction` / `ivSettings` 引用；底部设置 Tab 与空状态设置按钮保留，复习偏好改为页内文字入口。

### AC-8 学习中心信息架构跨端对齐 — 通过（代码/单测层面）

- Android 学习中心：今日概览（正确率只算已判分答案）、继续上次、待复习/错题/收藏/待评入口、分段列表与筛选；`StudyCenterQueriesTest` 通过。
- Web：主导航「练习/学习中心/背诵/成绩」，`view=study|recite`，保留 `view=classic` 深链；`learning-stats`、`learning-shell` 测试通过。
- 缺口：320/360/768dp、大字号、暗色截图与触屏走查未执行。

### AC-9 背诵工作台统一且可离线 — 部分通过

- Android：词库/政治/常识沿用本地 assets/DB，已背/收藏为本地真实进度。
- Web：新增大纲/导图/词库/常识工作台；在线读取后按域缓存正文到 IndexedDB，断网回退并提示（`LearningRecite.spec.tsx` 含缓存用例）。
- 明确缺口：背诵进度仍按设备保存（Web localStorage、Android SQLite），**没有 `/v1/recite/progress` 跨设备同步**；Web 背诵为“浏览即缓存”，没有像试卷那样按主题勾选下载。两者均已在文档与任务状态中标注，未伪装为已完成。

### AC-10 视觉、无障碍与性能不回归 — 通过（自动检查层面）

- `check:style`：令牌、对比度、亮/暗齐备；Web 与 Android 硬编码检查通过。
- Android `lintDebug` 无 error；`TextContrastTest` 通过。
- 缺口：未做屏幕阅读器与真实性能采样。

### AC-11 全量验证与审计交付可信 — 通过（自动项）/ 部分（人工项）

见下节命令结果与验证缺口

## 验证记录（2026-12-10）

| 命令 | 结果 |
|---|---|
| `dotnet test server/QBank.Server.ContractTests/QBank.Server.ContractTests.csproj -c Release` | 163/163 通过，0 失败 |
| `npx --yes pnpm@12.23.0 --dir tools/contracts test` | 21/21 通过 |
| `npx --yes pnpm@12.23.0 --dir web/frontend typecheck` | 通过 |
| `npx --yes pnpm@12.23.0 --dir web/frontend test` | 373/373 通过（49 文件） |
| `npx --yes pnpm@12.23.0 --dir web/frontend check:style` | 令牌 + 硬编码检查通过 |
| `npx --yes pnpm@12.23.0 --dir web/frontend build` | 成功（仅 `INEFFECTIVE_DYNAMIC_IMPORT` 既有警告） |
| `gradlew.bat --no-daemon testDebugUnitTest lintDebug` | 252 项单测通过；Lint 0 error，仅 `import_link_failed` 未使用资源警告 |
| `gradlew.bat --no-daemon assembleDebug` | BUILD SUCCESSFUL |

## 问题清单

| 严重度 | 位置 | 问题 | 处置 |
|---|---|---|---|
| 中 | 背诵进度 | 无服务端进度端点，Web/Android 各自本机保存 | 记录为 Task 10 缺口；界面不显示“已同步” |
| 中 | Web 背诵 | 正文是浏览即缓存，没有按主题勾选下载/更新提示 | 记录为 Task 12 剩余项 |
| 中 | Android manifest | 资源清单曾只写 URL，与共享契约/resources 结构不一致 | 已改为预取后写真实 SHA-256/大小，再安装 |
| 低 | 删除确认 | Web 删除曾用通用确认，未先展示未同步数量 | 已新增 `removalImpact`，确认框显示待同步条数 |
| 低 | Android 媒体 | “仅 Wi-Fi 预取”启用时 resources 可为空 | 正文仍可离线；与 Web `missingMedia` 同类，暂无 UI 提醒 |

## 验证缺口（明确未执行）

- Android 仪器测试与 320/360/768dp、大字号、暗色截图：本机 `adb` 不可用，模拟器未连接。
- 真实浏览器断网刷新、Service Worker 冷启动、HTTP 局域网限制提示：未做浏览器冒烟。
- Wails 桌面窗口与 macOS/Linux RID：未构建/未实测。
- 背诵跨设备进度同步、按主题下载：缺服务端端点，属后续 Task 10。

## 结论

代码级 AC-1/2/3/4/5/7/8/10 与自动验证项通过；AC-6/9/11 的人工与跨设备部分明确为未完成，未被标记为通过。可交付当前实现，但发布前仍需真机/浏览器走查与背诵进度同步立项。
