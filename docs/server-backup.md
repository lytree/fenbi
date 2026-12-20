# QBank.Server 数据库与全量备份

## 明确备份范围

整套服务迁移需要同时保留数据库和媒体。只恢复手机上的本地记录，请使用 [Android 备份](10-备份与恢复.md)。中心服务全量备份由 [CLI](../src/QBank.Cli/Program.cs) 调用 [FullBackup](../src/QBank.Server.Core/Storage/FullBackup.cs)，桌面管理端通过 [BackupTool](../src/QBank.Admin/Services/BackupTool.cs) 调用 CLI。

以下 PowerShell 命令从仓库根目录执行。发布包可将 `dotnet run --project src/QBank.Cli --` 换成 `.\QBank.Cli.exe`。CLI 不读取服务端 `appsettings.json`，请显式核对数据源与媒体目录。恢复时用 `--destination` 指定新目录，验证题量和图片后再切换服务。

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

## 桌面管理端

在 QBank.Admin 本地托管模式打开「设置 → 系统备份与导入」。全量备份使用已保存的数据库配置，生成未加密的 `qbank-system-backup-时间.zip`。清单中的 `packageType` 为 `system-backup`，旧版无类型的全量备份仍可恢复。做题包（`attempt-package`）请在批改页导入。

只导入可信备份。先在设置中选择与包一致的数据库类型，再选择 ZIP 和父目录。恢复成功后核对自动填入的新数据目录，保存并重启服务端。原目录保留。PostgreSQL 需要 PATH 中的 pg_dump 和 pg_restore，导入前填写独立空库。选择目录后会立即写入该库，若后续媒体校验失败，数据库可能已写入，请勿切换到该库。

## 生成全量 ZIP

使用与启动服务相同的数据库和媒体配置执行。PostgreSQL 需在 PATH 中提供与服务器版本匹配的 pg_dump，或通过 `Backup__PgDump` 指定可执行文件绝对路径。使用单一主机直连，账号需有整个数据库的读取权限。

```powershell
$zip = "G:\Backups\qbank-$(Get-Date -Format yyyyMMdd-HHmmss).zip"
dotnet run --project src/QBank.Cli -- backup $zip
```

命令执行后退出，不启动 HTTP 服务。可在线备份，建议避开批量删除媒体的时段。目标文件必须不存在，目标盘需容纳数据库副本和 ZIP。媒体缺失或校验失败时命令报错，不发布 ZIP。

包内包含完整数据库（所有账号、令牌、题库、记录、历史快照和软删除行）、数据库中有效媒体记录对应的文件及 manifest.json。未引用文件、已删除媒体的残留文件、服务配置和 PostgreSQL 集群角色不在包内。ZIP 未加密，需限制目录访问权限并单独保管配置。

## 使用 CLI 恢复到新位置

使用与备份一致的数据库类型。SQLite 将恢复到新目录中的 qbank.sqlite，PostgreSQL 须事先将 `Db__ConnectionString` 指向独立空库，可通过 `Backup__PgRestore` 指定 pg_restore 路径。目标目录必须不存在。

```powershell
dotnet run --project src/QBank.Cli -- restore $zip --destination 'G:\QBank-Restored'
```

[FullBackup.cs](../src/QBank.Server.Core/Storage/FullBackup.cs) 先在目标目录旁解包，核对数据库摘要、媒体数量、文件长度和摘要，全部通过才交付目标目录。PostgreSQL 的 `pg_restore` 在媒体校验前已经结束。如果媒体校验失败，目标目录可能不存在，但目标数据库可能已有数据。重新演练前请确认连接到独立空库。

退出码为 0 后再切换服务端数据目录和数据库配置。旧版服务端导出参数 `--Backup:Output` 仍可使用。

## 手动恢复到新位置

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
