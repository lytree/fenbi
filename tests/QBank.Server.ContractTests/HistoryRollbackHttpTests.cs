using System.Net;
using System.Security.Cryptography;
using System.Net.Http.Headers;
using System.Net.Http.Json;
using System.Text;
using System.Text.Json;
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
using QBank.Server.Endpoints.Support;
using QBank.Server.Endpoints.Sync;
using QBank.Server.Http;
using QBank.Server.Storage;
using Xunit;

namespace QBank.Server.ContractTests;

/// <summary>Old ordinary clients must not overwrite authoritative history, while explicit grading stays usable.</summary>
public sealed class HistoryRollbackHttpTests
{
    [Theory]
    [InlineData("record")]
    [InlineData("answer")]
    [InlineData("item")]
    [InlineData("import")]
    [InlineData("identity")]
    [InlineData("legacy")]
    [InlineData("legitimate")]
    [InlineData("full")]
    [InlineData("time")]
    [InlineData("scope")]
    [InlineData("score")]
    [InlineData("legacyImport")]
    [InlineData("restore")]
    public async Task Kestrel_old_sync_and_attempt_packages_preserve_frozen_history(string scenario)
    {
        var dir=Directory.CreateTempSubdirectory("qbank-history-rollback-");
        try { await Run(scenario,o=>o.UseSqlite($"Data Source={Path.Combine(dir.FullName,"isolated.sqlite")};Foreign Keys=True;Pooling=False"),recoveryDir:scenario=="restore"?dir.FullName:null); }
        finally { dir.Delete(true); }
    }

    [StudyPostgresFact]
    public async Task Postgres_old_history_protection_same_http_contract()
    {
        foreach(var scenario in new[]{"record","answer","item","import","identity","legacy","legitimate","full","time","scope","score","legacyImport"})
        {
            var cs=new NpgsqlConnectionStringBuilder(Environment.GetEnvironmentVariable("QBANK_STUDY_TEST_POSTGRES")){Pooling=false,SearchPath="history_rollback_"+Guid.NewGuid().ToString("N")};
            await using var pg=new NpgsqlConnection(cs.ConnectionString);await pg.OpenAsync();await using(var create=new NpgsqlCommand($"CREATE SCHEMA {cs.SearchPath}",pg))await create.ExecuteNonQueryAsync();
            try{await Run(scenario,o=>o.UseNpgsql(cs.ConnectionString),pg:true);}
            finally{await using var drop=new NpgsqlCommand($"DROP SCHEMA {cs.SearchPath} CASCADE",pg);await drop.ExecuteNonQueryAsync();}
        }
    }

    private static async Task Run(string scenario,Action<DbContextOptionsBuilder> configure,bool pg=false,string? recoveryDir=null)
    {
        var options=new DbContextOptionsBuilder<QBankDbContext>();configure(options);string token,foreign,originalHash;
        await using(var db=new QBankDbContext(options.Options))
        {
            if(pg)await db.Database.ExecuteSqlRawAsync(db.Database.GenerateCreateScript());
            DatabaseSetup.Initialize(db);
            db.Accounts.AddRange(new Account{Id="owner",Identifier="synthetic-owner"},new Account{Id="other",Identifier="synthetic-other"});
            db.Libraries.Add(new Library{Gid="lib",AccountId="owner",Name="fixture"});db.PaperSets.Add(new PaperSet{Gid="set",LibraryGid="lib"});
            db.Papers.Add(new Paper{Gid="p",SetGid="set",Name="fixture",Profile="CHINESE",Published=true,ContentRev=2});
            var question=new Question{Gid="q",PaperGid="p",Position=0,Type="subjective",Stem="current",Answer="reference",Score=20};
            db.Questions.Add(question);
            var old=new RecordRow{Gid="r",AccountId="owner",PaperGid="p",PaperName="original",Name="old",Status="done",ClientSessionId="session",SubmissionId=scenario is "legacy" or "legacyImport"?"":"submission",StartedAt=1000,SubmittedAt=2000,DurationSec=1,Score=13,FullScore=20,CorrectRate=.65,Rev=4,GradingSource=scenario is "legacy" or "legacyImport"?"":"human",GradingVersion="old-grader",GradingStatus="complete"};db.Records.Add(old);
            db.RecordItems.Add(new RecordItemRow{RecordGid="r",QuestionGid="q",Position=0,SourcePaperGid="p",SourcePaperNameSnapshot="original",ContentFingerprint="old-item",Rev=2});
            db.RecordAnswers.Add(new RecordAnswerRow{RecordGid="r",QuestionGid="q",Position=0,UserAnswer="original answer",Full=20,Earned=13,SelfEarned=13,Partial=1,ReviewStatus=scenario is "legacy" or "legacyImport"?"":"confirmed",GradingSource=scenario is "legacy" or "legacyImport"?"":"human",GradingVersion="old-grader",Comment="original human score",Rev=3});
            await db.SaveChangesAsync();await RecordEvidence.FreezeQuestionAsync(db,"r",question,0,1000);await db.SaveChangesAsync();
            var original=await db.RecordQuestionSnapshots.SingleAsync(x=>x.RecordGid=="r");originalHash=Convert.ToHexString(SHA256.HashData(Encoding.UTF8.GetBytes(original.ContentJson)));
            token=(await Accounts.IssueTokenAsync(db,"owner",Api.Now())).AccessToken;foreign=(await Accounts.IssueTokenAsync(db,"other",Api.Now())).AccessToken;
        }
        if(recoveryDir!=null)
        {
            var media=Path.Combine(recoveryDir,"media");Directory.CreateDirectory(media);
            var backup=Path.Combine(recoveryDir,"full.zip");var restored=Path.Combine(recoveryDir,"restored");
            await using(var source=new QBankDbContext(options.Options))await FullBackup.CreateAsync(source,media,backup,"");
            await FullBackup.RestoreAsync(backup,restored,"sqlite");
            configure=o=>o.UseSqlite($"Data Source={Path.Combine(restored,"qbank.sqlite")};Foreign Keys=True;Pooling=False");options=new DbContextOptionsBuilder<QBankDbContext>();configure(options);
            await using var reopened=new QBankDbContext(options.Options);DatabaseSetup.Initialize(reopened);
            token=(await Accounts.IssueTokenAsync(reopened,"owner",Api.Now())).AccessToken;foreign=(await Accounts.IssueTokenAsync(reopened,"other",Api.Now())).AccessToken;
        }
        var builder=WebApplication.CreateBuilder();builder.WebHost.UseKestrel(k=>k.Listen(IPAddress.Loopback,0));builder.Logging.ClearProviders();builder.Services.AddDbContext<QBankDbContext>(configure);
        await using var app=builder.Build();app.MapSyncEndpoints();app.MapAttemptImportEndpoints();app.MapGradingEndpoints();app.MapRecordEndpoints();await app.StartAsync();
        using var owner=new HttpClient{BaseAddress=new Uri(app.Urls.Single())};owner.DefaultRequestHeaders.Authorization=new AuthenticationHeaderValue("Bearer",token);owner.DefaultRequestHeaders.Add("x-qbank-device","old-qa");
        using var other=new HttpClient{BaseAddress=owner.BaseAddress};other.DefaultRequestHeaders.Authorization=new AuthenticationHeaderValue("Bearer",foreign);
        async Task<string> Push(HttpClient c,string entity,string gid,int rev,object payload,string? key=null)
        {
            using var req=new HttpRequestMessage(HttpMethod.Post,"/v1/sync/push"){Content=JsonContent.Create(new{items=new[]{new{entity,gid,baseRev=rev,op="upsert",payload}}})};if(key!=null)req.Headers.Add("Idempotency-Key",key);
            using var response=await c.SendAsync(req);Assert.Equal(HttpStatusCode.OK,response.StatusCode);return await response.Content.ReadAsStringAsync();
        }
        static string Status(string raw)=>JsonNode.Parse(raw)!["results"]![0]!["status"]!.GetValue<string>();
        async Task<HttpResponseMessage> Package(string submission,string record,string status)
        {
            var package=JsonSerializer.Serialize(new{schemaVersion=1,submissionId=submission,record=new{recordGid=record,paperGid="p",status},answers=new[]{new{questionGid="q",position=0,userAnswer="later draft"}}});
            using var content=new MultipartFormDataContent();content.Add(new StringContent(package,Encoding.UTF8,"application/json"),"file","attempt.json");return await owner.PostAsync("/v1/attempts/confirm",content);
        }
        async Task AssertHistory()
        {
            await using var db=new QBankDbContext(options.Options);
            var r=await db.Records.SingleAsync(x=>x.Gid=="r");var a=await db.RecordAnswers.SingleAsync(x=>x.RecordGid=="r");var i=await db.RecordItems.SingleAsync(x=>x.RecordGid=="r");
            Assert.Equal("done",r.Status);Assert.Equal(2000,r.SubmittedAt);Assert.Equal(1000,r.StartedAt);Assert.Equal(13,r.Score);Assert.Equal(20,r.FullScore);Assert.Equal("old-grader",r.GradingVersion);Assert.Equal(scenario is "legacy" or "legacyImport"?"":"submission",r.SubmissionId);Assert.Equal("",r.Scope);
            Assert.Equal("q",a.QuestionGid);Assert.Equal(0,a.Position);Assert.Equal(20,a.Full);Assert.Equal(13,a.Earned);Assert.Equal("original answer",a.UserAnswer);Assert.Equal("old-grader",a.GradingVersion);Assert.Equal("original human score",a.Comment);
            Assert.Equal(0,i.Position);Assert.Equal("q",i.QuestionGid);Assert.Equal("old-item",i.ContentFingerprint);Assert.False(await db.RecordItems.AnyAsync(x=>x.RecordGid=="r"&&x.SourceScopeKey.StartsWith("exclude:")));
            var frozen=await db.RecordQuestionSnapshots.SingleAsync(x=>x.RecordGid=="r");Assert.Equal("q",frozen.QuestionGid);Assert.Equal(0,frozen.Position);Assert.Equal(originalHash,Convert.ToHexString(SHA256.HashData(Encoding.UTF8.GetBytes(frozen.ContentJson))));
        }
        Assert.Equal(HttpStatusCode.NotFound,(await other.GetAsync("/v1/records/r")).StatusCode);
        switch(scenario)
        {
            case "record":
            case "restore":
                await Push(owner,"record","r",4,new{status="ongoing",submittedAt=0,startedAt=3000,score=0,fullScore=99,gradingVersion="new-grader"});break;
            case "answer":
                await Push(owner,"record_answer","q",3,new{recordGid="r",position=8,full=99,earned=0,userAnswer="overwrite",gradingVersion="new-grader",reviewStatus="pending"});break;
            case "item":
                await Push(owner,"record_item","r:q",2,new{recordGid="r",questionGid="q",position=8,contentFingerprint="new",sourceScopeKey="exclude:q"});break;
            case "import":
            case "legacyImport":
                using(var imported=await Package("different-ticket","r","ongoing")){Assert.Equal(HttpStatusCode.Conflict,imported.StatusCode);var error=JsonNode.Parse(await imported.Content.ReadAsStringAsync());Assert.Equal("ATTEMPT_HISTORY_LOCKED",error!["error"]!["code"]!.GetValue<string>());}break;
            case "full":
                Assert.Equal("conflict",Status(await Push(owner,"record_answer","q",3,new{recordGid="r",position=0,full=99,userAnswer="original answer"})));break;
            case "time":
                Assert.Equal("conflict",Status(await Push(owner,"record","r",4,new{status="done",submittedAt=9999})));break;
            case "scope":
                Assert.Equal("conflict",Status(await Push(owner,"record","r",4,new{status="done",scope="rewritten"})));break;
            case "score":
                var ack=await Push(owner,"record_answer","q",3,new{recordGid="r",position=0,full=20,userAnswer="original answer",earned=0,gradingVersion="new-grader"});Assert.Equal("merged",Status(ack));
                Assert.Equal(3,JsonNode.Parse(ack)!["results"]![0]!["rev"]!.GetValue<int>());break;
            case "identity":
                Assert.Contains(Status(await Push(owner,"record_answer","q",3,new{recordGid="r",questionGid="other",position=0,full=20,userAnswer="overwrite"})),new[]{"conflict","rejected"});break;
            case "legacy":
                await Push(owner,"record","r",4,new{status="ongoing",startedAt=3000,submittedAt=0,score=0});break;
            case "legitimate":
                Assert.Equal("applied",Status(await Push(owner,"record","draft",0,new{status="ongoing",paperGid="p",startedAt=3000,clientSessionId="draft-session"})));
                Assert.Equal("applied",Status(await Push(owner,"record","draft",1,new{status="done",startedAt=3000,submittedAt=4000,score=6,fullScore=20,clientSessionId="draft-session"})));
                var payload=new{recordGid="draft",questionGid="q",position=0,full=20,earned=6,userAnswer="first submitted"};
                var first=await Push(owner,"record_answer","q",0,payload,"old-replay-001");Assert.Equal("applied",Status(first));Assert.Equal(first,await Push(owner,"record_answer","q",0,payload,"old-replay-001"));
                using(var dup=await Package("submission","r","done"))Assert.Equal(HttpStatusCode.OK,dup.StatusCode);
                break;
        }
        await AssertHistory();
        if(scenario=="legitimate")
        {
            var manual=await owner.PostAsJsonAsync("/v1/grading/records/r/questions/q/confirm",new{score=14,comment="explicit new human score",baseRev=3});Assert.Equal(HttpStatusCode.OK,manual.StatusCode);
            await using var db=new QBankDbContext(options.Options);var a=await db.RecordAnswers.SingleAsync(x=>x.RecordGid=="r");Assert.Equal(14,a.Earned);Assert.Equal("human",a.GradingSource);Assert.Equal("original answer",a.UserAnswer);Assert.Equal(20,a.Full);Assert.Equal(0,a.Position);
        }
    }
}
