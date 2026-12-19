using System.Text.Json.Nodes;
using QBank.Server.Domain;
using Microsoft.EntityFrameworkCore;
using QBank.Server.Data;
using QBank.Server.Data.Entities;
using Xunit;

namespace QBank.Server.ContractTests;

public class ReciteImportTests
{
    private static Dictionary<string, JsonObject> Defaults() =>
        new[] { "words", "library", "common", "mindmap" }.ToDictionary(k => k, ReciteContent.Default);

    [Fact]
    public void DefaultContentKeepsMapAndSeparatePairs()
    {
        var docs = Defaults();
        var plan = ReciteImport.ConvertDocuments(docs);
        var map = Assert.Single(plan.Items, i => i.Body["id"]?.ToString() == "d06");
        var link = Assert.Single(plan.Links, l => l.FirstId == map.Id);
        var pairs = plan.Items.Single(i => i.Id == link.SecondId);
        Assert.Equal(14, pairs.Body["pairs"]!.AsArray().Count);
        Assert.Null(map.Body["pairs"]);
        Assert.NotEmpty(map.Body["nodes"]!.AsArray());
        Assert.Equal(docs["library"]["items"]!.AsArray().Count, plan.Items.Count(i => i.Source.StartsWith("library/")));
        Assert.Contains(plan.Items, i => i.Source.StartsWith("words/"));
        Assert.All(plan.Items, i => Assert.Contains(plan.Folders, f => f.Id == i.FolderId && f.WorkspaceId == i.WorkspaceId));
    }

    [Fact]
    public async Task ImportIsAtomicAndScopedByAccount()
    {
        await using var db = new QBankDbContext(new DbContextOptionsBuilder<QBankDbContext>()
            .UseSqlite("Data Source=:memory:;Foreign Keys=True").Options);
        await db.Database.OpenConnectionAsync();
        await db.Database.EnsureCreatedAsync();
        db.ReciteDocs.Add(new ReciteDocRow { AccountId = "a", Subject = "words", PayloadJson = """{"words":[]}""" });
        await db.SaveChangesAsync();
        Assert.True(await ReciteMigration.ImportAsync(db, "a"));
        Assert.False(await ReciteMigration.ImportAsync(db, "a"));
        Assert.Equal(0, await db.Database.SqlQueryRaw<int>(
            "SELECT count(*) AS Value FROM recite_migrations WHERE source LIKE 'words/%'").SingleAsync());
        await db.Database.ExecuteSqlRawAsync("""
            CREATE TRIGGER fail_import BEFORE INSERT ON recite_items
            BEGIN SELECT RAISE(ABORT, 'test failure'); END;
            """);
        await Assert.ThrowsAsync<Microsoft.Data.Sqlite.SqliteException>(() => ReciteMigration.ImportAsync(db, "b"));
        Assert.Equal(0, await db.Database.SqlQueryRaw<int>(
            "SELECT count(*) AS Value FROM recite_workspaces WHERE account_id='b'").SingleAsync());
        await db.Database.ExecuteSqlRawAsync("DROP TRIGGER fail_import");
        Assert.True(await ReciteMigration.ImportAsync(db, "b"));
        Assert.True(await db.Database.SqlQueryRaw<int>(
            "SELECT count(*) AS Value FROM recite_migrations WHERE account_id='b' AND source LIKE 'words/%'").SingleAsync() > 0);
    }

    [Fact]
    public void EmptyWordsAndMixedQuestions()
    {
        var docs = Defaults();
        docs["words"] = new JsonObject { ["words"] = new JsonArray() };
        docs["mindmap"] = JsonNode.Parse("""
            {"sections":[{"id":"a","mode":"list","topics":[{"id":"b","name":"章节","nodes":[{"text":"正文"}],
            "questions":[{"prompt":"提问","answer":"回答"}],"pairs":[{"left":"甲","right":"乙"}]}]}]}
            """)!.AsObject();
        var result = ReciteImport.ConvertDocuments(docs);
        Assert.DoesNotContain(result.Items, i => i.Source.StartsWith("words/"));
        Assert.Equal(2, result.Links.Count);
        Assert.Contains(result.Items, i => i.Body["answer"]?.ToString() == "回答");
        Assert.NotNull(docs["mindmap"]["sections"]![0]!["topics"]![0]!["questions"]);
    }
}
