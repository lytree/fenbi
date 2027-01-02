# 00 V1.X v1.15.0 维护交接

本文只描述已交付版本、当前使用入口、已验证功能范围及停止维护后的边界。原编号文档、设计与历史验收记录保持原状；遇到历史计划和现行能力描述不一致，以当前版本源代码、[72 收尾清单](72-v1x-unimplemented-and-paused.md) 和本页为准。

## 版本与维护状态

- 产品范围：V1.X，个人题库编辑与自学；Android、浏览器 Web、桌面学习，既有同账号学习记录同步、备份与迁移。不包含 V2.X 教师、班级、学生的角色业务。
- 收尾版本 v1.15.0，源提交 23ba4d6df75567a7fcfefc610eb6967e913d1fe7；annotated tag 8748ee6c9cb583f82c6fc4d107baee281f238d29 指向该提交。远端 V1.X 与标签已确认；[CI #394](https://github.com/lytree/fenbi/actions/runs/53278558520) 实际10/10成功。
- [Release #190](https://github.com/lytree/fenbi/actions/runs/53279455122) 实际9/9成功，正式 [v1.15.0 下载页](https://github.com/lytree/fenbi/releases/tag/v1.15.0) 于 2027-01-02 17:51:15（UTC+08:00）发布，Release ID507461078，非草稿、非预发布，12项资产均已上传。
- 本地已收敛至原项目工作目录的 V1.X；V2.X、原始 QA 备份与证据 ref 保留，未覆盖。用户2027-01-02明确要求暂停项目后续迭代与持续监听；不自动推进未实现功能、不定期检查、不自行建立下一版本。只有用户明确恢复维护后才启动新工作。

## 正式发布资产核验

Release #190 最后一项发布作业实际生成的 SHA256 与 GitHub 已上传资产 digest 逐个一致，7/7；7份实物、4个单包 SHA256 文件及 SHA256SUMS.txt 共12个附件。此处核对发布流程实际摘要与 GitHub 元数据，未另行下载全部大型二进制，不冒称本机独立文件复验。

| 实物文件 | SHA256 |
| --- | --- |
| mapping-1.15.0.txt | 6e29f0b3a126ba5e71142655f46459dc2d5f5dd4ce7e93d59dadbb2a7b0b31c6 |
| qbank-1.15.0.apk | 20b2b983731c3dc9152301325926c98b1025bc4ed4c64c3eb474f1b44d565db8 |
| qbank-admin-1.15.0-win-x64.zip | 8e3a8a4b9ccc371a703bea549910cf296fcc90ff884e1dadc0641429fa0aeb78 |
| qbank-desktop-1.15.0-win-x64.zip | 11a8658a22ebf28dc1cb11404b0d58d6929e8a79de8cd2831a9e4c893607b9f4 |
| qbank-lecture-tools-1.15.0-win-x64.zip | a952374432a7efe55e6a50cfbe7669302b39c5b8ad601f9f13e1e5c9152fea5b |
| qbank-server-1.15.0-win-x64.zip | c44028b23c6ef0227ad575f7b7f71770c8af71e7de7f6a703a00ef9ae1c371da |
| qbank-server-1.15.0.zip | 1e25d571f3956720943cc027b32b7ca1d3057556d02fecc5ecaf4cbf2815a0e3 |

四个 Windows 平台 ZIP 各有同名 .sha256；总清单 SHA256SUMS.txt 的 GitHub 资产摘要为 41691b5d20e2927b5f10b7e2f647fced1b1b3c188458b61422695b619de2745d。用户下载后应依该清单自行验证本地文件，尚不代表正式设备已安装或正式数据库已升级。

## 当前运行方式和环境

| 场景 | 现行入口 | 说明 |
| --- | --- | --- |
| 首次使用、导入及手机下载 | [快速开始](01-快速开始.md)、[试卷格式](02-试卷格式规范.md) | 中心 QBank.Server /web/ 导入并发布，Android 下载后练习；健康检查 /healthz。 |
| 本机学习 | [项目启动说明](../README.md)、QBank.Web /client/、QBank.Desktop | 本机存储与中心服务独立，不混用数据文件；同时运行时使用不同端口。 |
| 服务管理 | [桌面管理端](26-桌面管理端.md)、[日志](37-结构化日志与管理端.md) | Avalonia；Windows 包有管理端与服务端，并非同一个本机学习应用。 |
| 命令行、接口、MCP | [代码结构](07-代码结构.md)、[接口契约](21-Server端schema与API契约.md)、[MCP](13-MCP接入.md) | 按原身份认证、owner、发布状态和能力门操作。 |
| 备份、恢复、个人记录迁移 | [Android 备份](10-备份与恢复.md)、[中心服务备份](server-backup.md)、[评分快照/同步](30-评分与同步.md) | 先备份再迁移，自选实际目标；不要自动迁移正式账号数据、重算历史成绩。 |
| Windows PPT 独立放映助手 | [当前使用说明](57-Windows独立放映批注会话.md) | Windows NativeAOT + Win32，Office/WPS 放映与本场批注；不等于所有实体 Office 环境均已验证。 |

- Android：JDK21、Gradle8.11.1、AGP8.7.3、Kotlin2.0.21、compile/target SDK35、minSDK24、数据库 schema34；源码版默认 versionCode184。Release 使用工作流运行序号覆盖 versionCode，勿把本地 APK 的默认代码当作正式发布 APK 的代码。
- Web：Node22、仓库 packageManager 固定 pnpm12.23.0；构建输出 frontend/dist，中心静态目录为 src/QBank.Server/wwwroot/editor。工程布局见 [07](07-代码结构.md)。
- 服务与桌面：.NET10（global.json）；SQLite 默认，中心支持 PostgreSQL。本机和中心可以使用相同页面路径，但监听地址、数据库和媒体目录分别确认。Windows x64 自包含 Release 包，Linux x64 当前仅 CI 校验；macOS 工程目标保留，实际 CI runner 暂停。详细环境和构建见 [06](06-构建与测试.md)。
- 正式部署前先离线保全数据库与媒体、检查旧库兼容和签名、校验 Release 文件与 SHA256；不要覆盖唯一旧备份、只因签名/版本差异卸载应用、或将隔离测试的 127.0.0.1 合成服务当成正式 8787。安装、上线、数据库恢复并非本次文档整理动作。

## 已实现功能开放边界

v1.15.0 在两个标准宿主采用低优先级的缺键默认值，以下22个配置键默认 true，部署的显式 false 仍优先；并非去掉认证或权限。

| 领域 | 现行默认开放（缺键） |
| --- | --- |
| Study（5） | EnableContrast、EnableControlledRecovery、EnablePaceControl、EnableStudyExports、EnableStudyTransfer |
| Training 申论（9） | EnableEssayLearning、EnableEssayConfigurationStorage、EnableEssayConfigurationPreview、EnableEssayAttemptClock、EnableEssaySubmissionPreview、EnableEssayCatalogPreview、EnableEssayStudyPreview、EnableEssayGradingPreview、EnableEssayRecitationPreview |
| Training 个人原稿与数学（3） | EnablePrivateAnswerPages、EnablePrivateAnswerPackages、EnableMathTimedReceipt |
| Training 空间场景（5） | EnableVisualScenePreview、EnableVisualSceneStorage、EnableVisualMeshSceneStorage、EnableVisualSceneReview、EnableVisualMeshSceneReview |

Android 侧已开启四个独立资源：essay_native_learning_enabled、essay_native_private_pages_enabled、essay_native_study_tools_enabled、private_mixed_practice_native_enabled；仍依赖真实中心能力、已发布快照、当前 owner 及题型约束。同账号个人记录导入导出是用户明确主动操作，受既有预检、owner、大小与结构限制；同账号已有冻结承诺的原稿 ZIP 不等于跨中心私有签名迁移。

**仍明确关闭/不自动开启**：今日计划（历史已下线）、实际付费 AI dispatch、视觉模型候选、跨中心私有原稿/记录签名转移及其客户端门。CalcReplay 保留原现行开放。内部能力、授权签名、真实历史冻结、教师隐私和付费模型不因默认值开放就绕过。独立未实现、仅实现未真实联验与暂停的详细列表见 [72](72-v1x-unimplemented-and-paused.md)。

## 实际验收、历史与尚未验证

- 已有基础回归、25个合成样题 Android / Edge / Wails 实际联验及专项记录见 [69](69-非行测25题真实联合实施记录.md)、[专项索引](README.md)、[编辑端工作台](70-编辑端工作台阶段1实施验收.md)。
- 收尾开放候选：实际受影响 SQLite76/76、独立 PostgreSQL22/22；普通个人迁移追加 SQLite4/4、PostgreSQL1/1；Android118/118、受影响 Web127/127、TypeScript/Vite、Worker启动4/4、Server/Web 真实默认及回退四组4/4。早先 QA 环境错误与准确根因、关停、授权边界保留在 [72](72-v1x-unimplemented-and-paused.md)。CI #394的10项均已完成成功；不重复计作额外设备验收。
- 109 严格逐像素验收已于2027-01-02 14:39 应用户要求取消，原严格0/109（0/218槽）与22视图/44槽实际诊断保留，不宣称严格通过。[原始 CSV](64-fenbi-109-evidence.csv) 仍是同一 Git blob，不改变旧证据；原LF版本另行本机归档。
- 原工作区19项合入/9项被覆盖或留原件，见 [71](71-QA工作区合并核对.md)。不要重引旧快照或以清理分支为理由消除安全边界。
- 不宣称已完成真实生产数据迁移、真实付费AI、全体旧版本设备升级、实体相机/图库、弱网完整联验、全部申论组合强边界及完整跨中心原稿安全流式闭环。更细未实现和暂停条目在 [72](72-v1x-unimplemented-and-paused.md)。

历史文件保留稳定编号及原证据含义。文档整理不触发新发布，不修改 v1.15.0 tag 或现行源码，不执行后续持续监听。
