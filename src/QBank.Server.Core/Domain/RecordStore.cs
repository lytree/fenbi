using System.Text.Json;
using QBank.Server.Grading;
using Microsoft.EntityFrameworkCore;

namespace QBank.Server.Domain;

/// <summary>作答记录与逐题结果：落库、载荷铺写与 DTO 映射（docs/21 第 10 节）。</summary>
public static class RecordStore
{
    public static void ApplyRecord(RecordRow row, JsonElement payload, long now)
    {
        // 成绩来源只由 Server 批改端点写入。已确认记录即使拿到匹配 rev 的旧客户端
        // 上行，也只能更新学习进度等非评分字段，不能把总分/状态改回本地自评。
        var preserveServerScore = IsServerConfirmed(row.GradingSource);
        var savedScore = row.Score;
        var savedFullScore = row.FullScore;
        var savedCorrectRate = row.CorrectRate;
        var savedGradingStatus = row.GradingStatus;
        var savedGradingVersion = row.GradingVersion;
        var savedGradingSource = row.GradingSource;
        var savedGradedAt = row.GradedAt;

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
        var marked = Api.JsonText(payload, "markedJson", "marked");
        if (marked.Length > 0) row.MarkedJson = marked;

        JsonElement session = default;
        var hasSession = payload.TryGetProperty("session", out session)
            && session.ValueKind == JsonValueKind.Object;
        JsonElement Field(string name) =>
            payload.TryGetProperty(name, out var value) ? value
            : hasSession && session.TryGetProperty(name, out var nested) ? nested
            : default;
        string Text(string name, string fallback)
        {
            var value = Field(name);
            return value.ValueKind == JsonValueKind.String ? value.GetString() ?? fallback : fallback;
        }
        long Number(string name, long fallback)
        {
            var value = Field(name);
            return value.ValueKind == JsonValueKind.Number && value.TryGetInt64(out var n) ? n : fallback;
        }

        row.ClientSessionId = Text("clientSessionId", row.ClientSessionId);
        row.SessionMode = Text("sessionMode", row.SessionMode);
        row.SourceType = Text("sourceType", row.SourceType);
        row.SourceKey = Text("sourceKey", row.SourceKey);
        row.Preset = Text("preset", row.Preset);
        row.GradingStatus = Text("gradingStatus", row.GradingStatus);
        var requestedSubmissionId = Text("submissionId", row.SubmissionId);
        if (row.SubmissionId.Length == 0) row.SubmissionId = requestedSubmissionId;
        if (!preserveServerScore)
        {
            row.GradingVersion = Text("gradingVersion", row.GradingVersion);
            var requestedSource = Text("gradingSource", row.GradingSource);
            row.GradingSource = requestedSource is "server_auto" or "server_confirmed" or "human" or "ai_suggestion"
                ? row.GradingSource
                : requestedSource;
            if (Field("gradedAt") is { ValueKind: JsonValueKind.Number } gradedNode
                && gradedNode.TryGetInt64(out var gradedAt)) row.GradedAt = gradedAt;
        }
        row.ContentFingerprint = Text("contentFingerprint", row.ContentFingerprint);
        row.PaperKindSnapshot = Text("paperKindSnapshot", row.PaperKindSnapshot);
        row.ProfileSnapshot = Text("profileSnapshot", row.ProfileSnapshot);
        row.LastPosition = (int)Number("lastPosition", row.LastPosition);
        row.LastSavedAt = Number("lastSavedAt", row.LastSavedAt);

        // 旧客户端不传会话字段：落安全默认值，避免新库出现空模式/空来源导致统计与筛选漏记。
        if (row.SessionMode.Length == 0) row.SessionMode = SessionContract.SessionModeExam;
        if (row.SourceType.Length == 0) row.SourceType = SessionContract.SourceTypePaper;
        if (row.GradingStatus.Length == 0) row.GradingStatus = SessionContract.GradingStatusNotRequired;

        var settings = Text("settingsJson", "");
        if (settings.Length == 0 && Field("settings") is { ValueKind: JsonValueKind.Object } settingsNode)
        {
            settings = settingsNode.GetRawText();
        }
        if (settings.Length > 0) row.SettingsJson = settings;
        var selection = Text("selectionJson", "");
        if (selection.Length == 0 && Field("selection") is { ValueKind: JsonValueKind.Object } selectionNode)
        {
            selection = selectionNode.GetRawText();
        }
        if (selection.Length > 0) row.SelectionJson = selection;

        if (preserveServerScore)
        {
            row.Score = savedScore;
            row.FullScore = savedFullScore;
            row.CorrectRate = savedCorrectRate;
            row.GradingStatus = savedGradingStatus;
            row.GradingVersion = savedGradingVersion;
            row.GradingSource = savedGradingSource;
            row.GradedAt = savedGradedAt;
        }
        row.UpdatedAt = now;
    }

    public static bool IsServerConfirmed(string source) =>
        source is "server_auto" or "server_confirmed" or "human";

    public static bool IsConfirmedAnswer(RecordAnswerRow row)=>IsServerConfirmed(row.GradingSource)||row.ReviewStatus=="confirmed";

    public static void ApplyAnswer(RecordAnswerRow row, JsonElement payload, long now)
    {
        var preserveServerScore = IsConfirmedAnswer(row);
        var savedQuestionGid=row.QuestionGid;
        var savedPosition=row.Position;
        var savedFull=row.Full;
        var savedUserAnswer = row.UserAnswer;
        var savedAnswerState = row.AnswerStateJson;
        var savedEarned = row.Earned;
        var savedSelfEarned = row.SelfEarned;
        var savedCorrect = row.Correct;
        var savedPartial = row.Partial;
        var savedPending = row.Pending;
        var savedPendingReview = row.PendingReview;
        var savedReviewStatus = row.ReviewStatus;
        var savedRubric = row.RubricScoresJson;
        var savedAi = row.AiSuggestionJson;
        var savedGradingVersion = row.GradingVersion;
        var savedGradingSource = row.GradingSource;
        var savedGradedAt = row.GradedAt;
        var savedComment = row.Comment;

        // The caller resolves a stable question identity; a payload cannot change an existing primary key.
        if(row.QuestionGid.Length==0)row.QuestionGid = Api.Text(payload, "questionGid", row.QuestionGid);
        if (payload.TryGetProperty("position", out _)) row.Position = Api.Int(payload, "position", row.Position);
        row.UserAnswer = Api.Text(payload, "userAnswer", row.UserAnswer);
        if (payload.TryGetProperty("earned", out _)) row.Earned = Api.Number(payload, "earned", row.Earned);
        if (payload.TryGetProperty("full", out _)) row.Full = Api.Number(payload, "full", row.Full);
        row.Correct = Bool(payload, "correct") ? 1 : 0;
        row.Partial = Bool(payload, "partial") ? 1 : 0;
        row.Pending = Bool(payload, "pending") ? 1 : 0;
        row.PendingReview = Bool(payload, "pendingReview") ? 1 : 0;
        row.ReviewStatus = Api.Text(payload, "reviewStatus", row.ReviewStatus);
        if (payload.TryGetProperty("selfEarned", out var selfEarned) && selfEarned.ValueKind == JsonValueKind.Number
            && selfEarned.TryGetDouble(out var earnedValue))
        {
            row.SelfEarned = earnedValue;
        }
        var rubric = Api.JsonText(payload, "rubricScoresJson", "rubricScores");
        if (rubric.Length > 0) row.RubricScoresJson = rubric;
        var ai = Api.JsonText(payload, "aiSuggestionJson", "aiSuggestion");
        if (ai.Length > 0 && AiRubricEvidence.IsCurrentSuggestion(ai, row.UserAnswer, row.Full))
            row.AiSuggestionJson = ai;
        else if (row.UserAnswer != savedUserAnswer)
            row.AiSuggestionJson = null;
        var state = Api.JsonText(payload, "answerStateJson", "answerState");
        if (state.Length > 0) row.AnswerStateJson = state;
        if (!preserveServerScore)
        {
            row.GradingVersion = Api.Text(payload, "gradingVersion", row.GradingVersion);
            var requestedSource = Api.Text(payload, "gradingSource", row.GradingSource);
            row.GradingSource = requestedSource is "server_auto" or "server_confirmed" or "human" or "ai_suggestion"
                ? row.GradingSource
                : requestedSource;
            row.Comment = Api.Text(payload, "comment", row.Comment);
            if (payload.TryGetProperty("gradedAt", out var gradedAt)
                && gradedAt.ValueKind == JsonValueKind.Number && gradedAt.TryGetInt64(out var gradedStamp))
            {
                row.GradedAt = gradedStamp;
            }
        }

        if (preserveServerScore)
        {
            row.QuestionGid = savedQuestionGid;
            row.Position = savedPosition;
            row.Full = savedFull;
            row.UserAnswer = savedUserAnswer;
            row.AnswerStateJson = savedAnswerState;
            row.Earned = savedEarned;
            row.SelfEarned = savedSelfEarned;
            row.Correct = savedCorrect;
            row.Partial = savedPartial;
            row.Pending = savedPending;
            row.PendingReview = savedPendingReview;
            row.ReviewStatus = savedReviewStatus;
            row.RubricScoresJson = savedRubric;
            row.AiSuggestionJson = savedAi;
            row.GradingVersion = savedGradingVersion;
            row.GradingSource = savedGradingSource;
            row.GradedAt = savedGradedAt;
            row.Comment = savedComment;
        }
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
        selfEarned = a.SelfEarned,
        rubricScoresJson = Api.ParseJson(a.RubricScoresJson ?? "", null),
        aiSuggestionJson = AiRubricEvidence.IsCurrentSuggestion(a.AiSuggestionJson, a.UserAnswer, a.Full)
            ? Api.ParseJson(a.AiSuggestionJson ?? "", null) : null,
        answerStateJson = Api.ParseJson(a.AnswerStateJson ?? "", null),
        gradingVersion = a.GradingVersion,
        gradingSource = a.GradingSource,
        gradedAt = a.GradedAt,
        comment = a.Comment,
        rev = a.Rev,
        updatedAt = a.UpdatedAt,
    };

    public static object ToDto(RecordRow r) => new
    {
        gid = r.Gid,
        sourceDeviceId = r.SourceDeviceId,
        clientSessionId = r.ClientSessionId,
        paperGid = r.PaperGid,
        paperName = r.PaperName,
        name = r.Name,
        mode = r.Mode,
        sessionMode = r.SessionMode,
        sourceType = r.SourceType,
        sourceKey = r.SourceKey,
        preset = r.Preset,
        gradingStatus = r.GradingStatus,
        submissionId = r.SubmissionId,
        gradingVersion = r.GradingVersion,
        gradingSource = r.GradingSource,
        gradedAt = r.GradedAt,
        paperKindSnapshot = r.PaperKindSnapshot,
        profileSnapshot = r.ProfileSnapshot,
        status = r.Status,
        scope = r.Scope,
        startedAt = r.StartedAt,
        submittedAt = r.SubmittedAt,
        durationSec = r.DurationSec,
        score = r.Score,
        fullScore = r.FullScore,
        correctRate = r.CorrectRate,
        lastPosition = r.LastPosition,
        lastSavedAt = r.LastSavedAt,
        contentFingerprint = r.ContentFingerprint,
        settingsJson = Api.ParseJson(r.SettingsJson, null),
        selectionJson = Api.ParseJson(r.SelectionJson, null),
        markedJson = Api.ParseJson(r.MarkedJson, null),
        rev = r.Rev,
        updatedAt = r.UpdatedAt,
    };

    public static object ToDto(RecordItemRow i) => new
    {
        recordGid = i.RecordGid,
        questionGid = i.QuestionGid,
        position = i.Position,
        sourcePaperGid = i.SourcePaperGid,
        sourcePaperNameSnapshot = i.SourcePaperNameSnapshot,
        sourceSubjectSnapshot = i.SourceSubjectSnapshot,
        sourceProfileSnapshot = i.SourceProfileSnapshot,
        sourcePaperKindSnapshot = i.SourcePaperKindSnapshot,
        sourceScopeKey = i.SourceScopeKey,
        contentFingerprint = i.ContentFingerprint,
        rev = i.Rev,
        updatedAt = i.UpdatedAt,
    };

    public static object ToDto(DraftAnswerRow d) => new
    {
        recordGid = d.RecordGid,
        questionGid = d.QuestionGid,
        answerJson = Api.ParseJson(d.AnswerJson, null),
        marked = d.Marked != 0,
        spentSec = d.SpentSec,
        baseRev = d.BaseRev,
        rev = d.Rev,
        dirty = d.Dirty != 0,
        localUpdatedAt = d.LocalUpdatedAt,
        deviceId = d.DeviceId,
        updatedAt = d.UpdatedAt,
    };

    public static object ToDto(ReviewEventRow e) => new
    {
        eventId = e.EventId,
        accountSeq = e.AccountSeq,
        dedupeKey = e.DedupeKey,
        eventType = e.EventType,
        outcome = e.Outcome,
        recordGid = e.RecordGid,
        questionGid = e.QuestionGid,
        recordAnswerRev = e.RecordAnswerRev,
        actionId = e.ActionId,
        occurredAt = e.OccurredAt,
        deviceId = e.DeviceId,
        payload = Api.ParseJson(e.PayloadJson, null),
    };

    public static object ToDto(ReviewPreferenceRow p) => new
    {
        key = p.Key,
        value = p.Value,
        rev = p.Rev,
        updatedAt = p.UpdatedAt,
    };

    public static object ToDto(RecordTombstoneRow t) => new
    {
        recordGid = t.RecordGid,
        clientSessionId = t.ClientSessionId,
        deletedAt = t.DeletedAt,
        rev = t.Rev,
        createdAt = t.CreatedAt,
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
