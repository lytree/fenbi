# 文档索引

「自定义试卷」的完整说明按主题拆在这里。根目录的 [README](../README.md) 只留一张总览和入口。

> **当前架构（2026-12）**：Server、Web 客户端、Android 三端拆分。
> Web 客户端是独立客户端（`frontend` + `src/QBank.Web`，本地 SQLite 优先），
> 也可登录中心服务端同步 / 备份；桌面端用 Wails.Net 套壳（`src/QBank.Desktop`）。
> 服务端路由按角色拆为 `/v1/editor/**` 与 `/v1/client/**`，并保留 `/v1/**` 兼容。
> 非编辑学习链路（C# + 前端）由 `shared/`、`client/` 与同一前端源码共享：
> `/web/` 是编辑器，`/client/` 是学习端，桌面端默认打开学习端。
> Android 端只保留「做题 + 记录复盘」，不再内置导入、局域网编辑器、背诵 / 词库 / 速算、讲解编辑。
>
> **文档状态约定**：现行文档描述当前实现；历史文档只作追溯，顶部都带「已下线」说明，
> 不再随代码更新。新增 / 下线功能时，先改 [21 契约](21-Server端schema与API契约.md) 或对应现行文档，
> 再在下方两张表里移动条目。

## 现行文档

| 文档 | 讲什么 | 什么时候看 |
|---|---|---|
| [01 快速开始](01-快速开始.md) | 装 App、起服务端、Web 导入题库、手机下载、答题与交卷 | 第一次用 |
| [02 试卷格式规范](02-试卷格式规范.md) | 字段别名、题型、答案写法、材料 / 图片 / 公式、校验提示对照 | 准备自己的试卷 |
| [05 界面与交互](05-界面与交互.md) | 版式令牌、答题页、夜间模式、遮盖层写画、左右分屏、材料渲染 | 想改样式或了解交互细节 |
| [06 构建与测试](06-构建与测试.md) | JDK / SDK / Gradle、打包命令、仪器测试用例、常见构建问题 | 二次开发 |
| [07 代码结构](07-代码结构.md) | App / Server / tools 的目录结构与关键类职责 | 读代码 |
| [08 试卷三级结构设计](08-试卷三级结构设计.md) | 组 → 卷 → 大类 → 材料 → 题的结构与答题范围设计 | 改试卷树或答题范围 |
| [10 备份与恢复](10-备份与恢复.md) | 备份包结构、本地 / 分享 / 云端三种存法、恢复顺序 | 换手机、怕丢数据 |
| [17 Markdown 解析与两端一致性评估](17-markdown解析与两端一致性评估.md) | 两端 markdown 解析口径、已关闭 / 待办缺口、公式与工具栏方案 | 改材料渲染或 Web 预览 |
| [19 Web 端功能设计](19-Web端功能设计.md) | Web 编辑器的卷型配置、结构化作答 / 评分规格、讲解工作台、检索查重、导入预览、开考模板 / 浏览器草稿 / 复习中心 | 扩展网页编辑器 |
| [20 三端拆分与同步设计](20-三端拆分与同步设计.md) | 数据权威归属、全局 ID、增量同步与冲突、备份上传恢复、分期 | 做多设备同步或服务端能力 |
| [21 Server 端 schema 与 API 契约](21-Server端schema与API契约.md) | 表结构、字段映射、`/v1` 契约、错误码、同步、记录统计 / 导出、导入、AI、MCP、审计限流 | 写服务端 / Web / MCP 的必读 |
| [22 界面设计规范（Android 与 Web）](22-界面设计规范.md) | 两端色彩 / 字号 / 间距 / 组件尺寸令牌、断点、无障碍、动效、检查表 | 改界面或做视觉验收 |
| [23 令牌映射与统一方案](23-令牌映射与统一方案.md) | 两端令牌漂移清单、语义映射、迁移批次、对比度与 token 校验守护 | 统一配色或修色差 |
| [24 共享学习端](24-共享学习端.md) | 三端拆分后的学习链路：Core/Client 复用、端点目录、本机会话、前端共享状态、双入口托管与验证 | 改学习端或复用客户端代码 |
| [25 公式与整卷渲染](25-公式与整卷渲染.md) | RaTeX SVG 公式契约、Server 渲染模块与端点、Typst A4 PDF / 逐页 SVG、Web 运行时与导出、回退与限制 | 改公式渲染或导出试卷 |
| [26 桌面管理端](26-桌面管理端.md) | Avalonia 管理端：看服务状态 / 日志 / 规模，启停子进程，托盘常驻与后台运行、单实例唤醒、设置项 | 想给服务端配一个桌面壳 |
| [27 目录结构调整规划](27-目录结构调整规划.md) | 现状诊断、目标目录、迁移映射与分阶段执行清单 | 整理仓库结构前 |
| [fenbi-ui](fenbi-ui/README.md) | 粉笔原版「练习报告 / 解析页 / 错题解析」逐像素复刻：截图、色板、尺寸表、可交互 HTML | 参考粉笔的版式改界面 |
| [fenbi-ui-web](fenbi-ui-web/README.md) | 粉笔 **Web 端**答题 / 解析界面复刻：官网 CSS 实测色板、答题卡三态、左题右卡 + 材料分屏 | 参考网页版版式 |
| [fenbi-exam-ui-research](fenbi-exam-ui-research.md) | 粉笔 App 导航、组卷、做题、报告界面的外部调研笔记 | 参考类竞品资料，非本项目实现 |

## 历史文档（已下线）

这些功能已从 Android 端移除，或入口已迁到 Server `/web/`；内容仅作追溯，不再随代码更新。

| 文档 | 讲什么 | 状态 |
|---|---|---|
| [03 试卷包](03-试卷包.md) | Android 端 zip 试卷包（试卷.xlsx + images/）的目录结构与解压规则 | 已下线：服务端导入改为 xlsx / docx / csv / tsv / txt，图片在 Web 编辑器上传 |
| [04 答案后补](04-答案后补.md) | Android 端导入答案文件 / 逐题补录并按已有作答重判 | 已下线：答案在 Web 编辑器补，重新发布后 App 重新下载 |
| [09 词库](09-词库.md) | 成语 + 实词导入、分类、拼音与首字母排序 | 已恢复：随背诵 Tab 回到 Android |
| [11 背诵](11-背诵.md) | 「背诵」Tab 的词库 / 政治 / 常识三块 | 已恢复：Android 与 Web 服务端模式均可编辑 |
| [12 局域网编辑器](12-局域网编辑器.md) | 手机里起服务、电脑浏览器加题 | 已下线：编辑迁到 Server `/web/` |
| [13 MCP 接入](13-MCP接入.md) | MCP 工具清单与手机局域网接口 | 已迁移：MCP 网关改由服务端 `POST /mcp` 提供，见 21 §12 |
| [14 材料多题编辑模式](14-材料多题编辑模式.md) | 局域网编辑器里「一片材料 → 多道小题」的成块编辑 | 入口迁移：交互与数据口径仍适用于 `/web/` |
| [15 政治与导图重设计](15-政治与导图重设计.md) | 政治内容合并为标签库、导图式大纲 | 已下线：Android 已移除背诵与导图 |
| [16 导图渲染选型](16-导图渲染选型.md) | Web / Android 导图渲染选型与实测 | 已下线：Android 已移除导图 |
| [18 基础计算练习复刻设计](18-基础计算练习复刻设计.md) | 微信小程序速算题型、判题容差与 Android `ui/calculation` 复刻 | 已落地：安卓设置页入口 + Web 学习端「计算」；口径与实现见 §14 |

## 配套目录

| 目录 | 内容 |
|---|---|
| [app/](../app/) | Android 工程（Kotlin + 原生 View + ViewBinding）：做题 + 记录 + 服务器下载 + 备份 |
| [src/QBank.Server.Core/](../src/QBank.Server.Core/) | 三端共享的 C# 领域层：数据、实体、合同、存储、同步与复习逻辑 |
| [src/QBank.Client/](../src/QBank.Client/) | 非编辑学习端点实现与 `ClientEndpointCatalog` |
| [src/QBank.Rendering/](../src/QBank.Rendering/) | 公式 SVG、内容指纹与 Typst 整卷排版 / 导出 |
| [src/QBank.Server/](../src/QBank.Server/) | 中心服务端（.NET 10 + EF Core + SQLite）：账号、检索、同步、快照、导入、AI 代理、MCP，并托管 `/web/` 与 `/client/` |
| [frontend/](../frontend/) | Web 客户端（Vue 3 + TSX），双入口构建；默认产物在 `frontend/dist/`，发布时写入 `src/QBank.Server/wwwroot/editor/` |
| [src/QBank.Web/](../src/QBank.Web/) | Web 客户端本地服务（.NET 10，本地 SQLite，复用 Server 领域层） |
| [src/QBank.Desktop/](../src/QBank.Desktop/) | Wails.Net 桌面端套壳与构建脚本 |
| [src/QBank.Admin/](../src/QBank.Admin/) | Avalonia 桌面管理端：服务状态 / 日志、启停子进程、托盘常驻 |
| [tests/](../tests/) | 契约测试与 rendering fixtures |
| [tools/qbank-mcp/](../tools/qbank-mcp/) | 旧版局域网接口的 MCP 封装（随局域网编辑器下线，服务端已内置 `/mcp`） |
| [assets/templates/](../assets/templates/) | 可直接导入的空模板：试卷模板（xlsx）+ 答案 / 解析模板 |
| [assets/samples/](../assets/samples/) | 有内容的完整示例（行测 11 题、资料分析试卷包） |
| [assets/shared/](../assets/shared/) | 跨端共享数据：背诵库、拼音表、内置词库 |
| [docs/images/](images/) | 文档配图 |
| [design/discipline-paper-types-design/](design/discipline-paper-types-design/discipline-paper-types-design.html) | 学科卷型、结构化作答、讲解播放器的可交互 HTML 原型与截图（前端设计稿） |
| [design/exam-session-modes-design/](design/exam-session-modes-design/exam-session-modes-design.html) | 真题/模拟/专项卷种筛选、六种开考模式、错题/复习中心与跨端会话的二期交互原型 |

示例与模板由 JSON 数据源生成（重新生成并回读校验）：

```bash
node tools/make_samples.js        # 重新生成示例数据
node assets/templates/make_templates.js  # 重新生成模板并回读校验
```

## 三条常见路径

1. **第一次跑通** → [01 快速开始](01-快速开始.md)：起服务端 → 浏览器 `/web/` 导入并发布 → App 下载题库。
2. **准备自己的试卷** → 下载 [assets/templates/试卷模板.xlsx](../assets/templates/试卷模板.xlsx) 照着填，字段含义查 [02 试卷格式规范](02-试卷格式规范.md)。
3. **材料里有折线图 / 柱状图** → 在 Web 编辑器里直接上传图片、写相对路径说明；图片路径与尺寸写法见 [02 试卷格式规范](02-试卷格式规范.md)。

## 维护约定

- 现行文档只写当前实现；功能下线时，在文档顶部加「已下线」说明，并把条目移到「历史文档」。
- 接口、字段、错误码以 [21](21-Server端schema与API契约.md) 为准；UI 令牌以 [22](22-界面设计规范.md) / [23](23-令牌映射与统一方案.md) 为准。
- 相对链接一律相对 `docs/`，新增文档记得同时更新本索引。
