using System.IO.Compression;
using System.Net;
using System.Net.Http.Headers;
using System.Net.Http.Json;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Hosting;
using Microsoft.AspNetCore.TestHost;
using Microsoft.Data.Sqlite;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Logging;
using Npgsql;
using QBank.Server.Data;
using QBank.Server.Data.Entities;
using QBank.Server.Domain;
using QBank.Server.Endpoints.Support;
using QBank.Server.Endpoints.Sync;
using QBank.Server.Grading;
using QBank.Server.Http;
using SkiaSharp;
using Xunit;

namespace QBank.Server.ContractTests;

public sealed class PrivateAnswerMixedTransferTests
{
    private const string Route="/v1/private-mixed-record-transfers";
    private const string Source="mix-source",Target="mix-target",SourceCenter="mix-center-source",TargetCenter="mix-center-target";
    private const string ShaHeader="X-Private-Package-Sha256",CommitmentHeader="X-Private-Transfer-Commitment",TicketHeader="X-Private-Transfer-Preview";
    private static byte[] Image()
    {
        using var bitmap=new SKBitmap(32,32);bitmap.Erase(SKColors.Blue);
        using var data=bitmap.Encode(SKEncodedImageFormat.Png,100);return data.ToArray();
    }

    [Fact]
    public Task Mixed_signed_v4_two_sqlite_centers()=>SqliteCenters(false);
    [Fact]
    public Task Android_authoritative_mixed_signed_v4_two_sqlite_centers()=>SqliteCenters(true);
    private static async Task SqliteCenters(bool native)
    {
        await using var src=new SqliteConnection("Data Source=:memory:;Foreign Keys=True");
        await using var dst=new SqliteConnection("Data Source=:memory:;Foreign Keys=True");await src.OpenAsync();await dst.OpenAsync();
        await Scenario(o=>o.UseSqlite(src),o=>o.UseSqlite(dst),false,native);
    }

    [StudyPostgresFact]
    public Task Mixed_signed_v4_two_postgres_centers()=>PostgresCenters(false);
    [StudyPostgresFact]
    public Task Android_authoritative_mixed_signed_v4_two_postgres_centers()=>PostgresCenters(true);
    private static async Task PostgresCenters(bool native)
    {
        var cs=new NpgsqlConnectionStringBuilder(Environment.GetEnvironmentVariable("QBANK_STUDY_TEST_POSTGRES")){Pooling=false};
        Assert.True(cs.Host is "127.0.0.1" or "localhost");
        var s="mix_src_"+Guid.NewGuid().ToString("N");var t="mix_dst_"+Guid.NewGuid().ToString("N");
        await using var pg=new NpgsqlConnection(cs.ConnectionString);await pg.OpenAsync();
        async Task Exec(string sql){await using var cmd=new NpgsqlCommand(sql,pg);await cmd.ExecuteNonQueryAsync();}
        await Exec($"CREATE SCHEMA {s}");
        try
        {
            await Exec($"CREATE SCHEMA {t}");
            try{await Scenario(o=>o.UseNpgsql(new NpgsqlConnectionStringBuilder(cs.ConnectionString){SearchPath=s}.ConnectionString),
                o=>o.UseNpgsql(new NpgsqlConnectionStringBuilder(cs.ConnectionString){SearchPath=t}.ConnectionString),true,native);}
            finally{await Exec($"DROP SCHEMA {t} CASCADE");}
        }
        finally{await Exec($"DROP SCHEMA {s} CASCADE");}
    }

    private static async Task<(WebApplication App,string Token)> Center(Action<DbContextOptionsBuilder> config,bool pg,string owner,long now)
    {
        var builder=WebApplication.CreateBuilder();builder.WebHost.UseTestServer();builder.Logging.ClearProviders();
        builder.Services.AddDbContext<QBankDbContext>(config);
        var app=builder.Build();app.MapPrivateAnswerRecordTransferEndpoints();app.MapPrivateAnswerTransferEndpoints();
        app.MapPrivateAnswerPageEndpoints();app.MapSyncEndpoints();app.MapLearningTransfer();app.MapRecordEndpoints();app.MapGradingEndpoints();
        await app.StartAsync();
        using var scope=app.Services.CreateScope();var db=scope.ServiceProvider.GetRequiredService<QBankDbContext>();
        if(pg)await db.Database.ExecuteSqlRawAsync(db.Database.GenerateCreateScript());else await db.Database.EnsureCreatedAsync();
        DatabaseSetup.Initialize(db);if(!pg)db.EnsureExtraSchema();
        db.Accounts.Add(new(){Id=owner,Identifier=owner});
        db.Libraries.Add(new(){Gid="lib",AccountId=owner,Name="synthetic"});db.PaperSets.Add(new(){Gid="set",LibraryGid="lib",Title="synthetic"});
        db.Papers.Add(new(){Gid="paper",SetGid="set",Name="synthetic mixed",Published=true,AllowDownload=true,TotalScore=35,Rev=3,ContentRev=2,UpdatedAt=now-50_000});
        const string choices="""[{"key":"A","text":"first"},{"key":"B","text":"second"},{"key":"C","text":"third"}]""";
        db.Questions.AddRange(
            new Question{Gid="q1",PaperGid="paper",Type="subjective",Stem="synthetic writing",Position=0,Score=20,Rev=2,UpdatedAt=now-50_000},
            new Question{Gid="q2",PaperGid="paper",Type="single",Stem="synthetic single",Position=1,Score=5,Rev=2,OptionsJson=choices,Answer="A",UpdatedAt=now-50_000},
            new Question{Gid="q3",PaperGid="paper",Type="multi",Stem="synthetic multi",Position=2,Score=5,Rev=2,OptionsJson=choices,Answer="A,C",UpdatedAt=now-50_000},
            new Question{Gid="q4",PaperGid="paper",Type="truefalse",Stem="synthetic judge",Position=3,Score=5,Rev=2,Answer="T",OptionsJson="[]",UpdatedAt=now-50_000});
        await db.SaveChangesAsync();
        return(app,(await Accounts.IssueTokenAsync(db,owner,Api.Now())).AccessToken);
    }

    private static async Task Scenario(Action<DbContextOptionsBuilder> sc,Action<DbContextOptionsBuilder> tc,bool pg,bool native)
    {
        long now=Api.Now();var raw=Image();
        var source=await Center(sc,pg,Source,now);var target=await Center(tc,pg,Target,now);
        await using var src=source.App;await using var dst=target.App;
        using var s=src.GetTestClient();s.DefaultRequestHeaders.Authorization=new AuthenticationHeaderValue("Bearer",source.Token);
        using var t=dst.GetTestClient();t.DefaultRequestHeaders.Authorization=new AuthenticationHeaderValue("Bearer",target.Token);
        using var key=ECDsa.Create(ECCurve.NamedCurves.nistP256);
        const string c="Training:PrivateOriginalTransfer:";
        foreach(var app in new[]{src,dst})
        {
            app.Configuration["Training:EnablePrivateAnswerPages"]="true";app.Configuration["Training:EnablePrivateAnswerTransfers"]="true";
            app.Configuration["Training:EnablePrivateRecordTransfers"]="true";
        }
        src.Configuration[c+"CenterId"]=SourceCenter;src.Configuration[c+"SigningPrivateKeyPem"]=key.ExportPkcs8PrivateKeyPem();
        src.Configuration[c+"Outgoing:0:SourceAccountId"]=Source;src.Configuration[c+"Outgoing:0:TargetCenterId"]=TargetCenter;
        src.Configuration[c+"Outgoing:0:TargetAccountId"]=Target;
        dst.Configuration[c+"CenterId"]=TargetCenter;dst.Configuration[c+"Incoming:0:SourceCenterId"]=SourceCenter;
        dst.Configuration[c+"Incoming:0:SourceAccountId"]=Source;dst.Configuration[c+"Incoming:0:TargetAccountId"]=Target;
        dst.Configuration[c+"Incoming:0:SourcePublicKeyPem"]=key.ExportSubjectPublicKeyInfoPem();

        async Task<JsonElement> Push(HttpClient client,params object[] items)
        {
            using var response=await client.PostAsJsonAsync("/v1/sync/push",new{items});
            response.EnsureSuccessStatusCode();return (await response.Content.ReadFromJsonAsync<JsonElement>()).GetProperty("results");
        }
        async Task<HttpResponseMessage> Export(string route=Route,string owner=Target)=>await s.PostAsJsonAsync(route+"/export/record",
            new{targetCenterId=TargetCenter,targetAccountId=owner});
        async Task<HttpResponseMessage> Import(HttpClient client,string op,byte[] zip,PrivateRecordTransferPreview? pre=null,string route=Route)
        {
            using var req=new HttpRequestMessage(HttpMethod.Post,route+"/"+op);req.Content=new ByteArrayContent(zip);req.Content.Headers.ContentType=new("application/zip");
            if(pre is not null){req.Headers.Add(ShaHeader,pre.PackageSha256);req.Headers.Add(CommitmentHeader,pre.CommitmentFingerprint);req.Headers.Add(TicketHeader,pre.PreviewToken);}
            return await client.SendAsync(req);
        }
        async Task<PrivateRecordTransferPreview> Result(HttpResponseMessage response)
        {response.EnsureSuccessStatusCode();Assert.True(response.Headers.CacheControl?.NoStore);return (await response.Content.ReadFromJsonAsync<PrivateRecordTransferPreview>())!;}
        Assert.Equal(HttpStatusCode.ServiceUnavailable,(await Export()).StatusCode);
        src.Configuration["Training:EnablePrivateMixedRecordTransfers"]="true";
        dst.Configuration["Training:EnablePrivateMixedRecordTransfers"]="true";
        foreach(var route in new[]{Route,"/v1/private-record-transfers"})
        {
            var cap=await s.GetFromJsonAsync<JsonElement>(route+"/status");
            Assert.False(cap.GetProperty("supportsTimedOrdinary").GetBoolean());
            Assert.False(cap.GetProperty("supportsAndroidAuthoritativeSource").GetBoolean());
            Assert.Equal("SERVER_DEADLINE_EVIDENCE_UNAVAILABLE",cap.GetProperty("timedOrdinaryUnavailableReason").GetString());
        }
        var capabilities=await s.GetFromJsonAsync<JsonElement>("/v1/private-answer-pages/status");
        Assert.Contains("truefalse",capabilities.GetProperty("authoritativeSnapshotQuestionTypes").EnumerateArray().Select(x=>x.GetString()));
        string[] ids=["q1","q2","q3","q4"];
        const string nativeSession="android-private-12345678-1234-4abc-8def-123456789abc";
        const string nativeSettings="""{"timingEnabled":false,"durationMin":0,"sessionMode":"practice","order":"paper"}""";
        var nativeSelection=JsonSerializer.Serialize(new{privatePaper=true,questionGids=ids,privateSnapshotVersion=2});
        var created=native?await Push(s,new{entity="record",gid="record",op="upsert",baseRev=0,payload=new{
            paperGid="paper",paperName="synthetic mixed",name="synthetic native practice",mode="practice",scope="paper",status="ongoing",
            startedAt=now-20_000,fullScore=35,score=0,correctRate=0,clientSessionId=nativeSession,
            sessionMode="practice",sourceType="paper",sourceKey="private-paper",preset="paper_practice",
            settingsJson=nativeSettings,selectionJson=nativeSelection,contentFingerprint="paper:private-paper:"+string.Join(",",ids),
            marked=new[]{"q2"}
        }}):await Push(s,new{entity="record",gid="record",op="upsert",baseRev=0,payload=new{
            paperGid="paper",paperName="synthetic mixed",name="synthetic practice",mode="practice",scope="paper",status="ongoing",
            startedAt=now-20_000,fullScore=35,score=0,correctRate=0,session=new{
                schemaVersion=1,clientSessionId="mix-session",sessionMode="practice",sourceType="paper",sourceKey="private-paper",preset="paper_practice",
                settings=new{timingEnabled=false,durationMin=0,order="paper",feedback="after_confirm"},selection=new{questionGids=ids},
                settingsJson="""{"timingEnabled":false,"durationMin":0,"order":"paper","feedback":"after_confirm"}""",
                selectionJson=JsonSerializer.Serialize(new{questionGids=ids}),contentFingerprint="paper:private-paper:"+string.Join(",",ids),submissionId="mix-submission"}
        }});
        Assert.Equal("applied",created[0].GetProperty("status").GetString());
        List<Question> questions;
        using(var scope=src.Services.CreateScope())
            questions=await scope.ServiceProvider.GetRequiredService<QBankDbContext>().Questions.AsNoTracking().OrderBy(q=>q.Position).ToListAsync();
        object Item(Question q,int rev,string recordGid="record",bool authoritative=true)
        {
            using var options=JsonDocument.Parse(q.OptionsJson);
            var content=JsonSerializer.SerializeToElement(new{type=q.Type,stem=q.Stem,material=q.Material,options=options.RootElement.Clone(),
                answer=q.Answer,analysis=q.Analysis,subject=q.Subject,knowledge=q.Knowledge,score=q.Score,keywords=q.Keywords,optionLayout=q.OptionLayout,
                responseJson=(object?)null,gradingJson=(object?)null},JsonSerializerOptions.Web);
            var fingerprint=PrivateAnswerPages.Fingerprint(Encoding.UTF8.GetBytes(content.GetRawText()));
            if(!authoritative)return new{entity="record_item",gid=recordGid+":"+q.Gid,op="upsert",baseRev=0,payload=new{recordGid,questionGid=q.Gid,
                position=q.Position,sourcePaperGid="paper",sourcePaperNameSnapshot="synthetic mixed",sourceScopeKey="private-paper",
                contentFingerprint=fingerprint,questionSnapshot=content}};
            return new{entity="record_item",gid=recordGid+":"+q.Gid,op="upsert",baseRev=0,payload=new{recordGid,questionGid=q.Gid,
                position=q.Position,sourcePaperGid="paper",sourcePaperNameSnapshot="synthetic mixed",sourceScopeKey="private-paper",
                privateSnapshotVersion=2,sourceQuestionRev=rev,contentFingerprint=fingerprint,questionSnapshot=content}};
        }
        // Actual legacy ordinary timed mixed producer has no server authority clock.
        var timedCreated=await Push(s,new{entity="record",gid="timed-record",op="upsert",baseRev=0,payload=new{
            paperGid="paper",paperName="synthetic mixed",name="synthetic timed practice",mode="practice",scope="paper",status="ongoing",
            startedAt=now-20_000,fullScore=35,score=0,correctRate=0,session=new{
                schemaVersion=1,clientSessionId="mix-timed-session",sessionMode="practice",sourceType="paper",sourceKey="private-paper",preset="paper_practice",
                settingsJson="""{"timingEnabled":true,"durationMin":1,"order":"paper","feedback":"after_confirm"}""",
                selectionJson=JsonSerializer.Serialize(new{questionGids=ids}),contentFingerprint="paper:private-paper:"+string.Join(",",ids),submissionId="mix-timed-submission"}
        }});
        Assert.Equal("applied",timedCreated[0].GetProperty("status").GetString());
        foreach(var question in questions)
            {
                Assert.Equal("rejected",(await Push(s,Item(question,question.Rev,"timed-record")))[0].GetProperty("status").GetString());
                Assert.Equal("applied",(await Push(s,Item(question,question.Rev,"timed-record",false)))[0].GetProperty("status").GetString());
            }
        using(var timedImg=new ByteArrayContent(raw))
        {
            timedImg.Headers.ContentType=new("image/png");
            using var denied=await s.PutAsync("/v1/records/timed-record/questions/q1/private-pages/page-1?baseRev=0&order=1&expectedPages=1",timedImg);
            Assert.Equal(HttpStatusCode.Conflict,denied.StatusCode);
            Assert.Contains("PRIVATE_PAGES_TIMING_UNSUPPORTED",await denied.Content.ReadAsStringAsync());
        }
        using(var scope=src.Services.CreateScope())
        {
            var db=scope.ServiceProvider.GetRequiredService<QBankDbContext>();
            Assert.Empty(await db.PrivateAnswerPages.Where(p=>p.RecordGid=="timed-record").ToListAsync());
            Assert.Empty(await db.EssayAttempts.Where(p=>p.RecordGid=="timed-record").ToListAsync());
        }
        Assert.Equal("rejected",(await Push(s,Item(questions[1],99)))[0].GetProperty("status").GetString());
        foreach(var q in questions)
        {
            var result=(await Push(s,Item(q,q.Rev)))[0];
            Assert.Equal("applied",result.GetProperty("status").GetString());Assert.Equal(2,result.GetProperty("value").GetProperty("privateSnapshotVersion").GetInt32());
        }
        foreach(var q in questions)
        {
            using var image=new ByteArrayContent(raw);image.Headers.ContentType=new("image/png");
            using var receipt=await s.PutAsync($"/v1/records/record/questions/{q.Gid}/private-pages/page-1?baseRev=0&order=1&expectedPages=1",image);
            if(q.Type=="subjective")receipt.EnsureSuccessStatusCode();else Assert.Equal(HttpStatusCode.NotFound,receipt.StatusCode);
        }
        string[] answers=["","A","A","A"];
        var submit=new List<object>{new{entity="record",gid="record",op="upsert",baseRev=1,payload=new{status="done",submittedAt=Api.Now(),durationSec=20,score=0,fullScore=35,gradingStatus="pending_review"}}};
        for(int i=0;i<ids.Length;i++)submit.Add(new{entity="record_answer",gid=ids[i],op="upsert",baseRev=0,payload=new{recordGid="record",position=i,
            userAnswer=answers[i],answerStateJson=native?JsonSerializer.Serialize(new{version=1,clientVersion=1,questionId=i+1,
                kind=questions[i].Type=="subjective"?"text":questions[i].Type=="truefalse"?"judge":questions[i].Type,
                payload=answers[i],summary=answers[i],updatedAt=now}):
                JsonSerializer.Serialize(new{text=answers[i],blanks=Array.Empty<string>(),pairs=new Dictionary<string,string>(),order=Array.Empty<string>()}),
            full=questions[i].Score,earned=0,gradingSource="web_self",gradingVersion="web-local-v1"}});
        var submitted=await Push(s,submit.ToArray());
        Assert.All(submitted.EnumerateArray(),x=>Assert.Equal("applied",x.GetProperty("status").GetString()));
        // Existing client score flags are not sufficient. Only explicit real server run establishes proof.
        Assert.Equal(HttpStatusCode.Conflict,(await Export()).StatusCode);
        using(var grade=await s.PostAsync("/v1/grading/records/record/run",null))grade.EnsureSuccessStatusCode();
        using(var scope=src.Services.CreateScope())
        {
            var db=scope.ServiceProvider.GetRequiredService<QBankDbContext>();var a=await db.RecordAnswers.AsNoTracking().SingleAsync(x=>x.QuestionGid=="q3");
            Assert.Equal(0,a.Earned);
            using var confirm=await s.PostAsJsonAsync("/v1/grading/records/record/questions/q3/confirm",new{score=3,baseRev=a.Rev,comment="synthetic human adjustment"});
            confirm.EnsureSuccessStatusCode();
        }
        if(native)
        {
            Assert.Equal(HttpStatusCode.Conflict,(await Export()).StatusCode);
            src.Configuration[PrivateAnswerRecordTransfer.AndroidAuthoritativeGate]="true";
            var cap=await s.GetFromJsonAsync<JsonElement>(Route+"/status");
            Assert.True(cap.GetProperty("supportsAndroidAuthoritativeSource").GetBoolean());
            // A claimed native selection cannot upgrade a legacy/wrong historical revision.
            using(var scope=src.Services.CreateScope())
            {
                var db=scope.ServiceProvider.GetRequiredService<QBankDbContext>();
                await db.RecordQuestionSnapshots.Where(r=>r.RecordGid=="record"&&r.QuestionGid=="q4")
                    .ExecuteUpdateAsync(set=>set.SetProperty(r=>r.SourceQuestionRev,0));
                Assert.Equal(HttpStatusCode.Conflict,(await Export()).StatusCode);
                await db.RecordQuestionSnapshots.Where(r=>r.RecordGid=="record"&&r.QuestionGid=="q4")
                    .ExecuteUpdateAsync(set=>set.SetProperty(r=>r.SourceQuestionRev,2));
            }
        }
        // Pure v3 remains pure even if the mixed source has real grades.
        Assert.Equal(HttpStatusCode.Conflict,(await Export("/v1/private-record-transfers")).StatusCode);
        Assert.Equal(HttpStatusCode.Forbidden,(await Export(Route,"unmapped")).StatusCode);
        using var exported=await Export();exported.EnsureSuccessStatusCode();var zip=await exported.Content.ReadAsByteArrayAsync();
        if(native)
        {
            Assert.Equal(HttpStatusCode.Conflict,(await Import(t,"preview",zip)).StatusCode);
            dst.Configuration[PrivateAnswerRecordTransfer.AndroidAuthoritativeGate]="true";
        }
        Assert.Equal(HttpStatusCode.BadRequest,(await Import(t,"preview",zip,route:"/v1/private-record-transfers")).StatusCode);
        Assert.Equal(HttpStatusCode.BadRequest,(await Import(t,"preview",zip[..^1])).StatusCode);
        // A trusted source key cannot substitute for an independently admitted ordinary timing protocol.
        byte[] SignedTimedPackage(string settings)
        {
            using var archive=new ZipArchive(new MemoryStream(zip),ZipArchiveMode.Read);
            using var output=new MemoryStream();
            using(var next=new ZipArchive(output,ZipArchiveMode.Create,true))
                foreach(var entry in archive.Entries)
                {
                    using var input=entry.Open();using var buffer=new MemoryStream();input.CopyTo(buffer);var bytes=buffer.ToArray();
                    if(entry.FullName=="manifest.json")
                    {
                        var env=JsonSerializer.Deserialize<PrivateAnswerSignedEnvelope>(bytes,JsonSerializerOptions.Web)!;
                        var attestation=JsonSerializer.Deserialize<PrivateRecordTransferAttestation>(Convert.FromBase64String(env.PayloadBase64),JsonSerializerOptions.Web)!;
                        attestation.Bundle.Record.SettingsJson=settings;
                        var signed=JsonSerializer.SerializeToUtf8Bytes(attestation,JsonSerializerOptions.Web);
                        var signature=key.SignData(signed,HashAlgorithmName.SHA256,DSASignatureFormat.IeeeP1363FixedFieldConcatenation);
                        bytes=JsonSerializer.SerializeToUtf8Bytes(env with{PayloadBase64=Convert.ToBase64String(signed),SignatureBase64=Convert.ToBase64String(signature)},JsonSerializerOptions.Web);
                    }
                    using var dest=next.CreateEntry(entry.FullName,CompressionLevel.NoCompression).Open();dest.Write(bytes);
                }
            return output.ToArray();
        }
        const string timedSettings="""{"timingEnabled":true,"durationMin":1,"order":"paper","feedback":"after_confirm"}""";
        const string inconsistentSettings="""{"timingEnabled":false,"durationMin":1,"order":"paper","feedback":"after_confirm"}""";
        foreach(var settings in new[]{timedSettings,inconsistentSettings})
        {
            var rejected=SignedTimedPackage(settings);
            using var denied=await Import(t,"preview",rejected);
            Assert.Equal(HttpStatusCode.Conflict,denied.StatusCode);
            Assert.Contains("PRIVATE_RECORD_TRANSFER_CONFLICT",await denied.Content.ReadAsStringAsync());
        }
        using(var scope=dst.Services.CreateScope())
        {
            var db=scope.ServiceProvider.GetRequiredService<QBankDbContext>();
            Assert.Empty(await db.Records.ToListAsync());Assert.Empty(await db.RecordAnswers.ToListAsync());
            Assert.Empty(await db.PrivateAnswerPageSets.ToListAsync());Assert.Empty(await db.PrivateAnswerTransferReceipts.ToListAsync());
        }
        // Even an otherwise complete historic row cannot be signed as ordinary timed practice.
        using(var scope=src.Services.CreateScope())
        {
            var db=scope.ServiceProvider.GetRequiredService<QBankDbContext>();
            var historical=await db.Records.AsNoTracking().SingleAsync(r=>r.Gid=="record");
            await db.Records.Where(r=>r.Gid=="record").ExecuteUpdateAsync(set=>set.SetProperty(r=>r.SettingsJson,timedSettings));
            Assert.Equal(HttpStatusCode.Conflict,(await Export()).StatusCode);
            await db.Records.Where(r=>r.Gid=="record").ExecuteUpdateAsync(set=>set.SetProperty(r=>r.SettingsJson,historical.SettingsJson));
        }
        using(var scope=dst.Services.CreateScope())
        {
            var db=scope.ServiceProvider.GetRequiredService<QBankDbContext>();
            await db.Questions.Where(x=>x.Gid=="q4").ExecuteUpdateAsync(u=>u.SetProperty(q=>q.Rev,3));
        }
        Assert.Equal(HttpStatusCode.Conflict,(await Import(t,"preview",zip)).StatusCode);
        using(var scope=dst.Services.CreateScope())
        {
            var db=scope.ServiceProvider.GetRequiredService<QBankDbContext>();
            await db.Questions.Where(x=>x.Gid=="q4").ExecuteUpdateAsync(u=>u.SetProperty(q=>q.Rev,2));
        }
        var pre=await Result(await Import(t,"preview",zip));
        Assert.Equal(4,pre.QuestionCount);Assert.Equal(1,pre.PageCount);Assert.Equal(13,pre.Score);Assert.Equal(35,pre.FullScore);Assert.Equal(1,pre.PendingReviewCount);
        Assert.Equal(new[]{1,0,0,0},pre.Questions!.Select(x=>x.PageCount));Assert.Equal(new[]{"subjective","single","multi","truefalse"},pre.Questions!.Select(x=>x.QuestionType));
        Assert.Equal(HttpStatusCode.BadRequest,(await Import(t,"import",zip)).StatusCode);
        if(native)
        {
            dst.Configuration[PrivateAnswerRecordTransfer.AndroidAuthoritativeGate]="false";
            Assert.Equal(HttpStatusCode.Conflict,(await Import(t,"import",zip,pre)).StatusCode);
            dst.Configuration[PrivateAnswerRecordTransfer.AndroidAuthoritativeGate]="true";
        }
        var imported=await Result(await Import(t,"import",zip,pre));Assert.False(imported.AlreadyImported);
        Assert.True((await Result(await Import(t,"import",zip,pre))).AlreadyImported);
        using(var scope=dst.Services.CreateScope())
        {
            var db=scope.ServiceProvider.GetRequiredService<QBankDbContext>();var r=await db.Records.SingleAsync();
            Assert.Equal(13,r.Score);Assert.Equal(35,r.FullScore);Assert.Equal(2d/3,r.CorrectRate,8);
            if(native)
            {
                Assert.Equal("",r.SubmissionId);Assert.Equal(nativeSession,r.ClientSessionId);
                Assert.Equal(nativeSettings,r.SettingsJson);Assert.Equal(nativeSelection,r.SelectionJson);
                Assert.Equal("[\"q2\"]",r.MarkedJson);
            }
            var a=await db.RecordAnswers.OrderBy(x=>x.Position).ToListAsync();
            Assert.Equal(new[]{0d,5d,3d,5d},a.Select(x=>x.Earned));Assert.Equal("human",a[2].GradingSource);
            Assert.Equal(1,a[0].PendingReview);Assert.Equal(1,await db.PrivateAnswerPageSets.CountAsync());
            Assert.Equal(1,await db.PrivateAnswerTransferReceipts.CountAsync());Assert.Equal(4,await db.RecordItems.CountAsync());
            Assert.Equal(4,await db.RecordQuestionSnapshots.CountAsync());Assert.Empty(await db.GradingRevisions.ToListAsync());
            Assert.Empty(await db.ReviewEvents.ToListAsync());Assert.Empty(await db.AiGradingJobItems.ToListAsync());
            Assert.Equal(raw,(await db.PrivateAnswerPages.SingleAsync()).Original);
        }
        var overwrite=(await Push(t,new{entity="record_answer",gid="q2",op="upsert",baseRev=99,payload=new{recordGid="record",position=1,userAnswer="B",earned=0}}))[0];
        Assert.Equal("conflict",overwrite.GetProperty("status").GetString());
        Assert.Equal(HttpStatusCode.Conflict,(await t.GetAsync("/v1/learning-package")).StatusCode);
        // Tamper trusted source scores to show contradictory objective grade does not receive a new signature.
        using(var scope=src.Services.CreateScope())
        {
            var db=scope.ServiceProvider.GetRequiredService<QBankDbContext>();
            await db.RecordAnswers.Where(x=>x.QuestionGid=="q2").ExecuteUpdateAsync(u=>u.SetProperty(a=>a.Earned,0d));
        }
        Assert.Equal(HttpStatusCode.Conflict,(await Export()).StatusCode);
    }
}
