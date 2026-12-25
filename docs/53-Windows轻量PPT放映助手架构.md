# 53 · Windows 轻量 PPT 放映助手正式架构

## 职责和进程边界

| 组件 | 工程 / 发布位置 | 职责 |
|---|---|---|
| 常驻助手 | src/QBank.Lecture.Assistant / app/QBank.Lecture.exe | Win-x64 C# NativeAOT、Win32 Common Controls + GDI 自绘；原生 IDispatch Office/WPS 控制、中心登录、卷题定位、双侧工具、缩略图、计时 |
| 独立墨迹 | NativeCanvas、InkModel | Win32 owned layered popup + GDI+ ARGB；浏览模式 WS_EX_TRANSPARENT，写入模式 alpha=1 的透明底捕获输入；按实际放映 client bounds 和宽高比定位 |
| 按需导出 | src/QBank.Lecture.Desktop / app/export/QBank.Lecture.Export.exe | 单次无窗 STA worker，沿用 qtext 图文表格/公式离屏渲染和标准 PPTX 输出；运行结束退出 |
| Web | frontend/features/annotation | 独立浏览器 PPTX 导出与原讲解标注仍可用 |

控制程序不引用 AwAUI、WPF、WebView2 或 Python；完整包内的 CLR/WPF 仅在 app/export 子目录，常驻不加载。轻量包没有渲染 worker，仍可打开自己的 PPTX 或从 Web 下载 PPTX 后放映。无可靠真实放映 HWND 时使用 Office 原生画笔、普通控制窗，不猜测其他应用或放映窗口。对已运行文稿严格匹配 COM 所选路径、已知放映类和窗口 PID/标题，无法唯一确认时降级。真实 Office 放映不由 Fenbi 自行播放。

Win32 独立层按课件版本 SHA256、幻灯片 SlideID 与板页隔离，支持红蓝紫笔、荧光、橡皮、撤销/重做、聚光/激光/遮幕、框选实际幻灯片导出图放大、十二页白板、截图叠加。捕获鼠标和 WM_POINTER；保存压力采样、普通实色笔按压力绘制。物理压感需继续实机验证。黑/白屏、切页、其他窗口置前、目标结束或最小化时隐藏适当的辅助层。原生墨迹文件使用当前用户 DPAPI 与带版本头的二进制，原子替换、最近八个可保存页缓存；读取异常保留原文件，失败稿留内存并提示。旧 ISF 及中心历史标注不迁移、不删除。

启动协议 qbank-lecture 保持；校验 profile 与 origin，HTTP 只允许回环。登录密码不写盘，票据依现有服务端一次性兑换机制。导出父子进程以匿名标准输入管道传递受限 JSON 长度帧，不在命令行、URL或日志携带访问令牌；worker 再向服务端核验已发布卷题权限，答案解析仍为显式教师版。取消通过同一管道通知，正常退出清理进程自建临时资源。

## 第一轮 AwAUI 基线验证（Windows，2026-12-25）

- 0 警告、0 错误：正式 NativeAOT 与离屏 worker 构建。实际完整/轻量包生成，SHA256 校验文件。
- 完整扩展回归 95 项：含实际 WPS COM、隔离 Kestrel + SQLite、独立 NativeAOT 登录/一次性票据/已发布卷列表、NativeAOT → 受限子进程 → 实际 PPTX 图像媒体，历史冻结数据接口保持兼容。
- 最终轻量包模型 6 项通过；跨两个独立进程的原生窗口测试 16 项通过，实际 WindowFromPoint 在浏览时命中下方窗口、写入时命中墨迹层；模拟发送至独立自有窗口的鼠标消息确实生成独立笔迹，切页及黑屏隐身、PNG 文件验证。
- 独立 NativeAOT 实际 WPS 6 项通过（真实窗播放、翻页、指定课件连接、黑屏、恢复、截图）。此命令执行会话中 WPS COM 运行但没有可见放映 HWND，故这个真实 WPS 测试不宣称全屏独立覆盖已经验证；跨进程覆盖用合成原生窗口实测。真实 Microsoft PowerPoint、物理触控压感、混合 DPI、多屏投影仍需现场验收。
- 实际主窗口截图为既有雾白绛紫色系。正式数据与已安装服务/注册协议未修改。

| 指标 | 旧 WPF PPT 助手对照 | AwAUI 轻量基线 |
|---|---:|---:|
| 自包含解压体积 | 236.06 MiB | 13.11 MiB |
| 轻量 ZIP | — | 6.54 MiB |
| 空闲私有内存中位数 | 96.68 MiB | 29.73 MiB |
| 空闲工作集中位数 | 130.96 MiB | 51.07 MiB |

双方均为三次实际可见 HWND 启动、稳定后各三次采样。AwAUI 基线私有内存减少约 69.2%，工作集约 61.0%。新轻量包不含题库导出资源，完整包解压 249.15 MiB、ZIP 118.96 MiB；完整包只在导出时加载 worker，空闲九次采样为零 CLR/WPF、零导出进程。全屏批注时内存会随分辨率与墨迹内容变化，不将空闲数字当作运行峰值。

## 纯 Win32 控制界面

NativeWindow 使用 Win32 消息循环、标准 BUTTON/EDIT/STATIC 控件、GDI 自绘选中态、GDI+ 实际 PNG 缩略图、DPI 缩放和滚动；State<T> 不依赖 UI 框架，更新复用现有 HWND，不重建输入框。浮动控制为真实放映目标的 owned window，透明批注层、IDispatch、DPAPI 墨迹和独立导出协议不变。旧 AwAUI 实验代码移除，历史性能记录保留。控制程序无第三方 NuGet 控件框架。

### 第二轮纯 Win32 实测（同一 Windows 设备，2026-12-25）

| 指标 | AwAUI 正式基线 | C# NativeAOT + Win32 |
|---|---:|---:|
| 单 EXE / 解压驻留组件 | 13.11 MiB | 5.92 MiB |
| 轻量 ZIP | 6.54 MiB | 3.01 MiB |
| 空闲私有内存中位数 | 29.73 MiB | 5.22 MiB |
| 空闲工作集中位数 | 51.07 MiB | 16.82 MiB |

三次可见原生 HWND、每次稳定 5 秒后三次采样；九次无 CLR、WPF 或额外导出进程。完整包仍包含独立离屏导出 worker，ZIP 115.42 MiB。原生窗口界面测试 9 项、模型 6 项、跨进程独立透明层 16 项、实际 WPS NativeAOT 6 项、独立服务和桌面扩展回归 95 项全部通过。截图核验 150% DPI 的主窗、登录、缩略图和浮动按钮。实际 WPS COM 正常，但当前会话仍返回放映 HWND=0，真实全屏覆盖、物理触控、混合 DPI 与真正 Microsoft PowerPoint 待现场测试。正式服务、题库及已安装协议保持原样。

## 发布和兼容

构建：tools/package/build-lecture.ps1，同版本生成 qbank-lecture-版本-win-x64.zip 完整包与 qbank-lecture-tools-版本-win-x64.zip 轻量包。两包启动程序名称一致；用户仍显式注册协议。完整包在有授权中心和 Office/WPS 的环境下支持导出；无 Office/WPS 可使用 Web 的标准 PPTX 下载。先检查真实演示设备的 HWND 定位、触控、混合 DPI 和全屏穿透，再做正式替换。前轮独立 WPF 播放器和 WPF PPT 浮动控制源码已删除。

### 正式发布配置

- 助手 WinX64Native.pubxml：Windows x64、NativeAOT/self-contained、优化体积、无 PDB；嵌入应用图标、文件/产品版本及 asInvoker、PerMonitorV2、Common Controls v6 manifest。
- 导出 WinX64Export.pubxml：独立 Windows x64 自包含，不做 NativeAOT、裁剪或单文件合并，保留 WPF 离屏与完整渲染工具、字体。
- build-lecture.ps1 统一引用 Profile，版本号一次传入，生成完整和轻量 ZIP + 标准 LF SHA256 sidecar。verify-lecture.ps1 解包后检验真正的 x64 PE、版本、内容与运行行为；test-lecture-native.ps1 统一原生测试证据、超时及失败判定。
- Release 上传前须通过实际 ZIP 验收；汇总 job 下载后对两份 ZIP 再校验 SHA256，文件缺失、错误版本或额外产物均阻止发布。CI 同一发布 Profile 和原生验证脚本。不自动注册本机协议或安装线上版本；未配置代码签名证书。
- 手动发布和 tag push 统一先验证 vX.Y.Z 标签，再解析唯一 commit；全部 Release job 检出同一 commit，产物标识与最终发布前远端标签二次校验一致。候选版本 1.10.7 已本地通过两个 ZIP 的实际解压、31 项原生测试（含跨进程）、95 项完整桌面扩展回归；模拟最终汇总 SHA256 验证及故意损坏副本的拒绝测试均通过。GitHub 工作流仅作静态结构与本地入口验证，尚未远端运行。