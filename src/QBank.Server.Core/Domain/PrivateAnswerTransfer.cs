using System.Security.Cryptography;
using System.Text.Json;
using System.Text.Json.Serialization;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Configuration;
using QBank.Server.Grading;

namespace QBank.Server.Domain;

public sealed record PrivateAnswerTransferAttestation(int SchemaVersion,string ArchiveType,string SourceCenterId,
    string TargetCenterId,string TargetAccountId,string SigningKeyFingerprint,string RecordIdentityFingerprint,
    long SignedAt,PrivateAnswerArchive Archive);
public sealed record PrivateAnswerSignedEnvelope(int SchemaVersion,string ArchiveType,string PayloadBase64,string SignatureBase64);
public sealed record PrivateAnswerTransferPreview(string PackageSha256,string SourceCenterId,string SourceAccountId,
    string TargetCenterId,string TargetAccountId,string SigningKeyFingerprint,string RecordGid,string QuestionGid,
    string CommitmentFingerprint,int ExpectedPages,int[] MissingPages,int PageCount,long TotalBytes,
    int RestorablePages,int ExistingPages,bool IntroducesCommitment,IReadOnlyList<PrivateAnswerPageMetadata> Pages,string? PreviewToken=null,long PreviewExpiresAt=0);

/// <summary>Offline signed transfer across independently configured centers. Never creates answers or historical submissions.</summary>
public static class PrivateAnswerTransfer
{
    public const string ArchiveType="fenbi-private-answer-transfer";
    public const int SchemaVersion=2;
    internal const string ConfigRoot="Training:PrivateOriginalTransfer";
    private static readonly JsonSerializerOptions Json=new(JsonSerializerOptions.Web)
    {UnmappedMemberHandling=JsonUnmappedMemberHandling.Disallow,MaxDepth=16};
    private static PrivatePageException Trust()=>new(403,"PRIVATE_TRANSFER_NOT_TRUSTED","源中心公钥、账号映射或目标中心未获预先信任");
    private static PrivatePageException Invalid()=>new(400,"PRIVATE_TRANSFER_INVALID","无效的签名私有原稿交换包");
    private static PrivatePageException Conflict()=>new(409,"PRIVATE_TRANSFER_BINDING_CONFLICT","目标历史记录、冻结题面/答案或原稿状态不一致；未导入");
    public sealed record Parsed(PrivateAnswerTransferAttestation Attestation,PrivateAnswerPackage.Parsed Package,
        string PayloadBase64,string SignatureBase64,string PublicKeyPem,string CommitmentFingerprint);

    internal static string Center(IConfiguration config)
    {
        var c=config[$"{ConfigRoot}:CenterId"];
        if(!ValidIdentity(c))throw Trust();
        return c!;
    }
    // Exact ordinal identities, deliberately no normalization or auto-match by a display name.
    internal static bool ValidIdentity(string? id)=>id is {Length:>0 and <=160}&&id.All(c=>char.IsAsciiLetterOrDigit(c)||c is '-' or '_' or '.');
    internal static string KeyFingerprint(ECDsa key)=>PrivateAnswerPages.Fingerprint(key.ExportSubjectPublicKeyInfo());
    internal static void RequireP256(ECDsa key)
    {
        if(key.KeySize!=256||key.ExportParameters(false).Curve.Oid.Value!="1.2.840.10045.3.1.7")throw Trust();
    }
    internal static IConfigurationSection ExactOutgoing(IConfiguration config,string owner,string targetCenter,string targetOwner)
    {
        var matches=config.GetSection($"{ConfigRoot}:Outgoing").GetChildren().Where(c=>
            c["SourceAccountId"]==owner&&c["TargetCenterId"]==targetCenter).ToArray();
        if(!ValidIdentity(owner)||!ValidIdentity(targetCenter)||!ValidIdentity(targetOwner)||
           matches.Length!=1||matches[0]["TargetAccountId"]!=targetOwner||
           config.GetSection($"{ConfigRoot}:Outgoing").GetChildren().Count(c=>c["TargetCenterId"]==targetCenter&&c["TargetAccountId"]==targetOwner)!=1)
            throw Trust();
        return matches[0];
    }
    private static IConfigurationSection ExactIncoming(IConfiguration config,PrivateAnswerTransferAttestation a,string owner)=>
        ExactIncoming(config,a.SourceCenterId,a.Archive.AccountId,a.TargetCenterId,a.TargetAccountId,owner);
    internal static IConfigurationSection ExactIncoming(IConfiguration config,string sourceCenter,string sourceAccount,string targetCenter,string targetAccount,string owner)
    {
        var all=config.GetSection($"{ConfigRoot}:Incoming").GetChildren().ToArray();
        var matches=all.Where(c=>c["SourceCenterId"]==sourceCenter&&c["SourceAccountId"]==sourceAccount).ToArray();
        if(!ValidIdentity(sourceCenter)||!ValidIdentity(sourceAccount)||!ValidIdentity(owner)||
           targetCenter!=Center(config)||targetCenter==sourceCenter||targetAccount!=owner||
           matches.Length!=1||matches[0]["TargetAccountId"]!=owner||
           all.Count(c=>c["SourceCenterId"]==sourceCenter&&c["TargetAccountId"]==owner)!=1)throw Trust();
        return matches[0];
    }

    /// <summary>Immutable record/snapshot identity excludes account mapping, display labels, scoring and review revisions.</summary>
    private static async Task<(RecordRow Record,RecordAnswerRow Answer,string Fingerprint,string SnapshotFingerprint,bool Managed)> IdentityAsync(
        QBankDbContext db,string owner,string recordGid,string questionGid,CancellationToken ct)
    {
        var (record,snapshot)=await PrivateAnswerPages.Resolve(db,owner,recordGid,questionGid,ct);
        if(record.Status!=SessionContract.RecordStatusDone)throw Conflict();
        var answer=await db.RecordAnswers.AsNoTracking().SingleOrDefaultAsync(x=>x.RecordGid==recordGid&&x.QuestionGid==questionGid,ct);
        if(answer is null||answer.Position!=snapshot.Position)throw Conflict();
        if(await MathTimedReceipt.IsManagedAsync(db,owner,recordGid))throw Conflict();
        var managed=await db.EssayAttempts.AsNoTracking().SingleOrDefaultAsync(x=>x.AccountId==owner&&x.RecordGid==recordGid,ct);
        var fingerprint=PrivateAnswerPages.Fingerprint(JsonSerializer.SerializeToUtf8Bytes(new
        {
            record.Gid,record.PaperGid,record.Mode,record.Scope,record.SessionMode,record.SourceType,record.SourceKey,record.Preset,
            record.StartedAt,record.SubmittedAt,record.DurationSec,record.SubmissionId,record.ClientSessionId,record.FullScore,answer.Full,
            record.ContentFingerprint,record.SettingsJson,record.SelectionJson,
            snapshot.QuestionGid,snapshot.Position,snapshot.SchemaVersion,snapshot.SourceQuestionRev,snapshot.FrozenAt,
            SnapshotFingerprint=PrivateAnswerPages.SnapshotFingerprint(snapshot),
            AnswerFingerprint=PrivateAnswerPages.AnswerFingerprint(answer),
            Authority=managed is null?null:new {managed.ClientStartId,managed.PaperGid,managed.ConfigRevision,managed.ConfigHash,managed.Mode,
                managed.SelectionJson,managed.RequestHash,managed.StartedAt,managed.DeadlineAt,managed.State,managed.LockedAt,managed.LockReason,managed.Revision}
        },Json));
        return(record,answer,fingerprint,PrivateAnswerPages.SnapshotFingerprint(snapshot),managed is not null);
    }

    public static async Task<byte[]> ExportAsync(QBankDbContext db,IConfiguration config,string owner,string recordGid,string questionGid,
        string targetCenter,string targetOwner,long now,CancellationToken ct)
    {
        var center=Center(config);
        if(center==targetCenter)throw Trust();
        ExactOutgoing(config,owner,targetCenter,targetOwner);
        // Never re-attest a commitment originally introduced by another center.
        if(await db.PrivateAnswerTransferReceipts.AsNoTracking().AnyAsync(x=>x.AccountId==owner&&x.RecordGid==recordGid&&
            x.QuestionGid==questionGid&&x.IntroducedCommitment!=0,ct))throw Conflict();
        var identity=await IdentityAsync(db,owner,recordGid,questionGid,ct);
        var frozen=await PrivateAnswerPages.GetFrozenManifestAsync(db,owner,recordGid,questionGid,ct);
        if(frozen is null||frozen.Pages.Count==0||frozen.FrozenAt>now)throw Conflict();
        var pages=await PrivateAnswerPages.LoadFrozenContentAsync(db,owner,recordGid,questionGid,frozen,ct)??throw Conflict();
        using var key=ECDsa.Create();
        try
        {
            var pem=config[$"{ConfigRoot}:SigningPrivateKeyPem"];
            if(string.IsNullOrWhiteSpace(pem)||pem.Length>4096)throw Trust();
            key.ImportFromPem(pem);
            RequireP256(key);
            var a=new PrivateAnswerTransferAttestation(SchemaVersion,ArchiveType,center,targetCenter,targetOwner,
                KeyFingerprint(key),identity.Fingerprint,now,new(PrivateAnswerPackage.SchemaVersion,PrivateAnswerPackage.ArchiveType,
                    owner,recordGid,questionGid,frozen));
            var payload=JsonSerializer.SerializeToUtf8Bytes(a,Json);
            var signature=key.SignData(payload,HashAlgorithmName.SHA256,DSASignatureFormat.IeeeP1363FixedFieldConcatenation);
            var envelope=JsonSerializer.SerializeToUtf8Bytes(new PrivateAnswerSignedEnvelope(SchemaVersion,ArchiveType,
                Convert.ToBase64String(payload),Convert.ToBase64String(signature)),Json);
            return await PrivateAnswerPackage.CreateAsync(envelope,pages,ct);
        }
        catch(CryptographicException){throw Trust();}
        catch(ArgumentException){throw Trust();}
    }

    public static async Task<Parsed> ParseAsync(byte[] bytes,IConfiguration config,string owner,long now,CancellationToken ct)
    {
        PrivateAnswerTransferAttestation? attestation=null;
        PrivateAnswerSignedEnvelope? wrapper=null;
        string? publicPem=null;
        var package=await PrivateAnswerPackage.ParseAsync(bytes,manifest=>
        {
            try
            {
                wrapper=JsonSerializer.Deserialize<PrivateAnswerSignedEnvelope>(manifest,Json)??throw Invalid();
                if(wrapper.SchemaVersion!=SchemaVersion||wrapper.ArchiveType!=ArchiveType||
                  wrapper.PayloadBase64 is not {Length:>0 and <=60000}||wrapper.SignatureBase64 is not {Length:88})throw Invalid();
                var payload=Convert.FromBase64String(wrapper.PayloadBase64);
                var sig=Convert.FromBase64String(wrapper.SignatureBase64);
                if(sig.Length!=64)throw Invalid();
                using(var doc=JsonDocument.Parse(payload,new(){MaxDepth=16}))PrivateAnswerPackage.CheckUniqueProperties(doc.RootElement);
                var a=JsonSerializer.Deserialize<PrivateAnswerTransferAttestation>(payload,Json)??throw Invalid();
                if(a.SchemaVersion!=SchemaVersion||a.ArchiveType!=ArchiveType||a.Archive is null||
                   a.Archive.Frozen is null||!PrivateAnswerPackage.ValidHash(a.RecordIdentityFingerprint)||
                   !PrivateAnswerPackage.ValidHash(a.SigningKeyFingerprint)||a.SignedAt<a.Archive.Frozen.FrozenAt||
                   a.SignedAt<=0||a.SignedAt>now+300_000)throw Invalid();
                var trust=ExactIncoming(config,a,owner);
                var pem=trust["SourcePublicKeyPem"];
                if(pem is not {Length:>0 and <=4096}||!pem.Contains("-----BEGIN PUBLIC KEY-----",StringComparison.Ordinal)||
                   pem.Contains("PRIVATE KEY",StringComparison.Ordinal))throw Trust();
                using var key=ECDsa.Create();
                key.ImportFromPem(pem);
                RequireP256(key);
                if(KeyFingerprint(key)!=a.SigningKeyFingerprint||!key.VerifyData(payload,sig,HashAlgorithmName.SHA256,
                    DSASignatureFormat.IeeeP1363FixedFieldConcatenation))throw Trust();
                attestation=a;publicPem=key.ExportSubjectPublicKeyInfoPem();
                return a.Archive;
            }
            catch(FormatException){throw Invalid();}
            catch(CryptographicException){throw Trust();}
            catch(ArgumentException){throw Trust();}
        },ct);
        var a=attestation??throw Invalid();
        var fingerprint=PrivateAnswerPages.Fingerprint(JsonSerializer.SerializeToUtf8Bytes(a with {SignedAt=0},Json));
        return new(a,package,wrapper!.PayloadBase64,wrapper.SignatureBase64,publicPem!,fingerprint);
    }

    /// <summary>Caller holds owner/restore lock and transaction; no record, answer or score changes are permitted.</summary>
    public static async Task<PrivateAnswerTransferPreview> ImportAsync(QBankDbContext db,IConfiguration config,string owner,Parsed parsed,bool commit,long now,CancellationToken ct)
    {
        var a=parsed.Attestation;
        var trust=ExactIncoming(config,a,owner); // Re-read both mapping and pinned key before the actual write.
        try
        {
            using var key=ECDsa.Create();
            var pem=trust["SourcePublicKeyPem"];
            if(pem is not {Length:>0 and <=4096}||!pem.Contains("-----BEGIN PUBLIC KEY-----",StringComparison.Ordinal)||
               pem.Contains("PRIVATE KEY",StringComparison.Ordinal))throw Trust();
            key.ImportFromPem(pem);RequireP256(key);
            if(KeyFingerprint(key)!=a.SigningKeyFingerprint)throw Trust();
        }
        catch(CryptographicException){throw Trust();}
        catch(ArgumentException){throw Trust();}
        var p=parsed.Package;var archived=a.Archive;var frozen=archived.Frozen;
        var identity=await IdentityAsync(db,owner,archived.RecordGid,archived.QuestionGid,ct);
        if(identity.Fingerprint!=a.RecordIdentityFingerprint||identity.SnapshotFingerprint!=frozen.QuestionFingerprint||identity.Answer.Rev<frozen.FrozenAnswerRev||
           PrivateAnswerPages.AnswerFingerprint(identity.Answer)!=frozen.AnswerFingerprint)throw Conflict();
        var receipt=await db.PrivateAnswerTransferReceipts.AsNoTracking().SingleOrDefaultAsync(x=>x.AccountId==owner&&
            x.RecordGid==archived.RecordGid&&x.QuestionGid==archived.QuestionGid,ct);
        if(receipt is not null&&(receipt.CommitmentFingerprint!=parsed.CommitmentFingerprint||
            receipt.SourceCenterId!=a.SourceCenterId||receipt.SourceAccountId!=archived.AccountId||
            receipt.SourceKeyFingerprint!=a.SigningKeyFingerprint||receipt.TargetCenterId!=a.TargetCenterId))throw Conflict();

        bool introduce=!await db.PrivateAnswerPageSets.AsNoTracking().AnyAsync(x=>x.AccountId==owner&&x.RecordGid==archived.RecordGid&&
            x.QuestionGid==archived.QuestionGid,ct);
        int restore,existing;
        if(!introduce)
        {
            var target=p with {Manifest=archived with {AccountId=owner}};
            var result=await PrivateAnswerPackage.RestoreAsync(db,owner,target,commit,ct);
            restore=result.RestorablePages;existing=result.ExistingPages;
        }
        else
        {
            // Never retroactively attach a new commitment to an authoritative timed attempt.
            // A previously completed/confirmed subjective score or real pending review is required; old automatic
            // zero or self-scoring is not an acceptable target for a newly introduced image-only answer.
            var answer=identity.Answer;
            var safeReview=(answer.ReviewStatus==GradingReviewStatus.Confirmed&&answer.GradingSource is ("human" or "server_confirmed")&&answer.PendingReview==0)||
                (answer.ReviewStatus==GradingReviewStatus.PendingReview&&answer.PendingReview==1&&answer.Earned==0&&answer.Correct==0&&answer.Partial==0);
            if(identity.Managed||!PrivateAnswerPages.AllowsImageReceipt(identity.Record)||!safeReview||receipt is not null||
                !double.IsFinite(answer.Earned)||!double.IsFinite(answer.Full)||answer.Full<=0||answer.Earned<0||answer.Earned>answer.Full)
                throw Conflict();
            var ownerRows=db.PrivateAnswerPages.AsNoTracking().Where(x=>x.AccountId==owner);
            var attempt=ownerRows.Where(x=>x.RecordGid==archived.RecordGid);
            var addedBytes=frozen.Pages.Sum(x=>x.ByteLength);
            if(await attempt.CountAsync(ct)+p.Pages.Count>PrivateAnswerPages.MaxReceiptRowsPerAttempt||
               await ownerRows.CountAsync(ct)+p.Pages.Count>PrivateAnswerPages.MaxReceiptRowsPerOwner||
               await attempt.CountAsync(x=>x.RemovedAt==0,ct)+p.Pages.Count>PrivateAnswerPages.MaxPagesPerAttempt||
               (await attempt.Where(x=>x.RemovedAt==0).SumAsync(x=>(long?)x.ByteLength,ct)??0)+addedBytes>PrivateAnswerPages.MaxBytesPerAttempt||
               (await ownerRows.Where(x=>x.RemovedAt==0).SumAsync(x=>(long?)x.ByteLength,ct)??0)+addedBytes>PrivateAnswerPages.MaxBytesPerOwner)
                throw new PrivatePageException(413,"PRIVATE_TRANSFER_QUOTA","目标账号原稿配额不足");
            restore=p.Pages.Count;existing=0;
            if(commit)
            {
                db.PrivateAnswerPageSets.Add(new(){AccountId=owner,RecordGid=archived.RecordGid,QuestionGid=archived.QuestionGid,
                    Revision=frozen.Revision,ExpectedPages=frozen.ExpectedPages,FrozenAt=frozen.FrozenAt,FrozenAnswerRev=frozen.FrozenAnswerRev,
                    QuestionFingerprint=frozen.QuestionFingerprint,AnswerFingerprint=frozen.AnswerFingerprint,UpdatedAt=now});
                foreach(var item in p.Pages)
                {
                    var m=item.Metadata;
                    db.PrivateAnswerPages.Add(new(){AccountId=owner,RecordGid=archived.RecordGid,QuestionGid=archived.QuestionGid,
                        PageId=m.PageId,Order=m.Order,ContentType=m.ContentType,Sha256=m.Sha256,ByteLength=m.ByteLength,ReceivedAt=m.ReceivedAt,Original=item.Bytes});
                }
            }
        }
        if(commit&&receipt is null)
            db.PrivateAnswerTransferReceipts.Add(new(){AccountId=owner,RecordGid=archived.RecordGid,QuestionGid=archived.QuestionGid,
                SourceCenterId=a.SourceCenterId,SourceAccountId=archived.AccountId,SourceKeyFingerprint=a.SigningKeyFingerprint,
                TargetCenterId=a.TargetCenterId,CommitmentFingerprint=parsed.CommitmentFingerprint,PackageSha256=p.Sha256,
                SignedPayloadBase64=parsed.PayloadBase64,SignatureBase64=parsed.SignatureBase64,PublicKeyPem=parsed.PublicKeyPem,
                ImportedAt=now,IntroducedCommitment=introduce?1:0});
        if(commit)await db.SaveChangesAsync(ct);
        return new(p.Sha256,a.SourceCenterId,archived.AccountId,a.TargetCenterId,owner,a.SigningKeyFingerprint,archived.RecordGid,
            archived.QuestionGid,parsed.CommitmentFingerprint,frozen.ExpectedPages,frozen.MissingPages,frozen.Pages.Count,
            frozen.Pages.Sum(x=>x.ByteLength),restore,existing,introduce,frozen.Pages);
    }
}
