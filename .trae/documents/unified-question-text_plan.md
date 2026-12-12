# 统一题目文本编辑与渲染方案

## 1. 目标与结论

采用 **“统一原始文本契约 + 按字段配置能力 + 源码编辑与即时预览 + 三端原生渲染适配”**。

- 数据库、导入导出、同步接口继续保存 Markdown/LaTeX 风格的**原始字符串**，不改成 HTML，也不要求迁移为富文本 JSON。
- Web 端新增统一的 `QTextField`：保留 textarea 源码编辑，提供统一工具栏、图片粘贴、字段级预览和语法提示；宽屏可分屏，窄屏在“编辑 / 预览”间切换。
- Web、Android、Typst 打印端共同实现 `qtext-v1` 语法。三端不追求像素一致，但块结构、行列、换行、公式边界、图片位置和失败降级必须一致。
- 题干、材料、选项、答案与解析、评分内容、讲解和背诵按字段配置能力；**参与判分或结构化协议的字符不按富文本改写**。
- 现有公式缓存键、SVG 资源接口、RaTeX → KaTeX/RaTeX → 原始 TeX 回退、图片资源映射和作答协议保持不变。
- 本轮按用户选择只交付设计，不修改业务代码；后续实施需另行确认。

## 2. 现状与问题

### 2.1 已有基础

- 题目以 `stem`、`material`、`options[].text`、`answer`、`analysis`、`keywords`、`responseJson`、`gradingJson` 等原始字段保存，适合继续作为唯一事实源。
- Web 已有 `frontend/src/markdown.ts`，支持段落、标题、列表、引用、分隔线、表格、图片、粗体、行内代码、删除线及公式；KaTeX 负责首屏公式，`formula-runtime.ts` 可升级为服务端统一 SVG。
- Android 已有 `MaterialRenderer`、`InlineMarkdown`、`MathRenderer`、`LatexSegmenter` 和原生图片/表格控件；公式支持服务端 SVG → 本地 RaTeX → 原始 TeX。
- 服务端已有 `LatexSegmenter`、共享公式契约、`PaperMarkdownConverter` 和 Typst 数据模板。
- `tools/contracts/formula.mjs` 与 `formula-vectors.json` 已证明“共享向量 + 各端实现”的方式可行。

### 2.2 核心缺口

1. **三套语法解释器**
   - Web 是逐行解析后输出 HTML。
   - Android 是逐行解析后生成原生 View，图片还会从段落中单独抽出。
   - 打印端使用 Markdig 的完整 CommonMark 语义，再转成 Typst 节点；软换行、嵌套列表、链接、代码、表格和行内优先级与前两端不完全相同。
2. **公式与表格会互相干扰**
   - Web 表格先按 `|` 拆单元格，再渲染行内公式；`$|x|$` 或公式中的 `\|` 可能被误判为列分隔符。
   - Android 表格单元格、标题、列表、引用和普通段落的公式/行内格式接入程度不同。
3. **编辑入口不统一**
   - 题干有部分工具栏和可选预览；材料在两个视图中各有一套编辑器。
   - 选项、解析、主观参考答案、导入校对、完整度编辑、讲解步骤和评分要点大多是裸 textarea/input。
   - 粘贴图片、自动增高、选区插入和预览状态没有统一组件承载。
4. **“题目正文”和“判分数据”混用同一字符串**
   - 选择题答案是字母，判断题是状态词，填空答案使用 `|` 或换行分空。
   - `keywords` 同时是自动评分关键词列表和展示用评分提示，分隔符包括 `; ; , ， |`。
   - `responseJson`、`gradingJson`、配对/排序条目是结构化协议，不能经过 Markdown 格式化。
5. **缺少统一验收样本**
   - 现有测试主要验证各端自身行为，缺少同一份输入在三端得到相同块结构和行内节点的契约。

## 3. 范围与字段模型

### 3.1 字段能力配置

定义 `QTextProfile`，避免所有输入框都机械地开放全部语法。

| Profile | 使用字段 | 允许的能力 | 编辑与判分约束 |
|---|---|---|---|
| `block` | `stem`、`material`、`analysis`、卷级说明、讲解正文、背诵正文 | 全部 `qtext-v1` 块级与行内能力 | 原文保存；按字段配置图片、挖空和字数限制 |
| `inline` | 选项文字、配对左/右标签、排序条目、需要展示的结构化条目标题 | 行内格式、公式、图片、显式换行；不识别标题、列表、表格、引用等块级标记 | 保留选项 key 和结构化 id；只编辑显示文本 |
| `reference` | 主观题参考答案、解析性答案、AI 建议中明确属于参考答案的内容 | 与 `block` 相同 | 仅用于展示或人工评分，不作为选择/填空自动判分 token |
| `answer-token` | 选择/判断答案、填空各空标准答案 | 默认纯文本；填空按既有分隔符拆成独立答案项 | 不做 Markdown 渲染，不改写 `A,C`、`正确/错误`、`|` 等分隔语义 |
| `keyword-list` | 旧 `keywords` | 纯文本关键词列表，可按分隔符提供逐项编辑 | 不把 `**`、`$`、列表或表格引入自动评分关键词 |
| `json-spec` | `responseJson`、`gradingJson`、配对/排序声明 | JSON 源码编辑、格式化和校验；其中的 `label/text` 可通过 `inline` 预览 | 不把整段 JSON 当题目正文，不自动修复或丢弃未知字段 |
| `user-content` | 用户作答、个人笔记、AI 追问等非题目发布内容 | 沿用各场景现有规则，默认纯文本和转义 | 不因其包含 `$...$`、HTML 或 Markdown 就获得发布题目正文的信任级别 |

说明：

- 若以后需要“填空答案也支持公式”，应先为每空建立明确的答案段格式，并统一 Android/Server 的“展示定界符与判分文本”规范化规则；不能仅给现有整串答案套一个 Markdown 渲染器。
- 富评分维度应写入 `gradingSpec.rubric[].text`，按 `block` 或 `inline` 展示；旧 `keywords` 继续承担关键词列表，不在原字符串中混入块级语法。
- 知识点、来源、地区等元数据仍是普通单行文本，不纳入富文本。
- Android 当前没有完整的题目编辑工作台；本方案的编辑组件首先统一 Web 各入口。Android 侧统一的是展示、答案/解析补录和 AI 写回后的渲染，不新增一套完整题库编辑器。

### 3.2 非目标

- 不做所见即所得编辑器、富文本 HTML 数据库、在线协同编辑或公式 OCR。
- 不引入第二套公式引擎，不改变现有判分、答案 envelope、草稿、同步游标和备份格式。
- 不承诺执行任意 HTML、CSS、JavaScript、远程脚本、第三方 TeX 宏包或 Typst 指令。
- 不把用户作答、个人笔记和 AI 输出自动视为可信题目内容。
- 不做存量文本批量“清洗”或自动改写。

## 4. `qtext-v1` 统一语法

### 4.1 基本原则

1. 输入按 Unicode 文本处理，解析前只把 CRLF/CR 规范为 LF；**不回写数据库**。
2. 所有普通文本先转义或生成原生文本节点，HTML 不得直接注入。
3. 语法只在规定位置生效；未闭合、不认识或不支持的标记按普通文本保留，不吞内容。
4. 单个公式、图片或表格单元格失败只影响该节点。
5. 公式定界符、长度和数量限制沿用共享公式扫描器；超长文本不得被截断后静默保存。
6. 语法版本先隐式命名为 `qtext-v1`，不新增每题版本字段。未来发生不兼容变化时，再通过卷级可选 `textFormat` 或内容版本显式区分。

### 4.2 块级节点

| 语法 | 统一规则 |
|---|---|
| 段落 | 普通连续行；**段内单个换行就是硬换行**，与现有 Web/Android 一致；空行用于分段，但不强制产生额外空段落 |
| 标题 | 行首 `#` 至 `######`，标记后必须有空格；`#1` 是普通文本 |
| 无序/有序列表 | `- `、`* `、`+ ` 或 `1. `、`1) `；标记后必须有空格；连续同类项合并，保留有序列表起始编号 |
| 引用 | 连续行首 `>` 或 `> `；首版引用内部按行内内容处理，不承诺引用内再套表格/列表 |
| 分隔线 | 独占一行的 `---`、`***`、`___`，至少三个同字符 |
| 表格 | 当前行含 `|`，下一行是合法分隔行；支持有/无首尾 `|`，首行作为表头；分隔行可写 `:---`、`:---:`、`---:` |
| 图片块 | 图片标记独占一行，可带既有 `{size=full}`、`{满宽}` 等后缀；兼容整行本地图片路径和 `[图片](路径)` |
| 代码块 | 是否纳入首版以真实语料审计为准。若纳入，使用成对 ``` 或 ~~~ 围栏，内部不解析公式、Markdown，并在三端提供等宽、不丢内容的展示；若不纳入，三端都按普通文本保留并给出兼容提示 |

表格必须先做 **qtext 感知的单元格切分**：

- 反斜杠转义的 `\|` 不是分隔符；
- 行内代码中的 `|` 不是分隔符；
- 公式定界符内部的 `|` 不是分隔符，包括 `$|x|$`、`\left|...\right|`；
- 列数不一致时不得丢单元格：以最大列数补齐缺失单元格，并产生 `TABLE_CELL_COUNT` 警告；
- 对齐标记若首版不实现，三端必须统一按起始对齐并明确标为“已接受但暂不应用”，不能出现 Web 居中、Android 忽略、打印端另一种行为。建议首版直接支持左/中/右对齐，成本主要在 Android 单元格 Gravity 与 Typst 表格对齐。

### 4.3 行内节点

- 公式：沿用 `$...$`、`$$...$$`、`\(...\)`、`\[...\]`，以及 `\$` 转义；行内公式不跨行，块级公式可跨行；行内代码和代码围栏内不识别公式。
- 粗体：`**文字**`。
- 删除线：`~~文字~~`。
- 行内代码：`` `代码` ``，代码内部不解析公式和其他行内标记。
- 图片：`![alt](src)`；`inline` 选项与题干允许文字和图片按源顺序拆成“文本/图片节点”，不再由某一端把全部图片统一挪到段尾。若保留旧版“选项图片统一在文字下方”的布局，则 Web 也必须按同一规则重排，不能两端各有一种顺序。
- 换行：源码中的换行生成显式 `break`。
- 嵌套：首版只允许粗体/删除线包裹普通文字、公式、代码和图片原子；同种样式不递归嵌套。未配对标记原样显示。需要更强嵌套时先扩共享语法与向量，不能让 Markdig 自行解释一套。
- 链接、原始 HTML、任务列表、脚注等不属于首版承诺语法：按安全普通文本显示或给出明确的“不支持”提示，不得由打印端单独转成可点击链接或执行 HTML。

### 4.4 资源与安全

- 图片 `src` 只是逻辑引用，由各宿主映射：Web 继续使用 `api.imgUrl`/上传后的路径，Android 继续使用本地文件、content/file/asset/data 和 `/v1/files/{id}` 媒体缓存，打印端只映射本账号已存在的媒体。
- 三端识别同一图片语法，但不保证所有宿主都能加载同一资源；失败时显示统一语义的占位，不显示长路径或崩溃。
- 不加载 `javascript:` 等可执行协议；data 图片仅允许安全的栅格 MIME，不允许把 SVG/HTML 当作普通 data 图片执行。
- 远程 HTTP(S) 图片是否加载属于宿主能力：Android 不隐式联网抓远程图，打印端不抓远程图；Web 可按现有 CSP 决定。编辑器应提示“发布前上传，避免其他端缺图”。
- 公式继续 `trust: false`、SVG 白名单和账号隔离；TeX 不拼入 shell、Typst 源码或 HTML 属性而不转义。

## 5. 统一解析与验证契约

### 5.1 可执行契约

在 `tools/contracts/` 增加：

- `qtext.mjs`：无 DOM 依赖的参考解析器，输出版本化 AST，并供 Web 直接打包使用。
- `qtext.d.ts`：AST、Profile、诊断和渲染选项类型。
- `qtext-vectors.json`：输入、Profile、期望 AST/纯文本摘要/诊断。
- `qtext.schema.json`：可选，用于约束 AST 和测试快照。
- `tests/qtext.test.mjs`：参考解析器与向量自测。

建议节点至少包含：

```text
document
├─ paragraph { children[] }
├─ heading { level, children[] }
├─ list { ordered, start, items[][] }
├─ quote { children[] }
├─ table { align[], rows[][][] }
├─ image { src, alt, size }
├─ code { text }
└─ divider

inline: text | break | strong | strike | code | formula | image
formula: { tex, display }
```

共享解析器负责块边界、转义、表格切分和行内 AST；现有 `extractFormulas` 继续负责公式边界及缓存键，避免再复制一套公式正则。

### 5.2 三端适配

- **Web**：`markdown.ts` 改为消费 `parseQText`，AST → 安全 HTML；保留 `renderStem`、`renderMaterial`、`renderInline`、`renderRich` 兼容包装。
- **Android**：新增 `ui/qtext/QTextParser.kt` 与原生渲染适配，读取同一份向量；`MaterialRenderer` 逐步变成兼容门面，`InlineMarkdown` 负责行内样式，`MathRenderer` 负责公式，图片和表格继续使用原生 View。
- **Server/Typst**：`PaperMarkdownConverter` 不再让 Markdig 按完整 CommonMark 自由解释题目正文，而是把同一 AST 转成 Typst JSON 节点；删除重复的公式保护正则和第二套表格拆分规则。若 Markdig 仍用于其他导入场景，应与题目正文解析明确分开。

AST 对拍比“三端 HTML 字符串相同”更适合 Android，也能准确验证表格单元格、公式和图片顺序。

### 5.3 诊断

统一返回非破坏性诊断：

- `UNCLOSED_FORMULA`：可能存在未闭合的 `$`、`\(` 或 `\[`；
- `FORMULA_LIMIT`：超过现有公式数量、长度或文本扫描限制；
- `TABLE_CELL_COUNT`：行列数不一致；
- `UNSUPPORTED_SYNTAX`：HTML、链接或其他不承诺语法；
- `REMOTE_IMAGE` / `MISSING_IMAGE`：资源可能无法跨端显示；
- `FORMULA_RENDER_ERROR`：由 KaTeX/RaTeX/服务端渲染结果给出，不把某一内核的支持差异误判为文本结构错误。

导入和保存默认只增加 warning，不自动改文本、不阻断现有题库流程。编辑器在当前字段下方显示简短原因；完整度页可汇总，但不把这些 warning 与缺题干、缺答案等结构性错误混为一谈。

## 6. Web 编辑体验设计

### 6.1 统一组件

新增 `frontend/src/components/QTextField.tsx` 和对应样式，核心 props：

```ts
interface QTextFieldProps {
  modelValue: string
  profile: 'block' | 'inline' | 'reference'
  label?: string
  placeholder?: string
  rows?: number
  minRows?: number
  maxRows?: number
  disabled?: boolean
  features?: QTextFeatures
  resolveImage?: (src: string) => string
  onUpdate: (value: string) => void
}
```

组件内部统一负责：

- textarea 受控值、自动增高、光标/选区恢复；
- 语法按钮的行首插入、选区包裹和占位文字；
- Ctrl+V 贴图、上传中状态、上传失败提示；
- 编辑 / 预览 / 分屏模式及窄屏降级；
- 预览仅在展开或可见时渲染，折叠题卡不做公式和表格工作；
- 输入后立即更新原始值，预览可做约 100–150ms 防抖，TeX 错误检查可更慢，避免每个按键都调用完整公式校验；
- 暗色主题、字号令牌、320/360/768/1280px 响应式和触屏目标。

工具栏按 Profile 配置：

- `block`：粗体、删除线、代码、标题、列表、引用、表格、行内公式、块级公式、分隔线、图片、预览。
- `inline`：粗体、删除线、代码、行内公式、图片、预览；不插入块级语法。
- `reference`：按参考答案是否为整段内容使用 `block` 或 `inline`。
- 答案字母、填空答案、关键词、JSON 规格继续使用各自专用编辑器，不强行套工具栏。

### 6.2 接入顺序

1. `QuestionCard`：题干替换为 `QTextField(block)`；选项替换为 compact `QTextField(inline)`；解析替换为 `QTextField(block)`；主观参考答案按实际编辑入口接入。
2. `MaterialList` 与 `QuestionList` 的两处材料编辑合并为同一个 `QTextField(block)`，删除重复工具栏和 areas Map 的重复逻辑。
3. `ImportReview`、`ImportPane`：题干、材料、解析使用统一组件；选项批量文本仍保留“每行一个选项”的专用编辑器，可提供单选项预览，不能破坏 `parseOptions`。
4. `CompletenessPane`：解析使用 `QTextField(block)`；答案、分值、关键词保留原数据控件；增加参考答案/解析预览。
5. `LessonEditor`：步骤正文和讲稿按其语义选择 `block`/`inline`；JSON 高级模式仍由 `SpecEditor` 负责。
6. `RecitePane`、`WordsPane`：复用同一编辑器，但保留挖空语法和答案映射，不把 `____` 当成普通分隔线或自动替换。
7. `GradingPane`、记录、收藏、报告、全屏预览等只读入口统一改用新渲染包装，不要求重写页面布局。

## 7. Android 与打印端改造

### 7.1 Android

- 保持原生 View，不引入 WebView。
- `QTextRenderer` 根据 AST 生成段落、标题、列表、引用、表格、图片、代码和分隔线；普通文本走快速路径，含格式时再创建富文本容器。
- 题干、材料、选项、答案、解析、评分要点、讲解和背诵逐页核对，绕过统一入口直接 `TextView.text = raw` 的位置全部列入迁移清单。
- 表格单元格支持行内样式和公式；公式宽度、基线、夜间配色和字号缩放继续由 `MathRenderer`/`SvgFormulaSpan` 处理。
- 图片点击看大图、长按排除选项、材料分屏、手写笔迹锚点和列表复用行为必须保留。
- RecyclerView 重绑时清理旧富文本子 View、取消旧公式回填并校验题目身份，避免公式串题、重复 addView 或旧请求覆盖新文本。
- 纯文本、无标记内容继续走原有 TextView 快速路径，避免所有题目都承担 AST 和多 View 成本。

重点复核现有入口：`QuestionCardBinder`、`MaterialRenderer`、`AnalysisCard`、`QuestionReviewActivity`、`ExamActivity`、`GradingActivity`、`WritingActivity`、`LessonPlayerActivity`、`AiExplainDialog`、`PaperDetailActivity`、`SplitPaneController`、学习/复习 Adapter。

### 7.2 Typst 打印

- AST → 现有 Typst JSON 节点，保留学生/练习/教师三种答案模式、内容指纹和资源权限。
- 表格按统一列数与对齐输出；公式节点继续引用同一公式 key 和预生成 SVG。
- 图片、公式或不支持节点缺失时输出明确占位，不得静默跳过整段题目。
- 若打印布局或节点结构变化，递增模板版本，使旧导出缓存不会误用于新模板；原始文本不变时题目内容指纹仍保持稳定。

## 8. 数据、API 与兼容策略

- 不新增必填字段，不修改 SQLite/服务端表结构，不批量重写现有题目。
- Web 编辑保存的仍是同一个原始字符串；发布、导入导出、云同步、备份恢复自动兼容。
- 公式 key 仍由规范化 TeX、display、渲染器版本、主题和固定输出参数计算，不因 qtext 版本变化而漂移。
- 共享渲染清单可增加 `textContract = "qtext-v1"` 作为诊断信息，但不作为旧客户端的必填条件。
- 答案、关键词和 JSON 规格不做“格式化后保存”，避免输入 `A,C`、`a|b`、评分点或配对 id 时被改变。
- 对存量文本采取“新解析器兼容 + 向量回归 + 真实试卷抽样”的方式；发现高频旧语法时扩展解析器，而不是自动改写用户内容。
- 保留当前工作区已有未提交修改，实施时逐文件读取最新内容并做最小合并，不回滚无关变更。

## 9. 实施顺序

1. **语料与基线**
   - 抽取内置样例、测试试卷和典型导入文本，统计标题、列表、链接、代码、嵌套、表格竖线、公式和图片写法。
   - 为现有 Web/Android/打印行为建立基线快照，标出必须保留与允许修正的差异。
2. **共享契约**
   - 实现 `qtext.mjs`、AST 类型、字段 Profile、诊断与向量。
   - 先覆盖换行、表格公式竖线、转义、未闭合公式、图片顺序和不支持 HTML。
3. **Web 渲染与编辑**
   - `markdown.ts` 切换到共享 AST，保留旧函数签名。
   - 新增 `QTextField`，先接入题干、材料、选项和解析，再覆盖导入、完整度、讲解与背诵。
4. **Android 原生渲染**
   - 增加同向量解析器，逐步替换 `MaterialRenderer`/`AnalysisCard`/选项等入口。
   - 完成表格公式、图片顺序、复用与生命周期修正。
5. **打印与服务端**
   - 用同一 AST 替换 `PaperMarkdownConverter` 的自由 Markdown 解释，补齐诊断和不支持节点占位。
6. **清理与文档**
   - 删除重复工具栏、重复公式保护和已无调用的旧解析分支。
   - 只更新现有 `docs/02-试卷格式规范.md` 与 `docs/17-markdown解析与两端一致性评估.md`，明确 `qtext-v1` 字段边界；不额外新建重复说明文档。

## 10. 验证方案

### 10.1 契约与自动化

- Node：运行 `tools/contracts` 全部测试，确保公式旧向量和新增 qtext 向量通过。
- Web：`pnpm typecheck`、`pnpm test`、`pnpm build`、`pnpm check:style`。
- Android：`:app:testDebugUnitTest`、`:app:assembleDebug`；将 qtext 向量接入 JVM 测试，保留公式契约测试。
- Server：运行 `QBank.Server.ContractTests` 中公式、试卷模型、打印导出和导入相关测试，并构建 Release。
- 对同一输入断言：原始字符串编辑前后不变、AST 一致、表格行列一致、公式 tex/display 一致、图片顺序一致、诊断稳定。
- 安全向量覆盖 `<script>`、事件属性、`javascript:`、data SVG、恶意 TeX、超长公式和表格；确认无脚本执行、路径穿越或命令注入。
- 判分回归覆盖选择、判断、多空填空、关键词评分、配对、排序和 JSON 规格，确认 QText 改造没有改变答案比较。

### 10.2 人工走查

- Web：320/360/768/1280px，浅色/深色；触屏完成插入公式、贴图、切换预览和编辑长表格。
- Android：重点看 320dp 窄屏、平板、横屏、系统字体放大、夜间模式、材料分屏、列表快速滚动、切题旋转和弱网公式回填。
- 打印：理科公式表格、文科长材料、图片、列表、代码/链接样例及学生/练习/教师三种答案模式。
- 无可用 Android 设备时，只报告编译、JVM 测试和已执行的浏览器证据，真机项目明确标记“未验证”，不伪造通过。

## 11. 风险与处理

| 风险 | 处理 |
|---|---|
| 存量文本在新解析器下换行、列表或表格变化 | 先做真实语料基线；保持“单换行即硬换行”等既有事实；差异逐条进向量，不批量改数据 |
| 公式竖线拆坏表格 | 公式、代码、转义竖线在表格切分前作为原子保护，并增加专项向量 |
| Android 复用时公式或图片串题、重复 View | 使用专用富文本容器、题目身份校验、渲染代数和移除清理；加入滚动/重绑测试 |
| 为支持富文本而误改答案或关键词 | 字段 Profile 与判分 Codec 分离；answer-token、keyword-list、json-spec 不经过格式化 |
| 大材料导致输入卡顿 | 折叠卡不渲染预览、预览防抖、仅可见字段工作；保留公式数量/长度限制但不截断原文 |
| 图片各端能力不同 | 语法统一、资源映射分离；缺图明确占位并提示上传，不承诺远程图在所有端可用 |
| 打印端 CommonMark 与客户端差异 | 打印只消费 qtext AST，不再让 Markdig 自行扩展语法；不支持节点显式占位 |
| 工作区已有无关改动被覆盖 | 最小范围编辑、逐文件审查 diff、编译验证；不回滚现有修改 |

## 12. 完成标准

1. 同一份 qtext 向量在 Web、Android、Server 得到相同结构、公式和诊断。
2. Web 所有题目展示编辑入口使用同一组件或明确的专用编辑器，不再各自实现工具栏与预览。
3. Android 所有题目展示入口不再绕过统一渲染而直接暴露 Markdown/LaTeX 源码；失败时仍按约定显示原文。
4. 打印端与屏幕端对同一题目内容不再有各自的 Markdown 解释口径。
5. 保存、同步、导入导出的原始文本可无损往返；答案、关键词和结构化判分数据无变化。
6. 规定的类型检查、单元测试、构建和安全向量通过；未执行的真机与跨平台打印验收如实列出。
