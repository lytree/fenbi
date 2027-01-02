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
using QBank.Server.Endpoints.Support;
using QBank.Server.Http;
using SkiaSharp;
using Xunit;
using C=QBank.Server.Contracts.EssayTrainingContract;

namespace QBank.Server.ContractTests;

public sealed class EssaySubmissionTests
{
    private sealed class TestClock(long timestamp):TimeProvider
    {
        public long Millis {get;set;}=timestamp;
        public override DateTimeOffset GetUtcNow()=>DateTimeOffset.FromUnixTimeMilliseconds(Millis);
    }
    [Fact]
    public async Task Sqlite_text_and_private_pages_atomic_submission_deadline_and_worker()
    {
        var temp=Directory.CreateTempSubdirectory("qbank-essay-submit-");
        try{await Scenario(o=>o.UseSqlite($"Data Source={Path.Combine(temp.FullName,"qa.sqlite")};Foreign Keys=True;Pooling=False"),false);}
        finally{temp.Delete(true);}
    }
    [StudyPostgresFact]
    public async Task Postgres_text_and_private_pages_same_atomic_submission()
    {
        var cs=new NpgsqlConnectionStringBuilder(Environment.GetEnvironmentVariable("QBANK_STUDY_TEST_POSTGRES"))
            {Pooling=false,SearchPath="essay_submit_test_"+Guid.NewGuid().ToString("N")};
        await using var pg=new NpgsqlConnection(cs.ConnectionString);await pg.OpenAsync();
        await using(var create=new NpgsqlCommand($"CREATE SCHEMA {cs.SearchPath}",pg))await create.ExecuteNonQueryAsync();
        try{await Scenario(o=>o.UseNpgsql(cs.ConnectionString),true);}
        finally{await using var drop=new NpgsqlCommand($"DROP SCHEMA {cs.SearchPath} CASCADE",pg);await drop.ExecuteNonQueryAsync();}
    }
    private static async Task Scenario(Action<DbContextOptionsBuilder> configure,bool pg)
    {
        var options=new DbContextOptionsBuilder<QBankDbContext>();configure(options);
        string token,otherToken;int rev,contentRev;C.Question[] configQuestions;
        await using(var db=new QBankDbContext(options.Options))
        {
            if(pg)await db.Database.ExecuteSqlRawAsync(db.Database.GenerateCreateScript());else await db.Database.EnsureCreatedAsync();
            await db.Database.ExecuteSqlRawAsync("DROP TABLE essay_answer_drafts;");
            DatabaseSetup.Initialize(db);
            db.Accounts.AddRange(new Account{Id="owner",Identifier="submission-owner"},new Account{Id="other",Identifier="submission-other"});
            db.Libraries.Add(new Library{Gid="lib",AccountId="owner",Name="Synthetic"});
            db.PaperSets.Add(new PaperSet{Gid="set",LibraryGid="lib"});
            db.Papers.Add(new Paper{Gid="paper",SetGid="set",Name="Synthetic",DurationMin=2,TotalScore=80,ContentRev=1});
            for(var i=1;i<=4;i++)db.Questions.Add(new Question{Gid="q"+i,PaperGid="paper",Position=i-1,Type="subjective",Score=20,Stem="Synthetic "+i});
            await db.SaveChangesAsync();
            var p=await db.Papers.SingleAsync();rev=p.Rev;contentRev=p.ContentRev;
            configQuestions=(await db.Questions.OrderBy(q=>q.Position).ToListAsync()).Select(q=>new C.Question(q.Gid,q.Rev,q.Position==0?"application":"summary",["m1"],0,300,2000,FormatHint:q.Position==0?"通知标题、正文、落款、日期":null)).ToArray();
            token=(await Accounts.IssueTokenAsync(db,"owner",Api.Now())).AccessToken;otherToken=(await Accounts.IssueTokenAsync(db,"other",Api.Now())).AccessToken;
        }
        var clock=new TestClock(Api.Now());
        var b=WebApplication.CreateBuilder();b.WebHost.UseTestServer();b.Logging.ClearProviders();
        b.Services.AddDbContext<QBankDbContext>(configure);b.Services.AddSingleton<TimeProvider>(clock);
        b.Configuration["Training:EnableEssayConfigurationStorage"]="true";
        b.Configuration["Training:EnableEssayAttemptClock"]="true";
        b.Configuration["Training:EnablePrivateAnswerPages"]="true";
        await using var app=b.Build();app.MapEssayConfigurationStorageEndpoints();app.MapEssayAttemptClockEndpoints();app.MapPrivateAnswerPageEndpoints();
        app.MapRoleAliases();await app.StartAsync();
        using var owner=app.GetTestClient();owner.DefaultRequestHeaders.Authorization=new AuthenticationHeaderValue("Bearer",token);
        using var other=app.GetTestClient();other.DefaultRequestHeaders.Authorization=new AuthenticationHeaderValue("Bearer",otherToken);
        using var anonymous=app.GetTestClient();
        const string route="/v1/editor/essay-attempts";
        const string editor="/v1/editor/papers/paper/essay";
        async Task<JsonNode> Json(HttpResponseMessage r)
        {
            using(r){var raw=await r.Content.ReadAsStringAsync();Assert.True(r.IsSuccessStatusCode,raw);return JsonNode.Parse(raw)!;}
        }
        var spec=new C.Paper("paper",contentRev,2,[new("m1",1,"Material",["p1"],[new("p1","Synthetic material")])],configQuestions);
        await Json(await owner.PutAsJsonAsync(editor+"/configuration",new{schemaVersion=1,baseRev=rev,baseDraftRev=0,configuration=spec}));
        await Json(await owner.PostAsJsonAsync(editor+"/publish",new{schemaVersion=1,baseRev=rev,baseDraftRev=1}));
        async Task<string> Start(string mode,string[] selected)
        {
            var result=await Json(await owner.PostAsJsonAsync(route,new{paperGid="paper",publishedRevision=1,clientStartId=Guid.NewGuid().ToString("D"),mode,questionGids=selected}));
            return result["recordGid"]!.GetValue<string>();
        }
        clock.Millis=Api.Now();var started=clock.Millis;var deadline=started+120_000;
        var sim=await Start(C.Simulation,[]);
        string Draft(string id,string q)=>route+"/"+id+"/drafts/"+q;
        string Submit(string id)=>route+"/"+id+"/submit";
        object Text(string text,int draftRev=0,int attemptRev=1)=>new{text,baseRev=draftRev,baseAttemptRev=attemptRev};
        object Confirm(int attemptRev=1)=>new{baseAttemptRev=attemptRev};
        Assert.Equal(HttpStatusCode.ServiceUnavailable,(await owner.PutAsJsonAsync(Draft(sim,"q1"),Text("hidden"))).StatusCode);
        app.Configuration["Training:EnableEssaySubmissionPreview"]="true";
        Assert.Equal(HttpStatusCode.NotFound,(await other.PutAsJsonAsync(Draft(sim,"q1"),Text("foreign"))).StatusCode);
        Assert.Equal(HttpStatusCode.NotFound,(await owner.PutAsJsonAsync(Draft(sim,"missing"),Text("x"))).StatusCode);
        Assert.Equal(HttpStatusCode.NotFound,(await owner.PutAsJsonAsync("/v1/client/essay-attempts/"+sim+"/drafts/q1",Text("old"))).StatusCode);
        var textReceipt=await Json(await owner.PutAsJsonAsync(Draft(sim,"q1"),Text("Initial text")));
        Assert.Equal(1,textReceipt["draftRev"]!.GetValue<int>());
        Assert.Equal(1,(await Json(await owner.PutAsJsonAsync(Draft(sim,"q1"),Text("Initial text"))))["draftRev"]!.GetValue<int>());
        Assert.Equal(HttpStatusCode.Conflict,(await owner.PutAsJsonAsync(Draft(sim,"q1"),Text("stale different"))).StatusCode);
        Assert.Equal(1,(await Json(await owner.PutAsJsonAsync(Draft(sim,"q3"),Text("Mixed text"))))["draftRev"]!.GetValue<int>());
        var drafts=await Json(await owner.GetAsync(route+"/"+sim+"/drafts"));
        Assert.Equal(2,drafts["drafts"]!.AsArray().Count);
        Assert.Equal("通知标题、正文、落款、日期",drafts["questions"]![0]!["formatHint"]!.GetValue<string>());
        Assert.Equal(HttpStatusCode.NotFound,(await other.GetAsync(route+"/"+sim+"/drafts")).StatusCode);
        using var img=new SKBitmap(64,40);img.Erase(SKColors.Purple);using var png=img.Encode(SKEncodedImageFormat.Png,90);
        var bytes=png.ToArray();
        string PageRoot(string q)=>"/v1/records/"+sim+"/questions/"+q+"/private-pages";
        async Task<HttpResponseMessage> Upload(string q,string id,int expected,int order,int baseRev=0)
        {
            using var content=new ByteArrayContent(bytes);content.Headers.ContentType=new MediaTypeHeaderValue("image/png");
            return await owner.PutAsync(PageRoot(q)+"/"+id+$"?baseRev={baseRev}&order={order}&expectedPages={expected}",content);
        }
        // Real image decoder, owner authentication, full-byte receipt and ordering in production P2 HTTP entry.
        var pure=await Json(await Upload("q2","page-one",1,1));Assert.Empty(pure["missingPages"]!.AsArray());
        var incomplete=await Json(await Upload("q3","page-one",2,1));Assert.Single(incomplete["missingPages"]!.AsArray());
        clock.Millis=deadline-1;
        var last=await Json(await owner.PutAsJsonAsync(Draft(sim,"q1"),Text("Last valid text",1)));
        Assert.Equal(deadline-1,last["receivedAt"]!.GetValue<long>());
        // No refresh or submit is issued. The authoritative background sweep finalizes exactly at the deadline.
        clock.Millis=deadline;
        Assert.Equal(1,await EssayAttemptExpiryWorker.SweepAsync(app.Services.GetRequiredService<IServiceScopeFactory>(),clock.Millis));
        Assert.Equal(0,await EssayAttemptExpiryWorker.SweepAsync(app.Services.GetRequiredService<IServiceScopeFactory>(),clock.Millis+5000));
        Assert.Equal(HttpStatusCode.Conflict,(await owner.PutAsJsonAsync(Draft(sim,"q1"),Text("late text",2))).StatusCode);
        Assert.Equal(2,(await Json(await owner.PutAsJsonAsync(Draft(sim,"q1"),Text("Last valid text",1))))["draftRev"]!.GetValue<int>());
        Assert.Equal(HttpStatusCode.Conflict,(await Upload("q3","late-page",2,2,1)).StatusCode);
        var done=await Json(await owner.PostAsJsonAsync(Submit(sim),Confirm()));
        var frozenView=await Json(await owner.GetAsync(route+"/"+sim+"/drafts"));
        Assert.Equal("通知标题、正文、落款、日期",frozenView["questions"]![0]!["formatHint"]!.GetValue<string>());
        Assert.True(done["submitted"]!.GetValue<bool>());Assert.Equal("submitted",done["state"]!.GetValue<string>());
        Assert.Equal(deadline,done["lockedAt"]!.GetValue<long>());Assert.Equal(3,done["revision"]!.GetValue<int>());
        Assert.Equal(4,done["answers"]!.AsArray().Count);
        Assert.Equal(2,done["answers"]![2]!["missingPages"]![0]!.GetValue<int>());
        Assert.Equal(1,done["answers"]![1]!["validPages"]!.GetValue<int>());
        Assert.True(done["answers"]![1]!["pendingReview"]!.GetValue<bool>());
        Assert.False(done["answers"]![3]!["pendingReview"]!.GetValue<bool>());
        Assert.False(done["learningEnabled"]!.GetValue<bool>());
        using(var read=await owner.GetAsync(PageRoot("q2")+"/page-one")){read.EnsureSuccessStatusCode();Assert.Equal(bytes,await read.Content.ReadAsByteArrayAsync());}
        Assert.Equal(HttpStatusCode.Unauthorized,(await anonymous.GetAsync(PageRoot("q2")+"/page-one")).StatusCode);
        await using(var db=new QBankDbContext(options.Options))
        {
            var record=await db.Records.SingleAsync(r=>r.Gid==sim);Assert.Equal("done",record.Status);Assert.Equal(deadline,record.SubmittedAt);
            Assert.Equal(120,record.DurationSec);Assert.Equal(0,record.Score);Assert.Equal("pending_review",record.GradingStatus);
            var answers=await db.RecordAnswers.Where(r=>r.RecordGid==sim).OrderBy(r=>r.Position).ToListAsync();
            Assert.Equal("Last valid text",answers[0].UserAnswer);Assert.Equal("",answers[1].UserAnswer);Assert.Equal(1,answers[1].PendingReview);
            Assert.Equal("Mixed text",answers[2].UserAnswer);Assert.Equal(1,answers[2].PendingReview);
            Assert.Equal("",answers[3].UserAnswer);Assert.Equal(0,answers[3].PendingReview);Assert.Equal("",answers[3].ReviewStatus);
            Assert.All(answers,a=>{Assert.Equal(0,a.Earned);Assert.Null(a.SelfEarned);});
            var sets=await db.PrivateAnswerPageSets.Where(s=>s.RecordGid==sim).ToListAsync();Assert.Equal(2,sets.Count);
            Assert.All(sets,s=>{Assert.Equal(deadline,s.FrozenAt);Assert.Equal(1,s.FrozenAnswerRev);});
            Assert.Empty(await db.Changes.Where(c=>c.Entity=="record"||c.Entity=="record_answer").ToListAsync());
        }
        // Unscored blank and manual concurrent submit remain independent.
        var practice=await Start(C.Practice,["q1"]);clock.Millis+=1000;
        var p1=owner.PostAsJsonAsync(Submit(practice),Confirm());var p2=owner.PostAsJsonAsync(Submit(practice),Confirm());
        using var a1=await p1;using var a2=await p2;
        Assert.Contains(HttpStatusCode.OK,new[]{a1.StatusCode,a2.StatusCode});
        Assert.All(new[]{a1.StatusCode,a2.StatusCode},status=>Assert.True(status is HttpStatusCode.OK or HttpStatusCode.Conflict));
        Assert.True((await Json(await owner.PostAsJsonAsync(Submit(practice),Confirm())))["submitted"]!.GetValue<bool>());
        var inconsistent=await Start(C.Practice,["q1"]);
        await using(var db=new QBankDbContext(options.Options))
        {var item=await db.RecordItems.SingleAsync(i=>i.RecordGid==inconsistent);item.ContentFingerprint="tampered";await db.SaveChangesAsync();}
        Assert.Equal(HttpStatusCode.Conflict,(await owner.PostAsJsonAsync(Submit(inconsistent),Confirm())).StatusCode);
        await using(var db=new QBankDbContext(options.Options))
        {
            Assert.Equal(1,await db.RecordAnswers.CountAsync(a=>a.RecordGid==practice));
            Assert.Equal("active",(await db.EssayAttempts.SingleAsync(r=>r.RecordGid==inconsistent)).State);
            Assert.Equal("ongoing",(await db.Records.SingleAsync(r=>r.Gid==inconsistent)).Status);
            Assert.Empty(await db.RecordAnswers.Where(a=>a.RecordGid==inconsistent).ToListAsync());
        }
    }
}