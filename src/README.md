# .NET 工程导航

V1.X · 个人学习版。当前完整模块与依赖边界见 [代码结构](../docs/07-代码结构.md)。

- Core：共享领域 / EF Core / 契约、评分、同步；Client：学习端点；Rendering：独立排版与公式渲染。
- Server：中心服务宿主、编辑及支持路由；Web：本地宿主；Desktop：桌面外壳；Admin：本机服务管理；CLI：导入备份恢复工具。
- Lecture.Assistant：Windows NativeAOT PPT 控制与 Win32 独立墨迹；Lecture.Desktop：仅按需启动的离屏 PPTX 导出 worker。详见 [53](../docs/53-Windows轻量PPT放映助手架构.md)。
- 根部使用 `QBank.slnx` 和 `Directory.Build.props`；禁止在不同宿主复制共用领域逻辑。构建见 [06](../docs/06-构建与测试.md)。
