# QBank.Server 数据库与全量备份

以下 PowerShell 命令从仓库根目录运行。已发布的服务端可将 `dotnet run --project src/QBank.Server --` 换成 `.\QBank.Server.exe`，保持与正常启动相同的工作目录和配置。

## 选择数据库

使用 QBank.Admin 本地托管时，在「设置 → 本地服务数据库」选择 PostgreSQL，填写主机、端口、数据库名、用户名和密码，点击「测试连接」。在「服务进程」中把数据目录设为已有 `media` 目录的上一级。保存后重启服务端。请同时更新 Admin、Server 和 Cli，旧版程序可能忽略数据库选项。

Windows 下数据库密码由当前用户的 DPAPI 加密保存。其他平台请留空密码并配置 PostgreSQL 密码文件。测试连接只验证能否登录，首次使用空库还需建表权限。

默认使用 SQLite，路径依次取 `Db__Path`、`QBANK_DB`、`data/qbank.sqlite`。媒体目录由 `Files__Path` 指定，默认在该 SQLite 路径旁的 `media` 子目录，两种数据库都遵循此规则。建议生产环境使用绝对路径。

PostgreSQL 请准备独立的空数据库，授予服务账号建表权限。通过部署环境注入 Npgsql 连接串 `Db__ConnectionString`，明确填写 Host、Port、Database、Username 和认证信息。不要把密码提交到仓库。启动时自动建表，切换配置不会迁移 SQLite 数据，也不会升级已有的 PostgreSQL 表结构。

```powershell
$env:Db__Provider = 'postgresql'
$env:Files__Path = 'G:\QBank\media'
dotnet run --project src/QBank.Server -- --urls http://localhost:8787
```

## 生成全量 ZIP

使用与启动服务相同的数据库和媒体配置执行。PostgreSQL 需在 PATH 中提供与服务器版本匹配的 pg_dump，或通过 `Backup__PgDump` 指定可执行文件绝对路径。使用单一主机直连，账号需有整个数据库的读取权限。

```powershell
$zip = "G:\Backups\qbank-$(Get-Date -Format yyyyMMdd-HHmmss).zip"
dotnet run --project src/QBank.Server -- --Backup:Output $zip
```

命令执行后退出，不启动 HTTP 服务。可在线备份，建议避开批量删除媒体的时段。目标文件必须不存在，目标盘需容纳数据库副本和 ZIP。媒体缺失或校验失败时命令报错，不发布 ZIP。

包内包含完整数据库（所有账号、令牌、题库、记录、历史快照和软删除行）、数据库中有效媒体记录对应的文件及 manifest.json。未引用文件、已删除媒体的残留文件、服务配置和 PostgreSQL 集群角色不在包内。ZIP 未加密，需限制目录访问权限并单独保管配置。

## 恢复到新位置

解压至空目录并核对数据库 SHA-256。保留原实例和数据，恢复验证完成后再切换。

```powershell
$dest = 'G:\QBank-Restore'
Expand-Archive -LiteralPath $zip -DestinationPath $dest
$m = Get-Content "$dest\manifest.json" -Raw | ConvertFrom-Json
$db = Join-Path $dest $m.database
if ((Get-FileHash $db -Algorithm SHA256).Hash -ne $m.sha256) { throw '数据库校验失败' }
$env:Files__Path = "$dest\media"
```

- SQLite 设置 `$env:Db__Provider = 'sqlite'` 和 `$env:Db__Path = $db`，使用独立目录避免混入旧 WAL 文件。
- PostgreSQL 先创建空库，配置 libpq 的连接环境和认证，再运行 `pg_restore --exit-on-error --single-transaction --no-owner --no-privileges --dbname=qbank_restored $db`。确认退出码为 0，将 `Db__Provider` 设为 `postgresql`，更新 `Db__ConnectionString` 指向恢复库。

用相同版本的 Server 启动恢复实例，验证登录、题库、答题记录和媒体。备份仅支持同类型数据库恢复。
