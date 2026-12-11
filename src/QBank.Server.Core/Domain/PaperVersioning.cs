using System.Runtime.CompilerServices;
using System.Text.Json;
using Microsoft.EntityFrameworkCore;
using QBank.Server.Data.Entities;

namespace QBank.Server.Domain;

/// <summary>单卷快照：题面与卷面配置一起保存，发布记录 / 修订表不进入可回滚内容。</summary>
public static class PaperVersioning
{
    public const int MaxVersionsPerPaper = 20;

    private static readonly ConditionalWeakTable<QBankDbContext, VersionScope> Scopes = new();
    private static readonly JsonSerializerOptions JsonOptions = JsonSerializerOptions.Web;

    private sealed class VersionScope
    {
        public Guid? TransactionId { get; set; }
        public HashSet<string> Captured { get; } = new(StringComparer.Ordinal);
    }

    public sealed class PaperVersionPayload
    {
        public Paper Paper { get; set; } = new();
        public List<Question> Questions { get; set; } = [];
    }

    public sealed class VersionSummary
    {
        public string Id { get; set; } = "";
        public string Title { get; set; } = "";
        public string Reason { get; set; } = "";
        public long SavedAt { get; set; }
        public int PaperCount { get; set; } = 1;
        public int QuestionCount { get; set; }
    }

    public static async Task<PaperVersion?> CaptureAsync(QBankDbContext db, string accountId, string paperGid,
        string reason, long now, CancellationToken cancellationToken = default)
    {
        var paper = await ContentStore.LoadPaperAsync(db, accountId, paperGid);
        if (paper is null) return null;

        var questions = await db.Questions.AsNoTracking()
            .Where(q => q.PaperGid == paperGid)
            .OrderBy(q => q.Position).ThenBy(q => q.Gid)
            .ToListAsync(cancellationToken);

        var version = new PaperVersion
        {
            AccountId = accountId,
            PaperGid = paperGid,
            Title = paper.Name,
            Reason = reason,
            SavedAt = now,
            QuestionCount = questions.Count,
            PayloadJson = JsonSerializer.Serialize(
                new PaperVersionPayload { Paper = paper, Questions = questions }, JsonOptions),
        };

        var existing = await db.PaperVersions
            .Where(v => v.AccountId == accountId && v.PaperGid == paperGid)
            .ToListAsync(cancellationToken);
        foreach (var old in existing.OrderByDescending(v => v.Id).Skip(MaxVersionsPerPaper - 1))
        {
            db.PaperVersions.Remove(old);
        }

        db.PaperVersions.Add(version);
        return version;
    }

    /// <summary>同一事务 / 同一卷只在第一次内容修改前存一版；发布整卷不会逐题产生多份存档。</summary>
    public static async Task<PaperVersion?> CaptureOnceAsync(QBankDbContext db, string accountId, string paperGid,
        string reason, long now, CancellationToken cancellationToken = default)
    {
        var scope = Scopes.GetOrCreateValue(db);
        var transactionId = db.Database.CurrentTransaction?.TransactionId;
        if (scope.TransactionId != transactionId)
        {
            scope.TransactionId = transactionId;
            scope.Captured.Clear();
        }

        if (!scope.Captured.Add(paperGid)) return null;
        var version = await CaptureAsync(db, accountId, paperGid, reason, now, cancellationToken);
        if (version is null) scope.Captured.Remove(paperGid);
        return version;
    }

    public static async Task<List<VersionSummary>> ListAsync(QBankDbContext db, string accountId, string paperGid,
        int limit = MaxVersionsPerPaper, CancellationToken cancellationToken = default)
    {
        var take = Math.Clamp(limit, 1, MaxVersionsPerPaper);
        var rows = await db.PaperVersions.AsNoTracking()
            .Where(v => v.AccountId == accountId && v.PaperGid == paperGid)
            .OrderByDescending(v => v.Id)
            .Take(take)
            .ToListAsync(cancellationToken);
        return rows.Select(ToSummary).ToList();
    }

    public static async Task<bool> DeleteAsync(QBankDbContext db, string accountId, string paperGid, long versionId,
        CancellationToken cancellationToken = default)
    {
        var version = await db.PaperVersions
            .FirstOrDefaultAsync(v => v.Id == versionId && v.AccountId == accountId && v.PaperGid == paperGid,
                cancellationToken);
        if (version is null) return false;
        db.PaperVersions.Remove(version);
        await db.SaveChangesAsync(cancellationToken);
        return true;
    }

    public static async Task<PaperVersion?> RestoreAsync(QBankDbContext db, string accountId, string paperGid,
        long versionId, string deviceId, long now, CancellationToken cancellationToken = default)
    {
        var version = await db.PaperVersions.AsNoTracking()
            .FirstOrDefaultAsync(v => v.Id == versionId && v.AccountId == accountId && v.PaperGid == paperGid,
                cancellationToken);
        if (version is null) return null;

        var paper = await ContentStore.LoadPaperAsync(db, accountId, paperGid);
        if (paper is null) return null;

        PaperVersionPayload snapshot;
        try
        {
            snapshot = JsonSerializer.Deserialize<PaperVersionPayload>(version.PayloadJson, JsonOptions)
                ?? new PaperVersionPayload();
        }
        catch (JsonException)
        {
            return null;
        }

        await CaptureAsync(db, accountId, paperGid, "restore", now, cancellationToken);

        var sourcePaper = snapshot.Paper;
        paper.Name = sourcePaper.Name;
        paper.Description = sourcePaper.Description;
        paper.Mode = sourcePaper.Mode;
        paper.DurationMin = sourcePaper.DurationMin;
        paper.TotalScore = sourcePaper.TotalScore;
        paper.Profile = sourcePaper.Profile;
        paper.ConfigJson = sourcePaper.ConfigJson;
        paper.SourceKind = sourcePaper.SourceKind;
        paper.ExamYear = sourcePaper.ExamYear;
        paper.ExamRegion = sourcePaper.ExamRegion;
        paper.Disabled = sourcePaper.Disabled;
        paper.Rev += 1;
        paper.UpdatedAt = now;

        var currentQuestions = await db.Questions.Where(q => q.PaperGid == paperGid).ToListAsync(cancellationToken);
        var currentByGid = currentQuestions.ToDictionary(q => q.Gid, StringComparer.Ordinal);
        var snapshotByGid = snapshot.Questions
            .Where(q => !string.IsNullOrWhiteSpace(q.Gid))
            .GroupBy(q => q.Gid, StringComparer.Ordinal)
            .ToDictionary(g => g.Key, g => g.First(), StringComparer.Ordinal);

        foreach (var current in currentQuestions)
        {
            current.Rev += 1;
            current.UpdatedAt = now;
            if (snapshotByGid.TryGetValue(current.Gid, out var saved))
            {
                ApplyQuestionSnapshot(current, saved, paperGid);
            }
            else
            {
                // 软删历史题，保留记录与题号引用；回滚只恢复此版本当时仍存在的题。
                current.Disabled = 1;
            }
            RecordQuestionChange(db, accountId, current, deviceId, now);
        }

        foreach (var saved in snapshot.Questions.OrderBy(q => q.Position).ThenBy(q => q.Gid, StringComparer.Ordinal))
        {
            if (saved.Gid.Length == 0 || currentByGid.ContainsKey(saved.Gid)) continue;
            var created = new Question { Gid = saved.Gid, PaperGid = paperGid, Rev = 1 };
            ApplyQuestionSnapshot(created, saved, paperGid);
            created.Rev = 1;
            created.UpdatedAt = now;
            db.Questions.Add(created);
            RecordQuestionChange(db, accountId, created, deviceId, now);
        }

        Accounts.RecordChange(db, accountId, "paper", paperGid, "upsert", paper.Rev, now);
        SyncPush.RecordRevision(db, accountId, "paper", paperGid, paper.Rev, ContentStore.PaperDto(paper), deviceId, now);
        await db.SaveChangesAsync(cancellationToken);
        return version;
    }

    public static async Task DeletePaperVersionsAsync(QBankDbContext db, IEnumerable<string> paperGids,
        CancellationToken cancellationToken = default)
    {
        var ids = paperGids.Where(x => !string.IsNullOrWhiteSpace(x)).Distinct(StringComparer.Ordinal).ToList();
        if (ids.Count == 0) return;
        await db.PaperVersions.Where(v => ids.Contains(v.PaperGid)).ExecuteDeleteAsync(cancellationToken);
    }

    private static VersionSummary ToSummary(PaperVersion version) => new()
    {
        Id = version.Id.ToString(),
        Title = version.Title,
        Reason = version.Reason,
        SavedAt = version.SavedAt,
        PaperCount = 1,
        QuestionCount = version.QuestionCount,
    };

    private static void ApplyQuestionSnapshot(Question target, Question saved, string paperGid)
    {
        target.PaperGid = paperGid;
        target.Position = saved.Position;
        target.Type = saved.Type;
        target.Stem = saved.Stem;
        target.Material = saved.Material;
        target.OptionsJson = saved.OptionsJson;
        target.Answer = saved.Answer;
        target.Analysis = saved.Analysis;
        target.Knowledge = saved.Knowledge;
        target.Difficulty = saved.Difficulty;
        target.Region = saved.Region;
        target.Subject = saved.Subject;
        target.Source = saved.Source;
        target.Year = saved.Year;
        target.Score = saved.Score;
        target.Keywords = saved.Keywords;
        target.OptionLayout = saved.OptionLayout;
        target.ResponseJson = saved.ResponseJson;
        target.GradingJson = saved.GradingJson;
        target.Disabled = saved.Disabled;
    }

    private static void RecordQuestionChange(QBankDbContext db, string accountId, Question question,
        string deviceId, long now)
    {
        var op = question.Disabled == 1 ? "disable" : "upsert";
        Accounts.RecordChange(db, accountId, "question", question.Gid, op, question.Rev, now);
        SyncPush.RecordRevision(db, accountId, "question", question.Gid, question.Rev,
            ContentStore.QuestionDto(question), deviceId, now);
    }
}
