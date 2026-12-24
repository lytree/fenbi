# Fenbi 讲解交换格式 V1.0（设计草案）

> 仅交换讲解脚本。适用 Web、纯原生 Windows WPF、Android；服务端负责身份映射与校验。本轮只落设计、Schema 与合成验收样例，不接入现网导入/导出、不改数据库。

## 1. 对象和载体

唯一语义模型 `fenbi.lesson.exchange`，`schemaVersion: 1`。一题或一卷的**人工讲稿和播放步骤**可以同格式导出，整卷包只是若干单题讲稿的有序集合，可只包含选中的题；未包含的题不代表删除讲稿。

| 形式 | 扩展名 | 内容 |
|---|---|---|
| 无附件 | `.fblesson.json` | UTF-8、无 BOM 的 lesson JSON；assets 必须为空 |
| 带讲解图片 | `.fblesson` | 标准 ZIP，根目录 lesson.json 和按摘要命名的 assets/ 图片 |
| 题面 | 不随包发送 | 通过 questionGid 及 contentVersion 精确匹配已授权题库中的题面 |

两种载体使用同一个 JSON Schema。没有额外的 XML、PPTX 或 PDF 作为可编辑数据；PDF/PPT 只能作为人类观看导出，不作为此格式的导入源。

**明确不交换：** 完整题库、题目原始答案库和共享材料全文、作答记录/成绩、批注/墨迹、试卷白板、播放位置、书签、设备配置、账号/令牌、历史记录快照、服务器地址或数据库备份。讲稿作者主动撰写的讲解正文及对应原创/有权使用的讲解插图是本格式内容；从题库取到的题干、选项、参考答案与解析不应由默认步骤自动复制成导出正文。

## 2. 清单字段

| 字段 | 要求 | 含义 |
|---|---|---|
| format | 固定 fenbi.lesson.exchange | 与答题包、题库包分离 |
| schemaVersion | 整数 1 | **交换外层版本**，不等同单题脚本 version |
| packageId | UUID | 此次导出标识，仅用于审计和去重候选，不是权限凭证 |
| exportedAt | UTC Epoch 毫秒 | 导出时间，仅展示，不用于覆盖判断 |
| title | 可选 | 人类可读名称 |
| producer | 可选 | client=web/desktop/android/server/other、version，无设备标识 |
| contentFormat | qtext-v1 | 复用现有富文本语法 |
| scope | question / paper | 单题：questionGid；整卷：paperGid |
| lessons | 1–500 | 按导出时顺序，每题最多一个讲稿；单题包恰好一个 |
| assets | 0–256 | 只含讲解文本显式引用的图片；同一 SHA-256 只列一次 |

单题对象：scriptVersion=1、questionGid、contentVersion、steps。题号/本地整数 questionId 不作为交换标识；不得仅凭相同题号、题干相似、相同选项名或标题自动绑定。contentVersion 复用现有 LessonScripts.QuestionFingerprint / Android LessonScripts.contentFingerprint：类型、题干、材料、题目选项 key+text、答案、解析、关键词、response、grading 的既有 SHA-256 结果。注意它不是历史答题快照指纹，也不是讲稿自己的版本。导出优先使用已验证的服务端 currentContentVersion；本地离线计算按既有跨端指纹契约。禁止重新计算另一算法或用 64 个 0 占位创建有效交换包。

## 3. 单题讲稿与步骤

沿用现有 LessonStep 字段及大小限制，步的数组顺序即播放顺序。stepId 是一题内稳定 ID（1–64 字符 A-Z a-z 0-9 _ . -）；移动不改 ID，复制生成新 ID。不同题可复用相同 stepId。默认步骤不应无提示导出为已保存的讲稿；未保存或全部隐藏时允许明确提示后预览/导出草稿，但不擅自发布。

| type | 讲解含义 | 正文读取规则（目标跨端一致） |
|---|---|---|
| STEM | 读题 | text 有内容时显示作者讲解正文；否则引用当前匹配题干 |
| CONDITION | 条件拆解 | text；不自动拼接题库全文 |
| OPTION | 选项讲解 | optionKey 必须在当前匹配题中存在；解析相应选项，附作者 text |
| ANSWER | 答案 | 仅 showAnswer=true 才揭示，text 为空时读取匹配题答案 |
| ANALYSIS | 解析 | text 为作者解析；为空且 showAnswer=true 才引用匹配题的解析 |
| KEY_POINT | 考点 | text；isKeyPoint 供仅重点模式使用 |
| FREE | 自由讲稿 | text；不要求题库回填 |

每步均包含 title、text、optionKey、showAnswer、showMaterial、isKeyPoint、hidden、script。三个字符串允许空串，布尔值必须显式写出。title 为纯文本；text 与 script 使用 qtext-v1 安全富文本，script 为作者讲稿/提词内容。showMaterial 控制引用题库原材料是否渲染，且不复制该材料进入包。showAnswer=false 禁止自动回填答案或解析；ANSWER 步包括该步作者正文在面向观众的渲染中不揭示。ANALYSIS 与自由正文由讲稿作者控制，其手写内容可能包含答案，揭示标记不是考试安全控制或加密机制。script 的全文/仅重点/隐藏为**播放器状态**，不写入交换包；分屏时默认不向观众投射提词器，仍可由教师主动展示已授权内容。hidden 步被保留供编辑，不进入授课播放顺序；不把数组下标作为身份。现有部分播放器对这些规则的差异在后续适配轮处理，本草案不声称当前运行时已完全一致。

说明：旧 Web/WPF/Android 脚本的字段 1:1 拷贝，禁止以格式转换为由丢弃作者文字或隐藏步骤。旧脚本 OPTION 无有效 optionKey、未知类型或题目版本失配时列入导入检查，保留原文件，绝不自动改到新选项。

## 4. 图、公式、表格

复用 qtext-v1；数学公式传原始 LaTeX 文本（例如 `$\\frac{a}{b}$`），各端用当前本地/服务端公式渲染器，不以栅格截图替代可编辑内容。普通表格、列表、加粗等限 qtext-v1 支持范围；不支持的语法显示诊断，不执行 HTML、JS、宏或嵌入 WebView。

讲解自带图片写作 `![讲解示意图](asset:sha256:<64位小写摘要>)`。assets 条目具有 sha256、mime、byteLength、path；path 必须等于 assets/<sha256>.png|jpg|webp。同一内容只存一次；仅允许 PNG、JPEG、WebP，SVG、PDF、视频、音频、可执行文件和任意联网链接均不作为 V1 附件（公式矢量由本地渲染，不导入 SVG 代码）。导出将现有讲稿中的授权图片引用转换为 asset 引用；题库自带图按题目引用加载，不复制到包。导入只解析本地包内已声明且摘要验证通过的文件，经现有媒体上传/引用权限校验后映射为本服务受控媒体引用。**禁止** 把 asset URI 交给浏览器网络请求，禁止自动下载外部 http/file/data URL；未能取得授权媒体则阻止生成完整包并说明缺失。

## 5. 导入、预览及冲突（设计中的流程）

1. 识别格式、版本、容器、UTF-8，拒绝未知主版本、重复 JSON 键、无效数值、超长字段；Schema 检查和语义检查都通过。
2. ZIP 在内存/隔离目录检查目录路径、重复成员、压缩及解压总量、图片魔数/解码尺寸、摘要与字节数；不解压出目标目录，拒绝绝对路径、..、反斜杠、符号链接及未声明文件。拒绝超过 100 MiB 的 ZIP、16 MiB 清单、200 MiB 解压总量，单图 ≤20 MiB、≤2400 万像素。严格 JSON 载体不含二进制或 base64 图。
3. 当前登录账号重新校验每个 questionGid 的可访问性、整卷归属、contentVersion 和 optionKey。不同端的整数 ID 必须由本地映射获得；不能找到题只允许查看独立的讲稿草稿/诊断，不发布到错题。未匹配的题面引用显示“待关联/待核对”；不从当前其他题猜测内容。
4. 生成只读预览：新增、完全相同（跳过）、讲稿已存在（冲突）、题面版本变化、无权限/缺题、无效媒体。逐题显示步骤数和差异，不自动覆盖现有讲稿。允许明确选择保留原稿、作为本地待核稿或替换该题讲稿；不可写入题库/答案库。未包含的讲稿保持原样。
5. 用户确认后只保存有效、匹配的讲稿。现有普通 PUT /v1/lessons/{questionGid} 有 contentVersion 校验但并非原子批量导入、也未提供强制 CAS；实现时需增加专用 dry-run/commit 契约，对每题基于预览 rev 进行 CAS，事务处理媒体及讲稿（或明确逐题失败报告），避免导入期间并发编辑被静默覆盖。重复提交按已验证的内容等价及服务端幂等键判定，packageId 不单独授权覆写。发生 409 或任一变化时重新预览，不以导出时间强行覆盖。

限制：与现有服务端保持 1–100 步/题，标题、正文、讲稿合计 ≤20,000 UTF-16 代码单元（与 C#/Kotlin/JS length 一致），映射后的单题 script JSON ≤100 KiB UTF-8；整包 lessons ≤500。每题至少一条步骤、stepId 唯一、questionGid 唯一；全部 hidden 允许保存为不播放稿，预览显式警示。对于 schema 所不能表达的跨项约束（同一题标识、选项存在、摘要一致、成员与清单一致、授权），必须独立校验。

## 6. 四端适配（不改变现网接口，本轮只设计）

| 实际现有模型 | 与草案的转换 |
|---|---|
| Web frontend/src/features/lesson/lesson.ts | 现有 LessonStep 字段不变；外层新建交换清单，绑定 questionGid，预览/导入后才保存 |
| Android data/model/LessonModels.kt | 导出 local questionId -> 已同步 questionGid；导入时 GID 映射到本机 Long；LessonState/LessonInk 不入包 |
| WPF LecturePlayback.cs | 现有 LessonStep record 可逐字段适配；原生 qtext 渲染；保持独立题面、无 WebView2；不导入批注几何 |
| Server.Core/Domain/LessonScripts.cs | validate fingerprint 和 step 字段仍为权威；接收逐题 scriptVersion -> version、questionGid -> questionId 字符串、contentVersion、steps；exportedAt 不做 updatedAt，更新时间由服务端生成 |

在 V2.X 未来接入相同文档格式时，教师/学生权限仍以 V2 为准；格式本身不赋予学习端编辑/发布权限。

## 7. 本轮交付与建议实施顺序

- lesson-exchange-v1.schema.json：设计草案的 JSON Schema。
- example-single.fblesson.json、example-paper.fblesson.json：两种无图清单（合成题引用）；example-with-image.fblesson：带图可移植样例。
- validation-vectors.json、validate-draft.mjs：仅设计阶段验证样例形状、跨题身份/步骤唯一性、版本与附件引用，不接入生产路径。实际权限、ZIP 安全解包与数据库 CAS 必须在实现时补完。
- 建议先服务端建立统一导出/导入预览 + 事务控制，再接 Web、WPF、Android 的打开/保存与播放验证。确认格式后再实施，杜绝把讲解交换变成整库迁移。


## 8. 设计验收

2026-12-25：使用现有 Ajv 与 qtext-v1 解析器，23 个合成正反例全部通过（单题/整卷/带图、版本、GID、指纹、步骤 ID、选项和媒体安全等）。实际带图 ZIP 的成员清单、CRC、文件大小、SHA-256、PNG 解码已核验。验证器为设计阶段的静态/语义原型，尚未实施生产导入端点、媒体入库、并发事务或三端播放适配。

复验：在仓库根目录执行 `node docs/design/lesson-exchange/validate-draft.mjs`（使用 tools/contracts 现有开发依赖）。
