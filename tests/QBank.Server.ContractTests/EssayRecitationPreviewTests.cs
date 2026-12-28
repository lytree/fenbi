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
using QBank.Server.Endpoints.Content;
using QBank.Server.Grading;
using QBank.Server.Http;
using Xunit;
using C=QBank.Server.Contracts.EssayTrainingContract;

namespace QBank.Server.ContractTests;
public sealed class EssayRecitationPreviewTests
{
    [Fact]
    public async Task Sqlite_manual_excerpt_review_and_owner_conflict()
    {
        var dir=Directory.CreateTempSubdirectory("essay-recitation-qa-");
        try{await Scenario(o=>o.UseSqlite($"Data Source={Path.Combine(dir.FullName,"qa.sqlite")};Foreign Keys=True;Pooling=False"),false);}
        finally{dir.Delete(true);}
    }
    [StudyPostgresFact]
    public async Task Postgres_same_manual_excerpt_scenario()
    {
        var cs=new NpgsqlConnectionStringBuilder(Environment.GetEnvironmentVariable("QBANK_STUDY_TEST_POSTGRES"))
            {Pooling=false,SearchPath="essay_recite_test_"+Guid.NewGuid().ToString("N")};
        await using var pg=new NpgsqlConnection(cs.ConnectionString);await pg.OpenAsync();
        await using(var create=new NpgsqlCommand($"CREATE SCHEMA {cs.SearchPath}",pg))await create.ExecuteNonQueryAsync();
        try{await Scenario(o=>o.UseNpgsql(cs.ConnectionString),true);}
        finally{await using var drop=new NpgsqlCommand($"DROP SCHEMA {cs.SearchPath} CASCADE",pg);await drop.ExecuteNonQueryAsync();}
    }
    private static async Task Scenario(Action<DbContextOptionsBuilder> configure,bool pg)
    {
        var options=new DbContextOptionsBuilder<QBankDbContext>();configure(options);
        string ownerToken,otherToken;
        var spec=new C.Paper("paper",1,120,[new("m1",1,"Material",["p1"],[new("p1","Public material sentence.")])],
          [new("q1",1,"summary",["m1"],0,300,2000,null,["PRIVATE_SCORING_REFERENCE"])]);
        var frozen=JsonSerializer.Serialize(new{configuration=spec},JsonSerializerOptions.Web);
        var hash=ContentVersioning.Sha256(frozen);
        await using(var db=new QBankDbContext(options.Options))
        {
            if(pg)await db.Database.ExecuteSqlRawAsync(db.Database.GenerateCreateScript());else await db.Database.EnsureCreatedAsync();
            await db.Database.ExecuteSqlRawAsync("DROP TABLE essay_recitation_cards;");DatabaseSetup.Initialize(db);
            db.Accounts.AddRange(new Account{Id="owner",Identifier="recite-owner"},new Account{Id="other",Identifier="recite-other"});
            db.EssayConfigurationVersions.Add(new(){AccountId="owner",PaperGid="paper",Revision=1,PaperContentRev=1,SnapshotJson=frozen,SnapshotHash=hash,PublishedAt=1});
            foreach(var id in new[]{"active","submitted","unconfirmed"})
            {
                var done=id!="active";db.EssayAttempts.Add(new(){AccountId="owner",RecordGid=id,ClientStartId=Guid.NewGuid().ToString("D"),
                    PaperGid="paper",ConfigRevision=1,ConfigHash=hash,Mode="simulation",State=done?"submitted":"active",StartedAt=1,DeadlineAt=2});
                db.Records.Add(new(){Gid=id,AccountId="owner",PaperGid="paper",Status=done?"done":"ongoing",Score=id=="submitted"?7:0});
                db.RecordItems.Add(new(){RecordGid=id,QuestionGid="q1",Position=0});
                if(done)db.RecordAnswers.Add(new(){RecordGid=id,QuestionGid="q1",UserAnswer="answer",Full=20,Earned=id=="submitted"?7:0,
                    ReviewStatus=id=="submitted"?"confirmed":"pending_review",GradingSource=id=="submitted"?"human":"",SelfEarned=id=="submitted"?7:null,Rev=3,
                    Comment="A confirmed human comment.",AiSuggestionJson=JsonSerializer.Serialize(new{schemaVersion=3,kind="holistic",
                        suggestedScore=6,reason="Report reason.",reportMode="standard",fullScore=20,advisoryOnly=true,
                        answerFingerprint=AiHolisticReport.AnswerFingerprint("answer"),overallEvaluation="Overall analysis",
                        scoringBasis=new[]{"Finding reasons"},deductionReasons=Array.Empty<string>(),improvementSuggestions=new[]{"Improve public service."}})});
            }
            await db.SaveChangesAsync();
            ownerToken=(await Accounts.IssueTokenAsync(db,"owner",Api.Now())).AccessToken;otherToken=(await Accounts.IssueTokenAsync(db,"other",Api.Now())).AccessToken;
        }
        var b=WebApplication.CreateBuilder();b.WebHost.UseTestServer();b.Logging.ClearProviders();b.Services.AddDbContext<QBankDbContext>(configure);
        b.Configuration["Training:EnableEssayAttemptClock"]="true";b.Configuration["Training:EnableEssaySubmissionPreview"]="true";
        await using var app=b.Build();app.MapEssayRecitationPreviewEndpoints();await app.StartAsync();
        using var own=app.GetTestClient();own.DefaultRequestHeaders.Authorization=new AuthenticationHeaderValue("Bearer",ownerToken);
        using var other=app.GetTestClient();other.DefaultRequestHeaders.Authorization=new AuthenticationHeaderValue("Bearer",otherToken);
        string Path(string id)=>"/v1/editor/essay-attempts/"+id+"/recitation/q1";
        async Task<JsonNode> Json(HttpResponseMessage r){using(r){var s=await r.Content.ReadAsStringAsync();Assert.True(r.IsSuccessStatusCode,s);Assert.DoesNotContain("PRIVATE_SCORING_REFERENCE",s);Assert.Equal("no-store",r.Headers.CacheControl?.ToString());return JsonNode.Parse(s)!;}}
        object Material(string excerpt="Public material",string note="note")=>new{schemaVersion=1,configRevision=1,sourceKind="material",materialGid="m1",
            paragraphId="p1",sourceRevision=1,kind="phrase",excerpt,note};
        object Report(string sourceKind="grading_report",int rev=3)=>new{schemaVersion=1,configRevision=1,sourceKind,sourceRevision=rev,kind="argument",
            excerpt=sourceKind=="grading_report"?"Improve public service":"confirmed human",field="improvementSuggestions",index=0,note=""};
        object Action(int baseRev,string action,string note="")=>new{schemaVersion=1,baseRev,action,note};
        var path=Path("submitted");
        Assert.Equal(HttpStatusCode.ServiceUnavailable,(await own.GetAsync(path)).StatusCode);
        app.Configuration["Training:EnableEssayRecitationPreview"]="true";
        Assert.Equal(HttpStatusCode.Conflict,(await own.PostAsJsonAsync(Path("active"),Material())).StatusCode);
        Assert.Equal(HttpStatusCode.Conflict,(await own.PostAsJsonAsync(Path("unconfirmed"),Report())).StatusCode);
        Assert.Equal(HttpStatusCode.NotFound,(await other.GetAsync(path)).StatusCode);
        Assert.Equal(HttpStatusCode.BadRequest,(await own.PostAsJsonAsync(path,Material("made up"))).StatusCode);
        var c=await Json(await own.PostAsJsonAsync(path,Material()));var gid=c["gid"]!.GetValue<string>();var actionPath=path+"/"+gid+"/action";
        Assert.False(c["queued"]!.GetValue<bool>());
        Assert.Equal(gid,(await Json(await own.PostAsJsonAsync(path,Material())))["gid"]!.GetValue<string>());
        Assert.Equal(HttpStatusCode.Conflict,(await own.PostAsJsonAsync(path,Material(note:"changed"))).StatusCode);
        Assert.Equal(HttpStatusCode.Conflict,(await own.PostAsJsonAsync(path,Report(rev:2))).StatusCode);
        var report=await Json(await own.PostAsJsonAsync(path,Report()));Assert.Equal("grading_report",report["sourceKind"]!.GetValue<string>());
        Assert.Equal("confirmed_comment",(await Json(await own.PostAsJsonAsync(path,Report("confirmed_comment"))))["sourceKind"]!.GetValue<string>());
        Assert.Equal(HttpStatusCode.Conflict,(await own.PostAsJsonAsync(actionPath,Action(1,"known"))).StatusCode);
        Assert.Equal(HttpStatusCode.NotFound,(await other.PostAsJsonAsync(actionPath,Action(1,"queue"))).StatusCode);
        c=await Json(await own.PostAsJsonAsync(actionPath,Action(1,"queue")));Assert.True(c["queued"]!.GetValue<bool>());
        Assert.Equal(2,(await Json(await own.PostAsJsonAsync(actionPath,Action(1,"queue"))))["revision"]!.GetValue<int>());
        Assert.Equal(HttpStatusCode.Conflict,(await own.PostAsJsonAsync(actionPath,Action(1,"note","old"))).StatusCode);
        c=await Json(await own.PostAsJsonAsync(actionPath,Action(2,"again")));Assert.Equal(1,c["reviewCount"]!.GetValue<int>());
        c=await Json(await own.PostAsJsonAsync(actionPath,Action(3,"known")));Assert.Equal(2,c["reviewCount"]!.GetValue<int>());
        Assert.Equal(HttpStatusCode.Conflict,(await own.PostAsJsonAsync(actionPath,Action(4,"known"))).StatusCode);
        var edits=await Task.WhenAll(own.PostAsJsonAsync(actionPath,Action(4,"note","left")),own.PostAsJsonAsync(actionPath,Action(4,"note","right")));
        Assert.Single(edits,e=>e.StatusCode==HttpStatusCode.OK);Assert.Single(edits,e=>e.StatusCode==HttpStatusCode.Conflict);
        Assert.Equal(3,(await Json(await own.GetAsync(path)))["cards"]!.AsArray().Count);
        await using var check=new QBankDbContext(options.Options);
        Assert.Equal(7,(await check.Records.SingleAsync(r=>r.Gid=="submitted")).Score);
        Assert.Equal(7,(await check.RecordAnswers.SingleAsync(r=>r.RecordGid=="submitted")).Earned);
        Assert.Equal(3,await check.EssayRecitationCards.CountAsync());
        Assert.Empty(await check.ReciteDocs.ToListAsync());
    }
}
