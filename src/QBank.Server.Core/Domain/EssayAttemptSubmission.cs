using Microsoft.EntityFrameworkCore;
using QBank.Server.Contracts;
using QBank.Server.Data.Entities;
using QBank.Server.Grading;
using System.Text.Json;

namespace QBank.Server.Domain;

/// <summary>Atomic freeze after server lock; no automatic grading or generic sync is emitted in this gated slice.</summary>
public static class EssayAttemptSubmission
{
    public const string Submitted = "submitted";
    public static bool Enabled(IConfiguration configuration) =>
        configuration.GetValue<bool>("Training:EnableEssayAttemptClock") &&
        configuration.GetValue<bool>("Training:EnableEssaySubmissionPreview");

    public static bool IsDue(EssayAttemptRow row, long now) =>
        row.Mode == EssayTrainingContract.Simulation && row.DeadlineAt > 0 && now >= row.DeadlineAt
        && row.State is EssayAttemptClock.Active or EssayAttemptClock.Locked;

    /// <summary>Caller holds the same owner lock and database transaction as draft and private-page receipts.</summary>
    public static async Task FinalizeAsync(QBankDbContext db, EssayAttemptRow row, long now, bool manual)
    {
        if (row.State == Submitted) return;
        EssayAttemptClock.LockIfNeeded(row, now, manual);
        if (row.State != EssayAttemptClock.Locked || row.LockedAt < row.StartedAt)
            throw new PrivatePageException(409, "ESSAY_NOT_LOCKED", "尝试尚未锁定");
        var record = await db.Records.SingleOrDefaultAsync(r => r.AccountId == row.AccountId && r.Gid == row.RecordGid)
            ?? throw new PrivatePageException(404, "NOT_FOUND", "找不到尝试");
        if (record.Status != SessionContract.RecordStatusOngoing || record.ContentFingerprint != row.ConfigHash
            || await db.RecordAnswers.AnyAsync(a => a.RecordGid == row.RecordGid))
            throw new PrivatePageException(409, "ESSAY_RECORD_CONFLICT", "原作答记录已变化");
        var items = await db.RecordItems.AsNoTracking().Where(i => i.RecordGid == row.RecordGid)
            .OrderBy(i => i.Position).ToListAsync();
        var expected = JsonSerializer.Deserialize<string[]>(row.SelectionJson) ?? [];
        if (!expected.SequenceEqual(items.Select(i => i.QuestionGid), StringComparer.Ordinal) || items.Count == 0)
            throw new PrivatePageException(409, "ESSAY_SELECTION_CONFLICT", "冻结题集不匹配");
        var drafts = await db.EssayAnswerDrafts.AsNoTracking().Where(d => d.AccountId == row.AccountId && d.RecordGid == row.RecordGid)
            .ToDictionaryAsync(d => d.QuestionGid, StringComparer.Ordinal);
        var answers = new List<(RecordAnswerRow Answer, bool HasPages)>();
        foreach (var item in items)
        {
            var snapshot = await db.RecordQuestionSnapshots.AsNoTracking().SingleOrDefaultAsync(s =>
                s.RecordGid == row.RecordGid && s.QuestionGid == item.QuestionGid);
            if (snapshot is null || snapshot.Position != item.Position || snapshot.ContentFingerprint != item.ContentFingerprint)
                throw new PrivatePageException(409, "ESSAY_QUESTION_CONFLICT", "冻结题面缺失或已变化");
            using var doc = JsonDocument.Parse(snapshot.ContentJson);
            var full = Api.Number(doc.RootElement, "score");
            if (Api.Text(doc.RootElement, "type") != "subjective" || !double.IsFinite(full) || full <= 0)
                throw new PrivatePageException(409, "ESSAY_QUESTION_CONFLICT", "冻结题型或分值无效");
            var draft = drafts.GetValueOrDefault(item.QuestionGid);
            if (draft is not null && !ValidReceipt(row, draft.ReceivedAt))
                throw new PrivatePageException(409, "ESSAY_RECEIPT_CONFLICT", "文字收件时间与冻结时钟冲突");
            var manifest = await PrivateAnswerPages.GetManifestAsync(db, row.AccountId, row.RecordGid, item.QuestionGid);
            if (manifest.Pages.Any(p => !ValidReceipt(row, p.ReceivedAt)))
                throw new PrivatePageException(409, "ESSAY_RECEIPT_CONFLICT", "原稿收件时间与冻结时钟冲突");
            var text = draft?.Text ?? "";
            var hasPages = manifest.Pages.Count > 0;
            // Missing pages are retained and still count as attempted if at least one valid page exists.
            // The review/model layer must refuse automated partial-page dispatch; do not turn missing pages into zero.
            var answered = !string.IsNullOrWhiteSpace(text) || hasPages;
            answers.Add((new RecordAnswerRow
            {
                RecordGid = row.RecordGid, QuestionGid = item.QuestionGid, Position = item.Position,
                UserAnswer = text, Full = full, Earned = 0, Correct = 0, Partial = 0, Pending = 0,
                PendingReview = answered ? 1 : 0, ReviewStatus = answered ? GradingReviewStatus.PendingReview : "",
                GradingSource = "", GradingVersion = "essay-capture-v1", UpdatedAt = now,
            },hasPages));
        }
        // Freeze every page collection before binding final text/state; this enclosing transaction is atomic.
        record.Status = SessionContract.RecordStatusDone;
        record.SubmissionId = row.RecordGid;
        record.SubmittedAt = row.LockedAt;
        record.DurationSec = (int)Math.Clamp((row.LockedAt - row.StartedAt) / 1000, 0, int.MaxValue);
        record.Score = 0;
        record.GradingStatus = answers.Any(x => x.Answer.PendingReview != 0)
            ? SessionContract.GradingStatusPendingReview : SessionContract.GradingStatusComplete;
        record.GradingVersion = "essay-capture-v1";
        record.UpdatedAt = now;
        record.Rev++;
        await PrivateAnswerPages.FreezeRecordAsync(db,row.AccountId,record,row.LockedAt,"");
        await db.SaveChangesAsync();
        foreach (var (answer,hasPages) in answers)
        {
            db.RecordAnswers.Add(answer);
            var bound = await PrivateAnswerPages.BindAnswerAsync(db,row.AccountId,record,answer,now);
            if (hasPages && !bound)
                throw new PrivatePageException(409,"ESSAY_PAGE_BINDING_CONFLICT","原稿无法绑定到冻结答卷");
        }
        row.State = Submitted;
        row.Revision = checked(row.Revision + 1);
        await db.SaveChangesAsync();
    }

    public sealed record AnswerSummary(string QuestionGid,bool HasText,int ValidPages,int ExpectedPages,int[] MissingPages,bool PendingReview);
    public static async Task<IReadOnlyList<AnswerSummary>?> SummaryAsync(QBankDbContext db,EssayAttemptRow row)
    {
        if(row.State!=Submitted)return null;
        var answers=await db.RecordAnswers.AsNoTracking().Where(a=>a.RecordGid==row.RecordGid).OrderBy(a=>a.Position).ToListAsync();
        var result=new List<AnswerSummary>();
        foreach(var a in answers)
        {
            var manifest=await PrivateAnswerPages.GetManifestAsync(db,row.AccountId,row.RecordGid,a.QuestionGid);
            result.Add(new(a.QuestionGid,!string.IsNullOrWhiteSpace(a.UserAnswer),manifest.Pages.Count,
                manifest.ExpectedPages,manifest.MissingPages,a.PendingReview!=0));
        }
        return result;
    }
    private static bool ValidReceipt(EssayAttemptRow row,long at) =>
        at >= row.StartedAt && at <= row.LockedAt &&
        (row.Mode != EssayTrainingContract.Simulation || at < row.DeadlineAt);
}