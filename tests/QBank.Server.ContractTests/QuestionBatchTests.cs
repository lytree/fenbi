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
using QBank.Server.Http;
using QBank.Server.Storage;
using Xunit;

namespace QBank.Server.ContractTests;

public sealed class QuestionBatchTests : IAsyncLifetime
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
                services.AddSingleton(new MediaStore(Path.Combine(Path.GetTempPath(), "qbank-batch-tests-media")));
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
        db.Accounts.Add(new Account { Id = "a1", Identifier = "one" });
        db.Libraries.Add(new Library { Gid = "l1", AccountId = "a1", Name = "库" });
        db.PaperSets.Add(new PaperSet { Gid = "s1", LibraryGid = "l1", Title = "组" });
        db.Papers.Add(new Paper { Gid = "p1", SetGid = "s1", Name = "卷", TotalScore = 10 });
        db.Questions.AddRange(
            new Question
            {
                Gid = "q1", PaperGid = "p1", Position = 0, Type = "single", Stem = "一", Answer = "A",
                OptionsJson = """[{"key":"A","text":"甲"},{"key":"B","text":"乙"}]""", Score = 5, Rev = 2,
            },
            new Question
            {
                Gid = "q2", PaperGid = "p1", Position = 1, Type = "subjective", Stem = "二", Answer = "要点",
                Keywords = "要点", Score = 5, Rev = 3,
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

    private HttpRequestMessage Request(object body)
    {
        var request = new HttpRequestMessage(HttpMethod.Put, "/v1/papers/p1/questions/batch")
        {
            Content = JsonContent.Create(body),
        };
        request.Headers.Authorization = new System.Net.Http.Headers.AuthenticationHeaderValue("Bearer", _token);
        return request;
    }

    [Fact]
    public async Task Move_keeps_questions_and_history_and_rejects_stale_or_foreign_targets()
    {
        using var scope = _host.Services.CreateScope();
        var db = scope.ServiceProvider.GetRequiredService<QBankDbContext>();
        db.Libraries.Add(new Library { Gid = "other", AccountId = "a2", Name = "其他库" });
        db.PaperSets.AddRange(new PaperSet { Gid = "s2", LibraryGid = "l1" },
            new PaperSet { Gid = "foreign", LibraryGid = "other" });
        await db.SaveChangesAsync();
        var before = await db.PaperSets.AsNoTracking().ToDictionaryAsync(s => s.Gid, s => s.ContentRev);
        _client.DefaultRequestHeaders.Authorization = new("Bearer", _token);
        const string path = "/v1/papers/p1";
        var saved = await _client.PostAsync(path + "/versions", null);
        saved.EnsureSuccessStatusCode();
        var id = (await saved.Content.ReadFromJsonAsync<JsonElement>()).GetProperty("version").GetProperty("id").GetString();
        var invalid = await _client.PutAsJsonAsync(path + "/set", new { baseRev = 1, setGid = "foreign" });
        Assert.Equal(HttpStatusCode.NotFound, invalid.StatusCode);
        var moved = await _client.PutAsJsonAsync(path + "/set", new { baseRev = 1, setGid = "s2" });
        moved.EnsureSuccessStatusCode();
        var stale = await _client.PutAsJsonAsync(path + "/set", new { baseRev = 1, setGid = "s1" });
        Assert.Equal(HttpStatusCode.Conflict, stale.StatusCode);
        var snapshot = await _client.GetFromJsonAsync<JsonElement>(path + "/versions/" + id);
        Assert.Equal("s1", snapshot.GetProperty("paper").GetProperty("setGid").GetString());
        Assert.Equal("甲", snapshot.GetProperty("questions")[0].GetProperty("options")[0].GetProperty("text").GetString());
        Assert.Equal("s2", (await db.Papers.AsNoTracking().SingleAsync()).SetGid);
        Assert.Equal(2, await db.Questions.CountAsync(q => q.PaperGid == "p1"));
        Assert.Equal(1, await db.PaperVersions.CountAsync());
        foreach (var set in await db.PaperSets.AsNoTracking().Where(s => s.LibraryGid == "l1").ToListAsync())
            Assert.True(set.ContentRev > before[set.Gid]);
    }

    [Fact]
    public async Task Score_batch_updates_all_revisions_and_paper_total()
    {
        var response = await _client.SendAsync(Request(new
        {
            action = "set_score",
            score = 4.5,
            questions = new[] { new { gid = "q1", baseRev = 2 }, new { gid = "q2", baseRev = 3 } },
        }));
        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        using var doc = JsonDocument.Parse(await response.Content.ReadAsStringAsync());
        Assert.Equal(2, doc.RootElement.GetProperty("updated").GetArrayLength());

        using var scope = _host.Services.CreateScope();
        var db = scope.ServiceProvider.GetRequiredService<QBankDbContext>();
        Assert.All(await db.Questions.ToListAsync(), q => Assert.Equal(4.5, q.Score, 3));
        Assert.All(await db.Questions.ToListAsync(), q => Assert.Equal(q.Gid == "q1" ? 3 : 4, q.Rev));
        Assert.Equal(9, (await db.Papers.SingleAsync()).TotalScore, 3);
    }

    [Fact]
    public async Task One_stale_revision_prevents_entire_batch()
    {
        var response = await _client.SendAsync(Request(new
        {
            action = "set_score",
            score = 9,
            questions = new[] { new { gid = "q1", baseRev = 2 }, new { gid = "q2", baseRev = 999 } },
        }));
        Assert.Equal(HttpStatusCode.Conflict, response.StatusCode);
        using var scope = _host.Services.CreateScope();
        var db = scope.ServiceProvider.GetRequiredService<QBankDbContext>();
        Assert.Equal(5, (await db.Questions.SingleAsync(q => q.Gid == "q1")).Score, 3);
        Assert.Equal(2, (await db.Questions.SingleAsync(q => q.Gid == "q1")).Rev);
        Assert.Equal(10, (await db.Papers.SingleAsync()).TotalScore, 3);
    }

    [Fact]
    public async Task Invalid_type_change_rolls_back_entire_batch()
    {
        var response = await _client.SendAsync(Request(new
        {
            action = "set_type",
            type = "single",
            questions = new[] { new { gid = "q2", baseRev = 3 } },
        }));
        // q2 没有选项，改单选会产生结构错误；即使内存中已改分也不能保存。
        Assert.Equal(HttpStatusCode.BadRequest, response.StatusCode);
        using var scope = _host.Services.CreateScope();
        var db = scope.ServiceProvider.GetRequiredService<QBankDbContext>();
        var q2 = await db.Questions.SingleAsync(q => q.Gid == "q2");
        Assert.Equal("subjective", q2.Type);
        Assert.Equal(3, q2.Rev);
    }

    [Fact]
    public void Batch_route_is_not_exposed_to_learning_client()
    {
        Assert.True(RouteRoles.IsEditorOnly("/v1/papers/p1/questions/batch"));
    }
}
