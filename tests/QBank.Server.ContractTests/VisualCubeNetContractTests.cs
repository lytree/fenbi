using System.Net;
using System.Net.Http.Headers;
using System.Net.Http.Json;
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
using System.Text.Json;
using System.Text.Json.Nodes;
using Xunit;
using V=QBank.Server.Contracts.VisualCubeNetContract;
namespace QBank.Server.ContractTests;

public sealed class VisualCubeNetContractTests
{
    private static JsonObject Fixture()
    {
        var dir=new DirectoryInfo(AppContext.BaseDirectory);
        while(dir is not null&&!File.Exists(Path.Combine(dir.FullName,"tools","contracts","visual-cube-net-vectors.json")))dir=dir.Parent;
        Assert.NotNull(dir);
        return JsonNode.Parse(File.ReadAllText(Path.Combine(dir!.FullName,"tools","contracts","visual-cube-net-vectors.json")))!.AsObject();
    }
    private static V.I3 Point(JsonNode? n)=>new(n![0]!.GetValue<int>(),n![1]!.GetValue<int>(),n![2]!.GetValue<int>());

    [Fact]
    public void Shared_P0_closed_faces_centers_normals_vertices_arrow_directions()
    {
        var fixture=Fixture();
        var scene=V.Parse(JsonSerializer.SerializeToElement(fixture["scene"]))!;
        Assert.NotNull(scene);Assert.True(V.Validate(scene).Ok);
        var closed=V.FoldClosed(scene);
        foreach(var (a,b) in closed.Zip(fixture["closed"]!.AsArray()))
        {
            Assert.Equal(b!["id"]!.GetValue<string>(),a.Id);
            Assert.Equal(Point(b["center"]),a.Center);
            Assert.Equal(Point(b["normal"]),a.Normal);
            Assert.Equal(Point(b["direction"]),a.Arrow);
            Assert.Equal(b["vertices"]!.AsArray().Select(Point),a.Vertices);
        }
    }

    [Fact]
    public void Deny_unsafe_fields_assets_and_impossible_geometry()
    {
        var fixture=Fixture();var scene=V.Parse(JsonSerializer.SerializeToElement(fixture["scene"]))!;
        string Code(V.Scene s)=>V.Validate(s).Code;
        V.Scene Change(int i,V.Face f)=>scene with { Faces=scene.Faces.Select((x,j)=>i==j?f:x).ToArray() };
        Assert.Equal("RESOURCE_UNSUPPORTED",Code(scene with{AssetHashes=["hash"]}));
        Assert.Equal("FACE_DUPLICATE",Code(Change(1,scene.Faces[1] with{Id=scene.Faces[0].Id})));
        Assert.Equal("FACE_DUPLICATE",Code(Change(1,scene.Faces[1] with{X=0,Y=0})));
        Assert.Equal("HINGE",Code(Change(1,scene.Faces[1] with{Parent="unknown"})));
        Assert.Equal("HINGE",Code(Change(1,scene.Faces[1] with{X=5})));
        Assert.Equal("FACE_FIELDS",Code(Change(1,scene.Faces[1] with{ArrowQuarterTurn=4})));
        Assert.Equal("ROOT",Code(Change(0,scene.Faces[0] with{X=4})));
        var straight=scene with{Faces=Enumerable.Range(0,6).Select(i=>new V.Face($"F{i}",i,0,i==0?null:$"F{i-1}",0)).ToArray()};
        Assert.Equal("NOT_CLOSED_CUBE",Code(straight));
        Assert.Throws<ArgumentException>(()=>V.FoldClosed(straight));
        var cycle=scene with{Faces=scene.Faces.Select((f,i)=>i==2?f with{Parent="F6"}:f).ToArray()};
        Assert.Equal("CYCLE",Code(cycle));
        fixture["scene"]!["script"]="alert(1)";
        Assert.Null(V.Parse(JsonSerializer.SerializeToElement(fixture["scene"])));
        using var duplicates=JsonDocument.Parse("""{"schemaVersion":1,"schemaVersion":2}""");
        Assert.Null(V.Parse(duplicates.RootElement));
    }

    [Fact]
    public async Task Cube_net_http_owner_revision_gate_and_no_persistence()
    {
        await using var sql=new SqliteConnection("Data Source=:memory:;Foreign Keys=True");await sql.OpenAsync();
        var builder=WebApplication.CreateBuilder();builder.Logging.ClearProviders();builder.WebHost.UseTestServer();
        builder.Services.AddDbContext<QBankDbContext>(o=>o.UseSqlite(sql));
        await using var app=builder.Build();
        app.MapVisualScenePreviewEndpoints();app.MapRoleAliases();await app.StartAsync();
        string ownerToken,otherToken;int rev;string oldStem;
        using(var scope=app.Services.CreateScope())
        {
            var db=scope.ServiceProvider.GetRequiredService<QBankDbContext>();await db.Database.EnsureCreatedAsync();
            db.Accounts.AddRange(new Account{Id="owner",Identifier="cube-owner"},new Account{Id="other",Identifier="cube-other"});
            db.Libraries.Add(new Library{Gid="lib",AccountId="owner",Name="synthetic"});
            db.PaperSets.Add(new PaperSet{Gid="set",LibraryGid="lib",Title="synthetic"});
            db.Papers.Add(new Paper{Gid="paper",SetGid="set",Name="synthetic",Published=false});
            db.Questions.Add(new Question{Gid="q1",PaperGid="paper",Type="single",Stem="synthetic cube",Score=2,Position=0});
            await db.SaveChangesAsync();
            var q=await db.Questions.AsNoTracking().SingleAsync();rev=q.Rev;oldStem=q.Stem;
            ownerToken=(await Accounts.IssueTokenAsync(db,"owner",Api.Now())).AccessToken;
            otherToken=(await Accounts.IssueTokenAsync(db,"other",Api.Now())).AccessToken;
        }
        var spec=Fixture()["scene"]!.AsObject();spec["questionGid"]="q1";spec["questionRev"]=rev;
        const string route="/v1/editor/questions/q1/scene/validate-cube-net";
        using var owner=app.GetTestClient();using var other=app.GetTestClient();using var anonymous=app.GetTestClient();
        owner.DefaultRequestHeaders.Authorization=new AuthenticationHeaderValue("Bearer",ownerToken);
        other.DefaultRequestHeaders.Authorization=new AuthenticationHeaderValue("Bearer",otherToken);
        Assert.Equal(HttpStatusCode.Unauthorized,(await anonymous.PostAsJsonAsync(route,spec)).StatusCode);
        Assert.Equal(HttpStatusCode.ServiceUnavailable,(await owner.PostAsJsonAsync(route,spec)).StatusCode);
        app.Configuration["Training:EnableVisualScenePreview"]="true";
        Assert.Equal(HttpStatusCode.NotFound,(await other.PostAsJsonAsync(route,spec)).StatusCode);
        Assert.Equal(HttpStatusCode.NotFound,(await owner.PostAsJsonAsync("/v1/client/questions/q1/scene/validate-cube-net",spec)).StatusCode);
        Assert.Equal(HttpStatusCode.NotFound,(await owner.PostAsJsonAsync("/v1/questions/q1/scene/validate-cube-net",spec)).StatusCode);
        using var ok=await owner.PostAsJsonAsync(route,spec);ok.EnsureSuccessStatusCode();
        var result=(await ok.Content.ReadFromJsonAsync<JsonObject>())!;
        Assert.True(ok.Headers.CacheControl!.NoStore);
        Assert.Equal("cube-net",result["kind"]!.GetValue<string>());
        Assert.Equal("OK",result["code"]!.GetValue<string>());
        Assert.True(result["valid"]!.GetValue<bool>());Assert.True(result["previewOnly"]!.GetValue<bool>());Assert.False(result["readyToPublish"]!.GetValue<bool>());
        spec["questionRev"]=rev+1;
        Assert.Equal(HttpStatusCode.Conflict,(await owner.PostAsJsonAsync(route,spec)).StatusCode);
        spec["questionRev"]=rev;spec["assetHashes"]=new JsonArray(JsonValue.Create("external-resource"));
        using var assets=await owner.PostAsJsonAsync(route,spec);assets.EnsureSuccessStatusCode();
        var denied=(await assets.Content.ReadFromJsonAsync<JsonObject>())!;
        Assert.False(denied["valid"]!.GetValue<bool>());Assert.Equal("RESOURCE_UNSUPPORTED",denied["code"]!.GetValue<string>());
        spec["assetHashes"]=new JsonArray();spec["script"]="javascript";
        Assert.Equal(HttpStatusCode.BadRequest,(await owner.PostAsJsonAsync(route,spec)).StatusCode);
        spec.Remove("script");spec["sceneId"]=new string('x',17000);
        Assert.Equal(HttpStatusCode.BadRequest,(await owner.PostAsJsonAsync(route,spec)).StatusCode);
        using(var scope=app.Services.CreateScope())
        {
            var db=scope.ServiceProvider.GetRequiredService<QBankDbContext>();
            var q=await db.Questions.AsNoTracking().SingleAsync();Assert.Equal(oldStem,q.Stem);Assert.Equal(rev,q.Rev);
            Assert.False((await db.Papers.AsNoTracking().SingleAsync()).Published);
            Assert.Empty(await db.Records.ToListAsync());
        }
    }
}
