using System.Text.Json;
using Microsoft.EntityFrameworkCore;

namespace QBank.Server.Domain;

/// <summary>作答记录与逐题结果：落库、载荷铺写与 DTO 映射（docs/21 第 10 节）。</summary>
public static class RecordStore
{
    public static void ApplyRecord(RecordRow row, JsonElement payload, long now)
    {
        row.PaperGid = Api.Text(payload, "paperGid", row.PaperGid);
        row.PaperName = Api.Text(payload, "paperName", row.PaperName);
        row.Name = Api.Text(payload, "name", row.Name);
        row.Mode = Api.Text(payload, "mode", row.Mode);
        row.Status = Api.Text(payload, "status", row.Status);
        row.Scope = Api.Text(payload, "scope", row.Scope);
        row.StartedAt = Long(payload, "startedAt", row.StartedAt);
        row.SubmittedAt = Long(payload, "submittedAt", row.SubmittedAt);
        if (payload.TryGetProperty("durationSec", out _)) row.DurationSec = Api.Int(payload, "durationSec", row.DurationSec);
        if (payload.TryGetProperty("score", out _)) row.Score = Api.Number(payload, "score", row.Score);
        if (payload.TryGetProperty("fullScore", out _)) row.FullScore = Api.Number(payload, "fullScore", row.FullScore);
        if (payload.TryGetProperty("correctRate", out _)) row.CorrectRate = Api.Number(payload, "correctRate", row.CorrectRate);
        if (payload.TryGetProperty("teacherComment", out _))
            row.TeacherComment = Api.Text(payload, "teacherComment", row.TeacherComment);
        if (payload.TryGetProperty("gradingStatus", out _))
            row.GradingStatus = Api.Text(payload, "gradingStatus", row.GradingStatus);
        var marked = Api.JsonText(payload, "markedJson", "marked");
        if (marked.Length > 0) row.MarkedJson = marked;
        row.UpdatedAt = now;
    }

    public static void ApplyAnswer(RecordAnswerRow row, JsonElement payload, long now)
    {
        row.QuestionGid = Api.Text(payload, "questionGid", row.QuestionGid);
        if (payload.TryGetProperty("position", out _)) row.Position = Api.Int(payload, "position", row.Position);
        row.UserAnswer = Api.Text(payload, "userAnswer", row.UserAnswer);
        if (payload.TryGetProperty("earned", out _)) row.Earned = Api.Number(payload, "earned", row.Earned);
        if (payload.TryGetProperty("full", out _)) row.Full = Api.Number(payload, "full", row.Full);
        row.Correct = Bool(payload, "correct") ? 1 : 0;
        row.Partial = Bool(payload, "partial") ? 1 : 0;
        row.Pending = Bool(payload, "pending") ? 1 : 0;
        row.PendingReview = Bool(payload, "pendingReview") ? 1 : 0;
        row.ReviewStatus = Api.Text(payload, "reviewStatus", row.ReviewStatus);
        if (payload.TryGetProperty("teacherComment", out _))
            row.TeacherComment = Api.Text(payload, "teacherComment", row.TeacherComment);
        if (payload.TryGetProperty("selfEarned", out var selfEarned) && selfEarned.ValueKind == JsonValueKind.Number
            && selfEarned.TryGetDouble(out var earnedValue))
        {
            row.SelfEarned = earnedValue;
        }
        var rubric = Api.JsonText(payload, "rubricScoresJson", "rubricScores");
        if (rubric.Length > 0) row.RubricScoresJson = rubric;
        var ai = Api.JsonText(payload, "aiSuggestionJson", "aiSuggestion");
        if (ai.Length > 0) row.AiSuggestionJson = ai;
        var state = Api.JsonText(payload, "answerStateJson", "answerState");
        if (state.Length > 0) row.AnswerStateJson = state;
        row.UpdatedAt = now;
    }

    private static long Long(JsonElement payload, string name, long fallback) =>
        payload.TryGetProperty(name, out var value) && value.ValueKind == JsonValueKind.Number
        && value.TryGetInt64(out var n) ? n : fallback;

    private static bool Bool(JsonElement payload, string name) =>
        payload.TryGetProperty(name, out var value)
        && (value.ValueKind == JsonValueKind.True
            || (value.ValueKind == JsonValueKind.Number && value.TryGetInt32(out var n) && n != 0));

    public static object ToDto(RecordAnswerRow a) => new
    {
        recordGid = a.RecordGid,
        questionGid = a.QuestionGid,
        position = a.Position,
        userAnswer = a.UserAnswer,
        earned = a.Earned,
        full = a.Full,
        correct = a.Correct != 0,
        partial = a.Partial != 0,
        pending = a.Pending != 0,
        pendingReview = a.PendingReview != 0,
        reviewStatus = a.ReviewStatus,
        teacherComment = a.TeacherComment,
        selfEarned = a.SelfEarned,
        rubricScoresJson = Api.ParseJson(a.RubricScoresJson ?? "", null),
        aiSuggestionJson = Api.ParseJson(a.AiSuggestionJson ?? "", null),
        answerStateJson = Api.ParseJson(a.AnswerStateJson ?? "", null),
        rev = a.Rev,
        updatedAt = a.UpdatedAt,
    };

    public static object ToDto(RecordRow r) => new
    {
        gid = r.Gid,
        paperGid = r.PaperGid,
        paperName = r.PaperName,
        name = r.Name,
        mode = r.Mode,
        status = r.Status,
        scope = r.Scope,
        startedAt = r.StartedAt,
        submittedAt = r.SubmittedAt,
        durationSec = r.DurationSec,
        score = r.Score,
        fullScore = r.FullScore,
        correctRate = r.CorrectRate,
        teacherComment = r.TeacherComment,
        gradingStatus = r.GradingStatus,
        gradedAt = r.GradedAt,
        gradedBy = r.GradedBy,
        markedJson = Api.ParseJson(r.MarkedJson, null),
        rev = r.Rev,
        updatedAt = r.UpdatedAt,
    };

    public static async Task<RecordAnswerRow?> LoadAnswerAsync(QBankDbContext db, string accountId, string questionGid) =>
        await db.RecordAnswers
            .Where(a => a.QuestionGid == questionGid
                && db.Records.Any(r => r.Gid == a.RecordGid && r.AccountId == accountId))
            .OrderByDescending(a => a.UpdatedAt)
            .FirstOrDefaultAsync();

    public static async Task<bool> OwnsRecordAsync(QBankDbContext db, string accountId, string recordGid) =>
        await db.Records.AnyAsync(r => r.Gid == recordGid && r.AccountId == accountId);
}
