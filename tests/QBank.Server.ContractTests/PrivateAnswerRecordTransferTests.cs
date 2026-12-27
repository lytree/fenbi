using System.IO.Compression;
using System.Net;
using System.Net.Http.Headers;
using System.Net.Http.Json;
using System.Security.Cryptography;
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
using QBank.Server.Contracts;
using QBank.Server.Data.Entities;
using QBank.Server.Domain;
using QBank.Server.Endpoints.Support;
using QBank.Server.Endpoints.Sync;
using QBank.Server.Grading;
using QBank.Server.Http;
using SkiaSharp;
using Xunit;

namespace QBank.Server.ContractTests;

public sealed class PrivateAnswerRecordTransferTests
{
    private const string Route="/v1/private-record-transfers";
    private const string Source="record-source",Target="record-target",SourceCenter="source-center-v3",TargetCenter="target-center-v3";
    private const string ShaHeader="X-Private-Package-Sha256",CommitmentHeader="X-Private-Transfer-Commitment",TicketHeader="X-Private-Transfer-Preview";
    private static byte[] Img(SKColor color)
    {
        using var bitmap=new SKBitmap(32,32);bitmap.Erase(color);
        using var data=bitmap.Encode(SKEncodedImageFormat.Png,100);return data.ToArray();
    }

    [Fact]
    public Task Complete_signed_record_two_sqlite_centers()=>SqliteCenters(false);
    [Fact]
    public Task Android_authoritative_complete_signed_record_two_sqlite_centers()=>SqliteCenters(true);
    private static async Task SqliteCenters(bool native)
    {
        await using var s=new SqliteConnection("Data Source=:memory:;Foreign Keys=True");
        await using var t=new SqliteConnection("Data Source=:memory:;Foreign Keys=True");await s.OpenAsync();await t.OpenAsync();
        await Scenario(o=>o.UseSqlite(s),o=>o.UseSqlite(t),false,native);
    }
    [StudyPostgresFact]
    public Task Complete_signed_record_two_postgres_centers()=>PostgresCenters(false);
    [StudyPostgresFact]
    public Task Android_authoritative_complete_signed_record_two_postgres_centers()=>PostgresCenters(true);
    private static async Task PostgresCenters(bool native)
    {
        var cs=new NpgsqlConnectionStringBuilder(Environment.GetEnvironmentVariable("QBANK_STUDY_TEST_POSTGRES")){Pooling=false};
        Assert.True(cs.Host is "127.0.0.1" or "localhost");
        var s="recordv3_src_"+Guid.NewGuid().ToString("N");var t="recordv3_dst_"+Guid.NewGuid().ToString("N");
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

    private static async Task<(WebApplication App,string Token,string Outsider)> Center(Action<DbContextOptionsBuilder> configure,
        bool pg,string owner,bool source,long now,byte[][] images,bool native)
    {
        var builder=WebApplication.CreateBuilder();builder.WebHost.UseTestServer();builder.Logging.ClearProviders();
        builder.Services.AddDbContext<QBankDbContext>(configure);
        var app=builder.Build();app.MapPrivateAnswerRecordTransferEndpoints();app.MapPrivateAnswerTransferEndpoints();
        app.MapPrivateAnswerPageEndpoints();app.MapSyncEndpoints();app.MapLearningTransfer();app.MapRecordEndpoints();
        await app.StartAsync();
        using var scope=app.Services.CreateScope();var db=scope.ServiceProvider.GetRequiredService<QBankDbContext>();
        if(pg)await db.Database.ExecuteSqlRawAsync(db.Database.GenerateCreateScript());else await db.Database.EnsureCreatedAsync();
        DatabaseSetup.Initialize(db);if(!pg)db.EnsureExtraSchema();
        db.Accounts.AddRange(new Account{Id=owner,Identifier=owner},new Account{Id="outsider",Identifier="outsider"});
        db.Libraries.Add(new(){Gid="library",AccountId=owner,Name="synthetic"});db.PaperSets.Add(new(){Gid="set",LibraryGid="library",Title="synthetic"});
        db.Papers.Add(new(){Gid="paper",SetGid="set",Name="synthetic",Published=true,AllowDownload=true,TotalScore=40,Rev=3,ContentRev=2,UpdatedAt=now-50_000});
        var q1=new Question{Gid="q1",PaperGid="paper",Type="subjective",Stem="synthetic question one",Position=0,Score=20,Rev=2,UpdatedAt=now-50_000};
        var q2=new Question{Gid="q2",PaperGid="paper",Type="subjective",Stem="synthetic question two",Position=1,Score=20,Rev=2,UpdatedAt=now-50_000};
        db.Questions.AddRange(q1,q2);await db.SaveChangesAsync();
        var ownerToken=(await Accounts.IssueTokenAsync(db,owner,Api.Now())).AccessToken;
        var outsiderToken=(await Accounts.IssueTokenAsync(db,"outsider",Api.Now())).AccessToken;
        if(source)
        {
            app.Configuration["Training:EnablePrivateAnswerPages"]="true";
            using var c=app.GetTestClient();c.DefaultRequestHeaders.Authorization=new AuthenticationHeaderValue("Bearer",ownerToken);
            async Task<JsonElement> Push(params object[] items)
            {
                using var response=await c.PostAsJsonAsync("/v1/sync/push",new{items});
                response.EnsureSuccessStatusCode();return (await response.Content.ReadFromJsonAsync<JsonElement>()).GetProperty("results")[0];
            }
            object Record(string gid)=>native?new{entity="record",gid,op="upsert",baseRev=0,payload=new
            {
                paperGid="paper",paperName="synthetic",name="synthetic native practice",mode="practice",scope="paper",
                status="ongoing",startedAt=now-40_000,submittedAt=0,durationSec=0,score=0,fullScore=40,correctRate=0,
                clientSessionId=gid=="record"?"android-private-12345678-1234-4abc-8def-123456789abc":"android-private-12345678-1234-4abc-8def-123456789abd",
                sessionMode="practice",sourceType="paper",sourceKey="private-paper",preset="paper_practice",
                settingsJson="""{"timingEnabled":false,"durationMin":0,"sessionMode":"practice","order":"paper"}""",
                selectionJson="""{"privatePaper":true,"questionGids":["q1","q2"],"privateSnapshotVersion":2}""",
                contentFingerprint="paper:private-paper:q1,q2",lastPosition=0,lastSavedAt=now-40_000,marked=Array.Empty<string>()
            }}:new{entity="record",gid,op="upsert",baseRev=0,payload=new
            {
                paperGid="paper",paperName="synthetic",name="synthetic ordinary practice",mode="practice",scope="paper",
                status="ongoing",startedAt=now-40_000,submittedAt=0,durationSec=0,score=0,fullScore=40,correctRate=0,
                session=new{schemaVersion=1,clientSessionId=gid+"-session",sessionMode="practice",sourceType="paper",sourceKey="private-paper",preset="paper_practice",
                    settings=new{timingEnabled=false,durationMin=0,order="paper",feedback="after_confirm"},
                    selection=new{questionGids=new[]{"q1","q2"}},settingsJson="""{"timingEnabled":false,"durationMin":0,"order":"paper","feedback":"after_confirm"}""",
                    selectionJson="""{"questionGids":["q1","q2"]}""",contentFingerprint="paper:private-paper:q1,q2",lastPosition=0,lastSavedAt=now-40_000,submissionId=gid+"-submission"}
            }};
            object Item(string gid,Question q,bool authoritative,int sourceRev,string? alteredStem=null)
            {
                var posted=JsonSerializer.SerializeToElement(new{type=q.Type,stem=alteredStem??q.Stem,material=q.Material,
                    options=Array.Empty<object>(),answer=q.Answer,analysis=q.Analysis,subject=q.Subject,knowledge=q.Knowledge,
                    score=q.Score,keywords=q.Keywords,optionLayout=q.OptionLayout,responseJson=(object?)null,gradingJson=(object?)null},JsonSerializerOptions.Web);
                var raw=PrivateAnswerPages.Fingerprint(System.Text.Encoding.UTF8.GetBytes(posted.GetRawText()));
                var payload=new Dictionary<string,object?>{["recordGid"]=gid,["questionGid"]=q.Gid,["position"]=q.Position,
                    ["sourcePaperGid"]="paper",["sourcePaperNameSnapshot"]="synthetic",["sourceScopeKey"]="private-paper",
                    ["contentFingerprint"]=raw,["questionSnapshot"]=posted};
                if(authoritative){payload["privateSnapshotVersion"]=2;payload["sourceQuestionRev"]=sourceRev;}
                return new{entity="record_item",gid=gid+":"+q.Gid,op="upsert",baseRev=0,payload};
            }
            Assert.Equal("applied",(await Push(Record("record"))).GetProperty("status").GetString());
            Assert.Equal("rejected",(await Push(Item("record",q1,true,99))).GetProperty("status").GetString());
            Assert.Equal("rejected",(await Push(Item("record",q1,true,q1.Rev,"altered stem"))).GetProperty("status").GetString());
            for(int i=0;i<2;i++)
            {
                var q=i==0?q1:q2;
                var applied=await Push(Item("record",q,true,q.Rev));
                Assert.Equal("applied",applied.GetProperty("status").GetString());
                var result=applied.GetProperty("value");
                Assert.Equal(2,result.GetProperty("privateSnapshotVersion").GetInt32());
                Assert.Equal(q.Rev,result.GetProperty("sourceQuestionRev").GetInt32());
                Assert.Equal(LessonScripts.QuestionFingerprint(q),result.GetProperty("contentFingerprint").GetString());
                var merged=await Push(Item("record",q,true,q.Rev));
                Assert.Equal("merged",merged.GetProperty("status").GetString());
                // Old raw snapshot branch must not replace the canonical commitment even before first page.
                Assert.Equal("conflict",(await Push(Item("record",q,false,q.Rev))).GetProperty("status").GetString());
                using var upload=new ByteArrayContent(images[i]);upload.Headers.ContentType=new("image/png");
                using var receipt=await c.PutAsync($"/v1/records/record/questions/{q.Gid}/private-pages/page-1?baseRev=0&order=1&expectedPages=1",upload);
                receipt.EnsureSuccessStatusCode();
            }
            var details=await c.GetFromJsonAsync<JsonElement>("/v1/records/record");
            Assert.Equal(2,details.GetProperty("items").GetArrayLength());
            Assert.All(details.GetProperty("items").EnumerateArray(),i=>Assert.Equal(2,i.GetProperty("privateSnapshotVersion").GetInt32()));
            var submittedAt=Api.Now();
            string State(string value,int id)=>native?JsonSerializer.Serialize(new{version=1,clientVersion=1,questionId=id,
                kind="text",payload=value,summary=value,updatedAt=now}):
                JsonSerializer.Serialize(new{text=value,blanks=Array.Empty<string>(),pairs=new Dictionary<string,string>(),order=Array.Empty<string>()});
            Assert.Equal("applied",(await Push(
                new{entity="record",gid="record",op="upsert",baseRev=1,payload=new{status="done",submittedAt,durationSec=39,score=0,fullScore=40,gradingStatus="pending_review"}},
                new{entity="record_answer",gid="q1",op="upsert",baseRev=0,payload=new{recordGid="record",position=0,userAnswer="synthetic mixed answer",answerStateJson=State("synthetic mixed answer",1),earned=0,full=20}},
                new{entity="record_answer",gid="q2",op="upsert",baseRev=0,payload=new{recordGid="record",position=1,userAnswer="",answerStateJson=State("",2),earned=0,full=20}})).GetProperty("status").GetString());
            using(var gradingScope=app.Services.CreateScope())
            {
                var gradeDb=gradingScope.ServiceProvider.GetRequiredService<QBankDbContext>();
                var a=await gradeDb.RecordAnswers.SingleAsync(x=>x.RecordGid=="record"&&x.QuestionGid=="q1");
                var (graded,err)=await GradingService.ConfirmManualAsync(gradeDb,owner,"record","q1",12,"manual synthetic",null,a.Rev,owner,Api.Now());
                Assert.Null(err);Assert.Equal(12,graded!.Earned);
                Assert.Equal(SessionContract.GradingStatusPendingReview,(await gradeDb.Records.SingleAsync(x=>x.Gid=="record")).GradingStatus);
            }
            // Explicit legacy evidence stays Rev0 and cannot be upgraded by a later version2 request.
            Assert.Equal("applied",(await Push(Record("legacy-record"))).GetProperty("status").GetString());
            Assert.Equal("applied",(await Push(Item("legacy-record",q1,false,q1.Rev))).GetProperty("status").GetString());
            Assert.Equal("rejected",(await Push(Item("legacy-record",q1,true,q1.Rev))).GetProperty("status").GetString());
            Assert.Equal("applied",(await Push(Item("legacy-record",q2,false,q2.Rev))).GetProperty("status").GetString());
            for(int i=0;i<2;i++)
            {
                using var upload=new ByteArrayContent(images[i]);upload.Headers.ContentType=new("image/png");
                using var received=await c.PutAsync($"/v1/records/legacy-record/questions/q{i+1}/private-pages/page-1?baseRev=0&order=1&expectedPages=1",upload);
                received.EnsureSuccessStatusCode();
            }
            Assert.Equal("applied",(await Push(
                new{entity="record",gid="legacy-record",op="upsert",baseRev=1,payload=new{status="done",submittedAt=Api.Now(),durationSec=39,score=0,fullScore=40,gradingStatus="pending_review"}},
                new{entity="record_answer",gid="q1",op="upsert",baseRev=0,payload=new{recordGid="legacy-record",position=0,userAnswer="",earned=0,full=20}},
                new{entity="record_answer",gid="q2",op="upsert",baseRev=0,payload=new{recordGid="legacy-record",position=1,userAnswer="",earned=0,full=20}})).GetProperty("status").GetString());
            using(var legacyScope=app.Services.CreateScope())
            {
                var legacyDb=legacyScope.ServiceProvider.GetRequiredService<QBankDbContext>();
                var legacy=await legacyDb.RecordQuestionSnapshots.AsNoTracking().SingleAsync(x=>x.RecordGid=="legacy-record"&&x.QuestionGid=="q1");
                Assert.Equal(0,legacy.SourceQuestionRev);
                using var content=JsonDocument.Parse(legacy.ContentJson);
                Assert.Equal("",content.RootElement.GetProperty("paperGid").GetString());
            }
        }
        return(app,ownerToken,outsiderToken);
    }

    private static async Task Scenario(Action<DbContextOptionsBuilder> sc,Action<DbContextOptionsBuilder> tc,bool pg,bool native)
    {
        var now=Api.Now();var images=new[]{Img(SKColors.Blue),Img(SKColors.Red)};
        var source=await Center(sc,pg,Source,true,now,images,native);var target=await Center(tc,pg,Target,false,now,images,native);
        await using var src=source.App;await using var dst=target.App;
        HttpClient Client(WebApplication app,string token)
        {var c=app.GetTestClient();c.DefaultRequestHeaders.Authorization=new AuthenticationHeaderValue("Bearer",token);return c;}
        using var s=Client(src,source.Token);using var t=Client(dst,target.Token);using var outsider=Client(dst,target.Outsider);
        using var key=ECDsa.Create(ECCurve.NamedCurves.nistP256);
        using var wrong=ECDsa.Create(ECCurve.NamedCurves.nistP256);
        const string config="Training:PrivateOriginalTransfer:";
        async Task<HttpResponseMessage> Export(string owner=Target,string gid="record")=>await s.PostAsJsonAsync(Route+"/export/"+gid,new{targetCenterId=TargetCenter,targetAccountId=owner});
        async Task<HttpResponseMessage> Send(HttpClient c,string op,byte[] bytes,PrivateRecordTransferPreview? p=null)
        {
            using var req=new HttpRequestMessage(HttpMethod.Post,Route+"/"+op);req.Content=new ByteArrayContent(bytes);
            req.Content.Headers.ContentType=new("application/zip");
            if(p is not null)
            {req.Headers.Add(ShaHeader,p.PackageSha256);req.Headers.Add(CommitmentHeader,p.CommitmentFingerprint);req.Headers.Add(TicketHeader,p.PreviewToken);}
            return await c.SendAsync(req);
        }
        async Task<PrivateRecordTransferPreview> Result(HttpResponseMessage response)
        {
            response.EnsureSuccessStatusCode();Assert.True(response.Headers.CacheControl?.NoStore);
            return (await response.Content.ReadFromJsonAsync<PrivateRecordTransferPreview>())!;
        }
        Assert.Equal(HttpStatusCode.ServiceUnavailable,(await Export()).StatusCode);
        foreach(var app in new[]{src,dst})
        {
            app.Configuration["Training:EnablePrivateAnswerPages"]="true";app.Configuration["Training:EnablePrivateAnswerTransfers"]="true";
            app.Configuration["Training:EnablePrivateRecordTransfers"]="true";
        }
        src.Configuration[config+"CenterId"]=SourceCenter;src.Configuration[config+"SigningPrivateKeyPem"]=key.ExportPkcs8PrivateKeyPem();
        src.Configuration[config+"Outgoing:0:SourceAccountId"]=Source;src.Configuration[config+"Outgoing:0:TargetCenterId"]=TargetCenter;
        src.Configuration[config+"Outgoing:0:TargetAccountId"]=Target;
        dst.Configuration[config+"CenterId"]=TargetCenter;dst.Configuration[config+"Incoming:0:SourceCenterId"]=SourceCenter;
        dst.Configuration[config+"Incoming:0:SourceAccountId"]=Source;dst.Configuration[config+"Incoming:0:TargetAccountId"]=Target;
        dst.Configuration[config+"Incoming:0:SourcePublicKeyPem"]=key.ExportSubjectPublicKeyInfoPem();
        Assert.Equal(HttpStatusCode.Forbidden,(await Export("other-target")).StatusCode);
        Assert.Equal(HttpStatusCode.Conflict,(await Export(Target,"legacy-record")).StatusCode);
        if(native)
        {
            var cap=await s.GetFromJsonAsync<JsonElement>(Route+"/status");
            Assert.False(cap.GetProperty("supportsAndroidAuthoritativeSource").GetBoolean());
            Assert.Equal(HttpStatusCode.Conflict,(await Export()).StatusCode);
            src.Configuration[PrivateAnswerRecordTransfer.AndroidAuthoritativeGate]="true";
            cap=await s.GetFromJsonAsync<JsonElement>(Route+"/status");
            Assert.True(cap.GetProperty("supportsAndroidAuthoritativeSource").GetBoolean());
            Assert.Equal(HttpStatusCode.Conflict,(await Export(Target,"legacy-record")).StatusCode);
        }
        using var export=await Export();export.EnsureSuccessStatusCode();Assert.True(export.Headers.CacheControl?.NoStore);
        var zip=await export.Content.ReadAsByteArrayAsync();Assert.Equal(PrivateAnswerPages.Fingerprint(zip),export.Headers.GetValues(ShaHeader).Single());
        if(native)
        {
            Assert.Equal(HttpStatusCode.Conflict,(await Send(t,"preview",zip)).StatusCode);
            dst.Configuration[PrivateAnswerRecordTransfer.AndroidAuthoritativeGate]="true";
        }
        Assert.Equal(HttpStatusCode.Forbidden,(await Send(outsider,"preview",zip)).StatusCode);
        dst.Configuration[config+"Incoming:0:SourcePublicKeyPem"]=wrong.ExportSubjectPublicKeyInfoPem();
        Assert.Equal(HttpStatusCode.Forbidden,(await Send(t,"preview",zip)).StatusCode);
        dst.Configuration[config+"Incoming:0:SourcePublicKeyPem"]=key.ExportSubjectPublicKeyInfoPem();
        dst.Configuration[config+"CenterId"]="wrong-center";
        Assert.Equal(HttpStatusCode.Forbidden,(await Send(t,"preview",zip)).StatusCode);
        dst.Configuration[config+"CenterId"]=TargetCenter;
        Assert.Equal(HttpStatusCode.BadRequest,(await Send(t,"preview",zip[..^1])).StatusCode);
        using(var scope=dst.Services.CreateScope())
        {
            var db=scope.ServiceProvider.GetRequiredService<QBankDbContext>();
            await db.Papers.Where(x=>x.Gid=="paper").ExecuteUpdateAsync(x=>x.SetProperty(a=>a.DeletedAt,now));
        }
        Assert.Equal(HttpStatusCode.Conflict,(await Send(t,"preview",zip)).StatusCode);
        using(var scope=dst.Services.CreateScope())
        {
            var db=scope.ServiceProvider.GetRequiredService<QBankDbContext>();
            await db.Papers.IgnoreQueryFilters().Where(x=>x.Gid=="paper").ExecuteUpdateAsync(x=>x.SetProperty(a=>a.DeletedAt,0L));
            await db.Questions.Where(x=>x.Gid=="q2").ExecuteUpdateAsync(x=>x.SetProperty(a=>a.Rev,3));
        }
        Assert.Equal(HttpStatusCode.Conflict,(await Send(t,"preview",zip)).StatusCode);
        using(var scope=dst.Services.CreateScope())
        {
            var db=scope.ServiceProvider.GetRequiredService<QBankDbContext>();
            await db.Questions.Where(x=>x.Gid=="q2").ExecuteUpdateAsync(x=>x.SetProperty(a=>a.Rev,2));
            db.RecordTombstones.Add(new(){AccountId=Target,RecordGid="record",DeletedAt=now});await db.SaveChangesAsync();
        }
        Assert.Equal(HttpStatusCode.Conflict,(await Send(t,"preview",zip)).StatusCode);
        using(var scope=dst.Services.CreateScope())
        {
            var db=scope.ServiceProvider.GetRequiredService<QBankDbContext>();
            await db.RecordTombstones.Where(x=>x.RecordGid=="record").ExecuteDeleteAsync();
        }
        var preview=await Result(await Send(t,"preview",zip));
        Assert.False(preview.AlreadyImported);Assert.Equal(2,preview.QuestionCount);Assert.Equal(2,preview.PageCount);
        Assert.Equal(12,preview.Score);Assert.Equal(40,preview.FullScore);Assert.Equal(1,preview.PendingReviewCount);
        Assert.Equal(Source,preview.SourceAccountId);Assert.Equal(Target,preview.TargetAccountId);
        Assert.Equal(new[]{"q1","q2"},preview.Pages.Select(p=>p.QuestionGid));
        using(var scope=dst.Services.CreateScope())
        {
            var db=scope.ServiceProvider.GetRequiredService<QBankDbContext>();
            Assert.Empty(await db.Records.ToListAsync());Assert.Empty(await db.PrivateAnswerPages.ToListAsync());
        }
        Assert.Equal(HttpStatusCode.BadRequest,(await Send(t,"import",zip)).StatusCode);
        if(native)
        {
            dst.Configuration[PrivateAnswerRecordTransfer.AndroidAuthoritativeGate]="false";
            Assert.Equal(HttpStatusCode.Conflict,(await Send(t,"import",zip,preview)).StatusCode);
            dst.Configuration[PrivateAnswerRecordTransfer.AndroidAuthoritativeGate]="true";
        }
        Assert.Equal(HttpStatusCode.Conflict,(await Send(t,"import",zip,preview with {CommitmentFingerprint=new string('0',64)})).StatusCode);
        // Target dependency changes after preview must be checked again at commit.
        using(var scope=dst.Services.CreateScope())
        {
            var db=scope.ServiceProvider.GetRequiredService<QBankDbContext>();
            await db.Questions.Where(x=>x.Gid=="q2").ExecuteUpdateAsync(x=>x.SetProperty(q=>q.Score,21d));
        }
        Assert.Equal(HttpStatusCode.Conflict,(await Send(t,"import",zip,preview)).StatusCode);
        using(var scope=dst.Services.CreateScope())
        {
            var db=scope.ServiceProvider.GetRequiredService<QBankDbContext>();
            Assert.Empty(await db.Records.ToListAsync());Assert.Empty(await db.PrivateAnswerPages.ToListAsync());
            await db.Questions.Where(x=>x.Gid=="q2").ExecuteUpdateAsync(x=>x.SetProperty(q=>q.Score,20d));
        }
        var imported=await Result(await Send(t,"import",zip,preview));
        Assert.False(imported.AlreadyImported);
        Assert.True((await Result(await Send(t,"import",zip,preview))).AlreadyImported);
        Assert.Equal(images[0],await t.GetByteArrayAsync("/v1/records/record/questions/q1/private-pages/page-1"));
        Assert.Equal(images[1],await t.GetByteArrayAsync("/v1/records/record/questions/q2/private-pages/page-1"));
        using(var scope=dst.Services.CreateScope())
        {
            var db=scope.ServiceProvider.GetRequiredService<QBankDbContext>();
            var record=await db.Records.SingleAsync();Assert.Equal(Target,record.AccountId);Assert.Equal(12,record.Score);Assert.Equal(40,record.FullScore);
            if(native)
            {
                Assert.Equal("",record.SubmissionId);
                Assert.Equal("android-private-12345678-1234-4abc-8def-123456789abc",record.ClientSessionId);
                Assert.Equal("""{"timingEnabled":false,"durationMin":0,"sessionMode":"practice","order":"paper"}""",record.SettingsJson);
                Assert.Equal("""{"privatePaper":true,"questionGids":["q1","q2"],"privateSnapshotVersion":2}""",record.SelectionJson);
            }
            var answers=await db.RecordAnswers.OrderBy(x=>x.Position).ToListAsync();Assert.Equal(2,answers.Count);
            Assert.Equal("human",answers[0].GradingSource);Assert.Equal(12,answers[0].Earned);
            Assert.Equal(1,answers[1].PendingReview);Assert.Equal(0,answers[1].Earned);
            Assert.Equal(2,await db.RecordItems.CountAsync());Assert.Equal(2,await db.RecordQuestionSnapshots.CountAsync());
            Assert.Equal(2,await db.PrivateAnswerTransferReceipts.CountAsync());Assert.Empty(await db.GradingRevisions.ToListAsync());
            Assert.Empty(await db.ReviewEvents.ToListAsync());Assert.Empty(await db.AiGradingJobItems.ToListAsync());Assert.Empty(await db.MediaFiles.ToListAsync());
            Assert.Equal(5,await db.Changes.CountAsync());
        }
        // Old client cannot append a third question/answer/draft or replay pre-import deletion.
        var push=await t.PostAsJsonAsync("/v1/sync/push",new{items=new object[]{
            new{entity="record_item",gid="record:extra",op="upsert",baseRev=0,payload=new{recordGid="record",questionGid="extra",position=2}},
            new{entity="record_answer",gid="extra",op="upsert",baseRev=0,payload=new{recordGid="record",position=2,userAnswer="extra"}},
            new{entity="draft_answer",gid="record:q1",op="upsert",baseRev=0,payload=new{recordGid="record",questionGid="q1"}},
            new{entity="record_tombstone",gid="record",op="upsert",baseRev=0,payload=new{recordGid="record",deletedAt=now-10_000}}
        }});
        push.EnsureSuccessStatusCode();var pushed=await push.Content.ReadAsStringAsync();
        Assert.Contains("PRIVATE_TRANSFER_RECORD_LOCKED",pushed);Assert.Contains("PRIVATE_TRANSFER_HISTORY_LOCKED",pushed);
        Assert.Equal(HttpStatusCode.Conflict,(await t.GetAsync("/v1/learning-package")).StatusCode);
        // A legitimate subsequent human revision must be preserved; the old package no longer matches.
        using(var scope=dst.Services.CreateScope())
        {
            var db=scope.ServiceProvider.GetRequiredService<QBankDbContext>();
            var a=await db.RecordAnswers.SingleAsync(x=>x.QuestionGid=="q1");
            var(graded,err)=await GradingService.ConfirmManualAsync(db,Target,"record","q1",15,"target correction",null,a.Rev,Target,Api.Now());
            Assert.Null(err);Assert.Equal(15,graded!.Earned);
        }
        Assert.Equal(HttpStatusCode.Conflict,(await Send(t,"import",zip,preview)).StatusCode);
        using(var scope=dst.Services.CreateScope())
        {
            var db=scope.ServiceProvider.GetRequiredService<QBankDbContext>();Assert.Equal(15,(await db.Records.SingleAsync()).Score);
        }
        if(native)return; // The following compatibility cases intentionally mutate only the known Web producer shape.
        // The real Web uses web:<canonical UUID> and {uids,gids}. No arbitrary colon namespace, non-UUID,
        // repeated marker, unrelated question or mismatched lengths can pass this known-format exception.
        using(var scope=src.Services.CreateScope())
        {
            var db=scope.ServiceProvider.GetRequiredService<QBankDbContext>();
            await db.Records.Where(x=>x.Gid=="record").ExecuteUpdateAsync(x=>x.SetProperty(r=>r.ClientSessionId,"other:abc"));
        }
        Assert.Equal(HttpStatusCode.Conflict,(await Export()).StatusCode);
        using(var scope=src.Services.CreateScope())
        {
            var db=scope.ServiceProvider.GetRequiredService<QBankDbContext>();
            await db.Records.Where(x=>x.Gid=="record").ExecuteUpdateAsync(x=>x.SetProperty(r=>r.ClientSessionId,"web:not-guid"));
        }
        Assert.Equal(HttpStatusCode.Conflict,(await Export()).StatusCode);
        using(var scope=src.Services.CreateScope())
        {
            var db=scope.ServiceProvider.GetRequiredService<QBankDbContext>();
            await db.Records.Where(x=>x.Gid=="record").ExecuteUpdateAsync(x=>x.SetProperty(r=>r.ClientSessionId,"record-session")
                .SetProperty(r=>r.MarkedJson,"""{"uids":["same","same"],"gids":["q1","q2"]}"""));
        }
        Assert.Equal(HttpStatusCode.Conflict,(await Export()).StatusCode);
        using(var scope=src.Services.CreateScope())
        {
            var db=scope.ServiceProvider.GetRequiredService<QBankDbContext>();
            await db.Records.Where(x=>x.Gid=="record").ExecuteUpdateAsync(x=>x.SetProperty(r=>r.MarkedJson,"""{"uids":["uid1"],"gids":["unknown"]}"""));
        }
        Assert.Equal(HttpStatusCode.Conflict,(await Export()).StatusCode);
        using(var scope=src.Services.CreateScope())
        {
            var db=scope.ServiceProvider.GetRequiredService<QBankDbContext>();
            await db.Records.Where(x=>x.Gid=="record").ExecuteUpdateAsync(x=>x.SetProperty(r=>r.MarkedJson,"""{"uids":[],"gids":["q1"]}"""));
        }
        Assert.Equal(HttpStatusCode.Conflict,(await Export()).StatusCode);
        using(var scope=src.Services.CreateScope())
        {
            var db=scope.ServiceProvider.GetRequiredService<QBankDbContext>();
            await db.Records.Where(x=>x.Gid=="record").ExecuteUpdateAsync(x=>x.SetProperty(r=>r.MarkedJson,"""{"uids":["uid1"],"gids":["q1"]}""")
                .SetProperty(r=>r.ClientSessionId,"web:00000000-0000-4000-8000-000000000001")
                .SetProperty(r=>r.SubmissionId,"web:00000000-0000-4000-8000-000000000001"));
        }
        using(var realWebShape=await Export())realWebShape.EnsureSuccessStatusCode();
        using(var scope=src.Services.CreateScope())
        {
            var db=scope.ServiceProvider.GetRequiredService<QBankDbContext>();
            await db.Records.Where(x=>x.Gid=="record").ExecuteUpdateAsync(x=>x.SetProperty(r=>r.MarkedJson,"")
                .SetProperty(r=>r.ClientSessionId,"record-session").SetProperty(r=>r.SubmissionId,"record-submission"));
        }
        // Server refuses contradictory signed-shape candidates before issuing a signature.
        using(var scope=src.Services.CreateScope())
        {
            var db=scope.ServiceProvider.GetRequiredService<QBankDbContext>();
            await db.RecordItems.Where(x=>x.RecordGid=="record"&&x.QuestionGid=="q1")
                .ExecuteUpdateAsync(x=>x.SetProperty(i=>i.ContentFingerprint,new string('0',64)));
        }
        Assert.Equal(HttpStatusCode.Conflict,(await Export()).StatusCode);
        using(var scope=src.Services.CreateScope())
        {
            var db=scope.ServiceProvider.GetRequiredService<QBankDbContext>();
            var snapshot=await db.RecordQuestionSnapshots.AsNoTracking().SingleAsync(x=>x.RecordGid=="record"&&x.QuestionGid=="q1");
            await db.RecordItems.Where(x=>x.RecordGid=="record"&&x.QuestionGid=="q1")
                .ExecuteUpdateAsync(x=>x.SetProperty(i=>i.ContentFingerprint,snapshot.ContentFingerprint));
            await db.Records.Where(x=>x.Gid=="record").ExecuteUpdateAsync(x=>x.SetProperty(r=>r.Scope,"scope"));
        }
        Assert.Equal(HttpStatusCode.Conflict,(await Export()).StatusCode);
        using(var scope=src.Services.CreateScope())
        {
            var db=scope.ServiceProvider.GetRequiredService<QBankDbContext>();
            await db.Records.Where(x=>x.Gid=="record").ExecuteUpdateAsync(x=>x.SetProperty(r=>r.Scope,"paper")
                .SetProperty(r=>r.SelectionJson,"""{"questionGids":["q2","q1"]}"""));
        }
        Assert.Equal(HttpStatusCode.Conflict,(await Export()).StatusCode);
        using(var scope=src.Services.CreateScope())
        {
            var db=scope.ServiceProvider.GetRequiredService<QBankDbContext>();
            await db.Records.Where(x=>x.Gid=="record").ExecuteUpdateAsync(x=>x.SetProperty(r=>r.SelectionJson,"""{"questionGids":["q1","q2"]}""")
                .SetProperty(r=>r.Name,"http://synthetic.invalid/media"));
        }
        Assert.Equal(HttpStatusCode.Conflict,(await Export()).StatusCode);
        using(var scope=src.Services.CreateScope())
        {
            var db=scope.ServiceProvider.GetRequiredService<QBankDbContext>();
            await db.Records.Where(x=>x.Gid=="record").ExecuteUpdateAsync(x=>x.SetProperty(r=>r.Name,""));
            await db.PrivateAnswerPageSets.Where(x=>x.RecordGid=="record"&&x.QuestionGid=="q2")
                .ExecuteUpdateAsync(x=>x.SetProperty(r=>r.ExpectedPages,2));
        }
        Assert.Equal(HttpStatusCode.Conflict,(await Export()).StatusCode);
        using(var scope=src.Services.CreateScope())
        {
            var db=scope.ServiceProvider.GetRequiredService<QBankDbContext>();
            await db.PrivateAnswerPageSets.Where(x=>x.RecordGid=="record"&&x.QuestionGid=="q2")
                .ExecuteUpdateAsync(x=>x.SetProperty(r=>r.ExpectedPages,1));
            db.EssayAttempts.Add(new(){AccountId=Source,RecordGid="record",ClientStartId="synthetic-managed",PaperGid="paper"});await db.SaveChangesAsync();
        }
        Assert.Equal(HttpStatusCode.Conflict,(await Export()).StatusCode);
        using(var scope=src.Services.CreateScope())
        {
            var db=scope.ServiceProvider.GetRequiredService<QBankDbContext>();
            await db.EssayAttempts.Where(x=>x.RecordGid=="record").ExecuteDeleteAsync();
        }
        // The source itself refuses a package without actual current human evidence, rather than signing a score flag.
        using(var scope=src.Services.CreateScope())
        {
            var db=scope.ServiceProvider.GetRequiredService<QBankDbContext>();
            await db.GradingRevisions.Where(x=>x.RecordGid=="record"&&x.QuestionGid=="q1").ExecuteUpdateAsync(x=>x.SetProperty(a=>a.Reason,"not-confirmed"));
        }
        Assert.Equal(HttpStatusCode.Conflict,(await Export()).StatusCode);
    }
}
