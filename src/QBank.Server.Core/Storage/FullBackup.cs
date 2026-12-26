using System.Data;
using System.Diagnostics;
using System.IO.Compression;
using System.Security.Cryptography;
using System.Text.Json;
using Microsoft.Data.Sqlite;
using Microsoft.EntityFrameworkCore;
using Npgsql;

namespace QBank.Server.Storage;

/// <summary>CLI 与服务端兼容导出入口共用的系统备份格式。</summary>
public static class FullBackup
{
    public static async Task RestoreAsync(string input, string destination, string provider,
        string? connection = null, string pgRestore = "pg_restore")
    {
        var target = Path.GetFullPath(destination);
        if (Path.Exists(target)) throw new IOException("恢复目录必须是新目录");
        using var zip = ZipFile.OpenRead(input);
        var entry = zip.GetEntry("manifest.json");
        if (entry is null || entry.Length > 65536) throw new InvalidDataException("缺少有效的全量备份清单");
        using var manifestStream = entry.Open();
        using var doc = await JsonDocument.ParseAsync(manifestStream);
        var m = doc.RootElement;
        if (m.TryGetProperty("packageType", out var type) && type.GetString() != "system-backup")
            throw new InvalidDataException(type.GetString() == "attempt-package" ? "这是做题包，请选择系统备份包" : "不是系统备份包");
        var sqlite = provider == "sqlite";
        var name = sqlite ? "qbank.sqlite" : "qbank.dump";
        if (m.GetProperty("version").GetInt32() != 1 || provider is not ("sqlite" or "postgresql")
            || m.GetProperty("provider").GetString() != provider || m.GetProperty("database").GetString() != name)
            throw new InvalidDataException("备份版本或数据库类型不匹配");
        var count = m.GetProperty("mediaCount").GetInt32();
        if (zip.Entries.Count - 2 != count || zip.Entries.Any(e => e.FullName != name &&
            e.FullName != "manifest.json" && (!e.FullName.StartsWith("media/", StringComparison.Ordinal)
            || e.FullName.Contains('\\') || e.FullName.Contains(':') ||
            e.FullName.Split('/').Any(p => p is "" or "." or ".." || p.EndsWith('.') || p.EndsWith(' ')))))
            throw new InvalidDataException("备份文件列表异常");

        // 在目标目录旁解包，校验全部通过后再改名，避免调用方读到只恢复了一部分的文件。
        var work = Directory.CreateDirectory(Path.Combine(Path.GetDirectoryName(target)!, $".restore-{Guid.NewGuid():N}"));
        try
        {
            zip.ExtractToDirectory(work.FullName);
            var database = Path.Combine(work.FullName, name);
            if (!string.Equals(await Api.HashFileAsync(database), m.GetProperty("sha256").GetString(), StringComparison.OrdinalIgnoreCase))
                throw new InvalidDataException("数据库校验失败");
            var options = new DbContextOptionsBuilder<QBankDbContext>();
            if (sqlite)
                options.UseSqlite(new SqliteConnectionStringBuilder
                    { DataSource = database, Mode = SqliteOpenMode.ReadOnly, Pooling = false }.ToString());
            else
            {
                var config = new NpgsqlConnectionStringBuilder(connection);
                await using var pg = new NpgsqlConnection(connection);
                await pg.OpenAsync();
                await using var check = new NpgsqlCommand("SELECT EXISTS (SELECT FROM pg_class WHERE relnamespace IN (SELECT oid FROM pg_namespace WHERE nspname !~ '^pg_' AND nspname <> 'information_schema'))", pg);
                if (await check.ExecuteScalarAsync() is true) throw new InvalidOperationException("请选择独立的空 PostgreSQL 数据库");
                var start = PgTool(config, pgRestore);
                start.ArgumentList.Add("--single-transaction");
                start.ArgumentList.Add("--no-owner");
                start.ArgumentList.Add("--no-acl");
                start.ArgumentList.Add("--dbname");
                start.ArgumentList.Add(config.Database!);
                start.ArgumentList.Add(database);
                using var process = Process.Start(start) ?? throw new IOException("无法启动 pg_restore");
                await process.WaitForExitAsync();
                if (process.ExitCode != 0) throw new IOException($"pg_restore 失败，退出码 {process.ExitCode}");
                options.UseNpgsql(connection);
            }
            // PostgreSQL 此时已完成独立事务。后续媒体校验失败只能清理临时目录，无法回滚数据库。
            var media = Directory.CreateDirectory(Path.Combine(work.FullName, "media"));
            await using (var db = new QBankDbContext(options.Options))
            {
                var files = await db.MediaFiles.AsNoTracking().ToListAsync();
                if (files.Count != count) throw new InvalidDataException("媒体数量不匹配");
                foreach (var file in files)
                {
                    var path = MediaPath(media.FullName, file.StoragePath.Replace('\\', '/'));
                    if (new FileInfo(path).Length != file.Bytes ||
                        !string.Equals(await Api.HashFileAsync(path), file.Sha256, StringComparison.OrdinalIgnoreCase))
                        throw new InvalidDataException($"媒体校验失败 {file.StoragePath}");
                }
            }
            // Rotate only the verified restoration target, not the source or personal transfer.
            var writable = new DbContextOptionsBuilder<QBankDbContext>();
            if(sqlite)writable.UseSqlite(new SqliteConnectionStringBuilder
                {DataSource=database,Mode=SqliteOpenMode.ReadWrite,Pooling=false}.ToString());
            else writable.UseNpgsql(connection);
            await using(var restored=new QBankDbContext(writable.Options))
                await StudyRestoreGeneration.RotateAfterVerifiedRestoreAsync(restored);
            Directory.Move(work.FullName, target);
        }
        finally
        {
            if (Directory.Exists(work.FullName)) work.Delete(true);
        }
    }

    public static async Task CreateAsync(QBankDbContext db, string mediaRoot, string output, string pgDump)
    {
        var target = Path.GetFullPath(output);
        if (File.Exists(target)) throw new IOException($"备份已存在 {target}");
        var parent = Directory.CreateDirectory(Path.GetDirectoryName(target)!);
        var work = parent.CreateSubdirectory($".qbank-{Guid.NewGuid():N}");
        try
        {
            var sqlite = db.Database.IsSqlite();
            var name = sqlite ? "qbank.sqlite" : "qbank.dump";
            var database = Path.Combine(work.FullName, name);
            var files = sqlite ? await CopySqliteAsync(db, database) : await DumpPostgresAsync(db, database, pgDump);
            var archive = Path.Combine(work.FullName, "backup.zip");
            using (var zip = ZipFile.Open(archive, ZipArchiveMode.Create))
            {
                zip.CreateEntryFromFile(database, name);
                foreach (var file in files)
                    await AddMediaAsync(zip, Path.GetFullPath(mediaRoot), file);

                await using var manifest = zip.CreateEntry("manifest.json").Open();
                await JsonSerializer.SerializeAsync(manifest, new
                {
                    packageType = "system-backup", version = 1, createdAt = DateTimeOffset.UtcNow,
                    provider = sqlite ? "sqlite" : "postgresql",
                    database = name, sha256 = await Api.HashFileAsync(database), mediaCount = files.Count,
                });
            }
            File.Move(archive, target);
        }
        finally
        {
            work.Delete(recursive: true);
        }
    }

    private static async Task<List<MediaFile>> CopySqliteAsync(QBankDbContext db, string path)
    {
        await db.Database.OpenConnectionAsync();
        await using var copy = new SqliteConnection(new SqliteConnectionStringBuilder
        {
            DataSource = path, Pooling = false,
        }.ToString());
        await copy.OpenAsync();
        ((SqliteConnection)db.Database.GetDbConnection()).BackupDatabase(copy);
        await using var snapshot = new QBankDbContext(new DbContextOptionsBuilder<QBankDbContext>()
            .UseSqlite(copy).Options);
        return await snapshot.MediaFiles.AsNoTracking().ToListAsync();
    }

    private static async Task<List<MediaFile>> DumpPostgresAsync(QBankDbContext db, string path, string pgDump)
    {
        var config = new NpgsqlConnectionStringBuilder(db.Database.GetConnectionString());
        if (string.IsNullOrWhiteSpace(config.Database) || string.IsNullOrWhiteSpace(config.Username))
            throw new InvalidOperationException("全量备份需要明确指定 Database 和 Username");
        // pg_dump 和媒体清单必须看到同一个数据库快照。
        await using var tx = await db.Database.BeginTransactionAsync(IsolationLevel.RepeatableRead);
        var snapshot = (await db.Database.SqlQueryRaw<string>("SELECT pg_export_snapshot()").ToListAsync()).Single();
        var start = PgTool(config, pgDump);
        foreach (var arg in new[] { "--format=custom", "--snapshot", snapshot, "--file", path })
            start.ArgumentList.Add(arg);
        using var process = Process.Start(start) ?? throw new IOException("无法启动 pg_dump");
        await process.WaitForExitAsync();
        if (process.ExitCode != 0) throw new IOException($"pg_dump 失败，退出码 {process.ExitCode}");
        return await db.MediaFiles.AsNoTracking().ToListAsync();
    }

    private static ProcessStartInfo PgTool(NpgsqlConnectionStringBuilder config, string tool)
    {
        var start = new ProcessStartInfo(tool)
        {
            UseShellExecute = false, CreateNoWindow = true,
            ArgumentList = { "--no-password" },
        };
        start.Environment["PGHOST"] = config.Host;
        start.Environment["PGPORT"] = config.Port.ToString();
        start.Environment["PGDATABASE"] = config.Database;
        start.Environment["PGUSER"] = config.Username;
        start.Environment["PGSSLMODE"] = config.SslMode.ToString().ToLowerInvariant().Replace("verify", "verify-");
        if (config.Password != null) start.Environment["PGPASSWORD"] = config.Password;
        if (config.RootCertificate != null) start.Environment["PGSSLROOTCERT"] = config.RootCertificate;
        if (config.Passfile != null) start.Environment["PGPASSFILE"] = config.Passfile;
        return start;
    }

    private static string MediaPath(string root, string relative)
    {
        var path = root;
        foreach (var part in relative.Split('/'))
        {
            if (part is "" or "." or ".." || part.Contains(':')) throw new InvalidDataException(relative);
            path = Path.Combine(path, part);
            if (File.GetAttributes(path).HasFlag(FileAttributes.ReparsePoint)) throw new InvalidDataException(relative);
        }
        return path;
    }

    private static async Task AddMediaAsync(ZipArchive zip, string root, MediaFile file)
    {
        var relative = file.StoragePath.Replace('\\', '/');
        await using var input = File.OpenRead(MediaPath(root, relative));
        await using var output = zip.CreateEntry("media/" + relative, CompressionLevel.NoCompression).Open();
        using var hash = SHA256.Create();
        await using var writer = new CryptoStream(output, hash, CryptoStreamMode.Write, leaveOpen: true);
        await input.CopyToAsync(writer);
        await writer.FlushFinalBlockAsync();
        if (input.Position != file.Bytes || !Convert.ToHexString(hash.Hash!).Equals(file.Sha256, StringComparison.OrdinalIgnoreCase))
            throw new InvalidDataException($"媒体校验失败 {relative}");
    }
}
