# 测试目录

- `QBank.Server.ContractTests/` .NET HTTP、语义及数据库迁移测试。仓库根目录：`dotnet test tests/QBank.Server.ContractTests/QBank.Server.ContractTests.csproj`。
- `rendering/` 公式及整卷渲染样例。
- Android 测试在 `app/src/test` / `app/src/androidTest`；Web 测试在 `frontend/src/__tests__` 与功能模块内 *.spec.ts(x)；共享契约在 `tools/contracts`。
- `TeachingMergeTests.cs` 检查两班角色隔离、成绩回流与明确共享权限；Android `TeachingIsolationTest.kt` 覆盖 v21/v29 升级及账号分离。

详见 [06 构建与测试](../docs/06-构建与测试.md)。
