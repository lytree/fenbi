# 三端共享非编辑试卷与前端学习端实施计划

## 仓库调研结论

- 现有 C# 项目引用关系为 `Desktop -> QBank.Web -> QBank.Server`，领域模型、SQLite、同步与 `/v1/**` 端点实际已被复用；但 Server 与 QBank.Web 各自维护一长串端点映射，没有明确的“学习端端点集合”。
- 非编辑学习链路主要是：题库/组/卷读取、单题与讲解读取、媒体读取、记录与统计、复习/收藏/偏好、笔记与成绩/草稿同步、AI 讲解/评分。试卷和题目文件中的 GET 与编辑写接口混在一起。
- 前端已有可复用的 `ExamOverlay`、`ExamSetupDialog`、`AnswerPane`、`PreviewPane`、`RecordsPane`、`ReviewPane`、`PaperDock`、判分、草稿和复习投影；但它们直接依赖 `store.ts`，而该文件同时引入批量粘贴、Excel 导入、发布、编辑器草稿等代码。
- 当前没有独立的学习入口；桌面端和 Web 都打开 `/web/` 编辑器。
- QBank.Web/Desktop 虽复用了 `/v1`，前端未建立 `/v1` 会话时会走旧的 `/api/*` 分支，而当前仓库没有这些 `/api/*` 映射。这是共享链路必须先修复的现状问题。
- 基线编译被工作区未提交的 `server/Endpoints/Support/AiEndpoints.cs` 阻塞：临时 `Question` 初始化使用了实体已不存在的 `Id`、`AccountId`。本任务只做恢复编译所需的最小修正，不回退该文件中的 AI 功能。
- 工作区还有 Android 与前端未提交修改；本计划不重置、不覆盖这些改动，也不改 Android 功能。

## 目标结构

```text
shared/QBank.Server.Core       数据、实体、同步/复习领域逻辑、合同、通用 HTTP
client/QBank.Client            非编辑学习端端点与统一端点目录
server/QBank.Server            中心服务端宿主 + 编辑/导入/备份/MCP 等端点
web/QBank.Web                  本地 Web 宿主，复用 Client + Server 的端点目录
desktop/QBank.Desktop          继续引用 QBank.Web，默认打开 /client/
web/frontend                   同一前端源码，多入口构建：/web/ 与 /client/
```

依赖方向保持单向，避免循环引用：

```text
QBank.Server -> QBank.Server.Client -> QBank.Server.Core
QBank.Web    -> QBank.Server（因此传递使用 Client/Core）
QBank.Desktop -> QBank.Web
```

`/v1/**` 原路径、`/v1/client/**`、`/v1/editor/**` 别名和现有请求/响应合同保持不变；本次不重写判分、复习或同步算法。

## 涉及文件与模块

### C# 拆分与共享

- 新增 `shared/QBank.Server.Core/QBank.Server.Core.csproj`：承接 `server/Data`、`server/Domain`、`server/Contracts`、`server/Storage` 与通用 HTTP 文件；命名空间保持 `QBank.Server.*` 不变。
- 新增 `client/QBank.Client/QBank.Client.csproj` 与 `ClientEndpointCatalog.cs`：统一映射学习端端点。
- 将以下非编辑实现移入 QBank.Client：
  - `Endpoints/Auth/AuthEndpoints.cs`、`DeviceEndpoints.cs`
  - `Endpoints/Content/LibraryEndpoints.cs`、`SearchEndpoints.cs`
  - `Endpoints/Support/RecordEndpoints.cs`、`ReviewEndpoints.cs`、`AiEndpoints.cs`
  - `Endpoints/Sync/SyncEndpoints.cs`
- 拆分混合文件，避免同一路由被映射两次：
  - `PaperEndpoints.cs`：GET `/v1/papers/{gid}` 移入 `PaperReadEndpoints`；PUT/POST/config/metadata 留在 Server。
  - `QuestionEndpoints.cs`：GET 单题移入 Client；PUT/DELETE/enable/spec 留在 Server。
  - `LessonEndpoints.cs`：GET 讲解移入 Client；PUT 讲解留在 Server。
  - `FileEndpoints.cs`：GET 文件列表/内容移入 Client；POST/DELETE 留在 Server。
- `server/Http/EditorEndpointCatalog.cs`：集中映射编辑、导入、查重、背诵、审计、备份、MCP 及上述写接口。
- `server/Program.cs` 与 `web/QBank.Web/WebClientApp.cs`：都改为调用同一个 `MapClientEndpoints()` 和 `MapEditorEndpoints()`。
- `server/Endpoints/Support/AiEndpoints.cs`：删除临时题对象中无效的 `Id = 0`、`AccountId = accountId` 两个赋值，保留其余未提交 AI 逻辑。
- 本地 Web/桌面端增加仅回环地址可用的 `/v1/client/local-session`，用于自动取得本机会话；中心 Server 不映射此端点。

### 前端共享与学习入口

- `web/frontend/src/paper-store.ts`：从 `store.ts` 抽出无编辑器导入/发布依赖的共享试卷状态、通用弹层、提示、当前卷/题目、题组、聚焦、笔记、组列表和整卷加载。
- `web/frontend/src/store.ts`：保留编辑器状态与动作，并重新导出共享状态/函数，现有编辑器调用点不必大面积改名；`openSet` 继续执行未保存检查、编辑器草稿清理和筛选重置。
- `web/frontend/src/api.ts`：抽出 `clientApi` 子集（组/卷、记录、复习、收藏、偏好、同步、成绩、笔记、讲解读取），原 `api` 由 `clientApi` 与编辑方法组合，保持现有调用兼容。
- `exam.ts`、学习组件与 `ReviewPane`、`RecordsPane`、`AnswerPane`、`PreviewPane`、`PaperDock`、`ExamSetupDialog`、`ExamOverlay` 改为使用共享状态和 `clientApi`；`startWrongRetry` 改用共享整卷加载，不经过编辑器未保存草稿流程。
- `ModalHost.tsx`：共享通用提示/确认/文本弹层；导入预览和“等待手机确认”等编辑器专属依赖改为按需加载，避免学习端执行编辑器初始化。
- 新增 `client.html`、`src/client-main.tsx`、`src/client/ClientApp.tsx`、`src/local-session.ts`：
  - 支持试卷组/卷切换、卷面、答案解析、记录、复习、开始练习、错题重练、收藏、笔记和讲解播放。
  - 复用现有样式与触屏交互，不另造一套题型渲染。
  - 支持 `?view=preview|answer|records` 的整页查看；`FullView` 增加学习端外壳/返回入口，编辑器行为保持不变。
  - 无会话时显示现有登录页的学习端文案；远端服务器会话优先于本机自动会话。
- `ServerLogin.tsx`：增加可选产品名称，默认仍为“题库编辑器”，学习端显示“题库学习端”。
- `vite.config.ts`：增加 `index.html` 与 `client.html` 多入口；产物仍输出到现有 `dist`/`server/wwwroot/editor`，不新增 CI 产物目录。
- `server/Http/WebEditorHost.cs`：在同一静态根中支持 `/client`、`/client/` 和 `/client/index.html`，学习端资源继续使用现有 `/web/assets/**`。
- `desktop/QBank.Desktop/Program.cs`：默认 URL 改为 `baseUrl + "/client/"`；窗口标题改为“题库学习端”。`/web/` 仍可进入原编辑器。

## 实施顺序

1. **恢复基线编译**：修正 AI 临时题的两个无效属性，先确认 Server 可编译。
2. **建立 C# Core/Client 项目**：移动目录与混合端点，保持命名空间和路由不变；新增统一 `MapClientEndpoints`、`MapEditorEndpoints`。
3. **接通 Server 与 QBank.Web**：两端改用同一端点目录；加入回环本机会话，验证桌面/本地 Web 不再落入旧 `/api/*` 分支。
4. **抽取前端共享试卷核心**：迁移共享状态与 `clientApi`，让 `store.ts` 成为兼容导出的编辑器门面。
5. **新增学习端入口与外壳**：接入现有卷面/解析/记录/复习/练习组件、登录与整页查看。
6. **接入 `/client` 托管和桌面默认页**：保留 `/web` 编辑器及原有静态资源路径。
7. **回归与修复**：运行测试和构建，处理路由重复映射、类型错误及未提交代码的兼容问题。

## 验证方案

- `dotnet build server/QBank.Server.csproj -c Release --nologo`
- `dotnet build web/QBank.Web/QBank.Web.csproj -c Release --nologo`
- `dotnet build desktop/QBank.Desktop/QBank.Desktop.csproj -c Release --nologo`（若本机 Wails/Windows 工作负载可用；不可用需明确记录原因）
- `dotnet test server/QBank.Server.ContractTests/QBank.Server.ContractTests.csproj --nologo`
- 在 `web/frontend` 执行 `pnpm typecheck`、`pnpm test`、`pnpm build`。
- 增加或调整契约测试，确认统一目录仍映射组/卷读取、记录、复习、同步等关键路由，且 GET 路由没有重复注册。
- 使用临时 SQLite 启动 QBank.Web，验证：
  - `/client/` 返回学习端，`/web/` 返回编辑器；
  - 回环本机会话可取得令牌，`/v1/sets`、`/v1/records` 等可访问；
  - 非回环请求不能取得本机自动令牌；
  - 交卷、记录详情、复习/收藏和笔记至少完成一轮 API 冒烟。
- 启动中心 Server 验证 `/client/` 与 `/web/` 均可访问；未登录 API 仍返回统一 401，500 响应不泄露内部信息。
- 条件允许时用浏览器检查 1280px 与 360px 下的试卷切换、作答弹层、记录和复习布局及触屏按钮。

## 风险与处理

- **循环项目引用**：按 Core -> Client -> Server 的单向依赖拆分，不让 Core/Client 反向引用 Server 宿主。
- **路由重复或漏映射**：GET 从原文件移走后只由 `MapClientEndpoints` 注册；Server/QBank.Web 都使用同一目录，并通过端点/契约测试核对。
- **移动文件影响测试与默认编译 glob**：项目放在 Server 目录之外，使用显式 ProjectReference；测试项目继续引用 Server，传递获得 Core/Client。
- **前端状态拆分造成编辑器回归**：先保留 `store.ts` 的再导出和原有 `openSet` 后置流程，现有测试不改导入路径即可运行；共享组件逐个切换。
- **本机会话安全**：自动令牌仅对 loopback 开放，中心 Server 不注册该端点；已有远端会话不被本机令牌覆盖。
- **未提交改动冲突**：不回退 AI、讲解播放器和 Android 的现有修改；移动 AI 文件时保留其工作区内容，仅做编译修正。
- **桌面 WebView 差异**：保留 Kestrel 同源托管与现有 Wails 资源配置，只改变启动 URL；若桌面构建或运行环境不可用，以 QBank.Web 同源冒烟验证并注明未完成项。
