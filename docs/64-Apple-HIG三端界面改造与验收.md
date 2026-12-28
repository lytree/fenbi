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
