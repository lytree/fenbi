# 自定义试卷刷题 App

一个「**服务端编题、客户端做题复盘**」的刷题应用，按三端拆分：

- **Server**：中心服务端，提供题库编辑与预览、检索查重、同步、快照、MCP；
  路由按角色拆为 `/v1/editor/**`（编辑）与 `/v1/client/**`（作答/同步），并保留 `/v1/**` 兼容。
- **Web 客户端**（`frontend` + `src/QBank.Web`）：独立客户端，本地优先（本机 SQLite），
  也可登录中心服务端做同步与备份上传；浏览器打开 `http://127.0.0.1:8787/web/`。
- **Android**：本地 SQLite 优先，可登录服务端下载题库、上传备份；做题、手写标注、成绩报告、讲解回放。
- **桌面端**（`src/QBank.Desktop`）：Wails.Net 套壳，直接加载 Web 客户端并内嵌本地服务。

> 2026-12 起，Android 端已移除 Excel 导入、局域网编辑器、背诵 / 词库 / 速算与讲解编辑。

## 目录

```
app/            Android（Gradle 根仍在仓库根）
src/            .NET 工程：Server / Web / Desktop / Admin / Core / Client / Rendering
frontend/       Vue 3 + TSX 前端源码
tests/          .NET 测试
assets/         示例、模板、跨端共享数据
tools/          工具与数据脚本
docs/           设计与规范
```

迁移说明见 [27 目录结构调整规划](docs/27-目录结构调整规划.md)。

## 功能一览

| 端 | 功能 | 细节 |
|---|---|---|
| Web / Server | 题库 / 组 / 卷 / 题的增删改、整卷配置、结构化作答与评分规格、发布 | [19](docs/19-Web端功能设计.md) · [21](docs/21-Server端schema与API契约.md) |
| Web / Server | 账号登录、增量同步、全局 ID 与冲突处理、图片上传、快照备份 | [20](docs/20-三端拆分与同步设计.md) |
| Web / Server | 做题记录只读回看：记录列表、逐题对错 / 用户答案 / 标准答案 / 解析 / 笔记；检索与查重 | [21](docs/21-Server端schema与API契约.md) |
| MCP 网关 | AI 客户端通过 `POST /mcp` 直连服务端：列题库 / 组 / 卷、读题、加题、改题、体检、批改、讲解脚本 | [21 §12](docs/21-Server端schema与API契约.md) |
| 桌面管理端 | 看服务状态 / 延迟 / 库大小 / 日志、启停服务端子进程、托盘常驻与后台运行 | [26](docs/26-桌面管理端.md) |
| Android | 试卷树按题库组 / 卷 / 大类 / 材料逐层开练；整卷计时、答题卡、中途续做 | [01](docs/01-快速开始.md) |
| Android | 手写标注：手指 / 触控笔直接写，四档遮盖、五色笔迹，钉在题目 / 材料上不跑位 | [05](docs/05-界面与交互.md) |
| Android | 交卷判分与成绩报告：全卷对错、分模块正确率、每题用时、错题解析、讲解回放 | [01](docs/01-快速开始.md) |
| Android | 设置：登录服务器、下载题库、本地备份（备份 / 分享 / 选文件恢复）、云端快照 | [10](docs/10-备份与恢复.md) |

## 快速开始

1. **起服务端**：`dotnet run --project src/QBank.Server`，首次启动会打印管理员账号与口令；
2. **编题**：浏览器打开 `http://127.0.0.1:8787/web/`，点工具条「服务器」登录，导入 Excel 或直接编辑，然后发布；
3. **做题**：Android 打开「设置 → 服务器」登录，点「从服务器下载题库」，回到试卷页开练。

## 构建

需要 JDK 21、Android SDK platform 35：

```bash
./gradlew assembleDebug        # app/build/outputs/apk/debug/app-debug.apk
dotnet build src/QBank.Server/QBank.Server.csproj
```

Web 客户端：

```bash
cd frontend && corepack pnpm install && corepack pnpm build   # 产物 frontend/dist
dotnet run --project src/QBank.Web                             # 本地优先服务，打开 http://127.0.0.1:8787/web/
```

需要让中心服务端继续托管 `/web/` 时，把前端产物复制到 `src/QBank.Server/wwwroot/editor/` 再启动 Server。
桌面端本地构建（Windows）：

```powershell
powershell -ExecutionPolicy Bypass -File src/QBank.Desktop/build.ps1
```

桌面工程是多目标：Windows 用 WebView2，Linux 用 GTK4 + WebKitGTK 6.0，macOS 用 AppKit + WKWebView
（`net10.0-macos` 只能在 macOS 主机编译）。发版时 CI 只产出 `win-x64` 自包含桌面端包，
Linux / macOS 桌面端仅在 `ci.yml` 里做编译校验、不再发布。

桌面管理端（Avalonia，管服务端进程的那个壳）：

```bash
dotnet run --project src/QBank.Admin                    # 起界面
dotnet run --project src/QBank.Admin -- --minimized      # 直接进托盘，后台跑服务端
```

管理端与服务端要一起构建（两个 exe 必须同级，管理端才找得到服务端）：

```powershell
powershell -ExecutionPolicy Bypass -File src/QBank.Admin/build.ps1   # 产物在 out/admin
powershell -ExecutionPolicy Bypass -File src/QBank.Admin/build.ps1 -SelfContained -Runtime win-x64   # 单文件 + 共享运行时
```

环境配置、Release/R8、CI 发版见 [06 构建与测试](docs/06-构建与测试.md)。推送 `v*` tag 发版时，
只发布 **Windows x64** 与 **Android** 两类产物：APK、**自包含服务端包**（`qbank-server-<版本>-win-x64.zip`）、
**自包含桌面端包**（`qbank-desktop-<版本>-win-x64.zip`）以及 **桌面管理端包**（`qbank-admin-<版本>-win-x64.zip`），
解压运行均无需安装 .NET。管理端包里管理端与服务端是同级单文件 exe，共用包根目录的 `host/` + `shared/`
一份 .NET 运行时，启动管理端即自动拉起同级服务端。Linux / macOS 的 Server、桌面端、管理端包不再发布
（`ci.yml` 仍会编译它们，保证跨平台代码不会悄悄编译不过）。

## 文档

全部说明文档按主题拆在 [docs/](docs/README.md)，索引与阅读路径见 [docs/README](docs/README.md)。

## 许可

见 [LICENSE](LICENSE)。
