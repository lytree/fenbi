using System.Net;
using System.Net.Http.Headers;
using System.Net.Http.Json;
using System.Text.Json;
using System.Text.Json.Nodes;
using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Hosting;
using Microsoft.AspNetCore.TestHost;
using Microsoft.Data.Sqlite;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Logging;
using QBank.Server.Data;
using QBank.Server.Data.Entities;
using QBank.Server.Domain;
using QBank.Server.Endpoints.Content;
using QBank.Server.Http;
using Xunit;
using V=QBank.Server.Contracts.VisualVectorContract;

namespace QBank.Server.ContractTests;

public sealed class VisualVectorPreviewTests
{
    private static JsonObject Fixture()
    {
        var dir=new DirectoryInfo(AppContext.BaseDirectory);
        while(dir is not null&&!File.Exists(Path.Combine(dir.FullName,"tools","contracts","visual-vector-vectors.json")))dir=dir.Parent;
        Assert.NotNull(dir);
        return JsonNode.Parse(File.ReadAllText(Path.Combine(dir!.FullName,"tools","contracts","visual-vector-vectors.json")))!.AsObject();
    }
    [Fact]
    public void Shared_coordinates_and_forbidden_scenes()
    {
        var fixture=Fixture();var scene=V.Parse(JsonSerializer.SerializeToElement(fixture["scene"]))!;
        Assert.NotNull(scene);Assert.Empty(V.Validate(scene));
        var line=scene.Elements[0].Points.ToArray();
        var pivot=scene.Groups[0].Center;
        foreach(var f in fixture["frames"]!.AsArray())
        {
            var i=f!["index"]!.GetValue<int>();
            if(i>0)line=line.Select(p=>V.Transform(p,pivot,scene.Steps[i-1])).ToArray();
            foreach(var pair in line.Zip(f["line"]!.AsArray()))
            {
                Assert.Equal(pair.Second!["x"]!.GetValue<double>(),pair.First.X,7);
                Assert.Equal(pair.Second!["y"]!.GetValue<double>(),pair.First.Y,7);
            }
        }
        Assert.Contains(V.Validate(scene with {AssetHashes=["x"]}),e=>e.Code=="ASSETS_UNSUPPORTED");
        Assert.Contains(V.Validate(scene with {Steps=[scene.Steps[0] with{TargetId="unknown"}]}),e=>e.Code=="TARGET_NOT_FOUND");
        Assert.Contains(V.Validate(scene with {Elements=[scene.Elements[0] with{AllowedOperations=[]},scene.Elements[1]]}),e=>e.Code=="OPERATION_FORBIDDEN");
        Assert.Contains(V.Validate(scene with{Steps=[..scene.Steps,new("bad","out","group","group","translate",0,1,0)]}),e=>e.Code=="OUTSIDE_VIEWPORT");
        fixture["scene"]!["script"]="alert(1)";
        Assert.Null(V.Parse(JsonSerializer.SerializeToElement(fixture["scene"])));
        using var duplicates=JsonDocument.Parse("""{"schemaVersion":1,"schemaVersion":2}""");
        Assert.Null(V.Parse(duplicates.RootElement));
    }

    [Fact]
    public async Task Scene_preflight_owner_revision_feature_gate_and_no_persistence()
    {
        await using var sql=new SqliteConnection("Data Source=:memory:;Foreign Keys=True");await sql.OpenAsync();
        var builder=WebApplication.CreateBuilder();builder.Logging.ClearProviders();builder.WebHost.UseTestServer();
        builder.Services.AddDbContext<QBankDbContext>(o=>o.UseSqlite(sql));
        var app=builder.Build();await using(app)
        {
            app.MapVisualScenePreviewEndpoints();app.MapRoleAliases();await app.StartAsync();
            string ownerToken,otherToken;int rev;string oldStem;
            using(var scope=app.Services.CreateScope())
            {
                var db=scope.ServiceProvider.GetRequiredService<QBankDbContext>();await db.Database.EnsureCreatedAsync();
                db.Accounts.AddRange(new Account{Id="owner",Identifier="vector-owner"},new Account{Id="other",Identifier="vector-other"});
                db.Libraries.Add(new Library{Gid="lib",AccountId="owner",Name="合成题库"});
                db.PaperSets.Add(new PaperSet{Gid="set",LibraryGid="lib",Title="合成套卷"});
                db.Papers.Add(new Paper{Gid="paper",SetGid="set",Name="图推",Published=false});
                db.Questions.Add(new Question{Gid="q1",PaperGid="paper",Type="single",Stem="合成题",Score=2,Position=0});
                await db.SaveChangesAsync();
                var q=await db.Questions.AsNoTracking().SingleAsync();rev=q.Rev;oldStem=q.Stem;
                ownerToken=(await Accounts.IssueTokenAsync(db,"owner",Api.Now())).AccessToken;
                otherToken=(await Accounts.IssueTokenAsync(db,"other",Api.Now())).AccessToken;
            }
            var spec=Fixture()["scene"]!.AsObject();spec["questionRev"]=rev;
            const string route="/v1/editor/questions/q1/scene/validate",info="/v1/editor/questions/q1/scene/preview-info";
            using var owner=app.GetTestClient();using var other=app.GetTestClient();using var anonymous=app.GetTestClient();
            owner.DefaultRequestHeaders.Authorization=new AuthenticationHeaderValue("Bearer",ownerToken);
            other.DefaultRequestHeaders.Authorization=new AuthenticationHeaderValue("Bearer",otherToken);
            Assert.Equal(HttpStatusCode.Unauthorized,(await anonymous.PostAsJsonAsync(route,spec)).StatusCode);
            Assert.Equal(HttpStatusCode.ServiceUnavailable,(await owner.PostAsJsonAsync(route,spec)).StatusCode);
            app.Configuration["Training:EnableVisualScenePreview"]="true";
            Assert.Equal(HttpStatusCode.NotFound,(await other.PostAsJsonAsync(route,spec)).StatusCode);
            Assert.Equal(HttpStatusCode.NotFound,(await owner.PostAsJsonAsync("/v1/client/questions/q1/scene/validate",spec)).StatusCode);
            Assert.Equal(HttpStatusCode.NotFound,(await owner.PostAsJsonAsync("/v1/questions/q1/scene/validate",spec)).StatusCode);
            using var metadata=await owner.GetAsync(info);metadata.EnsureSuccessStatusCode();
            Assert.Equal(rev,(await metadata.Content.ReadFromJsonAsync<JsonObject>())!["questionRev"]!.GetValue<int>());
            Assert.True(metadata.Headers.CacheControl!.NoStore);
            using var ok=await owner.PostAsJsonAsync(route,spec);ok.EnsureSuccessStatusCode();
            var result=(await ok.Content.ReadFromJsonAsync<JsonObject>())!;
            Assert.True(result["valid"]!.GetValue<bool>(),result.ToJsonString());
            Assert.True(result["previewOnly"]!.GetValue<bool>());Assert.False(result["readyToPublish"]!.GetValue<bool>());
            spec["questionRev"]=rev+1;
            Assert.Equal(HttpStatusCode.Conflict,(await owner.PostAsJsonAsync(route,spec)).StatusCode);
            spec["questionRev"]=rev;spec["script"]="javascript";Assert.Equal(HttpStatusCode.BadRequest,(await owner.PostAsJsonAsync(route,spec)).StatusCode);
            using(var scope=app.Services.CreateScope())
            {
                var db=scope.ServiceProvider.GetRequiredService<QBankDbContext>();
                var q=await db.Questions.AsNoTracking().SingleAsync();Assert.Equal(oldStem,q.Stem);Assert.Equal(rev,q.Rev);
                Assert.False((await db.Papers.AsNoTracking().SingleAsync()).Published);
                Assert.Empty(await db.Records.ToListAsync());
            }
        }
    }
}
