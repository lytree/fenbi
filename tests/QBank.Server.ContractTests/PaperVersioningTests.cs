using Microsoft.Data.Sqlite;
using Microsoft.EntityFrameworkCore;
using QBank.Server.Data;
using QBank.Server.Data.Entities;
using QBank.Server.Domain;
using Xunit;

namespace QBank.Server.ContractTests;

public sealed class PaperVersioningTests
{
    private static QBankDbContext NewDb(SqliteConnection connection) =>
        new(new DbContextOptionsBuilder<QBankDbContext>().UseSqlite(connection).Options);

    private static async Task<(SqliteConnection Connection, QBankDbContext Db)> SeedAsync()
    {
        var connection = new SqliteConnection("DataSource=:memory:");
        await connection.OpenAsync();
        var db = NewDb(connection);
        await db.Database.EnsureCreatedAsync();
        db.EnsureExtraSchema();
        db.Libraries.Add(new Library { Gid = "lib1", AccountId = "a1", Name = "题库" });
        db.PaperSets.Add(new PaperSet { Gid = "set1", LibraryGid = "lib1", Title = "组" });
        db.Papers.Add(new Paper
        {
            Gid = "p1", SetGid = "set1", Name = "原卷", Description = "原说明", TotalScore = 10,
            DurationMin = 30, Profile = "GENERAL", ConfigJson = "{}", SourceKind = "real",
        });
        db.Questions.AddRange(
            new Question
            {
                Gid = "q1", PaperGid = "p1", Position = 0, Type = "single", Stem = "第一题原文",
                Answer = "A", OptionsJson = """[{"key":"A","text":"甲"}]""", Score = 5,
            },
            new Question
            {
                Gid = "q2", PaperGid = "p1", Position = 1, Type = "subjective", Stem = "第二题原文",
                Answer = "要点", Keywords = "要点", Score = 5,
            });
        await db.SaveChangesAsync();
        db.ChangeTracker.Clear();
        return (connection, db);
    }

    [Fact]
    public async Task Restore_restores_paper_and_questions_and_disables_later_questions()
    {
        var (connection, db) = await SeedAsync();
        using var _ = connection;
        using var __ = db;

        var saved = await PaperVersioning.CaptureAsync(db, "a1", "p1", "manual", 100);
        Assert.NotNull(saved);
        await db.SaveChangesAsync();
        var versionId = saved.Id;
        db.ChangeTracker.Clear();

        var paper = await db.Papers.SingleAsync(p => p.Gid == "p1");
        paper.Name = "改过的卷";
        paper.Description = "改过的说明";
        paper.TotalScore = 999;
        paper.DurationMin = 999;
        var q1 = await db.Questions.SingleAsync(q => q.Gid == "q1");
        q1.Stem = "第一题被改";
        q1.Answer = "B";
        q1.Disabled = 1;
        var q2 = await db.Questions.SingleAsync(q => q.Gid == "q2");
        q2.Stem = "第二题被改";
        db.Questions.Add(new Question
        {
            Gid = "q3", PaperGid = "p1", Position = 2, Type = "fill", Stem = "后来加的题", Answer = "x", Score = 1,
        });
        await db.SaveChangesAsync();
        db.ChangeTracker.Clear();

        var restored = await PaperVersioning.RestoreAsync(db, "a1", "p1", versionId, "test-device", 200);
        Assert.NotNull(restored);
        db.ChangeTracker.Clear();

        var paperAfter = await db.Papers.SingleAsync(p => p.Gid == "p1");
        Assert.Equal("原卷", paperAfter.Name);
        Assert.Equal("原说明", paperAfter.Description);
        Assert.Equal(10, paperAfter.TotalScore);
        Assert.Equal(30, paperAfter.DurationMin);

        var questions = await db.Questions.Where(q => q.PaperGid == "p1").OrderBy(q => q.Position).ToListAsync();
        var first = questions.Single(q => q.Gid == "q1");
        Assert.Equal("第一题原文", first.Stem);
        Assert.Equal("A", first.Answer);
        Assert.Equal(0, first.Disabled);
        Assert.Equal("第二题原文", questions.Single(q => q.Gid == "q2").Stem);
        Assert.Equal(1, questions.Single(q => q.Gid == "q3").Disabled);

        // 恢复前已经自动保存“恢复前”一版；目标旧版本仍在，方便再次回滚。
        var versions = await PaperVersioning.ListAsync(db, "a1", "p1");
        Assert.Contains(versions, v => v.Id == versionId.ToString());
        Assert.Contains(versions, v => v.Reason == "restore");
        Assert.Contains(await db.Changes.ToListAsync(), c => c.Entity == "question" && c.Gid == "q3" && c.Op == "disable");
    }

    [Fact]
    public async Task SyncPush_creates_one_pre_change_version_per_paper_per_transaction()
    {
        var (connection, db) = await SeedAsync();
        using var _ = connection;
        using var __ = db;

        await using var tx = await db.Database.BeginTransactionAsync();
        using var paperItem = System.Text.Json.JsonDocument.Parse("""
            {
              "entity": "paper",
              "gid": "p1",
              "baseRev": 1,
              "op": "upsert",
              "payload": { "name": "改过的卷" }
            }
            """);
        var result = await SyncPush.ApplyPushItemAsync(
            db, new Account { Id = "a1" }, 0, paperItem.RootElement, "test-device", 200);
        Assert.Equal("applied", result.Status);
        await db.SaveChangesAsync();
        await tx.CommitAsync();

        var versions = await db.PaperVersions.AsNoTracking().Where(v => v.PaperGid == "p1").ToListAsync();
        var version = Assert.Single(versions);
        Assert.Equal("publish", version.Reason);
        Assert.Equal("原卷", version.Title);
        var payload = System.Text.Json.JsonDocument.Parse(version.PayloadJson);
        Assert.Equal("原卷", payload.RootElement.GetProperty("paper").GetProperty("name").GetString());
    }

    [Fact]
    public async Task Keeps_at_most_twenty_versions_per_paper()
    {
        var (connection, db) = await SeedAsync();
        using var _ = connection;
        using var __ = db;

        for (var i = 0; i < PaperVersioning.MaxVersionsPerPaper + 5; i++)
        {
            await PaperVersioning.CaptureAsync(db, "a1", "p1", "manual", 100 + i);
            await db.SaveChangesAsync();
        }

        var versions = await PaperVersioning.ListAsync(db, "a1", "p1", PaperVersioning.MaxVersionsPerPaper);
        Assert.Equal(PaperVersioning.MaxVersionsPerPaper, versions.Count);
        Assert.Equal(100 + PaperVersioning.MaxVersionsPerPaper + 4, versions[0].SavedAt);
    }

    [Fact]
    public async Task CaptureOnce_creates_only_one_version_per_paper_per_transaction()
    {
        var (connection, db) = await SeedAsync();
        using var _ = connection;
        using var __ = db;

        await using var tx = await db.Database.BeginTransactionAsync();
        var first = await PaperVersioning.CaptureOnceAsync(db, "a1", "p1", "publish", 100);
        var second = await PaperVersioning.CaptureOnceAsync(db, "a1", "p1", "publish", 101);
        Assert.NotNull(first);
        Assert.Null(second);
        await db.SaveChangesAsync();
        await tx.CommitAsync();

        Assert.Equal(1, await db.PaperVersions.CountAsync(v => v.PaperGid == "p1"));
    }

    [Fact]
    public async Task Delete_removes_only_the_requested_version()
    {
        var (connection, db) = await SeedAsync();
        using var _ = connection;
        using var __ = db;

        var first = await PaperVersioning.CaptureAsync(db, "a1", "p1", "manual", 100);
        await db.SaveChangesAsync();
        var second = await PaperVersioning.CaptureAsync(db, "a1", "p1", "manual", 200);
        await db.SaveChangesAsync();
        Assert.NotNull(first);
        Assert.NotNull(second);

        Assert.True(await PaperVersioning.DeleteAsync(db, "a1", "p1", first.Id));
        Assert.False(await PaperVersioning.DeleteAsync(db, "a1", "p1", first.Id));
        var versions = await PaperVersioning.ListAsync(db, "a1", "p1");
        Assert.Single(versions);
        Assert.Equal(second.Id.ToString(), versions[0].Id);
    }
}
