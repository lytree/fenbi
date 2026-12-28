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
using Npgsql;
using QBank.Server.Contracts;
using QBank.Server.Data;
using QBank.Server.Data.Entities;
using QBank.Server.Domain;
using QBank.Server.Endpoints.Support;
using QBank.Server.Http;
using Xunit;

namespace QBank.Server.ContractTests;
public sealed class VisualSceneReviewTests
{
    [Theory]
    [InlineData("single")]
    [InlineData("multi")]
    [InlineData("uncertain")]
    [InlineData("judge")]
    [InlineData("fill")]
    [InlineData("subjective")]
    [InlineData("match")]
    [InlineData("order")]
    public async Task Submitted_record_only_frozen_matching_published_scene_and_no_mutation(string type)
    {
        await using var sql=new SqliteConnection("Data Source=:memory:;Foreign Keys=True");await sql.OpenAsync();
        await Scenario(o=>o.UseSqlite(sql),false,type);
    }
    [StudyPostgresFact] public async Task Postgres_submitted_record_only_frozen_matching_published_scene_and_no_mutation()
    {
        var connection=new NpgsqlConnectionStringBuilder(Environment.GetEnvironmentVariable("QBANK_STUDY_TEST_POSTGRES"))
        {Pooling=false,SearchPath="visual_read_qa_"+Guid.NewGuid().ToString("N")};
        await using var pg=new NpgsqlConnection(connection.ConnectionString);await pg.OpenAsync();
        await using(var create=new NpgsqlCommand($"CREATE SCHEMA {connection.SearchPath}",pg))await create.ExecuteNonQueryAsync();
        try{await Scenario(o=>o.UseNpgsql(connection.ConnectionString),true);}
        finally{await using var drop=new NpgsqlCommand($"DROP SCHEMA {connection.SearchPath} CASCADE",pg);await drop.ExecuteNonQueryAsync();}
    }
    private static async Task Scenario(Action<DbContextOptionsBuilder> configure,bool pg,string type="single")
    {
        var builder=WebApplication.CreateBuilder();builder.Logging.ClearProviders();builder.WebHost.UseTestServer();
        builder.Services.AddDbContext<QBankDbContext>(configure);
        await using var app=builder.Build();app.MapVisualSceneReviewEndpoints();await app.StartAsync();
        string token,otherToken,stem,oldHash,meshHash;int rev;long submitted=Api.Now();
        using(var scope=app.Services.CreateScope())
        {
            var db=scope.ServiceProvider.GetRequiredService<QBankDbContext>();if(pg)await db.Database.ExecuteSqlRawAsync(db.Database.GenerateCreateScript());else await db.Database.EnsureCreatedAsync();
            DatabaseSetup.Initialize(db);
            db.Accounts.AddRange(new Account{Id="owner",Identifier="review-owner"},new Account{Id="other",Identifier="review-other"});
            db.Libraries.Add(new Library{Gid="lib",AccountId="owner",Name="synthetic"});
            db.PaperSets.Add(new PaperSet{Gid="set",LibraryGid="lib"});
            db.Papers.Add(new Paper{Gid="paper",SetGid="set",Name="synthetic",Published=false});
            db.Questions.Add(new Question{Gid="q1",PaperGid="paper",Type=type,Stem="frozen synthetic shape",Score=2,Answer="B",OptionsJson="""[{"key":"A","text":"first"},{"key":"B","text":"second"}]"""});
            await db.SaveChangesAsync();
            var q=await db.Questions.SingleAsync();rev=q.Rev;stem=q.Stem;
            foreach(var r in new[]{"done","active","missing","mismatch","late","draft","tampered"})
            {
                db.Records.Add(new RecordRow{Gid=r,AccountId="owner",PaperGid="paper",Status=r=="active"?"draft":"done",StartedAt=submitted-2000,SubmittedAt=r=="active"?0:submitted,Score=2,FullScore=2});
                db.RecordAnswers.Add(new RecordAnswerRow{RecordGid=r,QuestionGid="q1",Position=0,UserAnswer="B",Earned=2,Full=2,Correct=1});
                if(r!="missing")
                {
                    var e=await RecordEvidence.FreezeQuestionAsync(db,r,q,0,r=="late"?submitted+100:submitted-100);
                    if(r=="mismatch")e.SourceQuestionRev++;
                    if(r=="tampered")e.ContentJson=e.ContentJson.Replace(stem,"other stem");
                }
            }
            db.DraftAnswers.Add(new DraftAnswerRow{RecordGid="draft",QuestionGid="q1",AnswerJson="{}",Dirty=1});
            var dir=new DirectoryInfo(AppContext.BaseDirectory);
            while(dir is not null&&!File.Exists(Path.Combine(dir.FullName,"tools","contracts","visual-cube-net-vectors.json")))dir=dir.Parent;
            Assert.NotNull(dir);
            var fixture=JsonNode.Parse(File.ReadAllText(Path.Combine(dir!.FullName,"tools","contracts","visual-cube-net-vectors.json")))!["scene"]!.AsObject();
            fixture["questionGid"]="q1";fixture["questionRev"]=rev;
            var fingerprint=LessonScripts.QuestionFingerprint(q);
            foreach(var n in new[]{1,2,3})
            {
                fixture["sceneRev"]=n;var s=VisualCubeNetContract.Parse(JsonSerializer.SerializeToElement(fixture))!;
                var json=JsonSerializer.Serialize(s,JsonSerializerOptions.Web);
                var hash=ContentVersioning.Sha256(json);
                db.VisualSceneVersions.Add(new VisualSceneVersionRow{AccountId="owner",QuestionGid="q1",Kind="cube-net",QuestionRev=rev,Revision=n,QuestionFingerprint=n==2?"wrong":fingerprint,SnapshotJson=json,SnapshotHash=hash,PublishedAt=n==3?submitted+100:submitted-200});
            }
            const string mesh="""{"vertices":[[0,0,0],[2,0,0],[0,1,0],[0,0,1]],"triangles":[[0,1,2],[0,2,3]]}""";
            var exactMesh=VisualMeshSceneContract.Sha(mesh);
            // Immutable old mesh + later publication + mismatching fingerprint. Only the old version may be rendered.
            foreach(var n in new[]{1,2,3})
            {
                var m=new VisualMeshSceneContract.Scene(1,"static-mesh","mesh","q1",rev,n,[],mesh,exactMesh,new(exactMesh,submitted-400,"checked"));
                var json=JsonSerializer.Serialize(m,JsonSerializerOptions.Web);
                db.VisualSceneVersions.Add(new VisualSceneVersionRow{AccountId="owner",QuestionGid="q1",Kind="static-mesh",QuestionRev=rev,Revision=n,QuestionFingerprint=n==2?"wrong":fingerprint,SnapshotJson=json,SnapshotHash=ContentVersioning.Sha256(json),PublishedAt=n==3?submitted+100:submitted-200});
            }
            meshHash=ContentVersioning.Sha256(JsonSerializer.Serialize(new VisualMeshSceneContract.Scene(1,"static-mesh","mesh","q1",rev,1,[],mesh,exactMesh,new(exactMesh,submitted-400,"checked")),JsonSerializerOptions.Web));
            oldHash=ContentVersioning.Sha256(JsonSerializer.Serialize(VisualCubeNetContract.Parse(JsonSerializer.SerializeToElement(fixture))! with{SceneRev=1},JsonSerializerOptions.Web));
            await db.SaveChangesAsync();
            q.Stem="new current stem";q.Rev++;await db.SaveChangesAsync();
            token=(await Accounts.IssueTokenAsync(db,"owner",Api.Now())).AccessToken;
            otherToken=(await Accounts.IssueTokenAsync(db,"other",Api.Now())).AccessToken;
        }
        using var owner=app.GetTestClient();using var other=app.GetTestClient();using var anonymous=app.GetTestClient();
        owner.DefaultRequestHeaders.Authorization=new AuthenticationHeaderValue("Bearer",token);
        other.DefaultRequestHeaders.Authorization=new AuthenticationHeaderValue("Bearer",otherToken);
        string Route(string r,string kind="cube-net")=>"/v1/records/"+r+"/questions/q1/visual-scene/"+kind;
        using(var disabled=await owner.GetAsync("/v1/visual-scene-review/status"))
        {
            disabled.EnsureSuccessStatusCode();Assert.True(disabled.Headers.CacheControl!.NoStore);
            Assert.False((await disabled.Content.ReadFromJsonAsync<JsonObject>())!["enabled"]!.GetValue<bool>());
        }
        Assert.Equal(HttpStatusCode.Unauthorized,(await anonymous.GetAsync("/v1/visual-scene-review/status")).StatusCode);
        Assert.Equal(HttpStatusCode.NotFound,(await owner.GetAsync(Route("done"))).StatusCode);
        app.Configuration["Training:EnableVisualSceneReview"]="true";
        using(var enabled=await owner.GetAsync("/v1/visual-scene-review/status"))
        {
            var cap=(await enabled.Content.ReadFromJsonAsync<JsonObject>())!;
            Assert.True(cap["enabled"]!.GetValue<bool>());Assert.Equal("cube-net",cap["kinds"]![0]!.GetValue<string>());
        }
        Assert.Equal(HttpStatusCode.Unauthorized,(await anonymous.GetAsync(Route("done"))).StatusCode);
        Assert.Equal(HttpStatusCode.NotFound,(await other.GetAsync(Route("done"))).StatusCode);
        foreach(var r in new[]{"active","missing","mismatch","late","draft","tampered"})
            Assert.Equal(HttpStatusCode.NotFound,(await owner.GetAsync(Route(r))).StatusCode);
        using var good=await owner.GetAsync(Route("done"));var body=await good.Content.ReadAsStringAsync();
        Assert.True(good.IsSuccessStatusCode,body);Assert.True(good.Headers.CacheControl!.NoStore);
        var result=JsonNode.Parse(body)!;Assert.Equal(1,result["sceneRevision"]!.GetValue<int>());
        Assert.Equal(oldHash,result["snapshotHash"]!.GetValue<string>());Assert.Equal(rev,result["questionRev"]!.GetValue<int>());
        Assert.False(result["answerEditable"]!.GetValue<bool>());
        Assert.Equal(HttpStatusCode.NotFound,(await owner.GetAsync(Route("done","static-mesh"))).StatusCode);
        app.Configuration["Training:EnableVisualMeshSceneReview"]="true";
        using(var enabled=await owner.GetAsync("/v1/visual-scene-review/status"))
        {
            var cap=(await enabled.Content.ReadFromJsonAsync<JsonObject>())!;
            Assert.Equal("static-mesh",cap["kinds"]![1]!.GetValue<string>());
        }
        Assert.Equal(HttpStatusCode.Unauthorized,(await anonymous.GetAsync(Route("done","static-mesh"))).StatusCode);
        Assert.Equal(HttpStatusCode.NotFound,(await other.GetAsync(Route("done","static-mesh"))).StatusCode);
        foreach(var r in new[]{"active","missing","mismatch","late","draft","tampered"})
            Assert.Equal(HttpStatusCode.NotFound,(await owner.GetAsync(Route(r,"static-mesh"))).StatusCode);
        using(var response=await owner.GetAsync(Route("done","static-mesh")))
        {
            response.EnsureSuccessStatusCode();Assert.True(response.Headers.CacheControl!.NoStore);
            var m=(await response.Content.ReadFromJsonAsync<JsonObject>())!;
            Assert.Equal(1,m["sceneRevision"]!.GetValue<int>());Assert.Equal(meshHash,m["snapshotHash"]!.GetValue<string>());
            Assert.Equal(submitted,m["recordSubmittedAt"]!.GetValue<long>());
            Assert.Equal(submitted-100,m["snapshotFrozenAt"]!.GetValue<long>());Assert.False(m["answerEditable"]!.GetValue<bool>());
        }
        foreach(var corruption in new[]{"reviewMissing","reviewLate","resource","hash"})
        {
            using(var scope=app.Services.CreateScope())
            {
                var db=scope.ServiceProvider.GetRequiredService<QBankDbContext>();
                var row=await db.VisualSceneVersions.SingleAsync(s=>s.Kind=="static-mesh"&&s.Revision==1);
                using var doc=JsonDocument.Parse(row.SnapshotJson);
                var m=VisualMeshSceneContract.Parse(doc.RootElement)!;
                var original=m with{AssetHashes=[],HumanReview=new(m.MeshHash,submitted-400,"checked")};
                row.SnapshotJson=JsonSerializer.Serialize(corruption switch{
                    "reviewMissing"=>original with{HumanReview=null},
                    "reviewLate"=>original with{HumanReview=new(original.MeshHash,submitted,"checked")},
                    "resource"=>original with{AssetHashes=["external"]},
                    _=>original
                },JsonSerializerOptions.Web);
                row.SnapshotHash=corruption=="hash"?new string('a',64):ContentVersioning.Sha256(row.SnapshotJson);
                await db.SaveChangesAsync();
            }
            Assert.Equal(HttpStatusCode.NotFound,(await owner.GetAsync(Route("done","static-mesh"))).StatusCode);
        }
        Assert.Equal(submitted,result["recordSubmittedAt"]!.GetValue<long>());
        Assert.Equal(submitted-100,result["snapshotFrozenAt"]!.GetValue<long>());
        Assert.Equal(RecordEvidence.SnapshotSchemaVersion,result["snapshotSchemaVersion"]!.GetValue<int>());
        using(var scope=app.Services.CreateScope())
        {
            var db=scope.ServiceProvider.GetRequiredService<QBankDbContext>();
            Assert.Equal("new current stem",(await db.Questions.SingleAsync()).Stem);
            Assert.All(await db.Records.ToListAsync(),r=>Assert.Equal(2,r.Score));
            Assert.All(await db.RecordAnswers.ToListAsync(),a=>Assert.Equal("B",a.UserAnswer));
            Assert.Equal(6,await db.VisualSceneVersions.CountAsync());
            var row=await db.VisualSceneVersions.SingleAsync(s=>s.Kind=="cube-net"&&s.Revision==1);row.SnapshotJson+=" ";await db.SaveChangesAsync();
        }
        Assert.Equal(HttpStatusCode.NotFound,(await owner.GetAsync(Route("done"))).StatusCode);
    }
}
