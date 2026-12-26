using Microsoft.Data.Sqlite;
using Microsoft.EntityFrameworkCore;
using QBank.Server.Data;
using QBank.Server.Data.Entities;
using QBank.Server.Endpoints.Support;
using QBank.Server.Storage;
using Xunit;

namespace QBank.Server.ContractTests;

public sealed class StudyExportPreflightTests
{
    [Fact]
    public async Task Frozen_owner_refs_are_atomic_and_never_substitute_current_or_foreign()
    {
        await using var conn=new SqliteConnection("Data Source=:memory:");
        await conn.OpenAsync();
        var opts=new DbContextOptionsBuilder<QBankDbContext>().UseSqlite(conn).Options;
        await using var db=new QBankDbContext(opts);
        await db.Database.EnsureCreatedAsync();
        db.Accounts.AddRange(new Account{Id="a",Identifier="a"},new Account{Id="b",Identifier="b"});
        db.Records.AddRange(
            new RecordRow{Gid="r1",AccountId="a",Name="fixture",Status="done",Rev=2},
            new RecordRow{Gid="r2",AccountId="a",Name="fixture",Status="done",Rev=1},
            new RecordRow{Gid="foreign",AccountId="b",Name="fixture",Status="done",Rev=1});
        var f1=new string('a',64);var f2=new string('b',64);
        db.RecordQuestionSnapshots.AddRange(
            new RecordQuestionSnapshotRow{RecordGid="r1",QuestionGid="q",Position=0,SourceQuestionRev=1,ContentFingerprint=f1,
                ContentJson="""{"type":"single","stem":"原题版本一","options":["甲","乙"],"answer":"A","analysis":"隐藏解析甲","score":1}"""},
            new RecordQuestionSnapshotRow{RecordGid="r2",QuestionGid="q",Position=0,SourceQuestionRev=2,ContentFingerprint=f2,
                ContentJson="""{"type":"single","stem":"原题版本二","options":["甲","乙"],"answer":"B","analysis":"隐藏解析乙","score":1}"""},
            new RecordQuestionSnapshotRow{RecordGid="foreign",QuestionGid="q",Position=0,SourceQuestionRev=1,ContentFingerprint=f1,
                ContentJson="""{"type":"single","stem":"不可见题面","answer":"A","score":1}"""});
        await db.SaveChangesAsync();
        var root=Path.Combine(Path.GetTempPath(),"FenbiStudyExportPreflight-"+Guid.NewGuid());var media=new MediaStore(root);
        var r1=new StudyExportReference("r1",2,0,"q",1,f1);var r2=new StudyExportReference("r2",1,0,"q",2,f2);
        var preview=await StudyExportPreflight.FreezeHistoricalAsync(db,media,"a",[r2,r1],false);
        Assert.True(preview.Ready);Assert.Equal(new[]{"原题版本二","原题版本一"},preview.Paper!.Questions.Select(q=>q.Stem));
        Assert.All(preview.Paper.Questions,q=>{Assert.Empty(q.Answer);Assert.Empty(q.Analysis);});
        var foreign=await StudyExportPreflight.FreezeHistoricalAsync(db,media,"a",[r1,new("foreign",1,0,"q",1,f1)],true);
        Assert.False(foreign.Ready);Assert.Null(foreign.Paper);Assert.Empty(foreign.Images);Assert.Equal("REFERENCE_UNAVAILABLE",Assert.Single(foreign.Issues).Code);
        var stale=await StudyExportPreflight.FreezeHistoricalAsync(db,media,"a",[r1 with{RecordRev=1}],false);
        Assert.Equal("REVISION_CHANGED",Assert.Single(stale.Issues).Code);
        var missing=await StudyExportPreflight.FreezeHistoricalAsync(db,media,"a",[r1 with{Position=1}],false);
        Assert.Equal("SNAPSHOT_UNAVAILABLE",Assert.Single(missing.Issues).Code);
        var review=await StudyExportPreflight.FreezeHistoricalAsync(db,media,"a",[r1],true);
        Assert.True(review.Ready);Assert.Equal("A",review.Paper!.Questions.Single().Answer);
    }
    [Fact]
    public async Task Images_are_frozen_as_verified_owner_bytes_and_hidden_answer_assets_are_not_required()
    {
        await using var conn=new SqliteConnection("Data Source=:memory:");
        await conn.OpenAsync();
        var opts=new DbContextOptionsBuilder<QBankDbContext>().UseSqlite(conn).Options;
        await using var db=new QBankDbContext(opts);
        await db.Database.EnsureCreatedAsync();
        db.Accounts.AddRange(new Account{Id="a",Identifier="a"},new Account{Id="b",Identifier="b"});
        db.Records.Add(new RecordRow{Gid="r",AccountId="a",Name="fixture",Status="done",Rev=1});
        string fingerprint=new('a',64);
        db.RecordQuestionSnapshots.Add(new RecordQuestionSnapshotRow{
            RecordGid="r",QuestionGid="q",Position=0,SourceQuestionRev=1,ContentFingerprint=fingerprint,
            ContentJson="""{"type":"single","stem":"题面 ![](/v1/files/qa-image)","options":["甲","乙"],"answer":"A","analysis":"隐藏 ![](/v1/files/foreign-image)","score":1}"""});
        var root=Path.Combine(Path.GetTempPath(),"FenbiStudyExportMedia-"+Guid.NewGuid());
        var media=new MediaStore(root);
        // Small synthetic PNG; verify actual bytes rather than trusting metadata.
        byte[] bytes=Convert.FromBase64String("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aEHsAAAAASUVORK5CYII=");
        var sha=Convert.ToHexStringLower(System.Security.Cryptography.SHA256.HashData(bytes));
        await File.WriteAllBytesAsync(Path.Combine(root,"qa.png"),bytes);
        db.MediaFiles.AddRange(
            new MediaFile{Id="qa-image",AccountId="a",ContentType="image/png",Bytes=bytes.Length,Sha256=sha,StoragePath="qa.png"},
            new MediaFile{Id="foreign-image",AccountId="b",ContentType="image/png",Bytes=bytes.Length,Sha256=sha,StoragePath="qa.png"});
        await db.SaveChangesAsync();
        var r=new StudyExportReference("r",1,0,"q",1,fingerprint);
        var redo=await StudyExportPreflight.FreezeHistoricalAsync(db,media,"a",[r],false);
        Assert.True(redo.Ready);var frozen=Assert.Single(redo.Images);
        Assert.Equal(bytes,frozen.Bytes);Assert.Equal(sha,frozen.Sha256);
        Assert.DoesNotContain("foreign-image",redo.Paper!.Questions.Single().Analysis);
        var review=await StudyExportPreflight.FreezeHistoricalAsync(db,media,"a",[r],true);
        Assert.False(review.Ready);Assert.Equal("MEDIA_UNAVAILABLE",Assert.Single(review.Issues).Code);Assert.Empty(review.Images);
        await File.WriteAllBytesAsync(Path.Combine(root,"qa.png"),bytes.Select(x=>(byte)(x^1)).ToArray());
        var changed=await StudyExportPreflight.FreezeHistoricalAsync(db,media,"a",[r],false);
        Assert.False(changed.Ready);Assert.Equal("MEDIA_UNAVAILABLE",Assert.Single(changed.Issues).Code);
    }

    [Fact]
    public void Response_field_images_cannot_silently_bypass_frozen_media_preflight()
    {
        var source=new QBank.Rendering.StudyExportQuestion("r",0,1,new string('a',64),
            new QBank.Rendering.PaperSourceQuestion{Gid="q",Type="match",Stem="匹配",Score=1,
                ResponseJson="""{"lefts":[{"text":"![](/v1/files/qa-image)"}],"rights":[{"text":"右项"}]}"""},
            new Dictionary<string,string>());
        Assert.Throws<ArgumentException>(()=>QBank.Rendering.StudyExportProjection.CreatePaper([source],false));
    }
    [Fact]
    public void Ordinary_choice_with_json_null_response_is_valid_but_malformed_is_not()
    {
        var q=new QBank.Rendering.PaperSourceQuestion{Gid="q",Type="single",Stem="真实选择题",Score=1,OptionsJson="[\"A\",\"B\"]",ResponseJson="null"};
        var row=new QBank.Rendering.StudyExportQuestion("r",0,0,new string('a',64),q,new Dictionary<string,string>());
        Assert.Equal("{}",QBank.Rendering.StudyExportProjection.CreatePaper([row],false).Questions.Single().ResponseJson);
        Assert.Throws<ArgumentException>(()=>QBank.Rendering.StudyExportProjection.CreatePaper([row with{Question=q with{ResponseJson="[]"}}],false));
        Assert.Throws<ArgumentException>(()=>QBank.Rendering.StudyExportProjection.CreatePaper([row with{Question=q with{Type="match"}}],false));
    }
}
