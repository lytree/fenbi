using System.Net;
using System.Net.Http.Headers;
using System.Net.Http.Json;
using System.Text.Json.Nodes;
using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Hosting;
using Microsoft.AspNetCore.TestHost;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Logging;
using Npgsql;
using QBank.Server.Data;
using QBank.Server.Data.Entities;
using QBank.Server.Domain;
using QBank.Server.Endpoints.Content;
using QBank.Server.Http;
using Xunit;

namespace QBank.Server.ContractTests;
public sealed class VisualSceneStorageTests
{
    [Fact]
    public async Task Sqlite_visual_scene_storage()
    {
        var temp=Directory.CreateTempSubdirectory("visual-scene-qa-");
        try{await Scenario(o=>o.UseSqlite($"Data Source={Path.Combine(temp.FullName,"isolated.sqlite")};Foreign Keys=True;Pooling=False"),false);}
        finally{temp.Delete(true);}
    }
    [StudyPostgresFact]
    public async Task Postgres_visual_scene_storage()
    {
        var connection=new NpgsqlConnectionStringBuilder(Environment.GetEnvironmentVariable("QBANK_STUDY_TEST_POSTGRES"))
        {Pooling=false,SearchPath="visual_scene_qa_"+Guid.NewGuid().ToString("N")};
        var schema=connection.SearchPath;
        await using var pg=new NpgsqlConnection(connection.ConnectionString);await pg.OpenAsync();
        await using(var create=new NpgsqlCommand($"CREATE SCHEMA {schema}",pg))await create.ExecuteNonQueryAsync();
        try{await Scenario(o=>o.UseNpgsql(connection.ConnectionString),true);}
        finally{await using var drop=new NpgsqlCommand($"DROP SCHEMA {schema} CASCADE",pg);await drop.ExecuteNonQueryAsync();}
    }
    private static JsonObject Fixture(string kind)
    {
        var dir=new DirectoryInfo(AppContext.BaseDirectory);
        var filename=kind=="cube-net"?"visual-cube-net-vectors.json":"visual-vector-vectors.json";
        while(dir is not null&&!File.Exists(Path.Combine(dir.FullName,"tools","contracts",filename)))dir=dir.Parent;
        Assert.NotNull(dir);
        return JsonNode.Parse(File.ReadAllText(Path.Combine(dir!.FullName,"tools","contracts",filename)))!["scene"]!.AsObject();
    }
    private static async Task Scenario(Action<DbContextOptionsBuilder> configure,bool pg)
    {
        var options=new DbContextOptionsBuilder<QBankDbContext>();configure(options);
        string token,otherToken;int rev;string original;
        await using(var db=new QBankDbContext(options.Options))
        {
            if(pg)await db.Database.ExecuteSqlRawAsync(db.Database.GenerateCreateScript());
            else await db.Database.EnsureCreatedAsync();
            await db.Database.ExecuteSqlRawAsync("DROP TABLE visual_scene_versions; DROP TABLE visual_scene_drafts;");
            db.Accounts.AddRange(new Account{Id="owner",Identifier="scene-owner"},new Account{Id="other",Identifier="scene-other"});
            db.Libraries.Add(new Library{Gid="lib",AccountId="owner",Name="synthetic"});
            db.PaperSets.Add(new PaperSet{Gid="set",LibraryGid="lib"});
            db.Papers.Add(new Paper{Gid="paper",SetGid="set",Name="synthetic",Published=false});
            db.Questions.Add(new Question{Gid="q1",PaperGid="paper",Type="single",Stem="synthetic shape",Score=2});
            await db.SaveChangesAsync();db.ChangeTracker.Clear();
            DatabaseSetup.Initialize(db);db.ChangeTracker.Clear();DatabaseSetup.Initialize(db);
            var q=await db.Questions.SingleAsync();rev=q.Rev;original=q.Stem;
            token=(await Accounts.IssueTokenAsync(db,"owner",Api.Now())).AccessToken;
            otherToken=(await Accounts.IssueTokenAsync(db,"other",Api.Now())).AccessToken;
        }
        var builder=WebApplication.CreateBuilder();builder.Logging.ClearProviders();builder.WebHost.UseTestServer();
        builder.Services.AddDbContext<QBankDbContext>(configure);
        await using var app=builder.Build();app.MapVisualSceneStorageEndpoints();app.MapRoleAliases();await app.StartAsync();
        using var owner=app.GetTestClient();using var other=app.GetTestClient();using var anonymous=app.GetTestClient();
        owner.DefaultRequestHeaders.Authorization=new AuthenticationHeaderValue("Bearer",token);
        other.DefaultRequestHeaders.Authorization=new AuthenticationHeaderValue("Bearer",otherToken);
        async Task<JsonObject> Json(HttpResponseMessage r)
        {
            using(r){var text=await r.Content.ReadAsStringAsync();Assert.True(r.IsSuccessStatusCode,text);Assert.True(r.Headers.CacheControl!.NoStore);return JsonNode.Parse(text)!.AsObject();}
        }
        object Body(JsonObject s,int d,int? qRev=null)=>new{schemaVersion=1,baseQuestionRev=qRev??rev,baseDraftRev=d,scene=s};
        object Publish(int d,int? qRev=null)=>new{schemaVersion=1,baseQuestionRev=qRev??rev,baseDraftRev=d};
        const string prefix="/v1/editor/questions/q1/scene/";
        Assert.Equal(HttpStatusCode.ServiceUnavailable,(await owner.GetAsync(prefix+"vector2d/draft")).StatusCode);
        app.Configuration["Training:EnableVisualSceneStorage"]="true";
        foreach(var kind in new[]{"vector2d","cube-net"})
        {
            var route=prefix+kind;var spec=Fixture(kind);
            spec["questionGid"]="q1";spec["questionRev"]=rev;spec["sceneRev"]=1;
            Assert.Equal(HttpStatusCode.Unauthorized,(await anonymous.GetAsync(route+"/draft")).StatusCode);
            Assert.Equal(HttpStatusCode.NotFound,(await other.GetAsync(route+"/draft")).StatusCode);
            Assert.Equal(HttpStatusCode.NotFound,(await other.PutAsJsonAsync(route+"/draft",Body(spec,0))).StatusCode);
            Assert.Equal(HttpStatusCode.NotFound,(await owner.GetAsync("/v1/client/questions/q1/scene/"+kind+"/draft")).StatusCode);
            var empty=await Json(await owner.GetAsync(route+"/draft"));Assert.Equal(0,empty["draftRev"]!.GetValue<int>());
            var unsafeScene=spec.DeepClone().AsObject();unsafeScene["assetHashes"]=new JsonArray(JsonValue.Create("external"));
            Assert.Equal(HttpStatusCode.UnprocessableEntity,(await owner.PutAsJsonAsync(route+"/draft",Body(unsafeScene,0))).StatusCode);
            var saved=await Json(await owner.PutAsJsonAsync(route+"/draft",Body(spec,0)));
            Assert.Equal(1,saved["draftRev"]!.GetValue<int>());
            Assert.Equal(saved["sceneHash"]!.GetValue<string>(),(await Json(await owner.PutAsJsonAsync(route+"/draft",Body(spec,0))))["sceneHash"]!.GetValue<string>());
            var competing=spec.DeepClone().AsObject();competing["sceneId"]="other-scene";
            Assert.Equal(HttpStatusCode.Conflict,(await owner.PutAsJsonAsync(route+"/draft",Body(competing,0))).StatusCode);
            var published=await Json(await owner.PostAsJsonAsync(route+"/publish",Publish(1)));
            Assert.False(published["learningEnabled"]!.GetValue<bool>());
            var hash=published["snapshotHash"]!.GetValue<string>();
            Assert.Equal(hash,(await Json(await owner.PostAsJsonAsync(route+"/publish",Publish(1))))["snapshotHash"]!.GetValue<string>());
            var initial=await Json(await owner.GetAsync(route+"/versions/1"));
            spec["sceneRev"]=2;spec["sceneId"]="next-scene";
            Assert.Equal(2,(await Json(await owner.PutAsJsonAsync(route+"/draft",Body(spec,1))))["draftRev"]!.GetValue<int>());
            Assert.Equal(hash,(await Json(await owner.PostAsJsonAsync(route+"/publish",Publish(1))))["snapshotHash"]!.GetValue<string>());
            var next=await Json(await owner.PostAsJsonAsync(route+"/publish",Publish(2)));Assert.NotEqual(hash,next["snapshotHash"]!.GetValue<string>());
            Assert.True(JsonNode.DeepEquals(initial,await Json(await owner.GetAsync(route+"/versions/1"))));
            Assert.Equal(HttpStatusCode.NotFound,(await other.GetAsync(route+"/versions/1")).StatusCode);
        }
        await using(var db=new QBankDbContext(options.Options))
        {
            Assert.Equal(4,await db.VisualSceneVersions.CountAsync());Assert.Equal(2,await db.VisualSceneDrafts.CountAsync());
            Assert.Empty(await db.Records.ToListAsync());Assert.False((await db.Papers.SingleAsync()).Published);
            var q=await db.Questions.SingleAsync();Assert.Equal(original,q.Stem);Assert.Equal(rev,q.Rev);
            q.Stem="changed stem";q.Rev=rev+1;await db.SaveChangesAsync();
        }
        foreach(var kind in new[]{"vector2d","cube-net"})
        {
            var route=prefix+kind;var old=await Json(await owner.GetAsync(route+"/versions/1"));
            Assert.True(old["stale"]!.GetValue<bool>());
            var draft=await Json(await owner.GetAsync(route+"/draft"));
            Assert.True(draft["stale"]!.GetValue<bool>());Assert.False(draft["readyToPublish"]!.GetValue<bool>());
            Assert.Equal(HttpStatusCode.Conflict,(await owner.PostAsJsonAsync(route+"/publish",Publish(2))).StatusCode);
            Assert.Equal(HttpStatusCode.Conflict,(await owner.PostAsJsonAsync(route+"/publish",Publish(2,draft["questionRev"]!.GetValue<int>()))).StatusCode);
        }
    }
}