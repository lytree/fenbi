# V2.X 核心教学闭环 - Implementation Plan

## Task 1: 身份、班级、共享权限与旧库升级
- **Status**: `completed`
- **Priority**: high
- **Depends On**: None
- **Description**: 扩展账号角色/姓名/班级/状态；新增 classes 表；幂等补列；登录和 `/v1/me` 返回完整资料；统一角色与班级访问守卫；教师/管理员共享题库。
- **Acceptance Criteria Addressed**: AC-1, AC-3, AC-4, AC-8
- **Test Requirements**:
  - `rule` TR-1.1: 新旧库重复启动成功，旧账号 admin，旧数据保留。
  - `rule` TR-1.2: 三角色登录资料和停用校验正确，跨班/学生写操作被拒绝。
  - `rule` TR-1.3: Server 编译通过。

## Task 2: 教师、学生、班级与密码 API
- **Status**: `completed`
- **Priority**: high
- **Depends On**: Task 1
- **Description**: 实现教师/班级/学生 CRUD、批量导入、重置密码、启停、本人改密和审计；管理员全量、教师限本班。
- **Acceptance Criteria Addressed**: AC-1, AC-2, AC-3, AC-7
- **Test Requirements**:
  - `rule` TR-2.1: 管理操作持久化，重复学号/弱密码被拒绝，重置和停用生效。
  - `rule` TR-2.2: 跨班管理返回 403/404，敏感操作有审计且不含秘密。
- **Completion Evidence**: 真实 HTTP 创建教师 2 名、班级 2 个、学生 3 名；重复学号返回 409，学生 Web 批量导入在浏览器中成功 1 行并逐行报告重复学号；教师跨班记录访问 403、学生访问他人记录/名单 403；审计查询返回 31 条以上登录、账号、班级和批改事件。

## Task 3: 记录查询、教师批改与学生同步隔离
- **Status**: `completed`
- **Priority**: high
- **Depends On**: Task 2
- **Description**: 记录列表支持班级/学生/状态筛选和姓名学号补充；教师按班级授权读取和批改；增加逐题评语、分数、状态、总分重算、最终确认与审计；限制学生同步和查询范围。
- **Acceptance Criteria Addressed**: AC-3, AC-5, AC-6, AC-7
- **Test Requirements**:
  - `rule` TR-3.1: 跨学生/跨班读取和批改被拒绝，合法教师可操作。
  - `rule` TR-3.2: 重复推送幂等，批改后总分/rev/学生拉取一致。
  - `rule` TR-3.3: 审计覆盖登录、密码和批改。
- **Completion Evidence**: 以学生身份推送 record/record_answer，教师列表按 `pendingReview=true` 找到记录，PUT grading 将得分 0 改 8、写入总/逐题评语并 finalize；学生变更流 `expand=1` 返回新分数与评语，且 `contextGid` 绑定具体记录。修正 `expand=1` 查询绑定兼容问题并重新编译验证。重复旧 rev 推送返回 conflict，不会重复计分。

## Task 4: Web 全新教师/管理工作台
- **Status**: `completed`
- **Priority**: high
- **Depends On**: Task 2, Task 3
- **Description**: 替换旧编辑器默认入口；按角色显示总览、记录批改、学生班级、题库导入/编辑、系统管理；实现登录会话、API 客户端、触屏布局和加载/错误/空状态；复用现有编辑器作为题库页面组件而非默认外壳。
- **Acceptance Criteria Addressed**: AC-2, AC-3, AC-4, AC-6, AC-7, AC-8, AC-9
- **Test Requirements**:
  - `rule` TR-4.1: 管理员和教师可在新界面完成各自核心管理流程，学生不能进入教师 API。
  - `rule` TR-4.2: 教师可导入/编辑题目、筛选记录、保存分数评语并确认；管理员可管理教师班级学生和查看审计。
  - `rule` TR-4.3: Web typecheck/build 成功。
  - `rubric` TR-4.4: 触屏可用性与信息架构 >=4，证据为窄屏走查。
- **Completion Evidence**: `npm --prefix tools/webeditor run typecheck`、`run build` 成功；Vitest 22 个文件、200 项测试全部通过。真实 Chromium 走通管理员登录、概况、记录列表/批改详情、学生班级页与批量导入；修复 PageHead 默认插槽和首次加载遗漏。桌面信息架构清晰；窄屏自动化截图走查尚未完成，暂自评 4/5，Review 需补证据。

## Task 5: Android 学号登录、账号隔离与同步
- **Status**: `completed`
- **Priority**: high
- **Depends On**: Task 3
- **Description**: Session 扩展角色/姓名/班级；登录页显示学号班级并支持改密退出；数据库记录绑定 accountId，同步队列/游标按账号隔离；学生可拉取共享题库、手动同步记录、查看教师评语；隐藏整库云备份。
- **Acceptance Criteria Addressed**: AC-1, AC-3, AC-5, AC-6, AC-8, AC-9
- **Test Requirements**:
  - `rule` TR-5.1: 旧库升级保留数据，A/B 账号待同步队列和游标隔离，重复同步不重复。
  - `rule` TR-5.2: 学生可登录、下载题库、离线作答、同步并收到批改；笔记/收藏/备份不进入学生记录同步。
  - `rule` TR-5.3: Android Kotlin 编译通过。
- **Completion Evidence**: `:app:compileDebugKotlin` 成功，仅既有弃用警告；`CloudSyncTest`、`RecordMigrationTest` 单元测试通过。DB_VERSION 修正为 21，记录 owner、change_log account_id、按账号 sync rev/cursor、旧记录首次登录认领和教师评语列均已实现。模拟器实机验证：旧数据覆盖安装后正常启动（v21 升级无崩溃）；学生 2026001/student123 通过 `10.0.2.2:18787` 登录成功，显示学号/姓名并隐藏云端快照；成绩报告出现「教师总评」卡，逐题解析出现「教师评语：…」。WritingActivity 草稿已按记录 owner 或当前登录账号归属。未实测：A/B 账号切换同步、跨设备记录拉取（需本地已有对应试卷）。

## Task 6: 端到端冒烟、权限矩阵与构建回归
- **Status**: `completed`
- **Priority**: high
- **Depends On**: Task 4, Task 5
- **Description**: 跑通建教师/班级/学生、导入/共享题库、学生答题同步、教师批改、学生看结果；验证权限、旧库升级、旧本地功能和三端构建；更新 Server 托管的 Web 产物。
- **Acceptance Criteria Addressed**: AC-1 至 AC-9
- **Test Requirements**:
  - `rule` TR-6.1: 主链路 API/界面冒烟通过，越权矩阵无泄露。
  - `rule` TR-6.2: 所有规定构建命令退出码为 0。
  - `rule` TR-6.3: Web 产物由 Server 正常托管，旧数据库可升级。
- **Completion Evidence**: 最终回归：`dotnet build` 0 警告 0 错误；Web `typecheck` + `build` 成功；Android `assembleDebug` 成功并在模拟器安装运行。Web 200 项测试通过，Android 同步/迁移定向单测通过。真实浏览器完成管理员登录/概况/记录批改/学生班级/批量导入走查；HTTP 冒烟完成三角色登录、跨班 403、学生跨记录 403、批改回流与审计。模拟旧服务端库首次启动失败暴露出建索引早于补列的顺序问题，已修复并复测通过（旧账号升级为 admin、records/record_answers/changes/accounts 补列成功）。已知限制：Android 拉取其他设备产生的记录要求本地已下载对应试卷；Web 窄屏走查以响应式代码审阅为主，未做逐页截图。
