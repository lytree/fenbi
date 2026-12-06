# V2.X 核心教学闭环 - 评审记录

## Review Round 1
- 时间：2026-12-06
- 范围：Server 角色/班级/共享题库/批改、Web 教师与管理端、Android 学生登录与同步隔离
- 方式：只读静态审查 + 真实 HTTP 冒烟 + Chromium 走查 + Android 模拟器实机验证

### 检查点
- [x] 角色边界：学生写题库/导入/备份返回 403；教师跨班记录与名单返回 403；管理员全站可见。
- [x] 旧服务端库升级：旧账号升级为 admin，accounts/records/record_answers/changes/audit_logs/imports/devices 补列成功，二次启动幂等。
- [x] 批改回流：学生上行答案 → 教师 `pendingReview` 筛选 → PUT grading 改分/评语 → 学生 `/v1/sync/changes?expand=1` 获得新分数与评语，`contextGid` 绑定具体记录。
- [x] 幂等：重复 gid/旧 rev 推送返回冲突，不重复计分；已批改记录拒绝学生覆盖。
- [x] Android 隔离：records.owner_account_id、change_log.account_id、按账号 cursor/rev；旧记录首次登录认领；DB_VERSION=21 升级可启动。
- [x] 学生可见性：模拟器登录后隐藏云端快照；报告显示「教师总评」，逐题解析显示「教师评语」。
- [x] 构建：Server 0 警告 0 错误；Web typecheck/build 成功；Android assembleDebug 成功。

### 评审发现及处置
1. **P0 旧库启动失败**：建索引早于补列，旧 `records` 缺 `submitted_at` 时启动崩溃。→ 调整迁移顺序，把旧索引创建移到补列之后，并补齐各表旧字段；复测旧库启动成功。
2. **P1 同步拉取 400**：Android 使用 `expand=1`，服务端 `bool?` 绑定失败。→ 改为字符串解析兼容 `1/true`。
3. **P1 升级不生效**：DB_VERSION 仍为 20 但迁移按 v21 编写。→ 修正为 21 并更新迁移测试断言。
4. **P1 学生班级页卡加载**：首次加载遗漏、页头操作插槽未渲染。→ 补 `load()` 与默认插槽回退，浏览器复测通过。
5. **P1 共享题库协作写**：教师 B 编辑教师 A 题库时按创建者查找失败。→ 改为机构内共享口径。

### 结果
- 结论：`pass`
- 非阻塞遗留（建议下轮处理）：
  - Android 拉取其他设备产生的记录时，本地需已下载对应试卷，否则跳过（`applyRemoteRecord` 返回 false）。
  - Web 窄屏走查以响应式代码审阅为主，未逐页截图；建议补一轮移动端视觉回归。
  - 多教师协作编辑同一题暂无冲突提示，当前以最后写入为准。
