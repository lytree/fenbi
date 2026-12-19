using System.Data;
using System.Diagnostics;
using System.IO.Compression;
using System.Security.Cryptography;
using System.Text.Json;
using Microsoft.Data.Sqlite;
using Microsoft.EntityFrameworkCore;
using Npgsql;

namespace QBank.Server.Storage;

public static class FullBackup
{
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
                    version = 1, createdAt = DateTimeOffset.UtcNow,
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
        var start = new ProcessStartInfo(pgDump)
        {
            UseShellExecute = false, CreateNoWindow = true,
            ArgumentList = { "--no-password", "--format=custom", "--snapshot", snapshot, "--file", path },
        };
        start.Environment["PGHOST"] = config.Host;
        start.Environment["PGPORT"] = config.Port.ToString();
        start.Environment["PGDATABASE"] = config.Database;
        start.Environment["PGUSER"] = config.Username;
        start.Environment["PGSSLMODE"] = config.SslMode.ToString().ToLowerInvariant().Replace("verify", "verify-");
        if (config.Password != null) start.Environment["PGPASSWORD"] = config.Password;
        if (config.RootCertificate != null) start.Environment["PGSSLROOTCERT"] = config.RootCertificate;
        if (config.Passfile != null) start.Environment["PGPASSFILE"] = config.Passfile;
        using var process = Process.Start(start) ?? throw new IOException("无法启动 pg_dump");
        await process.WaitForExitAsync();
        if (process.ExitCode != 0) throw new IOException($"pg_dump 失败，退出码 {process.ExitCode}");
        return await db.MediaFiles.AsNoTracking().ToListAsync();
    }

    private static async Task AddMediaAsync(ZipArchive zip, string root, MediaFile file)
    {
        var relative = file.StoragePath.Replace('\\', '/');
        var path = root;
        foreach (var part in relative.Split('/'))
        {
            if (part is "" or "." or ".." || part.Contains(':')) throw new InvalidDataException(relative);
            path = Path.Combine(path, part);
            if (File.GetAttributes(path).HasFlag(FileAttributes.ReparsePoint)) throw new InvalidDataException(relative);
        }
        await using var input = File.OpenRead(path);
        await using var output = zip.CreateEntry("media/" + relative, CompressionLevel.NoCompression).Open();
        using var hash = SHA256.Create();
        await using var writer = new CryptoStream(output, hash, CryptoStreamMode.Write, leaveOpen: true);
        await input.CopyToAsync(writer);
        await writer.FlushFinalBlockAsync();
        if (input.Position != file.Bytes || !Convert.ToHexString(hash.Hash!).Equals(file.Sha256, StringComparison.OrdinalIgnoreCase))
            throw new InvalidDataException($"媒体校验失败 {relative}");
    }
}
