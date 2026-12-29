# 64 三端 Apple HIG 界面改造与验收（V1.X）

## 范围与设计基线

- 2026-12-28 用户确认三份 Apple HIG 完整 HTML 设计稿后开始实现：Android 48 个、学习 Web 41 个、后台编辑及讲解 48 个功能视图。HTML 是合成示例与视觉规范，不是产品路由或业务实现。
- 保留现有导航、按钮位置、权限、题库、数据、试卷级批注、同步协议、判分及实际业务逻辑。学习端保持原四项主导航，专项入口及能力门控按实际代码；后台保留紧凑顶部导航和编辑区；讲解保持原左侧管理 / 中部授课 / 右侧翻页控制组。
- 本轮只修改本地 V1.X 工作树（含此前尚未提交的 UI 改动），不升级 V2.X，不提交、推送、发布或替换正式服务；不操作真实 PostgreSQL 或学习记录、付费 AI、MuMu 0 号。

## 共用视觉变量

| 语义 | 浅色 | 深色 |
|---|---|---|
| 页面 | `#F2F2F6` | `#1B1B1F` |
| 内容/材料面 | `#FFFFFF` | `#242429` |
| 分屏题区 | `#F2F2F6` | `#202025` |
| 正文 | `#222228` | `#E6E5E9` |
| 次级文字 | `#5D5D67` | `#B8B6BF` |
| 主要按钮 | `#E2D7F5` / `#3D2B60` | `#C6B4EE` / `#241B35` |
| 正确 | `#E7F2EC` / `#21654C` | `#293730` / `#B0CBBB` |
| 错误 | `#F7E9ED` / `#9B4354` | `#372D32` / `#D4AEB4` |

深色正确/错误文字对背景对比度约 7.19:1 / 6.64:1。保留状态文字与边框，不依赖颜色区分。图标提供 title/aria-label/contentDescription，重要且有歧义的操作仍保留文字；触屏目标至少 44，桌面常用紧凑控件 28–34px，表格目标 34–36px（实测样本 36.5px）。不新增 UI 框架或外部字体依赖。

## 实施覆盖

| 端 | 本轮实现 |
|---|---|
| Android | 原生 light/night 资源与共享组件、QuestionCardBinder/AnswerBlock/SplitPaneController、MaterialRenderer、InkToolbarController、答题/解析布局；正确、本人答案和已有逐题用时同行，材料弹出/收起图标、题干及笔记对比度。学习中心/试卷/专项/申论/设置等通过原主题、卡片、表单覆盖，不新增业务。 |
| 学习 Web | 共享令牌与 learner 专用样式，原位练习/模拟、答题卡、复习、成绩、专项、备份等常用图标；深色分屏独立表面与柔和答案行。Web 历史 DTO 不提供逐题用时，同行显示真实得分而不拟造时间，报告保留真实整场用时。 |
| 编辑 Web | 原 Vue TSX 组件复用；编辑器样式适配文件仍沿用旧导入路径 `shared/ui/ant-design.scss`，内部采用 Apple HIG compact；题库/归档/草稿/树形目录、工作集、题干与材料、编辑工具、选项及行末操作、共享表格/面板/对话框密度统一。管理端预览不恢复试答。 |
| 讲解与辅助 | 现有 AnnotationWorkbench / LectureQuickTools / LessonEditor / SlideFrame / TeachingAids 视觉适配，图标与原事件绑定保留；整卷、白板、分页、黑屏、撤销、导出与原墨迹数据不变。深色白板展示通过独立 CSS 变量与显示滤镜提升墨迹可见性；PNG 导出仍用原始画布与固定纸面，当前题页截图保留所见。 |
| Windows PPT 助手 | 已有 Win32/NativeAOT 透明独立工具、原有图标与交互穿透机制保持；WPS/Office 实际放映职责不改；Windows 学习壳原生控件主题统一。管理端原生 Avalonia 不属于这三份设计稿，保持上轮独立配色。 |

主要源文件：`frontend/src/styles.scss`、`features/learning/learning-center.scss` / `learning-redesign.scss`、`components/learning/LearnerIcon.tsx`、`components/editor/EditorActionIcon.tsx`、`shared/ui/ant-design.scss`、`features/annotation/annotation-workbench.scss`、`LectureStageIcon.tsx`；Android `app/src/main/res/values/{colors,dimens,styles}.xml`、`values-night/theme.xml`、共享答题/解析组件；`src/QBank.Desktop/DesktopPalette.cs`。导图使用低饱和分支类别色。

## 验收（合成数据，隔离环境）

- Web 完整测试 **833 passed / 1 skipped**，122 个文件通过，1 个既有跳过；TypeScript、Web 硬编码守卫及 Vite 独立目录构建通过。新增根令牌对比度和讲解图标回归；末次导图、辅助工具及课件槽位专项 56/56。
- 编辑端专项 43/43、学习端专项 93/93。真实 Edge 学习端 9 项通过；编辑、讲解 10 项通过（1440px 和 390px、搜索及编辑图标 28px、行高 36.5px、三组原位、白板按钮同排）。实际显示材料 #242429、题区 #202025、正确 #293730、错误 #372D32；白板画布深色显示，原黑色笔迹像素仍为 [17,24,39,255]，导出纸面 #FFFFFF；所有真实浏览器测试均在独立 localhost 合成夹具，零外部、正式服务写入请求、JS 运行时错误或页面横向溢出。
- Android 506/506 JVM（117 suites，0 失败/错误/跳过）；标准 Debug 与 AndroidTest 编译成功。MuMu1 Android15 独立应用包 3/3：深色分屏两个用例、学习按钮/弹窗浅深双主题。实际深色分屏验证材料面题区色、正确/错误、逐题时间同行、笔记标签 #B8B6BF、原有分屏滚动和布局。MuMu1 恢复旋转设置并关闭；MuMu0 未操作。标准 Debug APK SHA256 `8355FF4A3E24026CE8141FB2ECB331598BB05355FA300E52B2DACAF7775C4F10`。
- Windows 桌面构建 0 警告/错误；NativeAOT PPT 独立发布构建成功、原模型 22 项、UI 40 项、四张实际透明层 PNG alpha 验证通过。实际 Windows WebView2 学习壳合成测试 3/3（原生重试按钮、浅色与深色动作），真实 WPS/Office 放映未重新执行。

## 余项与上线边界

共享组件覆盖全部现存模块的主题密度与语义，但本轮不声称 137 个概念设计状态逐一像素验收。后续应补能力门控下的申论原稿/批改/受控恢复、各专项状态、真机多尺寸及高对比验收；不从设计稿示例凭空新增按钮或业务。未发布、未部署；正式 8787 / 用户 PostgreSQL、真实数据以及 MuMu0 不受本轮变更影响。


## v1.12.0 解析选项修订（2026-12-28）

用户追加要求：正确与错误仅限选项字母徽标着色。Android 共用 QuestionCardBinder 与 Web 共用 pv-opt 的解析行均使用普通中性背景、边框及文字；提示文字中性，徽标保留语义颜色，未揭晓时正常作答选中与排除仍保持原样，不改变判分或记录。真实 Edge 用合成分屏记录验证深色同为 #29292F、浅色同为 #F6F6F9，徽标实际颜色不同，正文、外框及状态标签同色；390px 无横向溢出，零 JS 异常、零正式请求。Web 50 项专项、TypeScript、样式守护和生产构建通过；Android PracticeLayoutTest 与 LearningPaletteTest 共 13 项通过、Debug 与 AndroidTest 构建通过。本轮徽标修订尚未重跑真实 MuMu1；前述 MuMu1 是 v1.11.6 的三端基础验收。


## 2026-12-29：编辑端独立整卷预览

- 当前试卷工作范围栏新增「整卷预览」，不挤占原「学习预览」、讲题及其他功能。以原生全屏只读视图展示当前工作表全部启用题；保留当前工作台 DOM、筛选条件、题目焦点、编辑位置和本机草稿，无须发布或重新加载。
- 复用 PreviewPane、paperRows、PaperDock 和现有题面渲染（材料、Markdown、公式、图片及各题型）。默认单栏，允许切换材料分屏；章节、题号顺序与真实学习卷保持一致，隐藏题不显示并提示数量。题号导航只影响预览内部焦点及滚动；不产生作答或评分记录。
- 已发布卷可通过「正式版」独立新标签打开原 FullView 路由及 A4 打印/PDF；未发布卷不出现该链接。草稿预览不发发布或导出请求。返回编辑器、Esc、主题切换及触屏操作沿用现有组件；Esc 先关闭题号板，编辑快捷键在全屏预览期间隔离。
- 验收：隔离合成数据的实际 Edge 13/13（1440×900 深浅主题、390×844 触屏、12 题中 1 题隐藏、共享材料一次、单栏/分屏、题号滚动、快捷键隔离、Esc 返回焦点、草稿与编辑状态不变、零外部请求/JS 异常/预览写入）。Web 专项 81/81，末次修订复验 59/59，全量 835 passed / 1 既有 skipped（122 文件通过），TypeScript、样式守护和 Vite 生产构建通过。仅 Web 本地工作树修改，不依赖新组件库；未经授权不提交、不推送、不热部署正式服务。

## 2026-12-29：Android 无卡片选项统一

- 普通作答、左右分屏和解析均复用现有 QuestionCardBinder 与 item_option.xml：整行透明，只保留按压水波纹；字母徽标为空心、当前主题实心蓝、正确实心绿、错误实心红。多选保留圆角方形与单选/判断区分。正文与背景不随选择或判分改变，已有长按排除和 TalkBack 状态不变。
- 私有混合卷客观题迁移到同一个 ItemOptionBinding、共用行尺寸、判断题显示标记及徽标状态渲染，不再使用 MaterialButton 卡片；保留冻结的 A/B/C 或 T/F 原键、同步/持久化/原稿/交卷门控与禁用状态。
- Android 采用参考稿专用徽标色：浅色 #087B69 / #C13E4E，深色 #286E61 / #A03E49，结果白字；保留更高对比度的原 Android 空心边线。只变徽标，不改变摘要、图表和全局语义令牌。
- 当前 JVM 专项 17/17（PracticeLayoutTest 11、PrivateObjectiveOptionsTest 2、PrivateMixedPracticeRulesTest 2、LearningPaletteTest 2），AndroidTest Kotlin 编译通过。原生混合卷仪器测试选择器改为稳定的原始 key 和 isSelected，而不依赖旧显示文字；尚未重跑实际 MuMu1 流程。无正式数据或 8787 变更，不安装 APK、不发布。

### 同步学习 Web 与桌面学习壳

- 作答选项、即时解析与报告复盘使用统一的无卡片选项样式：34px 字母徽标、最小 44px 行、整行点击及键盘焦点不变；多选方角、判断勾叉。正确/错误只改变实心标记，不为正文和行底染色，删除重复的右侧提示文字并保留读屏标签。固定打印、编辑和非选择题业务逻辑不改。
- 原生与 Web 使用同一徽标结果色（浅色 #087B69/#C13E4E，深色 #286E61/#A03E49），保留原 Android 高对比描边 #76767F/#8D8D96，Web 新徽标同步使用。对比度回归不更改全局成功、错误语义色。
- Android 完整 JVM 511 项、Debug 构建及 AndroidTest Kotlin 编译通过（本轮先于试卷目录变更）；Web 选项相关专项 61/61、TypeScript 与双端硬编码守卫通过。实际 Edge 以隔离合成作答/解析数据验证 1440px、390px 与双主题共 8/8，透明行底、正误填充、正文、尺寸、读屏属性均正确，零 JS 异常、无外部网络。未运行真实 MuMu1 联合链路。

### v1.12.4 练习试卷目录（参考图）

- 原生 PaperTreeAdapter 和学习 Web LearningLibrary 继续显示原套卷及试卷层级，使用统一表面上的平铺行、独立圆形展开图标、标题下五段弧形进度及真实数字。保留筛选、下载、继续、练习/模考、报告、展开结构等原有功能；不新建题库、目录或数据。
- Android 保留原「已练」记录来源与本地可用题数规则；Web 单卷标识最近作答，套卷仅在完整及可比较的记录范围内显示最近作答汇总；缺失或不完整的数据不造数，已确认无记录才显示零进度。五段弧仅表示真实比例，不代表推断掌握等级。
- Android 目录专项 7/7，最终完整 JVM 511/511（118 suites、0 失败/错误/跳过）、Debug 构建和 AndroidTest Kotlin 编译通过。Web 目录专项 24/24、TypeScript 和硬编码守卫通过；实际 Edge 合成题库 390/1440 × 双主题 4/4，验证目录折叠、缩进、搜索、进度与继续入口、无横溢及异常、零外部/业务请求。MuMu1 真实设备验收仍待后续，未操作 MuMu0、未部署正式 8787。

- v1.12.4 最终 Web 全量：846 passed / 1 既有 skipped，123 文件通过，1 个跳过。最终 Web TypeScript / 双端硬编码守卫与 Vite 独立输出构建通过；两端合成 Edge 选项 8/8、目录 4/4。Android 最终 511/511、Debug 构建、本轮 AndroidTest Kotlin 编译均通过；新版本正式发布由 GitHub Release 流水线验证，未直接替换本机正式服务。


## 2026-12-30 05:30 任务二 · 第一阶段

基线 V1.X 2e625b5，独立本地分支 qa/v1x-380-109。仅改仪器测试和验收记录，保留 v1.12.4 正式版本。本节所有路径相对项目根目录，原始证据在本机 .screenshots/qa380/。

- CI #380 两处失败在全新 Android 14 API 34 x86_64 Pixel 4 AVD 复现，qa380-before.txt 为 2/2 失败。分屏深色正确徽标实际 #286E61，原断言 #9AD5AC。记录分页在启动时断言 nav_records，尚未进入记录页。149d535 将正确、错误徽标改验 #286E61、#A03E49 和白字，保留透明行、正文、材料和滚动检查。分页经底栏进入学习，点击 segRecords，等待 RecordAdapter，核验首批 20 条和尾行，再滑动追加，合成时间固定当日中午。未改试卷首屏和业务分页。
- 两类定向 API 34 5/5（qa380-target.txt）。MuMuManager 确认 index 1、is_main=false、Fenbi-QA-AutoAdvance、127.0.0.1:16416。隔离副本仅调整 applicationId 为 com.lytree.qbank.qa380，MuMu1 Android 15 两类 5/5（mumu1.json、mumu1.txt）。已关闭本轮启动的 MuMu1，未操作 MuMu0。独立 API 34 视觉测试另跑 2/2（visual.txt）。
- Pixel 4 直接运行仪器时，首轮百题切换 P95 522 ms，单独复跑 269 ms，后续全量 251、468 ms。两次超出 300 ms，未放宽门槛。第二轮另复现 DraftStrictModeTest 在已保存单题模式下等待多题顶部交卷按钮超时。7b3e76b 显式启用多题，结束恢复原偏好，原 5000 字及交卷断言保留。单测 1/1，browse-before.txt 与 browse-after.txt 均为 false。
- 最终在全新 Pixel 5 API 34 default x86_64，1080×2340、关闭动画，单设备运行 gradlew.bat --offline --no-daemon --stacktrace connectedDebugAndroidTest，3m27s 成功。TEST-fenbiQA380Pixel5(AVD) - 14-_app-.xml 按类名和方法去重 148 项，82 通过、66 原有条件跳过、0 失败、0 错误。目标两类及草稿共 6 项无跳过。按 XML 计数，Gradle 控制台显示 214。pixel5-runner.log 百题 P50 83 ms、P95 265 ms、最大 545 ms，strictViolations=0。先前性能波动仍需跟踪，未重跑远程 CI。
- Edge 工程组件学习选项 8/8、目录 4/4，390 和 1440 双主题，详见 qa380-edge.txt、qa380-catalog.txt。附加截图库运行一次在选中等待处失败，增加截图脚本等待后复测 8/8（actual-badge.log、actual-badge2.log）。未改工程业务和原测试脚本。
- [109 个唯一 ID 与源码入口、逐页证据和局部像素差值](64-fenbi-109.md)。完整同条件整页通过 0、确认待修 0、未实测 109。设计双主题 218 张，实际 Android 19 张、Edge 组件 12 张及徽标裁图 12 张。现有数据只支持局部结论。仍需统一题目、尺寸、主题、字号和 DPI，补全真实业务导航、WebView2、Win32 WPS/Office、管理端和逐页差分。未触碰正式 8787、正式数据库、付费 AI 或模板增量。
