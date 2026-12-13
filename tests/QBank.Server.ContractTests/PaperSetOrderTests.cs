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
using QBank.Server.Endpoints.Content;
using QBank.Server.Endpoints.Sync;
using QBank.Server.Http;
using QBank.Server.Storage;
using Xunit;

namespace QBank.Server.ContractTests;

/// <summary>
/// 套卷顺序存在服务端：拖一次写一个 sort_order 序列，别的设备 / 浏览器刷新后看到同一个次序。
/// 顺序只是列表偏好，不是内容版本——不碰 rev / content_rev，App 不会因此重下内容。
/// </summary>
public sealed class PaperSetOrderTests : IAsyncLifetime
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
                services.AddSingleton(new MediaStore(Path.Combine(Path.GetTempPath(), "qbank-set-order-tests-media")));
                services.AddRouting();
            });
            web.Configure(app =>
            {
                app.UseRouting();
                // 编辑器写 /v1/sets/order，学习端只读 /v1/sets：两个目录都要挂上。
                app.UseEndpoints(endpoints =>
                {
                    endpoints.MapLibraryReadEndpoints();
                    endpoints.MapPaperReadEndpoints();
                    endpoints.MapQuestionReadEndpoints();
                    endpoints.MapSyncEndpoints();
                    endpoints.MapContentVersionEndpoints();
                    endpoints.MapEditorEndpoints();
                    endpoints.MapRoleAliases();
                });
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
        db.Libraries.AddRange(
            new Library { Gid = "l1", AccountId = "a1", Name = "库一" },
            new Library { Gid = "l2", AccountId = "a1", Name = "库二" },
            new Library { Gid = "lx", AccountId = "a2", Name = "别人的库" });
        // 三个组排序值相同，更新时间与 gid 顺序相反。
        // 建组时 ContentVersioning 会把 UpdatedAt 统一改成“现在”，所以这里存完再补回有区分度的时间。
        db.PaperSets.AddRange(
            new PaperSet { Gid = "s1", LibraryGid = "l1", Title = "一", Rev = 1 },
            new PaperSet { Gid = "s2", LibraryGid = "l1", Title = "二", Rev = 1 },
            new PaperSet { Gid = "s3", LibraryGid = "l2", Title = "三", Rev = 1 },
            new PaperSet { Gid = "sx", LibraryGid = "lx", Title = "别人的", Rev = 1 });
        await db.SaveChangesAsync();
        foreach (var (gid, at) in new[] { ("s1", 100L), ("s2", 200L), ("s3", 300L), ("sx", 400L) })
        {
            var row = await db.PaperSets.FirstAsync(s => s.Gid == gid);
            row.UpdatedAt = at;
        }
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

    private async Task<HttpResponseMessage> PostOrderAsync(object body)
    {
        var request = new HttpRequestMessage(HttpMethod.Post, "/v1/sets/order")
        {
            Content = JsonContent.Create(body),
        };
        request.Headers.Authorization = new System.Net.Http.Headers.AuthenticationHeaderValue("Bearer", _token);
        return await _client.SendAsync(request);
    }

    [Fact]
    public async Task Only_published_downloadable_papers_reach_the_learning_catalog()
    {
        using var scope = _host.Services.CreateScope();
        var db = scope.ServiceProvider.GetRequiredService<QBankDbContext>();
        db.Papers.AddRange(
            new Paper { Gid = "draft", SetGid = "s1" },
            new Paper { Gid = "locked", SetGid = "s1", Published = true },
            new Paper { Gid = "open", SetGid = "s1", Published = true, AllowDownload = true },
            new Paper { Gid = "off", SetGid = "s1", Published = true, AllowDownload = true, Disabled = 1 },
            new Paper { Gid = "other", SetGid = "sx", Published = true, AllowDownload = true });
        db.Questions.AddRange(
            new Question { Gid = "q-draft", PaperGid = "draft" },
            new Question { Gid = "q-open", PaperGid = "open" });
        await db.SaveChangesAsync();
        _client.DefaultRequestHeaders.Authorization = new("Bearer", _token);
        foreach (var url in new[] { "/v1/papers?includeDisabled=true", "/v1/client/papers", "/v1/content/versions" })
        {
            var result = await _client.GetFromJsonAsync<JsonElement>(url);
            Assert.Equal("open", Assert.Single(result.GetProperty("papers").EnumerateArray()).GetProperty("gid").GetString());
        }
        foreach (var gid in new[] { "draft", "locked", "off", "other" })
            Assert.Equal(HttpStatusCode.NotFound, (await _client.GetAsync($"/v1/papers/{gid}?includeDisabled=true")).StatusCode);
        Assert.Equal(HttpStatusCode.OK, (await _client.GetAsync("/v1/papers/open")).StatusCode);
        Assert.Equal(HttpStatusCode.NotFound, (await _client.GetAsync("/v1/questions/q-draft")).StatusCode);
        Assert.Equal(HttpStatusCode.OK, (await _client.GetAsync("/v1/questions/q-open")).StatusCode);
        var groups = await _client.GetFromJsonAsync<JsonElement>("/v1/sets");
        var group = groups.GetProperty("sets").EnumerateArray().Single(s => s.GetProperty("gid").GetString() == "s1");
        Assert.Equal(1, group.GetProperty("paperCount").GetInt32());
        Assert.Equal(1, group.GetProperty("questionCount").GetInt32());
        var editor = await _client.GetFromJsonAsync<JsonElement>("/v1/editor/papers");
        var draft = editor.GetProperty("papers").EnumerateArray().Single(p => p.GetProperty("gid").GetString() == "draft");
        var change = new { baseRev = draft.GetProperty("rev").GetInt32(), payload = new { published = true, allowDownload = true } };
        Assert.Equal(HttpStatusCode.Forbidden, (await _client.PutAsJsonAsync("/v1/client/papers/draft/config", change)).StatusCode);
        var published = await _client.PutAsJsonAsync("/v1/editor/papers/draft/config", change);
        published.EnsureSuccessStatusCode();
        Assert.Equal(HttpStatusCode.OK, (await _client.GetAsync("/v1/client/papers/draft")).StatusCode);
        var updated = await published.Content.ReadFromJsonAsync<JsonElement>();
        var lockDownload = new { baseRev = updated.GetProperty("rev").GetInt32(), payload = new { published = true, allowDownload = false } };
        (await _client.PutAsJsonAsync("/v1/editor/papers/draft/config", lockDownload)).EnsureSuccessStatusCode();
        Assert.Equal(HttpStatusCode.NotFound, (await _client.GetAsync("/v1/papers/draft")).StatusCode);
        var sync = await _client.GetFromJsonAsync<JsonElement>("/v1/sync/changes?expand=true");
        Assert.DoesNotContain(sync.GetProperty("changes").EnumerateArray(),
            c => c.GetProperty("gid").GetString() == "draft");
    }

    private async Task<List<string>> ListSetGidsAsync()
    {
        var sets = await ListSetsAsync();
        return sets.Select(s => s.Gid).ToList();
    }

    private async Task<List<(string Gid, string ParentGid)>> ListSetsAsync()
    {
        var request = new HttpRequestMessage(HttpMethod.Get, "/v1/sets");
        request.Headers.Authorization = new System.Net.Http.Headers.AuthenticationHeaderValue("Bearer", _token);
        var response = await _client.SendAsync(request);
        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        using var doc = JsonDocument.Parse(await response.Content.ReadAsStringAsync());
        return doc.RootElement.GetProperty("sets").EnumerateArray()
            .Select(s => (
                s.GetProperty("gid").GetString()!,
                s.GetProperty("parentGid").GetString()!))
            .ToList();
    }

    [Fact]
    public async Task Items_save_parent_and_number_siblings_per_parent()
    {
        var response = await PostOrderAsync(new
        {
            items = new object[]
            {
                new { gid = "s1", parentGid = "" },
                new { gid = "s3", parentGid = "" },
                new { gid = "s2", parentGid = "s1" },
            },
        });
        Assert.Equal(HttpStatusCode.OK, response.StatusCode);

        var sets = await ListSetsAsync();
        Assert.Contains(("s2", "s1"), sets);
        Assert.Contains(("s1", ""), sets);
        Assert.Contains(("s3", ""), sets);

        using var scope = _host.Services.CreateScope();
        var db = scope.ServiceProvider.GetRequiredService<QBankDbContext>();
        var rows = await db.PaperSets.AsNoTracking()
            .Where(s => s.LibraryGid != "lx")
            .Select(s => new { s.Gid, s.ParentGid, s.SortOrder }).ToListAsync();
        // 顶层两个各自从 0 起，子级独立编号
        Assert.Equal(0, rows.Single(r => r.Gid == "s1").SortOrder);
        Assert.Equal(1, rows.Single(r => r.Gid == "s3").SortOrder);
        Assert.Equal(0, rows.Single(r => r.Gid == "s2").SortOrder);
    }

    [Fact]
    public async Task Items_reject_cycles_and_unknown_parents()
    {
        // 先把 s2 挂到 s1 下面
        await PostOrderAsync(new
        {
            items = new object[] { new { gid = "s1", parentGid = "" }, new { gid = "s2", parentGid = "s1" } },
        });

        var cycle = await PostOrderAsync(new
        {
            items = new object[] { new { gid = "s1", parentGid = "s2" } },
        });
        Assert.Equal(HttpStatusCode.BadRequest, cycle.StatusCode);

        var unknownParent = await PostOrderAsync(new
        {
            items = new object[] { new { gid = "s1", parentGid = "nope" } },
        });
        Assert.Equal(HttpStatusCode.BadRequest, unknownParent.StatusCode);

        // 两次失败都不该改库：s2 仍挂在 s1 下面
        var sets = await ListSetsAsync();
        Assert.Contains(("s2", "s1"), sets);
    }

    [Fact]
    public async Task Sets_break_ties_by_gid_regardless_of_update_time()
    {
        Assert.Equal(["s1", "s2", "s3"], await ListSetGidsAsync());
    }

    [Fact]
    public async Task Paper_order_survives_edits_and_breaks_ties_by_gid()
    {
        _client.DefaultRequestHeaders.Authorization = new("Bearer", _token);
        async Task Push(string gid, int baseRev, object payload)
        {
            var response = await _client.PostAsJsonAsync("/v1/sync/push",
                new { items = new[] { new { entity = "paper", gid, baseRev, payload } } });
            response.EnsureSuccessStatusCode();
            var body = await response.Content.ReadFromJsonAsync<JsonElement>();
            Assert.Equal("applied", body.GetProperty("results")[0].GetProperty("status").GetString());
        }
        await Push("b", 0, new { setGid = "s1", name = "B", sortOrder = 1 });
        await Push("c", 0, new { setGid = "s1", name = "C", sortOrder = 0 });
        await Push("a", 0, new { setGid = "s1", name = "A", sortOrder = 1 });
        await Push("b", 1, new { name = "edited" });
        await Push("d", 0, new { setGid = "s1", name = "D" });
        var result = await _client.GetFromJsonAsync<JsonElement>("/v1/editor/papers?setGid=s1");
        var papers = result.GetProperty("papers").EnumerateArray().ToList();
        Assert.Equal(["c", "a", "b", "d"], papers.Select(p => p.GetProperty("gid").GetString()).ToList());
        Assert.Equal([0, 1, 1, 2], papers.Select(p => p.GetProperty("sortOrder").GetInt32()).ToList());
    }

    [Fact]
    public async Task Upgrade_freezes_old_order_only_once()
    {
        using var scope = _host.Services.CreateScope();
        var db = scope.ServiceProvider.GetRequiredService<QBankDbContext>();
        db.Papers.AddRange(new Paper { Gid = "a", SetGid = "s1" }, new Paper { Gid = "b", SetGid = "s1" });
        await db.SaveChangesAsync();
        await db.Database.ExecuteSqlRawAsync("""
            UPDATE papers SET updated_at = CASE gid WHEN 'b' THEN 20 ELSE 10 END;
            UPDATE paper_sets SET updated_at = CASE gid WHEN 's3' THEN 30 WHEN 's2' THEN 20 ELSE 10 END;
            ALTER TABLE papers RENAME COLUMN sort_order TO old_order;
            """);
        db.EnsurePaperMetadataColumns();
        await db.Database.ExecuteSqlRawAsync("UPDATE papers SET updated_at = 100 WHERE gid = 'a'");
        db.EnsurePaperMetadataColumns();
        Assert.Equal(["s3", "s2", "s1"], await ListSetGidsAsync());
        Assert.Equal(["b", "a"], await db.Papers.OrderBy(p => p.SortOrder).Select(p => p.Gid).ToListAsync());
    }

    [Fact]
    public async Task Order_is_saved_on_server_and_shared_across_devices()
    {
        var response = await PostOrderAsync(new { setGids = new[] { "s1", "s3", "s2" } });
        Assert.Equal(HttpStatusCode.OK, response.StatusCode);

        // 同一个账号换台设备（新 token 也算新会话）拉列表，次序一样
        Assert.Equal(["s1", "s3", "s2"], await ListSetGidsAsync());

        using var scope = _host.Services.CreateScope();
        var db = scope.ServiceProvider.GetRequiredService<QBankDbContext>();
        var stored = await db.PaperSets.AsNoTracking()
            .Where(s => s.LibraryGid != "lx")
            .OrderBy(s => s.SortOrder).Select(s => new { s.Gid, s.SortOrder }).ToListAsync();
        Assert.Equal([0, 1, 2], stored.Select(s => s.SortOrder).ToList());
        Assert.Equal(["s1", "s3", "s2"], stored.Select(s => s.Gid).ToList());
    }

    [Fact]
    public async Task Order_does_not_touch_rev_or_content_rev()
    {
        int contentRevBefore;
        using (var before = _host.Services.CreateScope())
        {
            var beforeDb = before.ServiceProvider.GetRequiredService<QBankDbContext>();
            contentRevBefore = (await beforeDb.PaperSets.AsNoTracking().FirstAsync(s => s.Gid == "s1")).ContentRev;
        }

        await PostOrderAsync(new { setGids = new[] { "s2", "s1", "s3" } });

        using var scope = _host.Services.CreateScope();
        var db = scope.ServiceProvider.GetRequiredService<QBankDbContext>();
        var s1 = await db.PaperSets.AsNoTracking().FirstAsync(s => s.Gid == "s1");
        Assert.Equal(1, s1.Rev);
        // 顺序是列表偏好，不是内容版本：不能因为拖一下就让 App 重下内容
        Assert.Equal(contentRevBefore, s1.ContentRev);
        Assert.Empty(await db.Changes.ToListAsync());
    }

    [Fact]
    public async Task Unknown_and_foreign_gids_are_ignored_and_unlisted_sets_go_last()
    {
        // sx 是别的账号的组；nope 不存在；只传 s2，没传到的 s1 / s3 按原次序排到后面
        var response = await PostOrderAsync(new { setGids = new[] { "s2", "sx", "nope" } });
        Assert.Equal(HttpStatusCode.OK, response.StatusCode);

        Assert.Equal(["s2", "s1", "s3"], await ListSetGidsAsync());
        using var scope = _host.Services.CreateScope();
        var db = scope.ServiceProvider.GetRequiredService<QBankDbContext>();
        var foreign = await db.PaperSets.AsNoTracking().FirstAsync(s => s.Gid == "sx");
        Assert.Equal(0, foreign.SortOrder);
    }

    [Fact]
    public async Task Bad_payload_is_rejected()
    {
        Assert.Equal(HttpStatusCode.BadRequest, (await PostOrderAsync(new { setGids = Array.Empty<string>() })).StatusCode);
        Assert.Equal(HttpStatusCode.BadRequest, (await PostOrderAsync(new { nope = 1 })).StatusCode);

        // 失败不该改库
        Assert.Equal(["s1", "s2", "s3"], await ListSetGidsAsync());
    }

    [Fact]
    public async Task Another_account_cannot_reorder_this_accounts_sets()
    {
        string token;
        using (var seed = _host.Services.CreateScope())
        {
            token = (await Accounts.IssueTokenAsync(
                seed.ServiceProvider.GetRequiredService<QBankDbContext>(), "a2", Api.Now())).AccessToken;
        }
        var request = new HttpRequestMessage(HttpMethod.Post, "/v1/sets/order")
        {
            Content = JsonContent.Create(new { setGids = new[] { "s1" } }),
        };
        request.Headers.Authorization = new System.Net.Http.Headers.AuthenticationHeaderValue("Bearer", token);
        var response = await _client.SendAsync(request);
        Assert.Equal(HttpStatusCode.OK, response.StatusCode);

        // 另一个账号只排得动自己那一组，a1 的列表一点没变
        Assert.Equal(["s1", "s2", "s3"], await ListSetGidsAsync());
    }
}
