# 申论三端真实联合验收（隔离 QA）

Windows/Edge、Wails/WebView2、MuMu1 原生 Android 共用一个 Wails 内嵌 SQLite 中心和唯一合成账号/记录。本工具拒绝真实库路径，只允许新的 %TEMP%\FenbiEssayThreeQA-*\data，不使用正式 8787，不调用模型，不把 HTTP 模拟写入算作第三端。

## 准备

从仓库根目录运行。先独立构建当前桌面候选（包含 web-dist），放在 %TEMP% 下包含 QA- 的专用目录。启动 MuMu1（仅编号 1），确认 ADB 127.0.0.1:16416 已稳定上线，没有 bankqa 包、没有 reverse；不要触碰 MuMu0。可通过 FENBI_QA_ADB 设置 adb.exe 路径，默认 E:/android-sdk/platform-tools/adb.exe。

```powershell
$qa = Join-Path $env:TEMP ("FenbiEssayThreeQA-" + [Guid]::NewGuid())
New-Item -ItemType Directory $qa | Out-Null
dotnet run --project tools/qa/essay-three-platform-host/EssayThreePlatformHost.csproj -- (Join-Path $qa 'data')
.\gradlew.bat -I tools/qa/essay-three-platform-host/bankqa.gradle assembleDebug assembleDebugAndroidTest
Copy-Item app/build/outputs/apk/debug/app-debug.apk (Join-Path $qa 'bankqa.apk')
Copy-Item app/build/outputs/apk/androidTest/debug/app-debug-androidTest.apk (Join-Path $qa 'bankqa-test.apk')
Add-Type -AssemblyName System.Drawing
$png = Join-Path $qa 'synthetic-page.png'
$bmp = [System.Drawing.Bitmap]::new(320,180)
$g = [System.Drawing.Graphics]::FromImage($bmp)
$g.Clear([System.Drawing.Color]::White)
$g.DrawRectangle([System.Drawing.Pens]::Purple,20,20,280,140)
$bmp.Save($png,[System.Drawing.Imaging.ImageFormat]::Png)
$g.Dispose(); $bmp.Dispose()
# $desktop = 独立候选 QBank.Desktop.exe 的完整路径
node tools/qa/essay-three-platform.mjs $qa $desktop $png core
node tools/qa/essay-three-platform.mjs $qa $desktop $png study
```

core 完成后应输出 THREE_CORE_PASS；study 完成后输出 THREE_STUDY_PASS。运行器只在隔离库写入合成结果，保存实际截图、instrumentation 日志、evidence.json、study-evidence.json。core 未成功时不要在同一库重跑；保留原始失败证据并生成新库。study-resume 严格用于原生 v2 笔记、两卡及 again 已经收件的断点；study-finish 用于 Wails v3 笔记已经收件但两次 known 尚未开始的断点。禁止无核验反复执行。程序退出会清理本轮专用 bankqa 和 reverse，关闭独立 Wails/Edge；MuMu1 由操作者恢复原尺寸并关机。最后恢复默认 applicationId 构建：.\gradlew.bat assembleDebug assembleDebugAndroidTest testDebugUnitTest。

该验收不包含实际 PostgreSQL 三端联合、严格60秒三端联合、多来源超过30卡分页或真实 AI 调用。


## 加测严格60秒三端同账号

使用另一份全新 FenbiEssayThreeQA-* 合成目录、同样的二题 seed（DurationMin=1）、独立 desktop candidate、bankqa APK/AndroidTest 和合成 PNG；MuMu1 启动后运行：

    node tools/qa/essay-three-strict.mjs $qa $desktop $png core

只有 THREE_STRICT_PASS 才算通过。Android UI 发起严格模拟，实际 Edge/Wails 按顺序保存文字，Android 读回并明确上传第一题原稿，第二题停留在本机待发，中心实际60秒自动冻结；迟到 PUT/DELETE 必须409、同样的原图三端实际读取，未收到的第二页不计。输出 strict-evidence.json、实际 Edge/Android 图及 Android 日志。隐藏 Wails CDP截图会阻塞，故只把实际 DOM解码和只读行为计为通过，不输出伪截图；CDP命令设时限。与 core/study 使用独立合成库，不复用先前记录。实际 PostgreSQL三端及 >30卡分页仍待验。


## 加测超过30卡及多人工评语来源

使用另一份全新 FenbiEssayThreeQA-* 合成目录、同一二题 seed、独立 Wails candidate、当前 bankqa APK/AndroidTest 和 MuMu1。无需原稿 PNG。

    node tools/qa/essay-three-paged.mjs $qa $desktop

仅 THREE_PAGED_PASS 为通过。真实 Edge/Wails UI 发起两份单题练习并人工确认合成成绩、同一评语更新v2→v3；实际 Edge/Wails/Android 创建3张人工评语摘录，原来源旧卡不变、精确重放去重、过期来源新建409。30张连续冻结材料摘录通过隔离 API 规模种子生成，非真实 UI 创建；真实 Edge、Wails、Android 分页逐项核对，原生在次页已记住/首页再练一次，已记住次日、再练一次仍即时到期，最终32张30+2。输出 paged-evidence.json、实际 Edge/Android 截图和原生日志。严格拒绝复用已有运行目录，不改正式库。


严格脚本进一步强化：分别真实暂停 Edge 与 Wails 下一条只读 drafts GET，明确保存拿到服务器回执再释放该轮询（不修改中心时钟）。strict-evidence.json 中 explicitSaveWhilePollPaused 包含两个端；只有全链路 THREE_STRICT_PASS 才为成功。原生未完成的失败运行保留证据、不复用隔离库。
