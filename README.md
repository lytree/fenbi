# QBank · V1.X · 个人学习版

个人题库编辑、Android 与 Web/桌面学习、同账号记录同步和备份迁移；不包含教师、班级、学生账号业务。

当前 V1.X 收尾版本 **[v1.15.0（正式下载）](https://github.com/lytree/fenbi/releases/tag/v1.15.0)**；2027-01-02 已停止后续迭代与持续监听。功能验收、部署边界、未实施清单及历史证据统一见 [维护交接](docs/00-v1x-handoff.md)；恢复开发须另行确认。

[快速开始](docs/01-快速开始.md) · [示例试卷](assets/samples/行测基础示例.xlsx) · [试卷模板](assets/templates/试卷模板.xlsx) · [文档索引](docs/README.md) · [更新记录](CHANGELOG.md)

## 先选运行方式

| 我想做什么 | 启动哪个程序 | 从哪里开始 |
|---|---|---|
| 在电脑上本地练习 | QBank.Web 或 QBank.Desktop | 浏览器打开 `/client/`，或直接打开桌面学习端 |
| 编题并分发给手机 | QBank.Server | 在 `/web/` 发布试卷，手机登录后下载 |
| 管理服务进程、查看日志 | QBank.Admin | [桌面管理端](docs/26-桌面管理端.md) |
| 批量导入或接入 AI 工具 | QBank.Cli 或服务端 MCP | [导入命令](src/QBank.Cli/Program.cs) · [API 与 MCP](docs/21-Server端schema与API契约.md) |

本机和中心服务各自保存数据。准备给手机下载的试卷，请直接在中心服务的编辑器里导入并发布。两个程序可以使用相同的页面路径，切换程序时请核对终端里的监听地址。

## 从源码启动

准备 [.NET 10 SDK](global.json)、Node.js 22 和 Corepack。进入 `frontend/` 后，Corepack 会按 [package.json](frontend/package.json) 选择 pnpm 版本。以下 PowerShell 命令都从仓库根目录执行。首次运行先安装前端依赖。

```powershell
Push-Location frontend
corepack pnpm install --frozen-lockfile
Pop-Location
```

### 在本机练习

```powershell
Push-Location frontend
corepack pnpm build
Pop-Location
dotnet run --project src/QBank.Web -- --urls http://127.0.0.1:8787
```

1. 在 [编辑器](http://127.0.0.1:8787/web/) 导入 [行测基础示例](assets/samples/行测基础示例.xlsx)，核对题数、选项和答案后保存。
2. 打开 [学习端](http://127.0.0.1:8787/client/)，找到刚导入的试卷，完成一次作答并交卷。
3. 在「记录」中打开成绩报告，确认能看到本次作答。

本机数据库默认为应用内容根目录下的 `data/web-client.sqlite`，媒体文件默认放在数据库旁的 `media/`。迁移时请同时保留两者。自定义路径见 [WebClientApp.cs](src/QBank.Web/WebClientApp.cs)。

### 发布题库给 Android

先停止占用 8787 端口的本机服务，或换用其他端口并同步修改访问地址。下面的命令监听所有网卡，仅适合可信局域网。中心服务默认使用 SQLite，也支持 [PostgreSQL 和全量备份恢复](docs/server-backup.md)。

```powershell
Push-Location frontend
corepack pnpm exec vite build --outDir ../src/QBank.Server/wwwroot/editor
Pop-Location
dotnet run --project src/QBank.Server -- --urls http://0.0.0.0:8787
```

首次创建管理员时，请保存自动生成的密码，终端只显示一次。打开 [编辑器](http://127.0.0.1:8787/web/) 登录，按 [快速开始](docs/01-快速开始.md) 发布示例卷并在手机上下载。

### 页面打不开时

| 现象 | 检查方法 |
|---|---|
| 电脑也连不上 | 对照终端中的监听地址，访问 [健康检查](http://127.0.0.1:8787/healthz)。如果启动报端口占用，先解决端口冲突。 |
| 健康检查有响应，页面却返回 404 | 本机服务检查 `frontend/dist/`，中心服务检查 `src/QBank.Server/wwwroot/editor/`。确认有 `index.html`、`client.html` 和 `assets/`。若启动时目录不存在，构建后重启服务。 |
| 学习端能打开却没有样式 | 两个入口都从 `/web/assets/` 加载资源。检查部署时是否复制了整个构建目录，以及代理是否转发了 `/web/`。 |
| 手机连不上 | 用手机浏览器访问电脑的局域网地址加 `/healthz`，例如 `http://192.168.1.10:8787/healthz`。手机上的 `127.0.0.1` 指向手机自身。 |

## Android 构建与测试

使用 JDK 21 和 Android SDK 35，设备最低支持 Android 7.0（API 24）。

```powershell
.\gradlew.bat assembleDebug testDebugUnitTest
adb install -r app/build/outputs/apk/debug/app-debug.apk
```

## 桌面端构建

### Windows 桌面学习端

```powershell
powershell -ExecutionPolicy Bypass -File src/QBank.Desktop/build.ps1
```

桌面工程是多目标：Windows 用 WebView2，Linux 用 GTK4 + WebKitGTK 6.0，macOS 用 AppKit + WKWebView
（`net10.0-macos` 只能在 macOS 主机编译）。发版时 CI 只产出 `win-x64` 自包含桌面端包，
Linux x64 仅在 CI 验证，不产出正式 Release 包；macOS 保留工程目标，但当前 CI matrix 已暂停 macOS runner，不宣称真实编译或安装通过。

### 桌面管理端（Avalonia）

```bash
dotnet run --project src/QBank.Admin                    # 起界面
dotnet run --project src/QBank.Admin -- --minimized      # 直接进托盘，后台跑服务端
```

使用打包脚本将管理端与服务端放在同一目录，方便管理端自动找到服务端。

```powershell
powershell -ExecutionPolicy Bypass -File src/QBank.Admin/build.ps1   # 产物在 out/admin
powershell -ExecutionPolicy Bypass -File src/QBank.Admin/build.ps1 -SelfContained -Runtime win-x64   # 单文件 + 共享运行时
```

构建环境、发布包与 CI 流程见 [构建与测试](docs/06-构建与测试.md)。

## 开发与使用文档

- [分支维护](docs/34-分支与模块维护.md) · [代码结构](docs/07-代码结构.md) · [前端开发](frontend/README.md) · [共享学习端](docs/24-共享学习端.md)
- [试卷格式](docs/02-试卷格式规范.md) · [备份与恢复](docs/10-备份与恢复.md) · [背诵](docs/11-背诵.md) · [基础计算](docs/18-基础计算练习复刻设计.md)
- [全部文档与设计记录](docs/README.md)
- Windows PPT 放映助手：[当前使用指南 · Web 下载 / Office 独立放映 / 本场批注](docs/57-Windows独立放映批注会话.md)（仅 Windows x64 轻量包）。

## 许可

见 [LICENSE](LICENSE)。
