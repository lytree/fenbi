using System.Text.Json;
using Microsoft.EntityFrameworkCore;
using QBank.Server.Data.Entities;

namespace QBank.Server.Domain;

/// <summary>题目快照与评分修订的唯一写入口；调用方负责事务和 SaveChanges。</summary>
public static class RecordEvidence
{
    public const int SnapshotSchemaVersion = 1;

    /// <summary>首次冻结题目；已存在时绝不覆盖，避免修订答案时篡改历史题干。</summary>
    public static async Task<RecordQuestionSnapshotRow> FreezeQuestionAsync(
        QBankDbContext db, string recordGid, Question question, int position, long now)
    {
        var existing = await db.RecordQuestionSnapshots.FirstOrDefaultAsync(s =>
            s.RecordGid == recordGid && s.QuestionGid == question.Gid);
        if (existing is not null) return existing;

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
