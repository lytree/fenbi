using System.Text.Json;
using Microsoft.EntityFrameworkCore;
using QBank.Server.Data;
using QBank.Server.Data.Entities;
using QBank.Server.Domain;
using QBank.Server.Http;
using QBank.Server.Storage;

namespace QBank.Cli;

/// <summary>
/// 命令行导入器：管理端（Avalonia）导入时拉起本进程，把「要导入的文件」交给它，
/// 它解析 / 上传图片 / 整批入库，打完一行结果就退出 —— 用完即走，不驻留。
///
/// <para>
/// 这样拆的理由：管理端不需要引用 EF Core 与 Sqlite（少几十个程序集、少一份 DbContext 全图），
/// 也不会在 GUI 进程里把整份题库 JSON 复制三四遍；导入的内存尖峰全在这个短命进程里，
/// 进程退出即归还。
/// </para>
///
/// <para>
/// 用法：
/// <code>
///   QBank.Cli import &lt;文件&gt; [--paper 试卷名] [--device admin-desktop]
///                             [--db &lt;qbank.sqlite&gt;] [--media &lt;媒体目录&gt;]
/// </code>
/// 环境变量（与服务端一致）：<c>QBANK_DB</c>、<c>QBANK_ADMIN_ID</c>、<c>QBANK_ADMIN_PASSWORD</c>。
/// 口令只走环境变量，不放进命令行 —— 命令行在进程列表里人人可见。
/// </para>
///
/// <para>
/// 与管理端的约定（按行解析 stdout）：
/// <list type="bullet">
/// <item><c>[qbank:progress] 文案</c> —— 进度，随时可能出现；</item>
/// <item><c>[qbank:result] {json}</c> —— 唯一一次结果，字段见 <see cref="ImportRunResult"/>；</item>
/// <item>退出码 0 成功 / 1 失败（失败时 stderr 也有一行可读原因）。</item>
/// </list>
/// </para>
/// </summary>
internal static class Program
{
    private const string ProgressPrefix = "[qbank:progress] ";
    private const string ResultPrefix = "[qbank:result] ";

    private static readonly JsonSerializerOptions Json = new(JsonSerializerDefaults.Web);

    private static int Main(string[] args)
    {
        // 管理端按 UTF-8 读 stdout；Windows 控制台默认是 OEM 代码页，中文会变乱码。
        try { Console.OutputEncoding = System.Text.Encoding.UTF8; }
        catch { /* 没有控制台（完全重定向）时忽略 */ }

        if (args.Length == 0 || args[0] is "-h" or "--help" or "help")
        {
            PrintUsage();
            return args.Length == 0 ? 1 : 0;
        }

        var command = args[0].ToLowerInvariant();
        if (command == "migrate-recite")
        {
            if (args.Length != 2 || string.IsNullOrWhiteSpace(args[1]))
            {
                PrintUsage();
                return 1;
            }
            try { return MigrateReciteAsync(args[1]).GetAwaiter().GetResult(); }
            catch (Exception ex)
            {
                Fail($"背诵迁移未完成 ({ex.GetType().Name})，请核对数据源、账号及内置资产", 1);
                return 1;
            }
        }
        if (command is not ("import" or "--cli-import" or "backup" or "restore"))
        {
            Console.Error.WriteLine($"未知命令：{args[0]}");
            PrintUsage();
            return 1;
        }

        var filePath = FirstValue(args, 1);
        if (filePath is null)
        {
            Fail($"{command} 需要一个文件路径", 1);
            return 1;
        }

        var paperName = ValueOf(args, "--paper");
        var deviceId = ValueOf(args, "--device") ?? "admin-desktop";
        var dbPath = ValueOf(args, "--db") ?? Environment.GetEnvironmentVariable("QBANK_DB") ?? Path.Combine("data", "qbank.sqlite");
        var mediaDir = ValueOf(args, "--media");

        try
        {
            if (command is "backup" or "restore")
                return RunBackupAsync(command, filePath, args).GetAwaiter().GetResult();
            return RunImportAsync(filePath, paperName, deviceId, dbPath, mediaDir).GetAwaiter().GetResult();
        }
        catch (Exception ex)
        {
            Fail($"{ex.GetType().Name}: {ex.Message}", 1);
            return 1;
        }
    }

    private static async Task<int> MigrateReciteAsync(string accountId)
    {
        var options = new DbContextOptionsBuilder<QBankDbContext>();
        var path = Environment.GetEnvironmentVariable("Db__Path") ?? Environment.GetEnvironmentVariable("QBANK_DB");
        var provider = Environment.GetEnvironmentVariable("Db__Provider")?.ToLowerInvariant();
        if ((provider is null or "sqlite") && !File.Exists(path))
            throw new InvalidOperationException("缺少数据库路径");
        DatabaseSetup.Configure(options, provider, Environment.GetEnvironmentVariable("Db__ConnectionString"), path ?? "");
        await using var db = new QBankDbContext(options.Options);
        if (!await db.Accounts.AnyAsync(a => a.Id == accountId)) throw new InvalidOperationException("无此账号");
        var imported = await ReciteMigration.ImportAsync(db, accountId,prepareContrast:true);
        Console.WriteLine(ResultPrefix + JsonSerializer.Serialize(new { imported }));
        return 0;
    }

    private static async Task<int> RunBackupAsync(string command, string file, string[] args)
    {
        var provider = (Environment.GetEnvironmentVariable("Db__Provider") ?? "sqlite").Trim().ToLowerInvariant();
        if (provider is "postgres" or "pgsql") provider = "postgresql";
        var connection = Environment.GetEnvironmentVariable("Db__ConnectionString");
        var path = Path.GetFullPath(file);
        if (command == "restore")
        {
            var destination = ValueOf(args, "--destination");
            if (string.IsNullOrWhiteSpace(destination)) throw new ArgumentException("restore 需要 --destination <新目录>");
            if (provider == "postgresql" && string.IsNullOrWhiteSpace(connection))
                throw new ArgumentException("缺少 Db__ConnectionString");
            Console.WriteLine(ProgressPrefix + "正在恢复并校验系统备份包…");
            await FullBackup.RestoreAsync(path, destination, provider, connection,
                Environment.GetEnvironmentVariable("Backup__PgRestore") ?? "pg_restore");
            path = Path.GetFullPath(destination);
        }
        else
        {
            var dbPath = Path.GetFullPath(ValueOf(args, "--db") ?? Environment.GetEnvironmentVariable("Db__Path")
                ?? Environment.GetEnvironmentVariable("QBANK_DB") ?? Path.Combine("data", "qbank.sqlite"));
            var media = ValueOf(args, "--media") ?? Environment.GetEnvironmentVariable("Files__Path")
                ?? Path.Combine(Path.GetDirectoryName(dbPath)!, "media");
            var options = new DbContextOptionsBuilder<QBankDbContext>();
            DatabaseSetup.Configure(options, provider, connection, dbPath, backup: true);
            await using var db = new QBankDbContext(options.Options);
            Console.WriteLine(ProgressPrefix + "正在生成系统备份包…");
            await FullBackup.CreateAsync(db, media, path, Environment.GetEnvironmentVariable("Backup__PgDump") ?? "pg_dump");
        }
        Console.WriteLine(ResultPrefix + JsonSerializer.Serialize(new { ok = true, kind = command, packageType = "system-backup", path }, Json));
        return 0;
    }

    private static async Task<int> RunImportAsync(
        string filePath, string? paperName, string deviceId, string dbPath, string? mediaDir)
    {
        var fullDbPath = Path.GetFullPath(dbPath);
        var dir = Path.GetDirectoryName(fullDbPath);
        if (!string.IsNullOrEmpty(dir)) Directory.CreateDirectory(dir);
        mediaDir ??= Path.Combine(dir ?? AppContext.BaseDirectory, "media");

        var options = new DbContextOptionsBuilder<QBankDbContext>();
        DatabaseSetup.Configure(options, Environment.GetEnvironmentVariable("Db__Provider"),
            Environment.GetEnvironmentVariable("Db__ConnectionString"), fullDbPath);
        await using var db = new QBankDbContext(options.Options);
        DatabaseSetup.Initialize(db);

        var (account, error) = await ResolveAccountAsync(db);
        if (account is null)
        {
            Fail(error ?? "本地库不可用", 1);
            return 1;
        }

        var media = new MediaStore(mediaDir);
        var result = await ImportRunService.RunAsync(
            db, account, media, filePath, paperName, deviceId, new ConsoleProgress());

        Console.WriteLine(ResultPrefix + JsonSerializer.Serialize(result, Json));
        Console.Out.Flush();

        if (result.Ok) return 0;
        Console.Error.WriteLine(result.Error);
        return 1;
    }

    /// <summary>
    /// 账号：先按 <c>QBANK_ADMIN_ID</c>（默认 admin）找；库还是空的且给了口令就自己建号，
    /// 与服务端首次启动的行为保持一致。口令走 <c>QBANK_ADMIN_PASSWORD</c>。
    /// </summary>
    private static async Task<(Account? Account, string? Error)> ResolveAccountAsync(QBankDbContext db)
    {
        var identifier = Environment.GetEnvironmentVariable("QBANK_ADMIN_ID");
        if (string.IsNullOrWhiteSpace(identifier)) identifier = "admin";
        identifier = identifier.Trim();

        var password = Environment.GetEnvironmentVariable("QBANK_ADMIN_PASSWORD") ?? "";

        var account = await db.Accounts.FirstOrDefaultAsync(a => a.Identifier == identifier);
        if (account is null)
        {
            if (await db.Accounts.AnyAsync())
                return (null, $"本地库里没有账号「{identifier}」，请在设置里改成正确的管理员账号");
            if (password.Length == 0)
                return (null, "本地库还没有管理员账号：请先启动一次服务端完成初始化，或在设置里填写管理员口令");

            var created = await Accounts.CreateAsync(db, identifier, password, Api.Now());
            return (created, null);
        }

        if (password.Length == 0)
            return (null, "导入需要管理员口令：请在设置里填写密码");
        if (!Accounts.VerifyPassword(account.PasswordHash, password))
            return (null, "管理员口令不正确，请在设置里更正（以网页改过的密码为准）");

        return (account, null);
    }

    /// <summary>取第一个非选项参数（跳过 <c>--paper xxx</c> 这类成对选项）。</summary>
    private static string? FirstValue(string[] args, int start)
    {
        for (var i = start; i < args.Length; i++)
        {
            if (args[i].StartsWith("--", StringComparison.Ordinal))
            {
                i += 1; // 跳过选项的取值
                continue;
            }
            return args[i];
        }
        return null;
    }

    private static string? ValueOf(string[] args, string name)
    {
        var index = Array.IndexOf(args, name);
        return index >= 0 && index + 1 < args.Length && !args[index + 1].StartsWith("--", StringComparison.Ordinal)
            ? args[index + 1]
            : null;
    }

    private static void Fail(string message, int exitCode)
    {
        Console.Error.WriteLine(message);
        var result = ImportRunResult.Fail(message);
        Console.WriteLine(ResultPrefix + JsonSerializer.Serialize(result, Json));
        Console.Out.Flush();
        Environment.Exit(exitCode);
    }

    private static void PrintUsage()
    {
        Console.WriteLine("""
            QBank.Cli —— 题库导入与系统备份

            用法：
              QBank.Cli import <文件> [选项]
              QBank.Cli backup <系统备份包.zip> [--db <路径>] [--media <目录>]
              QBank.Cli restore <可信系统备份包.zip> --destination <新目录>
              QBank.Cli migrate-recite <账号ID>    迁移指定账号并停用该账号旧版背诵写入

            系统备份包含账号和令牌，未加密。PostgreSQL 恢复需要独立空库。
            备份与恢复环境变量：Db__Provider / Db__ConnectionString / Db__Path / Files__Path
                                Backup__PgDump / Backup__PgRestore

            选项：
              --paper <名称>     指定试卷名（默认用文件名 / 压缩包名）
              --device <id>      设备标识，默认 admin-desktop
              --db <路径>        数据库文件，默认 $QBANK_DB 或 data/qbank.sqlite
              --media <目录>     媒体目录，默认数据库同级的 media/

            环境变量：
              QBANK_DB / QBANK_ADMIN_ID / QBANK_ADMIN_PASSWORD

            输入可以是 xlsx / docx / csv / tsv / txt、图片，或 zip（试卷包 / 图片包 / 整库备份）。
            结果以 `[qbank:result] {json}` 打印到 stdout，导完即退出。
            """);
    }

    /// <summary>同步写 stdout：console 没有 SynchronizationContext，用 <see cref="Progress{T}"/> 会乱序。</summary>
    private sealed class ConsoleProgress : IProgress<string>
    {
        public void Report(string value)
        {
            Console.WriteLine(ProgressPrefix + value);
            Console.Out.Flush();
        }
    }
}
