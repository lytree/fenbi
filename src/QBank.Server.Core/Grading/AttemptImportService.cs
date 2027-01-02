using System.Text.Json;
using Microsoft.EntityFrameworkCore;
using QBank.Server.Data;
using QBank.Server.Data.Entities;

namespace QBank.Server.Grading;

public sealed record AttemptMatch(
    int Position,
    string QuestionGid,
    string StableNo,
    bool Matched,
    bool HasSnapshot,
    bool VersionChanged,
    string Issue);

public sealed record AttemptPreview(
    string SubmissionId,
    string RecordGid,
    string PaperGid,
    string PaperName,
    string Status,
    bool ExistingRecord,
    bool AlreadySubmitted,
    IReadOnlyList<AttemptMatch> Questions,
    int MatchedCount,
    int UnmatchedCount,
    int SnapshotCount,
    string ContentFingerprint);

/// <summary>作答包匹配与写入。预览不写正式记录；确认使用 submissionId 幂等。</summary>
public static class AttemptImportService
{
    public const string HistoryLocked="已完成答卷不可替换为另一份作答包；重做请使用新的 recordGid";
    public static async Task<(AttemptPreview? Preview, List<AttemptPackageIssue> Issues)> PreviewAsync(
        QBankDbContext db, string accountId, AttemptPackage package, CancellationToken ct = default)
    {
        var issues = new List<AttemptPackageIssue>();
        var paper = await ContentStore.LoadPaperAsync(db, accountId, package.PaperGid);
        if (paper is null)
        {
            issues.Add(new("PAPER_NOT_FOUND", "找不到当前账号的这份试卷；请重新选择目标试卷"));
            return (null, issues);
        }
        var questions = await db.Questions.AsNoTracking()
            .Where(q => q.PaperGid == paper.Gid && q.Disabled == 0)
            .OrderBy(q => q.Position).ToListAsync(ct);
        var byGid = questions.ToDictionary(q => q.Gid, StringComparer.Ordinal);
        var snapshots = package.Snapshots.ToDictionary(s => s.QuestionGid, StringComparer.Ordinal);
        var existing = await db.Records.AsNoTracking().FirstOrDefaultAsync(r =>
            r.AccountId == accountId &&
            (r.SubmissionId == package.SubmissionId || r.Gid == package.RecordGid), ct);

        var matches = new List<AttemptMatch>();
        foreach (var answer in package.Answers.OrderBy(a => a.Position))
        {
            byGid.TryGetValue(answer.QuestionGid, out var question);
            var hasSnapshot = snapshots.ContainsKey(answer.QuestionGid);
            if (question is null && hasSnapshot)
            {
                // 快照可用于人工复盘，但没有当前题目归属时不能自动并入正式试卷题集。
                matches.Add(new(answer.Position, answer.QuestionGid, answer.StableNo, false, true, true,
                    "当前试卷找不到该题；快照可保留，需人工选择归属"));
                continue;
            }
            if (question is null)
            {
                matches.Add(new(answer.Position, answer.QuestionGid, answer.StableNo, false, false, true,
                    "题目不存在且没有快照"));
                continue;
            }
            var versionChanged = package.ContentFingerprint.Length > 0
                && paper.ContentRev.ToString() != package.ContentFingerprint
                && question.UpdatedAt > package.StartedAt;
            matches.Add(new(answer.Position, question.Gid, answer.StableNo, true, hasSnapshot, versionChanged,
                versionChanged ? "题目在作答后可能修改，将优先使用随包快照" : ""));
        }

        var unmatched = matches.Count(m => !m.Matched);
        if (unmatched > 0 && package.Status == "done")
            issues.Add(new("UNMATCHED_QUESTIONS", $"{unmatched} 道题无法可靠匹配；请修正映射或改为人工核对"));
        if (existing is not null && existing.SubmissionId == package.SubmissionId && existing.Status == "done")
            issues.Add(new("ALREADY_SUBMITTED", "这个作答包已经提交；重复确认会返回原记录"));

        if(existing is not null&&existing.SubmissionId!=package.SubmissionId&&
            (existing.Status=="done"||await MathTimedReceipt.IsManagedAsync(db,accountId,existing.Gid)||await EssayAttemptClock.IsManagedAsync(db,accountId,existing.Gid)))
            issues.Add(new("ATTEMPT_HISTORY_LOCKED",HistoryLocked));

        var preview = new AttemptPreview(
            package.SubmissionId, package.RecordGid, paper.Gid, paper.Name, package.Status,
            existing is not null, existing?.Status == "done", matches,
            matches.Count(m => m.Matched), unmatched, snapshots.Count, package.ContentFingerprint);
        return (preview, issues);
    }

    public static async Task<(RecordRow? Record, string? Error)> ConfirmAsync(
        QBankDbContext db,
        Account account,
        AttemptPackage package,
        string deviceId,
        long now,
        CancellationToken ct = default)
    {
        await using var tx = await db.Database.BeginTransactionAsync(ct);
        await StudySync.LockOwnerAsync(db,account.Id);
        var existing = await db.Records.FirstOrDefaultAsync(r =>
            r.AccountId == account.Id && r.SubmissionId == package.SubmissionId, ct);
        if (existing is not null) return (existing, null);
        existing = await db.Records.FirstOrDefaultAsync(r =>
            r.AccountId == account.Id && r.Gid == package.RecordGid, ct);
        if(existing is not null&&(existing.Status=="done"||await MathTimedReceipt.IsManagedAsync(db,account.Id,existing.Gid)||await EssayAttemptClock.IsManagedAsync(db,account.Id,existing.Gid)))
            return (null,HistoryLocked);
        if (existing is not null && existing.SubmissionId.Length > 0
            && existing.SubmissionId != package.SubmissionId && package.Status == "done")
            return (null, "该 recordGid 已有另一份正式提交；重做请使用新的 recordGid");

        var (preview, issues) = await PreviewAsync(db, account.Id, package, ct);
        if (preview is null) return (null, issues.FirstOrDefault()?.Message ?? "作答包校验失败");
        if (preview.UnmatchedCount > 0)
            return (null, "存在无法匹配的题目，不能确认导入");

        var mediaIds = package.Answers.SelectMany(a => a.MediaIds).Distinct().ToList();
        if (mediaIds.Count > 0)
        {
            var owned = await db.MediaFiles.CountAsync(m => m.AccountId == account.Id && mediaIds.Contains(m.Id), ct);
            if (owned != mediaIds.Count) return (null, "答案包含不属于当前账号或不存在的媒体附件");
        }

        try
        {
            var record = existing ?? new RecordRow { Gid = package.RecordGid, AccountId = account.Id };
            var isNew = existing is null;
            record.PaperGid = preview.PaperGid;
            record.PaperName = preview.PaperName;
            record.Name = preview.PaperName;
            record.ClientSessionId = package.ClientSessionId;
            record.SessionMode = package.SessionMode;
            record.Mode = package.SessionMode;
            record.SourceType = package.SourceType;
            record.SourceKey = package.SourceKey;
            record.Scope = package.Scope;
            record.Status = package.Status;
            record.StartedAt = package.StartedAt;
            record.SubmittedAt = package.SubmittedAt;
            record.DurationSec = package.DurationSec;
            record.MarkedJson = JsonSerializer.Serialize(package.Marked, JsonSerializerOptions.Web);
            record.ContentFingerprint = package.ContentFingerprint;
            record.SubmissionId = package.SubmissionId;
            record.UpdatedAt = now;
            record.LastSavedAt = now;
            if (isNew)
            {
                record.Rev = 1;
                db.Records.Add(record);
            }
            else
            {
                record.Rev += 1;
            }

            // 只替换本次包内的题序/答案；同 recordGid 的其他题保留，支持分批上传。
            foreach (var answer in package.Answers)
            {
                var match = preview.Questions.First(m => m.Position == answer.Position);
                var item = await db.RecordItems.FirstOrDefaultAsync(i =>
                    i.RecordGid == record.Gid && i.QuestionGid == match.QuestionGid, ct);
                if (item is null)
                {
                    item = new RecordItemRow
                    {
                        RecordGid = record.Gid, QuestionGid = match.QuestionGid, Position = answer.Position,
                        SourcePaperGid = preview.PaperGid, SourcePaperNameSnapshot = preview.PaperName,
                        ContentFingerprint = package.ContentFingerprint, Rev = 1, UpdatedAt = now,
                    };
                    db.RecordItems.Add(item);
                }
                else
                {
                    item.Position = answer.Position;
                    item.UpdatedAt = now;
                }

                var row = await db.RecordAnswers.FirstOrDefaultAsync(a =>
                    a.RecordGid == record.Gid && a.QuestionGid == match.QuestionGid, ct);
                if (row is null)
                {
                    row = new RecordAnswerRow
                    {
                        RecordGid = record.Gid, QuestionGid = match.QuestionGid, Position = answer.Position,
                        Rev = 1, UpdatedAt = now,
                    };
                    db.RecordAnswers.Add(row);
                }
                else if (RecordStore.IsServerConfirmed(row.GradingSource) && package.Status == "ongoing")
                {
                    // 已评分记录的草稿同步不能改写最终答案；正式修订必须走专门的重答流程。
                    continue;
                }

                row.Position = answer.Position;
                row.UserAnswer = answer.UserAnswer;
                if (answer.AnswerStateJson is not null) row.AnswerStateJson = answer.AnswerStateJson;
                row.UpdatedAt = now;
                row.Rev += 1;
                if (answer.ClientResult is { } clientResult && row.GradingSource.Length == 0)
                {
                    // 只作为旧客户端迁移参考；Server 自动批改会在随后覆盖为权威结果。
                    RecordStore.ApplyAnswer(row, clientResult, now);
                    row.GradingSource = "";
                }

                if (package.Snapshots.Any(s => s.QuestionGid == answer.QuestionGid))
                {
                    var snapshot = package.Snapshots.First(s => s.QuestionGid == answer.QuestionGid);
                    await RecordEvidence.FreezePayloadAsync(db, record.Gid, match.QuestionGid, answer.Position,
                        snapshot.ContentJson, snapshot.Fingerprint, 0, now);
                }
                else
                {
                    var question = await db.Questions.AsNoTracking().FirstAsync(q => q.Gid == match.QuestionGid, ct);
                    await RecordEvidence.FreezeQuestionAsync(db, record.Gid, question, answer.Position, now);
                }
            }

            Accounts.RecordChange(db, account.Id, "record", record.Gid, "upsert", record.Rev, now);
            await db.SaveChangesAsync(ct);
            await tx.CommitAsync(ct);
            if (package.Status == "done")
            {
                // 自动批改在导入事务提交后执行；即使后续 AI/统计扩展失败，原始答卷仍已安全保存，可重跑。
                await GradingService.GradeRecordAsync(db, account.Id, record.Gid, account.Id, now,
                    preserveHuman: true, ct);
            }
            return (record, null);
        }
        catch
        {
            await tx.RollbackAsync(ct);
            throw;
        }
    }
}
