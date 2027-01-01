using System.Security.Cryptography;
using System.Text.Json;
using Microsoft.EntityFrameworkCore;
using QBank.Server.Grading;

namespace QBank.Server.Domain;

public sealed record PrivateAnswerPageMetadata(string PageId,int Order,string Sha256,string ContentType,long ByteLength,long ReceivedAt);
public sealed record PrivateAnswerManifest(int Revision,int ExpectedPages,int[] MissingPages,long FrozenAt,int FrozenAnswerRev,
    string AnswerFingerprint,string QuestionFingerprint,IReadOnlyList<PrivateAnswerPageMetadata> Pages);
public sealed record PrivateAnswerPageContent(PrivateAnswerPageMetadata Metadata,byte[] Bytes);
public sealed record PrivatePagePlacement(string PageId,int Order);

public sealed class PrivatePageException(int status,string code,string message) : Exception(message)
{
    public int Status { get; } = status;
    public string Code { get; } = code;
}

/// <summary>
/// Originals remain separate from ordinary sync, media, and scoring JSON. Call mutation methods within
/// an owner-locked transaction, then commit. Whole-record submit and final answer writes use the same lock.
/// </summary>
public static class PrivateAnswerPages
{
    public const int MaxPagesPerAttempt=40;
    public const long MaxBytesPerAttempt=100L*1024*1024;
    public const long MaxBytesPerOwner=1024L*1024*1024;
    public const int MaxReceiptRowsPerAttempt=320;
    public const int MaxReceiptRowsPerOwner=8000;

    public static bool IsPageId(string? id) => id is {Length:>0 and <=160}
        && id.All(c=>char.IsAsciiLetterOrDigit(c)||c is '-' or '_');

    public static string Fingerprint(byte[] bytes)=>Convert.ToHexStringLower(SHA256.HashData(bytes));
    public static string AnswerFingerprint(RecordAnswerRow answer)=>Fingerprint(
        JsonSerializer.SerializeToUtf8Bytes(new {answer.UserAnswer,answer.AnswerStateJson},JsonSerializerOptions.Web));

    internal static string SnapshotFingerprint(RecordQuestionSnapshotRow snapshot)=>Fingerprint(
        System.Text.Encoding.UTF8.GetBytes(snapshot.ContentJson));
    private static PrivatePageException Missing()=>new(404,"NOT_FOUND","找不到该题作答原稿");
    private static PrivatePageException Conflict(string message)=>new(409,"PRIVATE_PAGES_CONFLICT",message);
    private static PrivatePageException Invalid(string message)=>new(400,"PRIVATE_PAGES_INVALID",message);

    /// <summary>Old timed/exam records have no trustworthy server deadline; fail closed until S2 supplies one.</summary>
    public static bool AllowsImageReceipt(RecordRow record)
    {
        if (record.SessionMode is not (SessionContract.SessionModePractice or SessionContract.SessionModeExam)) return false;
        try
        {
            using var doc=JsonDocument.Parse(record.SettingsJson);
            var root=doc.RootElement;
            if (root.ValueKind!=JsonValueKind.Object) return false;
            if (root.TryGetProperty("timingEnabled",out var timing)) return timing.ValueKind==JsonValueKind.False;
            return record.SessionMode==SessionContract.SessionModePractice&&
               (!root.TryGetProperty("durationMin",out var duration)||
                (duration.ValueKind==JsonValueKind.Number&&duration.TryGetDouble(out var minutes)&&minutes<=0));
        }
        catch (JsonException) {return false;}
    }

    // New S2 sessions carry an authoritative server clock; older timing metadata never grants upload permission.
    private static async Task<bool> CanReceiveAsync(QBankDbContext db,string owner,RecordRow record,long receivedAt)=>
        await MathTimedReceipt.CanReceiveAsync(db,owner,record.Gid,receivedAt)??await EssayAttemptClock.CanReceiveAsync(db,owner,record.Gid,receivedAt)??AllowsImageReceipt(record);

    internal static async Task<(RecordRow Record,RecordQuestionSnapshotRow Snapshot)> Resolve(QBankDbContext db,
        string owner,string recordGid,string questionGid,CancellationToken ct)
    {
        var record=await db.Records.AsNoTracking().SingleOrDefaultAsync(r=>r.AccountId==owner&&r.Gid==recordGid,ct)
            ??throw Missing();
        if (record.Status is not (SessionContract.RecordStatusOngoing or SessionContract.RecordStatusDone)) throw Missing();
        var item=await db.RecordItems.AsNoTracking().SingleOrDefaultAsync(r=>r.RecordGid==recordGid&&r.QuestionGid==questionGid,ct)
            ??throw Missing();
        var snapshot=await db.RecordQuestionSnapshots.AsNoTracking().SingleOrDefaultAsync(s=>s.RecordGid==recordGid&&s.QuestionGid==questionGid,ct)
            ??throw Missing();
        if (snapshot.SchemaVersion!=RecordEvidence.SnapshotSchemaVersion || snapshot.Position!=item.Position
            || string.IsNullOrWhiteSpace(snapshot.ContentFingerprint)) throw Missing();
        try
        {
            using var doc=JsonDocument.Parse(snapshot.ContentJson);
            if (doc.RootElement.ValueKind!=JsonValueKind.Object
                || ServerGradingEngine.NormalizeQuestionType(Api.Text(doc.RootElement,"type"))!="subjective"
                || Api.Number(doc.RootElement,"score")<=0) throw Missing();
        }
        catch (JsonException) {throw Missing();}
        return (record,snapshot);
    }

    private static IQueryable<PrivateAnswerPageSetRow> Sets(QBankDbContext db,string a,string r,string q)=>
        db.PrivateAnswerPageSets.Where(x=>x.AccountId==a&&x.RecordGid==r&&x.QuestionGid==q);
    private static IQueryable<PrivateAnswerPageRow> Pages(QBankDbContext db,string a,string r,string q)=>
        db.PrivateAnswerPages.Where(x=>x.AccountId==a&&x.RecordGid==r&&x.QuestionGid==q&&x.RemovedAt==0);
    private static async Task<List<PrivateAnswerPageMetadata>> Metadata(QBankDbContext db,string a,string r,string q,CancellationToken ct)=>
        await Pages(db,a,r,q).AsNoTracking().OrderBy(x=>x.Order).ThenBy(x=>x.PageId)
            .Select(x=>new PrivateAnswerPageMetadata(x.PageId,x.Order,x.Sha256,x.ContentType,x.ByteLength,x.ReceivedAt)).ToListAsync(ct);
    private static PrivateAnswerManifest MakeManifest(PrivateAnswerPageSetRow set,IReadOnlyList<PrivateAnswerPageMetadata> pages)
    {
        if(set.ExpectedPages is <0 or >MaxPagesPerAttempt||set.Revision<=0||pages.Count>set.ExpectedPages||
           pages.Select(p=>p.Order).Distinct().Count()!=pages.Count||
           pages.Any(p=>p.Order<1||p.Order>set.ExpectedPages||!IsPageId(p.PageId)||p.Sha256.Length!=64||
               p.Sha256.Any(c=>!char.IsAsciiHexDigitLower(c))||p.ByteLength is <1 or >PrivateAnswerImage.MaximumBytes||
               p.ContentType is not ("image/png" or "image/jpeg")||p.ReceivedAt<=0||
               (set.FrozenAt>0&&p.ReceivedAt>set.FrozenAt)))
            throw Conflict("原稿清单已损坏");
        return new(set.Revision,set.ExpectedPages,Enumerable.Range(1,set.ExpectedPages).Except(pages.Select(p=>p.Order)).ToArray(),
            set.FrozenAt,set.FrozenAnswerRev,set.AnswerFingerprint,set.QuestionFingerprint,pages);
    }

    public static async Task<PrivateAnswerManifest> GetManifestAsync(QBankDbContext db,string owner,string recordGid,string questionGid,CancellationToken ct=default)
    {
        var (record,snapshot)=await Resolve(db,owner,recordGid,questionGid,ct);
        var set=await Sets(db,owner,recordGid,questionGid).AsNoTracking().SingleOrDefaultAsync(ct);
        if (set is null) return new(0,0,[],0,0,"",SnapshotFingerprint(snapshot),[]);
        if (set.QuestionFingerprint!=SnapshotFingerprint(snapshot)) throw Conflict("历史题面已变动");
        if (record.Status==SessionContract.RecordStatusDone && await GetFrozenManifestAsync(db,owner,recordGid,questionGid,ct) is null)
        {
            // Still show the metadata and missing-page status to the owner; never expose unbound raw bytes.
            if (set.FrozenAt<=0) throw Conflict("交卷原稿尚未冻结");
        }
        return MakeManifest(set,await Metadata(db,owner,recordGid,questionGid,ct));
    }

    public static async Task<PrivateAnswerManifest> UploadAsync(QBankDbContext db,string owner,string recordGid,string questionGid,
        string pageId,int baseRev,int order,int expectedPages,string contentType,byte[] bytes,long now,CancellationToken ct=default)
    {
        if (!IsPageId(pageId)||expectedPages is <1 or >MaxPagesPerAttempt||order<1||order>expectedPages||baseRev<0||
            bytes.Length is <1 or >PrivateAnswerImage.MaximumBytes||contentType is not ("image/png" or "image/jpeg")) throw Invalid("无效的图片编号、页序、总页数或类型");
        var (record,snapshot)=await Resolve(db,owner,recordGid,questionGid,ct);
        var set=await Sets(db,owner,recordGid,questionGid).SingleOrDefaultAsync(ct);
        var hash=Fingerprint(bytes);
        var prior=await db.PrivateAnswerPages.AsNoTracking()
            .Where(p=>p.AccountId==owner&&p.RecordGid==recordGid&&p.QuestionGid==questionGid&&p.PageId==pageId)
            .Select(p=>new{p.RemovedAt,p.Sha256,p.Order,p.ContentType,p.ByteLength}).SingleOrDefaultAsync(ct);
        if (prior is not null)
        {
            // Exact idempotent receipt replay; no mutation even after freeze or removal.
            if (prior.RemovedAt==0 && prior.Sha256==hash && prior.Order==order && prior.ContentType==contentType
                && prior.ByteLength==bytes.Length && set is not null && set.ExpectedPages==expectedPages)
                return MakeManifest(set,await Metadata(db,owner,recordGid,questionGid,ct));
            throw Conflict("图片编号已使用或页序已修改");
        }
        if (record.Status!=SessionContract.RecordStatusOngoing || set?.FrozenAt>0) throw Conflict("已经交卷，不再接收图片");
        var authority=await MathTimedReceipt.CanReceiveAsync(db,owner,record.Gid,now)??await EssayAttemptClock.CanReceiveAsync(db,owner,record.Gid,now);
        if(authority==false)throw new PrivatePageException(409,"PRIVATE_PAGES_DEADLINE","服务器截止时间已到或会话已锁定");
        if(authority is null&&!AllowsImageReceipt(record))throw new PrivatePageException(409,"PRIVATE_PAGES_TIMING_UNSUPPORTED","计时会话尚未接入服务端截止时间，不能收取图片");
        if ((set?.Revision??0)!=baseRev) throw Conflict("原稿版本已变动");
        if(await db.RecordAnswers.AsNoTracking().AnyAsync(a=>a.RecordGid==recordGid&&a.QuestionGid==questionGid&&a.ReviewStatus==GradingReviewStatus.Confirmed,ct))
            throw Conflict("题目已确认成绩，不能补收原稿");
        if (set is not null && set.QuestionFingerprint!=SnapshotFingerprint(snapshot)) throw Conflict("历史题面已变动");
        var active=await Metadata(db,owner,recordGid,questionGid,ct);
        if(active.Any(p=>p.Order==order||p.Order>expectedPages)) throw Conflict("页序占用或总页数小于已有页序");
        var attempt= db.PrivateAnswerPages.Where(p=>p.AccountId==owner&&p.RecordGid==recordGid);
        var account= db.PrivateAnswerPages.Where(p=>p.AccountId==owner);
        if(await attempt.CountAsync(ct)>=MaxReceiptRowsPerAttempt || await account.CountAsync(ct)>=MaxReceiptRowsPerOwner
           || await attempt.CountAsync(p=>p.RemovedAt==0,ct)>=MaxPagesPerAttempt
           || (await attempt.Where(p=>p.RemovedAt==0).SumAsync(p=>(long?)p.ByteLength,ct)??0)+bytes.Length>MaxBytesPerAttempt
           || (await account.Where(p=>p.RemovedAt==0).SumAsync(p=>(long?)p.ByteLength,ct)??0)+bytes.Length>MaxBytesPerOwner)
            throw new PrivatePageException(413,"PRIVATE_PAGES_QUOTA","原稿储存配额已满");
        if(set is null)
        {
            set=new(){AccountId=owner,RecordGid=recordGid,QuestionGid=questionGid,QuestionFingerprint=SnapshotFingerprint(snapshot)};
            db.PrivateAnswerPageSets.Add(set);
        }
        set.Revision++;set.ExpectedPages=expectedPages;set.UpdatedAt=now;
        db.PrivateAnswerPages.Add(new(){AccountId=owner,RecordGid=recordGid,QuestionGid=questionGid,PageId=pageId,
            Order=order,ContentType=contentType,Sha256=hash,ByteLength=bytes.Length,ReceivedAt=now,Original=bytes});
        await db.SaveChangesAsync(ct);
        return MakeManifest(set,await Metadata(db,owner,recordGid,questionGid,ct));
    }

    private static async Task<PrivateAnswerPageSetRow> RequireEditable(QBankDbContext db,string owner,string recordGid,string questionGid,int rev,long now,CancellationToken ct)
    {
        var (record,snapshot)=await Resolve(db,owner,recordGid,questionGid,ct);
        var set=await Sets(db,owner,recordGid,questionGid).SingleOrDefaultAsync(ct)??throw Missing();
        if(record.Status!=SessionContract.RecordStatusOngoing || set.FrozenAt>0 || !await CanReceiveAsync(db,owner,record,now)) throw Conflict("原稿已锁定");
        if(set.Revision!=rev || set.QuestionFingerprint!=SnapshotFingerprint(snapshot)) throw Conflict("原稿版本已变动");
        if(await db.RecordAnswers.AsNoTracking().AnyAsync(a=>a.RecordGid==recordGid&&a.QuestionGid==questionGid&&a.ReviewStatus==GradingReviewStatus.Confirmed,ct))
            throw Conflict("题目已确认成绩，不能修改原稿");
        return set;
    }

    public static async Task<PrivateAnswerManifest> RemoveAsync(QBankDbContext db,string owner,string recordGid,string questionGid,
        string pageId,int baseRev,long now,CancellationToken ct=default)
    {
        var set=await RequireEditable(db,owner,recordGid,questionGid,baseRev,now,ct);
        var deleted=await Pages(db,owner,recordGid,questionGid).Where(p=>p.PageId==pageId)
            .ExecuteUpdateAsync(s=>s.SetProperty(p=>p.RemovedAt,now).SetProperty(p=>p.Original,Array.Empty<byte>()),ct);
        if(deleted!=1) throw Missing();
        set.Revision++;set.UpdatedAt=now;
        await db.SaveChangesAsync(ct);
        return MakeManifest(set,await Metadata(db,owner,recordGid,questionGid,ct));
    }

    public static async Task<PrivateAnswerManifest> OrderAsync(QBankDbContext db,string owner,string recordGid,string questionGid,
        int baseRev,int expectedPages,IReadOnlyList<PrivatePagePlacement> placements,long now,CancellationToken ct=default)
    {
        if(expectedPages is <0 or >MaxPagesPerAttempt||placements.Count>expectedPages||
           placements.Any(p=>p is null||!IsPageId(p.PageId)||p.Order<1||p.Order>expectedPages)||
           placements.Select(p=>p.PageId).Distinct(StringComparer.Ordinal).Count()!=placements.Count||
           placements.Select(p=>p.Order).Distinct().Count()!=placements.Count) throw Invalid("无效的总页数或排序");
        var set=await RequireEditable(db,owner,recordGid,questionGid,baseRev,now,ct);
        var active=await Metadata(db,owner,recordGid,questionGid,ct);
        if(!active.Select(p=>p.PageId).ToHashSet(StringComparer.Ordinal).SetEquals(placements.Select(p=>p.PageId)))
            throw Conflict("排序必须保留所有尚有效的原稿页");
        foreach(var place in placements)
            await Pages(db,owner,recordGid,questionGid).Where(p=>p.PageId==place.PageId)
                .ExecuteUpdateAsync(s=>s.SetProperty(p=>p.Order,place.Order),ct);
        set.Revision++;set.UpdatedAt=now;set.ExpectedPages=expectedPages;
        await db.SaveChangesAsync(ct);
        return MakeManifest(set,await Metadata(db,owner,recordGid,questionGid,ct));
    }

    public static async Task<PrivateAnswerPageContent?> ReadPageAsync(QBankDbContext db,string owner,string recordGid,
        string questionGid,string pageId,CancellationToken ct=default)
    {
        var (record,snapshot)=await Resolve(db,owner,recordGid,questionGid,ct);
        var set=await Sets(db,owner,recordGid,questionGid).AsNoTracking().SingleOrDefaultAsync(ct);
        if(set is null || set.QuestionFingerprint!=SnapshotFingerprint(snapshot)) return null;
        if(record.Status==SessionContract.RecordStatusDone && await GetFrozenManifestAsync(db,owner,recordGid,questionGid,ct) is null) return null;
        var row=await Pages(db,owner,recordGid,questionGid).AsNoTracking().SingleOrDefaultAsync(p=>p.PageId==pageId,ct);
        if(row is null||row.Original.LongLength!=row.ByteLength||Fingerprint(row.Original)!=row.Sha256)return null;
        return new(new(row.PageId,row.Order,row.Sha256,row.ContentType,row.ByteLength,row.ReceivedAt),row.Original);
    }

    // Safe owner-scoped aggregate only. Never select original bytes, hashes or page identifiers in ordinary reports.
    public static IQueryable<PrivateAnswerPageRow> BoundPageQuery(QBankDbContext db,string owner)=>
        db.PrivateAnswerPages.AsNoTracking().Where(p=>p.AccountId==owner&&p.RemovedAt==0&&
            db.PrivateAnswerPageSets.Any(s=>s.AccountId==owner&&s.RecordGid==p.RecordGid&&s.QuestionGid==p.QuestionGid&&s.FrozenAt>0&&s.FrozenAnswerRev>0));

    /// <summary>Detect attached intent, including incomplete/invalid binding; never silently send only text.</summary>
    public static Task<bool> HasFrozenCollectionAsync(QBankDbContext db,string owner,string recordGid,string questionGid,CancellationToken ct=default)=>
        Sets(db,owner,recordGid,questionGid).AsNoTracking().AnyAsync(s=>s.ExpectedPages>0,ct);

    public static async Task<PrivateAnswerManifest?> GetFrozenManifestAsync(QBankDbContext db,string accountId,string recordGid,
        string questionGid,CancellationToken ct=default)
    {
        try
        {
            var (record,snapshot)=await Resolve(db,accountId,recordGid,questionGid,ct);
            if(record.Status!=SessionContract.RecordStatusDone)return null;
            var set=await Sets(db,accountId,recordGid,questionGid).AsNoTracking().SingleOrDefaultAsync(ct);
            var answer=await db.RecordAnswers.AsNoTracking().SingleOrDefaultAsync(a=>a.RecordGid==recordGid&&a.QuestionGid==questionGid,ct);
            if(set is null||set.FrozenAt<=0||set.FrozenAnswerRev<=0||answer is null||answer.Rev<set.FrozenAnswerRev
                ||set.AnswerFingerprint!=AnswerFingerprint(answer)||set.QuestionFingerprint!=SnapshotFingerprint(snapshot))return null;
            return MakeManifest(set,await Metadata(db,accountId,recordGid,questionGid,ct));
        }
        catch(PrivatePageException){return null;}
    }

    public static async Task<IReadOnlyList<PrivateAnswerPageContent>?> LoadFrozenContentAsync(QBankDbContext db,string accountId,string recordGid,
        string questionGid,PrivateAnswerManifest expected,CancellationToken ct=default)
    {
        var current=await GetFrozenManifestAsync(db,accountId,recordGid,questionGid,ct);
        if(current is null||current.Revision!=expected.Revision||current.FrozenAt!=expected.FrozenAt||current.FrozenAnswerRev!=expected.FrozenAnswerRev
            ||current.AnswerFingerprint!=expected.AnswerFingerprint||current.QuestionFingerprint!=expected.QuestionFingerprint
            ||current.ExpectedPages!=expected.ExpectedPages||!current.Pages.SequenceEqual(expected.Pages)||!current.MissingPages.SequenceEqual(expected.MissingPages))
            return null;
        if(current.Pages.Count>MaxPagesPerAttempt||current.Pages.Sum(p=>p.ByteLength)>MaxBytesPerAttempt)return null;
        var result=new List<PrivateAnswerPageContent>();
        foreach(var meta in current.Pages)
        {
            var bytes=await Pages(db,accountId,recordGid,questionGid).AsNoTracking().Where(p=>p.PageId==meta.PageId)
                .Select(p=>p.Original).SingleOrDefaultAsync(ct);
            if(bytes is null||bytes.LongLength!=meta.ByteLength||Fingerprint(bytes)!=meta.Sha256)return null;
            result.Add(new(meta,bytes));
        }
        // Detect a deletion, restore or binding change during individual binary reads.
        var latest=await GetFrozenManifestAsync(db,accountId,recordGid,questionGid,ct);
        if(latest is null||latest.Revision!=current.Revision||latest.AnswerFingerprint!=current.AnswerFingerprint||
            latest.QuestionFingerprint!=current.QuestionFingerprint||!latest.Pages.SequenceEqual(current.Pages))return null;
        return result;
    }

    public static Task<bool> HasCollectionAsync(QBankDbContext db,string accountId,string recordGid,CancellationToken ct=default)=>
        db.PrivateAnswerPageSets.AnyAsync(s=>s.AccountId==accountId&&s.RecordGid==recordGid,ct);

    /// <summary>Protect old clients from reopening/reclassifying a session with existing originals.</summary>
    public static async Task<bool> MayApplyRecordAsync(QBankDbContext db,string owner,RecordRow record,JsonElement payload,long now)
    {
        if(!await HasCollectionAsync(db,owner,record.Gid))return true;
        var candidate=new RecordRow{Gid=record.Gid,AccountId=owner,SessionMode=record.SessionMode,SettingsJson=record.SettingsJson,
            Status=record.Status,PaperGid=record.PaperGid};
        RecordStore.ApplyRecord(candidate,payload,now);
        return candidate.PaperGid==record.PaperGid && candidate.SessionMode==record.SessionMode
            && candidate.Status is SessionContract.RecordStatusOngoing or SessionContract.RecordStatusDone or SessionContract.RecordStatusAbandoned
            && (record.Status==SessionContract.RecordStatusOngoing || candidate.Status==record.Status)
            && (candidate.Status==SessionContract.RecordStatusAbandoned || AllowsImageReceipt(candidate));
    }

    /// <summary>Close all collections in the same transaction as authoritative record completion.</summary>
    public static async Task FreezeRecordAsync(QBankDbContext db,string owner,RecordRow record,long now,string deviceId)
    {
        var sets=await db.PrivateAnswerPageSets.Where(s=>s.AccountId==owner&&s.RecordGid==record.Gid&&s.FrozenAt==0).ToListAsync();
        foreach(var set in sets)
        {
            set.FrozenAt=now;set.UpdatedAt=now;set.Revision++;
            var answer=await db.RecordAnswers.SingleOrDefaultAsync(a=>a.RecordGid==record.Gid&&a.QuestionGid==set.QuestionGid);
            if(answer is not null)
            {
                var previousRev=answer.Rev;
                answer.Rev++;
                await BindAnswerAsync(db,owner,record,answer,now);
                if(set.FrozenAnswerRev>0)
                {
                    var gid=$"{record.Gid}:{answer.QuestionGid}";
                    Accounts.RecordChange(db,owner,"record_answer",gid,"upsert",answer.Rev,now);
                    SyncPush.RecordRevision(db,owner,"record_answer",gid,answer.Rev,RecordStore.ToDto(answer),deviceId,now);
                }
                else answer.Rev=previousRev;
            }
            if(await Pages(db,owner,record.Gid,set.QuestionGid).AnyAsync()) record.GradingStatus=SessionContract.GradingStatusPendingReview;
        }
    }

    /// <summary>Bind final answer text/state and accepted pages, independent of later grading revisions.</summary>
    public static async Task<bool> BindAnswerAsync(QBankDbContext db,string owner,RecordRow record,RecordAnswerRow answer,long now)
    {
        if(record.Status!=SessionContract.RecordStatusDone)return false;
        var set=await Sets(db,owner,record.Gid,answer.QuestionGid).SingleOrDefaultAsync();
        if(set is null||set.FrozenAt<=0||set.FrozenAnswerRev>0||set.ExpectedPages==0)return false;
        var snapshot=await db.RecordQuestionSnapshots.AsNoTracking().SingleOrDefaultAsync(s=>s.RecordGid==record.Gid&&s.QuestionGid==answer.QuestionGid);
        if(snapshot is null||set.QuestionFingerprint!=SnapshotFingerprint(snapshot)||snapshot.Position!=answer.Position)
            return false;
        set.FrozenAnswerRev=answer.Rev;set.AnswerFingerprint=AnswerFingerprint(answer);set.UpdatedAt=now;set.Revision++;
        var available=await Pages(db,owner,record.Gid,answer.QuestionGid).AnyAsync();
        if(!available)return true;
        if(answer.ReviewStatus!=GradingReviewStatus.Confirmed || answer.GradingSource is not ("human" or "server_confirmed"))
        {
            // A mixed answer or image-only answer can only receive an advisory suggestion, not automatic points.
            if(double.IsFinite(answer.Earned)&&answer.Earned>0)record.Score=Math.Max(0,record.Score-answer.Earned);
            using var doc=JsonDocument.Parse(snapshot.ContentJson);
            answer.Full=Api.Number(doc.RootElement,"score");
            answer.Earned=0;answer.Correct=0;answer.Partial=0;answer.Pending=0;answer.PendingReview=1;
            answer.ReviewStatus=GradingReviewStatus.PendingReview;answer.SelfEarned=null;answer.AiSuggestionJson=null;
            answer.GradingSource="server_auto";answer.GradingVersion="private-pages-review-v1";answer.UpdatedAt=now;
            record.GradingStatus=SessionContract.GradingStatusPendingReview;
        }
        return true;
    }

    public static Task<bool> HasQuestionCollectionAsync(QBankDbContext db,string owner,string recordGid,string questionGid)=>
        Sets(db,owner,recordGid,questionGid).AsNoTracking().AnyAsync(s=>s.ExpectedPages>0);

    public static bool SameBoundAnswer(RecordAnswerRow existing,JsonElement payload)
    {
        if(payload.TryGetProperty("userAnswer",out var user) &&
           (user.ValueKind!=JsonValueKind.String||user.GetString()!=existing.UserAnswer))return false;
        if(payload.TryGetProperty("position",out _) && Api.Int(payload,"position",existing.Position)!=existing.Position)return false;
        if(payload.TryGetProperty("answerStateJson",out _)||payload.TryGetProperty("answerState",out _))
        {
            var supplied=Api.JsonText(payload,"answerStateJson","answerState");
            if(supplied.Length>0 && supplied!=existing.AnswerStateJson)
            {
                try
                {
                    using var a=JsonDocument.Parse(supplied);
                    using var b=JsonDocument.Parse(existing.AnswerStateJson??"null");
                    if(!JsonElement.DeepEquals(a.RootElement,b.RootElement))return false;
                }
                catch(JsonException){return false;}
            }
        }
        return true;
    }

    // The record-answer stream may arrive immediately after the record itself. Keep the binding and
    // any corrected aggregate status in that same owner transaction; let ordinary record sync continue.
    public static async Task BindSyncedAnswerAsync(QBankDbContext db,string owner,RecordAnswerRow answer,long now,string deviceId)
    {
        if(!await HasFrozenCollectionAsync(db,owner,answer.RecordGid,answer.QuestionGid))return;
        var record=await db.Records.SingleOrDefaultAsync(r=>r.AccountId==owner&&r.Gid==answer.RecordGid);
        if(record is null)return;
        var score=record.Score;var status=record.GradingStatus;
        if(!await BindAnswerAsync(db,owner,record,answer,now))return;
        if(record.Score!=score||record.GradingStatus!=status)
        {
            record.Rev++;record.UpdatedAt=now;
            Accounts.RecordChange(db,owner,"record",record.Gid,"upsert",record.Rev,now);
            SyncPush.RecordRevision(db,owner,"record",record.Gid,record.Rev,RecordStore.ToDto(record),deviceId,now);
        }
    }

    public static Task<bool> IsBoundAsync(QBankDbContext db,string owner,string recordGid,string questionGid)=>
        Sets(db,owner,recordGid,questionGid).AsNoTracking().AnyAsync(s=>s.FrozenAt>0&&s.FrozenAnswerRev>0&&s.ExpectedPages>0);

    /// <summary>Old portable formats cannot carry private attachments; refuse the entire operation, not a partial copy.</summary>
    public static async Task<bool> RequiresPrivatePackageAsync(QBankDbContext db,string owner,IEnumerable<string>? recordGids=null,
        bool includeDeleted=false,CancellationToken ct=default)
    {
        var query=db.PrivateAnswerPageSets.AsNoTracking().Where(s=>s.AccountId==owner&&s.ExpectedPages>0);
        var attempts=db.EssayAttempts.AsNoTracking().Where(s=>s.AccountId==owner);
        var math=db.MathTimedAttempts.AsNoTracking().Where(s=>s.AccountId==owner);
        if(!includeDeleted)
        {
            query=query.Where(s=>db.Records.Any(r=>r.AccountId==owner&&r.Gid==s.RecordGid));
            attempts=attempts.Where(s=>db.Records.Any(r=>r.AccountId==owner&&r.Gid==s.RecordGid));
            math=math.Where(s=>db.Records.Any(r=>r.AccountId==owner&&r.Gid==s.RecordGid));
        }
        if(recordGids is null)return await query.AnyAsync(ct)||await attempts.AnyAsync(ct)||await math.AnyAsync(ct);
        foreach(var chunk in recordGids.Where(g=>!string.IsNullOrWhiteSpace(g)).Distinct(StringComparer.Ordinal).Chunk(500))
            if(await query.AnyAsync(s=>chunk.Contains(s.RecordGid),ct)||await attempts.AnyAsync(s=>chunk.Contains(s.RecordGid),ct)||await math.AnyAsync(s=>chunk.Contains(s.RecordGid),ct))return true;
        return false;
    }

    public static IResult PrivatePackageRequired()=>
        Api.Error(409,"PRIVATE_PAGES_PACKAGE_REQUIRED","记录包含私有答卷原稿或专用申论会话，旧格式无法完整迁移或恢复；原数据保留，请使用包含原稿的专用事务包或完整数据库备份");

    /// <summary>Recognize new metadata in an old portable envelope; raw bytes are never accepted through this format.</summary>
    public static bool ContainsPrivateMetadata(JsonElement value)
    {
        if(value.ValueKind==JsonValueKind.Array)return value.EnumerateArray().Any(ContainsPrivateMetadata);
        if(value.ValueKind!=JsonValueKind.Object)return false;
        foreach(var property in value.EnumerateObject())
        {
            var v=property.Value;
            if(property.NameEquals("hasPrivatePages")&&v.ValueKind==JsonValueKind.True)return true;
            if(property.Name is "privatePageCount" or "privateImageCount" && v.ValueKind==JsonValueKind.Number&&v.TryGetInt64(out var n)&&n>0)return true;
            if(property.Name is "privatePages" or "imagePageOrders" && v.ValueKind==JsonValueKind.Array&&v.GetArrayLength()>0)return true;
            if(property.Name=="imageManifestFingerprint"&&v.ValueKind==JsonValueKind.String&&v.GetString()!.Length>0)return true;
            if(property.Name=="gradingVersion"&&v.ValueKind==JsonValueKind.String&&v.GetString()=="private-pages-review-v1")return true;
            if(property.Name is "aiSuggestionJson" or "aiSuggestion" && v.ValueKind==JsonValueKind.String&&v.GetString() is {Length:>0 and <=100_000} raw)
            {
                try{using var doc=JsonDocument.Parse(raw);if(ContainsPrivateMetadata(doc.RootElement))return true;}
                catch(JsonException){}
            }
            if(v.ValueKind is JsonValueKind.Object or JsonValueKind.Array&&ContainsPrivateMetadata(v))return true;
        }
        return false;
    }
}
