# Fenbi PPT 放映助手（仅 Windows）

从 v1.10.8 开始，正式发布仅含 QBank.Lecture.Assistant（NativeAOT + Win32），Web 统一负责题面 PPTX 生成。此目录保留旧离屏渲染的历史测试代码、共享启动协议/加密/窗口契约及安装脚本，不再进入助手发布包，也不由新助手启动。

## 使用与发布

- 从 Web 下载 PPTX，使用 PowerPoint/WPS 打开并开始放映。助手驻留托盘，只附加已运行的前台放映，不接收课件或账号。底部单行图标默认无底色，按下/选中时显示半透明圆角背景，完整图标区域可点击，空隙透传至放映或批注层。
- 从唯一 qbank-lecture-tools-{version}-win-x64.zip 解压后运行 app/QBank.Lecture.exe，网页协议需按包内 README 显式注册。
- tools/package/build-lecture.ps1 生成轻量包，verify-lecture.ps1 检查 SHA256、实际解压、原生 x64 PE、版本及原生烟雾测试。
- 旧渲染回归仍可使用 tests/QBank.Lecture.Desktop.Tests，不表示旧 worker 仍发布。

详见 [Web 统一 PPTX 与轻量放映助手](../../docs/54-Web统一PPTX与轻量放映助手.md)。

通知区域及单行工具栏：[Windows PPT 助手托盘与设置](../../docs/55-Windows-PPT助手托盘与设置.md)。
