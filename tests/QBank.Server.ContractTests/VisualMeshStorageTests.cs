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
using QBank.Server.Contracts;
using QBank.Server.Data;
using QBank.Server.Data.Entities;
using QBank.Server.Domain;
using QBank.Server.Endpoints.Content;
using QBank.Server.Http;
using Xunit;

namespace QBank.Server.ContractTests;
public sealed class VisualMeshStorageTests
{
    [Fact] public async Task Sqlite_mesh_review_and_freeze()
    {
        var temp=Directory.CreateTempSubdirectory("mesh-review-qa-");
        try{await Scenario(o=>o.UseSqlite($"Data Source={Path.Combine(temp.FullName,"qa.sqlite")};Foreign Keys=True;Pooling=False"),false);}
        finally{temp.Delete(true);}
    }
    [StudyPostgresFact] public async Task Postgres_mesh_review_and_freeze()
    {
        var connection=new NpgsqlConnectionStringBuilder(Environment.GetEnvironmentVariable("QBANK_STUDY_TEST_POSTGRES"))
        {Pooling=false,SearchPath="mesh_review_qa_"+Guid.NewGuid().ToString("N")};
        var schema=connection.SearchPath;
        await using var pg=new NpgsqlConnection(connection.ConnectionString);await pg.OpenAsync();
        await using(var create=new NpgsqlCommand($"CREATE SCHEMA {schema}",pg))await create.ExecuteNonQueryAsync();
        try{await Scenario(o=>o.UseNpgsql(connection.ConnectionString),true);}
        finally{await using var drop=new NpgsqlCommand($"DROP SCHEMA {schema} CASCADE",pg);await drop.ExecuteNonQueryAsync();}
    }
    private static async Task Scenario(Action<DbContextOptionsBuilder> configure,bool pg)
    {
        var options=new DbContextOptionsBuilder<QBankDbContext>();configure(options);
        string token,other,fp;int rev;
        await using(var db=new QBankDbContext(options.Options))
        {
            if(pg)await db.Database.ExecuteSqlRawAsync(db.Database.GenerateCreateScript());else await db.Database.EnsureCreatedAsync();
            DatabaseSetup.Initialize(db);
            db.Accounts.AddRange(new Account{Id="owner",Identifier="mesh-owner"},new Account{Id="other",Identifier="mesh-other"});
            db.Libraries.Add(new Library{Gid="lib",AccountId="owner",Name="synthetic"});
            db.PaperSets.Add(new PaperSet{Gid="set",LibraryGid="lib"});
            db.Papers.Add(new Paper{Gid="paper",SetGid="set",Name="synthetic",Published=false});
            db.Questions.Add(new Question{Gid="q1",PaperGid="paper",Type="single",Stem="synthetic mesh question",Answer="A",Score=2});
            await db.SaveChangesAsync();var q=await db.Questions.SingleAsync();rev=q.Rev;fp=LessonScripts.QuestionFingerprint(q);
            token=(await Accounts.IssueTokenAsync(db,"owner",Api.Now())).AccessToken;
            other=(await Accounts.IssueTokenAsync(db,"other",Api.Now())).AccessToken;
        }
        var builder=WebApplication.CreateBuilder();builder.Logging.ClearProviders();builder.WebHost.UseTestServer();
        builder.Services.AddDbContext<QBankDbContext>(configure);
        await using var app=builder.Build();app.MapVisualSceneStorageEndpoints();app.MapRoleAliases();await app.StartAsync();
        using var owner=app.GetTestClient();using var outsider=app.GetTestClient();using var anonymous=app.GetTestClient();
        owner.DefaultRequestHeaders.Authorization=new AuthenticationHeaderValue("Bearer",token);outsider.DefaultRequestHeaders.Authorization=new AuthenticationHeaderValue("Bearer",other);
        const string route="/v1/editor/questions/q1/scene/static-mesh";
        const string mesh="""{"vertices":[[0,0,0],[1,0,0],[0,1,0]],"triangles":[[0,1,2]]}""";
        const string revised="""{"vertices":[[0,0,0],[2,0,0],[0,1,0]],"triangles":[[0,1,2]]}""";
        string hash=VisualMeshSceneContract.Sha(mesh),hash2=VisualMeshSceneContract.Sha(revised);
        VisualMeshSceneContract.Scene Scene(string json,int revision,VisualMeshSceneContract.Review? review=null)=>new(1,"static-mesh","manual-mesh","q1",rev,revision,[],json,VisualMeshSceneContract.Sha(json),review);
        object Save(VisualMeshSceneContract.Scene s,int d,string? f=null)=>new{schemaVersion=1,baseQuestionRev=rev,baseQuestionFingerprint=f??fp,baseDraftRev=d,scene=s};
        object Publish(int d)=>new{schemaVersion=1,baseQuestionRev=rev,baseQuestionFingerprint=fp,baseDraftRev=d};
        object Review(int d,string meshHash,string? note=null,bool confirmed=true)=>new{schemaVersion=1,baseQuestionRev=rev,baseQuestionFingerprint=fp,baseDraftRev=d,meshHash,reviewNote=note??"Checked vertices and direction",confirmed};
        async Task<JsonObject> Json(HttpResponseMessage r){using(r){var text=await r.Content.ReadAsStringAsync();Assert.True(r.IsSuccessStatusCode,text);Assert.True(r.Headers.CacheControl!.NoStore);return JsonNode.Parse(text)!.AsObject();}}
        Assert.Equal(HttpStatusCode.ServiceUnavailable,(await owner.GetAsync(route+"/draft")).StatusCode);
        app.Configuration["Training:EnableVisualSceneStorage"]="true";
        Assert.Equal(HttpStatusCode.ServiceUnavailable,(await owner.GetAsync(route+"/draft")).StatusCode);
        app.Configuration["Training:EnableVisualMeshSceneStorage"]="true";
        Assert.Equal(HttpStatusCode.Unauthorized,(await anonymous.GetAsync(route+"/draft")).StatusCode);
        Assert.Equal(HttpStatusCode.NotFound,(await outsider.GetAsync(route+"/draft")).StatusCode);
        Assert.Equal(fp,(await Json(await owner.GetAsync(route+"/draft")))["questionFingerprint"]!.GetValue<string>());
        Assert.Equal(HttpStatusCode.Conflict,(await owner.PutAsJsonAsync(route+"/draft",Save(Scene(mesh,1),0,new string('f',64)))).StatusCode);
        Assert.Equal(HttpStatusCode.UnprocessableEntity,(await owner.PutAsJsonAsync(route+"/draft",Save(Scene(mesh,1,new(hash,1,"forged")),0))).StatusCode);
        Assert.Equal(HttpStatusCode.UnprocessableEntity,(await owner.PutAsJsonAsync(route+"/draft",Save(Scene(mesh,1) with{MeshHash=hash2},0))).StatusCode);
        Assert.Equal(HttpStatusCode.UnprocessableEntity,(await owner.PutAsJsonAsync(route+"/draft",Save(Scene(mesh,1) with{AssetHashes=["external"]},0))).StatusCode);
        Assert.Equal(HttpStatusCode.UnprocessableEntity,(await owner.PutAsJsonAsync(route+"/draft",Save(Scene(mesh.Replace("}",",\"script\":\"bad\"}"),1),0))).StatusCode);
        var saved=await Json(await owner.PutAsJsonAsync(route+"/draft",Save(Scene(mesh,1),0)));
        Assert.False(saved["readyToPublish"]!.GetValue<bool>());Assert.False(saved["humanReviewed"]!.GetValue<bool>());
        Assert.Equal(saved["sceneHash"]!.GetValue<string>(),(await Json(await owner.PutAsJsonAsync(route+"/draft",Save(Scene(mesh,1),0))))["sceneHash"]!.GetValue<string>());
        var stored=await Json(await owner.GetAsync(route+"/draft"));Assert.Equal(mesh,stored["scene"]!["meshJson"]!.GetValue<string>());
        Assert.Equal(HttpStatusCode.Conflict,(await owner.PostAsJsonAsync(route+"/publish",Publish(1))).StatusCode);
        Assert.Equal(HttpStatusCode.BadRequest,(await owner.PostAsJsonAsync(route+"/review",Review(1,hash,confirmed:false))).StatusCode);
        Assert.Equal(HttpStatusCode.Conflict,(await owner.PostAsJsonAsync(route+"/review",Review(1,hash2))).StatusCode);
        Assert.Equal(HttpStatusCode.NotFound,(await outsider.PostAsJsonAsync(route+"/review",Review(1,hash))).StatusCode);
        var reviewed=await Json(await owner.PostAsJsonAsync(route+"/review",Review(1,hash)));
        Assert.Equal(2,reviewed["draftRev"]!.GetValue<int>());Assert.True(reviewed["readyToPublish"]!.GetValue<bool>());
        Assert.Equal(reviewed["sceneHash"]!.GetValue<string>(),(await Json(await owner.PostAsJsonAsync(route+"/review",Review(1,hash))))["sceneHash"]!.GetValue<string>());
        Assert.Equal(HttpStatusCode.Conflict,(await owner.PostAsJsonAsync(route+"/review",Review(1,hash,"other note"))).StatusCode);
        var frozen=await Json(await owner.PostAsJsonAsync(route+"/publish",Publish(2)));
        Assert.False(frozen["learningEnabled"]!.GetValue<bool>());var frozenHash=frozen["snapshotHash"]!.GetValue<string>();
        var snapshot=await Json(await owner.GetAsync(route+"/versions/2"));
        Assert.Equal(mesh,snapshot["scene"]!["meshJson"]!.GetValue<string>());Assert.Equal(hash,snapshot["scene"]!["humanReview"]!["meshHash"]!.GetValue<string>());
        Assert.True(snapshot["scene"]!["humanReview"]!["reviewedAt"]!.GetValue<long>()>0);
        Assert.Equal(frozenHash,(await Json(await owner.PostAsJsonAsync(route+"/publish",Publish(2))))["snapshotHash"]!.GetValue<string>());
        var saved2=await Json(await owner.PutAsJsonAsync(route+"/draft",Save(Scene(revised,3),2)));
        Assert.False(saved2["humanReviewed"]!.GetValue<bool>());Assert.False(saved2["readyToPublish"]!.GetValue<bool>());
        Assert.Equal(HttpStatusCode.Conflict,(await owner.PostAsJsonAsync(route+"/publish",Publish(3))).StatusCode);
        Assert.Equal(HttpStatusCode.Conflict,(await owner.PostAsJsonAsync(route+"/review",Review(3,hash))).StatusCode);
        Assert.True(JsonNode.DeepEquals(snapshot,await Json(await owner.GetAsync(route+"/versions/2"))));
        Assert.Equal(HttpStatusCode.NotFound,(await owner.GetAsync("/v1/client/questions/q1/scene/static-mesh/draft")).StatusCode);
        await using(var db=new QBankDbContext(options.Options)){
            Assert.Single(await db.VisualSceneDrafts.ToListAsync());Assert.Single(await db.VisualSceneVersions.ToListAsync());
            Assert.Empty(await db.Records.ToListAsync());Assert.False((await db.Papers.SingleAsync()).Published);
            var q=await db.Questions.SingleAsync();Assert.Equal("synthetic mesh question",q.Stem);Assert.Equal(rev,q.Rev);
            q.Stem="changed";q.Rev++;await db.SaveChangesAsync();
        }
        var stale=await Json(await owner.GetAsync(route+"/draft"));Assert.True(stale["stale"]!.GetValue<bool>());Assert.False(stale["readyToPublish"]!.GetValue<bool>());
        Assert.Equal(HttpStatusCode.Conflict,(await owner.PostAsJsonAsync(route+"/review",Review(3,hash2))).StatusCode);
        Assert.Equal(HttpStatusCode.Conflict,(await owner.PostAsJsonAsync(route+"/publish",Publish(2))).StatusCode);
    }
}