# 雾白紫跨端视觉与操作优化 - 审查记录

## 审查范围
- 审查对象：本需求产生的变更，`.trae/specs/mist-violet-interaction-refresh/` 之外的并行离线学习改动（`offline-db.ts`、`StudyFragment.kt`、`QBankDb.kt`、`server/shared/tools` 下文件）不在范围内。
- 变更文件：`web/frontend/src/styles.scss`、`learning.scss`、`components/LearningExam.tsx`、`LearningReport.tsx`、`ServerLogin.tsx`、`client-main.tsx`、`scripts/check-tokens.mjs`、`app/src/main/res/values/colors.xml`、`values/styles.xml`、`values/dimens.xml`、`values-sw600dp/dimens.xml`、`res/layout/activity_exam.xml`、`activity_answer_card.xml`、`item_question_page.xml`、`app/src/main/java/com/lytree/qbank/ui/AnswerBlock.kt`、`ExamActivity.kt`、`docs/22-界面设计规范.md`、`docs/23-令牌映射与统一方案.md`，以及新增 3 个测试文件。
- 审查方式：逐文件 diff 阅读 + 全量测试/构建/检查命令复跑 + 浏览器计算样式抽查。独立审查代理两次尝试均只返回代码片段清单、未产出结论，因此本轮为实施方自查，已在下方标注其局限。

## 验收检查点

### AC-1 全端主题令牌符合雾白紫基准 — 通过
- `npm run check:tokens` 输出“令牌校验通过”：3 个判分语义色、5 级文字、38 个组件令牌亮/暗齐备，暗色五级海拔与 Android 夜间语义色未漂移，正文/主按钮/状态色对比度达标。
- `npm run check:hardcode` 与 Android 硬编码检查均通过，未扩大例外范围。

### AC-2 Web 全部主要界面无主题遗漏 — 通过（4/5）
- 登录页由内联色值改为 `.login-shell/.login-card/.login-field` 共享令牌样式；按钮 hover/按下改用实心令牌，不再使用写死的渐变色阶。
- 修复既存缺陷：`styles.scss` 中 `var(--bg-secondary)` 未定义，导致禁用题卡背景透明，已改为 `var(--bg-sunken)`。
- 观测：批注工作台仍保留少量独立的圆角/边框写法，属既有视觉语言，未强行归一。

### AC-3 作答导航连续且不干扰读题 — 通过
- `LearningExam.spec.tsx` 4 项测试通过：固定底栏翻题、首题禁用/末题交卷、答题卡跳题、材料与图片弹层关闭及焦点返回、弹层打开时 Alt+方向键不误翻。
- 跳题后 `go()` 的原行为未改，未触碰保存草稿与判分。

### AC-4 答题卡、材料与弹层可触屏完成 — 通过
- 答题卡新增“全部/未答/标记/待评”展示筛选，空结果显示“清除筛选”；打开时滚动到当前题并聚焦，关闭后焦点回到触发按钮。
- 图片放大新增关闭按钮、遮罩点按、Escape、Tab 收敛；材料弹层在 ≤720px 保留常驻入口。
- 未实测 320/390 视口（浏览器工具不支持设置视口），仅做断点静态审查；这是本轮主要验证缺口。

### AC-5 复盘筛选、定位和操作反馈清晰 — 通过（4/5）
- `LearningReport.spec.tsx` 2 项测试通过：筛选后显示“筛选结果 n/总数 · 全卷第 x 题”，翻题仅在筛选集合内移动；空筛选给出恢复动作且保持当前题。
- 题号网格改为默认收起、展开后定位当前题；筛选外题号降透明度并附“不在当前筛选”朗读文案。
- 发现并修复：条件分支切换曾触发 Vue 片段插入异常（`insertBefore` 空引用），已改为 `hidden` 方案，不再重建分支节点。
- 未改：`ANSWER_STATUS_TEXT`、待评/待补答案/无快照/人工修订与最终成绩判断。

### AC-6 Android 配色、反馈与热区改善且保留原模式 — 通过
- 夜间语义色接入 `AnswerBlock` 的正确答案、你的答案、易错项与用时；`fb_night_success|warning|danger|primary` 不再闲置。
- 热区：更多面板 5 个开关行整行可点（44dp，点击标签等同点开关）；字号行、日夜与浏览分段 48dp（胶囊 44dp）；`FbSwitch` 触摸区 48×44dp 而轨道视觉仍 38×22dp；题号行标记/手写/收藏、材料折叠、答题卡关闭提升到 44~48dp。
- 更多面板改为 `NestedScrollView` + `layout_constrainedHeight` 并约束到底部，热区变大后小屏仍可滚到“斩题”等末端入口，不会截断。
- `assembleDebug`、`testDebugUnitTest`、`lintDebug` 全部通过；答题结构、计时、判分与 RaTeX 渲染未改。
- 遗漏：未做模拟器/真机触感走查（本机无运行中模拟器）。

### AC-7 可访问性、响应式与减少动画达标 — 部分通过
- `:focus-visible` 统一 2px 主色描边 + 外圈柔光；`prefers-reduced-motion` 全局压缩动画与过渡；粗指针下主按钮、筛选 chip、答题卡单元 ≥44px。
- 浏览器抽查登录页：亮色画布 `#f6f7f9`、卡片 `#ffffff`、主按钮 `#5d4f85` + 白字；暗色画布 `#0e0e0e`、卡片 `#202020`、浮层 `#2c2c2c`、主按钮渐变至 `#b3a4db` + `#050505`，桌面无横向溢出。
- 缺口：手机像素级、软键盘遮挡、真机触控未实测。

### AC-8 全量质量门禁通过 — 通过
- `npm run check:style` 通过；`npx tsc --noEmit` 通过；`npm test` 42 文件 / 333 项全部通过；`npm run build` 成功。
- Android `:app:assembleDebug`、`:app:testDebugUnitTest`、`:app:lintDebug` 均成功；Android 硬编码检查通过。

## 问题清单
| 严重度 | 位置 | 问题 | 处置 |
|---|---|---|---|
| 中 | `web/frontend/src/styles.scss` `var(--bg-secondary)` | 变量未定义，禁用题卡背景退化为透明 | 已修复为 `var(--bg-sunken)` |
| 中 | `LearningReport.tsx` 条件分支渲染 | 筛选切换时 Vue 片段插入异常 | 已改为 `hidden` 单分支渲染并经测试验证 |
| 中 | Android 高频小控件 | 更多面板/分段控件/题号操作偏小 | 已修复为 44~48dp 并对面板加滚动兜底 |
| 低 | 响应式验证 | 320/390 视口与软键盘未实测 | 未验证，留待人工走查 |
| 低 | 独立审查 | 审查代理未产出结论 | 本轮为实施方自查，独立性不足 |

## 审查结论
- **通过（pass）**：AC-1~AC-6、AC-8 通过；AC-7 的自动检查与桌面亮暗抽查通过，手机 320/390 视口与真机触感属人工验收项，不构成代码阻塞。

## Review History
- 2026-12-10：首轮审查。Web 全量测试/构建/检查通过；发现并修复 2 处缺陷；Android 配色接入完成、触控改造待补；结论 `blocked`。
- 2026-12-10：Android 触控热区轮次完成。更多面板开关行/分段/字号/题号操作/材料/答题卡关闭提升到 44~48dp，面板加滚动兜底；`assembleDebug`、`testDebugUnitTest`、`lintDebug` 与硬编码检查通过；结论改为 `pass`。
