# QBank 自定义试卷

用浏览器导入、编辑和发布试卷，在电脑或 Android 手机上答题、查看成绩和复盘错题。单机使用时，Web 客户端把数据保存在本机 SQLite。多设备使用时，由中心服务端管理题库、账号、同步和备份。

[快速开始](docs/01-快速开始.md) · [示例试卷](assets/samples/行测基础示例.xlsx) · [空白模板](assets/templates/试卷模板.xlsx) · [文档索引](docs/README.md) · [更新记录](CHANGELOG.md)

## 选择运行方式

| 我想做什么 | 启动哪个程序 | 从哪里开始 |
|---|---|---|
| 在电脑上本地练习 | QBank.Web 或 QBank.Desktop | 浏览器打开 `/client/`，或直接打开桌面学习端 |
| 编题并分发给手机 | QBank.Server | 在 `/web/` 发布试卷，手机登录后下载 |
| 管理服务进程、查看日志 | QBank.Admin | [桌面管理端](docs/26-桌面管理端.md) |
| 批量导入或接入 AI 工具 | QBank.Cli 或服务端 MCP | [导入命令](src/QBank.Cli/Program.cs) · [API 与 MCP](docs/21-Server端schema与API契约.md) |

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
dotnet run --project src/QBank.Web
```

打开 [编辑器](http://127.0.0.1:8787/web/) 准备试卷，再进入 [学习端](http://127.0.0.1:8787/client/) 作答。两个入口共用 `frontend/dist/` 下的资源。

### 发布题库给 Android

中心服务端默认使用 SQLite，也支持 [PostgreSQL 配置与全量备份恢复](docs/server-backup.md)。

在可信局域网内启动中心服务端。下面的命令会监听所有网卡的 8787 端口。如果本机已在运行 QBank.Web，先按 Ctrl+C 停止它，或为中心服务端另选端口。

```powershell
Push-Location frontend
corepack pnpm exec vite build --outDir ../src/QBank.Server/wwwroot/editor
Pop-Location
dotnet run --project src/QBank.Server -- --urls http://0.0.0.0:8787
```

1. 在电脑上打开 [编辑器](http://127.0.0.1:8787/web/)。首次创建管理员时查看终端输出，自动生成的密码只显示一次。
2. 导入 [行测基础示例.xlsx](assets/samples/行测基础示例.xlsx)，检查预览后发布。
3. 手机连接同一局域网，在「设置 → 服务器」填写电脑的局域网地址（例如 `http://192.168.1.10:8787`），登录并选择「从服务器下载题库」。回到「试卷」页开练。

如果页面返回 404，检查对应构建目录下是否同时有 `index.html` 和 `client.html`，再重启对应服务。两个服务使用不同的静态目录，默认构建只更新本机 Web 客户端。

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
Linux / macOS 桌面端仅在 `ci.yml` 里做编译校验、不再发布。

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

- [代码结构](docs/07-代码结构.md) · [前端开发](frontend/README.md) · [共享学习端](docs/24-共享学习端.md)
- [试卷格式](docs/02-试卷格式规范.md) · [备份与恢复](docs/10-备份与恢复.md) · [背诵](docs/11-背诵.md) · [基础计算](docs/18-基础计算练习复刻设计.md)
- [全部文档与设计记录](docs/README.md)

## 许可

见 [LICENSE](LICENSE)。
