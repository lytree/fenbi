# Fenbi PPT 放映助手（仅 Windows）

正式控制程序为 C# NativeAOT + Win32 Common Controls 自绘及 layered 原生墨迹，真实 PowerPoint/WPS 由直接 IDispatch 控制；没有 WPF 播放器、Python 或 WebView2。导出题库 PPTX 时单独启动 WPF 离屏渲染 worker（无控制窗口），使用原题面渲染和授权服务器资源，结束后退出。

- 完整包：app/QBank.Lecture.exe 同目录 export/QBank.Lecture.Export.exe，仅导出时启动。
- 轻量包：仅控制、翻页及批注，无 .NET runtime/题库渲染资源；题库课件从 Web 导出。
- 两包相同 qbank-lecture URI 协议和启动票据，需用户显式注册；默认中心 http://127.0.0.1:8787，远端 HTTPS。密码不写磁盘，中心会话经父子匿名管道传递，不进入命令行。
- 新墨迹使用独立版本化 DPAPI 文件，旧 ISF 本机草稿和中心批注不删除、不覆盖、不假定能自动迁移。
- 没有可靠实际放映 HWND 时，降级为 Office 原生画笔与控制窗，不盖住其他应用。隐藏、黑白屏和断开时隐藏独立墨迹。

构建完整及轻量包：

    .\tools\package\build-lecture.ps1 -Version 1.10.7 -OutputDirectory out\lecture

发布 Profile（仅 win-x64）：

    dotnet publish src/QBank.Lecture.Assistant -c Release -r win-x64 -p:PublishProfile=WinX64Native -p:Version=1.10.7
    dotnet publish src/QBank.Lecture.Desktop -c Release -r win-x64 -p:PublishProfile=WinX64Export -p:Version=1.10.7

统一校验实际 ZIP（解压至一个不存在的证据目录）：

    .\tools\package\verify-lecture.ps1 -Version 1.10.7 -PackageDirectory out\lecture -EvidenceDirectory out\lecture-verified -CrossProcess

发布门禁核查完整/轻量包各自校验值、Windows x64 PE 与版本资源、两包的同一常驻 EXE、隔离的导出目录、直接启动 worker 被拒绝、NativeAOT 模型和界面。CI/Release 默认不依赖 Office 或实体窗口设备；本地加 CrossProcess 检查实际透明窗穿透。Windows manifest 使用 asInvoker、Common Controls v6、PerMonitorV2、长路径支持；安装脚本仅登记当前用户协议，不需要管理员权限。未配置商业代码签名证书，不代表产物已签名。

注册或注销：

    .\Install-Protocol.ps1 -Executable (Resolve-Path .\QBank.Lecture.exe)
    .\Uninstall-Protocol.ps1 -Executable (Resolve-Path .\QBank.Lecture.exe)

回归：tests/QBank.Lecture.Desktop.Tests 检查中心认证、历史契约、离屏渲染与导出；实际 WPS 用 --ppt-office-smoke；已发布 NativeAOT 程序 --smoke-native / --smoke-office 在独立合成窗口/文稿上验证，实体设备与独立 Microsoft PowerPoint 不冒充已验收。详见 [Windows PPT 放映助手](../../docs/52-Windows-PPT放映助手与课件导出.md)。
