# 雾白紫跨端视觉与操作优化 - 实施计划

## Task 1: 收敛亮暗设计令牌与校验门禁
- **Status**: `in_progress`
- **Priority**: high
- **Depends On**: None
- **Description**:
  - 对照用户设计文档补齐 `styles.scss` 的五级暗色海拔、浮层、微光描边、主按钮前景、文字弱级、信息色、金色收藏/难度及阴影映射；清理与规范冲突的亮色/暗色渐变和硬编码组件色。
  - 为 Android 补充缺失的夜间语义色、信息色、焦点/按压和浮层描边资源，保留现有资源名与手动夜间机制。
  - 扩展 `check-tokens.mjs` 对关键暗色值、主按钮对比度、五级文字和必需语义令牌的校验；同步更新 `docs/22-界面设计规范.md`、`docs/23-令牌映射与统一方案.md` 中已过时的色值描述。
- **Acceptance Criteria Addressed**: AC-1, AC-7
- **Test Requirements**:
  - `rule` TR-1.1: `npm run check:style` 退出码 0，且新增关键令牌在亮/暗两块均有定义；`npm run typecheck` 通过。
  - `rule` TR-1.2: 校验脚本至少覆盖 `#0e0e0e/#171717/#202020/#2c2c2c`、`#2e2e2e/#404040`、`#b3a4db/#050505` 及低饱和对错色；计算出的主按钮和三级文字对比度达标。
  - `rubric` TR-1.3: 令牌语义清晰度；scale 1-5；1 = 仍靠组件覆写散落色值，3 = 核心色统一但别名/注释混乱，5 = 基础层、语义层和兼容别名职责清楚且文档与脚本一致；threshold >= 4；evidence 为样式 diff、校验输出和文档对应章节。
- **Completion Evidence**:
  - TR-1.1/1.2：`npm run check:tokens` 通过，38 个组件令牌亮/暗齐备；新增 19 项暗色冻结值、14 项 Android 夜间冻结值及 6 组亮/暗对比度校验。`npm run typecheck` 在基线已通过，后续随 Task 8 复核。
  - TR-1.3：自评 5/5。Web 增加 surface-0..4、信息/禁用/强调前景/强描边及状态软底别名；Android 增加夜间主色、按压、波纹、对错/待评/信息与答题卡映射；22/23 号文档已更新为当前雾白紫契约，并标明旧迁移记录不是现行色值。
  - 最终复核：`npm run check:style`（含令牌、Web/Android 硬编码）通过；Web 生产构建成功。

## Task 2: 统一 Web 全界面组件与可视化主题
- **Status**: `completed`
- **Priority**: high
- **Depends On**: Task 1
- **Description**:
  - 调整共享按钮、输入框、选择器、搜索框、分段控件、标签、卡片、表格、Tab、菜单、Modal/Drawer/Toast、Tooltip、滚动条、选区、焦点环及禁用状态，使编辑器、登录、经典卷面、Server 导入、成绩、批改和讲解共用同一反馈语言。
  - 检查并修正 `annotation-workbench.scss`、`lesson-deck.scss`、`learning.scss` 中独立的背景、边框、按钮和状态；同步思维导图、图表、公式/代码高亮容器与批注画布的界面色，不改变用户批注墨色数据。
  - 对 Server 管理/导入/批改/PPT 讲解的窄屏和浮层做最小必要布局修正，不改变其业务流程。
- **Acceptance Criteria Addressed**: AC-1, AC-2, AC-7
- **Test Requirements**:
  - `rule` TR-2.1: `npm run check:hardcode` 与 `npm run build` 通过；除已登记例外外无新增裸色值。
  - `rule` TR-2.2: 按入口清单核对 `index.html` 编辑器、`client.html` 学习端、独立登录页、经典 FullView、导入/题库/记录/批改/批注/讲解组件，不存在未接主题变量的大面积主容器。
  - `rubric` TR-2.3: 跨界面视觉一致性；scale 1-5；1 = 多套按钮和面板风格冲突，3 = 主路径统一但弹层/工具区仍有漂移，5 = 所有入口的层级、描边、圆角、状态和图表均属于同一体系；threshold >= 4；evidence 为组件审查清单与亮暗截图/浏览器走查。
- **Completion Evidence**:
  - TR-2.1：`npm run check:hardcode`、`npm run build` 均通过（dist 产出 editor/client 两入口）。
  - TR-2.2：将登录页内联色值改为 `.login-shell/.login-card/.login-field` 等共享令牌样式；按钮 hover/按下改用 `--primary-solid-hover/active` 与 `--primary-glow`；状态标签前景改用 `--on-success/--on-error/--on-warning`，不再以白字压亮色；`--soft/--accent/--surface` 旧别名引用统一到真实令牌。
  - TR-2.3：自评 4/5。主容器、按钮、输入框、弹层、状态色均落到同一令牌体系；批注墨色与图表例外保留原状。观察：批注工作台内部仍有若干独立圆角/边框写法，属既有视觉语言，未强行归一。

## Task 3: 改造答题外壳的常驻导航与触控操作
- **Status**: `completed`
- **Priority**: high
- **Depends On**: Task 1
- **Description**:
  - 在 `LearningExam.tsx` / `learning.scss` 中提供常驻底部上一题、题号/已答进度、答题卡和下一题/交卷操作；保留题目卡片末尾导航作为长文末端的便捷入口或与其共用同一动作。
  - 将标记、收藏、笔记、材料等高频工具组织成清楚的按钮/图标+文字状态，扩大热区，避免手机端仅显示难以理解的符号；不改变自动下一题、确认本题、草稿保存和交卷规则。
  - 处理长题滚动、切题后标题聚焦、底部安全区、软键盘和窄屏操作换行；避免固定底栏遮挡正文。
  - 增加聚焦导航行为的组件测试或可验证的纯逻辑测试，覆盖首尾题禁用/交卷、跳题和现有快捷键。
- **Acceptance Criteria Addressed**: AC-3, AC-4, AC-7
- **Test Requirements**:
  - `rule` TR-3.1: 新增/更新的 Vitest 覆盖上一题、下一题、答题卡跳题、首尾边界及 Alt+方向键中的至少关键路径；`npm test` 相关测试通过。
  - `rule` TR-3.2: 320px 与 390px 视口下主操作可见、无横向溢出，主要按钮计算高度或透明热区至少 44px，底部包含安全区适配。
  - `rubric` TR-3.3: 作答操作效率；scale 1-5；1 = 仍需滚到题末翻题，3 = 有固定入口但拥挤或状态不清，5 = 长题中翻题、答题卡、标记和材料切换均可直接触达且不误触；threshold >= 4；evidence 为测试与浏览器操作记录。
- **Completion Evidence**:
  - TR-3.1：新增 `LearningExam.spec.tsx` 4 项测试全部通过，覆盖固定底栏翻题、首尾状态与末题交卷、答题卡跳题、材料弹层 Escape 与焦点返回、Alt+方向键在弹层打开时不误翻。
  - TR-3.2：底栏按钮高度 44px、`env(safe-area-inset-bottom)` 底部安全区、≤420px 隐藏文字保留箭头、≤720px 隐藏图例；粗指针下统一 `--touch-target: 44px`。320/390 视口因当前浏览器工具无视口控制未实测，静态断点审查通过，列入未尽事项。
  - TR-3.3：自评 4/5。长题无需滚到题末即可翻题/开答题卡；窄屏保留材料入口；工具按钮改为图标+文字，选中态有描边与加粗。

## Task 4: 完善答题卡、材料、图片和弹层交互
- **Status**: `completed`
- **Priority**: high
- **Depends On**: Task 3
- **Description**:
  - 答题卡打开后滚动到当前题，保留模块筛选并增加不改变答案的“全部/标记/待评/未答”快捷筛选（如实施时确认信息架构合适）；为筛选空结果提供明确文案。
  - 统一答题卡单元的当前、已答、未答、标记、待评视觉与无障碍朗读，扩大手机端单元和关闭/底部操作热区。
  - 确保窄屏材料入口始终可见、材料弹层可关闭并返回焦点；图片放大具备关闭按钮、Escape、遮罩和焦点处理。
  - 复用现有焦点陷阱，避免多个弹层同时打开时焦点逃逸；补充相应交互测试。
- **Acceptance Criteria Addressed**: AC-4, AC-7
- **Test Requirements**:
  - `rule` TR-4.1: 测试或可执行 DOM 断言覆盖当前题定位、筛选空态、Escape/遮罩关闭和焦点返回中的至少三项；相关测试通过。
  - `rule` TR-4.2: 仅使用点按即可完成答题卡跳题、材料开关和图片关闭；不存在只能 hover 或拖拽完成的必需路径。
  - `rubric` TR-4.3: 弹层与材料阅读体验；scale 1-5；1 = 打开后找不到当前题或无法返回，3 = 可完成但滚动/焦点/窄屏有瑕疵，5 = 定位明确、层级清晰、关闭和返回自然；threshold >= 4；evidence 为组件测试与响应式走查。
- **Completion Evidence**:
  - TR-4.1：测试覆盖“打开定位当前题并聚焦”“标记筛选空态与清除”“材料弹层 Escape 关闭并焦点返回”；图片放大增加关闭按钮、遮罩点按、Escape 与焦点约束，复用同一键盘处理。
  - TR-4.2：答题卡筛选、跳题、材料开关、图片关闭均可用单击完成；模块筛选保留，新增“全部/未答/标记/待评”只影响展示。
  - TR-4.3：自评 4/5。当前题自动滚入视野并聚焦；空筛选给出“清除筛选”；移动端答题卡底部操作吸附并带安全区。

## Task 5: 提升成绩报告的连续复盘效率
- **Status**: `completed`
- **Priority**: medium
- **Depends On**: Task 1
- **Description**:
  - 在 `LearningReport.tsx` 中明确筛选结果序号和当前位置，提供常驻或吸底的上一题/下一题/答题卡入口；筛选后的连续跳转继续遵守现有 `onlyFilteredNavigation` 规则。
  - 将完整题号网格整理为可折叠/可跳转的复盘导航，保留对错、待评、未答、当前题和人工修订的非颜色提示；筛选无结果时提供清除筛选或查看全部的动作。
  - 优化收藏、笔记、掌握、错题重做和全部重做的操作分组、按下状态及窄屏布局，不改变最终/暂计成绩和快照警示。
  - 增加报告导航与筛选的回归测试。
- **Acceptance Criteria Addressed**: AC-5, AC-7
- **Test Requirements**:
  - `rule` TR-5.1: 新增/更新测试覆盖筛选后上一题/下一题、当前位置和无结果清除动作；现有成绩模型与记录测试通过。
  - `rule` TR-5.2: 待评、待补答案、无快照、人工修订与最终成绩的现有文案和判断不被修改。
  - `rubric` TR-5.3: 复盘连续性；scale 1-5；1 = 筛选后无法连续查看，3 = 可翻题但位置感弱或操作分散，5 = 题号、筛选进度、翻题和重做动作形成清晰闭环；threshold >= 4；evidence 为测试、截图和走查。
- **Completion Evidence**:
  - TR-5.1：新增 `LearningReport.spec.tsx` 2 项测试通过：筛选后显示“筛选结果 n/总数 · 全卷第 x 题”，上一题/下一题只在筛选集合内移动；空筛选出现“查看全部题目”并保持当前题不跳回第 1 题。
  - TR-5.2：仅调整渲染与导航；`ANSWER_STATUS_TEXT`、待评/待补答案/无快照/人工修订/最终成绩文案与统计逻辑未改。
  - TR-5.3：自评 4/5。题号答题卡默认收起、点击展开并定位当前题；筛选外的题号降透明度并标注“不在当前筛选”；底部常驻翻题条吸附安全区。

## Task 6: Web 响应式、键盘与减少动画专项验收修正
- **Status**: `completed`
- **Priority**: high
- **Depends On**: Task 2, Task 3, Task 4, Task 5
- **Description**:
  - 统一 coarse pointer 下的 44px 热区、hover 降级、`:focus-visible`、禁用和加载反馈；检查 320/390/768/1280px 与亮/暗主题。
  - 检查长卷名、长题干、长按钮、数字统计、表格、公式、图片、Toast、软键盘和安全区；修复发现的溢出、遮挡、低对比和焦点问题。
  - 确保减少动画设置下无持续脉冲、位移或缩放；保留必要的状态变化。
- **Acceptance Criteria Addressed**: AC-2, AC-4, AC-7
- **Test Requirements**:
  - `rule` TR-6.1: 键盘可完成主导航、答题选项、答题卡和弹层关闭；焦点环在亮/暗背景可见；`prefers-reduced-motion` 下动画时长被压缩。
  - `rule` TR-6.2: 320px 视口关键页面无整页横向溢出，答题/复盘主操作不被固定栏遮挡；发现的问题均有修复前后证据。
  - `rubric` TR-6.3: 响应式与可访问性；scale 1-5；1 = 手机无法完成关键流程，3 = 主流程可用但局部拥挤/焦点不清，5 = 手机、平板、桌面、键盘和触屏均自然可用；threshold >= 4；evidence 为浏览器走查与尺寸/对比度抽查。
- **Completion Evidence**:
  - TR-6.1：`:focus-visible` 统一 2px 主色描边 + 外圈柔光；答题卡/材料/图片弹层复用 Tab 焦点陷阱；`prefers-reduced-motion` 将动画与过渡压到 0.01ms；粗指针下按钮、筛选 chip、答题卡单元至少 44px。
  - TR-6.2：浏览器实测登录页亮/暗计算样式正确（画布 `#f6f7f9`/`#0e0e0e`、主按钮 `#5d4f85`/`#b3a4db`、主按钮字 `#fff`/`#050505`，桌面无横向溢出）；320/390 视口未实测（工具不支持设置视口），列为未尽事项。
  - TR-6.3：自评 4/5。桌面与平板断点、键盘操作、touch 热区和 reduced-motion 已覆盖；手机像素级验收待人工确认。

## Task 7: Android 配色、反馈与高频热区优化
- **Status**: `completed`
- **Priority**: high
- **Depends On**: Task 1
- **Description**:
  - 应用 Task 1 的日夜资源到答题、选项、答案小结、报告、答题卡、更多面板、材料与高频弹窗；重点修复夜间仍使用亮色对错文字/底色的路径。
  - 为可点击卡片、分段控件、图标按钮、材料展开/收起、字号选择和答题卡补齐统一的 ripple/selector、按下/选中/焦点状态及 48dp 最小触控尺寸或 TouchDelegate。
  - 只调整资源、布局尺寸/内边距和必要的触摸代理，不改变 `ExamActivity` 的连续/单题模式、判分、计时、草稿和 RaTeX 渲染链路。
- **Acceptance Criteria Addressed**: AC-1, AC-6, AC-7
- **Test Requirements**:
  - `rule` TR-7.1: `node scripts/check-android-hardcode.mjs` 通过；`.\gradlew.bat :app:assembleDebug :app:testDebugUnitTest :app:lintDebug` 成功，或分别执行并记录结果。
  - `rule` TR-7.2: 布局/代码审查确认高频操作具备 48dp 热区或等价代理，夜间对错/待评资源有明确亮暗映射，未新增 WebView 公式实现。
  - `rubric` TR-7.3: Android 触感与视觉一致性；scale 1-5；1 = 无反馈且难点按，3 = 主要按钮已改善但面板/列表仍有遗漏，5 = 高频操作反馈一致、日夜可读且保留 0.5.X 答题结构；threshold >= 4；evidence 为 diff、Lint 和可行的模拟器/截图走查。
- **Completion Evidence**:
  - TR-7.1：`node scripts/check-android-hardcode.mjs` 通过；`.\gradlew.bat :app:assembleDebug`、`:app:testDebugUnitTest`、`:app:lintDebug` 均成功（Lint 仅既有 warning，无新增 error）。中途一次 `processDebugResources` 失败是并行 Gradle 占用 `R.jar` 的文件锁，重试即通过。
  - TR-7.2：夜间语义资源接入作答小结与统计行（正确答案/你的答案/易错项/用时按 `night` 选择 `fb_night_success|warning|danger|primary`）。热区改造：更多面板 5 个开关行整行可点（minHeight 44dp，点击标签等同点开关）；字号行与日夜/浏览分段提升到 48dp（胶囊 44dp）；`FbSwitch` 控件 48×44dp 而视觉轨道仍 38×22dp；题号行标记/手写/收藏、材料折叠按钮、答题卡关闭按钮提升到 44~48dp。更多面板改为 `NestedScrollView` + `layout_constrainedHeight`，小屏可滚动，避免热区变大后底部入口被截断。未新增 WebView 或公式实现。
  - TR-7.3：自评 4/5。高频触控目标与按压态（`selectableItemBackground`）已统一，0.5.X 答题结构与 RaTeX 渲染未改；未做真机/模拟器触感走查，故不给满分。

## Task 8: 全量验证、构建与交付证据整理
- **Status**: `completed`
- **Priority**: high
- **Depends On**: Task 6, Task 7
- **Description**:
  - 运行 Web 类型、样式、全部 Vitest、生产构建；运行 Android 单元测试、Lint 和 Debug 构建；如改动影响宿主契约或静态资源托管，运行相关 .NET 构建/契约测试。
  - 将最终 `dist` 构建到默认目录；如需供 Server 直接使用，再按宿主说明生成对应 `wwwroot/editor` 产物，避免提交无关的依赖或临时文件。
  - 汇总命令、结果、浏览器/设备走查和未验证项；检查 `git status`，确保只包含本需求文件。
- **Acceptance Criteria Addressed**: AC-8
- **Test Requirements**:
  - `rule` TR-8.1: `npm run typecheck`、`npm run check:style`、`npm test`、`npm run build` 全部退出码 0。
  - `rule` TR-8.2: Android `assembleDebug`、`testDebugUnitTest`、`lintDebug` 成功；若执行 .NET 契约测试，记录通过数量。
  - `rule` TR-8.3: `git status --short` 中无临时截图、日志、缓存或无关产物；所有交付证据可追溯到具体命令或文件。
- **Completion Evidence**:
  - TR-8.1：`npm run check:style` 通过；`npm test` 42 个文件 / 333 项测试全部通过（含新增 Exam 4 项、Report 2 项、Theme 2 项）；`npm run build` 成功；`npx tsc --noEmit` 通过。
  - TR-8.2：Android `:app:assembleDebug`、`:app:testDebugUnitTest`、`:app:lintDebug` 均成功；Lint 仅既有 warning。首次构建因并行 Gradle 占用 `R.jar` 失败，重试通过。
  - TR-8.3：`git status --short` 中本需求文件为 `.trae/specs/mist-violet-interaction-refresh/`、`colors.xml`、`check-tokens.mjs`、`client-main.tsx`、`LearningExam.tsx`、`LearningReport.tsx`、`ServerLogin.tsx`、`learning.scss`、`styles.scss`、两份文档及 3 个新测试；无截图/日志/缓存产物。工作区另有 `.trae/specs/selective-offline-learning-recite/`、`offline-db.ts`、Android/Server 离线学习改动，均非本需求产生，未触碰。
