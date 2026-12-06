# 自定义试卷刷题 App

一个「**服务端编题、手机做题复盘**」的刷题应用：

- **Server / Web**：题库、试卷、题目统一在中心服务端编辑，浏览器打开 `http://<server>:8787/web/` 加题改题；
- **Android**：只保留做题与记录复盘——限时答题、手写标注、成绩报告、错题解析、讲解回放；
- **同步**：手机在「设置 → 服务器」登录后下载最新题库；整库备份既可留在本机（分享 / 选文件恢复），也能上传云端、换机整份恢复。

> 2026-12 起，Android 端已移除 Excel 导入、局域网编辑器、背诵 / 词库 / 速算与讲解编辑。

## 功能一览

| 端 | 功能 | 细节 |
|---|---|---|
| Web / Server | 题库 / 组 / 卷 / 题的增删改、整卷配置、结构化作答与评分规格、发布 | [19](docs/19-Web端功能设计.md) · [21](docs/21-Server端schema与API契约.md) |
| Web / Server | 账号登录、增量同步、全局 ID 与冲突处理、图片上传、快照备份 | [20](docs/20-三端拆分与同步设计.md) |
| Web / Server | 做题记录只读回看：记录列表、逐题对错 / 用户答案 / 标准答案 / 解析 / 笔记；检索与查重 | [21](docs/21-Server端schema与API契约.md) |
| MCP 网关 | AI 客户端通过 `POST /mcp` 直连服务端：列题库 / 组 / 卷、读题、加题、改题、体检、批改、讲解脚本 | [21 §12](docs/21-Server端schema与API契约.md) |
| Android | 试卷树按题库组 / 卷 / 大类 / 材料逐层开练；整卷计时、答题卡、中途续做 | [01](docs/01-快速开始.md) |
| Android | 手写标注：手指 / 触控笔直接写，四档遮盖、五色笔迹，钉在题目 / 材料上不跑位 | [05](docs/05-界面与交互.md) |
| Android | 交卷判分与成绩报告：全卷对错、分模块正确率、每题用时、错题解析、讲解回放 | [01](docs/01-快速开始.md) |
| Android | 设置：登录服务器、下载题库、本地备份（备份 / 分享 / 选文件恢复）、云端快照 | [10](docs/10-备份与恢复.md) |

## 快速开始

1. **起服务端**：`dotnet run --project server`，首次启动会打印管理员账号与口令；
2. **编题**：浏览器打开 `http://127.0.0.1:8787/web/`，点工具条「服务器」登录，导入 Excel 或直接编辑，然后发布；
3. **做题**：Android 打开「设置 → 服务器」登录，点「从服务器下载题库」，回到试卷页开练。

## 构建

需要 JDK 21、Android SDK platform 35：

```bash
./gradlew assembleDebug        # app/build/outputs/apk/debug/app-debug.apk
dotnet build server/QBank.Server.csproj
```

Web 编辑器构建产物直接写入 `server/wwwroot/editor/`：

```bash
cd tools/webeditor && npx vite build
```

环境配置、Release/R8、CI 发版见 [06 构建与测试](docs/06-构建与测试.md)。推送 `v*` tag 发版时，
除 APK 外还会产出 8 个平台（Linux glibc / musl、Windows、macOS，amd64 + arm64）的**自包含服务端包**，
解压后 `./run.sh` 即可运行，无需安装 .NET。

## 文档

全部说明文档按主题拆在 [docs/](docs/README.md)，索引与阅读路径见 [docs/README](docs/README.md)。

## 许可

见 [LICENSE](LICENSE)。
