using Microsoft.Data.Sqlite;
using Microsoft.EntityFrameworkCore;
using QBank.Server.Data;
using QBank.Server.Data.Entities;
using QBank.Server.Domain;
using Xunit;

namespace QBank.Server.ContractTests;

/// <summary>
/// 内容聚合版本：任何学习内容变化都必须推进所属试卷的 contentRev/updatedAt，
/// 并带动分组、题库；无内容变化不得产生虚假更新。
/// </summary>
public sealed class ContentVersionTests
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
        db.PaperSets.Add(new PaperSet { Gid = "set1", LibraryGid = "lib1", Title = "分组" });
        db.Papers.Add(new Paper
        {
            Gid = "p1", SetGid = "set1", Name = "卷一", ContentRev = 2, Rev = 1, UpdatedAt = 100,
        });
        db.Papers.Add(new Paper
        {
            Gid = "p2", SetGid = "set1", Name = "卷二", ContentRev = 5, Rev = 1, UpdatedAt = 100,
        });
        db.Questions.Add(new Question
        {
            Gid = "q1", PaperGid = "p1", Type = "single", Stem = "题干", Answer = "A",
            OptionsJson = "[]", Position = 1, Score = 5,
        });
        db.Questions.Add(new Question
        {
            Gid = "q2", PaperGid = "p2", Type = "single", Stem = "题干2", Answer = "B",
            OptionsJson = "[]", Position = 1, Score = 5,
        });
        await db.SaveChangesAsync();
        db.ChangeTracker.Clear();
        return (connection, db);
    }

    [Fact]
    public async Task Editing_question_answer_touches_only_its_paper_set_and_library()
    {
        var (connection, db) = await SeedAsync();
        using var _ = connection;
        using var __ = db;

        var question = await db.Questions.SingleAsync(q => q.Gid == "q1");
        question.Answer = "C";
        await db.SaveChangesAsync();
        db.ChangeTracker.Clear();

        var p1 = await db.Papers.SingleAsync(p => p.Gid == "p1");
        var p2 = await db.Papers.SingleAsync(p => p.Gid == "p2");
        Assert.True(p1.ContentRev > 2);
        Assert.True(p1.UpdatedAt > 100);
        Assert.Equal(5, p2.ContentRev); // 未修改的卷不受影响

        var set = await db.PaperSets.SingleAsync(s => s.Gid == "set1");
        var library = await db.Libraries.SingleAsync(l => l.Gid == "lib1");
        Assert.True(set.ContentRev >= p1.ContentRev);
        Assert.True(library.ContentRev >= set.ContentRev);
    }

    [Fact]
    public async Task Disabling_a_question_also_advances_the_paper_content_version()
    {
        var (connection, db) = await SeedAsync();
        using var _ = connection;
        using var __ = db;

        var before = (await db.Papers.SingleAsync(p => p.Gid == "p2")).ContentRev;
        var question = await db.Questions.SingleAsync(q => q.Gid == "q2");
        question.Disabled = 1;
        await db.SaveChangesAsync();
        db.ChangeTracker.Clear();

        var after = (await db.Papers.SingleAsync(p => p.Gid == "p2")).ContentRev;
        Assert.True(after > before);
    }

    [Fact]
    public async Task Saving_without_content_changes_does_not_create_a_false_update()
    {
        var (connection, db) = await SeedAsync();
        using var _ = connection;
        using var __ = db;

        var before = await db.Papers.AsNoTracking().ToDictionaryAsync(p => p.Gid, p => (p.ContentRev, p.UpdatedAt));
        // 分组标题不属于试卷内容；保存后不能把所有卷都标成有更新。
        var set = await db.PaperSets.SingleAsync(s => s.Gid == "set1");
        set.Title = "分组改名";
        await db.SaveChangesAsync();
        db.ChangeTracker.Clear();

        foreach (var paper in await db.Papers.AsNoTracking().ToListAsync())
        {
            Assert.Equal(before[paper.Gid].ContentRev, paper.ContentRev);
            Assert.Equal(before[paper.Gid].UpdatedAt, paper.UpdatedAt);
        }
    }

    [Fact]
    public async Task Paper_hash_ignores_trivial_formatting_but_not_answer_changes()
    {
        var (connection, db) = await SeedAsync();
        using var _ = connection;
        using var __ = db;

        var questions = await db.Questions.Where(q => q.PaperGid == "p2").AsNoTracking().ToListAsync();
        var paper = await db.Papers.AsNoTracking().SingleAsync(p => p.Gid == "p2");
        var first = ContentVersioning.PaperHash(paper, questions);

        questions[0].Answer = "D";
        var second = ContentVersioning.PaperHash(paper, questions);
        Assert.NotEqual(first, second);

        questions[0].Answer = "B";
        Assert.Equal(first, ContentVersioning.PaperHash(paper, questions));
    }

    [Fact]
    public void Document_hash_is_stable_for_equivalent_document_payloads()
    {
        var a = "{\"title\":\"常识\",\"items\":[{\"id\":\"i1\",\"text\":\"甲\"}]}";
        var reordered = "{\"items\":[{\"text\":\"甲\",\"id\":\"i1\"}],\"title\":\"常识\"}";
        Assert.Equal(ContentVersioning.DocumentHash(a), ContentVersioning.DocumentHash(reordered));
        Assert.Equal(ContentVersioning.DocumentHash(a), ContentVersioning.DocumentHash(a + "\n  "));
        Assert.NotEqual(ContentVersioning.DocumentHash(a),
            ContentVersioning.DocumentHash(a.Replace("甲", "乙")));
    }
}
