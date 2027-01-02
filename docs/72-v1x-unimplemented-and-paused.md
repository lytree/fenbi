# Fenbi V1.X 未实现与暂停维护清单

用户 2027-01-02 15:06（UTC+08:00）决定：已实现功能完成交付、未提交的有效代码合并推送并发布，未实现功能全部暂缓，记录独立清单，停止后续迭代。此文档区分未实现、已实现但显式安全前置、待专项验证，以及主动取消；不得把未验或取消写成已实现/已通过。

## 已交付基线和本次范围

- `v1.14.1` 正式 tag 对应 `e9187fdef845c61a8fe63c09cb5efa6c989cf973`，CI #393 10/10、Release #189 9/9，12 个已上传资产、7 个实际内容件的发布 SHA256 与 GitHub 摘要一致，无独立大包下载校验。普通首版/P0/P1 已确认缺口均纳入；原25道合成样题三端均25/25、真实专项及历史保护见69系列。
- V1.X 全量 worktree 检查：所有有效已提交实现均已是该基线祖先；原 QA WIP 仅保留的 `335fd479` 备份及 `4f75cc94` 旧协调树不再重推，旧0.5.13/旧LAN编辑图备份分支不适用现行V1（当前包前缀已修、旧LAN编辑目录已下线），V2.X不动；唯一未跟踪的是原生仪器测试合成样题文件，不是未交付生产功能。不得盲推旧备份、忽略 QA 或未完成实验。
- 本收尾候选仅开放下列已有实现的功能默认值，保留所有端点鉴权、owner/私有数据、已发布内容、回执冻结、权限和历史保护。显式配置覆盖默认（包含 false），不能因升级擅自覆盖正式环境原有关闭配置；不操作正式数据库、真实账号、原始原稿、付费模型或正式安装。真实测试/CI/版本发布另以实际结果记录。

## 仍未实现 / 暂停新增功能

| 模块 | 暂停的内容 | 既有安全边界 |
| --- | --- | --- |
| 题型与专用作答 | 通用复杂公式输入器、英语听力/口语/语音、手写OCR、复杂材料锚点（docs65/66 P2 后续独立设计） | 已实现严格数学文字、LaTeX、数值及私有原稿收件不等于通用公式编辑器或OCR。 |
| 编辑与教师资料 | 独立教师私有历史通道（发布后解除或旧依据片段回看）、教师评分依据同共享离线题库的完整私有协议隔离 | 已有失效引用保护、未发布编辑及冻结复盘；原旧引用不回写共享题库，不推断或重判学生历史。 |
| 申论专项 | 材料找数（明确暂缓），更丰富的摘录来源等新增能力 | 已有材料拆解、提纲、手动复核、摘录复习及合成三端同账号联合；不把已做基础当未完成。 |
| 图推/空间 | 任意复杂凹体、孔洞、受限材质、GLB及完整资源格式 | 已验凸体、正交/非正交凹直柱、安全三视图旋转/复位；异常或未证明几何保守回退线框。 |
| 私有原稿迁移 | >16MiB 的完整跨中心安全流式集成（能力协商、分块授权HTTP、服务器有界归档验证/原子提交、Web/Wails增量流、双中心真实大包闭环）；更复杂计时、managed、rubric历史和受限媒体迁移 | 已有小包显式同账号冻结补原件、签名转移基础及分块加密暂存；保留现有16MiB/页及包上限，不调大上限冒充流式。 |
| 旧历史与草稿 | 缺可信快照的Web/Android旧本地草稿、未证明来源的远端存量逐题事实、无法保真的旧记录导入/回溯并非可自动补全 | 禁止猜测、从当前题库回写、批量补写/重判旧成绩；真实旧记录与原回执永久保持。 |

## 已实现功能默认开放及仍受安全前置约束

- 默认开放候选：Study `EnableContrast`、`EnableControlledRecovery`、`EnablePaceControl`、`EnableStudyExports`、`EnableStudyTransfer`；申论 `EnableEssayLearning`、`EnableEssayConfigurationStorage`、`EnableEssayConfigurationPreview`、`EnableEssayAttemptClock`、`EnableEssaySubmissionPreview`、`EnableEssayCatalogPreview`、`EnableEssayStudyPreview`、`EnableEssayGradingPreview`、`EnableEssayRecitationPreview`；`Training:EnablePrivateAnswerPages`、`EnableMathTimedReceipt`、`EnablePrivateAnswerPackages`、`EnableVisualScenePreview`、`EnableVisualSceneStorage`、`EnableVisualMeshSceneStorage`、`EnableVisualSceneReview`、`EnableVisualMeshSceneReview`。Android申论3资源+普通私有混卷练习资源默认true，仍要求中心能力、当前owner、已发布、合规题型与权威快照，不降级旧回执。
- `Study:EnableCalcReplay` 原默认开放保持；`Study:EnableDailyPlan` 是用户此前主动下线，保持关闭，不重新恢复今日计划入口。用户于2027-01-02 15:35 单独明确确认开放普通个人学习记录导入导出，`Study:EnableStudyTransfer` 缺键默认true，仍要求用户主动选择、已有登录/owner、预检与大小/结构限制，显式false可回退；不自动迁移任何真实资料，不开放跨中心私有签名交换。
- `Training:EnableEssayStudyAiDispatch`、`EnableVisualModelCandidates` 不默认开启：需要独立显式目标、模型、调用授权及安全校验；不自动配置/调用真实付费服务。现有人工训练/复核与模型结果隔离保持。
- `Training:EnablePrivateAnswerTransfers`、`EnablePrivateRecordTransfers`、`EnablePrivateMixedRecordTransfers`、`EnablePrivateAndroidAuthoritativeRecordTransfers` 保持默认关，原生私有混卷/纯主观跨中心转移资源保持false。已实现签名转移仅在明确源/目标信任锚、账号匹配、短时票据、冻结证据及显式导入下可按原契约配置。与已开放同账号、已有冻结承诺的个人原稿ZIP不是同一功能；不得自动配信任锚、导出导入真实原稿或重放签名包。

## 已有实现但真实专项验收仍有边界（非缺功能）

- 实体相机和实体图库、旧客户端真实安装升级及离线上送草稿联验、弱网/跨端完整回退；有隔离测试的场景不重复算作未完成。
- 申论同账号严格60秒三端组合、超过30卡真实分页和更多人工摘录来源；普通联合实际已通过。真实付费AI/正式用户和历史未测试，保留明确授权。
- 更广泛真实历史迁移、复杂数学和图形场景仍按既有安全降级边界，不把可能性视作已支持。
- 109严格逐像素与余下逐页截图已按用户2027-01-02 14:39取消，不再追做；原严格0/109、0/218和22视图/44槽真实诊断如实保留，原CSV SHA256 `BC379CCD23F8E7698FABD0BF64EDF5318898BDAEBA8B41C34D66B4A751FA864F` 不改。

依照用户暂停决定，以上均仅保留记录，当前不新增实施或自动开启后续专项。恢复维护须由用户另行提出。
