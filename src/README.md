# .NET 工程导航

V2.X · 教学版。当前完整模块与依赖边界见 [代码结构](../docs/07-代码结构.md)。

- Core：共享领域 / EF Core / 契约、评分、同步；Client：学习端点；Rendering：独立排版与公式渲染。
- Server：中心服务宿主、编辑及支持路由、Teaching 教学管理路由；Web：本地宿主；Desktop：桌面外壳；Admin：本机服务管理；CLI：导入备份恢复工具。
- 根部使用 `QBank.slnx` 和 `Directory.Build.props`；禁止在不同宿主复制共用领域逻辑。构建见 [06](../docs/06-构建与测试.md)。
