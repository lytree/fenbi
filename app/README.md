# Android 工程

V1.X · 个人学习版。Kotlin / 原生 View / ViewBinding / SQLite。JDK 21、Android SDK 35；设备最低 API 24。

- `src/main/java/com/lytree/qbank/data/`：模型、仓储、同步、备份、离线和数据契约。
- `engine/`：判题、会话、复习及评分领域逻辑。
- `ui/`：学习中心、目录、专项、答题、报告、解析、设置；`src/main/res/` 与 ViewBinding 保持一致。
- `src/test/` 普通单测，`src/androidTest/` 设备/模拟器验收。

从仓库根目录：

```powershell
.\gradlew.bat :app:testDebugUnitTest :app:assembleDebug :app:assembleDebugAndroidTest
```

数据库 v29，个人记录自动上行与客户端 ID 独立，保留历史题快照。本地学习不依赖中心服务。
实际设备安装、升级与迁移先使用独立测试数据；详见 [代码结构](../docs/07-代码结构.md) 与 [构建测试](../docs/06-构建与测试.md)。
