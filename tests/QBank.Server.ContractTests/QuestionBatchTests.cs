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
    public async Task Manual_score_protected_force_is_one_batch_and_undo_skips_later_edit()
    {
        using (var scope = _host.Services.CreateScope())
        {
            var db = scope.ServiceProvider.GetRequiredService<QBankDbContext>();
            (await db.Questions.SingleAsync(q => q.Gid == "q1")).Score = 15;
            (await db.Questions.SingleAsync(q => q.Gid == "q2")).Score = 20;
            db.Questions.Add(new Question { Gid = "q3", PaperGid = "p1", Position = 2, Type = "subjective",
                Stem = "三", Answer = "要点", Keywords = "要点", Score = 30, Rev = 1 });
            await db.SaveChangesAsync();
        }
        _client.DefaultRequestHeaders.Authorization = new("Bearer", _token);
        async Task Edit(string gid, int rev, double score)
        {
            var response = await _client.PutAsJsonAsync("/v1/questions/" + gid, new
            {
                baseRev = rev, payload = new { type = "subjective", stem = "手工修改", answer = "要点", keywords = "要点", score }
            });
            Assert.True(response.IsSuccessStatusCode, await response.Content.ReadAsStringAsync());
        }
        async Task<JsonElement> Batch(double score, bool force)
        {
            using var scope = _host.Services.CreateScope();
            var db = scope.ServiceProvider.GetRequiredService<QBankDbContext>();
            var targets = await db.Questions.AsNoTracking().Select(q => new { gid = q.Gid, baseRev = q.Rev }).ToArrayAsync();
            var response = await _client.SendAsync(Request(new { action = "set_score", score, overrideManual = force, questions = targets }));
            Assert.True(response.IsSuccessStatusCode, await response.Content.ReadAsStringAsync());
            return await response.Content.ReadFromJsonAsync<JsonElement>();
        }
        await Edit("q3", 1, 35);
        var previewResponse = await _client.PostAsJsonAsync("/v1/papers/p1/questions/batch/preview", new
        {
            action = "set_score", score = 10,
            questions = new[] { new { gid = "q1", baseRev = 2 }, new { gid = "q2", baseRev = 3 }, new { gid = "q3", baseRev = 2 } }
        });
        Assert.True(previewResponse.IsSuccessStatusCode, await previewResponse.Content.ReadAsStringAsync());
        var preview = await previewResponse.Content.ReadFromJsonAsync<JsonElement>();
        Assert.Equal(55, preview.GetProperty("totalScore").GetDouble());
        Assert.Equal("q3", preview.GetProperty("skipped")[0].GetString());
        using (var scope = _host.Services.CreateScope())
        {
            var db = scope.ServiceProvider.GetRequiredService<QBankDbContext>();
            Assert.Equal(0, await db.QuestionBatchHistory.CountAsync());
            Assert.Equal(70, await db.Questions.SumAsync(q => q.Score));
        }
        var first = await Batch(10, false);
        Assert.Equal(55, first.GetProperty("totalScore").GetDouble());
        Assert.Equal("q3", first.GetProperty("skipped")[0].GetString());
        var forced = await Batch(10, true);
        Assert.Equal(30, forced.GetProperty("totalScore").GetDouble());
        var next = await Batch(11, false);
        Assert.Equal(32, next.GetProperty("totalScore").GetDouble());
        Assert.Equal("q3", next.GetProperty("skipped")[0].GetString());
        int rev;
        using (var scope = _host.Services.CreateScope())
            rev = await scope.ServiceProvider.GetRequiredService<QBankDbContext>().Questions
                .Where(q => q.Gid == "q2").Select(q => q.Rev).SingleAsync();
        await Edit("q2", rev, 40);
        var batchId = next.GetProperty("batchId").GetString();
        var undo = await _client.PostAsync("/v1/papers/p1/questions/batch/" + batchId + "/undo", null);
        Assert.True(undo.IsSuccessStatusCode, await undo.Content.ReadAsStringAsync());
        var result = await undo.Content.ReadFromJsonAsync<JsonElement>();
        Assert.Equal("q2", result.GetProperty("skipped")[0].GetString());
        Assert.Equal(60, result.GetProperty("totalScore").GetDouble());
        using (var scope = _host.Services.CreateScope())
        {
            var db = scope.ServiceProvider.GetRequiredService<QBankDbContext>();
            var values = await db.Questions.AsNoTracking().OrderBy(q => q.Gid).Select(q => q.Score).ToListAsync();
            Assert.Equal(new double[] { 10, 40, 10 }, values);
            Assert.Equal(1, (await db.QuestionBatchOverrides.SingleAsync(x => x.QuestionGid == "q3")).ScoreManual);
        }
        Assert.Equal(HttpStatusCode.Conflict, (await _client.PostAsync("/v1/papers/p1/questions/batch/" + batchId + "/undo", null)).StatusCode);
        Assert.Equal(HttpStatusCode.NotFound, (await _client.PostAsync("/v1/papers/p1/questions/batch/unowned/undo", null)).StatusCode);
        var history = await _client.GetFromJsonAsync<JsonElement>("/v1/papers/p1/questions/batch/history");
        Assert.Equal(3, history.GetProperty("batches").GetArrayLength());
        Assert.True(history.GetProperty("batches")[0].GetProperty("undoneAt").GetInt64() > 0);
    }
    [Fact]
    public async Task Editing_type_protects_only_type_and_keeps_explicit_writing_rules_after_reload()
    {
        _client.DefaultRequestHeaders.Authorization = new("Bearer", _token);
        var edit = await _client.PutAsJsonAsync("/v1/questions/q1", new
        {
            baseRev = 2,
            payload = new
            {
                type = "subjective", stem = "材料作文", score = 5, answer = "参考", keywords = "要点",
                responseSpec = new { version = 1, kind = "longText", countUnit = "chars", hardMax = false, gridPaper = true, gridCols = 20 },
            },
        });
        Assert.True(edit.IsSuccessStatusCode, await edit.Content.ReadAsStringAsync());
        var detail = await _client.GetFromJsonAsync<JsonElement>("/v1/papers/p1/completeness");
        var item = detail.GetProperty("items")[0];
        Assert.True(item.GetProperty("typeManual").GetBoolean());
        Assert.False(item.GetProperty("scoreManual").GetBoolean());
        var questions = new[] { new { gid = "q1", baseRev = 3 } };
        var keep = await _client.SendAsync(Request(new { action = "set_type", type = "fill", questions }));
        Assert.True(keep.IsSuccessStatusCode, await keep.Content.ReadAsStringAsync());
        Assert.Equal("q1", (await keep.Content.ReadFromJsonAsync<JsonElement>()).GetProperty("skipped")[0].GetString());
        var score = await _client.SendAsync(Request(new { action = "set_score", score = 10, questions }));
        Assert.True(score.IsSuccessStatusCode, await score.Content.ReadAsStringAsync());
        using var scope = _host.Services.CreateScope();
        var db = scope.ServiceProvider.GetRequiredService<QBankDbContext>();
        var saved = await db.Questions.AsNoTracking().SingleAsync(q => q.Gid == "q1");
        Assert.Equal(10, saved.Score);
        Assert.Equal("subjective", saved.Type);
        using var json = JsonDocument.Parse(saved.ResponseJson);
        Assert.Equal("chars", json.RootElement.GetProperty("countUnit").GetString());
        Assert.False(json.RootElement.GetProperty("hardMax").GetBoolean());
        Assert.True(json.RootElement.GetProperty("gridPaper").GetBoolean());
    }

    [Fact]
    public void Server_csv_cloze_marker_survives_candidate_and_submission_payload()
    {
        var bytes = System.Text.Encoding.UTF8.GetBytes("题型,题干,答案\n完形填空,三空,one||two||three\n");
        var result = QBank.Server.Domain.ImportParser.Parse("synthetic.csv", bytes);
        var item = Assert.Single(Assert.Single(result.Candidates).Questions);
        Assert.Equal("fill", item.Type);
        Assert.True(item.Cloze);
        var payload = QBank.Server.Domain.ImportCommit.ToQuestionPayload(JsonSerializer.SerializeToElement(item, JsonSerializerOptions.Web));
        var row = new Question();
        QBank.Server.Domain.ContentStore.FillQuestion(row, payload, 1);
        Assert.Equal("fill", row.Type);
        Assert.True(JsonDocument.Parse(row.ResponseJson).RootElement.GetProperty("cloze").GetBoolean());
        Assert.Equal("one||two||three", row.Answer);
    }
    [Fact]
    public void Batch_route_is_not_exposed_to_learning_client()
    {
        Assert.True(RouteRoles.IsEditorOnly("/v1/papers/p1/questions/batch"));
    }
}
