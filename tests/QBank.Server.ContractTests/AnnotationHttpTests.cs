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

public sealed class AnnotationHttpTests : IAsyncLifetime
{
    private readonly SqliteConnection _connection = new("DataSource=:memory:");
    private IHost _host = null!;
    private HttpClient _client = null!;
    private string _token = "";
    private string _otherToken = "";

    public async Task InitializeAsync()
    {
        await _connection.OpenAsync();
        var builder = new HostBuilder().ConfigureWebHost(web =>
        {
            web.UseTestServer();
            web.ConfigureServices(services =>
            {
                services.AddDbContext<QBankDbContext>(o => o.UseSqlite(_connection));
                services.AddSingleton(new MediaStore(Path.Combine(Path.GetTempPath(), "qbank-annotation-tests")));
                services.AddRouting();
                services.AddHttpClient("grading-ai");
            });
            web.Configure(app =>
            {
                app.UseRouting();
                app.UseEndpoints(e => e.MapEditorEndpoints());
            });
        });
        _host = await builder.StartAsync();
        _client = _host.GetTestClient();
        using var scope = _host.Services.CreateScope();
        var db = scope.ServiceProvider.GetRequiredService<QBankDbContext>();
        await db.Database.EnsureCreatedAsync();
        db.EnsureExtraSchema();
        db.Accounts.AddRange(new Account { Id = "a1", Identifier = "one" }, new Account { Id = "a2", Identifier = "two" });
        db.Libraries.Add(new Library { Gid = "l1", AccountId = "a1", Name = "库" });
        db.PaperSets.Add(new PaperSet { Gid = "s1", LibraryGid = "l1", Title = "组" });
        db.Papers.Add(new Paper { Gid = "p1", SetGid = "s1", Name = "卷" });
        await db.SaveChangesAsync();
        _token = (await Accounts.IssueTokenAsync(db, "a1", Api.Now())).AccessToken;
        _otherToken = (await Accounts.IssueTokenAsync(db, "a2", Api.Now())).AccessToken;
    }

    public async Task DisposeAsync()
    {
        _client.Dispose();
        await _host.StopAsync();
        _host.Dispose();
        await _connection.DisposeAsync();
    }

    private HttpRequestMessage Request(HttpMethod method, string path, string? token = null, object? body = null)
    {
        var req = new HttpRequestMessage(method, path);
        req.Headers.Authorization = new System.Net.Http.Headers.AuthenticationHeaderValue("Bearer", token ?? _token);
        if (body is not null) req.Content = JsonContent.Create(body);
        return req;
    }

    private static object Scope(string paper = "p1", string page = "slide-1", string fingerprint = "fp1") => new
    {
        paperGid = paper, recordGid = "", questionGid = "", pageKey = page,
        lessonStep = 0, contentFingerprint = fingerprint,
    };

    [Fact]
    public async Task DesktopLectureTicketIsAccountBoundSingleUseAndNotCredential()
    {
        using var scope = _host.Services.CreateScope();
        var db = scope.ServiceProvider.GetRequiredService<QBankDbContext>();
        var paper = await db.Papers.SingleAsync(p => p.Gid == "p1");
        paper.Published = true;
        db.Questions.Add(new Question { Gid = "q1", PaperGid = "p1", Stem = "题干" });
        await db.SaveChangesAsync();
        const string root = "/v1/editor/lecture-launches";
        using var noAuth = await _client.PostAsJsonAsync(root, new { paperGid = "p1" });
        Assert.Equal(HttpStatusCode.Unauthorized, noAuth.StatusCode);
        using var foreign = await _client.SendAsync(Request(HttpMethod.Post, root, _otherToken, new { paperGid = "p1" }));
        Assert.Equal(HttpStatusCode.NotFound, foreign.StatusCode);
        using var created = await _client.SendAsync(Request(HttpMethod.Post, root, body: new { paperGid = "p1", questionGid = "q1", lessonStep = 2 }));
        var payload = await created.EnsureSuccessStatusCode().Content.ReadFromJsonAsync<JsonElement>();
        var ticket = payload.GetProperty("ticket").GetString()!;
        Assert.Equal(43, ticket.Length);
        Assert.False(payload.TryGetProperty("accessToken", out _));
        Assert.InRange(payload.GetProperty("expiresAt").GetInt64() - Api.Now(), 1, 90_000);
        using var wrongAccount = await _client.SendAsync(Request(HttpMethod.Post, root + "/redeem", _otherToken, new { ticket }));
        Assert.Equal(HttpStatusCode.NotFound, wrongAccount.StatusCode);
        using var redeemed = await _client.SendAsync(Request(HttpMethod.Post, root + "/redeem", body: new { ticket }));
        var result = await redeemed.EnsureSuccessStatusCode().Content.ReadFromJsonAsync<JsonElement>();
        Assert.Equal("p1", result.GetProperty("paperGid").GetString());
        Assert.Equal("q1", result.GetProperty("questionGid").GetString());
        Assert.Equal(2, result.GetProperty("lessonStep").GetInt32());
        Assert.False(result.TryGetProperty("accessToken", out _));
        using var replay = await _client.SendAsync(Request(HttpMethod.Post, root + "/redeem", body: new { ticket }));
        Assert.Equal(HttpStatusCode.NotFound, replay.StatusCode);
    }

    [Fact]
    public async Task DesktopLectureTicketRejectsUnpublishedWrongQuestionAndRevalidatesAfterIssue()
    {
        using var scope = _host.Services.CreateScope();
        var db = scope.ServiceProvider.GetRequiredService<QBankDbContext>();
        const string root = "/v1/editor/lecture-launches";
        var paper = await db.Papers.SingleAsync(p => p.Gid == "p1");
        paper.Published = false;
        await db.SaveChangesAsync();
        using var draft = await _client.SendAsync(Request(HttpMethod.Post, root, body: new { paperGid = "p1" }));
        Assert.Equal(HttpStatusCode.NotFound, draft.StatusCode);
        paper.Published = true;
        db.Papers.Add(new Paper { Gid = "p2", SetGid = "s1", Name = "另一卷", Published = true });
        db.Questions.Add(new Question { Gid = "q2", PaperGid = "p2", Stem = "另一卷题" });
        await db.SaveChangesAsync();
        using var mismatch = await _client.SendAsync(Request(HttpMethod.Post, root, body: new { paperGid = "p1", questionGid = "q2" }));
        Assert.Equal(HttpStatusCode.BadRequest, mismatch.StatusCode);
        using var issued = await _client.SendAsync(Request(HttpMethod.Post, root, body: new { paperGid = "p1" }));
        var ticket = (await issued.EnsureSuccessStatusCode().Content.ReadFromJsonAsync<JsonElement>()).GetProperty("ticket").GetString()!;
        paper.Published = false;
        await db.SaveChangesAsync();
        using var invalidated = await _client.SendAsync(Request(HttpMethod.Post, root + "/redeem", body: new { ticket }));
        Assert.Equal(HttpStatusCode.NotFound, invalidated.StatusCode);
        using var malformed = await _client.SendAsync(Request(HttpMethod.Post, root + "/redeem", body: new { ticket = "file:///C:/" }));
        Assert.Equal(HttpStatusCode.BadRequest, malformed.StatusCode);
    }

    [Fact]
    public async Task WebPptxTransferIsAccountBoundSingleUseAndRevalidates()
    {
        using var scope = _host.Services.CreateScope();
        var db = scope.ServiceProvider.GetRequiredService<QBankDbContext>();
        var paper = await db.Papers.SingleAsync(p => p.Gid == "p1");
        paper.Published = true;
        db.Questions.Add(new Question { Gid = "q1", PaperGid = "p1", Stem = "题干" });
        await db.SaveChangesAsync();
        const string root = "/v1/editor/lecture-launches";
        const string mime = "application/vnd.openxmlformats-officedocument.presentationml.presentation";
        using var buffer = new MemoryStream();
        using (var zip = new System.IO.Compression.ZipArchive(buffer, System.IO.Compression.ZipArchiveMode.Create, true))
        {
            foreach (var name in new[] { "[Content_Types].xml", "ppt/presentation.xml", "ppt/slides/slide1.xml" })
            {
                using var w = new StreamWriter(zip.CreateEntry(name).Open());
                w.Write("<test/>");
            }
        }
        var bytes = buffer.ToArray();
        async Task<HttpResponseMessage> Upload(byte[] data, string? token = null)
        {
            using var req = Request(HttpMethod.Post, root + "/pptx?paperGid=p1&questionGid=q1&lessonStep=0", token);
            req.Content = new ByteArrayContent(data);
            req.Content.Headers.ContentType = new(mime);
            return await _client.SendAsync(req);
        }
        using var invalid = await Upload([1, 2, 3]);
        Assert.Equal(HttpStatusCode.BadRequest, invalid.StatusCode);
        using var foreign = await Upload(bytes, _otherToken);
        Assert.Equal(HttpStatusCode.NotFound, foreign.StatusCode);
        using var created = await Upload(bytes);
        var ticket = (await created.EnsureSuccessStatusCode().Content.ReadFromJsonAsync<JsonElement>()).GetProperty("ticket").GetString()!;
        using var legacy = await _client.SendAsync(Request(HttpMethod.Post, root + "/redeem", body: new { ticket }));
        Assert.Equal(HttpStatusCode.NotFound, legacy.StatusCode);
        using var wrong = await _client.SendAsync(Request(HttpMethod.Post, root + "/redeem-pptx", _otherToken, new { ticket }));
        Assert.Equal(HttpStatusCode.NotFound, wrong.StatusCode);
        using var redeemed = await _client.SendAsync(Request(HttpMethod.Post, root + "/redeem-pptx", body: new { ticket }));
        redeemed.EnsureSuccessStatusCode();
        Assert.Equal(mime, redeemed.Content.Headers.ContentType?.MediaType);
        Assert.Equal(bytes, await redeemed.Content.ReadAsByteArrayAsync());
        using var replay = await _client.SendAsync(Request(HttpMethod.Post, root + "/redeem-pptx", body: new { ticket }));
        Assert.Equal(HttpStatusCode.NotFound, replay.StatusCode);
        using var again = await Upload(bytes);
        ticket = (await again.EnsureSuccessStatusCode().Content.ReadFromJsonAsync<JsonElement>()).GetProperty("ticket").GetString()!;
        paper.Published = false; await db.SaveChangesAsync();
        using var revoked = await _client.SendAsync(Request(HttpMethod.Post, root + "/redeem-pptx", body: new { ticket }));
        Assert.Equal(HttpStatusCode.NotFound, revoked.StatusCode);
    }


    [Fact]
    public async Task WordCanAppearInMultipleCategoriesWithoutCreatingAnotherItem()
    {
        using var scope = _host.Services.CreateScope();
        var db = scope.ServiceProvider.GetRequiredService<QBankDbContext>();
        await ReciteMigration.ImportAsync(db, "a1");
        const string path = "/v1/recite/v2/";
        async Task<JsonElement> Read(string endpoint)
        {
            using var response = await _client.SendAsync(Request(HttpMethod.Get, path + endpoint));
            return await response.EnsureSuccessStatusCode().Content.ReadFromJsonAsync<JsonElement>();
        }
        async Task<JsonElement> Save(object body)
        {
            using var response = await _client.SendAsync(Request(HttpMethod.Post, path + "edit", body: body));
            return await response.EnsureSuccessStatusCode().Content.ReadFromJsonAsync<JsonElement>();
        }
        var snapshot = await Read("snapshot");
        long cursor = snapshot.GetProperty("cursor").GetInt64();
        var created = await Save(new { action = "space", cursor, title = "测试词库", kind = "words" });
        var workspaceId = created.GetProperty("id").GetString()!;
        cursor = created.GetProperty("cursor").GetInt64();
        var primary = (await Read("snapshot?workspaceId=" + workspaceId)).GetProperty("folders")[0].GetProperty("id").GetString()!;
        var folder = await Save(new { action = "folder", cursor, workspaceId, title = "文化传承" });
        var extra = folder.GetProperty("id").GetString()!;
        cursor = folder.GetProperty("cursor").GetInt64();
        var draft = new { action = "item", cursor, workspaceId, directoryId = primary, title = "源远流长",
            body = new { text = "源远流长", meaning = "历史悠久", additionalDirectoryIds = new[] { extra } } };
        using var rejected = await _client.SendAsync(Request(HttpMethod.Post, path + "edit", body:
            draft with { body = draft.body with { additionalDirectoryIds = new[] { "unavailable" } } }));
        Assert.Equal(HttpStatusCode.BadRequest, rejected.StatusCode);
        var saved = await Save(draft);
        using var downloaded = await _client.SendAsync(Request(HttpMethod.Get, path + "snapshot?workspaceId=" + workspaceId));
        var entry = Assert.Single((await downloaded.EnsureSuccessStatusCode().Content.ReadFromJsonAsync<JsonElement>()).GetProperty("items").EnumerateArray());
        Assert.Equal(saved.GetProperty("id").GetString(), entry.GetProperty("id").GetString());
        Assert.Equal(primary, entry.GetProperty("directoryId").GetString());
        Assert.Equal(extra, entry.GetProperty("body").GetProperty("additionalDirectoryIds")[0].GetString());

        // 新目录 API 保留同一条目 ID，附加分类查询可见，另一账号不可见。
        var v2Path = $"/v2/workspaces/{workspaceId}/entries?folder={extra}&limit=1";
        using var v2 = await _client.SendAsync(Request(HttpMethod.Get, v2Path));
        var v2Page = await v2.EnsureSuccessStatusCode().Content.ReadFromJsonAsync<JsonElement>();
        Assert.Equal(1, v2Page.GetProperty("total").GetInt32());
        var v2Item = Assert.Single(v2Page.GetProperty("items").EnumerateArray());
        Assert.Equal(saved.GetProperty("id").GetString(), v2Item.GetProperty("id").GetString());
        Assert.Equal(new[] { primary, extra }, v2Item.GetProperty("directoryIds").EnumerateArray().Select(e => e.GetString()!));
        using var v2Search = await _client.SendAsync(Request(HttpMethod.Get, $"/v2/workspaces/{workspaceId}/entries?q=源远"));
        Assert.Single((await v2Search.EnsureSuccessStatusCode().Content.ReadFromJsonAsync<JsonElement>()).GetProperty("items").EnumerateArray());
        using var badCursor = await _client.SendAsync(Request(HttpMethod.Get, $"/v2/workspaces/{workspaceId}/entries?offset=1"));
        Assert.Equal(HttpStatusCode.BadRequest, badCursor.StatusCode);
        using var foreign = await _client.SendAsync(Request(HttpMethod.Get, v2Path, token: _otherToken));
        Assert.Equal(HttpStatusCode.NotFound, foreign.StatusCode);
        cursor = saved.GetProperty("cursor").GetInt64();
        await Save(new { action = "deleteFolder", cursor, id = extra, workspaceId, confirmDelete = true });
        var delta = await Read("changes?after=" + cursor);
        var changed = Assert.Single(delta.GetProperty("items").EnumerateArray());
        Assert.Equal(entry.GetProperty("id").GetString(), changed.GetProperty("id").GetString());
        Assert.Equal(primary, changed.GetProperty("directoryId").GetString());
        Assert.Empty(changed.GetProperty("body").GetProperty("additionalDirectoryIds").EnumerateArray());

        using var stale = await _client.SendAsync(Request(HttpMethod.Get, $"/v2/workspaces/{workspaceId}/entries?revision={v2Page.GetProperty("revision").GetInt64()}"));
        Assert.Equal(HttpStatusCode.Conflict, stale.StatusCode);

    }

    [Fact]
    public async Task WorkspaceSnapshotAndIncrementalEdit()
    {
        using var scope = _host.Services.CreateScope();
        var db = scope.ServiceProvider.GetRequiredService<QBankDbContext>();
        await ReciteMigration.ImportAsync(db, "a1");
        const string path = "/v1/recite/v2/";
        Assert.Equal(HttpStatusCode.Conflict, (await _client.SendAsync(Request(HttpMethod.Post, "/v1/recite/reset",
            body: new { subject = "common" }))).StatusCode);
        Assert.Equal(HttpStatusCode.NotFound, (await _client.SendAsync(Request(HttpMethod.Get, path + "snapshot", _otherToken))).StatusCode);
        var snapshot = await _client.SendAsync(Request(HttpMethod.Get, path + "snapshot"));
        snapshot.EnsureSuccessStatusCode();
        var item = (await snapshot.Content.ReadFromJsonAsync<JsonElement>()).GetProperty("items")[0];
        var workspace = item.GetProperty("workspaceId").GetString()!;
        using var catalog = await _client.SendAsync(Request(HttpMethod.Get, path + "snapshot?catalog=1"));
        var index = await catalog.EnsureSuccessStatusCode().Content.ReadFromJsonAsync<JsonElement>();
        Assert.All(index.GetProperty("items").EnumerateArray(), entry => Assert.False(entry.TryGetProperty("body", out _)));
        using var download = await _client.SendAsync(Request(HttpMethod.Get, path + "snapshot?workspaceId=" + Uri.EscapeDataString(workspace)));
        var copy = await download.EnsureSuccessStatusCode().Content.ReadFromJsonAsync<JsonElement>();
        Assert.Single(copy.GetProperty("spaces").EnumerateArray());
        Assert.NotEmpty(copy.GetProperty("items").EnumerateArray());
        foreach (var key in new[] { "folders", "tags", "items" })
            Assert.All(copy.GetProperty(key).EnumerateArray(), row => Assert.Equal(workspace, row.GetProperty("workspaceId").GetString()));
        Assert.Equal(HttpStatusCode.Forbidden, (await _client.SendAsync(Request(HttpMethod.Get, path + "snapshot?workspaceId=missing"))).StatusCode);
        var content = System.Text.Json.Nodes.JsonNode.Parse(item.GetProperty("body").GetRawText())!.AsObject();
        var first = new { id = "first", type = "single", stem = "单选", options = new[] { "甲", "乙" }, answer = "B", explanation = "" };
        var second = first with { id = "second", type = "multiple", stem = "多选", answer = "AB" };
        content["customQuestions"] = JsonSerializer.SerializeToNode(new[] { first, first });
        var edit = new { action = "item", cursor = 1, title = "修订", id = item.GetProperty("id"),
            workspaceId = item.GetProperty("workspaceId"), directoryId = item.GetProperty("directoryId"),
            body = content, tags = item.GetProperty("tags") };
        Assert.Equal(HttpStatusCode.BadRequest, (await _client.SendAsync(Request(HttpMethod.Post, path + "edit", body: edit))).StatusCode);
        content["customQuestions"] = JsonSerializer.SerializeToNode(new[] { second, first });
        (await _client.SendAsync(Request(HttpMethod.Post, path + "edit", body: edit))).EnsureSuccessStatusCode();
        Assert.Equal(HttpStatusCode.Conflict, (await _client.SendAsync(Request(HttpMethod.Post, path + "edit", body: edit))).StatusCode);
        var delta = await _client.SendAsync(Request(HttpMethod.Get, path + "changes?after=1"));
        var changed = Assert.Single((await delta.Content.ReadFromJsonAsync<JsonElement>()).GetProperty("items").EnumerateArray());
        Assert.Equal("修订", changed.GetProperty("title").GetString());
        Assert.Equal(2, changed.GetProperty("customQuestionCount").GetInt32());
        Assert.Equal("second", changed.GetProperty("body").GetProperty("customQuestions")[0].GetProperty("id").GetString());

        async Task<HttpStatusCode> Save(object change) =>
            (await _client.SendAsync(Request(HttpMethod.Post, path + "edit", body: change))).StatusCode;
        async Task<JsonElement> Get(string suffix) =>
            await (await _client.SendAsync(Request(HttpMethod.Get, path + suffix))).EnsureSuccessStatusCode().Content.ReadFromJsonAsync<JsonElement>();
        var draft = new { action = "draft", cursor = 2, workspaceId = workspace, id = "draft-new",
            body = new { fresh = true, links = Array.Empty<string>(), row = new { id = "draft-new", workspaceId = workspace,
                title = "未发布", directoryId = item.GetProperty("directoryId"), tags = Array.Empty<string>(), body = content } } };
        Assert.Equal(HttpStatusCode.OK, await Save(draft));
        Assert.Single((await Get("drafts")).EnumerateArray());
        Assert.DoesNotContain("未发布", (await Get("snapshot")).ToString());
        Assert.Equal(HttpStatusCode.Conflict, await Save(draft with { cursor = 3 }));
        Assert.Equal(HttpStatusCode.OK, await Save(new { action = "archive", workspaceId = workspace, cursor = 3 }));
        var spaces = (await Get("snapshot?catalog=1")).GetProperty("spaces");
        Assert.True(spaces.EnumerateArray().Single(w => w.GetProperty("id").GetString() == workspace).GetProperty("archived").GetBoolean());
        Assert.Equal(HttpStatusCode.OK, await Save(new { action = "restore", workspaceId = workspace, cursor = 4 }));
        Assert.Equal(HttpStatusCode.BadRequest, await Save(new { action = "deleteSpace", workspaceId = workspace, cursor = 5 }));
        var itemId = item.GetProperty("id").GetString()!;
        var visibility = new { action = "hide", workspaceId = workspace, cursor = 5, ids = new[] { itemId } };
        Assert.Equal(HttpStatusCode.BadRequest, await Save(visibility with { ids = [itemId, "missing"] }));
        Assert.Equal(HttpStatusCode.OK, await Save(visibility));
        var hidden = Assert.Single((await Get("changes?after=5")).GetProperty("items").EnumerateArray());
        Assert.True(hidden.GetProperty("hidden").GetBoolean());
        foreach (var query in new[] { "catalog=1", "workspaceId=" + Uri.EscapeDataString(workspace) })
            Assert.DoesNotContain((await Get("snapshot?" + query)).GetProperty("items").EnumerateArray(),
                i => i.GetProperty("id").GetString() == itemId);
        Assert.Equal(HttpStatusCode.OK, await Save(visibility with { action = "show", cursor = 6 }));
        Assert.False(Assert.Single((await Get("changes?after=6")).GetProperty("items").EnumerateArray()).GetProperty("hidden").GetBoolean());
        Assert.Equal(HttpStatusCode.Conflict, await Save(new { action = "deleteFolder", workspaceId = workspace,
            id = item.GetProperty("directoryId"), cursor = 7, confirmDelete = true }));
        Assert.Equal(HttpStatusCode.OK, await Save(new { action = "deleteItems", workspaceId = workspace, cursor = 7, ids = new[] { itemId, "draft-new" },
            draftVersions = new Dictionary<string,long> { ["draft-new"] = 3 }, confirmDelete = true }));
        Assert.Contains((await Get("changes?after=7")).GetProperty("removed").EnumerateArray(), i => i.GetString() == itemId);
        Assert.Equal(HttpStatusCode.OK, await Save(new { action = "folder", workspaceId = workspace, cursor = 9, title = "待移除分类" }));
        var folderId = (await Get("changes?after=9")).GetProperty("folders").EnumerateArray()
            .Single(f => f.GetProperty("name").GetString() == "待移除分类").GetProperty("id").GetString();
        Assert.Equal(HttpStatusCode.OK, await Save(new { edit.action, cursor = 10, edit.title, edit.workspaceId,
            directoryId = folderId, edit.body, edit.tags }));
        var removal = new { action = "deleteFolder", workspaceId = workspace, cursor = 11, id = folderId,
            directoryId = item.GetProperty("directoryId").GetString(), confirmDelete = true };
        Assert.Equal(HttpStatusCode.BadRequest, await Save(removal with { confirmDelete = false }));
        Assert.Equal(HttpStatusCode.BadRequest, await Save(removal with { directoryId = null }));
        Assert.Equal(HttpStatusCode.BadRequest, await Save(removal with { directoryId = folderId }));
        Assert.Equal(HttpStatusCode.OK, await Save(removal));
        var moved = await Get("changes?after=11");
        Assert.DoesNotContain(moved.GetProperty("folders").EnumerateArray(), f => f.GetProperty("id").GetString() == folderId);
        Assert.Equal(removal.directoryId, Assert.Single(moved.GetProperty("items").EnumerateArray()).GetProperty("directoryId").GetString());
        Assert.Equal(HttpStatusCode.OK, await Save(new { action = "deleteSpace", workspaceId = workspace, cursor = 12, confirmDelete = true }));
        Assert.Empty((await Get("drafts")).EnumerateArray());
        var reset = await Get("changes?after=5");
        Assert.Equal(0, reset.GetProperty("since").GetInt64());
        Assert.DoesNotContain(reset.GetProperty("spaces").EnumerateArray(), w => w.GetProperty("id").GetString() == workspace);
    }

    [Fact]
    public async Task Only_owner_can_delete_a_backup_file()
    {
        const string path = "/v1/backups/files";
        using var upload = Request(HttpMethod.Post, path);
        upload.Content = new ByteArrayContent([1, 2, 3]);
        using var created = await _client.SendAsync(upload);
        Assert.Equal(HttpStatusCode.Created, created.StatusCode);
        var id = (await created.Content.ReadFromJsonAsync<JsonElement>()).GetProperty("id").GetString();
        var url = $"{path}/{id}";
        Assert.Equal(HttpStatusCode.Unauthorized, (await _client.DeleteAsync(url)).StatusCode);
        Assert.Equal(HttpStatusCode.NotFound, (await _client.SendAsync(Request(HttpMethod.Delete, url, _otherToken))).StatusCode);
        Assert.Equal(HttpStatusCode.OK, (await _client.SendAsync(Request(HttpMethod.Get, url))).StatusCode);
        Assert.Equal(HttpStatusCode.NoContent, (await _client.SendAsync(Request(HttpMethod.Delete, url))).StatusCode);
        Assert.Equal(HttpStatusCode.NotFound, (await _client.SendAsync(Request(HttpMethod.Get, url))).StatusCode);
    }

    [Fact]
    public async Task Word_tag_rename_preserves_other_tags_and_all_filter()
    {
        using var scope = _host.Services.CreateScope();
        var db = scope.ServiceProvider.GetRequiredService<QBankDbContext>();
        db.ReciteDocs.Add(new ReciteDocRow { AccountId = "a1", Subject = "words", Rev = 1,
            PayloadJson = """{"words":[{"id":1,"text":"例","tag":"旧·其他"},{"id":2,"text":"空","tag":""}]}""" });
        await db.SaveChangesAsync();
        var result = await _client.SendAsync(Request(HttpMethod.Post, "/v1/words/rename-tag", body: new { old = "旧", name = "新" }));
        result.EnsureSuccessStatusCode();
        async Task<JsonElement> Words(string query)
        {
            var response = await _client.SendAsync(Request(HttpMethod.Get, "/v1/words" + query));
            return (await response.EnsureSuccessStatusCode().Content.ReadFromJsonAsync<JsonElement>()).GetProperty("words");
        }
        Assert.Equal(2, (await Words("")).GetArrayLength());
        Assert.Equal(1, (await Words("?tag=")).GetArrayLength());
        Assert.Equal("新·其他", (await Words("?tag=新"))[0].GetProperty("tag").GetString());
    }

    [Fact]
    public async Task Recite_offline_bundle_requires_auth_and_filters_deleted_words()
    {
        const string route = "/v1/recite/offline";
        Assert.Equal(HttpStatusCode.Unauthorized, (await _client.GetAsync(route)).StatusCode);
        using var scope = _host.Services.CreateScope();
        var db = scope.ServiceProvider.GetRequiredService<QBankDbContext>();
        db.ReciteDocs.Add(new ReciteDocRow { AccountId = "a1", Subject = "words", Rev = 3,
            PayloadJson = """{"words":[{"id":1,"text":"visible"},{"id":2,"deletedAt":42}]}""" });
        await db.SaveChangesAsync();
        var response = await _client.SendAsync(Request(HttpMethod.Get, route));
        var bundle = await response.EnsureSuccessStatusCode().Content.ReadFromJsonAsync<JsonElement>();
        Assert.Equal(3, bundle.GetProperty("words").GetProperty("rev").GetInt32());
        Assert.Single(bundle.GetProperty("words").GetProperty("words").EnumerateArray());
        Assert.True(bundle.GetProperty("library").GetProperty("items").GetArrayLength() > 0);
        Assert.True(bundle.GetProperty("mindmap").GetProperty("sections").GetArrayLength() > 0);
        Assert.Equal(JsonValueKind.Array, bundle.GetProperty("common").GetProperty("cards").ValueKind);
    }

    [Fact]
    public async Task Annotation_is_private_revisioned_and_idempotent()
    {
        var payload = new
        {
            version = 1,
            strokes = new[] { new { id = "s1", tool = "pen", color = "#6d4aff", width = 3, points = new[] { new[] { 0.1, 0.2 }, new[] { 0.3, 0.4 } } } },
            textNotes = Array.Empty<object>(),
        };
        var first = await _client.SendAsync(Request(HttpMethod.Put, "/v1/editor/annotations", body: new
        {
            scope = Scope(), baseRev = 0, payload,
        }));
        Assert.Equal(HttpStatusCode.OK, first.StatusCode);
        using var firstDoc = JsonDocument.Parse(await first.Content.ReadAsStringAsync());
        Assert.Equal(1, firstDoc.RootElement.GetProperty("rev").GetInt32());

        var retry = await _client.SendAsync(Request(HttpMethod.Put, "/v1/editor/annotations", body: new
        {
            scope = Scope(), baseRev = 0, payload,
        }));
        Assert.Equal(HttpStatusCode.OK, retry.StatusCode);
        using var retryDoc = JsonDocument.Parse(await retry.Content.ReadAsStringAsync());
        Assert.True(retryDoc.RootElement.GetProperty("idempotent").GetBoolean());
        Assert.Equal(1, retryDoc.RootElement.GetProperty("rev").GetInt32());

        var otherRead = await _client.SendAsync(Request(HttpMethod.Get,
            "/v1/editor/annotations?paperGid=p1&pageKey=slide-1&lessonStep=0&contentFingerprint=fp1", _otherToken));
        Assert.Equal(HttpStatusCode.NotFound, otherRead.StatusCode);

        var conflict = await _client.SendAsync(Request(HttpMethod.Put, "/v1/editor/annotations", body: new
        {
            scope = Scope(), baseRev = 0,
            payload = new { version = 1, strokes = Array.Empty<object>(), textNotes = Array.Empty<object>() },
        }));
        Assert.Equal(HttpStatusCode.Conflict, conflict.StatusCode);
        using var conflictDoc = JsonDocument.Parse(await conflict.Content.ReadAsStringAsync());
        Assert.Equal(1, conflictDoc.RootElement.GetProperty("error").GetProperty("details").GetProperty("currentRev").GetInt32());
    }

    [Fact]
    public async Task Invalid_points_and_cross_account_paper_are_rejected()
    {
        var bad = await _client.SendAsync(Request(HttpMethod.Put, "/v1/editor/annotations", body: new
        {
            scope = Scope(), baseRev = 0,
            payload = new
            {
                version = 1,
                strokes = new[] { new { id = "s", tool = "pen", color = "#ffffff", width = 3, points = new[] { new[] { 2.0, 0.0 } } } },
                textNotes = Array.Empty<object>(),
            },
        }));
        Assert.Equal(HttpStatusCode.BadRequest, bad.StatusCode);

        var foreign = await _client.SendAsync(Request(HttpMethod.Put, "/v1/editor/annotations", _otherToken, body: new
        {
            scope = Scope(), baseRev = 0,
            payload = new { version = 1, strokes = Array.Empty<object>(), textNotes = Array.Empty<object>() },
        }));
        Assert.Equal(HttpStatusCode.NotFound, foreign.StatusCode);
    }
    [Fact]
    public async Task Paper_whiteboard_pages_and_backgrounds_are_independently_saved()
    {
        const string first = "paper-whiteboard:v1";
        const string second = "paper-whiteboard:v1:2";
        const string fingerprint = "paper-whiteboard-v1";
        object BoardScope(string key) => new
        {
            paperGid = "p1", recordGid = "", questionGid = "", pageKey = key,
            lessonStep = -1, contentFingerprint = fingerprint,
        };
        async Task Save(string key, string background)
        {
            using var response = await _client.SendAsync(Request(HttpMethod.Put, "/v1/editor/annotations", body: new
            {
                scope = BoardScope(key), baseRev = 0,
                payload = new
                {
                    version = 1, canvas = new { version = 1, width = 1000, height = 480, transform = "normalized-v1" },
                    boardBackground = background, strokes = Array.Empty<object>(), textNotes = Array.Empty<object>(),
                },
            }));
            Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        }
        string Route(string key) => "/v1/editor/annotations?paperGid=p1&pageKey=" + Uri.EscapeDataString(key) + "&lessonStep=-1&contentFingerprint=" + fingerprint;
        async Task<string?> Read(string key)
        {
            using var response = await _client.SendAsync(Request(HttpMethod.Get, Route(key)));
            var result = await response.EnsureSuccessStatusCode().Content.ReadFromJsonAsync<JsonElement>();
            Assert.Equal(1, result.GetProperty("rev").GetInt32());
            return result.GetProperty("annotation").GetProperty("payload").GetProperty("boardBackground").GetString();
        }
        await Save(first, "grid");
        await Save(second, "dots");
        Assert.Equal("grid", await Read(first));
        Assert.Equal("dots", await Read(second));
        using var other = await _client.SendAsync(Request(HttpMethod.Get, Route(second), _otherToken));
        Assert.Equal(HttpStatusCode.NotFound, other.StatusCode);
    }
}
