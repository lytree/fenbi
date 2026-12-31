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
using QBank.Server.Endpoints.Content;
using QBank.Server.Http;
using System.Net;
using System.Net.Http.Headers;
using System.Net.Http.Json;
using System.Text.Json;
using Xunit;

namespace QBank.Server.ContractTests;

public sealed class ContentV2Tests
{
    [Fact]
    public void Material_projection_preserves_contiguous_groups_and_original_ids()
    {
        Question Q(string id, int pos, string material) => new() { Gid = id, Position = pos, Material = material };
        var rows = new[] { Q("a",0,"正文"), Q("b",1,"正文"), Q("c",2,""), Q("d",3,"正文"), Q("e",4,"其他") };
        var p = ContentV2Endpoints.ProjectMaterials("p", rows.Reverse());
        Assert.Equal(3, p.Materials.Length);
        Assert.Equal(new[] { "a", "b" }, p.Materials[0].QuestionGids);
        Assert.Equal(p.Materials[0].BodyHash, p.Materials[1].BodyHash);
        Assert.NotEqual(p.Materials[0].Id,p.Materials[1].Id);
        Assert.Equal(p.Materials[0].Id,p.Memberships["b"]);
        Assert.False(p.Memberships.ContainsKey("c"));
        Assert.Equal(p.Materials.Select(m => m.Id), ContentV2Endpoints.ProjectMaterials("p", rows).Materials.Select(m => m.Id));
        Assert.NotEqual(p.Materials[0].Id, ContentV2Endpoints.ProjectMaterials("other",rows).Materials[0].Id);
    }

    [Fact]
    public async Task Role_catalog_and_structure_respect_owner_publication_and_disabled()
    {
        await using var connection = new SqliteConnection("DataSource=:memory:");
        await connection.OpenAsync();
        using var host = await new HostBuilder().ConfigureWebHost(web =>
        {
            web.UseTestServer();
            web.ConfigureServices(s => { s.AddDbContext<QBankDbContext>(o => o.UseSqlite(connection)); s.AddRouting(); });
            web.Configure(app => { app.UseRouting(); app.UseEndpoints(e => e.MapContentV2Endpoints()); });
        }).StartAsync();
        using var scope = host.Services.CreateScope();
        var db = scope.ServiceProvider.GetRequiredService<QBankDbContext>();
        await db.Database.EnsureCreatedAsync();
        db.EnsureExtraSchema();
        db.Accounts.AddRange(new Account { Id = "one", Identifier = "one" }, new Account { Id = "two", Identifier = "two" });
        db.Libraries.AddRange(new Library { Gid = "l1", AccountId = "one", Name = "1" },new Library { Gid = "l2", AccountId = "two", Name = "2" });
        db.PaperSets.AddRange(new PaperSet { Gid = "s1", LibraryGid = "l1", Title = "1" }, new PaperSet { Gid = "s2", LibraryGid = "l2", Title = "2" });
        db.Papers.AddRange(new Paper { Gid = "p1", SetGid = "s1", Name = "公开", Published = true, AllowDownload = true },
            new Paper { Gid = "draft", SetGid = "s1", Name = "草稿" }, new Paper { Gid = "other", SetGid = "s2", Name = "别人", Published = true, AllowDownload = true });
        db.Questions.AddRange(new Question { Gid = "q1", PaperGid = "p1", Position = 1, Type = "subjective", Material = "材料", Score = 1 },
            new Question { Gid = "q2", PaperGid = "p1", Position = 2, Type = "subjective", Material = "材料", Disabled = 1 });
        await db.SaveChangesAsync();
        var one = (await Accounts.IssueTokenAsync(db, "one", Api.Now())).AccessToken;
        var two = (await Accounts.IssueTokenAsync(db, "two", Api.Now())).AccessToken;
        using var client = host.GetTestClient();
        async Task<HttpResponseMessage> Get(string path, string? token = null)
        {
            using var req = new HttpRequestMessage(HttpMethod.Get, path);
            if(token is not null) req.Headers.Authorization = new AuthenticationHeaderValue("Bearer",token);
            return await client.SendAsync(req);
        }
        using var denied = await Get("/v2/catalog");
        Assert.Equal(HttpStatusCode.Unauthorized,denied.StatusCode);
        using var catalog = await Get("/v2/catalog",one);
        var c = await catalog.EnsureSuccessStatusCode().Content.ReadFromJsonAsync<JsonElement>();
        Assert.Equal("p1", Assert.Single(c.GetProperty("papers").EnumerateArray()).GetProperty("gid").GetString());
        Assert.Equal(1, c.GetProperty("papers")[0].GetProperty("subjectiveCount").GetInt32());
        using var editor = await Get("/v2/editor/catalog",one);
        Assert.Equal(2,(await editor.EnsureSuccessStatusCode().Content.ReadFromJsonAsync<JsonElement>()).GetProperty("papers").GetArrayLength());
        using var noDraft = await Get("/v2/papers/draft/structure",one);
        Assert.Equal(HttpStatusCode.NotFound,noDraft.StatusCode);
        using var other = await Get("/v2/editor/papers/p1/structure",two);
        Assert.Equal(HttpStatusCode.NotFound,other.StatusCode);
        using var detail = await Get("/v2/client/papers/p1/structure?includeDisabled=true",one);
        var body = await detail.EnsureSuccessStatusCode().Content.ReadFromJsonAsync<JsonElement>();
        Assert.Single(body.GetProperty("questions").EnumerateArray());
        var mat = Assert.Single(body.GetProperty("materials").EnumerateArray());
        Assert.Equal("材料",mat.GetProperty("body").GetString());
        var id = mat.GetProperty("id").GetString();
        using var view = await Get($"/v2/materials/{id}?paperGid=p1",one);
        view.EnsureSuccessStatusCode();
        using var noView = await Get($"/v2/editor/materials/{id}?paperGid=p1",two);
        Assert.Equal(HttpStatusCode.NotFound,noView.StatusCode);
        using var editDetail = await Get("/v2/editor/papers/p1/structure?includeDisabled=true",one);
        Assert.Equal(2,(await editDetail.EnsureSuccessStatusCode().Content.ReadFromJsonAsync<JsonElement>()).GetProperty("questions").GetArrayLength());
    }
}
