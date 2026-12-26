using System.Net;
using System.IO.Compression;
using System.Net.Http.Headers;
using System.Net.Http.Json;
using System.Text.Json;
using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Hosting;
using Microsoft.AspNetCore.TestHost;
using Microsoft.Data.Sqlite;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Logging;
using QBank.Server.Data;
using QBank.Server.Data.Entities;
using QBank.Server.Domain;
using QBank.Server.Endpoints.Support;
using QBank.Server.Endpoints.Sync;
using QBank.Server.Http;
using QBank.Server.Storage;
using SkiaSharp;
using Npgsql;
using QBank.Server.Grading;
using Xunit;

namespace QBank.Server.ContractTests;

public sealed class PrivateAnswerPagesHttpTests
{
    private static byte[] Image(SKEncodedImageFormat format,SKColor color,int width=64,int height=40)
    {
        using var bitmap=new SKBitmap(width,height);
        bitmap.Erase(color);
        using var data=bitmap.Encode(format,95);
        return data.ToArray();
    }

    [Fact]
    public async Task Actual_image_decode_accepts_still_png_jpeg_and_rejects_corrupt_mime_and_oversize_pixels()
    {
        var png=Image(SKEncodedImageFormat.Png,SKColors.Black);
        var jpg=Image(SKEncodedImageFormat.Jpeg,SKColors.White);
        Assert.True(await PrivateAnswerImage.ValidateAsync(png,"image/png",default));
        Assert.True(await PrivateAnswerImage.ValidateAsync(jpg,"image/jpeg",default));
        Assert.False(await PrivateAnswerImage.ValidateAsync(png,"image/jpeg",default));
        Assert.False(await PrivateAnswerImage.ValidateAsync(jpg,"image/png",default));
        Assert.False(await PrivateAnswerImage.ValidateAsync(png[..^3],"image/png",default));
        Assert.False(await PrivateAnswerImage.ValidateAsync(jpg[..^3],"image/jpeg",default));
        Assert.False(await PrivateAnswerImage.ValidateAsync([..jpg,0],"image/jpeg",default));
        var corrupt=png.ToArray();
        corrupt[30]^=0xff;
        Assert.False(await PrivateAnswerImage.ValidateAsync(corrupt,"image/png",default));
        Assert.False(await PrivateAnswerImage.ValidateAsync(Image(SKEncodedImageFormat.Png,SKColors.Black,width:9000,height:1),"image/png",default));
        Assert.False(await PrivateAnswerImage.ValidateAsync(new byte[PrivateAnswerImage.MaximumBytes+1],"image/png",default));
    }

    [Fact]
    public async Task Private_originals_are_authenticated_ordered_idempotent_and_bound_by_actual_submit()
    {
        await using var sql=new SqliteConnection("Data Source=:memory:;Foreign Keys=True");
        await sql.OpenAsync();
        await Scenario(o=>o.UseSqlite(sql),false);
    }

    [StudyPostgresFact]
    public async Task Private_originals_postgres_upgrade_and_http_roundtrip()
    {
        var cs=new NpgsqlConnectionStringBuilder(Environment.GetEnvironmentVariable("QBANK_STUDY_TEST_POSTGRES"))
        {Pooling=false,SearchPath="private_pages_test_"+Guid.NewGuid().ToString("N")};
        await using var pg=new NpgsqlConnection(cs.ConnectionString);await pg.OpenAsync();
        var schema=cs.SearchPath;
        await using(var create=new NpgsqlCommand($"CREATE SCHEMA {schema}",pg))await create.ExecuteNonQueryAsync();
        try{await Scenario(o=>o.UseNpgsql(cs.ConnectionString),true);}
        finally
        {
            // Only the uniquely created, explicitly isolated synthetic schema is removed.
            await using var drop=new NpgsqlCommand($"DROP SCHEMA {schema} CASCADE",pg);
            await drop.ExecuteNonQueryAsync();
        }
    }

    private static async Task Scenario(Action<DbContextOptionsBuilder> configure,bool pg)
    {
        var builder=WebApplication.CreateBuilder();
        builder.Logging.ClearProviders();builder.WebHost.UseTestServer();
        builder.Services.AddDbContext<QBankDbContext>(configure);
        // Public file route has no private original storage to resolve.
        builder.Services.AddSingleton(new MediaStore(Path.GetTempPath()));
        await using var app=builder.Build();
        app.MapPrivateAnswerPageEndpoints();app.MapPrivateAnswerPackageEndpoints();app.MapSyncEndpoints();app.MapFileReadEndpoints();app.MapRecordEndpoints();
        app.MapLearningTransfer();app.MapRecordBackupEndpoints();app.MapAttemptImportEndpoints();app.MapRoleAliases();
        await app.StartAsync();
        string ownerToken,otherToken;
        using(var scope=app.Services.CreateScope())
        {
            var db=scope.ServiceProvider.GetRequiredService<QBankDbContext>();
            if(pg)await db.Database.ExecuteSqlRawAsync(db.Database.GenerateCreateScript());
            else await db.Database.EnsureCreatedAsync();
            await db.Database.ExecuteSqlRawAsync("DROP TABLE private_answer_transfer_receipts; DROP TABLE private_answer_pages; DROP TABLE private_answer_page_sets;");
            DatabaseSetup.Initialize(db);if(!pg)db.EnsureExtraSchema();
            db.Accounts.AddRange(new Account{Id="owner",Identifier="private-owner"},new Account{Id="other",Identifier="private-other"});
            db.LearningClients.Add(new(){AccountId="owner",ClientId="target",Name="synthetic target",NameKey="synthetic target",Platform="web"});
            db.Libraries.Add(new(){Gid="library",AccountId="owner",Name="synthetic"});
            db.PaperSets.Add(new(){Gid="set",LibraryGid="library",Title="synthetic"});
            db.Papers.Add(new(){Gid="paper",SetGid="set",Name="synthetic",Published=true});
            var q=new Question{Gid="question",PaperGid="paper",Type="subjective",Stem="合成主观题",Position=0,Score=20};
            var objective=new Question{Gid="objective",PaperGid="paper",Type="single",Stem="合成客观题",Position=1,Score=5};
            db.Questions.AddRange(q,objective);
            db.Records.AddRange(
                new RecordRow{Gid="record",AccountId="owner",PaperGid="paper",SessionMode="practice",Status="ongoing",Rev=1,SettingsJson="""{"timingEnabled":false}"""},
                new RecordRow{Gid="timed",AccountId="owner",PaperGid="paper",SessionMode="exam",Status="ongoing",Rev=1,SettingsJson="""{"timingEnabled":true,"durationMin":150}"""});
            await db.SaveChangesAsync();
            db.RecordItems.AddRange(new RecordItemRow{RecordGid="record",QuestionGid="question",Position=0},
                new RecordItemRow{RecordGid="record",QuestionGid="objective",Position=1},
                new RecordItemRow{RecordGid="timed",QuestionGid="question",Position=0});
            await RecordEvidence.FreezeQuestionAsync(db,"record",q,0,Api.Now());
            await RecordEvidence.FreezeQuestionAsync(db,"record",objective,1,Api.Now());
            await RecordEvidence.FreezeQuestionAsync(db,"timed",q,0,Api.Now());
            await db.SaveChangesAsync();
            ownerToken=(await Accounts.IssueTokenAsync(db,"owner",Api.Now())).AccessToken;
            otherToken=(await Accounts.IssueTokenAsync(db,"other",Api.Now())).AccessToken;
        }
        using var owner=app.GetTestClient();using var other=app.GetTestClient();using var anonymous=app.GetTestClient();
        owner.DefaultRequestHeaders.Authorization=new AuthenticationHeaderValue("Bearer",ownerToken);
        other.DefaultRequestHeaders.Authorization=new AuthenticationHeaderValue("Bearer",otherToken);
        const string path="/v1/records/record/questions/question/private-pages";
        var png=Image(SKEncodedImageFormat.Png,SKColors.Black);
        var jpg=Image(SKEncodedImageFormat.Jpeg,SKColors.White);
        async Task<HttpResponseMessage> Upload(HttpClient c,string route,string id,int rev,int order,int expected,byte[] bytes,string mime)
        {
            using var body=new ByteArrayContent(bytes);
            body.Headers.ContentType=new MediaTypeHeaderValue(mime);
            return await c.PutAsync($"{route}/{id}?baseRev={rev}&order={order}&expectedPages={expected}",body);
        }
        async Task<PrivateAnswerManifest> Manifest(HttpResponseMessage response)
        {
            response.EnsureSuccessStatusCode();
            Assert.True(response.Headers.CacheControl?.NoStore);
            Assert.True(response.Headers.CacheControl?.Private);
            return (await response.Content.ReadFromJsonAsync<PrivateAnswerManifest>())!;
        }
        Assert.Equal(HttpStatusCode.Unauthorized,(await anonymous.GetAsync(path)).StatusCode);
        // Old backups are legitimate before any private original exists; keep this source snapshot unchanged.
        var legacyBackup=new{schemaVersion=2,source="web",records=new[]{new{gid="record",answers=new[]{new{questionGid="question",userAnswer=""}}}}};
        var beforeBackup=await owner.PostAsJsonAsync("/v1/record-backups",legacyBackup);
        beforeBackup.EnsureSuccessStatusCode();
        var backupId=(await beforeBackup.Content.ReadFromJsonAsync<JsonElement>()).GetProperty("id").GetString()!;
        Assert.Equal(HttpStatusCode.OK,(await owner.GetAsync("/v1/record-backups/"+backupId)).StatusCode);
        Assert.Equal(HttpStatusCode.OK,(await owner.GetAsync("/v1/learning-package")).StatusCode);
        var capability=await owner.GetFromJsonAsync<JsonElement>("/v1/private-answer-pages/status");
        Assert.False(capability.GetProperty("enabled").GetBoolean());
        Assert.Equal(HttpStatusCode.ServiceUnavailable,(await owner.GetAsync(path)).StatusCode);
        app.Configuration["Training:EnablePrivateAnswerPages"]="true";
        Assert.Equal(HttpStatusCode.NotFound,(await other.GetAsync(path)).StatusCode);
        Assert.Equal(HttpStatusCode.NotFound,(await Upload(other,path,"private-p1",0,1,1,png,"image/png")).StatusCode);
        Assert.Equal(HttpStatusCode.NotFound,(await Upload(owner,path.Replace("/question/","/objective/"),"p1",0,1,1,png,"image/png")).StatusCode);
        var timed=await Upload(owner,path.Replace("/record/","/timed/"),"p1",0,1,1,png,"image/png");
        Assert.Equal(HttpStatusCode.Conflict,timed.StatusCode);
        Assert.Contains("PRIVATE_PAGES_TIMING_UNSUPPORTED",await timed.Content.ReadAsStringAsync());
        Assert.Equal(HttpStatusCode.BadRequest,(await Upload(owner,path,"p1",0,1,1,jpg,"image/png")).StatusCode);
        Assert.Equal(HttpStatusCode.UnsupportedMediaType,(await Upload(owner,path,"p1",0,1,1,png,"image/gif")).StatusCode);
        Assert.Equal(HttpStatusCode.RequestEntityTooLarge,(await Upload(owner,path,"p1",0,1,1,new byte[PrivateAnswerImage.MaximumBytes+1],"image/png")).StatusCode);
        var first=await Manifest(await Upload(owner,path,"private-p1",0,2,3,png,"image/png"));
        Assert.Equal(1,first.Revision);Assert.Equal(new[]{1,3},first.MissingPages);
        // JSON formats cannot silently omit even an incomplete, still-editable private collection.
        var blockedTransfer=await owner.GetAsync("/v1/learning-package");
        Assert.Equal(HttpStatusCode.Conflict,blockedTransfer.StatusCode);
        Assert.Contains("PRIVATE_PAGES_PACKAGE_REQUIRED",await blockedTransfer.Content.ReadAsStringAsync());
        Assert.Equal(HttpStatusCode.OK,(await other.GetAsync("/v1/learning-package")).StatusCode);
        Assert.Equal(HttpStatusCode.Conflict,(await owner.PostAsJsonAsync("/v1/record-backups",legacyBackup)).StatusCode);
        Assert.Equal(HttpStatusCode.Conflict,(await owner.GetAsync("/v1/record-backups/"+backupId)).StatusCode);
        Assert.Equal(HttpStatusCode.Conflict,(await owner.PostAsJsonAsync("/v1/record-backups/"+backupId+"/migrate",new{targetClientId="target"})).StatusCode);
        Assert.Equal(HttpStatusCode.Conflict,(await owner.PostAsJsonAsync("/v1/learning-package?apply=true",new{format="qbank-learning-v1",
            items=new[]{new{entity="record",gid="record",payload=new{status="done"}}}})).StatusCode);
        Assert.Equal(HttpStatusCode.Conflict,(await other.PostAsJsonAsync("/v1/learning-package?apply=true",new{format="qbank-learning-v1",
            items=new[]{new{entity="record_answer",gid="x",payload=new{hasPrivatePages=true,privatePageCount=1}}}})).StatusCode);
        Assert.Equal(HttpStatusCode.Conflict,(await owner.PostAsJsonAsync("/v1/attempts/preview",new{schemaVersion=1,record=new{recordGid="record"}})).StatusCode);
        Assert.Equal(HttpStatusCode.Conflict,(await owner.PostAsJsonAsync("/v1/attempts/confirm",new{schemaVersion=1,record=new{recordGid="record"}})).StatusCode);
        var replay=await Manifest(await Upload(owner,path,"private-p1",0,2,3,png,"image/png"));
        Assert.Equal(first.Revision,replay.Revision);Assert.Equal(first.Pages.Single().ReceivedAt,replay.Pages.Single().ReceivedAt);
        Assert.Equal(HttpStatusCode.Conflict,(await Upload(owner,path,"private-p1",0,2,3,jpg,"image/jpeg")).StatusCode);
        Assert.Equal(HttpStatusCode.Conflict,(await Upload(owner,path,"private-p2",0,1,3,jpg,"image/jpeg")).StatusCode);
        var second=await Manifest(await Upload(owner,path,"private-p2",1,1,3,jpg,"image/jpeg"));
        Assert.Equal(new[]{"private-p2","private-p1"},second.Pages.Select(p=>p.PageId));
        var removed=await Manifest(await owner.DeleteAsync(path+"/private-p2?baseRev=2"));
        Assert.Equal(new[]{1,3},removed.MissingPages);
        Assert.Equal(HttpStatusCode.NotFound,(await owner.GetAsync(path+"/private-p2")).StatusCode);
        Assert.Equal(HttpStatusCode.Conflict,(await Upload(owner,path,"private-p2",3,1,3,jpg,"image/jpeg")).StatusCode);
        var third=await Manifest(await Upload(owner,path,"private-p3",3,3,3,jpg,"image/jpeg"));
        Assert.Equal(new[]{1},third.MissingPages);
        var reordered=await Manifest(await owner.PutAsJsonAsync(path+"/order",new{baseRev=4,expectedPages=2,
            pages=new[]{new{pageId="private-p3",order=1},new{pageId="private-p1",order=2}}}));
        Assert.Empty(reordered.MissingPages);
        Assert.Equal(5,reordered.Revision);
        Assert.Equal(HttpStatusCode.NotFound,(await anonymous.GetAsync("/v1/files/private-p1")).StatusCode);
        Assert.Equal(HttpStatusCode.NotFound,(await other.GetAsync(path+"/private-p1")).StatusCode);
        Assert.Equal(png,await owner.GetByteArrayAsync(path+"/private-p1"));

        // Real sync record/answer submit: no reference answer, no text, valid pages only.
        var submission=await owner.PostAsJsonAsync("/v1/sync/push",new{items=new object[]{
            new{entity="record",gid="record",op="upsert",baseRev=1,
                payload=new{status="done",submittedAt=Api.Now(),score=0,fullScore=20,gradingStatus="complete"}},
            new{entity="record_answer",gid="question",op="upsert",baseRev=0,
                payload=new{recordGid="record",questionGid="question",position=0,userAnswer="",earned=0,full=20,pendingReview=false}}
        }});
        submission.EnsureSuccessStatusCode();
        var results=(await submission.Content.ReadFromJsonAsync<JsonElement>()).GetProperty("results");
        Assert.All(results.EnumerateArray(),row=>Assert.Equal("applied",row.GetProperty("status").GetString()));
        // Dedicated offline package v1 is separate from ordinary sync/learning transfer and defaults off.
        const string packageRoute="/v1/private-answer-packages";
        const string exportRoute=packageRoute+"/export/record/question";
        Assert.Equal(HttpStatusCode.ServiceUnavailable,(await owner.PostAsync(exportRoute,null)).StatusCode);
        app.Configuration["Training:EnablePrivateAnswerPackages"]="true";
        Assert.Equal(HttpStatusCode.Unauthorized,(await anonymous.PostAsync(exportRoute,null)).StatusCode);
        Assert.Equal(HttpStatusCode.Conflict,(await other.PostAsync(exportRoute,null)).StatusCode);
        using var exported=await owner.PostAsync(exportRoute,null);
        exported.EnsureSuccessStatusCode();Assert.True(exported.Headers.CacheControl?.NoStore);
        Assert.Equal("application/zip",exported.Content.Headers.ContentType?.MediaType);
        var packageBytes=await exported.Content.ReadAsByteArrayAsync();
        var packageSha=PrivateAnswerPages.Fingerprint(packageBytes);
        Assert.Equal(packageSha,exported.Headers.GetValues("X-Private-Package-Sha256").Single());
        async Task<HttpResponseMessage> Package(HttpClient client,string operation,byte[] bytes,string? sha=null)
        {
            using var request=new HttpRequestMessage(HttpMethod.Post,packageRoute+"/"+operation);
            request.Content=new ByteArrayContent(bytes);
            request.Content.Headers.ContentType=new("application/zip");
            if(sha is not null)request.Headers.Add("X-Private-Package-Sha256",sha);
            return await client.SendAsync(request);
        }
        async Task<PrivateAnswerArchivePreview> PackageResult(HttpResponseMessage response)
        {
            response.EnsureSuccessStatusCode();Assert.True(response.Headers.CacheControl?.NoStore);
            return (await response.Content.ReadFromJsonAsync<PrivateAnswerArchivePreview>())!;
        }
        var initialPreview=await PackageResult(await Package(owner,"preview",packageBytes));
        Assert.Equal(2,initialPreview.ExistingPages);Assert.Equal(0,initialPreview.RestorablePages);
        Assert.Equal(HttpStatusCode.Forbidden,(await Package(other,"preview",packageBytes)).StatusCode);
        Assert.Equal(HttpStatusCode.BadRequest,(await Package(owner,"import",packageBytes)).StatusCode);
        Assert.Equal(HttpStatusCode.Conflict,(await Package(owner,"import",packageBytes,new string('0',64))).StatusCode);
        Assert.Equal(2,(await PackageResult(await Package(owner,"import",packageBytes,packageSha))).ExistingPages);
        // Simulate a controlled partial restore: trusted frozen metadata survives, raw BLOB missing.
        using(var scope=app.Services.CreateScope())
        {
            var db=scope.ServiceProvider.GetRequiredService<QBankDbContext>();
            await db.PrivateAnswerPages.Where(p=>p.RecordGid=="record"&&p.PageId=="private-p1")
                .ExecuteUpdateAsync(p=>p.SetProperty(x=>x.Original,Array.Empty<byte>()));
            Assert.Empty((await db.PrivateAnswerPages.AsNoTracking().SingleAsync(p=>p.RecordGid=="record"&&p.PageId=="private-p1")).Original);
        }
        var missingPreview=await PackageResult(await Package(owner,"preview",packageBytes));
        Assert.Equal(1,missingPreview.RestorablePages);Assert.Equal(1,missingPreview.ExistingPages);
        Assert.Equal(HttpStatusCode.NotFound,(await owner.GetAsync(path+"/private-p1")).StatusCode);
        // Repack a tampered page, a traversal entry and a compressed archive: none can restore.
        byte[] Repack(string variant)
        {
            using var source=new ZipArchive(new MemoryStream(packageBytes),ZipArchiveMode.Read);
            using var ms=new MemoryStream();
            using(var zip=new ZipArchive(ms,ZipArchiveMode.Create,true))
            {
                foreach(var entry in source.Entries)
                {
                    using var input=entry.Open();using var content=new MemoryStream();input.CopyTo(content);
                    var raw=content.ToArray();
                    var name=entry.FullName;
                    if(variant=="tamper"&&name=="pages/02.bin")raw[^1]^=0xff;
                    if(variant=="unknown"&&name=="manifest.json")raw=System.Text.Encoding.UTF8.GetBytes(System.Text.Encoding.UTF8.GetString(raw).Replace("\"recordGid\":\"record\"","\"recordGid\":\"unknown\""));
                    if(variant=="traversal"&&name=="pages/02.bin")name="../escaped.bin";
                    using var output=zip.CreateEntry(name,variant=="compressed"?CompressionLevel.Optimal:CompressionLevel.NoCompression).Open();
                    output.Write(raw);
                }
            }
            return ms.ToArray();
        }
        foreach(var bad in new[]{Repack("tamper"),Repack("traversal"),Repack("compressed"),packageBytes[..^1]})
            Assert.Equal(HttpStatusCode.BadRequest,(await Package(owner,"import",bad,PrivateAnswerPages.Fingerprint(bad))).StatusCode);
        Assert.Equal(HttpStatusCode.NotFound,(await owner.GetAsync(path+"/private-p1")).StatusCode);
        var restored=await PackageResult(await Package(owner,"import",packageBytes,packageSha));
        Assert.Equal(1,restored.RestorablePages);Assert.Equal(1,restored.ExistingPages);
        Assert.Equal(png,await owner.GetByteArrayAsync(path+"/private-p1"));
        Assert.Equal(2,(await PackageResult(await Package(owner,"import",packageBytes,packageSha))).ExistingPages);

        var noCommitment=Repack("unknown");
        Assert.Equal(HttpStatusCode.Conflict,(await Package(owner,"import",noCommitment,PrivateAnswerPages.Fingerprint(noCommitment))).StatusCode);
        // A valid first missing page must not be written if a second nonempty original conflicts.
        using(var scope=app.Services.CreateScope())
        {
            var db=scope.ServiceProvider.GetRequiredService<QBankDbContext>();
            await db.PrivateAnswerPages.Where(p=>p.RecordGid=="record"&&p.PageId=="private-p3")
                .ExecuteUpdateAsync(p=>p.SetProperty(x=>x.Original,Array.Empty<byte>()));
            await db.PrivateAnswerPages.Where(p=>p.RecordGid=="record"&&p.PageId=="private-p1")
                .ExecuteUpdateAsync(p=>p.SetProperty(x=>x.Original,jpg));
        }
        Assert.Equal(HttpStatusCode.Conflict,(await Package(owner,"import",packageBytes,packageSha)).StatusCode);
        using(var scope=app.Services.CreateScope())
        {
            var db=scope.ServiceProvider.GetRequiredService<QBankDbContext>();
            Assert.Empty((await db.PrivateAnswerPages.AsNoTracking().SingleAsync(p=>p.RecordGid=="record"&&p.PageId=="private-p3")).Original);
            Assert.Equal(jpg,(await db.PrivateAnswerPages.AsNoTracking().SingleAsync(p=>p.RecordGid=="record"&&p.PageId=="private-p1")).Original);
            await db.PrivateAnswerPages.Where(p=>p.RecordGid=="record"&&p.PageId=="private-p1")
                .ExecuteUpdateAsync(p=>p.SetProperty(x=>x.Original,png));
        }
        Assert.Equal(1,(await PackageResult(await Package(owner,"import",packageBytes,packageSha))).RestorablePages);

        var frozen=await Manifest(await owner.GetAsync(path));
        Assert.True(frozen.FrozenAt>0);Assert.Equal(1,frozen.FrozenAnswerRev);
        Assert.Equal(new[]{"private-p3","private-p1"},frozen.Pages.Select(p=>p.PageId));
        Assert.Equal(HttpStatusCode.Conflict,(await Upload(owner,path,"late",frozen.Revision,1,2,png,"image/png")).StatusCode);
        Assert.Equal(HttpStatusCode.Conflict,(await owner.DeleteAsync(path+"/private-p1?baseRev="+frozen.Revision)).StatusCode);
        Assert.Equal(HttpStatusCode.Conflict,(await owner.PutAsJsonAsync(path+"/order",new{baseRev=frozen.Revision,expectedPages=2,
            pages=new[]{new{pageId="private-p1",order=1},new{pageId="private-p3",order=2}}})).StatusCode);
        Assert.Equal(png,await owner.GetByteArrayAsync(path+"/private-p1"));
        using(var scope=app.Services.CreateScope())
        {
            var db=scope.ServiceProvider.GetRequiredService<QBankDbContext>();
            var a=await db.RecordAnswers.SingleAsync();
            Assert.Equal("",a.UserAnswer);Assert.Equal(1,a.PendingReview);Assert.Equal(0,a.Earned);
            Assert.Equal("pending_review",(await db.Records.SingleAsync(r=>r.Gid=="record")).GradingStatus);
            Assert.Equal(0,await db.MediaFiles.CountAsync());
            // Byte integrity and exact ordered manifest are required before authorized model input.
            var originals=await PrivateAnswerPages.LoadFrozenContentAsync(db,"owner","record","question",frozen);
            Assert.NotNull(originals);Assert.Equal(jpg,originals[0].Bytes);Assert.Equal(png,originals[1].Bytes);
            Assert.Null(await PrivateAnswerPages.LoadFrozenContentAsync(db,"other","record","question",frozen));
            Assert.Null(await PrivateAnswerPages.LoadFrozenContentAsync(db,"owner","record","question",frozen with{Revision=frozen.Revision+1}));
            Assert.Null(await PrivateAnswerPages.LoadFrozenContentAsync(db,"owner","record","question",frozen with{Pages=frozen.Pages.Reverse().ToArray()}));
            // Idempotent schema initialization leaves originals untouched.
            DatabaseSetup.Initialize(db);
            Assert.NotNull(await PrivateAnswerPages.GetFrozenManifestAsync(db,"owner","record","question"));
        }
        var ordinary=await owner.GetStringAsync("/v1/records/record");
        using(var detail=JsonDocument.Parse(ordinary))
        {
            var a=detail.RootElement.GetProperty("answers")[0];
            Assert.True(a.GetProperty("hasPrivatePages").GetBoolean());
            Assert.Equal(2,a.GetProperty("privatePageCount").GetInt32());
        }
        var list=await owner.GetFromJsonAsync<JsonElement>("/v1/records?status=done");
        Assert.Equal(1,list.GetProperty("records")[0].GetProperty("answered").GetInt32());
        Assert.Equal(0,list.GetProperty("records")[0].GetProperty("pendingAnswerCount").GetInt32());
        var stats=await owner.GetFromJsonAsync<JsonElement>("/v1/records/stats?status=done");
        Assert.Equal(1,stats.GetProperty("answered").GetInt32());
        Assert.DoesNotContain(frozen.Pages[0].Sha256,ordinary);
        Assert.DoesNotContain(Convert.ToBase64String(jpg),ordinary);

        using(var scope=app.Services.CreateScope())
        {
            var db=scope.ServiceProvider.GetRequiredService<QBankDbContext>();
            var (request,error)=await GradingService.PrepareAiRequestAsync(db,"owner","record","question",1,false,"deep");
            Assert.Null(error);Assert.NotNull(request);
            Assert.Equal(2,request.ImageManifest!.Pages.Count);
            Assert.Null(request.ImageContent); // Preview does not load original bytes.
            var noVision=new SyntheticVisionGrader(false,jpg,png);
            var (_,unsupported)=await GradingService.SuggestAiAsync(db,"owner","record","question",1,noVision,"owner",Api.Now(),reportMode:"deep");
            Assert.Equal("AI_IMAGES_UNSUPPORTED",unsupported);Assert.Equal(0,noVision.Calls);
            var model=new SyntheticVisionGrader(true,jpg,png);
            var (_,noconfirm)=await GradingService.SuggestAiAsync(db,"owner","record","question",1,model,"owner",Api.Now(),reportMode:"deep");
            Assert.Equal("AI_AUTHORIZATION_REQUIRED",noconfirm);Assert.Equal(0,model.Calls);
            var fp=AiGradingAuthorization.RequestFingerprint("owner","record","question",1,request);
            var (_,changedGrant)=await GradingService.SuggestAiAsync(db,"owner","record","question",1,model,"owner",Api.Now(),reportMode:"deep",authorizedFingerprint:fp+"x");
            Assert.Equal("AI_AUTHORIZATION_CHANGED",changedGrant);Assert.Equal(0,model.Calls);
            var (suggested,aiError)=await GradingService.SuggestAiAsync(db,"owner","record","question",1,model,"owner",Api.Now(),reportMode:"deep",authorizedFingerprint:fp);
            Assert.Null(aiError);Assert.NotNull(suggested);Assert.Equal(1,model.Calls);
            Assert.Equal(0,suggested.Earned);Assert.Equal(1,suggested.PendingReview);
            using(var report=JsonDocument.Parse(suggested.AiSuggestionJson!))
            {
                Assert.Equal(16,report.RootElement.GetProperty("suggestedScore").GetDouble());
                Assert.Equal("deep",report.RootElement.GetProperty("reportMode").GetString());
                Assert.Equal(2,report.RootElement.GetProperty("imagePageOrders").GetArrayLength());
            }
            var (confirmed,confirmError)=await GradingService.ConfirmManualAsync(db,"owner","record","question",18,"人工修订",null,suggested.Rev,"owner",Api.Now());
            Assert.Null(confirmError);Assert.NotNull(confirmed);Assert.Equal(18,confirmed.Earned);Assert.Equal(18,confirmed.SelfEarned);
            Assert.Equal(18,(await db.Records.SingleAsync(r=>r.Gid=="record")).Score);
            Assert.NotNull(await PrivateAnswerPages.GetFrozenManifestAsync(db,"owner","record","question"));
            Assert.Equal(png,(await PrivateAnswerPages.ReadPageAsync(db,"owner","record","question","private-p1"))!.Bytes);
            var (zero,zeroError)=await GradingService.ConfirmManualAsync(db,"owner","record","question",0,"明确零分",null,confirmed.Rev,"owner",Api.Now());
            Assert.Null(zeroError);Assert.NotNull(zero);Assert.Equal(0,zero.SelfEarned);Assert.Equal(0,zero.PendingReview);
            var eventRow=await db.ReviewEvents.Where(e=>e.RecordGid=="record"&&e.QuestionGid=="question").OrderByDescending(e=>e.RecordAnswerRev).FirstAsync();
            Assert.Equal("wrong",eventRow.Outcome); // Valid image-only zero is not blank/skipped.
        }

        // An original restored after manual confirmation must not change answer revisions, grades or review events.
        int confirmedRevision;int eventCount;
        using(var scope=app.Services.CreateScope())
        {
            var db=scope.ServiceProvider.GetRequiredService<QBankDbContext>();
            confirmedRevision=(await db.RecordAnswers.AsNoTracking().SingleAsync(a=>a.RecordGid=="record"&&a.QuestionGid=="question")).Rev;
            eventCount=await db.ReviewEvents.CountAsync(e=>e.RecordGid=="record");
            await db.PrivateAnswerPages.Where(p=>p.RecordGid=="record"&&p.PageId=="private-p1")
                .ExecuteUpdateAsync(p=>p.SetProperty(x=>x.Original,Array.Empty<byte>()));
        }
        Assert.Equal(1,(await PackageResult(await Package(owner,"import",packageBytes,packageSha))).RestorablePages);
        using(var scope=app.Services.CreateScope())
        {
            var db=scope.ServiceProvider.GetRequiredService<QBankDbContext>();
            var unchanged=await db.RecordAnswers.AsNoTracking().SingleAsync(a=>a.RecordGid=="record"&&a.QuestionGid=="question");
            Assert.Equal(confirmedRevision,unchanged.Rev);Assert.Equal(0,unchanged.SelfEarned);Assert.Equal(0,unchanged.PendingReview);
            Assert.Equal(eventCount,await db.ReviewEvents.CountAsync(e=>e.RecordGid=="record"));
            Assert.Equal(0,(await db.Records.AsNoTracking().SingleAsync(r=>r.Gid=="record")).Score);
        }

        // Old synchronizer attempting to clear or replace final input cannot alter original or reviewing state.
        var oldWrite=await owner.PostAsJsonAsync("/v1/sync/push",new{items=new[]{new{entity="record_answer",gid="question",
            op="upsert",baseRev=1,payload=new{recordGid="record",userAnswer="",pendingReview=false,earned=20}}}});
        var oldResult=(await oldWrite.Content.ReadFromJsonAsync<JsonElement>()).GetProperty("results")[0];
        Assert.Equal("merged",oldResult.GetProperty("status").GetString());
        var changed=await owner.PostAsJsonAsync("/v1/sync/push",new{items=new[]{new{entity="record_answer",gid="question",
            op="upsert",baseRev=1,payload=new{recordGid="record",userAnswer="替换",pendingReview=false}}}});
        Assert.Equal("conflict",(await changed.Content.ReadFromJsonAsync<JsonElement>()).GetProperty("results")[0].GetProperty("status").GetString());
        var tombstone=await owner.PostAsJsonAsync("/v1/sync/push",new{items=new[]{new{entity="record_tombstone",gid="record",
            op="upsert",baseRev=0,payload=new{recordGid="record",deletedAt=Api.Now()}}}});
        Assert.Equal("applied",(await tombstone.Content.ReadFromJsonAsync<JsonElement>()).GetProperty("results")[0].GetProperty("status").GetString());
        Assert.Equal(HttpStatusCode.NotFound,(await owner.GetAsync(path+"/private-p1")).StatusCode);
        Assert.Equal(HttpStatusCode.Conflict,(await owner.PostAsync("/v1/deleted-records/record/restore",null)).StatusCode);
        Assert.Equal(HttpStatusCode.Conflict,(await owner.GetAsync("/v1/record-backups/"+backupId)).StatusCode);
        using(var scope=app.Services.CreateScope())
        {
            var db=scope.ServiceProvider.GetRequiredService<QBankDbContext>();
            // Soft deletion must not erase originals because the existing deleted-record workflow is reversible.
            Assert.Equal(3,await db.PrivateAnswerPages.CountAsync());
            Assert.Equal(2,await db.PrivateAnswerPages.CountAsync(p=>p.RemovedAt==0));
            Assert.Single(await db.PrivateAnswerPageSets.ToListAsync());
            db.Records.Add(new(){Gid="incomplete",AccountId="owner",PaperGid="paper",SessionMode="practice",Status="ongoing",Rev=1,SettingsJson="""{"timingEnabled":false}"""});
            await db.SaveChangesAsync();
            db.RecordItems.Add(new(){RecordGid="incomplete",QuestionGid="question",Position=0});
            await RecordEvidence.FreezeQuestionAsync(db,"incomplete",await db.Questions.SingleAsync(q=>q.Gid=="question"),0,Api.Now());
            await db.SaveChangesAsync();
        }
        var incompletePath=path.Replace("/record/","/incomplete/");
        await Manifest(await Upload(owner,incompletePath,"missing-page",0,1,2,png,"image/png"));
        var incompleteSubmit=await owner.PostAsJsonAsync("/v1/sync/push",new{items=new object[]{
            new{entity="record",gid="incomplete",op="upsert",baseRev=1,payload=new{status="done",submittedAt=Api.Now(),score=0,fullScore=20}},
            new{entity="record_answer",gid="question",op="upsert",baseRev=0,payload=new{recordGid="incomplete",position=0,userAnswer="还有纸质未到页",earned=0,full=20}}
        }});
        incompleteSubmit.EnsureSuccessStatusCode();
        var incomplete=await Manifest(await owner.GetAsync(incompletePath));
        Assert.Equal(new[]{2},incomplete.MissingPages);Assert.Single(incomplete.Pages);
        using(var scope=app.Services.CreateScope())
        {
            var db=scope.ServiceProvider.GetRequiredService<QBankDbContext>();
            var (req,err)=await GradingService.PrepareAiRequestAsync(db,"owner","incomplete","question",1,false,"standard");
            Assert.Null(req);Assert.Equal("AI_IMAGES_INCOMPLETE",err);
            var model=new SyntheticVisionGrader(true,jpg,png);
            var (_,rejected)=await GradingService.SuggestAiAsync(db,"owner","incomplete","question",1,model,"owner",Api.Now());
            Assert.Equal("AI_IMAGES_INCOMPLETE",rejected);Assert.Equal(0,model.Calls);
            var (manual,error)=await GradingService.ConfirmManualAsync(db,"owner","incomplete","question",12,"人工按已收原稿确认",null,1,"owner",Api.Now());
            Assert.Null(error);Assert.Equal(12,manual!.Earned);
            Assert.Equal(png,(await PrivateAnswerPages.ReadPageAsync(db,"owner","incomplete","question","missing-page"))!.Bytes);
        }

        // A server-managed S2 timing boundary admits a complete receipt at T-1 only. Existing timed
        // records above were fail-closed; no client-supplied timestamp can enable this path.
        long t=Api.Now()+60000;
        using(var scope=app.Services.CreateScope())
        {
            var db=scope.ServiceProvider.GetRequiredService<QBankDbContext>();
            db.Records.Add(new(){Gid="managed",AccountId="owner",PaperGid="paper",SessionMode="exam",Status="ongoing",Rev=1,
                SettingsJson="""{"timingEnabled":true,"durationMin":1}"""});
            db.EssayAttempts.Add(new(){AccountId="owner",RecordGid="managed",ClientStartId="fixture",PaperGid="paper",
                ConfigRevision=1,ConfigHash=new string('a',64),Mode="simulation",StartedAt=t-60000,DeadlineAt=t});
            await db.SaveChangesAsync();
            db.RecordItems.Add(new(){RecordGid="managed",QuestionGid="question",Position=0});
            await RecordEvidence.FreezeQuestionAsync(db,"managed",await db.Questions.SingleAsync(q=>q.Gid=="question"),0,Api.Now());
            await db.SaveChangesAsync();
            await using(var tx=await db.Database.BeginTransactionAsync())
            {
                await StudySync.LockOwnerAsync(db,"owner");
                var admitted=await PrivateAnswerPages.UploadAsync(db,"owner","managed","question","before-t",0,1,2,"image/png",png,t-1);
                Assert.Equal(t-1,admitted.Pages.Single().ReceivedAt);
                await tx.CommitAsync();
            }
            await using(var tx=await db.Database.BeginTransactionAsync())
            {
                await StudySync.LockOwnerAsync(db,"owner");
                var denied=await Assert.ThrowsAsync<PrivatePageException>(()=>PrivateAnswerPages.UploadAsync(db,"owner","managed","question","at-t",1,2,2,"image/png",png,t));
                Assert.Equal("PRIVATE_PAGES_DEADLINE",denied.Code);
                var edit=await Assert.ThrowsAsync<PrivatePageException>(()=>PrivateAnswerPages.RemoveAsync(db,"owner","managed","question","before-t",1,t));
                Assert.Equal("PRIVATE_PAGES_CONFLICT",edit.Code);
                await tx.RollbackAsync();
            }
        }
        var oldManaged=await owner.PostAsJsonAsync("/v1/sync/push",new{items=new object[]{
            new{entity="record",gid="managed",op="upsert",baseRev=1,payload=new{status="done"}},
            new{entity="record_answer",gid="question",op="upsert",baseRev=0,payload=new{recordGid="managed",userAnswer="旧提交"}},
            new{entity="record_item",gid="managed:question",op="upsert",baseRev=1,payload=new{recordGid="managed",questionGid="question",position=1}},
            new{entity="draft_answer",gid="managed:question",op="upsert",baseRev=0,payload=new{recordGid="managed",questionGid="question"}},
            new{entity="record_tombstone",gid="managed",op="upsert",baseRev=0,payload=new{recordGid="managed"}}
        }});
        var managedResults=(await oldManaged.Content.ReadFromJsonAsync<JsonElement>()).GetProperty("results");
        Assert.All(managedResults.EnumerateArray(),r=>Assert.Equal("ESSAY_ATTEMPT_MANAGED",r.GetProperty("error").GetProperty("code").GetString()));
        using(var scope=app.Services.CreateScope())
        {
            var db=scope.ServiceProvider.GetRequiredService<QBankDbContext>();
            Assert.Equal("ongoing",(await db.Records.SingleAsync(r=>r.Gid=="managed")).Status);
            Assert.Equal(1,await db.PrivateAnswerPages.CountAsync(p=>p.RecordGid=="managed"));
            // Actual account erasure, unlike record tombstone, cascades raw private blobs.
            await db.Accounts.Where(a=>a.Id=="owner").ExecuteDeleteAsync();
            Assert.Empty(await db.PrivateAnswerPages.ToListAsync());
            Assert.Empty(await db.PrivateAnswerPageSets.ToListAsync());
        }
    }

    private sealed class SyntheticVisionGrader(bool supportsImages,byte[] first,byte[] second):IAiGrader
    {
        public bool IsConfigured=>true;
        public bool SupportsImages=>supportsImages;
        public int Calls {get;private set;}
        public Task<AiGradingSuggestion?> SuggestAsync(AiGradingRequest request,CancellationToken ct)
        {
            Calls++;
            Assert.True(supportsImages);Assert.Equal("",request.UserAnswer);
            Assert.NotNull(request.ImageContent);Assert.Equal(2,request.ImageContent.Count);
            Assert.Equal(first,request.ImageContent[0].Bytes);Assert.Equal(second,request.ImageContent[1].Bytes);
            Assert.Equal(1,request.ImageContent[0].Metadata.Order);Assert.Equal(2,request.ImageContent[1].Metadata.Order);
            const string raw="""{"schemaVersion":3,"kind":"holistic","suggestedScore":16,"reason":"合成原稿整体评分","overallEvaluation":"综合评价","scoringBasis":["看完整原稿"],"deductionReasons":["仍可完善"],"improvementSuggestions":["补充说明"],"sampleAnswer":"AI 合成示范","evidenceReferences":["page:1"]}""";
            return Task.FromResult(AiHolisticReport.Parse(raw,request,"synthetic-vision"));
        }
    }
}
