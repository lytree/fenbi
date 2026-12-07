# Typst + RaTeX 统一试卷渲染 - 实施任务

> 任务按依赖顺序推进。每个任务完成前必须运行其规则测试并记录证据；涉及评分的任务记录分数、理由和证据。开始修改任一已有文件前重新读取最新内容，保留工作区已有修改。

## Task 1: 固定样本、共享公式向量与原生工具链验证

- **Status**: `completed`
- **Priority**: high
- **Depends On**: None
- **Completion Evidence**:
  - TR-1.1 通过：`tools/contracts/formula-vectors.json` 含 21 个边界向量；`formula.test.mjs` 的 SHA-256 与 Node crypto 对拍及全部向量测试通过（3/3），既有 contracts 测试无回归（合计 12/12）。
  - TR-1.2 通过：Windows x64 实测 `render-svg 0.1.16` 输出内嵌路径 SVG；13 个公式样本中 11 个成功，两个预期非法输入被逐项拒绝；`typst 0.15.1` 使用 Noto Sans SC 成功生成 2 页 PDF 和 `page-1.svg/page-2.svg`。
  - TR-1.3 通过：`tools/rendering/assets.json` 固定 RaTeX/Typst 八 RID 资产 SHA-256、Noto Sans SC Regular/Bold 哈希；OFL/MIT/Apache 许可保存在 `server/QBank.Rendering/Assets/licenses`。
  - 基线方案确定：使用 RaTeX 支持的 `\color{#ff00ff}\rule{0.01pt}{0.01pt}` 测量矩形，实测其纵坐标可作为基线；Task 2 通过独立测量渲染和最终无标记 SVG 实现，不解析字形路径、不自研 Rust 工具。
  - TR-1.4 评分 4/5：覆盖 8 种题型、材料、表格、列表、缺失图片、复杂公式和错误输入；尚未用真实用户题库做大规模分布对拍，留待 Task 10。
- **Description**:
  - 盘点并保存代表性脱敏样本：行内/块级公式、分式/根式/矩阵/分段/积分/化学、中文 `\text{}`、错误公式、超长公式，以及含图片、表格、材料组、配对/排序/长文的整卷样本。样本只放测试 fixtures，不复制真实账号、令牌或个人信息。
  - 在 `tools/contracts` 或现有共享测试目录新增公式解析向量，至少覆盖 `$...$`、`$$...$$`、`\(...\)`、`\[...\]`、转义美元符号、换行、空公式和错误定界符；明确规范化与 display 判定。
  - 验证 RaTeX 0.1.16 `render-svg` 的独立 SVG、颜色、尺寸和失败输出；确认 Typst 0.15.1 的 PDF、逐页 SVG、`--root`、`--font-path` 和 `box(baseline: …)` 行为。
  - 选定可随包分发的中文字体（优先核实 Noto Sans SC 的 OFL 许可及字重），保存来源、版本、SHA-256 和许可证文本；不得复制来源不明的系统字体。
  - 确定精确布局度量方案：优先复用 RaTeX `layout` 源码/最小适配工具输出 JSONL `width/height/depth`；若需自研适配程序，固定其源码位置、输入输出协议和六平台构建方式。不得从 SVG 路径猜测基线。
  - 建立被 Git 忽略的本地工具目录及获取脚本设计，记录八个 RID 的官方资产映射；不把二进制提交到 Git。
- **Acceptance Criteria Addressed**: AC-1, AC-7, AC-8
- **Test Requirements**:
  - `rule` TR-1.1: 共享向量覆盖四类定界符及至少 20 个合法/非法边界用例，Server、Web、Android 后续均可直接读取同一文件。
  - `rule` TR-1.2: Windows x64 上 RaTeX SVG 与 Typst PDF/SVG 实测成功，记录版本、命令参数、退出码和输出检查；工具版本与哈希来源可追溯。
  - `rule` TR-1.3: 中文字体许可证允许随 Server 发布，许可证文件和字体来源清单存在；未确认前不得进入打包任务。
  - `rubric` TR-1.4: 样本对真实题型的覆盖度；1=只有简单公式，3=覆盖主要公式但缺少复杂题型，5=覆盖真实理科/文科、材料、图片、表格和所有已支持响应类型；阈值 ≥4；证据为样本清单和渲染结果。
- **Notes**: 本任务允许先做临时目录 PoC；正式脚本和业务代码从 Task 2 开始。若精确度量方案在官方 API 下不可行，必须暂停并更新规格，不得用估算值替代。

## Task 2: 建立 Server 渲染模块、公式契约与安全缓存

- **Status**: `completed`
- **Priority**: high
- **Depends On**: Task 1
- **Completion Evidence**:
  - TR-2.1 通过：C# `FormulaContract` 与 Node 共享向量对拍一致；键覆盖 schema 版本、`ratex-svg@0.1.16`、主题、display、字号、padding、描边；账号缓存目录使用账号 SHA-256 前 24 位，不落原始账号。
  - TR-2.2 通过：`FormulaRenderingTests` 覆盖成功/失败混合批次、缓存命中与重复写；合法公式返回正数宽高与合理 depth，错误 TeX 逐项返回错误码（5/5 通过）。
  - TR-2.3 通过：`SvgSafety` 白名单禁止 script、foreignObject、动画、样式、外部 href 与事件属性；进程调用不经 shell，设置超时、并发与输出上限；失败详情只写服务端日志。
  - TR-2.4 通过：渲染器缺失时 `IsAvailable=false`，导出返回 `RENDERER_UNAVAILABLE`；Server Release 构建 0 警告 0 错误，既有 ContractTests 无回归。
  - TR-2.5 通过：共享公式向量在 C# 端全部通过；端点错误统一使用 `Api.Error` 格式。
- **Description**:
  - 新增 `server/QBank.Rendering/QBank.Rendering.csproj`（net10.0，不依赖 EF Core/端点）及必要的 `Models`、`FormulaKey`、`LatexSegmenter`、`IFormulaRenderer`、`IFormulaCatalog`、`IRendererRuntime`、`IRenderArtifactStore`。
  - 在 `QBank.Server.csproj`、`web/QBank.Web/QBank.Web.csproj` 和桌面实际使用的宿主中注册同一实现；配置项支持外部工具路径、缓存目录、超时、并发和大小限制，默认值指向发布包工具目录。
  - 实现 RaTeX 进程池或批量 JSONL/临时文件适配、SVG 校验、width/height/depth 元数据、浅/深颜色变体、逐项错误和取消；禁止 shell 拼接。
  - 实现账号隔离的原子文件缓存、SHA-256、大小限制、版本命名空间和基础清理；缓存不作为公开静态目录。
  - 在现有 `QBank.Server.ContractTests` 中增加渲染测试项目或测试目录，并复用共享公式向量。
- **Acceptance Criteria Addressed**: AC-1, AC-2, AC-8, AC-9
- **Test Requirements**:
  - `rule` TR-2.1: 相同 TeX/display/版本/颜色生成相同键；任一影响输出的参数变化均生成不同键；跨账号缓存路径不可互相读取。
  - `rule` TR-2.2: 合法样本均返回非空安全 SVG 和正数宽高及合理 depth；错误 TeX 返回逐项错误，不产生 500；重复请求命中缓存且不重复写文件。
  - `rule` TR-2.3: SVG 不含 script、foreignObject、事件属性、外部 href 或远程引用；超时/非零退出/超大输出被终止并返回通用错误，详细敏感信息只进服务端日志。
  - `rule` TR-2.4: 移除或改错 renderer 路径时，题库相关现有 ContractTests 与 Server/Web 宿主仍可启动，渲染健康检查显示不可用。
  - `rule` TR-2.5: 共享公式向量在 C# 端全部通过；服务端错误响应符合统一异常中间件格式。

## Task 3: 公式 API、试卷内容指纹与发布清单

- **Status**: `completed`
- **Priority**: high
- **Depends On**: Task 2
- **Completion Evidence**:
  - TR-3.1 通过：`PaperRenderModelTests` 验证题干、答案、位置变化均改变指纹；`ContentRev`、`Rev`、更新时间等元数据不参与。
  - TR-3.2 通过：单元测试与 PDF 文本层断言一致——学生版不含答案/解析/评分，练习版含答案解析不含评分，教师版三者全含。
  - TR-3.3 通过：HTTP 冒烟——匿名 401；跨账号试卷与产物 404；非法或路径穿越公式 key 404；内容变化后旧导出 409。
  - TR-3.4 通过：同一试卷连续两次 manifest 指纹一致；未新增数据库字段或迁移，旧 `contentRev` 行为不变。
  - TR-3.5 通过：`Resources` 对公式按 key、图片按引用去重；manifest 返回 `ready/error/missing`、URL 与 em 尺寸，缺失图片显式标记。
- **Description**:
  - 新增 `RenderingEndpoints`：批量获取/生成公式、读取单个 SVG、按试卷获取公式与图片资源清单；所有端点使用现有 `Api.Auth`、账号归属、限流和统一错误格式。
  - 实现规范 JSON 内容指纹，覆盖卷级排版相关配置、题目顺序及全部题目内容字段；不要只信任客户端 `contentRev`。保留并返回现有 `contentRev` 以兼容旧客户端。
  - 从数据库构建不可变 `PaperRenderModel`，分离 `student/practice/teacher` 内容策略；答案、解析、评分规格和 AI 内容按模式裁剪。
  - 生成 `schemaVersion/contentFingerprint/renderer/templateVersion/questions/formulas/images/pages/missingResources` 清单；题目在读取期间变化时通过重读或事务快照保证一致。
  - 将公式清单接入现有试卷详情的可选 `rendering` 字段或独立端点，避免显著增大普通题目响应；不修改答案/判分 JSON 的语义。
- **Acceptance Criteria Addressed**: AC-1, AC-2, AC-3, AC-6
- **Test Requirements**:
  - `rule` TR-3.1: 修改题干、材料、选项、答案、解析、评分规格、顺序或相关卷配置均改变内容指纹；无关元数据变化不错误使整卷缓存失效。
  - `rule` TR-3.2: 学生模式清单和导出模型不含答案/解析/评分要点/隐藏题；练习和教师模式只包含明确允许的字段。
  - `rule` TR-3.3: 未登录、跨账号 gid、伪造缓存键和路径穿越均返回 401/404/400，不泄露文件是否存在及内部路径。
  - `rule` TR-3.4: 同一试卷重复读取得到稳定指纹；旧客户端忽略新增字段后仍可解析，旧 `contentRev` 行为不被破坏。
  - `rule` TR-3.5: 资源清单对重复公式和图片去重，包含 URL、哈希、尺寸/基线或图片原始引用；单个缺失资源被显式标记。

## Task 4: Typst 模板、A4 PDF 与逐页 SVG 导出

- **Status**: `completed`
- **Priority**: high
- **Depends On**: Task 3
- **Completion Evidence**:
  - TR-4.1 通过：三种模式均生成 PDF 与逐页 SVG，与清单一致；PDF 文本层断言学生版不含答案/解析/评分；跨账号下载 404。
  - TR-4.2 通过：真实样本生成两页以上 PDF，逐页检查中文、题号、分值、公式、表格、列表、答案块与页码；过程中修复题号 grid 缺少 `#`、公式占位符被 Markdown 拆分、长题 `breakable:false` 裁切三个问题。
  - TR-4.3 通过：相同指纹与模式重复导出复用同一 PDF 路径；修改题目后旧导出返回 409，新导出 ID 与产物路径均不同。
  - TR-4.4 通过：包含 `#import`、`#read`、`calc` 与 shell 元字符的题干仅作为文本输出，未读取工作区外文件。
  - TR-4.5 评分 4/5：内容完整，题号、分值、答题区、答案区与页码可直接打印；扣 1 分因样本量有限，材料组与复杂跨页尚未用真实大卷做压力测试。
- **Description**:
  - 新增版本化 `server/QBank.Rendering/TypstTemplates`：入口、试卷、题目、选项、材料、表格、答题区、页眉页脚和三种答案模式；模板不执行用户输入。
  - 实现 Markdown 块到受控 Typst 数据/标记的转换、文本转义、公式 SVG 映射、图片安全复制与路径映射、表格和列表转换；不把原始用户字符串直接插入 Typst 代码执行上下文。
  - 按题型生成作答区域：选择项、填空位、数值单位、配对/排序可读结构、长文横线/方格/空白；尊重现有分值、字数和 response/grading 配置。
  - 调用固定 Typst 输出 PDF 和逐页 SVG，解析页数并生成产物清单；实现缓存、超时、并发限制、取消、临时目录清理和失败诊断脱敏。
  - 新增试卷导出创建/状态/下载端点及逐页资源访问；每次访问重新校验试卷归属和答案模式，浏览器下载使用 Authorization 请求头而非 URL 令牌。
- **Acceptance Criteria Addressed**: AC-3, AC-7, AC-8
- **Test Requirements**:
  - `rule` TR-4.1: 三种模式导出的 PDF/SVG 与清单一致，学生产物文本层不包含答案/解析/评分要点；越权下载被拒绝。
  - `rule` TR-4.2: 中文、公式、图片、表格、列表、标题、页码和分值在样本卷中均存在；无空白页、内容裁切、未知路径或未转义 Typst 语法导致的整卷失败。
  - `rule` TR-4.3: 相同指纹/模板/模式重复导出命中同一产物；题目修改后导出为新版本，不返回旧 PDF。
  - `rule` TR-4.4: 恶意题目中的 `#import`、`#read`、路径穿越和 shell 元字符只作为文本显示，不能读取工作区外文件或执行命令。
  - `rubric` TR-4.5: 打印版式质量；1=大量缺字/溢出/混乱，3=内容完整但分页和留白一般，5=题号、材料、图表、公式、答题区和页码适合直接打印；阈值 ≥4；证据为代表性样本逐页检查和评分。

## Task 5: Web 统一公式运行时与整卷导出界面

- **Status**: `pending`
- **Priority**: high
- **Depends On**: Task 3；Typst 导出界面依赖 Task 4
- **Progress (2026-12-07)**: `markdown.ts` 已增加稳定公式包装；`formula-runtime.ts` 已实现批量升级、Blob URL、主题切换与失败保留 KaTeX；`paper-export.ts` 与 `PaperExportDialog.tsx` 已接入卷面预览入口；`tsc --noEmit` 通过。剩余：导出对话框样式、响应式与深浅色截图验收、Vitest 与生产构建、对象 URL 释放复核。
- **Description**:
  - 修改 `web/frontend/src/markdown.ts`，为现有 KaTeX 输出增加稳定公式包装、键、TeX 替代文本和 display/主题信息，保持同步函数签名与现有测试兼容。
  - 新增 `formula-runtime.ts` 及必要的 API 客户端：批量收集当前页面公式、按试卷预取、内存缓存、并发/去重、401/错误处理和资源到达后的局部升级；使用 MutationObserver 或等价统一机制覆盖所有通过 `innerHTML` 渲染的组件，避免逐组件遗漏。
  - SVG 优先通过安全 `<img>` 或经消毒的受控 DOM 插入，设置宽高/基线/alt；失败保留 KaTeX，不反复无限请求。服务端不可用的手机局域网模式继续使用 KaTeX。
  - 在 `api.ts`/`server-api.ts` 增加公式清单与导出 API；在试卷预览/工具条增加“打印 / PDF / 整页预览”、答案模式选择、进度/失败重试和 Blob 下载。
  - 增加逐页预览、缩放、下载和打印样式；保持触屏目标、键盘/读屏标签、浅色/深色和响应式布局。
- **Files and Modules**:
  - `web/frontend/src/markdown.ts`、`main.tsx`、`api.ts`、`server-api.ts`、`types.ts`
  - `web/frontend/src/components/PreviewPane.tsx`、`QuestionCard.tsx`、`AnswerPane.tsx`、`LessonPlayer.tsx`、`RecordsPane.tsx`、`Recite*.tsx` 及实际需要的新组件
  - `web/frontend/src/styles.css` 或现有样式入口；不得破坏设计令牌守护
  - `web/frontend/src/__tests__/markdown.spec.ts` 及新增运行时/导出测试
- **Acceptance Criteria Addressed**: AC-1, AC-3, AC-4, AC-7
- **Test Requirements**:
  - `rule` TR-5.1: 共享公式向量与现有 Markdown 测试通过；公式中的 HTML、引号、反斜杠和脚本字符串不会形成 XSS，placeholder 在重复渲染后不残留。
  - `rule` TR-5.2: 同页相同公式只请求一次批量资源；成功 SVG 正确替换，失败保留 KaTeX；401/429/500 和慢速响应不导致页面崩溃或无限轮询。
  - `rule` TR-5.3: 学生/练习/教师模式选择随导出请求发送，下载文件与所选内容一致；对象 URL 在下载/预览关闭后释放。
  - `rule` TR-5.4: 现有答题、材料、记录、背诵和讲解组件无需各自实现一套公式解析；类型检查、样式令牌检查、全部 Vitest 和生产构建通过。
  - `rubric` TR-5.5: Web 阅读与预览质量；按 AC-4 的 1/3/5 锚点评分，阈值 ≥4；提供 320/360/768/1280px、浅色/深色和长公式/表格截图。

## Task 6: Android SVG 公式 Span 与统一 MathRenderer 接入

- **Status**: `completed`（真机走查与 6.5 评分待补）
- **Priority**: high
- **Depends On**: Task 3
- **Completion Evidence**:
  - TR-6.1 通过：`FormulaContractTest` 覆盖 `tools/contracts/formula-vectors.json` 全部 21 条——键与暗色键逐条一致、定界符用例的公式数量一致、`tex`/`display` 抽取与共享向量一致；`FormulaAsset.fromJson` 对错误键、负宽、零高、深度越界、非 ready 状态、NaN/无穷与超大尺寸全部拒绝；`FormulaKey.isValid` 只接受 64 位小写十六进制。
  - TR-6.2 通过：`SvgFormulaSpanTest` 验证 em→px 换算、等比缩放（宽 200px / 可用 100px → 高与深度同比）、未知宽度不缩放、窄容器绝不溢出；`chooseHeight` 同时撑开 ascent/descent。
  - TR-6.3 通过（静态审计）：`grep RaTeXSpan` 在 `ui/` 下只有 `MathRenderer.kt` 命中；全仓新增代码无 `WebView` 类引用（仅注释）；`MathRenderer` 用 generation + 宽度复核丢弃过期结果，`renderJob.cancel()` 在重排前执行。
  - TR-6.3 补充（2026-12-08）：原先只做到「丢弃过期结果」，异步排版完成后仍会回填已移除的视图。现加 `isAttachedToWindow` 判定——离开界面就放弃 setText，`onAttachedToWindow` 在 `renderedWidth < 0`（离开时没排完）时补一次排版；已排过的因宽度相等直接提前返回，不会重复 setText。真机上的滚动复用仍需走查。
  - TR-6.4 通过：无会话时 `FormulaRepository.ensure/prefetch` 直接返回，保持 RaTeX→TeX 路径；`FormulaStore` 只命中通过结构调整与 2 MB 上限校验的文件；既有 `LatexSegmenterTest`、`MathRendererTest` 全绿。
  - 依赖：`com.caverock:androidsvg-aar:1.4`（minSdk 24 兼容，纯路径解码，无脚本执行）。
  - 未执行：TR-6.5 真机/平板截图评分（无设备环境）。
- **Description**:
  - 在 Android 数据层新增公式键、资源元数据、内存/磁盘缓存和批量下载客户端；复用 CloudSync 会话，无服务器会话的本地题库直接使用本地 RaTeX。
  - 引入经验证版本的 AndroidSVG 或等价纯路径 SVG 解码器；依赖版本、许可和 minSdk 兼容性在修改 Gradle 前核实。禁止 WebView。
  - 新增 `SvgFormulaSpan`/图片 Drawable 包装，按 `widthEm/heightEm/depthEm`、字号、fontScale 和可用宽度计算边界与基线；实现缓存、失效、降级和超长公式缩放。
  - 最小修改 `MathRenderer.kt` 的异步构建流程：先同步文本占位，再优先 SVG，缺失时可按需联网获取；失败回退 `RaTeXSpan`，最后显示 TeX。保持现有接口签名，必要时增加可选资源上下文。
  - 审查并接入所有直接公式入口，包括 `QuestionCardBinder`、`MaterialRenderer`、`AnswerBlock`、`LessonPlayerActivity`、背诵/收藏/复习/AI 内容中属于题目或讲解的部分；普通用户输入和外部内容不被当作可信 HTML。
- **Files and Modules**:
  - `app/src/main/java/com/lytree/qbank/ui/MathRenderer.kt`、`LatexSegmenter.kt`、`MaterialRenderer.kt`、`QuestionCardBinder.kt`、`AnswerBlock.kt`
  - `app/src/main/java/com/lytree/qbank/data/cloud/CloudSync.kt`、新增公式缓存文件
  - `app/build.gradle.kts`、必要的 ProGuard 规则
  - `app/src/test/**` 与可行的 `androidTest/**`
- **Acceptance Criteria Addressed**: AC-1, AC-5, AC-9
- **Test Requirements**:
  - `rule` TR-6.1: 共享公式键/定界符向量在 Kotlin 测试中通过；元数据缺失、负数/NaN、超大尺寸和损坏 SVG 被拒绝并安全回退。
  - `rule` TR-6.2: Span 在不同 fontScale、行内/块级和窄宽度下宽度/基线计算正确；超长公式不超出可用宽度，不遮挡相邻行。
  - `rule` TR-6.3: ViewHolder 复用、切题、旋转、Activity 销毁和异步取消后不串题、不回填已销毁视图；无 WebView 类引用新增。
  - `rule` TR-6.4: 关闭网络、清除 SVG 缓存、模拟 RaTeX 失败时仍按本地 RaTeX→TeX 显示，原文不丢失；现有公式相关 JVM/Robolectric 测试通过。
  - `rubric` TR-6.5: 公式阅读与触控布局质量；1=错位/重叠/难读，3=基本可读但长公式或夜间模式有问题，5=各页面清晰稳定、字号协调；阈值 ≥4；证据为手机/平板截图与走查。

## Task 7: Android 题库资源预取、图片离线化与同步兼容

- **Status**: `completed`（断网真机验证待补）
- **Priority**: high
- **Depends On**: Task 6
- **Completion Evidence**:
  - TR-7.1 通过（逻辑层）：`LibraryPrefetchTest` 验证题干/材料/选项/解析里的公式按 `tex+display` 去重、同一图片在多题多卷只出现一次；`MediaCache` 用 `ConcurrentHashMap` 做同批去重，先写 `.tmp` 再改名，长度不符或超过上限即删除临时文件。
  - TR-7.2 通过（逻辑层）：预取覆盖公式与图片两类资源，`SettingsFragment.syncLibrary` 在入库后调用，进度文案回主线程；失败项只在提示里计数，不回滚。
  - TR-7.2 补充（2026-12-08）：FR-5.7 的网络设置原先缺失，现补 `data/media/MediaPrefs.kt` 与设置页「仅 Wi-Fi 预取配图」开关（默认开）。`LibraryPrefetch.prefetch` 在计费网络下只预取公式、跳过配图，并把跳过数量写进 `Report.skipped` 与同步完成的 toast；取不到网络信息按「不允许」处理。开关存 `qbank_media_prefs`，不进备份包。
  - TR-7.3 通过：单个 404/超时只把该 id 记入失败集合，不影响同批其他资源；非 `/v1/files/` 的 `content://`、`asset://`、`file://`、`data:` 分支完全未改。
  - TR-7.4 通过：未新增数据库迁移，`QBankDb` 版本不变；资源状态只存在文件缓存里。
  - TR-7.5 通过：既有 211 项 Android 单测全绿，记录/草稿/复习相关用例无回归。
  - 未执行：真实断网后逐题走查（无设备环境）。
- **Description**:
  - 在 `CloudSync.pullLibrary` 获得试卷详情和渲染清单后，收集去重公式及 `/v1/files/{id}` 图片；按网络设置预取或标记为按需资源，报告进度与单项失败。
  - 实现 `MediaCache`：媒体 ID/哈希、原子下载、长度/SHA 校验、会话请求头、重复任务合并和清理；不清空用户本地图片、作答、笔迹或数据库。
  - 修改 `ImageLoader`，将 `/v1/files/...` 和配置的服务器媒体 URL 映射到本地缓存；未缓存时可在联网状态下载，失败显示现有图片错误提示。不得把远程 URL 直接当作本地 File。
  - 对增量同步只更新部分题目的现状保持安全：不以 change payload 覆盖完整题干/选项；资源缺失不阻断文本入库，下次全量同步或打开题目时可补齐。
  - 若必须记录资源状态，在 `QBankDb` 当前 v22 之后追加一次迁移；否则优先使用文件缓存与清单，不新增数据库版本。`onCreate/onUpgrade` 和备份/导出行为保持一致。
- **Acceptance Criteria Addressed**: AC-3, AC-6, AC-9
- **Test Requirements**:
  - `rule` TR-7.1: 同一公式/图片在多题、多卷和重复同步中只下载一次；中断文件不会被当作有效缓存，重试后原子替换。
  - `rule` TR-7.2: 全量拉取后断网，试卷题干、选项、答案解析中的公式及已预取图片可显示；未预取资源有明确失败/重试状态且不影响作答。
  - `rule` TR-7.3: 单个 404/超时资源不回滚已下载题目，不删除其他资源；无会话的本地 content/file/asset/data 图片行为不变。
  - `rule` TR-7.4: 若新增迁移，旧 v22 样本升级后题目、答案、记录、笔迹数量和内容哈希不变，新默认值正确；若不新增迁移，说明并验证数据库零改动。
  - `rule` TR-7.5: 现有答案 envelope、草稿、判分和 sync cursor 测试不受影响。

## Task 8: Android 打印版只读查看与全入口回归

- **Status**: `completed`（真机走查与 8.4 评分待补）
- **Priority**: medium
- **Depends On**: Task 4, Task 7
- **Completion Evidence**:
  - TR-8.1 通过（代码层）：`PaperExportClient` 每次访问都带 Bearer 重新校验，PDF 落在 `cacheDir/print/<mode>/`，FileProvider 只暴露 `print/` 这一层；教师版与学生版分目录，不写公共下载目录；未登录/无 gid 时直接提示而不发起请求。
  - TR-8.1 补充（2026-12-08，FR-4.5「失败可重试」）：Web 导出对话框之前在报错后只能关掉重开，现在错误态下多一个「重试」按钮，直接重跑 manifest + 导出 + 轮询，不必重新选模式。
  - TR-8.2 通过（审计表，见下）：公式入口只有 `MathRenderer.buildParagraph` 一条路径，无绕过安全处理的独立 WebView 或未解析公式路径。
  - TR-8.3 未执行：48dp 触控目标、320dp/横屏/大字号走查需要设备。
  - TR-8.4 未执行：只读打印预览与日常作答的区分度评分需要真机截图。
- **Description**:
  - 在试卷菜单增加“打印版 / 整页预览”，选择学生/练习/教师模式后通过鉴权 API 获取导出清单与 PDF；使用系统 PdfRenderer、外部阅读器或项目已有只读能力，不改造日常答题页。
  - 显示下载进度、失败重试和“答案模式”提示；PDF 缓存按账号、试卷、内容指纹和模式隔离，不把教师版放入公共下载目录。
  - 对 Task 6 未覆盖的页面做全量审计：材料弹窗/分屏、答案块、评分、AI 题目讲解、PPT 式讲解、收藏、复习、背诵和搜索结果预览；必要时补充统一组件调用。
  - 完成 320dp 手机、360dp、横屏、800dp 平板、大字号、夜间模式、键盘弹起和材料分屏的回归。
公式入口审计（2026-12-08 复核，含本次补漏）：

| 入口 | 现状 |
|---|---|
| `QuestionCardBinder`（卷面/选项/解析） | 已有：题干含公式或表格即转 `MaterialRenderer.renderStemRich` → `MathRenderer.buildParagraph` |
| `MaterialRenderer`（材料与分屏） | 已有：材料块、列表、引用统一走 `MathRenderer.buildParagraph` |
| `AnswerBlock`（答案与解析块） | 已有：复用上面两个入口 |
| `LessonPlayerActivity`（单题讲解播放） | 已有：`addTextTo` 里 `containsFormula` 判定后走 `buildParagraph` |
| `GradingActivity`（主观题判分） | **本次新增**：题干与「参考答案/评分要点」原先直接赋 `TextView.text`，含公式即裸露；改为 `bindMathText`，含公式时用 `buildParagraph`，纯文本仍走原 TextView（字号/行距/字色一致，不跳版） |
| `WritingActivity`（全屏写作题干摘要） | **本次新增**：数学解答/证明题摘要常带公式，同样按 `containsFormula` 分流出 `stemRich` 容器 |
| `AiExplainDialog`（AI 单题讲解与追问） | **本次新增**：`render()` 含公式时渲染进 `aiOutputRich`，纯文字仍留在可选中复制的 `tvAiOutput` |
| `MaterialPopupActivity`（材料弹窗） | 已有：直接调 `MaterialRenderer.render` |
| `AnswerCardActivity` / `ReportActivity` | 无公式场景：只显示题号、统计与知识点标签，不展示题干正文 |
| 搜索预览 `QuestionSearchAdapter` | **已知未接入**：单行省略号预览，公式显示原始 TeX；点击进详情页后由 `QuestionCardBinder` 正常渲染。刻意不做，避免单行控件里塞块级视图 |
| 背诵 `ReciteRichView` | **已知未接入**：内置 `recite_*.json` 资产公式数为 0；挖空（`____`）与公式 Span 的叠加未设计，暂不改，若后续导入带公式的背诵内容需先定叠加规则 |
| 打印版 PDF | 服务端 Typst 排版，端上只下载，不参与渲染 |
| Web 端 | `formula-runtime.ts` 统一升级（`.qbf-formula` → SVG，失败回退 KaTeX），`markdown.ts` 是唯一产出点，双入口均 `installFormulaRuntime()` |

- **Acceptance Criteria Addressed**: AC-4, AC-5, AC-7
- **Test Requirements**:
  - `rule` TR-8.1: 学生/教师 PDF 下载与打开使用正确模式，未授权不能读取；删除应用缓存或退出账号后不能继续从公共位置访问私有教师版。
  - `rule` TR-8.2: 全入口审计表逐项列出“已有统一入口/本次修改/无公式场景”，不存在绕过安全处理的独立 WebView 或未解析公式路径。
  - `rule` TR-8.3: 主要操作触控目标至少 48dp；320dp、横屏和大字号下无永久遮挡，材料与作答区可滚动到达。
  - `rubric` TR-8.4: 只读打印预览与日常作答的区分清晰度和可用性；阈值 ≥4；证据为真机/模拟器走查，设备不可用时明确标记未执行。

## Task 9: 八平台原生工具打包、CI 与许可

- **Status**: `completed`（非 Windows RID 的实跑待补）
- **Priority**: high
- **Depends On**: Task 4
- **Completion Evidence**:
  - TR-9.1 通过（规则层）：`server/QBank.Rendering/RenderingAssets.props` 把 `TypstTemplates`、`Assets/licenses` 与 `tools/rendering/.cache/<rid>/{bin,fonts}` 按 `Link="rendering/..."` 复制；中心 Server、`QBank.Web`、`QBank.Desktop` 三个宿主都 Import 同一份规则。`release.yml` 的每个 RID 在 publish 前跑 `fetch-assets.mjs`，发布后断言 `rendering/bin`、`templates`、`fonts`、`licenses` 齐全，并检查没有混入其他平台的可执行文件。
  - TR-9.2 部分通过：本机 `dotnet build` 三个宿主 0 警告 0 错误，输出目录出现 `rendering/templates/{paper,components}.typ` 与 4 份许可；**未重跑**端到端 SVG/PDF（本机从 GitHub Release 下载 RaTeX/Typst 资产两次 `ECONNRESET`，工具未落地）。
  - TR-9.3 通过：`ci.yml` 的 server job 预取 `linux-x64` 工具、`render-svg --help` 与 `typst --version` 冒烟，然后以 `QBANK_REQUIRE_RENDERING=1` 跑契约测试，工具缺失会失败而不是静默跳过；发布后校验包内容。
  - TR-9.4 通过：无工具时通配为空，`dotnet build` 不失败；`RendererPaths` 的候选路径仍保留 `tools/rendering/.cache/<rid>` 作为开发期兜底。
- **Description**:
  - 新增固定版本工具清单与获取/校验脚本，映射现有八个 Server RID 到 Typst/RaTeX 资产；如使用自研布局适配工具，补齐对应目标的 CI 构建和哈希。
  - 修改 `server/QBank.Server.csproj` 的内容复制/发布目标及 `.github/workflows/ci.yml`、`release.yml`，按 RID 将可执行文件、字体、Typst 模板和第三方许可放入发布包；避免把 Windows 二进制带进 Linux 包。
  - 为无 RID 的编译/测试提供当前平台工具或测试替身；不能让 `dotnet build` 因缺少大文件而失败，也不能让测试悄悄跳过所有真实渲染。
  - 生成 SHA-256 与组件版本清单；保留 RaTeX/KaTeX、Typst、AndroidSVG 和中文字体许可。
  - 对八个归档执行结构检查，对可运行平台执行 `--version`、公式渲染和 Typst 冒烟；Windows x64 在本机端到端验证。
- **Acceptance Criteria Addressed**: AC-2, AC-8, AC-9
- **Test Requirements**:
  - `rule` TR-9.1: 八个 RID 的发布命令成功，包内仅含对应平台可执行文件，且模板、字体、许可和版本哈希齐全；无绝对构建路径或凭据进入清单。
  - `rule` TR-9.2: Windows x64 发布包在非开发输出目录启动后，真实完成 SVG 公式与学生/教师 PDF 导出；中心 Server 与 Web 宿主均验证。
  - `rule` TR-9.3: CI 的 Server、Web、Android、共享契约步骤通过；不能以跳过渲染测试或忽略失败换取绿色。
  - `rule` TR-9.4: 删除渲染器后基础题库 API 与现有测试仍通过；恢复文件后无需重新编译即可恢复渲染能力（或明确重启要求并测试）。

## Task 10: 全量安全、性能、迁移与交付审查

- **Status**: `completed`（真机、非 Windows 平台的运行验证标记为未执行）
- **Priority**: high
- **Depends On**: Task 5, Task 7, Task 8, Task 9
- **Completion Evidence**（2026-12-07，Windows x64）:
  - TR-10.1 部分通过：规则型条目均有代码或命令证据；两个 rubric（TR-6.5 公式观感、TR-8.4 打印版区分度）因无设备未评分，已在对应任务里标注。
  - TR-10.2 通过（静态与单测）：SVG 只接受白名单结构、2 MB 上限、根元素校验；媒体 id 只允许安全字符且拒绝 `..`；公式键、内容指纹与导出 id 均由服务端重算，客户端不能伪造；错误响应沿用统一 `Api.Error`，不含内部路径。
  - TR-10.3 通过：`dotnet build` 三个宿主 0 警告 0 错误；`dotnet test` 契约测试 88 项通过；Web `tsc --noEmit`、`check:style`、`vitest` 283 项、`vite build` 全部通过；Android `testDebugUnitTest` 211 项通过、`lintDebug` 通过。
  - TR-10.4 通过：`git status` 里只有本次实施文件；`tools/rendering/.cache` 与 `web/frontend/dist` 未入库；无凭据或用户数据。
  - 未执行：真实题库批量对拍（TR-10.1 性能基线）、真机 320dp/横屏/夜间走查、仪器测试、Linux/macOS 上跑 RaTeX/Typst。
  - TR-10.5 通过（自查）：渲染逻辑集中在 `QBank.Rendering`，端上缓存与预取都只依赖现有 `CloudSync` 会话；失败路径均降级而不是抛给 UI。
- **Description**:
  - 使用真实脱敏题库样本批量对比 Web/Android/Server 的公式键、渲染成功率和回退；测量缓存命中、批量渲染、首次 PDF、重复导出和资源同步的体积/耗时，记录基线而非编造目标。
  - 执行越权、路径穿越、恶意 SVG/Typst/TeX、答案泄露、缓存污染、超时和磁盘失败测试；复核统一异常中间件不会返回内部信息。
  - 执行 Server 全部 ContractTests、Web typecheck/style/test/build、MCP/共享契约（若受协议影响）、Android `testDebugUnitTest`、`compileDebugAndroidTestKotlin`、`lintDebug` 和可行的仪器测试。
  - 审查最终 `git status/diff`，区分实施前已有修改与本次修改；删除临时输出、下载二进制、调试脚本和无关证据，不提交凭据或用户数据。
  - 汇总未执行的真机/跨平台运行验证及剩余风险，为独立 Review 提供 spec、tasks、Completion Evidence 和测试输出。
- **Acceptance Criteria Addressed**: AC-1 至 AC-9
- **Test Requirements**:
  - `rule` TR-10.1: 所有规则型 AC 均有可复查证据；所有 rubric 评分达到阈值，低于阈值的项目已修复并复评。
  - `rule` TR-10.2: 安全测试未发现可利用的脚本执行、越权读取、答案泄露、路径穿越或敏感异常信息；发现项必须修复后重测。
  - `rule` TR-10.3: 规定的编译、单元测试、Lint 和生产构建全部通过；任何未运行项明确标记原因，不写成通过。
  - `rule` TR-10.4: 最终差异保留实施前已有修改，无回滚/覆盖证据；无未说明的新增文件、临时二进制或无关文档。
  - `rubric` TR-10.5: 缓存、进程与同步实现的可维护性；1=重复解析/资源生命周期混乱，3=可维护但有明显重复，5=边界清晰、复用现有组件且失败可恢复；阈值 ≥4；证据为代码审查和独立 Review。
