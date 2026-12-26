using System.Security.Cryptography;
using System.Text.Json;
using System.Text.Json.Nodes;
using Microsoft.EntityFrameworkCore;
using Npgsql;
using QBank.Server.Data;
using QBank.Server.Data.Entities;
using QBank.Server.Domain;
using QBank.Server.Storage;
using Xunit;

namespace QBank.Server.ContractTests;

public sealed class StudyPgPhysicalBackupFactAttribute : FactAttribute
{
    public StudyPgPhysicalBackupFactAttribute()
    {
        if(Environment.GetEnvironmentVariable("QBANK_STUDY_TEST_PG_PHYSICAL")!="1"||
           string.IsNullOrWhiteSpace(Environment.GetEnvironmentVariable("QBANK_STUDY_TEST_POSTGRES"))||
           string.IsNullOrWhiteSpace(Environment.GetEnvironmentVariable("QBANK_STUDY_TEST_PG_DUMP"))||
           string.IsNullOrWhiteSpace(Environment.GetEnvironmentVariable("QBANK_STUDY_TEST_PG_RESTORE")))
            Skip="需要显式配置独立 PostgreSQL QA 物理备份环境";
    }
}

public sealed class StudyKeyBackupTests
{
    static async Task<(byte[] Key,string Gid,JsonElement Payload,string Generation,long Head)> Seed(QBankDbContext db)
    {
        DatabaseSetup.Initialize(db);
        var account=new Account{Id="backup-proof-owner",Identifier="backup-proof-owner"};
        db.Accounts.Add(account);await db.SaveChangesAsync();
        var key=await StudyContrastKeyStore.LoadAsync(db);
        var generation=await StudyRestoreGeneration.LoadAsync(db);
        Assert.Equal(generation,await StudyRestoreGeneration.LoadAsync(db));
        var document=JsonNode.Parse("""
        {"words":[{"id":1,"text":"甲词","category":"word","tag":"对比辨析·样例","meaning":"甲义"},
                  {"id":2,"text":"乙词","category":"word","tag":"对比辨析·样例","meaning":"乙义"}]}
        """)!.AsObject();
        var content=StudyContrastContent.ProjectLegacy(StudyContrastProof.SpaceId(key),account.Id,3,document);
        var group=content.Groups.Single();
        var signed=StudyContrastProof.AttachProofs(key,account.Id,new("legacy",3,"ready",
            [new(group,[],false)],0)).Groups.Single();
        var member=signed.Group.Members[0];
        var payload=JsonSerializer.SerializeToElement(new{schemaVersion=1,finishedAt=DateTimeOffset.UtcNow.ToUnixTimeMilliseconds(),
            source=group.Source,groupGid=group.GroupGid,contentRev=group.ContentRev,contentHash=group.ContentHash,items=new[]{
                new{itemId=Guid.NewGuid().ToString(),wordId=member.WordId,mode="self-assessment",
                    correctId=(string?)null,selectedId=(string?)null,durationMs=1000,snapshot=new{
                        word=member.Word,reveal=member,value="known",proof=signed.MemberProofs![member.WordId]}}
            }},JsonSerializerOptions.Web);
        var gid=Guid.NewGuid().ToString();
        await using var tx=await db.Database.BeginTransactionAsync();
        await StudySync.LockOwnerAsync(db,account.Id);
        var created=await ContrastSync.Apply(db,account,0,gid,"upsert",0,payload,"qa",DateTimeOffset.UtcNow.ToUnixTimeMilliseconds());
        Assert.Equal("applied",created.Status);
        await tx.CommitAsync();
        return (key,gid,payload,generation,await db.Changes.Where(c=>c.AccountId==account.Id&&c.Entity=="contrast_session").MaxAsync(c=>c.Seq));
    }
    static async Task Verify(QBankDbContext db,(byte[] Key,string Gid,JsonElement Payload,string Generation,long Head) expected)
    {
        DatabaseSetup.Initialize(db);
        var restoredKey=await StudyContrastKeyStore.LoadAsync(db);
        var newGeneration=await StudyRestoreGeneration.LoadAsync(db);
        Assert.NotEqual(expected.Generation,newGeneration);Assert.Equal(newGeneration,await StudyRestoreGeneration.LoadAsync(db));
        Assert.Equal(expected.Head,await db.Changes.Where(c=>c.AccountId=="backup-proof-owner"&&c.Entity=="contrast_session").MaxAsync(c=>c.Seq));
        Assert.True(CryptographicOperations.FixedTimeEquals(expected.Key,restoredKey),"restored HMAC key changed");
        Assert.True(StudyContrastProof.VerifySession(restoredKey,"backup-proof-owner",expected.Payload));
        var row=await db.ContrastSessions.AsNoTracking().SingleAsync();
        Assert.Equal(expected.Gid,row.Gid);Assert.Equal(1,row.Rev);
        Assert.True(JsonElement.DeepEquals(JsonSerializer.Deserialize<JsonElement>(row.PayloadJson),expected.Payload));
        // A completion which was offline at backup time uses the same previous proof after restore.
        var account=await db.Accounts.SingleAsync();
        var offlineGid=Guid.NewGuid().ToString();
        await using var tx=await db.Database.BeginTransactionAsync();
        await StudySync.LockOwnerAsync(db,account.Id);
        Assert.Equal("applied",(await ContrastSync.Apply(db,account,0,offlineGid,"upsert",0,expected.Payload,"qa",DateTimeOffset.UtcNow.ToUnixTimeMilliseconds())).Status);
        Assert.Equal(2,await db.ContrastSessions.CountAsync());
        await tx.CommitAsync();
    }

    [Fact]
    public async Task Sqlite_full_restore_preserves_M5_signature_and_offline_completion()
    {
        var temp=Directory.CreateTempSubdirectory("fenbi-m5-key-backup-");
        try
        {
            QBankDbContext Open(string path)=>new(new DbContextOptionsBuilder<QBankDbContext>()
                .UseSqlite($"Data Source={path};Pooling=False").Options);
            var archive=Path.Combine(temp.FullName,"key-backup.zip");
            (byte[] Key,string Gid,JsonElement Payload,string Generation,long Head) expected;
            await using(var source=Open(Path.Combine(temp.FullName,"source.sqlite")))
            {
                expected=await Seed(source);
                await FullBackup.CreateAsync(source,temp.FullName,archive,"");
            }
            var destination=Path.Combine(temp.FullName,"restored");
            await FullBackup.RestoreAsync(archive,destination,"sqlite");
            await using var restored=Open(Path.Combine(destination,"qbank.sqlite"));
            await Verify(restored,expected);
        }
        finally{temp.Delete(true);}
    }

    [StudyPgPhysicalBackupFact]
    public async Task Postgres_full_restore_preserves_M5_signature_and_offline_completion()
    {
        var admin=new NpgsqlConnectionStringBuilder(Environment.GetEnvironmentVariable("QBANK_STUDY_TEST_POSTGRES")){Pooling=false};
        var sourceName="m5proof_src_"+Guid.NewGuid().ToString("N");
        var targetName="m5proof_dst_"+Guid.NewGuid().ToString("N");
        var temp=Directory.CreateTempSubdirectory("fenbi-m5-key-pg-backup-");
        await using var control=new NpgsqlConnection(admin.ConnectionString);
        await control.OpenAsync();
        async Task Exec(string sql){await using var cmd=new NpgsqlCommand(sql,control);await cmd.ExecuteNonQueryAsync();}
        var sourceCreated=false;var targetCreated=false;
        try
        {
            await Exec($"CREATE DATABASE {sourceName} TEMPLATE template0");sourceCreated=true;
            await Exec($"CREATE DATABASE {targetName} TEMPLATE template0");targetCreated=true;
            string Conn(string database)=>new NpgsqlConnectionStringBuilder(admin.ConnectionString){Database=database,SearchPath="public",Pooling=false}.ConnectionString;
            QBankDbContext Open(string database)=>new(new DbContextOptionsBuilder<QBankDbContext>().UseNpgsql(Conn(database)).Options);
            var archive=Path.Combine(temp.FullName,"key-backup.zip");
            (byte[] Key,string Gid,JsonElement Payload,string Generation,long Head) expected;
            await using(var source=Open(sourceName))
            {
                expected=await Seed(source);
                await FullBackup.CreateAsync(source,temp.FullName,archive,Environment.GetEnvironmentVariable("QBANK_STUDY_TEST_PG_DUMP")!);
            }
            await FullBackup.RestoreAsync(archive,Path.Combine(temp.FullName,"restored"),"postgresql",
                Conn(targetName),Environment.GetEnvironmentVariable("QBANK_STUDY_TEST_PG_RESTORE")!);
            await using var restored=Open(targetName);
            await Verify(restored,expected);
        }
        finally
        {
            if(targetCreated)await Exec($"DROP DATABASE {targetName} WITH (FORCE)");
            if(sourceCreated)await Exec($"DROP DATABASE {sourceName} WITH (FORCE)");
            temp.Delete(true);
        }
    }
}
