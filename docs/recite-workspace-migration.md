# 背诵工作集迁移

## 如何判断账号使用哪个版本

升级应用不会自动转换所有账号。先确认当前账号是否已迁移，再选择接口。旧版内容操作见 [ReciteEndpoints.cs](../src/QBank.Server/Endpoints/Content/ReciteEndpoints.cs)，工作集读写见 [WorkspaceEndpoints.cs](../src/QBank.Server/Endpoints/Content/WorkspaceEndpoints.cs)。

迁移后用 `GET /v1/recite/v2/snapshot` 读取快照，`GET /v1/recite/v2/changes` 查询变化，`POST /v1/recite/v2/edit` 保存编辑。遇到 `409 STALE`，先保留草稿，再读取新游标并核对内容。旧版写入被拒绝时先检查账号迁移状态，避免重复提交。

## 校验增量刷新

[服务端读接口](../src/QBank.Server/Endpoints/Content/WorkspaceEndpoints.cs) 用 `after` 表示客户端已有的游标。未启用工作集的账号返回 404。游标相等时只返回 `cursor`。游标为正且小于服务端当前值时，返回变更条目和 `removed` 列表。其他情况按完整快照返回，`since` 为 0。

[网页端](../frontend/src/features/workspace/workspaces.ts) 只合并与本地版本匹配的增量，也会忽略低于当前版本的响应。恢复较早的数据库后，如果界面仍显示旧缓存，请先用独立浏览器配置核对服务端内容，保留原草稿再处理缓存。

## 切换前

1. 在维护窗口暂停背诵编辑，确认管理端、服务端和 CLI 指向同一数据库。按 [全量备份](server-backup.md) 生成新备份并在独立目标演练恢复。数据库和令牌需要限制访问。
2. 针对单表备份，可在设置了 RECITE_REHEARSAL_DB 的本地会话运行以下命令。连接串通过进程环境传递。工具只读取 pg_restore 输出的指定 COPY 数据，不执行归档中的 SQL。临时表随连接关闭释放。
3. 在恢复副本上先核对每个账号的条目、分类、标签、节点、配对、问答和双向关联。已重置的数据回落到内置资料，主动清空的集合应为空。应用升级后旧进度不导入，首次进入应从空白记录开始。

```powershell
dotnet run tools/recite-rehearsal.cs -- <pg_restore.exe路径> <recite_docs.dump路径>
```

## 按账号执行

在仓库根目录运行，确保内置资产可读。PostgreSQL 使用 Db__Provider 和 Db__ConnectionString，SQLite 显式设置 Db__Path。迁移以账号 ID 为参数。每个账号单独提交，已经完成的账号返回 imported=false。

```powershell
dotnet run --project src/QBank.Cli -- migrate-recite <账号ID>
```

## 验收与回退

- 用已升级的服务端和网页、Android 客户端登录测试账号。确认工作集列表、目录、标签和条目。修改一个词条后重新进入学习页，检查两端正文更新、各自学习记录不变。
- 断网重新打开已下载的工作集。检查导图和配对之间的链接、缓存切换、删除条目后的关联，以及旧客户端写入被拒绝。
- 发生数据缺失、账号混用或关联损坏时暂停切换。原 recite_docs 保留。开放新版写入前可退回旧服务与原数据路径。若已发生新版写入，先冻结并备份增量，再核对回放方案。不要直接覆盖已写入的新数据。
