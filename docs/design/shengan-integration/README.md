# 晟安申论功能融合设计（shengan-integration）

> **性质**：设计文档，**只设计、不修改代码**。把 [晟安申论全功能调研](../../shenganedu/README.md) 的能力融合进当前 QBank 三端架构，给出需求与开发设计。
> **日期**：2026-12-22
> **输入**：`docs/shenganedu/README.md`（晟安逆向调研）+ 当前项目实现（`docs/07/19/20/21/24`、`docs/design/fenbi-official/`、`frontend/src`、`app/.../qbank`、`src/QBank.*`）。
> **配套**：[需求文档](需求文档.md)（FR 编号 / 用户故事 / 验收 / 取舍）· [开发设计文档](开发设计文档.md)（架构 / 数据模型 / 接口契约 / 三端落点 / 分期 / 风险）。

---

## 0. 一句话结论

晟安是一个「申论 AI 逐点批改 + 素材精读 + 弱项定向」的备考闭环产品；当前 QBank 已具备**题库 / 会话 / 判分 / AI 建议 / 复习阶梯 / 同步备份 / 讲解 / 背诵 / 公式渲染 / MCP** 的完整骨架。融合的本质是：**在现有三端架构上补齐「每日留存层、批改报告深化层、写作训练层、素材精读层、复盘诊断层、智能伙伴层」，并把晟安的「会员额度体系」适配为自托管场景下的「AI 预算与用量治理」**。不引入支付、不强制登录、不破坏「AI 建议 ≠ 最终分」「端上判分」「离线优先」三条红线。

## 1. 当前项目可复用能力（融合地基）

| 现有能力 | 位置 | 晟安对应功能的复用方式 |
|---|---|---|
| 题库树 library→set→paper→question；profile（含 SHENLUN）；sourceKind/examYear/examRegion | `Server.Core/Data/Entities`、`questions` | 专项组卷 / 文章写作题库 / 导入真题直接复用，不另建题库 |
| 7 种开考预设 + 4 种会话模式（exam/practice/recite/review） | `frontend/src/session.ts`、Android `SessionPolicy` | 智能对练 4 方式映射为预设扩展；整卷批改复用 `paper_exam` |
| 结构化作答 / 评分规格 ResponseSpec / GradingSpec（rubric） | `spec.ts`、`DisciplineModels.kt` | 采分点批改 / 要点提取 / 字数上限 / 量表直接复用 |
| 客观判分 Judge + 主观 ResponseJudging + 人工评分 GradingActivity | `engine/` | 小题逐点核对的「最终分」仍走人工确认；AI 只产建议 |
| AI 建议（advisoryOnly，永不等于最终分） | `data/ai/AiGradingModels.kt`、`/v1/ai/grade`、`frontend/src/ai.ts` | 扩展为 AI action 家族（深度批改 / 追问 / 精读 / 诊断 / 伙伴…），统一建议层 |
| AI 批量批改 AiBatchGrader | `engine/AiBatchGrader.kt` | 整卷多题并行批改建议直接复用 |
| 复习事件追加式 + 固定阶梯 [1,2,4,7,15,30] + 五视图 | `review.ts`、`ReviewProjection.cs`、`review-vectors.json` | 错题重做 / 素材复习共用事件投影与阶梯；错因分类为新增维度 |
| 记录统计 / 导出 JSON·CSV / 回收站墓碑 | `/v1/records/stats`、`RecordExport` | 成长档案 / 成绩趋势 / 练习记录聚合复用；新增 MD·Anki·PDF 导出 |
| 讲解脚本 + 播放器 + 私有批注（lesson_inks 已同步） | `lesson*`、`AnnotationWorkbench.tsx` | 材料标注 / 参考批注对照复用批注模型与同步通道 |
| 背诵工作集（words/politics/common）+ 导图 + 填空卡 | `recite*`、`MindMap*` | 知识积累 / 素材复习借鉴工作集与卡片交互，但独立成模块 |
| 公式 RaTeX + Typst 整卷 A4 PDF / 逐页 SVG | `QBank.Rendering` | 跟练卷 PDF / 精装试卷集 / 报告导出复用渲染管线 |
| 同步 gid/baseRev/changes/幂等 push + 离线队列 + 备份快照 | `SyncEngine.kt`、`offline-sync.ts`、`/v1/sync/*` | 全部新实体按同一套 gid/rev/changes 接入，不另造同步 |
| 检索 / 查重 / 导入解析预览 / 完整性体检 | `/v1/search`、`/v1/dedupe`、`/v1/imports` | 文章写作筛选 / 导入真题 AI 整理复用导入与检索 |
| 账号 + 设备 + visibility(private/shared) + 审计限流 | `Accounts.cs`、`RateLimits.cs` | 额度按账号；共享素材库 / 学员展示用 shared 可见性；社区默认关闭 |
| 只读分享 FullView + 一次性 token | `fullview.ts`、`FullView.tsx` | 批改分享公开页 / 进度分享复用只读分享通道 |
| MCP 网关 /v1/mcp | `McpEndpoints.cs` | 新增 AI / 素材 / 文章工具按需暴露，私有状态不暴露 |

## 2. 晟安功能 → 当前项目映射总表

图例：✅ 已有可直接复用 · 🔧 已有需扩展 · 🆕 全新模块 · ⚠️ 需适配/取舍 · 🚫 不做（说明原因）

| 晟安模块 | 融合结论 | 落点 | 优先级 |
|---|---|---|---|
| 今日概览 Dashboard | 🆕 数据卡聚合现有 stats/review + 每日一题 + 倒计时 | Web `today` 视图 / Android `TodayFragment` | P0 |
| 每日一题 + 打卡 + 成就集章 | 🆕 daily_picks/checkins/achievements；首评免费=预算免扣 | Server DailyPickService + 两端 | P0 |
| 目标倒计时 / 目标落地计划 | 🆕 exam_goals 偏好 + 首页卡 | 设置 + 今日概览 | P0 |
| 智能对练 4 方式 | 🔧 手动选题=custom_scope；智能选题/AI出题/要点提取=新预设 | session.ts 扩展 + AI action | P0/P1 |
| 专项组卷列表 | ✅ 复用题库浏览 + 检索筛选 | 现有 library/paper | P0 |
| 作答工作台（格子纸/草稿/分屏/字号） | 🔧 分屏/字号/手写已有；格子纸/卷面预览/草稿纸新增 | ExamActivity / exam.ts | P0 |
| 拍照识图 OCR | ⚠️🆕 可选；与粉笔复刻 Q16「无相机」冲突，仅本模块开放 | Server OCR 代理或端上 ML Kit | P1 |
| 批改报告（扣分明细/溯源/逐点对照/雷达） | 🔧 AiSuggestion v2 扩展 deductions/evidence/patterns | AI 报告层 + 报告页 | P0 |
| 深度批改（逐句精改/缝合卷/满分范文） | 🆕 AI deep_grade action | AI 家族 + 报告页 | P0 |
| 追问对练 / 自由提问 | 🆕 AI follow_up/free_question（多轮） | AI 家族 + 报告页 | P0 |
| 作答对比 / 复盘总结 / 分享海报 | 🔧 对比=compare_performance；复盘=reflections；分享=FullView | 报告页 + 新实体 | P0/P2 |
| 整卷批改 | ⚠️🔧 重开粉笔 Q17，仅 SHENLUN/综应；复用 AiBatchGrader | paper_exam + 批量建议 | P1 |
| 文章写作 5 步训练 | 🆕 essay 工作台 + 结构骨架库 + 范文解析 | Web essay 视图 / Android EssayWorkbench | P1 |
| 错题重做 / 卡片管理 / 间隔复习 | ✅🔧 复习中心已有；补 6 错因 + MD/Anki 导出 + 重做深度分析 | review 扩展 | P0 |
| 复盘中心（记录/弱项/计划/成长） | 🔧🆕 记录已有；弱项诊断/学习计划/成长档案新增 | growth/plan/weakness | P0/P1 |
| 语言顽疾扫描 / 学情报告 / 顽固毛病档案 | 🆕 AI weakness_language/study_report + patterns 聚合 | AI 家族 + 成长档案 | P1 |
| 每日文章精读（导入/导读/标注/对照/手把手） | 🆕 articles 模块 + annotations + analyses | Web articles / Android ArticleReader | P1 |
| 公共素材库 | 🆕 material_items（shared 资产 + 用户补充） | Web materials / Android | P1 |
| 知识积累（每周素材/素材复习/文件树笔记） | 🆕 knowledge_nodes + material_cards + weekly_digest | Web notes / Android | P1 |
| 答案与范文（机构答案 + 学员展示） | ⚠️🆕 机构答案=questions.answer；学员展示=showcase（社区，默认关） | showcase 模块 | P2 |
| 智能伙伴（三性格/对话/长期记忆） | 🆕 companion 模块 + AI chat/stream + memory | Web companion / Android | P1 |
| 会员 / 额度 / 兑换码 / 支付 | ⚠️🚫 支付不做；额度→AI 预算治理；兑换码→管理员预算授予码 | BudgetService | P0 |
| 会员资料库 VIP | ⚠️🆕 改为「共享资料下载」，按预算 tier 或管理员开关 | shared 资产 + 签名 URL | P2 |
| 导入真题（粘贴→AI整理→我的套卷） | 🔧 复用 imports + AI paper_parse | 导入预览 + AI | P1 |
| 消息 / 反馈 / 帮助 / 法务 | 🆕 notifications/feedbacks + FAQ 静态 | 系统页 | P2 |
| 设置（外观/AI/数据/学习练习） | 🔧 已有外观/AI/备份；补主题/阅读背景/阈值/考期/自动深度 | 设置扩展 | P0 |
| 摸鱼模式（伪装 Word） | 🆕🚫可选 桌面/Web 伪装 overlay | fish_mode 偏好 | P2 |
| 祝福墙 / 点赞评论 / 集章金色辉光 | ⚠️🆕 社区温度模块，默认关，需多账号 | blessing/showcase | P2 |
| 云同步批注/手写/伙伴记忆 | 🔧 lesson_inks 已同步；扩展材料批注/伙伴记忆按 tier | 同步实体扩展 | P1 |

## 3. 关键设计决策（必须先读）

| 编号 | 决策 | 理由 / 约束 |
|---|---|---|
| D1 | **不引入支付与真实会员**。晟安三档额度适配为「AI 预算与用量治理」：账号级月度预算 + 功能权重 + 单日上限 + 失败退还 + 每日一题首评免扣；管理员配置额度，兑换码改为管理员生成的「预算授予码」。保留 `memberTier` 字段以便未来扩展，默认 free。 | 项目自托管/开源/局域网定位（doc 20 非目标：无题库市场/排行榜/社交），无商业化诉求；借额度纪律控 AI 成本 |
| D2 | **AI 建议 ≠ 最终分**红线不变。晟安「AI 直接给分」适配为：AI 产结构化报告（建议层），用户「采纳建议」填入 selfEarned 草稿，仍经人工确认写入；提供「自动深度批改」开关但只产建议不自动确认。 | `AiGradingModels.kt` advisoryOnly、doc 21「selfEarned 只能端上人工确认」 |
| D3 | **端上判分 / 离线优先**不变。客观题判分仍在端；AI 类功能需联网，未配置/断网按 Q20 默认方案「仅保存作答 + 参考答案 + 提示」，不阻断。 | doc 20「不把判分搬服务端」、doc 19 非目标 |
| D4 | **不强制登录**。今日/计划/成长/素材/笔记本地优先；登录后经现有同步通道跨端。未登录功能与现状一致。 | doc 20 非目标 |
| D5 | **社区模块默认关闭**（学员展示/点赞评论/祝福墙/消息）。需多账号 + shared 可见性，作为显式范围扩展，管理员开关启用；单用户自托管不受影响。 | doc 20「不做社交」；融合需显式决策而非默认引入 |
| D6 | **重开粉笔复刻 Q17（整卷）仅限 SHENLUN/综应 AI 批改模块**；Q2（行测模考）仍关闭；Q16（相机）仅 OCR 可选模块开放；Q19（分享）作为 P2 可选重开。其余 Q 决策不变。 | 避免与现有复刻稿冲突；逐条标注覆盖范围 |
| D7 | **视觉以项目令牌为基**（doc 22/23 粉笔蓝），晟安暖米纸感作为可选「纸感阅读主题」变体，不替换全局；格子纸/火漆/集章作为可选仪式感元素用于报告/分享。 | 保持两端令牌统一，避免色差漂移 |
| D8 | **新实体一律接入现有同步**（gid/rev/changes/幂等 push），不另造同步；私有状态（伙伴头像/草稿字体/摸鱼偏好）本地不上行。 | doc 20/21 同步契约 |
| D9 | **文章版权合规**：导入文章仅个人学习副本，附来源声明；链接抓取由服务端做并保留出处；不公开分发原文。 | 晟安调研 §4.6 来源声明 |
| D10 | **单一 schema 源**：新 AI 报告/预算/每日/写作/文章/素材枚举与校验进 `tools/contracts`，Web/MCP/Android 同源对齐。 | doc 19 §3.7 校验同源 |

## 4. 分期总览（详见开发设计文档 §8）

| 期 | 主题 | 范围 |
|---|---|---|
| S1 | 留存与治理地基 | AI 预算框架 + 今日概览 + 每日一题/打卡/成就 + 考期倒计时 + 设置扩展 |
| S2 | 批改深化 | AiSuggestion v2（扣分溯源/逐点对照/形式体检/失分模式）+ 深度批改 + 追问/自由提问 + 复盘总结 + 错题 6 因/MD·Anki 导出/重做分析 |
| S3 | 复盘诊断 | 弱项诊断 + 学习计划 + 成长档案（趋势/题型战力/顽固毛病/复盘墙）+ 学情报告 + 语言扫描 |
| S4 | 写作与整卷 | 文章写作 5 步 + 结构骨架库 + 范文解析 + 整卷批改（重开 Q17）+ 格子纸/OCR + 导入真题 AI 整理 |
| S5 | 素材精读 | 每日文章（导入/导读/标注/对照/手把手）+ 公共素材库 + 知识积累（笔记/素材复习/每周素材）+ 智能伙伴 |
| S6 | 社区与仪式（可选） | 答案与范文展示/点赞评论/消息 + 祝福墙 + 分享海报/公开页 + 精装 PDF + 共享资料库 + 摸鱼模式 + 主题皮肤 |

## 5. 文档导航

- [需求文档](需求文档.md)：范围取舍、FR-01～FR-40 功能需求、用户故事、验收标准、非功能与合规。
- [开发设计文档](开发设计文档.md)：三端架构落点、数据模型与同步实体、`/v1/ai/*` 与新端点契约、AI 报告 v2 schema、预算治理、UI 规格、分期验收、风险与契约测试。
- 上游调研：[晟安申论全功能调研](../../shenganedu/README.md)（含 29 张截图与接口/文案证据）。
- 现有架构：[07 代码结构](../../07-代码结构.md) · [19 Web 端功能设计](../../19-Web端功能设计.md) · [20 三端拆分与同步](../../20-三端拆分与同步设计.md) · [21 Server schema 与 API 契约](../../21-Server端schema与API契约.md) · [24 共享学习端](../../24-共享学习端.md)。
- 复刻基线：[粉笔官方功能复刻文档](../fenbi-official/功能复刻文档.md)（Q1–Q20 取舍，本融合按 D6 局部覆盖）。