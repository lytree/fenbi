using System.Net;
using System.Net.Http.Headers;
using System.Net.Http.Json;
using System.Text.Json;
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
using QBank.Server.Endpoints;
using QBank.Server.Endpoints.Content;
using QBank.Server.Endpoints.Support;
using QBank.Server.Http;
using Xunit;
using C=QBank.Server.Contracts.EssayTrainingContract;
using S=QBank.Server.Contracts.EssayStudyContract;

namespace QBank.Server.ContractTests;
public sealed class EssayLearningTests
{
    private sealed class Clock(long millis):TimeProvider{public long Millis {get;set;}=millis;public override DateTimeOffset GetUtcNow()=>DateTimeOffset.FromUnixTimeMilliseconds(Millis);}
    [Fact] public async Task Sqlite_learning_capability_record_isolation_clock_statistics_cross_client()
    {
        var dir=Directory.CreateTempSubdirectory("essay-learning-qa-");
        try{await Scenario(o=>o.UseSqlite($"Data Source={Path.Combine(dir.FullName,"test.sqlite")};Foreign Keys=True;Pooling=False"),false);}
        finally{dir.Delete(true);}
    }
    [StudyPostgresFact] public async Task Pg_same_learning_flow()
    {
        var c=new NpgsqlConnectionStringBuilder(Environment.GetEnvironmentVariable("QBANK_STUDY_TEST_POSTGRES")){Pooling=false,SearchPath="essay_learning_"+Guid.NewGuid().ToString("N")};
        await using var pg=new NpgsqlConnection(c.ConnectionString);await pg.OpenAsync();
        await using(var create=new NpgsqlCommand($"CREATE SCHEMA {c.SearchPath}",pg))await create.ExecuteNonQueryAsync();
        try{await Scenario(o=>o.UseNpgsql(c.ConnectionString),true);}
        finally{await using var drop=new NpgsqlCommand($"DROP SCHEMA {c.SearchPath} CASCADE",pg);await drop.ExecuteNonQueryAsync();}
    }
    private static async Task Scenario(Action<DbContextOptionsBuilder> configure,bool pg)
    {
        var opts=new DbContextOptionsBuilder<QBankDbContext>();configure(opts);
        var clock=new Clock(1_800_000_000_000);string token,other;
        const string cap="/v1/client/essay-capabilities",root="/v1/client/essay-attempts";
        const string marker="PRIVATE_SCORING_REFERENCE";
        await using(var db=new QBankDbContext(opts.Options))
        {
            if(pg)await db.Database.ExecuteSqlRawAsync(db.Database.GenerateCreateScript());else await db.Database.EnsureCreatedAsync();
            DatabaseSetup.Initialize(db);
            db.Accounts.AddRange(new Account{Id="owner",Identifier="learn-owner"},new Account{Id="other",Identifier="learn-other"});
            db.Libraries.Add(new(){Gid="lib",AccountId="owner",Name="Synthetic"});
            db.PaperSets.Add(new(){Gid="set",LibraryGid="lib"});
            db.Papers.Add(new(){Gid="paper",SetGid="set",Name="Synthetic essay",DurationMin=2,TotalScore=40,Profile="SHENLUN",ContentRev=1});
            db.Questions.AddRange(new Question{Gid="q1",PaperGid="paper",Position=0,Type="subjective",Score=20,Stem="First essay"},new Question{Gid="q2",PaperGid="paper",Position=1,Type="subjective",Score=20,Stem="Second essay"});
            await db.SaveChangesAsync();
            var p=await db.Papers.SingleAsync();var q=await db.Questions.OrderBy(q=>q.Position).ToListAsync();
            var spec=new C.Paper("paper",p.ContentRev,2,[new("m1",1,"Material",["p1"],[new("p1","Public material sentence")])],
                q.Select(x=>new C.Question(x.Gid,x.Rev,"summary",["m1"],0,300,2000,null,[marker])).ToArray());
            var frozen=JsonSerializer.Serialize(new{configuration=spec,questions=q.Select(x=>new{x.Gid,x.Rev,x.Position,x.Type,x.Score,x.Stem})},JsonSerializerOptions.Web);
            db.EssayConfigurationVersions.Add(new(){AccountId="owner",PaperGid="paper",Revision=1,PaperRev=p.Rev,PaperContentRev=p.ContentRev,SnapshotJson=frozen,SnapshotHash=ContentVersioning.Sha256(frozen),PublishedAt=clock.Millis});
            await db.SaveChangesAsync();token=(await Accounts.IssueTokenAsync(db,"owner",Api.Now())).AccessToken;other=(await Accounts.IssueTokenAsync(db,"other",Api.Now())).AccessToken;
        }
        var b=WebApplication.CreateBuilder();b.WebHost.UseTestServer();b.Logging.ClearProviders();b.Services.AddDbContext<QBankDbContext>(configure);b.Services.AddSingleton<TimeProvider>(clock);
        foreach(var n in new[]{"EnableEssayConfigurationStorage","EnablePrivateAnswerPages","EnableEssayAttemptClock","EnableEssaySubmissionPreview","EnableEssayCatalogPreview","EnableEssayStudyPreview","EnableEssayGradingPreview","EnableEssayRecitationPreview"})b.Configuration["Training:"+n]="true";
        await using var app=b.Build();app.MapEssayLearningEndpoints();app.MapEssayAttemptClockEndpoints();app.MapEssayGradingPreviewEndpoints();app.MapRecordEndpoints();app.MapRoleAliases();await app.StartAsync();
        HttpClient Client(string t){var c=app.GetTestClient();if(t.Length>0)c.DefaultRequestHeaders.Authorization=new AuthenticationHeaderValue("Bearer",t);return c;}
        using var web=Client(token);using var desktop=Client(token);using var foreign=Client(other);using var anon=Client("");
        async Task<JsonNode> Json(HttpResponseMessage response)
        {using(response){var text=await response.Content.ReadAsStringAsync();Assert.True(response.IsSuccessStatusCode,text);Assert.Equal("no-store",response.Headers.CacheControl?.ToString());return JsonNode.Parse(text)!;}}
        Assert.Equal(HttpStatusCode.Unauthorized,(await anon.GetAsync(cap)).StatusCode);
        Assert.False((await Json(await web.GetAsync(cap)))["enabled"]!.GetValue<bool>());
        Assert.Equal(HttpStatusCode.ServiceUnavailable,(await web.GetAsync(root+"/catalog")).StatusCode);
        app.Configuration["Training:EnableEssayLearning"]="true";
        var capabilities=await Json(await web.GetAsync(cap));Assert.True(capabilities["enabled"]!.GetValue<bool>());Assert.False(capabilities["studyAi"]!.GetValue<bool>());Assert.True(capabilities["recitationQueue"]!.GetValue<bool>());
        Assert.Equal(HttpStatusCode.Unauthorized,(await anon.GetAsync(root+"/catalog")).StatusCode);
        Assert.Empty((await Json(await foreign.GetAsync(root+"/catalog")))["papers"]!.AsArray());
        var catalog=await Json(await web.GetAsync(root+"/catalog"));Assert.Single(catalog["papers"]!.AsArray());Assert.DoesNotContain(marker,catalog.ToJsonString());
        var start=new{paperGid="paper",publishedRevision=1,clientStartId=Guid.NewGuid().ToString("D"),mode="simulation",questionGids=Array.Empty<string>()};
        var at=await Json(await web.PostAsJsonAsync(root,start));var gid=at["recordGid"]!.GetValue<string>();Assert.True(at["learningEnabled"]!.GetValue<bool>());
        Assert.Equal(gid,(await Json(await desktop.PostAsJsonAsync(root,start)))["recordGid"]!.GetValue<string>());
        var path=root+"/"+gid;
        Assert.Equal(HttpStatusCode.NotFound,(await foreign.GetAsync(path+"/drafts")).StatusCode);
        Assert.Equal(HttpStatusCode.Conflict,(await web.GetAsync(path+"/study/q1")).StatusCode);
        Assert.Equal(HttpStatusCode.Conflict,(await web.GetAsync(path+"/recitation/q1")).StatusCode);
        Assert.DoesNotContain(marker,(await Json(await desktop.GetAsync(path+"/drafts"))).ToJsonString());
        await Json(await web.PutAsJsonAsync(path+"/drafts/q1",new{baseAttemptRev=1,baseRev=0,text="First received text"}));
        await Json(await desktop.PutAsJsonAsync(path+"/drafts/q1",new{baseAttemptRev=1,baseRev=1,text="Second received text"}));
        Assert.Equal(HttpStatusCode.Conflict,(await web.PutAsJsonAsync(path+"/drafts/q1",new{baseAttemptRev=1,baseRev=1,text="Stale local"})).StatusCode);
        clock.Millis=at["deadlineAt"]!.GetValue<long>();
        var done=await Json(await desktop.GetAsync(path+"/drafts"));Assert.True(done["attempt"]!["submitted"]!.GetValue<bool>());
        Assert.Equal("Second received text",done["drafts"]![0]!["text"]!.GetValue<string>());
        var study=new S.Document([new(new("m1","p1"),"argument","Manual note")],[]);
        await Json(await desktop.PutAsJsonAsync(path+"/study/q1",new{schemaVersion=1,configRevision=1,baseRev=0,document=study}));
        Assert.Equal("Manual note",(await Json(await web.GetAsync(path+"/study/q1")))["document"]!["selections"]![0]!["note"]!.GetValue<string>());
        var recitation=await Json(await web.PostAsJsonAsync(path+"/recitation/q1",new{schemaVersion=1,configRevision=1,sourceKind="material",sourceRevision=1,materialGid="m1",paragraphId="p1",kind="phrase",excerpt="Public material",note=""}));
        Assert.Single((await Json(await desktop.GetAsync(path+"/recitation/q1")))["cards"]!.AsArray());
        var stats=await Json(await web.GetAsync(root+"/statistics"));Assert.Equal(1,stats["summary"]![0]!["pending"]!.GetValue<int>());Assert.Equal(0,stats["summary"]![0]!["confirmedScore"]!.GetValue<double>());
        var grading=await Json(await desktop.GetAsync(path+"/questions/q1/grading"));var rev=grading["answer"]!["rev"]!.GetValue<int>();
        await Json(await desktop.PostAsJsonAsync(path+"/questions/q1/grading/confirm",new{baseRev=rev,score=13.5,comment="Human confirmed"}));
        stats=await Json(await web.GetAsync(root+"/statistics"));Assert.Equal(1,stats["summary"]![0]!["confirmed"]!.GetValue<int>());Assert.Equal(13.5,stats["summary"]![0]!["confirmedScore"]!.GetValue<double>());
        Assert.Empty((await Json(await foreign.GetAsync(root+"/statistics")))["summary"]!.AsArray());
        using var legacy=await web.GetAsync("/v1/records");Assert.True(legacy.IsSuccessStatusCode);Assert.DoesNotContain(gid,await legacy.Content.ReadAsStringAsync());
        // Due queue spans submitted attempts only; cards appear only after explicit queue action.
        Assert.Equal(0,(await Json(await web.GetAsync(root+"/recitation-queue")))["totalDue"]!.GetValue<int>());
        var c1=recitation["gid"]!.GetValue<string>();
        var act1=path+"/recitation/q1/"+c1+"/action";
        await Json(await web.PostAsJsonAsync(act1,new{schemaVersion=1,baseRev=1,action="queue",note=""}));
        var practice=await Json(await desktop.PostAsJsonAsync(root,new{paperGid="paper",publishedRevision=1,clientStartId=Guid.NewGuid().ToString("D"),mode="practice",questionGids=new[]{"q1"}}));
        var practiceId=practice["recordGid"]!.GetValue<string>();var p2=root+"/"+practiceId;
        await Json(await desktop.PostAsJsonAsync(p2+"/submit",new{baseAttemptRev=1}));
        var c2=await Json(await desktop.PostAsJsonAsync(p2+"/recitation/q1",new{schemaVersion=1,configRevision=1,sourceKind="material",sourceRevision=1,materialGid="m1",paragraphId="p1",kind="argument",excerpt="Public material",note="from practice"}));
        var c2Id=c2["gid"]!.GetValue<string>();
        await Json(await desktop.PostAsJsonAsync(p2+"/recitation/q1/"+c2Id+"/action",new{schemaVersion=1,baseRev=1,action="queue",note=""}));
        Assert.Equal(HttpStatusCode.BadRequest,(await web.GetAsync(root+"/recitation-queue?afterDue=0&afterGid=bad")).StatusCode);
        Assert.Equal(0,(await Json(await foreign.GetAsync(root+"/recitation-queue")))["totalDue"]!.GetValue<int>());
        var first=await Json(await web.GetAsync(root+"/recitation-queue?limit=1"));
        Assert.Equal(2,first["totalDue"]!.GetValue<int>());Assert.True(first["hasMore"]!.GetValue<bool>());Assert.Single(first["entries"]!.AsArray());
        var next=first["next"]!;
        var second=await Json(await desktop.GetAsync(root+"/recitation-queue?limit=1&afterDue="+next["afterDue"]!.GetValue<long>()+"&afterGid="+next["afterGid"]!.GetValue<string>()));
        Assert.False(second["hasMore"]!.GetValue<bool>());Assert.Single(second["entries"]!.AsArray());
        var ids=new[]{first["entries"]![0]!["card"]!["recordGid"]!.GetValue<string>(),second["entries"]![0]!["card"]!["recordGid"]!.GetValue<string>()};
        Assert.Equal(new[]{gid,practiceId}.Order(),ids.Order());
        await Json(await desktop.PostAsJsonAsync(act1,new{schemaVersion=1,baseRev=2,action="known",note=""}));
        Assert.Equal(HttpStatusCode.Conflict,(await web.PostAsJsonAsync(act1,new{schemaVersion=1,baseRev=2,action="again",note=""})).StatusCode);
        Assert.Equal(1,(await Json(await web.GetAsync(root+"/recitation-queue")))["totalDue"]!.GetValue<int>());
        clock.Millis+=86400000;
        Assert.Equal(2,(await Json(await desktop.GetAsync(root+"/recitation-queue")))["totalDue"]!.GetValue<int>());
        app.Configuration["Training:EnableEssayLearning"]="false";
        Assert.Equal(HttpStatusCode.ServiceUnavailable,(await web.GetAsync(path+"/drafts")).StatusCode);
        Assert.Equal(HttpStatusCode.ServiceUnavailable,(await web.GetAsync(root+"/grading/jobs")).StatusCode);
        Assert.Equal(HttpStatusCode.ServiceUnavailable,(await web.PostAsJsonAsync(root,start)).StatusCode);
        await using var check=new QBankDbContext(opts.Options);Assert.Equal(2,await check.EssayAttempts.CountAsync());Assert.Empty(await check.ReciteDocs.ToListAsync());Assert.Equal(13.5,(await check.RecordAnswers.SingleAsync(x=>x.RecordGid==gid&&x.QuestionGid=="q1")).Earned);
    }
}