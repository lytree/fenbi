using System.Text.Json;
using Microsoft.EntityFrameworkCore;
using QBank.Server.Data.Entities;

namespace QBank.Server.Domain;

/// <summary>题目快照与评分修订的唯一写入口；调用方负责事务和 SaveChanges。</summary>
public static class RecordEvidence
{
    public const int SnapshotSchemaVersion = 1;

    public static async Task FreezeSyncedQuestionAsync(QBankDbContext db, string accountId,
        string recordGid, string questionGid, int position, JsonElement payload, long now)
    {
        // 离线答题期间原卷可能已改版。客户端题面仅写入本人记录，不回写题库。
        Question? source;
        if (payload.TryGetProperty("questionSnapshot", out var snapshot) &&
            snapshot.ValueKind == JsonValueKind.Object && Api.Text(snapshot, "stem").Length > 0)
        {
            source = new Question { Gid = questionGid, Position = position, Rev = 0 };
            ContentStore.FillQuestion(source, snapshot, now);
        }
        else
        {
            source = await ContentStore.HistoricalQuestions(db, accountId)
                .AsNoTracking().FirstOrDefaultAsync(q => q.Gid == questionGid);
        }
        if (source is not null) await FreezeQuestionAsync(db, recordGid, source, position, now);
    }

    /// <summary>首次冻结题目；已存在时绝不覆盖，避免修订答案时篡改历史题干。</summary>
    public static async Task<RecordQuestionSnapshotRow> FreezeQuestionAsync(
        QBankDbContext db, string recordGid, Question question, int position, long now)
    {
        var existing = await db.RecordQuestionSnapshots.FirstOrDefaultAsync(s =>
            s.RecordGid == recordGid && s.QuestionGid == question.Gid);
        if (existing is not null) return existing;
        return AddSnapshot(db, recordGid, question, position, now);
    }

    // 老记录可能只有题目引用。首次改题前从数据库读取尚未被覆盖的正文。
    public static async Task FreezeBeforeEditAsync(QBankDbContext db, string[] gids, long now, CancellationToken ct)
    {
        if (gids.Length == 0) return;
        var rows = await (
            from a in db.RecordAnswers.AsNoTracking()
            join r in db.Records on a.RecordGid equals r.Gid
            join q in db.Questions on a.QuestionGid equals q.Gid
            join p in db.Papers on q.PaperGid equals p.Gid
            join s in db.PaperSets on p.SetGid equals s.Gid
            join l in db.Libraries on s.LibraryGid equals l.Gid
            where gids.Contains(q.Gid) && l.AccountId == r.AccountId &&
                !db.RecordQuestionSnapshots.Any(f => f.RecordGid == r.Gid && f.QuestionGid == q.Gid)
            select new { a.RecordGid, a.Position, Question = q }).ToListAsync(ct);
        foreach (var row in rows)
            AddSnapshot(db, row.RecordGid, row.Question, row.Position, now);
    }

    private static RecordQuestionSnapshotRow AddSnapshot(
        QBankDbContext db, string recordGid, Question question, int position, long now)
    {
        var content = JsonSerializer.Serialize(ContentStore.QuestionDto(question), JsonSerializerOptions.Web);
        var row = new RecordQuestionSnapshotRow
        {
            RecordGid = recordGid,
            QuestionGid = question.Gid,
            Position = Math.Max(0, position),
            SchemaVersion = SnapshotSchemaVersion,
            ContentJson = content,
            ContentFingerprint = LessonScripts.QuestionFingerprint(question),
            SourceQuestionRev = question.Rev,
            FrozenAt = now,
        };
        db.RecordQuestionSnapshots.Add(row);
        return row;
    }

    /// <summary>从作答包携带的快照冻结；内容必须已经过调用方大小和结构校验。</summary>
    public static async Task<RecordQuestionSnapshotRow?> FreezePayloadAsync(
        QBankDbContext db, string recordGid, string questionGid, int position,
        string contentJson, string fingerprint, int sourceQuestionRev, long now)
    {
        if (questionGid.Length == 0 || contentJson.Length == 0) return null;
        var existing = await db.RecordQuestionSnapshots.FirstOrDefaultAsync(s =>
            s.RecordGid == recordGid && s.QuestionGid == questionGid);
        if (existing is not null) return existing;
        var row = new RecordQuestionSnapshotRow
        {
            RecordGid = recordGid,
            QuestionGid = questionGid,
            Position = Math.Max(0, position),
            SchemaVersion = SnapshotSchemaVersion,
            ContentJson = contentJson,
            ContentFingerprint = fingerprint,
            SourceQuestionRev = sourceQuestionRev,
            FrozenAt = now,
        };
        db.RecordQuestionSnapshots.Add(row);
        return row;
    }

    public static GradingRevisionRow AppendRevision(
        QBankDbContext db,
        string accountId,
        string recordGid,
        string questionGid,
        int answerRev,
        string source,
        object before,
        object after,
        string actorAccountId,
        long now,
        string comment = "",
        string model = "",
        string gradingVersion = "",
        string reason = "")
    {
        var row = new GradingRevisionRow
        {
            AccountId = accountId,
            RecordGid = recordGid,
            QuestionGid = questionGid,
            AnswerRev = answerRev,
            Source = source,
            BeforeJson = JsonSerializer.Serialize(before, JsonSerializerOptions.Web),
            AfterJson = JsonSerializer.Serialize(after, JsonSerializerOptions.Web),
            Comment = comment ?? "",
            ActorAccountId = actorAccountId ?? "",
            Model = model ?? "",
            GradingVersion = gradingVersion ?? "",
            Reason = reason ?? "",
            CreatedAt = now,
        };
        db.GradingRevisions.Add(row);
        return row;
    }

    public static object ToDto(RecordQuestionSnapshotRow row) => new
    {
        recordGid = row.RecordGid,
        questionGid = row.QuestionGid,
        position = row.Position,
        schemaVersion = row.SchemaVersion,
        content = Api.ParseJson(row.ContentJson, null),
        contentFingerprint = row.ContentFingerprint,
        sourceQuestionRev = row.SourceQuestionRev,
        frozenAt = row.FrozenAt,
    };

    public static object ToDto(GradingRevisionRow row) => new
    {
        id = row.Id,
        recordGid = row.RecordGid,
        questionGid = row.QuestionGid,
        answerRev = row.AnswerRev,
        source = row.Source,
        before = Api.ParseJson(row.BeforeJson, null),
        after = Api.ParseJson(row.AfterJson, null),
        comment = row.Comment,
        actorAccountId = row.ActorAccountId,
        model = row.Model,
        gradingVersion = row.GradingVersion,
        reason = row.Reason,
        createdAt = row.CreatedAt,
    };
}
