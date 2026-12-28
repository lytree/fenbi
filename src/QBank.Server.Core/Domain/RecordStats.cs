using Microsoft.EntityFrameworkCore;

namespace QBank.Server.Domain;

/// <summary>
/// 记录统计聚合（docs/21 §10）：按开考模板、来源类型、卷种与题目模块汇总。
///
/// 只读既有 records / record_answers / questions，不新建统计表；所有查询强制账号隔离。
/// 模块聚合对找不到题目行的答案使用空模块名，保证「各模块之和 = 答案总数」，
/// 不会因为原卷删题而让总数与明细对不上。
/// </summary>
public static class RecordStats
{
    public sealed record Group(
        string Key,
        int Records,
        int Answers,
        int Answered,
        int Correct,
        int Partial,
        int PendingReview,
        double Earned,
        double Full,
        double Score,
        double FullScore);

    public sealed record Result(
        int Records,
        int Answers,
        int Answered,
        int Correct,
        int Partial,
        int PendingReview,
        double Earned,
        double Full,
        double Score,
        double FullScore,
        IReadOnlyList<Group> BySessionMode,
        IReadOnlyList<Group> BySourceType,
        IReadOnlyList<Group> ByPaperKind,
        IReadOnlyList<Group> ByModule);

    public static async Task<Result> BuildAsync(
        QBankDbContext db,
        string accountId,
        string? paperGid = null,
        string? setId = null,
        string? status = null)
    {
        var query = db.Records.AsNoTracking().Where(r => r.AccountId == accountId && !db.EssayAttempts.Any(e=>e.AccountId==accountId&&e.RecordGid==r.Gid));
        if (paperGid is { Length: > 0 }) query = query.Where(r => r.PaperGid == paperGid);
        if (setId is { Length: > 0 })
        {
            query = query.Where(r => db.Papers.Any(p => p.Gid == r.PaperGid && p.SetGid == setId));
        }
        if (status is { Length: > 0 }) query = query.Where(r => r.Status == status);

        var recordTotals = await query
            .GroupBy(_ => 1)
            .Select(g => new
            {
                Records = g.Count(),
                Score = g.Sum(r => r.Score),
                FullScore = g.Sum(r => r.FullScore),
            })
            .FirstOrDefaultAsync() ?? new { Records = 0, Score = 0.0, FullScore = 0.0 };

        var gids = query.Select(r => r.Gid);
        var activePrivate=PrivateAnswerPages.BoundPageQuery(db,accountId);

        var answerTotals = await db.RecordAnswers.AsNoTracking()
            .Where(a => gids.Contains(a.RecordGid))
            .GroupBy(_ => 1)
            .Select(g => new
            {
                Answers = g.Count(),
                Answered = g.Count(a => a.UserAnswer != "" || activePrivate.Any(p=>p.RecordGid==a.RecordGid&&p.QuestionGid==a.QuestionGid)),
                Correct = g.Count(a => a.Correct != 0),
                Partial = g.Count(a => a.Partial != 0),
                PendingReview = g.Count(a => a.PendingReview != 0),
                Earned = g.Sum(a => a.Earned),
                Full = g.Sum(a => a.Full),
            })
            .FirstOrDefaultAsync() ?? new
            {
                Answers = 0,
                Answered = 0,
                Correct = 0,
                Partial = 0,
                PendingReview = 0,
                Earned = 0.0,
                Full = 0.0,
            };

        // 旧行没有 session_mode 时按契约默认值 exam 归组，不拿旧 mode 的中文文案当枚举。
        var bySessionMode = await GroupRecordsAsync(query, r => r.SessionMode == "" ? "exam" : r.SessionMode);
        var bySourceType = await GroupRecordsAsync(query, r => r.SourceType == "" ? "paper" : r.SourceType);
        var byPaperKind = await GroupRecordsAsync(query, r => r.PaperKindSnapshot == "" ? "other" : r.PaperKindSnapshot);

        var moduleTotals = await (
            from a in db.RecordAnswers.AsNoTracking()
            join q in db.Questions.AsNoTracking() on a.QuestionGid equals q.Gid into qs
            from q in qs.DefaultIfEmpty()
            where gids.Contains(a.RecordGid)
            group new { a, q } by (q == null ? "" : q.Subject) into g
            select new
            {
                Key = g.Key,
                Answers = g.Count(),
                Answered = g.Count(x => x.a.UserAnswer != "" || activePrivate.Any(p=>p.RecordGid==x.a.RecordGid&&p.QuestionGid==x.a.QuestionGid)),
                Correct = g.Count(x => x.a.Correct != 0),
                Partial = g.Count(x => x.a.Partial != 0),
                PendingReview = g.Count(x => x.a.PendingReview != 0),
                Earned = g.Sum(x => x.a.Earned),
                Full = g.Sum(x => x.a.Full),
            }).ToListAsync();

        var moduleRecords = await (
            from a in db.RecordAnswers.AsNoTracking()
            join q in db.Questions.AsNoTracking() on a.QuestionGid equals q.Gid into qs
            from q in qs.DefaultIfEmpty()
            where gids.Contains(a.RecordGid)
            select new { Subject = q == null ? "" : q.Subject, a.RecordGid })
            .Distinct()
            .GroupBy(x => x.Subject)
            .Select(g => new { Key = g.Key, Records = g.Count() })
            .ToListAsync();

        var recordCountByModule = moduleRecords.ToDictionary(x => x.Key, x => x.Records);
        var byModule = moduleTotals
            .OrderByDescending(x => x.Answers)
            .ThenBy(x => x.Key)
            .Select(x => new Group(
                x.Key,
                recordCountByModule.TryGetValue(x.Key, out var records) ? records : 0,
                x.Answers,
                x.Answered,
                x.Correct,
                x.Partial,
                x.PendingReview,
                x.Earned,
                x.Full,
                0,
                0))
            .ToList();

        return new Result(
            recordTotals.Records,
            answerTotals.Answers,
            answerTotals.Answered,
            answerTotals.Correct,
            answerTotals.Partial,
            answerTotals.PendingReview,
            answerTotals.Earned,
            answerTotals.Full,
            recordTotals.Score,
            recordTotals.FullScore,
            bySessionMode,
            bySourceType,
            byPaperKind,
            byModule);
    }

    private static async Task<List<Group>> GroupRecordsAsync(
        IQueryable<RecordRow> query,
        System.Linq.Expressions.Expression<Func<RecordRow, string>> key)
    {
        var rows = await query
            .GroupBy(key)
            .Select(g => new
            {
                Key = g.Key,
                Records = g.Count(),
                Score = g.Sum(r => r.Score),
                FullScore = g.Sum(r => r.FullScore),
            })
            .ToListAsync();
        return rows
            .OrderByDescending(x => x.Records)
            .ThenBy(x => x.Key)
            .Select(x => new Group(x.Key, x.Records, 0, 0, 0, 0, 0, 0, 0, x.Score, x.FullScore))
            .ToList();
    }
}
