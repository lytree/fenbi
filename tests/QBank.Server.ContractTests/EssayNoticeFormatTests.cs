using System.Net;
using System.Net.Http.Headers;
using System.Net.Http.Json;
using System.Text.Json.Nodes;
using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Hosting;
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
using C=QBank.Server.Contracts.EssayTrainingContract;

namespace QBank.Server.ContractTests;

public sealed class EssayNoticeFormatTests
{
    [Fact] public async Task Kestrel_explicit_notice_roundtrip_and_legacy_text()
    {
        var dir=Directory.CreateTempSubdirectory("qbank-essay-notice-");
        try{await Scenario(o=>o.UseSqlite($"Data Source={Path.Combine(dir.FullName,"isolated.sqlite")};Foreign Keys=True;Pooling=False"),false);}
        finally{dir.Delete(true);}
    }
    [StudyPostgresFact] public async Task Postgres_explicit_notice_same_http_contract()
    {
        var c=new NpgsqlConnectionStringBuilder(Environment.GetEnvironmentVariable("QBANK_STUDY_TEST_POSTGRES")){Pooling=false,SearchPath="essay_notice_"+Guid.NewGuid().ToString("N")};
        await using var pg=new NpgsqlConnection(c.ConnectionString);await pg.OpenAsync();await using(var create=new NpgsqlCommand($"CREATE SCHEMA {c.SearchPath}",pg))await create.ExecuteNonQueryAsync();
        try{await Scenario(o=>o.UseNpgsql(c.ConnectionString),true);}finally{await using var drop=new NpgsqlCommand($"DROP SCHEMA {c.SearchPath} CASCADE",pg);await drop.ExecuteNonQueryAsync();}
    }
    private static async Task Scenario(Action<DbContextOptionsBuilder> configure,bool pg)
    {
        var opts=new DbContextOptionsBuilder<QBankDbContext>();configure(opts);string token,foreign;int rev;C.Question[] questions;
        await using(var db=new QBankDbContext(opts.Options))
        {
            if(pg)await db.Database.ExecuteSqlRawAsync(db.Database.GenerateCreateScript());DatabaseSetup.Initialize(db);
            db.Accounts.AddRange(new Account{Id="owner",Identifier="synthetic-material"},new Account{Id="other",Identifier="synthetic-other"});db.Libraries.Add(new(){Gid="lib",AccountId="owner",Name="fixture"});db.PaperSets.Add(new(){Gid="set",LibraryGid="lib"});
            db.Papers.Add(new(){Gid="paper",SetGid="set",Name="three material fixture",Profile="SHENLUN",DurationMin=3,TotalScore=40,ContentRev=1});db.Questions.AddRange(new Question{Gid="q1",PaperGid="paper",Position=0,Type="subjective",Score=20,Stem="Synthetic first"},new Question{Gid="q2",PaperGid="paper",Position=1,Type="subjective",Score=20,Stem="Synthetic second"});await db.SaveChangesAsync();rev=(await db.Papers.SingleAsync()).ContentRev;
            questions=(await db.Questions.OrderBy(q=>q.Position).ToListAsync()).Select(q=>new C.Question(q.Gid,q.Rev,q.Position==0?"application":"summary",q.Position==0?["m2","m1"]:["m3"],0,300,2000,[new("rubric","PRIVATE_RUBRIC",100)],["PRIVATE_REFERENCE"],"Notice title/body only hint",q.Position==0?"notice-v1":null)).ToArray();
            // Emulate the previous schema and prove additive startup preserves an old private receipt.
            await db.Database.ExecuteSqlRawAsync("ALTER TABLE essay_answer_drafts DROP COLUMN sections_json");
            await db.Database.ExecuteSqlRawAsync("INSERT INTO essay_answer_drafts(account_id,record_gid,question_gid,text,revision,received_at) VALUES ('owner','legacy-record','legacy-question','legacy exact',7,123)");
            await using(var startup=new QBankDbContext(opts.Options)){DatabaseSetup.Initialize(startup);}
            await using(var restart=new QBankDbContext(opts.Options)){DatabaseSetup.Initialize(restart);}
            var oldReceipt=await db.EssayAnswerDrafts.AsNoTracking().SingleAsync(a=>a.RecordGid=="legacy-record");Assert.Equal("legacy exact",oldReceipt.Text);Assert.Equal(7,oldReceipt.Revision);Assert.Equal(123L,oldReceipt.ReceivedAt);Assert.Null(oldReceipt.SectionsJson);
            token=(await Accounts.IssueTokenAsync(db,"owner",Api.Now())).AccessToken;foreign=(await Accounts.IssueTokenAsync(db,"other",Api.Now())).AccessToken;
        }
        var clock=new TestClock();
        var b=WebApplication.CreateBuilder();b.Services.AddSingleton<TimeProvider>(clock);b.WebHost.UseKestrel(k=>k.Listen(IPAddress.Loopback,0));b.Logging.ClearProviders();b.Services.AddDbContext<QBankDbContext>(configure);
        foreach(var n in new[]{"EnableEssayConfigurationStorage","EnablePrivateAnswerPages","EnableEssayAttemptClock","EnableEssaySubmissionPreview","EnableEssayCatalogPreview","EnableEssayStudyPreview","EnableEssayGradingPreview","EnableEssayRecitationPreview","EnableEssayLearning"})b.Configuration["Training:"+n]="true";
        await using var app=b.Build();app.MapEssayLearningEndpoints();app.MapEssayConfigurationStorageEndpoints();app.MapEssayAttemptClockEndpoints();await app.StartAsync();
        HttpClient Client(string t){var c=new HttpClient{BaseAddress=new Uri(app.Urls.Single())};c.DefaultRequestHeaders.Authorization=new AuthenticationHeaderValue("Bearer",t);return c;}
        using var owner=Client(token);using var other=Client(foreign);
        const string editor="/v1/editor/papers/paper/essay",root="/v1/client/essay-attempts";
        async Task<JsonNode> Read(HttpResponseMessage r){using(r){var raw=await r.Content.ReadAsStringAsync();Assert.True(r.IsSuccessStatusCode,raw);return JsonNode.Parse(raw)!;}}
        var materials=new[]{new C.Material("m1",1,"One",["p1"],[new("p1","first")]),new C.Material("m2",1,"Two",["p2"],[new("p2","second")]),new C.Material("m3",1,"Three",["p3"],[new("p3","third")])};
        var state=await Read(await owner.GetAsync(editor+"/configuration"));
        var spec=new C.Paper("paper",rev,3,materials,questions);
        Assert.Contains(C.Validate(spec with{Questions=[questions[0] with{Kind="summary"},questions[1]]}),i=>i.Code=="INVALID_ANSWER_FORMAT");
        async Task SaveConfig(object config,int baseRev)=>await Read(await owner.PutAsJsonAsync(editor+"/configuration",new{schemaVersion=1,baseRev=state["paperRev"]!.GetValue<int>(),baseDraftRev=baseRev,configuration=config}));
        await SaveConfig(spec,state["draftRev"]!.GetValue<int>());
        var saved=await Read(await owner.GetAsync(editor+"/configuration"));
        Assert.True(saved["readyToPublish"]!.GetValue<bool>());
        // A legacy editor drops the unknown field but must not silently disable notice.
        var legacy=JsonNode.Parse(saved["configuration"]!.ToJsonString())!;
        legacy["questions"]![0]!.AsObject().Remove("answerFormat");
        await SaveConfig(legacy,saved["draftRev"]!.GetValue<int>());
        saved=await Read(await owner.GetAsync(editor+"/configuration"));Assert.Equal("notice-v1",saved["configuration"]!["questions"]![0]!["answerFormat"]!.GetValue<string>());
        await Read(await owner.PostAsJsonAsync(editor+"/publish",new{schemaVersion=1,baseRev=saved["paperRev"]!.GetValue<int>(),baseDraftRev=saved["draftRev"]!.GetValue<int>()}));
        var version=(await Read(await owner.GetAsync(editor+"/configuration")))["publishedRevision"]!.GetValue<int>();
        var record=(await Read(await owner.PostAsJsonAsync(root,new{paperGid="paper",publishedRevision=version,clientStartId=Guid.NewGuid().ToString("D"),mode="practice",questionGids=new[]{"q1","q2"}})))["recordGid"]!.GetValue<string>();
        var path=root+"/"+record+"/drafts";
        var initial=await Read(await owner.GetAsync(path));Assert.Equal("notice-v1",initial["questions"]![0]!["answerFormat"]!.GetValue<string>());Assert.Null(initial["questions"]![1]!["answerFormat"]);Assert.Empty(initial["drafts"]!.AsArray());
        Assert.DoesNotContain("PRIVATE_REFERENCE",initial.ToJsonString());Assert.DoesNotContain("PRIVATE_RUBRIC",initial.ToJsonString());
        Assert.Equal(HttpStatusCode.NotFound,(await other.GetAsync(path)).StatusCode);
        var sections=new{title="A",salutation="B",body="C\nD",signature="E"};
        var text="A\nB\nC\nD\nE";
        object Packet(int baseRev,string content,object fields)=>new{baseAttemptRev=1,baseRev,text=content,sections=fields};
        Assert.Equal(HttpStatusCode.BadRequest,(await owner.PutAsJsonAsync(path+"/q1",Packet(0,"different",sections))).StatusCode);
        Assert.Equal(HttpStatusCode.BadRequest,(await owner.PutAsJsonAsync(path+"/q2",Packet(0,text,sections))).StatusCode);
        Assert.Equal(HttpStatusCode.BadRequest,(await owner.PutAsJsonAsync(path+"/q1",Packet(0,text,new{sections.title,sections.salutation,sections.body,sections.signature,extra="bad"}))).StatusCode);
        await Read(await owner.PutAsJsonAsync(path+"/q1",new{baseAttemptRev=1,baseRev=0,text}));
        var old=await Read(await owner.GetAsync(path));Assert.Null(old["drafts"]![0]!["sections"]);
        await Read(await owner.PutAsJsonAsync(path+"/q1",Packet(1,text,sections)));
        var known=await Read(await owner.GetAsync(path));Assert.Equal("C\nD",known["drafts"]![0]!["sections"]!["body"]!.GetValue<string>());
        Assert.Equal(HttpStatusCode.Conflict,(await owner.PutAsJsonAsync(path+"/q1",Packet(1,text,new{title="A\nB",salutation="C",body="D",signature="E"}))).StatusCode);
        // Exact old plain retry does not erase new private metadata.
        await Read(await owner.PutAsJsonAsync(path+"/q1",new{baseAttemptRev=1,baseRev=1,text}));
        Assert.True(JsonNode.DeepEquals(known["drafts"],(await Read(await owner.GetAsync(path)))["drafts"]));
        await Read(await owner.PutAsJsonAsync(path+"/q1",new{baseAttemptRev=1,baseRev=2,text="legacy changed"}));
        Assert.Null((await Read(await owner.GetAsync(path)))["drafts"]![0]!["sections"]);
        await Read(await owner.PutAsJsonAsync(path+"/q1",Packet(3,text,sections)));
        await Read(await owner.PostAsJsonAsync(root+"/"+record+"/submit",new{baseAttemptRev=1}));
        var final=await Read(await owner.GetAsync(path));Assert.True(final["attempt"]!["submitted"]!.GetValue<bool>());
        Assert.Equal(text,final["drafts"]![0]!["text"]!.GetValue<string>());Assert.Equal("C\nD",final["drafts"]![0]!["sections"]!["body"]!.GetValue<string>());
        await Read(await owner.PutAsJsonAsync(path+"/q1",Packet(3,text,sections)));
        Assert.Equal(HttpStatusCode.Conflict,(await owner.PutAsJsonAsync(path+"/q1",Packet(3,text,new{title="A\nB",salutation="C",body="D",signature="E"}))).StatusCode);
        await using(var db=new QBankDbContext(opts.Options)){var answer=await db.RecordAnswers.SingleAsync(a=>a.RecordGid==record&&a.QuestionGid=="q1");Assert.Equal(text,answer.UserAnswer);}
        var timed=await Read(await owner.PostAsJsonAsync(root,new{paperGid="paper",publishedRevision=version,clientStartId=Guid.NewGuid().ToString("D"),mode="simulation",questionGids=new[]{"q1","q2"}}));
        var timedPath=root+"/"+timed["recordGid"]!.GetValue<string>()+"/drafts";clock.Now=DateTimeOffset.FromUnixTimeMilliseconds(timed["deadlineAt"]!.GetValue<long>()-1);
        await Read(await owner.PutAsJsonAsync(timedPath+"/q1",Packet(0,text,sections)));clock.Now=clock.Now.AddMilliseconds(1);
        var timedFinal=await Read(await owner.GetAsync(timedPath));Assert.True(timedFinal["attempt"]!["submitted"]!.GetValue<bool>());
        await Read(await owner.PutAsJsonAsync(timedPath+"/q1",Packet(0,text,sections)));
        Assert.Equal(HttpStatusCode.Conflict,(await owner.PutAsJsonAsync(timedPath+"/q1",Packet(0,text,new{title="A\nB",salutation="C",body="D",signature="E"}))).StatusCode);
        Assert.True(JsonNode.DeepEquals(timedFinal["drafts"],(await Read(await owner.GetAsync(timedPath)))["drafts"]));
    }
    private sealed class TestClock:TimeProvider{public DateTimeOffset Now=DateTimeOffset.UtcNow;public override DateTimeOffset GetUtcNow()=>Now;}
}
