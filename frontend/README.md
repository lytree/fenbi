# Web 编辑与学习端 · V2.X · 教学版

教师 / 管理员 Web 工作台 + Android 学生端；同机构共享教学题库，按教师负责班级授权，不合并学生数据。

## 构建入口与源码结构

`src/main.tsx`（/web/）默认教学工作台，#/editor 为高级编辑器；`src/client-main.tsx`（/client/）学习入口。两入口共同使用 shared/api/server-api、shared/ui/theme、styles、types 等基础模块。

- [src/features/](src/features/README.md)：annotation、exam、learning、editor、lesson、workspace、teaching，按业务归档模型、API、状态、样式。
- [src/components/](src/components/README.md)：editor、exam、learning、grading、records、library、workspace、lesson、system、layout、common 聚合页面组件。
- [src/shared/](src/shared/README.md)：API、公共渲染、主题与视图状态、领域规范及工具。
- src/__tests/：集中回归；特性内 *.spec.ts(x) 仍由 Vitest 自动发现。
- dist/：生成物，中心 Server 构建可写入 ../src/QBank.Server/wwwroot/editor/；不在生成文件中维护源码。

完整分层见 [07 代码结构](../docs/07-代码结构.md)；编辑、练习、预览、解析的行为规范见 [19 Web 端功能](../docs/19-Web端功能设计.md)，不要在页面内重造一套题型渲染。

## 常用命令

```bash
pnpm install --frozen-lockfile  # 首次；锁文件是 pnpm-lock.yaml
pnpm dev           # 启动 Vite 开发服务，调试业务请求时另行连接服务端
pnpm test          # 冒烟 + 材料模式 + 预览同步 + 整页查看 + 题型渲染 + 卷面分章/答题卡 + 笔记
pnpm build         # 产物写进 dist/
WEB_OUT_DIR=../src/QBank.Server/wwwroot/editor pnpm build   # 或直接写进中心服务端静态目录
```

默认构建供 `QBank.Web` 使用。中心服务端需要构建到 `src/QBank.Server/wwwroot/editor/`，详见 [启动说明](../README.md#从源码启动)。

包管理用 **pnpm 12**（`packageManager` 已钉在 `package.json` 里）。
pnpm 10+ 默认拦掉依赖的安装脚本，要在 `pnpm-workspace.yaml` 的白名单里放行：

```yaml
allowBuilds:
  '@parcel/watcher': true
  esbuild: true
```

漏了已装依赖对应的那行，`pnpm install` / `pnpm add` 会以 `ERR_PNPM_IGNORED_BUILDS` 失败
（注意 `pnpm add` 失败时是**静默中断**：先打印 “Already up to date”，版本其实没动）。
**不要**写回 `package.json` 的 `pnpm.onlyBuiltDependencies`——pnpm 12 已经不读它了。

### Vite 8 + vue-jsx 的虚拟模块

Vite 8 换成 rolldown 内核，vue-jsx 注入的 `/vue-jsx/vdom` 这类虚拟 id 在 **vitest** 的
module runner 里会被当成磁盘绝对路径，报 `The argument 'filename' must be a file URL object…
Received 'file:///vue-jsx/vdom'`。`vite.config.ts` 因此用 `resolve.alias` 把这四个 helper id
指向 `@vue-jsx/runtime/dist/*.js`（内容与插件 `load` 返回的同源），`@vue-jsx/runtime` 也就必须
显式留在 `devDependencies` 里。生产构建本身不受影响，删掉这段 alias 只会让 `pnpm test` 挂。

> 构建产物（`src/QBank.Server/wwwroot/editor/index.html` 与 `assets/*`）**要提交**，
> 这样部署端不装 Node 也能直接跑服务端。`node_modules/` 不提交。

## 约束（改代码前先看）

- **不许用模板**：不建 `.vue`、不写 `template` 字符串；组件一律 TSX 渲染函数。
- **不引 UI 库**：按钮、弹层、开关都是自己写的几十行，跟 App 的浅色版式对齐即可。
- **状态只在 `store.ts`**：组件不各自持有业务状态，避免「左边改了右边没变」。
- **数据模型只有一套**：`types.ts` 与 Server 契约（[docs/21](../docs/21-Server端schema与API契约.md)）一一对应，
  改字段两边一起改；`_uid` / `_issues` 是前端临时字段，`serialize()` 时会剥掉。
- **材料逐行重复**是 App 的硬规则：材料只在「材料组头」或「材料模式」的材料编辑区里改，
  两条路径都走 `setGroupMaterial()` 写回组内每一题，不要在单题上散着改（除非点「移出材料组」）。
  材料模式的说明见 [docs/14](../docs/14-材料多题编辑模式.md)。
- **答案解析 / 记录共用一套骨架**：`.pv-head` / `.pv-q` / `.pv-opt` / `.sol-box`（可折叠解析盒），
  颜色只用令牌（`var(--*)`）。记录页**不要再引入自己的固定色**——以前那套粉笔蓝在夜间主题下就是一块白。
- **卷面预览是另一套皮**：`PreviewPane` 的根是 `.ppane.paper`，样式全部挂在 `.paper` 下（章卡 `.pv-chapter`、
  题卡尺寸、48 高一行的选项、32px 圆徽标）；资料题是 `.pp-split`（1180×700，左材料 + 右页签 + 小题流），
  底部 `PaperDock` 是固定条。**别在 `.paper` 外改 `.pv-q` 的尺寸**——解析页与记录页靠原值排版。
- **整卷是一段 innerHTML**：`PreviewPane` 里任何响应式状态都会触发整段重建，页签选中态与两栏滚动位置会丢。
  所以「当前题」只改类名（`markFocus`），答题卡单独拆成 `PaperDock` 组件，重画前用 `onBeforeUpdate`
  记下 `.pp-qs-body` 的 `scrollTop`、重画后还回去。
- **题型也共用一份渲染**：选项、答案宫格、作答区一律走 `qview.ts`（`optionListHtml / gridHtml /
  writeZoneHtml / noteActionHtml`），不要在某一页里另拼一套。单选圆徽标、多选与不定项方徽标、
  判断题 ✓/✗、填空与主观题无选项；答案串 `AC` / `A,C` / `A C` 都按字母拆（`ansSet`）。
- **一则资料带多题是一个组**：解析用 `materialGroupHtml()`（材料卡 + `.pv-subs` 一次拼好），
  记录页用 `materialCardHtml()` 拼材料、外面套 `.pv-group` 和 JSX 小题，卷面预览用 `.pp-split`。别再退回「材料一张卡、
  小题一堆散卡」——组头要写「资料 / 第 N–M 题 / k 小题共用」，收起只收材料正文、小题不动。
- **资料分屏只在整页**：`AnswerPane` 的 `full` 才走 `.pv-split`（照粉笔：左材料 + 右题号页签 + 单题，
  页签切换状态在组件里的 `tabIdx`，宽度在 `matWidth`）；`RecordsPane` 的 `standalone` 用
  `.pv-group.split`（材料钉左、题目全列）。编辑器窄栏永远上下排。
- **笔记可写、记录不可写**：题号行右端的 ✎（`editNote()`）走 `POST /api/note`，按题目 id 直写
  `notes` 表，和 App 共用、不参与发布。解析页 / 记录页有这支笔，**卷面预览没有**（那一页只做校样，
  只留卷面）；要加回来先想清楚它算不算编辑。记录页其它内容仍然只读，别顺手加「改分数」之类的入口。
- **图片尺寸只交给 CSS**：`markdown.ts` 的 `imgTag` **不许**往 `<img>` 上塞内联 `width / max-width`
  （以前那句 `onload="maxWidth = naturalWidth*2"` 就是图片冲出左栏、右半边被裁掉的原因）。
  `.pv-img { max-width:100% }` 一条就够：原图多大就多大，比栏宽就等比收窄。
- **校验 / 版本 / 资源是弹框**：`ui.tool` 记当前开的是哪个，`openTool() / closeTool()` 进出，
  `ToolDialog` 统一渲染；入口在页签条右端（`.tool-tab`，带计数徽标）。别再把它们塞回右栏页签——
  右栏只留答案解析与记录两页，**卷面预览只在整页查看里**。
- **删除不在网页上执行**：`requestDeleteSet()` 只调 `/api/delete/request`，然后每 1.2 秒轮询
  `/api/delete/status`，直到手机点确认 / 拒绝 / 超时。别在前端加「直接删」的调用——
  手机端根本没有那个接口，加了也是 404。
- **版本面板只是存档**：`/api/versions`、`/api/version/restore`、`/api/version/delete`。
  回滚要带当前 `setId`，否则改过名字的组会被回滚到旧标题下、凭空多一组。
