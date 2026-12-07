using System.Text.Json;
using System.Text.Json.Nodes;

namespace QBank.Server.Contracts;

/// <summary>Raised when a session wire payload violates the shared structural contract.</summary>
public sealed class ContractValidationException : Exception
{
    public ContractValidationException(string field, string message)
        : base($"{field}: {message}")
    {
        Field = field;
    }

    /// <summary>The offending wire field, for example <c>settings.order</c>.</summary>
    public string Field { get; }
}

/// <summary>
/// Session/record/review contract constants and normalization.
/// This type validates and preserves client results; it never judges answers.
/// </summary>
public static class SessionContract
{
    public const int SchemaVersion = 1;

    public const string PaperKindReal = "real";
    public const string PaperKindMock = "mock";
    public const string PaperKindSection = "section";
    public const string PaperKindExercise = "exercise";
    public const string PaperKindOther = "other";

    public const string SessionModeExam = "exam";
    public const string SessionModePractice = "practice";
    public const string SessionModeRecite = "recite";
    public const string SessionModeReview = "review";

    public const string SourceTypePaper = "paper";
    public const string SourceTypeScope = "scope";
    public const string SourceTypeRecordWrong = "record_wrong";
    public const string SourceTypeFavorite = "favorite";
    public const string SourceTypeReviewDue = "review_due";
    public const string SourceTypeManual = "manual";

    /// <summary>没有成绩记录可挂载时，手动复习状态使用的保留 recordGid。</summary>
    public const string ManualRecordGid = "manual";

    public const string RecordStatusOngoing = "ongoing";
    public const string RecordStatusDone = "done";
    public const string RecordStatusAbandoned = "abandoned";

    public const string GradingStatusNotRequired = "not_required";
    public const string GradingStatusPendingReview = "pending_review";
    public const string GradingStatusComplete = "complete";

    public const string ReviewEventTypeResult = "result";
    public const string ReviewEventTypeWithdrawn = "withdrawn";
    public const string ReviewEventTypeManualOverride = "manual_override";

    public static readonly IReadOnlyList<string> PaperKinds = Array.AsReadOnly(new[]
    {
        PaperKindReal, PaperKindMock, PaperKindSection, PaperKindExercise, PaperKindOther,
    });

    public static readonly IReadOnlyList<string> SessionModes = Array.AsReadOnly(new[]
    {
        SessionModeExam, SessionModePractice, SessionModeRecite, SessionModeReview,
    });

    public static readonly IReadOnlyList<string> SourceTypes = Array.AsReadOnly(new[]
    {
        SourceTypePaper, SourceTypeScope, SourceTypeRecordWrong,
        SourceTypeFavorite, SourceTypeReviewDue, SourceTypeManual,
    });

    public static readonly IReadOnlyList<string> RecordStatuses = Array.AsReadOnly(new[]
    {
        RecordStatusOngoing, RecordStatusDone, RecordStatusAbandoned,
    });

    public static readonly IReadOnlyList<string> GradingStatuses = Array.AsReadOnly(new[]
    {
        GradingStatusNotRequired, GradingStatusPendingReview, GradingStatusComplete,
    });

    public static readonly IReadOnlyList<string> ReviewEventTypes = Array.AsReadOnly(new[]
    {
        ReviewEventTypeResult, ReviewEventTypeWithdrawn, ReviewEventTypeManualOverride,
    });

    public static readonly IReadOnlyList<string> ReviewOutcomes = Array.AsReadOnly(new[]
    {
        "correct", "partial", "wrong", "skipped",
    });

    private static readonly IReadOnlyList<string> QuestionTypes = Array.AsReadOnly(new[]
    {
        "single", "multi", "uncertain", "judge", "fill", "subjective", "match", "order",
    });

    private static readonly IReadOnlyList<string> OrderModes = Array.AsReadOnly(new[]
    {
        "paper", "random",
    });

    private static readonly IReadOnlyList<string> FeedbackModes = Array.AsReadOnly(new[]
    {
        "immediate", "after_confirm", "after_submit", "none",
    });

    private static readonly Dictionary<string, string> QuestionTypeAliases = new(StringComparer.Ordinal)
    {
        ["truefalse"] = "judge",
        ["true_false"] = "judge",
        ["判断"] = "judge",
    };

    private static readonly HashSet<string> PaperKindSet = new(PaperKinds, StringComparer.Ordinal);
    private static readonly HashSet<string> SessionModeSet = new(SessionModes, StringComparer.Ordinal);
    private static readonly HashSet<string> SourceTypeSet = new(SourceTypes, StringComparer.Ordinal);
    private static readonly HashSet<string> RecordStatusSet = new(RecordStatuses, StringComparer.Ordinal);
    private static readonly HashSet<string> GradingStatusSet = new(GradingStatuses, StringComparer.Ordinal);
    private static readonly HashSet<string> ReviewEventTypeSet = new(ReviewEventTypes, StringComparer.Ordinal);
    private static readonly HashSet<string> ReviewOutcomeSet = new(ReviewOutcomes, StringComparer.Ordinal);
    private static readonly HashSet<string> QuestionTypeSet = new(QuestionTypes, StringComparer.Ordinal);
    private static readonly HashSet<string> OrderModeSet = new(OrderModes, StringComparer.Ordinal);
    private static readonly HashSet<string> FeedbackModeSet = new(FeedbackModes, StringComparer.Ordinal);

    /// <summary>Paper kinds are stored as lower-case strings; absent/null means <c>other</c>.</summary>
    public static string? NormalizePaperKind(string? raw)
    {
        if (raw is null) return PaperKindOther;
        var value = raw.Trim().ToLowerInvariant();
        return PaperKindSet.Contains(value) ? value : null;
    }

    /// <summary>Canonicalizes known question-type aliases without interpreting an answer.</summary>
    public static string? NormalizeQuestionType(string? raw)
    {
        if (raw is null) return null;
        var value = raw.Trim();
        if (value.Length == 0) return null;
        var lowered = value.ToLowerInvariant();
        if (QuestionTypeSet.Contains(lowered)) return lowered;
        return QuestionTypeAliases.TryGetValue(lowered, out var canonical) ? canonical : null;
    }

    /// <summary>Only the legacy answer status <c>right</c> is renamed to <c>correct</c>.</summary>
    public static string? NormalizeAnswerStatus(string? raw) =>
        raw == "right" ? "correct" : raw;

    /// <summary>Validates and clones a full session, retaining every unknown field.</summary>
    public static JsonObject NormalizeSession(JsonNode? payload)
    {
        var session = CopyObject(payload, "session");
        ValidateSchemaVersion(session, required: true);
        ValidateRequiredString(session, "clientSessionId", "clientSessionId", 160);
        ValidateEnum(session, "sessionMode", SessionModeSet, required: true);
        ValidateEnum(session, "sourceType", SourceTypeSet, required: true);
        ValidateEnum(session, "status", RecordStatusSet, required: true);
        ValidateEnum(session, "gradingStatus", GradingStatusSet, required: false);
        NormalizeOptionalPaperKind(session, "paperKindSnapshot", "paperKindSnapshot", nullIsAllowed: true);
        ValidateNonNegativeInteger(session, "lastPosition", required: false);
        ValidateNonNegativeInteger(session, "lastSavedAt", required: false);
        ValidateNonNegativeInteger(session, "startedAt", required: false);
        ValidateNonNegativeInteger(session, "submittedAt", required: false);
        ValidateNonNegativeInteger(session, "durationSec", required: false);
        ValidateSettings(session);
        return session;
    }

    /// <summary>
    /// Validates the optional session fields on a legacy or current record.
    /// Nested session/items/answers are normalized while unknown fields survive.
    /// </summary>
    public static JsonObject NormalizeRecord(JsonNode? payload)
    {
        var record = CopyObject(payload, "record");
        ValidateSchemaVersion(record, required: false);
        ValidateEnum(record, "status", RecordStatusSet, required: false);
        ValidateEnum(record, "gradingStatus", GradingStatusSet, required: false);
        NormalizeOptionalPaperKind(record, "paperKindSnapshot", "paperKindSnapshot", nullIsAllowed: true);
        NormalizeOptionalPaperKind(record, "sourceKind", "sourceKind", nullIsAllowed: true);
        ValidateNonNegativeInteger(record, "lastPosition", required: false);
        ValidateNonNegativeInteger(record, "lastSavedAt", required: false);
        ValidateNonNegativeInteger(record, "startedAt", required: false);
        ValidateNonNegativeInteger(record, "submittedAt", required: false);
        ValidateNonNegativeInteger(record, "durationSec", required: false);

        if (record.TryGetPropertyValue("session", out var sessionNode) && sessionNode is not null)
        {
            record["session"] = NormalizeSession(sessionNode);
        }

        if (record.TryGetPropertyValue("items", out var itemsNode) && itemsNode is JsonArray items)
        {
            for (var i = 0; i < items.Count; i++)
            {
                if (items[i] is not JsonObject item) continue;
                var path = $"items[{i}]";
                NormalizeOptionalPaperKind(item, "paperKindSnapshot",
                    $"{path}.paperKindSnapshot", nullIsAllowed: true);
                NormalizeOptionalPaperKind(item, "sourcePaperKindSnapshot",
                    $"{path}.sourcePaperKindSnapshot", nullIsAllowed: true);
                ValidateNonNegativeInteger(item, "position", required: false, path);
            }
        }

        if (record.TryGetPropertyValue("answers", out var answersNode) && answersNode is JsonArray answers)
        {
            for (var i = 0; i < answers.Count; i++)
            {
                if (answers[i] is JsonObject answer) answers[i] = NormalizeRecordAnswer(answer);
            }
        }

        return record;
    }

    /// <summary>Normalizes a stored answer/question status and preserves scoring fields verbatim.</summary>
    public static JsonObject NormalizeRecordAnswer(JsonNode? payload)
    {
        var answer = CopyObject(payload, "answer");
        if (answer.TryGetPropertyValue("status", out var statusNode) && statusNode is not null)
        {
            if (!TryGetString(statusNode, out var status))
            {
                throw Invalid("status", "must be a string");
            }

            answer["status"] = NormalizeAnswerStatus(status);
        }

        if (answer.TryGetPropertyValue("type", out var typeNode) && typeNode is not null)
        {
            if (!TryGetString(typeNode, out var type))
            {
                throw Invalid("type", "must be a string");
            }

            var normalizedType = NormalizeQuestionType(type);
            if (normalizedType is not null)
            {
                answer["type"] = normalizedType;
            }
        }

        return answer;
    }

    /// <summary>Normalizes paper metadata and applies the documented <c>other</c> default.</summary>
    public static JsonObject NormalizePaperMetadata(JsonNode? payload)
    {
        var paper = CopyObject(payload, "paper");
        if (!paper.TryGetPropertyValue("sourceKind", out var kindNode) || kindNode is null)
        {
            paper["sourceKind"] = PaperKindOther;
        }

        NormalizeOptionalPaperKind(paper, "sourceKind", "sourceKind", nullIsAllowed: false);
        ValidateNonNegativeInteger(paper, "contentRev", required: false);
        return paper;
    }

    /// <summary>Validates a review event, including its occurrence time and deterministic dedupe key.</summary>
    public static JsonObject NormalizeReviewEvent(JsonNode? payload)
    {
        var reviewEvent = CopyObject(payload, "reviewEvent");
        ValidateRequiredString(reviewEvent, "eventId", "eventId", 160);
        ValidateEnum(reviewEvent, "eventType", ReviewEventTypeSet, required: true);
        ValidateEnum(reviewEvent, "outcome", ReviewOutcomeSet, required: true);
        ValidateNonNegativeInteger(reviewEvent, "occurredAt", required: true);
        ValidateRequiredString(reviewEvent, "recordGid", "recordGid", 160);
        ValidateRequiredString(reviewEvent, "questionGid", "questionGid", 160);

        var eventType = GetRequiredString(reviewEvent, "eventType");
        var recordGid = GetRequiredString(reviewEvent, "recordGid");
        var questionGid = GetRequiredString(reviewEvent, "questionGid");
        long? answerRev = null;
        string? actionId = null;

        if (eventType == ReviewEventTypeResult)
        {
            ValidatePositiveInteger(reviewEvent, "recordAnswerRev", required: true);
            answerRev = GetLong(reviewEvent, "recordAnswerRev");
        }
        else if (eventType == ReviewEventTypeManualOverride)
        {
            ValidateRequiredString(reviewEvent, "actionId", "actionId", 160);
            actionId = GetRequiredString(reviewEvent, "actionId");
        }

        var expected = ReviewDedupeKey(eventType, recordGid, questionGid, answerRev, actionId);
        ValidateRequiredString(reviewEvent, "dedupeKey", "dedupeKey", 500);
        var actualDedupeKey = GetRequiredString(reviewEvent, "dedupeKey");
        if (!string.Equals(actualDedupeKey, expected, StringComparison.Ordinal))
        {
            throw Invalid("dedupeKey", $"must be {expected}");
        }

        return reviewEvent;
    }

    /// <summary>
    /// Builds the account-scoped idempotency key for a review result, withdrawal or manual action.
    /// </summary>
    public static string ReviewDedupeKey(
        string eventType,
        string recordGid,
        string questionGid,
        long? answerRev = null,
        string? actionId = null)
    {
        if (string.IsNullOrWhiteSpace(recordGid))
        {
            throw Invalid("recordGid", "is required");
        }

        if (string.IsNullOrWhiteSpace(questionGid))
        {
            throw Invalid("questionGid", "is required");
        }

        switch (eventType)
        {
            case ReviewEventTypeResult:
                if (answerRev is null or < 1)
                {
                    throw Invalid("answerRev", "must be a positive integer");
                }

                return $"result:{recordGid}:{questionGid}:{answerRev.Value}";
            case ReviewEventTypeWithdrawn:
                return $"withdraw:{recordGid}:{questionGid}";
            case ReviewEventTypeManualOverride:
                if (string.IsNullOrWhiteSpace(actionId))
                {
                    throw Invalid("actionId", "is required for manual_override");
                }

                return $"manual:{recordGid}:{questionGid}:{actionId}";
            default:
                throw Invalid("eventType", "must be result, withdrawn or manual_override");
        }
    }

    private static void ValidateSettings(JsonObject session)
    {
        if (!session.TryGetPropertyValue("settings", out var settingsNode) || settingsNode is null)
        {
            throw Invalid("settings", "is required");
        }

        if (settingsNode is not JsonObject settings)
        {
            throw Invalid("settings", "must be an object");
        }

        var timingEnabled = settings["timingEnabled"];
        if (timingEnabled is null || !TryGetBoolean(timingEnabled, out _))
        {
            throw Invalid("settings.timingEnabled", "must be a boolean");
        }

        if (!settings.TryGetPropertyValue("durationMin", out var durationNode)
            || durationNode is null
            || !TryGetDouble(durationNode, out var duration)
            || !double.IsFinite(duration)
            || duration < 0)
        {
            throw Invalid("settings.durationMin", "must be a non-negative finite number");
        }

        ValidateEnum(settings, "order", OrderModeSet, required: true, "settings");
        ValidateEnum(settings, "feedback", FeedbackModeSet, required: true, "settings");
        ValidateEnum(settings, "showAnalysis", FeedbackModeSet, required: false, "settings");

        if (settings.TryGetPropertyValue("includePartialWrong", out var includePartial)
            && includePartial is not null
            && !TryGetBoolean(includePartial, out _))
        {
            throw Invalid("settings.includePartialWrong", "must be a boolean");
        }
    }

    private static void ValidateSchemaVersion(JsonObject root, bool required)
    {
        if (!root.TryGetPropertyValue("schemaVersion", out var versionNode) || versionNode is null)
        {
            if (required) throw Invalid("schemaVersion", "is required");
            return;
        }

        if (!TryGetLong(versionNode, out var version) || version != SchemaVersion)
        {
            throw Invalid("schemaVersion", $"must be {SchemaVersion}");
        }
    }

    private static void ValidateRequiredString(
        JsonObject root, string property, string field, int maxLength)
    {
        if (!root.TryGetPropertyValue(property, out var node)
            || node is null
            || !TryGetString(node, out var value)
            || string.IsNullOrWhiteSpace(value))
        {
            throw Invalid(field, "is required and must be a non-empty string");
        }

        if (value.Length > maxLength)
        {
            throw Invalid(field, $"must not exceed {maxLength} characters");
        }
    }

    private static string GetRequiredString(JsonObject root, string property) =>
        root[property]!.GetValue<string>();

    private static void ValidateEnum(
        JsonObject root,
        string property,
        HashSet<string> allowed,
        bool required,
        string? path = null)
    {
        var field = FieldPath(path, property);
        if (!root.TryGetPropertyValue(property, out var node) || node is null)
        {
            if (required) throw Invalid(field, "is required");
            return;
        }

        if (!TryGetString(node, out var value) || !allowed.Contains(value))
        {
            throw Invalid(field, $"must be one of: {string.Join(", ", allowed.OrderBy(x => x, StringComparer.Ordinal))}");
        }
    }

    private static void NormalizeOptionalPaperKind(
        JsonObject root, string property, string field, bool nullIsAllowed)
    {
        if (!root.TryGetPropertyValue(property, out var node))
        {
            return;
        }

        if (node is null)
        {
            if (nullIsAllowed) return;
            throw Invalid(field, "must be a paper kind string");
        }

        if (!TryGetString(node, out var raw))
        {
            throw Invalid(field, "must be a paper kind string");
        }

        var normalized = NormalizePaperKind(raw);
        if (normalized is null)
        {
            throw Invalid(field, $"must be one of: {string.Join(", ", PaperKinds)}");
        }

        root[property] = normalized;
    }

    private static void ValidateNonNegativeInteger(
        JsonObject root, string property, bool required, string? path = null)
    {
        var field = FieldPath(path, property);
        if (!root.TryGetPropertyValue(property, out var node) || node is null)
        {
            if (required) throw Invalid(field, "is required");
            return;
        }

        if (!TryGetLong(node, out var value) || value < 0)
        {
            throw Invalid(field, "must be a non-negative integer");
        }
    }

    private static void ValidatePositiveInteger(JsonObject root, string property, bool required)
    {
        if (!root.TryGetPropertyValue(property, out var node) || node is null)
        {
            if (required) throw Invalid(property, "is required");
            return;
        }

        if (!TryGetLong(node, out var value) || value < 1)
        {
            throw Invalid(property, "must be a positive integer");
        }
    }

    private static long GetLong(JsonObject root, string property) =>
        TryGetLong(root[property]!, out var value)
            ? value
            : throw Invalid(property, "must be a positive integer");

    private static JsonObject CopyObject(JsonNode? payload, string field)
    {
        if (payload is not JsonObject root)
        {
            throw Invalid(field, "must be an object");
        }

        return root.DeepClone() as JsonObject
            ?? throw Invalid(field, "must be an object");
    }

    private static bool TryGetString(JsonNode node, out string value)
    {
        if (node is JsonValue jsonValue && jsonValue.TryGetValue<string>(out var parsed))
        {
            value = parsed;
            return true;
        }

        value = "";
        return false;
    }

    private static bool TryGetBoolean(JsonNode node, out bool value)
    {
        if (node is JsonValue jsonValue && jsonValue.TryGetValue<bool>(out var parsed))
        {
            value = parsed;
            return true;
        }

        value = false;
        return false;
    }

    private static bool TryGetLong(JsonNode node, out long value)
    {
        var element = JsonSerializer.SerializeToElement(node);
        if (element.ValueKind == JsonValueKind.Number && element.TryGetInt64(out var parsed))
        {
            value = parsed;
            return true;
        }

        value = 0;
        return false;
    }

    private static bool TryGetDouble(JsonNode node, out double value)
    {
        var element = JsonSerializer.SerializeToElement(node);
        if (element.ValueKind == JsonValueKind.Number && element.TryGetDouble(out var parsed))
        {
            value = parsed;
            return true;
        }

        value = 0;
        return false;
    }

    private static string FieldPath(string? path, string property) =>
        string.IsNullOrEmpty(path) ? property : $"{path}.{property}";

    private static ContractValidationException Invalid(string field, string message) =>
        new(field, message);
}
