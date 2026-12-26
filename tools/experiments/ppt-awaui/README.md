# AwAUI 历史实验记录

原型源码已移除；正式 C# NativeAOT Win32 助手不再依赖 AwAUI。下表保留实验数据，不代表当前版本。

## Windows 11 本机实测（2026-12-25）

| 指标 | WPF 当前 PPT 助手 | AwAUI NativeAOT 原型 |
| --- | ---: | ---: |
| 自包含发布解压体积 | 236.06 MiB / 549 文件 | 9.08 MiB / 单 EXE |
| 空闲私有内存中位数 | 96.68 MiB | 28.57 MiB |
| 空闲工作集内存中位数 | 130.96 MiB | 48.28 MiB |

双方各启动三次，确认真实 HWND 可见且不抢焦点，稳定 5 秒后每次采样三次。AwAUI 私有内存减少约 70.4%，工作集减少约 63.1%。最初隐藏启动的 AwAUI 样本因与 WPF 窗口可见状态不同已排除。WPF 包含既有离屏题面渲染和导出资源；原型不含该资源、完整白板、历史墨迹或完整浮动工具，不能视为等功能正式版的精确节省率。包含透明窗口探针的后续单文件 9.14 MiB。

真实 WPS COM 测试通过：用 NativeAOT 单文件、直接 IDispatch，在合成 6 页文稿实际放映，跳第 2 页、精确匹配已运行放映、原生画笔、黑屏及恢复。没有使用 dynamic COM 或反射式 RCW。实际 Microsoft PowerPoint 尚未验证。

透明窗实际 GPU（Direct3D 11）后端创建了 HWND，对外声明支持 TransparentBackground；但是 Win32 后端 InputRegion 能力为 false，设置空输入区或整窗时实际 WM_NCHITTEST 均返回 HTCLIENT=1。透明窗口捕获没有验证出可用的透明独立笔迹画面。不能把这个原型直接用于真实授课批注覆盖。
