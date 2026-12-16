using System.Net;
using System.Net.Http.Json;
using System.Text.Json;
using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Hosting;
using Microsoft.AspNetCore.TestHost;
using Microsoft.Data.Sqlite;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Hosting;
using QBank.Server.Data;
using QBank.Server.Data.Entities;
using QBank.Server.Domain;
using QBank.Server.Http;
using QBank.Server.Storage;
using Xunit;

namespace QBank.Server.ContractTests;

/// <summary>删组直接生效：组、卷、题与挂在上面的笔记 / 收藏一起走，练习记录留着。</summary>
public sealed class PaperSetDeleteTests : IAsyncLifetime
{
    private readonly SqliteConnection _connection = new("DataSource=:memory:");
    private IHost _host = null!;
    private HttpClient _client = null!;
    private string _token = "";

    public async Task InitializeAsync()
    {
        await _connection.OpenAsync();
        var builder = new HostBuilder().ConfigureWebHost(web =>
        {
            web.UseTestServer();
            web.ConfigureServices(services =>
            {
                services.AddDbContext<QBankDbContext>(o => o.UseSqlite(_connection));
                services.AddSingleton(new MediaStore(Path.Combine(Path.GetTempPath(), "qbank-delete-set-tests-media")));
                services.AddRouting();
            });
            web.Configure(app =>
            {
                app.UseRouting();
                app.UseEndpoints(endpoints => endpoints.MapEditorEndpoints());
            });
        });
        _host = await builder.StartAsync();
        _client = _host.GetTestClient();
        using var scope = _host.Services.CreateScope();
        var db = scope.ServiceProvider.GetRequiredService<QBankDbContext>();
        await db.Database.EnsureCreatedAsync();
        db.EnsureExtraSchema();
        db.Accounts.AddRange(
            new Account { Id = "a1", Identifier = "one" },
            new Account { Id = "a2", Identifier = "two" });
        db.Libraries.Add(new Library { Gid = "l1", AccountId = "a1", Name = "库" });
        db.PaperSets.Add(new PaperSet { Gid = "s1", LibraryGid = "l1", Title = "组", Rev = 3 });
        db.Papers.Add(new Paper { Gid = "p1", SetGid = "s1", Name = "卷", TotalScore = 10 });
        db.Questions.AddRange(
            new Question
            {
                Gid = "q1", PaperGid = "p1", Position = 0, Type = "single", Stem = "一", Answer = "A",
                OptionsJson = """[{"key":"A","text":"甲"},{"key":"B","text":"乙"}]""", Score = 5,
            },
            new Question
            {
                Gid = "q2", PaperGid = "p1", Position = 1, Type = "subjective", Stem = "二", Answer = "要点",
                Keywords = "要点", Score = 5,
            });
        db.Notes.Add(new NoteRow { QuestionGid = "q1", AccountId = "a1", Text = "笔记" });
        db.Favorites.Add(new FavoriteRow { QuestionGid = "q1", AccountId = "a1", Value = 1 });
        db.LessonScripts.Add(new LessonScriptRow { QuestionGid = "q2", AccountId = "a1", ScriptJson = "{}" });
        db.LessonAnnotations.Add(new LessonAnnotationRow
        {
            Id = "an1", AccountId = "a1", QuestionGid = "q1", PaperGid = "p1", RecordGid = "r1",
        });
        // 记录留着：删组不该抹掉历史成绩
        db.Records.Add(new RecordRow
        {
            Gid = "r1", AccountId = "a1", PaperGid = "p1", PaperName = "卷", Name = "第一次",
        });
        await db.SaveChangesAsync();
        _token = (await Accounts.IssueTokenAsync(db, "a1", Api.Now())).AccessToken;
    }

    public async Task DisposeAsync()
    {
        _client.Dispose();
        await _host.StopAsync();
        _host.Dispose();
        await _connection.DisposeAsync();
    }

    private HttpRequestMessage Delete(string gid, string token)
    {
        var request = new HttpRequestMessage(HttpMethod.Delete, $"/v1/sets/{gid}");
        request.Headers.Authorization = new System.Net.Http.Headers.AuthenticationHeaderValue("Bearer", token);
        return request;
    }

    [Fact]
    public async Task Replace_then_delete_preserves_original_questions_for_history()
    {
        using var scope = _host.Services.CreateScope();
        var db = scope.ServiceProvider.GetRequiredService<QBankDbContext>();
        db.RecordAnswers.Add(new RecordAnswerRow { RecordGid = "r1", QuestionGid = "q1" });
        await db.SaveChangesAsync();
        using var payload = JsonDocument.Parse("""[{"gid":"q1","stem":"新版","answer":"B"}]""");
        await ContentStore.ReplaceQuestionsAsync(db, "p1", payload.RootElement, Api.Now());
        await db.SaveChangesAsync();
        Assert.Equal("新版", (await db.Questions.SingleAsync()).Stem);
        var frozen = await db.RecordQuestionSnapshots.SingleAsync();
        using var snapshot = JsonDocument.Parse(frozen.ContentJson);
        Assert.Equal("一", snapshot.RootElement.GetProperty("stem").GetString());
        Assert.Equal("A", snapshot.RootElement.GetProperty("answer").GetString());
        Assert.Equal(HttpStatusCode.OK, (await _client.SendAsync(Delete("s1", _token))).StatusCode);
        Assert.Equal(2, await ContentStore.HistoricalQuestions(db, "a1").CountAsync());
        Assert.Empty(await ContentStore.HistoricalQuestions(db, "a2").ToListAsync());
    }

    [Fact]
    public async Task Delete_hides_content_and_preserves_history()
    {
        var response = await _client.SendAsync(Delete("s1", _token));
        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        using var doc = JsonDocument.Parse(await response.Content.ReadAsStringAsync());
        Assert.Equal(1, doc.RootElement.GetProperty("deletedPapers").GetInt32());
        Assert.Equal(2, doc.RootElement.GetProperty("deletedQuestions").GetInt32());

        using var scope = _host.Services.CreateScope();
        var db = scope.ServiceProvider.GetRequiredService<QBankDbContext>();
        Assert.Empty(await db.PaperSets.ToListAsync());
        Assert.Empty(await db.Papers.ToListAsync());
        Assert.Empty(await db.Questions.ToListAsync());
        Assert.Single(await db.PaperSets.IgnoreQueryFilters().Where(s => s.DeletedAt > 0).ToListAsync());
        Assert.Single(await db.Papers.IgnoreQueryFilters().Where(p => p.DeletedAt > 0).ToListAsync());
        Assert.Equal(2, await db.Questions.IgnoreQueryFilters().CountAsync(q => q.DeletedAt > 0));
        Assert.Single(await db.Notes.ToListAsync());
        Assert.Single(await db.Favorites.ToListAsync());
        Assert.Single(await db.LessonScripts.ToListAsync());
        Assert.Single(await db.LessonAnnotations.ToListAsync());
        Assert.Single(await db.Records.ToListAsync());
        Assert.Contains(await db.Changes.ToListAsync(), c => c.Entity == "set" && c.Op == "delete" && c.Gid == "s1");
        Assert.Contains(await db.AuditLogs.ToListAsync(), a => a.Action == "set.delete" && a.Gid == "s1");
    }

    [Fact]
    public async Task Delete_parent_set_also_removes_child_sets()
    {
        using (var seed = _host.Services.CreateScope())
        {
            var db = seed.ServiceProvider.GetRequiredService<QBankDbContext>();
            db.PaperSets.Add(new PaperSet { Gid = "s1c", LibraryGid = "l1", Title = "子组", ParentGid = "s1", Rev = 1 });
            db.Papers.Add(new Paper { Gid = "pc", SetGid = "s1c", Name = "子卷", TotalScore = 1 });
            db.Questions.Add(new Question
            {
                Gid = "qc", PaperGid = "pc", Position = 0, Type = "single", Stem = "子题", Answer = "A",
                OptionsJson = """[{"key":"A","text":"甲"},{"key":"B","text":"乙"}]""", Score = 1,
            });
            await db.SaveChangesAsync();
        }

        var response = await _client.SendAsync(Delete("s1", _token));
        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        using var doc = JsonDocument.Parse(await response.Content.ReadAsStringAsync());
        Assert.Equal(2, doc.RootElement.GetProperty("deletedSets").GetInt32());
        Assert.Equal(2, doc.RootElement.GetProperty("deletedPapers").GetInt32());
        Assert.Equal(3, doc.RootElement.GetProperty("deletedQuestions").GetInt32());

        using var scope = _host.Services.CreateScope();
        var check = scope.ServiceProvider.GetRequiredService<QBankDbContext>();
        Assert.Empty(await check.PaperSets.ToListAsync());
        Assert.Empty(await check.Papers.ToListAsync());
        Assert.Empty(await check.Questions.ToListAsync());
        // 子组的删除也要进变更流，别的设备刷新目录时不会留下一条点不开的组
        var changes = await check.Changes.ToListAsync();
        Assert.Contains(changes, c => c.Entity == "set" && c.Op == "delete" && c.Gid == "s1");
        Assert.Contains(changes, c => c.Entity == "set" && c.Op == "delete" && c.Gid == "s1c");
    }

    [Fact]
    public async Task Delete_other_accounts_set_is_not_found()
    {
        string token;
        using (var seed = _host.Services.CreateScope())
        {
            token = (await Accounts.IssueTokenAsync(
                seed.ServiceProvider.GetRequiredService<QBankDbContext>(), "a2", Api.Now())).AccessToken;
        }
        var response = await _client.SendAsync(Delete("s1", token));
        Assert.Equal(HttpStatusCode.NotFound, response.StatusCode);

        using var scope = _host.Services.CreateScope();
        var db = scope.ServiceProvider.GetRequiredService<QBankDbContext>();
        Assert.Single(await db.PaperSets.ToListAsync());
    }
}
