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
    [Fact]
    public async Task Submitted_record_only_frozen_matching_published_scene_and_no_mutation()
    {
        await using var sql=new SqliteConnection("Data Source=:memory:;Foreign Keys=True");await sql.OpenAsync();
        var builder=WebApplication.CreateBuilder();builder.Logging.ClearProviders();builder.WebHost.UseTestServer();
        builder.Services.AddDbContext<QBankDbContext>(o=>o.UseSqlite(sql));
        await using var app=builder.Build();app.MapVisualSceneReviewEndpoints();await app.StartAsync();
        string token,otherToken,stem,oldHash;int rev;long submitted=Api.Now();
        using(var scope=app.Services.CreateScope())
        {
            var db=scope.ServiceProvider.GetRequiredService<QBankDbContext>();await db.Database.EnsureCreatedAsync();
            db.Accounts.AddRange(new Account{Id="owner",Identifier="review-owner"},new Account{Id="other",Identifier="review-other"});
            db.Libraries.Add(new Library{Gid="lib",AccountId="owner",Name="synthetic"});
            db.PaperSets.Add(new PaperSet{Gid="set",LibraryGid="lib"});
            db.Papers.Add(new Paper{Gid="paper",SetGid="set",Name="synthetic",Published=false});
            db.Questions.Add(new Question{Gid="q1",PaperGid="paper",Type="single",Stem="frozen synthetic shape",Score=2,Answer="B",OptionsJson="""[{"key":"A","text":"first"},{"key":"B","text":"second"}]"""});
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
            oldHash=ContentVersioning.Sha256(JsonSerializer.Serialize(VisualCubeNetContract.Parse(JsonSerializer.SerializeToElement(fixture))! with{SceneRev=1},JsonSerializerOptions.Web));
            await db.SaveChangesAsync();
            q.Stem="new current stem";q.Rev++;await db.SaveChangesAsync();
            token=(await Accounts.IssueTokenAsync(db,"owner",Api.Now())).AccessToken;
            otherToken=(await Accounts.IssueTokenAsync(db,"other",Api.Now())).AccessToken;
        }
        using var owner=app.GetTestClient();using var other=app.GetTestClient();using var anonymous=app.GetTestClient();
        owner.DefaultRequestHeaders.Authorization=new AuthenticationHeaderValue("Bearer",token);
        other.DefaultRequestHeaders.Authorization=new AuthenticationHeaderValue("Bearer",otherToken);
        string Route(string r)=>"/v1/records/"+r+"/questions/q1/visual-scene/cube-net";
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
        Assert.Equal(submitted,result["recordSubmittedAt"]!.GetValue<long>());
        Assert.Equal(submitted-100,result["snapshotFrozenAt"]!.GetValue<long>());
        Assert.Equal(RecordEvidence.SnapshotSchemaVersion,result["snapshotSchemaVersion"]!.GetValue<int>());
        using(var scope=app.Services.CreateScope())
        {
            var db=scope.ServiceProvider.GetRequiredService<QBankDbContext>();
            Assert.Equal("new current stem",(await db.Questions.SingleAsync()).Stem);
            Assert.All(await db.Records.ToListAsync(),r=>Assert.Equal(2,r.Score));
            Assert.All(await db.RecordAnswers.ToListAsync(),a=>Assert.Equal("B",a.UserAnswer));
            Assert.Equal(3,await db.VisualSceneVersions.CountAsync());
            var row=await db.VisualSceneVersions.SingleAsync(s=>s.Revision==1);row.SnapshotJson+=" ";await db.SaveChangesAsync();
        }
        Assert.Equal(HttpStatusCode.NotFound,(await owner.GetAsync(Route("done"))).StatusCode);
    }
}