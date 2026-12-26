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
using QBank.Server.Data.Entities;
using QBank.Server.Domain;
using QBank.Server.Endpoints.Support;
using QBank.Server.Grading;
using QBank.Server.Http;
using SkiaSharp;
using Xunit;

namespace QBank.Server.ContractTests;

public sealed class PrivateAnswerSignedTransferTests
{
    private const string Route="/v1/private-answer-transfers";
    private const string Source="source-account", Target="target-account";
    private const string Same="same-account";
    private const string SourceCenter="source-center",TargetCenter="target-center";
    private const string Sha="X-Private-Package-Sha256",Commitment="X-Private-Transfer-Commitment";
    private static readonly long FreezeAt=1_760_000_000_000;
    private static byte[] Img(SKColor color)
    {
        using var bitmap=new SKBitmap(48,32);bitmap.Erase(color);
        using var data=bitmap.Encode(SKEncodedImageFormat.Png,100);return data.ToArray();
    }

    [Fact]
    public async Task Signed_transfer_two_sqlite_centers()
    {
        await using var src=new SqliteConnection("Data Source=:memory:;Foreign Keys=True");
        await using var dst=new SqliteConnection("Data Source=:memory:;Foreign Keys=True");
        await src.OpenAsync();await dst.OpenAsync();
        await Scenario(o=>o.UseSqlite(src),o=>o.UseSqlite(dst),false);
    }

    [StudyPostgresFact]
    public async Task Signed_transfer_two_postgres_centers()
    {
        var admin=new NpgsqlConnectionStringBuilder(Environment.GetEnvironmentVariable("QBANK_STUDY_TEST_POSTGRES")){Pooling=false};
        Assert.True(admin.Host is "127.0.0.1" or "localhost");
        var s="signed_src_"+Guid.NewGuid().ToString("N");
        var t="signed_dst_"+Guid.NewGuid().ToString("N");
        await using var control=new NpgsqlConnection(admin.ConnectionString);await control.OpenAsync();
        async Task Exec(string sql){await using var cmd=new NpgsqlCommand(sql,control);await cmd.ExecuteNonQueryAsync();}
        await Exec($"CREATE SCHEMA {s}");
        try
        {
            await Exec($"CREATE SCHEMA {t}");
            try
            {
                string Conn(string schema)=>new NpgsqlConnectionStringBuilder(admin.ConnectionString){SearchPath=schema}.ConnectionString;
                await Scenario(o=>o.UseNpgsql(Conn(s)),o=>o.UseNpgsql(Conn(t)),true);
            }
            finally{await Exec($"DROP SCHEMA {t} CASCADE");}
        }
        finally{await Exec($"DROP SCHEMA {s} CASCADE");}
    }

    private static async Task<(WebApplication App,string Token,string SameToken,string OtherToken)> Center(
        Action<DbContextOptionsBuilder> configure,string account,bool source,bool pg,byte[][] images)
    {
        var builder=WebApplication.CreateBuilder();
        builder.Logging.ClearProviders();builder.WebHost.UseTestServer();
        builder.Services.AddDbContext<QBankDbContext>(configure);
        var app=builder.Build();app.MapPrivateAnswerTransferEndpoints();app.MapPrivateAnswerPackageEndpoints();app.MapPrivateAnswerPageEndpoints();
        await app.StartAsync();
        using var scope=app.Services.CreateScope();
        var db=scope.ServiceProvider.GetRequiredService<QBankDbContext>();
        if(pg)await db.Database.ExecuteSqlRawAsync(db.Database.GenerateCreateScript());
        else await db.Database.EnsureCreatedAsync();
        // Upgrade proof: reconstruct new receipt table via existing migration, twice.
        await db.Database.ExecuteSqlRawAsync("DROP TABLE private_answer_transfer_receipts");
        DatabaseSetup.Initialize(db);DatabaseSetup.Initialize(db);if(!pg)db.EnsureExtraSchema();
        db.Accounts.AddRange(new Account{Id=account,Identifier=account},new Account{Id=Same,Identifier=Same},new Account{Id="other",Identifier="other"});
        await db.SaveChangesAsync();
        foreach(var (gid,owner,managed) in new[]{("record",account,false),("same",Same,false),("managed",account,true),("missing",account,false),("unsafe",account,false)})
        {
            if(!source&&gid=="missing")continue;
            var score=source?18:13;
            var record=new RecordRow{Gid=gid,AccountId=owner,PaperGid="paper",Status="done",Rev=4,SessionMode=managed?"exam":"practice",
                StartedAt=FreezeAt-60_000,SubmittedAt=FreezeAt,DurationSec=60,FullScore=20,Score=score,
                SettingsJson=managed?"""{"timingEnabled":true,"durationMin":1}""":"""{"timingEnabled":false}""",
                SubmissionId=gid+"-submission",ClientSessionId=gid+"-session",GradingStatus="complete"};
            db.Records.Add(record);await db.SaveChangesAsync();
            var question=new Question{Gid="question",PaperGid="paper",Type="subjective",Stem="synthetic question",Position=0,Score=20};
            db.RecordItems.Add(new(){RecordGid=gid,QuestionGid="question",Position=0});
            var snapshot=await RecordEvidence.FreezeQuestionAsync(db,gid,question,0,FreezeAt-60_000);
            var unsafeAutomatic=gid=="unsafe"&&!source;
            var answer=new RecordAnswerRow{RecordGid=gid,QuestionGid="question",Position=0,UserAnswer="",
                Rev=source?3:5,Earned=score,Full=20,ReviewStatus=unsafeAutomatic?"":"confirmed",GradingSource=unsafeAutomatic?"server_auto":"human",
                SelfEarned=unsafeAutomatic?null:score,PendingReview=0};
            db.RecordAnswers.Add(answer);
            if(managed)db.EssayAttempts.Add(new(){AccountId=owner,RecordGid=gid,ClientStartId=gid,PaperGid="paper",
                ConfigRevision=1,ConfigHash="synthetic",Mode="simulation",StartedAt=record.StartedAt,DeadlineAt=FreezeAt,
                State="locked",LockedAt=FreezeAt,LockReason="deadline",Revision=2});
            if(source)
            {
                db.PrivateAnswerPageSets.Add(new(){AccountId=owner,RecordGid=gid,QuestionGid="question",Revision=4,
                    ExpectedPages=2,FrozenAt=FreezeAt,FrozenAnswerRev=1,AnswerFingerprint=PrivateAnswerPages.AnswerFingerprint(answer),
                    QuestionFingerprint=PrivateAnswerPages.Fingerprint(System.Text.Encoding.UTF8.GetBytes(snapshot.ContentJson))});
                for(int i=0;i<images.Length;i++)
                    db.PrivateAnswerPages.Add(new(){AccountId=owner,RecordGid=gid,QuestionGid="question",PageId="page-"+(i+1),
                        Order=i+1,ContentType="image/png",ReceivedAt=FreezeAt-10+i,ByteLength=images[i].Length,
                        Sha256=PrivateAnswerPages.Fingerprint(images[i]),Original=images[i]});
            }
            await db.SaveChangesAsync();
        }
        var ownerToken=(await Accounts.IssueTokenAsync(db,account,Api.Now())).AccessToken;
        var sameToken=(await Accounts.IssueTokenAsync(db,Same,Api.Now())).AccessToken;
        var otherToken=(await Accounts.IssueTokenAsync(db,"other",Api.Now())).AccessToken;
        return(app,ownerToken,sameToken,otherToken);
    }

    private static async Task Scenario(Action<DbContextOptionsBuilder> sourceDb,Action<DbContextOptionsBuilder> targetDb,bool pg)
    {
        var images=new[]{Img(SKColors.Red),Img(SKColors.Blue)};
        var source=await Center(sourceDb,Source,true,pg,images);
        var target=await Center(targetDb,Target,false,pg,images);
        await using var src=source.App;await using var dst=target.App;
        HttpClient Client(WebApplication app,string? token)
        {
            var c=app.GetTestClient();
            if(token is not null)c.DefaultRequestHeaders.Authorization=new AuthenticationHeaderValue("Bearer",token);
            return c;
        }
        using var s=Client(src,source.Token);using var t=Client(dst,target.Token);
        using var sSame=Client(src,source.SameToken);using var tSame=Client(dst,target.SameToken);
        using var outsider=Client(dst,target.OtherToken);using var anonymous=Client(dst,null);
        const string config="Training:PrivateOriginalTransfer:";
        using var key=ECDsa.Create(ECCurve.NamedCurves.nistP256);
        using var wrongKey=ECDsa.Create(ECCurve.NamedCurves.nistP256);
        async Task<HttpResponseMessage> Export(HttpClient c,string gid,string owner=Target,string center=TargetCenter)=>
            await c.PostAsJsonAsync(Route+"/export/"+gid+"/question",new{targetCenterId=center,targetAccountId=owner});
        async Task<HttpResponseMessage> Send(HttpClient c,string op,byte[] bytes,string? sha=null,string? commitment=null,string? ticket=null)
        {
            using var req=new HttpRequestMessage(HttpMethod.Post,Route+"/"+op);
            req.Content=new ByteArrayContent(bytes);req.Content.Headers.ContentType=new("application/zip");
            if(sha is not null)req.Headers.Add(Sha,sha);
            if(commitment is not null)req.Headers.Add(Commitment,commitment);
            if(ticket is not null)req.Headers.Add("X-Private-Transfer-Preview",ticket);
            return await c.SendAsync(req);
        }
        async Task<PrivateAnswerTransferPreview> Preview(HttpResponseMessage result)
        {
            result.EnsureSuccessStatusCode();Assert.True(result.Headers.CacheControl?.NoStore);
            return (await result.Content.ReadFromJsonAsync<PrivateAnswerTransferPreview>())!;
        }
        Assert.Equal(HttpStatusCode.ServiceUnavailable,(await Export(s,"record")).StatusCode);
        Assert.Equal(HttpStatusCode.Unauthorized,(await anonymous.GetAsync(Route+"/status")).StatusCode);
        foreach(var a in new[]{src,dst})
        {
            a.Configuration["Training:EnablePrivateAnswerPages"]="true";a.Configuration["Training:EnablePrivateAnswerTransfers"]="true";
            a.Configuration["Training:EnablePrivateAnswerPackages"]="true";
        }
        src.Configuration[config+"CenterId"]=SourceCenter;dst.Configuration[config+"CenterId"]=TargetCenter;
        src.Configuration[config+"SigningPrivateKeyPem"]=key.ExportPkcs8PrivateKeyPem();
        src.Configuration[config+"Outgoing:0:SourceAccountId"]=Source;src.Configuration[config+"Outgoing:0:TargetCenterId"]=TargetCenter;
        src.Configuration[config+"Outgoing:0:TargetAccountId"]=Target;
        src.Configuration[config+"Outgoing:1:SourceAccountId"]=Same;src.Configuration[config+"Outgoing:1:TargetCenterId"]=TargetCenter;
        src.Configuration[config+"Outgoing:1:TargetAccountId"]=Same;
        Assert.Equal(HttpStatusCode.Forbidden,(await Export(s,"record","wrong-account")).StatusCode);
        Assert.Equal(HttpStatusCode.Forbidden,(await Export(s,"record",Target,"wrong-center")).StatusCode);
        using var result=await Export(s,"record");result.EnsureSuccessStatusCode();Assert.True(result.Headers.CacheControl?.NoStore);
        var zip=await result.Content.ReadAsByteArrayAsync();var sha=PrivateAnswerPages.Fingerprint(zip);
        Assert.Equal(sha,result.Headers.GetValues(Sha).Single());
        Assert.Equal(HttpStatusCode.Forbidden,(await Send(t,"preview",zip)).StatusCode);
        dst.Configuration[config+"Incoming:0:SourceCenterId"]=SourceCenter;dst.Configuration[config+"Incoming:0:SourceAccountId"]=Source;
        dst.Configuration[config+"Incoming:0:TargetAccountId"]=Target;dst.Configuration[config+"Incoming:0:SourcePublicKeyPem"]=wrongKey.ExportSubjectPublicKeyInfoPem();
        Assert.Equal(HttpStatusCode.Forbidden,(await Send(t,"preview",zip)).StatusCode);
        dst.Configuration[config+"Incoming:0:SourcePublicKeyPem"]=key.ExportSubjectPublicKeyInfoPem();
        dst.Configuration[config+"Incoming:1:SourceCenterId"]=SourceCenter;dst.Configuration[config+"Incoming:1:SourceAccountId"]=Same;
        dst.Configuration[config+"Incoming:1:TargetAccountId"]=Same;dst.Configuration[config+"Incoming:1:SourcePublicKeyPem"]=key.ExportSubjectPublicKeyInfoPem();
        Assert.Equal(HttpStatusCode.Forbidden,(await Send(outsider,"preview",zip)).StatusCode);
        Assert.Equal(HttpStatusCode.Forbidden,(await Send(tSame,"preview",zip)).StatusCode);
        dst.Configuration[config+"CenterId"]="unintended-center";
        Assert.Equal(HttpStatusCode.Forbidden,(await Send(t,"preview",zip)).StatusCode);
        dst.Configuration[config+"CenterId"]=TargetCenter;
        var preview=await Preview(await Send(t,"preview",zip));
        Assert.True(preview.IntroducesCommitment);Assert.Equal(2,preview.RestorablePages);Assert.Equal(sha,preview.PackageSha256);
        Assert.Equal(Source,preview.SourceAccountId);Assert.Equal(Target,preview.TargetAccountId);
        Assert.Equal(SourceCenter,preview.SourceCenterId);Assert.Equal(TargetCenter,preview.TargetCenterId);
        using(var scope=dst.Services.CreateScope())
        {
            var db=scope.ServiceProvider.GetRequiredService<QBankDbContext>();
            Assert.Empty(await db.PrivateAnswerPageSets.ToListAsync());Assert.Empty(await db.PrivateAnswerTransferReceipts.ToListAsync());
        }
        Assert.NotNull(preview.PreviewToken);Assert.True(preview.PreviewExpiresAt>Api.Now());
        Assert.Equal(HttpStatusCode.BadRequest,(await Send(t,"import",zip,sha)).StatusCode);
        Assert.Equal(HttpStatusCode.BadRequest,(await Send(t,"import",zip,sha,preview.CommitmentFingerprint)).StatusCode);
        Assert.Equal(HttpStatusCode.Conflict,(await Send(t,"import",zip,sha,preview.CommitmentFingerprint,"0."+new string('0',64))).StatusCode);
        Assert.Equal(HttpStatusCode.Conflict,(await Send(t,"import",zip,new string('0',64),preview.CommitmentFingerprint,preview.PreviewToken)).StatusCode);
        Assert.Equal(HttpStatusCode.Conflict,(await Send(t,"import",zip,sha,new string('0',64),preview.PreviewToken)).StatusCode);
        byte[] Tamper(bool signature)
        {
            using var sourceArchive=new ZipArchive(new MemoryStream(zip),ZipArchiveMode.Read);
            using var output=new MemoryStream();
            using(var archive=new ZipArchive(output,ZipArchiveMode.Create,true))
                foreach(var entry in sourceArchive.Entries)
                {
                    using var inStream=entry.Open();using var raw=new MemoryStream();inStream.CopyTo(raw);var bytes=raw.ToArray();
                    if(signature&&entry.FullName=="manifest.json")
                    {
                        var envelope=JsonSerializer.Deserialize<PrivateAnswerSignedEnvelope>(bytes,JsonSerializerOptions.Web)!;
                        var sign=Convert.FromBase64String(envelope.SignatureBase64);sign[0]^=0xff;
                        bytes=JsonSerializer.SerializeToUtf8Bytes(envelope with {SignatureBase64=Convert.ToBase64String(sign)},JsonSerializerOptions.Web);
                    }
                    if(!signature&&entry.FullName=="pages/01.bin")bytes[^1]^=0xff;
                    using var outStream=archive.CreateEntry(entry.FullName,CompressionLevel.NoCompression).Open();outStream.Write(bytes);
                }
            return output.ToArray();
        }
        Assert.Equal(HttpStatusCode.Forbidden,(await Send(t,"preview",Tamper(true))).StatusCode);
        Assert.Equal(HttpStatusCode.BadRequest,(await Send(t,"preview",Tamper(false))).StatusCode);
        foreach(var gid in new[]{"managed","missing","unsafe"})
        {
            using var rejected=await Export(s,gid);rejected.EnsureSuccessStatusCode();
            var rejectedBytes=await rejected.Content.ReadAsByteArrayAsync();
            var rejectedPreview=await Send(t,"preview",rejectedBytes);
            Assert.True(rejectedPreview.StatusCode is HttpStatusCode.Conflict or HttpStatusCode.NotFound);
        }
        // A changed answer fingerprint or snapshot is rejected even though the source signature is trusted.
        using(var scope=dst.Services.CreateScope())
        {
            var db=scope.ServiceProvider.GetRequiredService<QBankDbContext>();
            await db.RecordAnswers.Where(x=>x.RecordGid=="record").ExecuteUpdateAsync(x=>x.SetProperty(a=>a.UserAnswer,"different"));
        }
        Assert.Equal(HttpStatusCode.Conflict,(await Send(t,"import",zip,sha,preview.CommitmentFingerprint,preview.PreviewToken)).StatusCode);
        using(var scope=dst.Services.CreateScope())
        {
            var db=scope.ServiceProvider.GetRequiredService<QBankDbContext>();
            await db.RecordAnswers.Where(x=>x.RecordGid=="record").ExecuteUpdateAsync(x=>x.SetProperty(a=>a.UserAnswer,""));
        }
        var committed=await Preview(await Send(t,"import",zip,sha,preview.CommitmentFingerprint,preview.PreviewToken));
        Assert.True(committed.IntroducesCommitment);Assert.Equal(2,committed.RestorablePages);
        var idempotent=await Preview(await Send(t,"import",zip,sha,preview.CommitmentFingerprint,preview.PreviewToken));
        Assert.False(idempotent.IntroducesCommitment);Assert.Equal(0,idempotent.RestorablePages);Assert.Equal(2,idempotent.ExistingPages);
        var path="/v1/records/record/questions/question/private-pages";
        Assert.Equal(images[0],await t.GetByteArrayAsync(path+"/page-1"));Assert.Equal(images[1],await t.GetByteArrayAsync(path+"/page-2"));
        var prov=await t.GetFromJsonAsync<JsonElement>(Route+"/provenance/record/question");
        Assert.True(prov.GetProperty("isTransferred").GetBoolean());
        Assert.Equal(SourceCenter,prov.GetProperty("origin").GetProperty("sourceCenterId").GetString());
        Assert.Equal(HttpStatusCode.NotFound,(await outsider.GetAsync(Route+"/provenance/record/question")).StatusCode);
        using(var scope=dst.Services.CreateScope())
        {
            var db=scope.ServiceProvider.GetRequiredService<QBankDbContext>();
            var a=await db.RecordAnswers.AsNoTracking().SingleAsync(x=>x.RecordGid=="record");
            Assert.Equal(13,a.Earned);Assert.Equal(5,a.Rev);
            Assert.Equal(13,(await db.Records.AsNoTracking().SingleAsync(x=>x.Gid=="record")).Score);
            var receipt=await db.PrivateAnswerTransferReceipts.SingleAsync();Assert.Equal(1,receipt.IntroducedCommitment);
            Assert.Equal(sha,receipt.PackageSha256);Assert.Equal(preview.CommitmentFingerprint,receipt.CommitmentFingerprint);
            Assert.DoesNotContain("PRIVATE KEY",receipt.PublicKeyPem);
            await db.PrivateAnswerPages.Where(x=>x.RecordGid=="record"&&x.PageId=="page-1").ExecuteUpdateAsync(x=>x.SetProperty(a=>a.Original,Array.Empty<byte>()));
            await db.PrivateAnswerPages.Where(x=>x.RecordGid=="record"&&x.PageId=="page-2").ExecuteUpdateAsync(x=>x.SetProperty(a=>a.Original,images[0]));
        }
        Assert.Equal(HttpStatusCode.Conflict,(await Send(t,"import",zip,sha,preview.CommitmentFingerprint,preview.PreviewToken)).StatusCode);
        using(var scope=dst.Services.CreateScope())
        {
            var db=scope.ServiceProvider.GetRequiredService<QBankDbContext>();
            Assert.Empty((await db.PrivateAnswerPages.SingleAsync(x=>x.RecordGid=="record"&&x.PageId=="page-1")).Original);
            Assert.Equal(images[0],(await db.PrivateAnswerPages.SingleAsync(x=>x.RecordGid=="record"&&x.PageId=="page-2")).Original);
            await db.PrivateAnswerPages.Where(x=>x.RecordGid=="record"&&x.PageId=="page-2").ExecuteUpdateAsync(x=>x.SetProperty(a=>a.Original,images[1]));
        }
        Assert.Equal(HttpStatusCode.Conflict,(await Send(t,"import",zip,sha,preview.CommitmentFingerprint,preview.PreviewToken)).StatusCode);
        var renewed=await Preview(await Send(t,"preview",zip));
        Assert.Equal(1,(await Preview(await Send(t,"import",zip,sha,renewed.CommitmentFingerprint,renewed.PreviewToken))).RestorablePages);
        // Re-export of an introduced external commitment is blocked even when reverse trust is configured.
        dst.Configuration[config+"SigningPrivateKeyPem"]=wrongKey.ExportPkcs8PrivateKeyPem();
        dst.Configuration[config+"Outgoing:0:SourceAccountId"]=Target;dst.Configuration[config+"Outgoing:0:TargetCenterId"]=SourceCenter;
        dst.Configuration[config+"Outgoing:0:TargetAccountId"]=Source;
        Assert.Equal(HttpStatusCode.Conflict,(await Export(t,"record",Source,SourceCenter)).StatusCode);
        // Equivalent same-account-id mapping is still explicit and destination-specific.
        using var sameExport=await Export(sSame,"same",Same);
        sameExport.EnsureSuccessStatusCode();var sameZip=await sameExport.Content.ReadAsByteArrayAsync();
        var samePreview=await Preview(await Send(tSame,"preview",sameZip));
        Assert.Equal(Same,samePreview.SourceAccountId);Assert.Equal(Same,samePreview.TargetAccountId);
        Assert.Equal(2,(await Preview(await Send(tSame,"import",sameZip,samePreview.PackageSha256,samePreview.CommitmentFingerprint,samePreview.PreviewToken))).RestorablePages);
        // Revoking trust stops new HTTP restores; history provenance remains owner-readable.
        dst.Configuration[config+"Incoming:0:SourcePublicKeyPem"]=wrongKey.ExportSubjectPublicKeyInfoPem();
        Assert.Equal(HttpStatusCode.Forbidden,(await Send(t,"import",zip,sha,preview.CommitmentFingerprint,preview.PreviewToken)).StatusCode);
        dst.Configuration["Training:EnablePrivateAnswerTransfers"]="false";
        Assert.Equal(HttpStatusCode.OK,(await t.GetAsync(Route+"/provenance/record/question")).StatusCode);
        Assert.Equal(HttpStatusCode.ServiceUnavailable,(await Send(t,"import",zip,sha,preview.CommitmentFingerprint,preview.PreviewToken)).StatusCode);
    }
}
