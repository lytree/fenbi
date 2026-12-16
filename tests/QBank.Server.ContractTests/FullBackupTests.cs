using System.IO.Compression;
using System.Security.Cryptography;
using Microsoft.Data.Sqlite;
using Microsoft.EntityFrameworkCore;
using QBank.Server.Data;
using QBank.Server.Data.Entities;
using QBank.Server.Storage;
using Xunit;

namespace QBank.Server.ContractTests;

public sealed class FullBackupTests
{
    [Fact]
    public void Postgres_model_generates_native_schema()
    {
        using var db = new QBankDbContext(new DbContextOptionsBuilder<QBankDbContext>()
            .UseNpgsql("Host=localhost;Database=qbank").Options);
        var sql = db.Database.GenerateCreateScript();
        Assert.Contains("CREATE TABLE accounts", sql);
        Assert.Contains("bytea", sql);
        Assert.DoesNotContain("PRAGMA", sql);
    }

    [Fact]
    public async Task Backup_roundtrips_wal_and_media_and_rejects_corruption()
    {
        var dir = Directory.CreateTempSubdirectory();
        try
        {
            string Local(string name) => Path.Combine(dir.FullName, name);
            QBankDbContext Open(string name) => new(new DbContextOptionsBuilder<QBankDbContext>()
                .UseSqlite(new SqliteConnectionStringBuilder { DataSource = Local(name), Pooling = false }.ToString()).Options);
            await using var db = Open("source.db");
            await db.Database.OpenConnectionAsync();
            await db.Database.EnsureCreatedAsync();
            await db.Database.ExecuteSqlRawAsync("PRAGMA journal_mode=WAL;");
            byte[] bytes = [1, 2, 3];
            Directory.CreateDirectory(Local("ab"));
            await File.WriteAllBytesAsync(Local("ab/a.jpg"), bytes);
            db.MediaFiles.Add(new MediaFile { Id = "a", StoragePath = @"ab\a.jpg", Bytes = bytes.Length,
                Sha256 = Convert.ToHexString(SHA256.HashData(bytes)) });
            db.MediaFiles.Add(new MediaFile { Id = "b", DeletedAt = 1, AccountId = "other" });
            await db.SaveChangesAsync();

            var output = Local("full.zip");
            await FullBackup.CreateAsync(db, dir.FullName, output, "");
            await Assert.ThrowsAsync<IOException>(() => FullBackup.CreateAsync(db, dir.FullName, output, ""));
            ZipFile.ExtractToDirectory(output, Local("restore"));
            Assert.Equal(bytes, await File.ReadAllBytesAsync(Local("restore/media/ab/a.jpg")));
            await using var restored = Open("restore/qbank.sqlite");
            Assert.Equal(2, await restored.MediaFiles.IgnoreQueryFilters().CountAsync());

            await File.WriteAllBytesAsync(Local("ab/a.jpg"), [3, 2, 1]);
            await Assert.ThrowsAsync<InvalidDataException>(() =>
                FullBackup.CreateAsync(db, dir.FullName, Local("bad.zip"), ""));
            Assert.False(File.Exists(Local("bad.zip")));
        }
        finally
        {
            dir.Delete(true);
        }
    }
}
