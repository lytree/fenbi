# 核心学习闭环与界面优化实施计划

## 仓库调研结论

### 当前架构与约束

- Server 负责题库、同步、批改与只读记录查询；Web 学习端和 Android 负责练习、草稿、成绩与复习。桌面端复用 Web 学习端。
- 学习端已有较完整的设计令牌、暗色主题、窄屏规则和触屏规则，不需要重新做视觉风格。
- 记录删除的底层链路已经存在：
  - Web `deleteLocalRecord()` 会删除本机记录、清理该记录的复习 outbox，并写入 tombstone：`frontend/src/offline-db.ts:747-795`。
  - `/v1/sync/push` 的 `record_tombstone` 会在同一事务删除服务端记录、答案、草稿并生成复习撤回事件：`src/QBank.Server.Core/Domain/SyncPush.cs:871-940`。
  - Android `QBankDb.deleteRecord()` 也已处理墓碑、复习撤回和草稿清理：`app/src/main/java/com/lytree/qbank/data/db/QBankDb.kt:4482-4539`。
- 因此本轮**不新增 `DELETE /v1/records`，不增加数据库迁移**，重点是把已有能力接到用户界面并补齐边界。

### 已确认的问题（按优先级）

| 优先级 | 问题与证据 | 用户影响 | 本轮处理 |
|---|---|---|---|
| P0 | Web 学习中心有删除确认弹窗，但 `LearningApp` 未传 `onDeleteRecord`；点击后只提示“接口尚未接入”。见 `frontend/src/components/LearningStudy.tsx:210-217`、`LearningApp.tsx:205-211`。 | 明确的功能断点，无法删除不要的成绩。 | 接通现有本地删除、tombstone 和补传，处理未同步确认。 |
| P0 | 删除后若只从列表移除，待补传墓碑没有过滤；远端记录在刷新或离线读取后可能重新出现。`learningApi.records()` 当前未读取 tombstones，见 `learning-api.ts:247-306`。 | 删除结果不一致，用户以为记录“复活”。 | 列表合并前统一过滤待删除 gid，并在删除后刷新统计与复习投影。 |
| P1 | “继续上次”只保存题目 gid 和名称，再按当前试卷上下文开考；`LearningApp.start()` 还会统一用当前 sheet 覆盖试卷参数。见 `LearningStudy.tsx:168-172`、`LearningApp.tsx:84-98`。 | 丢失原试卷、范围和会话；动态题集可能误用同卷草稿指针，串入上一场答案。 | 保存并恢复完整会话描述；动态题集使用独立上下文；题目集合不一致时禁止恢复。 |
| P1 | Web 草稿只按 `paperGid + sheetKey` 找最近 session，`restoreLearningDraft()` 只校验这两个字段；草稿恢复沿用原 `startedAt`。见 `learning-session.ts:129-180`、`exam-draft.ts:14-23`。 | 题集变化后可能错配答案；退出期间的时间可能计入用时和倒计时。 | 增加题集/会话指纹与有效用时恢复；无法安全恢复时明确降级为新练习。 |
| P1 | 成绩列表在 `LearningLibrary` 与 `LearningStudy` 各有一套加载、筛选和卡片实现，功能不一致。见 `LearningLibrary.tsx:238-280,556-573`、`LearningStudy.tsx:353-427`。 | 同一“成绩”入口体验不同，后续修复容易漏改。 | 抽取共享记录浏览器，两个入口复用；保留现有 URL 与待评题入口。 |
| P1 | Web 记录固定请求 `/v1/records?limit=200`，没有继续取分页；学习中心却对这 200 条做总数与分页。见 `learning-api.ts:299-305`。 | 长期使用后旧成绩消失，统计和总数不完整。 | 按服务端 `total` 继续取页；后续页失败时保留已取得数据并提示不完整。 |
| P1 | Android 底部 Tab 切换直接 `replace`，但不清已有 back stack；重选 Tab 回首页也没有清栈。见 `MainActivity.kt:35-63`。 | 看到的是新 Tab，系统返回却可能回到旧 Tab 的设置或二级页，导航错层。 | 切换 Tab 时清理旧 Tab 返回栈；保留同 Tab 内“返回上一页”和重选回根页行为。 |
| P2 | Android 记录卡行尾更多按钮为 `40dp × 40dp`，低于主要触屏目标尺寸。见 `app/src/main/res/layout/item_record.xml:54-64`。 | 单手操作时容易误触。 | 扩大到至少 `48dp`，保持现有图标和视觉尺寸。 |
| P2 | Web 记录空状态只有文案；筛选无结果时缺少一键清除，学习中心待评快捷入口仍跳到另一套成绩页。 | 用户需要手动逐项清筛选，导航来回跳。 | 补“清除筛选 / 去练习”操作，统一待评跳转到共享记录浏览器的待评筛选。 |

### 已做好、不重复建设的部分

- Web 已有 IndexedDB 草稿、outbox、幂等交卷、冲突状态和手动重试；不能重写判分与同步协议。
- Android 记录列表已支持未完成记录、`EXTRA_CLIENT_SESSION_ID` 显式续做、删除确认和完整本地清理；见 `StudyFragment.kt:472-506,552-565`。本轮不重做 Android 答题恢复。
- Android 已移除右上角齿轮设置入口，不恢复；“复习偏好”文字入口保留。
- Web 已有窄屏、`pointer: coarse` 和减少动效规则；本轮只修共享记录区的具体缺口，不做整站配色或版式重写。

### 工作区保护

当前已有未提交的编辑器相关改动，涉及 `frontend/src/App.tsx`、`SheetBar.tsx`、`styles.scss`、`store.ts`、若干编辑器组件和 `tools/qbank-mcp` 文件。它们与本计划的学习端优化不是同一范围：

- 不回滚、不暂存、不格式化这些文件；
- 尽量不修改 `frontend/src/styles.scss`，学习端样式优先落在 `learning.scss` / `learning-center.scss`；
- 若全量测试被这些既有改动阻塞，只记录事实并区分是否由本轮引起，不擅自扩大修复范围。

## 变更文件与模块

### Web 数据与会话

- `frontend/src/learning-api.ts`
  - 记录列表分页读取、tombstone 过滤、删除适配、记录详情中的会话/选择范围字段归一化。
- `frontend/src/offline-db.ts`
  - 复用 `deleteLocalRecord()` 与 `listTombstones()`；仅在缺少远端摘要所需信息时补充可选参数或查询，不改变数据库版本，除非测试证明必须升级。
- `frontend/src/offline-sync.ts`
  - tombstone 的 `NOT_FOUND` 按“目标记录已不存在”做幂等完成处理；其他错误仍进入失败/冲突状态。
  - 同步完成后发出记录与复习刷新事件，具体事件名沿用现有 `qbank:records-changed` / `qbank:review-changed`。
- `frontend/src/learning-model.ts`
  - 补充 `clientSessionId`、`preset`、`sourceKey`、`lastPosition`、`lastSavedAt`、`selection`、`settings` 等恢复所需字段。
- `frontend/src/learning-session.ts`
  - 开考支持显式 `sessionId`、恢复模式和完整来源上下文；保存最近会话描述；恢复前校验题集；修正离开时长的计算。
- `frontend/src/exam-draft.ts`
  - 草稿增加可选 `questionGids` / 会话指纹与有效用时字段；旧草稿缺字段时按兼容策略处理。
- `frontend/src/components/LearningApp.tsx`
  - 接通删除、续做和记录导航回调；把完整试卷上下文传给 `startLearningExam()`。
- `frontend/src/components/LearningStudy.tsx`
  - 移除私有的重复成绩列表实现，嵌入共享记录浏览器；概览统计继续使用同一记录数据口径。
- `frontend/src/components/LearningLibrary.tsx`
  - 成绩 Tab 改用同一共享记录浏览器；保留错题、收藏、已掌握和待评题目的现有能力，不误删复习题目逻辑。
- `frontend/src/components/LearningRecordsPanel.tsx`（新增）
  - 共享记录浏览器：加载、搜索、试卷/时间/待评筛选、分页、打开报告、续做、导出、删除及空/错/忙状态。
- `frontend/src/learning-stats.ts`
  - 复用并按需扩展现有筛选、分页和统计函数，不另建一套近似规则。
- `frontend/src/learning.scss`、`frontend/src/learning-center.scss`
  - 共享记录卡片、续做按钮、空状态和触屏尺寸的局部样式；继续使用现有 CSS 令牌并兼容暗色主题。

### Android

- `app/src/main/java/com/lytree/qbank/ui/MainActivity.kt`
  - 统一 Tab 选择与重选逻辑，切换根 Tab 时清理不属于该 Tab 的返回栈。
- `app/src/main/res/layout/item_record.xml`
  - 更多操作按钮扩大到至少 `48dp`，不改变卡片信息层级。
- 必要时补充 `app/src/main/res/values/strings.xml` 的操作描述；不新增硬编码用户可见文案。

### 测试与现有契约说明

- 优先扩展：
  - `frontend/src/__tests__/LearningStudy.spec.tsx`
  - `frontend/src/__tests__/LearningLibraryOffline.spec.tsx`
  - `frontend/src/__tests__/offline.spec.ts`
  - `frontend/src/__tests__/exam-practice.spec.ts`
  - `frontend/src/__tests__/learning-submit.spec.ts`
- 只有现有文件无法清晰容纳恢复场景时，才新增聚焦的 `learning-resume.spec.ts`。
- `README.md` 或 `docs/21-Server端schema与API契约.md` 仅在实现后仍有“记录完全不可删除”的过时表述时，补一句“删除经 tombstone 同步”；不新建设计文档。

## 实施步骤（按依赖顺序）

1. **建立验证基线**
   - 查看本轮涉及文件的当前 diff，确认没有用户正在编辑的同一代码块。
   - 分别运行前端类型检查和相关测试，记录已有失败；不通过重置工作区获得“干净基线”。

2. **补齐记录删除与列表数据口径**
   - 在 `learningApi.records()` 中读取本机 tombstones，并过滤远端与本地合并后的结果。
   - 实现 `learningApi.deleteRecord(gid, options)`：
     - 已有本地记录时复用 `deleteLocalRecord()`；
     - 只有远端摘要时也允许创建 tombstone，payload 使用真实 `recordGid`，不伪造本地数字 id；
     - 未同步记录首次收到 `unsynced_confirmation_required` 时不删除，界面保持确认弹窗并展示明确风险，用户再次确认后传 `confirmUnsynced: true`。
   - 删除成功后调用 `withdrawRecord(gid)` 使本机复习投影立即撤回该场结果，并发出记录/复习变更事件；服务端已负责生成 withdraw 事件，不重复伪造上行复习事件。
   - 删除后立即尝试补传 tombstone；失败时提示“已从本机删除，联网后补传”，保留同步失败徽标，不提示“服务端已删除”。
   - 对 tombstone 上行的明确 `NOT_FOUND` 做幂等处理；网络错误、401/403、冲突不得当作成功。
   - 将记录摘要读取改为按 `total` 翻页，使用服务端允许的较大页长并设置终止条件，防止 `total` 异常导致死循环。

3. **抽取共享成绩浏览器并接回两个入口**
   - 把 `LearningStudy` 现有记录区的状态与操作迁入 `LearningRecordsPanel`，保持搜索、试卷、时间、待评筛选和分页行为。
   - 面板统一提供：
     - 已完成记录：打开报告、导出、删除；
     - `ongoing` 记录：主操作显示“继续”，无法恢复时提供“查看详情 / 按原题重练”，不把未完成记录伪装成已评分成绩；
     - 筛选无结果：清除筛选；
     - 完全无记录：去试卷练习；
     - 加载失败：保留已加载内容（如有）并提供重试。
   - `LearningStudy` 和 `LearningLibrary` 只传入导航、续做和试卷范围回调，不再各自复制删除和分页逻辑。
   - 学习中心概览监听 `qbank:records-changed`，删除、补传和交卷后同步更新今日统计与待评数量。
   - 保持 `view=library&tab=records`、`view=study&st=records` 和报告返回链接可打开成绩页。

4. **实现安全的 Web 会话恢复**
   - 为最近会话保存结构化描述：`sessionId`、`paperGid`、`sheetKey`、标题、preset、scope/sourceKey、题目 gid 列表和保存时间；旧的 `qbank-last-exam-gids/name` 只作为一次性兼容回退。
   - 开考时：
     - 整卷练习沿用原试卷上下文；
     - 错题、收藏、到期复习和单题练习使用包含来源与题集标识的独立会话键，不再无条件复用当前试卷指针；
     - 只有用户从“继续上次 / 继续这条记录”进入，或原入口明确存在同一上下文草稿时才恢复。
   - `restoreLearningDraft()` 校验 `paperGid`、`sheetKey` 和题集指纹；旧草稿没有指纹时至少校验会话中的题目 gid 与当前题目顺序，不匹配则不覆盖答案。
   - 恢复有效用时：保存草稿时记录累计用时/最后活跃时间，恢复时排除页面离开的间隔；无法可靠计算时从最后保存的用时继续，不用原始 `startedAt` 直接扣除全部离线时间。
   - 对其他设备的 `ongoing` 记录：
     - 有匹配的本机 `clientSessionId` 和草稿才恢复答案；
     - 没有本机草稿时明确提示“只能按原题重练，无法取得另一台设备上的答案”，不得显示虚假的“已恢复进度”。
   - 交卷成功后继续沿用现有清草稿、幂等 recordGid 和 outbox 行为，不改变判分、评分和提交协议。

5. **修复 Android 返回栈与触控细节**
   - 在 `MainActivity` 中抽出统一的根 Tab 切换方法：
     - 首次启动不执行清栈；
     - 从一个 Tab 切到另一个 Tab 时清理容器中的旧二级页；
     - 重选当前 Tab 且位于二级页时，清栈并显示该 Tab 根页；
     - 同 Tab 内通过 `addToBackStack` 打开的设置、检索和合集页仍可正常返回。
   - 验证背诵页自身的 drill/focus 返回回调不被误删，系统返回仍先关闭聚焦页。
   - 将记录卡更多按钮扩大到 `48dp`，必要时增加触摸反馈但不改变视觉图标大小。

6. **完成局部界面状态与无障碍检查**
   - 共享记录按钮、分页、删除确认和续做按钮在触屏粗指针下保持至少 `44–48dp` 高度。
   - 删除弹窗保留标题焦点，支持 Escape 取消；删除中禁止重复提交，关闭后焦点回到触发按钮。
   - 在 `390px` 和 `768px` 宽度检查记录卡操作区不溢出，暗色主题下状态文字和危险操作仍使用现有令牌。
   - 不调整背诵页、编辑器、教师批改和答题主界面的整体布局。

## 依赖与注意事项

- 删除依赖现有 `record_tombstone` 同步协议；服务端已具备所属账号校验、记录删除和复习撤回，无需新增 API。
- 本地记录 gid 可能是 `web-...`，服务端记录 gid 是稳定字符串；不得用 `idOfGid()` 的数字映射代替真实 gid 发起删除。
- `deleteLocalRecord()` 会删除该记录尚未上传的 `record_submit` outbox。对未同步记录必须明确二次确认，避免用户误删唯一答案副本。
- 服务端列表的 `total` 是当前筛选条件下的总数；本轮筛选主要在客户端执行，因此翻页聚合时不能把每页数量误当总数。
- 记录详情中的 `selectionJson`、`settingsJson` 可能是 JSON 字符串、已解析对象或空值，归一化需兼容三种形态。
- Web 无法读取其他设备 IndexedDB 中的答案；跨设备“续做”只能恢复服务端已有的草稿/记录数据，不能在本轮承诺完整答案同步。
- Android 返回栈调整只针对主容器，不改 ExamActivity 的退出确认，也不改背诵 Fragment 内部返回逻辑。
- 不包含背诵进度跨设备同步、Web 按主题下载背诵、教师批改工作台改版和全量视觉重设计；这些列入后续候选。

## 验证方案

### 自动化

在 `frontend` 目录执行：

```powershell
corepack pnpm typecheck
corepack pnpm test
corepack pnpm check:style
corepack pnpm build
```

重点新增/更新断言：

- 远端记录可创建正确 tombstone，未同步记录未确认时不删除；
- 删除后的记录不会被远端列表或本地缓存重新合并回来；
- tombstone 网络失败保留待同步状态，明确 `NOT_FOUND` 可幂等结束；
- 两个成绩入口使用同一删除行为，取消和失败均不丢记录；
- 超过 200 条时按 `total` 继续取页，异常终止不会死循环；
- 动态题集不复用不匹配的草稿，题集变化不恢复答案；
- 续做后倒计时/用时不包含离开间隔；
- 现有交卷幂等、离线补传和复习撤回测试保持通过。

在仓库根目录执行：

```powershell
.\gradlew.bat :app:testDebugUnitTest :app:assembleDebug
dotnet test tests/QBank.Server.ContractTests/QBank.Server.ContractTests.csproj
dotnet build src/QBank.Server/QBank.Server.csproj
dotnet build src/QBank.Web/QBank.Web.csproj
```

若服务端代码最终完全未改，仍运行相关契约测试确认 tombstone 既有行为未被前端调用方式破坏。

### 手工或浏览器验证（环境允许时）

- Web：已同步记录删除、离线删除后联网补传、未同步记录取消删除、删除后刷新；旧成绩翻页；从学习中心和试卷页两个入口执行相同操作。
- Web：中途退出后从“继续上次”恢复；开始一场不同题集的错题重练后再返回整卷，答案不串；检查离开前后的用时。
- Web：390px 窄屏、暗色主题、键盘 Escape 和触屏尺寸。
- Android：试卷 → 设置/合集 → 切换到底部其他 Tab → 返回；重选当前 Tab 回根页；背诵聚焦页返回；记录卡更多操作。
- 无可用模拟器或真机时，只报告编译和单元测试结果，不声称已完成仪器测试或截图验收。

## 风险与应对

| 风险 | 应对 |
|---|---|
| 删除本机后 tombstone 永久失败，造成“列表消失但服务端仍存在”。 | 保留 tombstone/outbox 与顶栏失败状态；记录列表继续按墓碑过滤；界面明确“待补传”，允许手动重试。 |
| 把服务端 `NOT_FOUND` 一律视为成功会掩盖越权或账号错误。 | 只处理 `record_tombstone` 针对目标记录的明确不存在结果；401/403、冲突和网络异常不吞掉。 |
| 会话恢复误把新题集答案套到旧题。 | 会话键与题集指纹双重校验；不匹配时新建 session 并提示，不执行答案覆盖。 |
| 共用记录面板抽取影响待评题、导出或旧路由。 | 先迁移再删除旧分支；保留 props/路由兼容；用现有 `LearningStudy`、`LearningLibraryOffline` 测试和手工深链逐项核对。 |
| 全量分页增加请求量。 | 仅加载轻量摘要，按 `total` 翻页；不请求逐题详情；后续可将搜索和时间筛选下推到服务端。 |
| 工作区已有未提交前端改动导致检查失败。 | 不回滚、不覆盖；先记录错误归属，只修复本轮文件中的问题，必要时把既有失败单独交付说明。 |
| Android 清返回栈误丢正在进行的答题流程。 | 只处理主 Fragment 容器的 Tab 导航；ExamActivity 独立任务与背诵内部回调不动，并验证返回路径。 |

## 后续候选（不在本轮实施）

1. 背诵进度跨设备同步、Web 按主题勾选离线下载。
2. 服务端记录搜索、时间和待评筛选下推，避免大账号翻页聚合。
3. Android 记录列表与复习页的更多交互统一、仪器测试和多分辨率/暗色截图。
4. 浏览器真实断网、桌面端壳和进程被杀后的端到端恢复验证。
