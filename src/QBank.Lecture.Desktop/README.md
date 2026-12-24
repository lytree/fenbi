# Fenbi 独立桌面讲题（Windows 原生 MVP）

纯 WPF，依赖 QBank.Rendering qtext-v1 解析器，不引入浏览器内核，也不启动独立题库服务。正式 Release 提供 Windows x64 自包含 `qbank-lecture-<版本>-win-x64.zip`，解压后运行 `app/QBank.Lecture.exe`，注册脚本位于 app 目录。

```powershell
dotnet build src/QBank.Lecture.Desktop/QBank.Lecture.Desktop.csproj
dotnet run --project src/QBank.Lecture.Desktop/QBank.Lecture.Desktop.csproj
dotnet run --project tests/QBank.Lecture.Desktop.Tests/QBank.Lecture.Desktop.Tests.csproj
```

程序默认显示中心登录，默认 origin 为 http://127.0.0.1:8787，远程须 HTTPS。手动输入自己的管理账号；不会读取已有 Web/PG 凭据。登录后选择已发布试卷。独立 Windows 用户会话、墨迹按卷题和布局版本保存；白板 1–12 页与 Web 契约共用。中心断网时只尝试恢复已访问过、已有本机待同步稿的页面；题库内容离线下载不属于本期功能。退出前保护正在编辑的草稿，下次打开对应页重试同步。DPAPI 当前用户加密待同步稿，无明文令牌。

协议须用户显式执行如下指令，**不是运行应用自动注册**（不覆盖其他应用关联）：

```powershell
& .\src\QBank.Lecture.Desktop\Install-Protocol.ps1 -Executable '绝对路径\QBank.Lecture.exe' -WhatIf
& .\src\QBank.Lecture.Desktop\Install-Protocol.ps1 -Executable '绝对路径\QBank.Lecture.exe'
& .\src\QBank.Lecture.Desktop\Uninstall-Protocol.ps1 -Executable '绝对路径\QBank.Lecture.exe'
```

网页启动票据 URL 仅含 v、profile 和 ticket；兑换使用桌面独立登录会话，不包含令牌或服务器地址。在中心新接口未部署、票据超时、协议未注册时，仍能手动打开程序/选择试卷，网页讲解继续可用。

当前范围：卷内题页、共用材料、答案解析、Markdown 常用结构与中心图像；公式安全几何子集矢量呈现，其他 SVG 结构未支持时原文标识；原生笔/荧光、橡皮、文字、形状、撤销重做、白板背景、页切换和冲突处理。已支持冻结历史作答快照、逐步讲稿及独立副屏演示；复杂公式全部矢量兼容、完整离线内容、真实混合 DPI 多屏全屏与物理断开、压感硬件验收仍待验证或扩展。不同排版几何不共享题面墨迹，避免错位；试卷白板共用。

测试使用伪造 HTTP Handler 和临时 DPAPI 草稿，不接触正式服务库。安装脚本未自动运行。

## 第二轮课堂工具

底部更多授课工具内可使用聚光灯、激光笔、放大镜、遮幕、课堂计时、题面缩放、题面或白板 PNG，以及笔迹选择、移动、复制、删除、三角形与菱形。临时教学辅助不写批注；计时跨题独立。参见 docs/38-第二轮授课交互对比与验收.md。

## 第三轮可用功能

底部「内容」菜单可切换逐步讲稿或整题、选择讲稿步骤；上一页/下一页逐步切换并跨题。历史作答从记录入口进入，严格使用已提交记录的冻结原文、历史作答及得分，历史白板独立；旧记录不读取当前讲稿，无法验证的题面禁用批注。兼容旧 k/t 选项须同时升级服务至支持 snapshotOnly=true。详见 docs/39-第三轮逐步讲稿与历史快照.md。

## 第四轮区域截图

更多授课工具 → 区域截图 PNG（Ctrl+Shift+S），框选当前可见题面或白板，松开后保存；Esc 取消。仅导出当前内容，不截取桌面其他窗口或辅助浮层。详见 docs/40-第四轮区域截图与板书导出.md。

## 第五轮副屏演示

讲题菜单 → 副屏演示 / 选择显示器，选择独立副屏或窗口预览。F8 黑屏/恢复，结束副屏演示可关闭窗口；题面、白板与笔迹实时镜像，登录、菜单及其他桌面应用不会进入演示画面。详见 docs/41-第五轮多屏授课与副屏演示.md。

## 第八轮课堂黑屏和副屏保护

左下「黑屏」或 F8 暂停展示。单屏时遮住授课窗口，F8 / Esc 或恢复按钮回到原题面；开启副屏后 F8 仅黑屏/恢复观众屏，教师仍可准备下一步。副屏窗口位置、尺寸和显示器变化时结束输出，重新选择后才恢复。参见 docs/48-第八轮讲解黑屏与副屏保护.md。
