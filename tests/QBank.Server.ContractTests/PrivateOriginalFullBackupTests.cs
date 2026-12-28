using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Configuration;
using System.Security.Cryptography;
using Npgsql;
using QBank.Server.Data;
using QBank.Server.Data.Entities;
using QBank.Server.Domain;
using QBank.Server.Grading;
using QBank.Server.Storage;
using SkiaSharp;
using Xunit;

namespace QBank.Server.ContractTests;

public sealed class PrivateOriginalFullBackupTests
{
    private static byte[] Image(SKColor color)
    {
        using var bitmap=new SKBitmap(32,32);bitmap.Erase(color);
        using var data=bitmap.Encode(SKEncodedImageFormat.Png,100);
        return data.ToArray();
    }
    private static async Task<(byte[][] Originals,string Token,string Generation,PrivateAnswerTransferReceiptRow Provenance,int AnswerRev,int RecordRev)> Seed(QBankDbContext db)
    {
        DatabaseSetup.Initialize(db);
        db.Accounts.Add(new Account{Id="owner",Identifier="synthetic-backup"});
        db.Records.Add(new RecordRow{Gid="record",AccountId="owner",PaperGid="paper",Status="ongoing",SessionMode="practice",
            Rev=1,SettingsJson="""{"timingEnabled":false}""",FullScore=20});
        var q=new Question{Gid="question",PaperGid="paper",Type="subjective",Score=20,Stem="合成答题"};
        db.RecordItems.Add(new RecordItemRow{RecordGid="record",QuestionGid=q.Gid,Position=0});
        await RecordEvidence.FreezeQuestionAsync(db,"record",q,0,10);
        db.RecordAnswers.Add(new RecordAnswerRow{RecordGid="record",QuestionGid=q.Gid,Position=0,Full=20,Rev=1});
        await db.SaveChangesAsync();
        var images=new[]{Image(SKColors.Blue),Image(SKColors.Red)};
        var now=DateTimeOffset.UtcNow.ToUnixTimeMilliseconds();
        await using(var tx=await db.Database.BeginTransactionAsync())
        {
            await StudySync.LockOwnerAsync(db,"owner");
            var revision=0;
            for(int i=0;i<images.Length;i++)
            {
                Assert.True(await PrivateAnswerImage.ValidateAsync(images[i],"image/png",default));
                var manifest=await PrivateAnswerPages.UploadAsync(db,"owner","record","question",$"page-{i+1}",revision,i+1,images.Length,"image/png",images[i],now+i);
                revision=manifest.Revision;
                await db.SaveChangesAsync();
            }
            var record=await db.Records.SingleAsync();record.Status="done";record.SubmittedAt=now+3;
            await PrivateAnswerPages.FreezeRecordAsync(db,"owner",record,now+3,"qa");
            await db.SaveChangesAsync();
            await tx.CommitAsync();
        }
        var row=await db.RecordAnswers.SingleAsync();
        var result=await GradingService.ConfirmManualAsync(db,"owner","record","question",18,"合成复核",null,row.Rev,"owner",now+4);
        Assert.Null(result.Error);Assert.Equal(18,result.Answer!.Earned);
        var token=(await AiGradingAuthorization.IssueAsync(db,"owner","record-grading","old-authorization",now+5))!;
        // Real signed, pinned-key package restoration into an existing trusted commitment. The generated private
        // key lives only in this fixture's memory; the backup contains signature/payload/public key and no secret.
        using var signingKey=ECDsa.Create(ECCurve.NamedCurves.nistP256);
        const string config="Training:PrivateOriginalTransfer:";
        var sourceConfig=new ConfigurationBuilder().AddInMemoryCollection(new Dictionary<string,string?>
        {
            [config+"CenterId"]="backup-source",
            [config+"SigningPrivateKeyPem"]=signingKey.ExportPkcs8PrivateKeyPem(),
            [config+"Outgoing:0:SourceAccountId"]="owner",
            [config+"Outgoing:0:TargetCenterId"]="backup-target",
            [config+"Outgoing:0:TargetAccountId"]="owner"
        }).Build();
        var targetConfig=new ConfigurationBuilder().AddInMemoryCollection(new Dictionary<string,string?>
        {
            [config+"CenterId"]="backup-target",
            [config+"Incoming:0:SourceCenterId"]="backup-source",
            [config+"Incoming:0:SourceAccountId"]="owner",
            [config+"Incoming:0:TargetAccountId"]="owner",
            [config+"Incoming:0:SourcePublicKeyPem"]=signingKey.ExportSubjectPublicKeyInfoPem()
        }).Build();
        await using(var transferTx=await db.Database.BeginTransactionAsync())
        {
            await StudySync.LockOwnerAsync(db,"owner");
            var zip=await PrivateAnswerTransfer.ExportAsync(db,sourceConfig,"owner","record","question","backup-target","owner",now+6,default);
            var parsed=await PrivateAnswerTransfer.ParseAsync(zip,targetConfig,"owner",now+7,default);
            var restore=await PrivateAnswerTransfer.ImportAsync(db,targetConfig,"owner",parsed,true,now+8,default);
            Assert.Equal(2,restore.ExistingPages);Assert.False(restore.IntroducesCommitment);
            await transferTx.CommitAsync();
        }
        var receipt=await db.PrivateAnswerTransferReceipts.AsNoTracking().SingleAsync();
        var finalAnswer=await db.RecordAnswers.AsNoTracking().SingleAsync();
        var finalRecord=await db.Records.AsNoTracking().SingleAsync();
        return (images,token,await StudyRestoreGeneration.LoadAsync(db),receipt,finalAnswer.Rev,finalRecord.Rev);
    }
    private static async Task Verify(QBankDbContext db,(byte[][] Originals,string Token,string Generation,PrivateAnswerTransferReceiptRow Provenance,int AnswerRev,int RecordRev) expected)
    {
        Assert.NotEqual(expected.Generation,await StudyRestoreGeneration.LoadAsync(db));
        Assert.False(await AiGradingAuthorization.ConsumeAsync(db,"owner","record-grading","old-authorization",expected.Token,DateTimeOffset.UtcNow.ToUnixTimeMilliseconds()));
        var manifest=await PrivateAnswerPages.GetFrozenManifestAsync(db,"owner","record","question");
        Assert.NotNull(manifest);Assert.Equal(new[]{1,2},manifest!.Pages.Select(p=>p.Order));
        Assert.Empty(manifest.MissingPages);
        var originals=await PrivateAnswerPages.LoadFrozenContentAsync(db,"owner","record","question",manifest);
        Assert.NotNull(originals);
        Assert.Equal(expected.Originals[0],originals![0].Bytes);Assert.Equal(expected.Originals[1],originals[1].Bytes);
        Assert.Equal(18,(await db.RecordAnswers.SingleAsync()).Earned);
        Assert.Equal(18,(await db.Records.SingleAsync()).Score);
        Assert.Equal(expected.AnswerRev,(await db.RecordAnswers.SingleAsync()).Rev);
        Assert.Equal(expected.RecordRev,(await db.Records.SingleAsync()).Rev);
        var restoredOrigin=await db.PrivateAnswerTransferReceipts.AsNoTracking().SingleAsync();
        var originalOrigin=expected.Provenance;
        Assert.Equal(originalOrigin.AccountId,restoredOrigin.AccountId);
        Assert.Equal(originalOrigin.RecordGid,restoredOrigin.RecordGid);
        Assert.Equal(originalOrigin.QuestionGid,restoredOrigin.QuestionGid);
        Assert.Equal(originalOrigin.SourceCenterId,restoredOrigin.SourceCenterId);
        Assert.Equal(originalOrigin.SourceAccountId,restoredOrigin.SourceAccountId);
        Assert.Equal(originalOrigin.SourceKeyFingerprint,restoredOrigin.SourceKeyFingerprint);
        Assert.Equal(originalOrigin.TargetCenterId,restoredOrigin.TargetCenterId);
        Assert.Equal(originalOrigin.CommitmentFingerprint,restoredOrigin.CommitmentFingerprint);
        Assert.Equal(originalOrigin.PackageSha256,restoredOrigin.PackageSha256);
        Assert.Equal(originalOrigin.ImportedAt,restoredOrigin.ImportedAt);
        Assert.Equal(originalOrigin.IntroducedCommitment,restoredOrigin.IntroducedCommitment);
        Assert.Equal(originalOrigin.SignedPayloadBase64,restoredOrigin.SignedPayloadBase64);
        Assert.Equal(originalOrigin.SignatureBase64,restoredOrigin.SignatureBase64);
        Assert.Equal(originalOrigin.PublicKeyPem,restoredOrigin.PublicKeyPem);
        Assert.DoesNotContain("PRIVATE KEY",restoredOrigin.PublicKeyPem);
        using var originKey=ECDsa.Create();
        originKey.ImportFromPem(restoredOrigin.PublicKeyPem);
        Assert.Equal(restoredOrigin.SourceKeyFingerprint,PrivateAnswerPages.Fingerprint(originKey.ExportSubjectPublicKeyInfo()));
        Assert.True(originKey.VerifyData(Convert.FromBase64String(restoredOrigin.SignedPayloadBase64),
            Convert.FromBase64String(restoredOrigin.SignatureBase64),HashAlgorithmName.SHA256,DSASignatureFormat.IeeeP1363FixedFieldConcatenation));
        Assert.Empty(await db.MediaFiles.ToListAsync());
    }

    [Fact]
    public async Task SQLite_system_backup_preserves_ordered_private_originals_and_revokes_old_grant()
    {
        var temp=Directory.CreateTempSubdirectory("qbank-private-backup-");
        try
        {
            QBankDbContext Open(string path)=>new(new DbContextOptionsBuilder<QBankDbContext>().UseSqlite($"Data Source={path};Pooling=False").Options);
            var archive=Path.Combine(temp.FullName,"system.zip");
            (byte[][] Originals,string Token,string Generation,PrivateAnswerTransferReceiptRow Provenance,int AnswerRev,int RecordRev) expected;
            await using(var source=Open(Path.Combine(temp.FullName,"source.sqlite")))
            {expected=await Seed(source);await FullBackup.CreateAsync(source,temp.FullName,archive,"");}
            var destination=Path.Combine(temp.FullName,"restored");
            await FullBackup.RestoreAsync(archive,destination,"sqlite");
            await using var restored=Open(Path.Combine(destination,"qbank.sqlite"));await Verify(restored,expected);
        }
        finally{temp.Delete(true);}
    }

    [StudyPgPhysicalBackupFact]
    public async Task Postgres_system_backup_preserves_ordered_private_originals_and_revokes_old_grant()
    {
        var admin=new NpgsqlConnectionStringBuilder(Environment.GetEnvironmentVariable("QBANK_STUDY_TEST_POSTGRES")){Pooling=false};
        Assert.True(admin.Host is "127.0.0.1" or "localhost");
        var sourceName="privateqa_src_"+Guid.NewGuid().ToString("N");var targetName="privateqa_dst_"+Guid.NewGuid().ToString("N");
        var temp=Directory.CreateTempSubdirectory("qbank-private-pg-backup-");
        await using var control=new NpgsqlConnection(admin.ConnectionString);await control.OpenAsync();
        async Task Exec(string sql){await using var cmd=new NpgsqlCommand(sql,control);await cmd.ExecuteNonQueryAsync();}
        bool sourceCreated=false,targetCreated=false;
        try
        {
            await Exec($"CREATE DATABASE {sourceName} TEMPLATE template0");sourceCreated=true;
            await Exec($"CREATE DATABASE {targetName} TEMPLATE template0");targetCreated=true;
            string Conn(string database)=>new NpgsqlConnectionStringBuilder(admin.ConnectionString){Database=database,SearchPath="public",Pooling=false}.ConnectionString;
            QBankDbContext Open(string database)=>new(new DbContextOptionsBuilder<QBankDbContext>().UseNpgsql(Conn(database)).Options);
            var archive=Path.Combine(temp.FullName,"system.zip");
            (byte[][] Originals,string Token,string Generation,PrivateAnswerTransferReceiptRow Provenance,int AnswerRev,int RecordRev) expected;
            await using(var source=Open(sourceName))
            {expected=await Seed(source);await FullBackup.CreateAsync(source,temp.FullName,archive,Environment.GetEnvironmentVariable("QBANK_STUDY_TEST_PG_DUMP")!);}
            await FullBackup.RestoreAsync(archive,Path.Combine(temp.FullName,"restored"),"postgresql",Conn(targetName),Environment.GetEnvironmentVariable("QBANK_STUDY_TEST_PG_RESTORE")!);
            await using var restored=Open(targetName);await Verify(restored,expected);
        }
        finally
        {
            if(targetCreated)await Exec($"DROP DATABASE {targetName} WITH (FORCE)");
            if(sourceCreated)await Exec($"DROP DATABASE {sourceName} WITH (FORCE)");
            temp.Delete(true);
        }
    }
}
