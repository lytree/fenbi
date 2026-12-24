using System.Text.Json;

namespace QBank.Server.Grading;

public sealed record AttemptPackageIssue(string Code, string Message, int? Position = null, string QuestionGid = "");

public sealed record AttemptAnswer(
    string QuestionGid,
    string StableNo,
    int Position,
    string? AnswerStateJson,
    string UserAnswer,
    bool Marked,
    int SpentSec,
    JsonElement? ClientResult,
    IReadOnlyList<string> MediaIds);

public sealed record AttemptSnapshot(string QuestionGid, string Fingerprint, string ContentJson);

public sealed record AttemptPackage
{
    public string SubmissionId { get; init; } = "";
    public string RecordGid { get; init; } = "";
    public string ClientSessionId { get; init; } = "";
    public string PaperGid { get; init; } = "";
    public string PaperName { get; init; } = "";
    public string Status { get; init; } = "done";
    public string SessionMode { get; init; } = "exam";
    public string SourceType { get; init; } = "paper";
    public string SourceKey { get; init; } = "";
    public string Scope { get; init; } = "";
    public string ContentFingerprint { get; init; } = "";
    public string TargetPaperGid { get; init; } = "";
    public long StartedAt { get; init; }
    public long SubmittedAt { get; init; }
    public int DurationSec { get; init; }
    public IReadOnlyList<string> Marked { get; init; } = [];
    public IReadOnlyList<AttemptAnswer> Answers { get; init; } = [];
    public IReadOnlyList<AttemptSnapshot> Snapshots { get; init; } = [];
    public JsonElement? ClientSummary { get; init; }
}

public static class AttemptPackageParser
{
    public const int CurrentSchema = 1;
    public const string GradingVersion = "server-judge-v1";

    public static (AttemptPackage? Package, List<AttemptPackageIssue> Issues) Parse(JsonElement root)
    {
        var issues = new List<AttemptPackageIssue>();
        if (root.ValueKind != JsonValueKind.Object)
        {
            issues.Add(new("BAD_PACKAGE", "作答包根节点必须是对象"));
            return (null, issues);
        }
        var schema = Api.Int(root, "schemaVersion", 0);
        if (schema != CurrentSchema)
            issues.Add(new("UNSUPPORTED_SCHEMA", $"仅支持 schemaVersion={CurrentSchema}"));
        var submissionId = Api.Text(root, "submissionId").Trim();
        if (submissionId.Length is 0 or > 160)
            issues.Add(new("MISSING_SUBMISSION_ID", "submissionId 必填且不超过 160 字符"));

        var record = root.TryGetProperty("record", out var r) && r.ValueKind == JsonValueKind.Object ? r : default;
        if (record.ValueKind != JsonValueKind.Object)
        {
            issues.Add(new("MISSING_RECORD", "record 必填"));
            return (null, issues);
        }
        var recordGid = Api.Text(record, "recordGid").Trim();
        var paperGid = Api.Text(record, "paperGid", Api.Text(root, "targetPaperGid")).Trim();
        if (!IsId(recordGid)) issues.Add(new("INVALID_RECORD_GID", "record.recordGid 无效"));
        if (paperGid.Length == 0) issues.Add(new("MISSING_PAPER", "record.paperGid 必填；无法匹配试卷时请先选择"));
        var status = Api.Text(record, "status", "done");
        if (status is not ("done" or "ongoing" or "abandoned"))
            issues.Add(new("INVALID_STATUS", "record.status 只能是 ongoing/done/abandoned"));

        if (!root.TryGetProperty("answers", out var answerNodes) || answerNodes.ValueKind != JsonValueKind.Array)
        {
            issues.Add(new("MISSING_ANSWERS", "answers 必须是数组"));
            return (null, issues);
        }
        if (answerNodes.GetArrayLength() is < 1 or > 20000)
            issues.Add(new("INVALID_ANSWER_COUNT", "answers 数量必须在 1–20000 之间"));

        var answers = new List<AttemptAnswer>();
        var seenQuestions = new HashSet<string>(StringComparer.Ordinal);
        var seenPositions = new HashSet<int>();
        var index = 0;
        foreach (var node in answerNodes.EnumerateArray())
        {
            if (node.ValueKind != JsonValueKind.Object)
            {
                issues.Add(new("INVALID_ANSWER", "每题答案必须是对象", index));
                index++;
                continue;
            }
            var questionGid = Api.Text(node, "questionGid").Trim();
            var position = Api.Int(node, "position", -1);
            if (!IsId(questionGid))
                issues.Add(new("INVALID_QUESTION_GID", "questionGid 无效", index, questionGid));
            if (position < 0 || position > 19999)
                issues.Add(new("INVALID_POSITION", "position 必须在 0–19999", index, questionGid));
            var identity = questionGid.Length > 0 ? questionGid : $"#{position}";
            if (!seenQuestions.Add(identity))
                issues.Add(new("DUPLICATE_QUESTION", $"同一题重复：{questionGid}", position, questionGid));
            if (!seenPositions.Add(position))
                issues.Add(new("DUPLICATE_POSITION", $"题序重复：{position}", position, questionGid));

            var state = node.TryGetProperty("answerState", out var stateNode) && stateNode.ValueKind is not JsonValueKind.Null
                ? stateNode.GetRawText() : null;
            if (stateNode.ValueKind == JsonValueKind.Object)
            {
                if (Api.Int(stateNode, "version", 1) != 1)
                    issues.Add(new("UNSUPPORTED_ANSWER_STATE", "answerState.version 不受支持", position, questionGid));
                var kind = Api.Text(stateNode, "kind");
                var supportedKinds = new HashSet<string>(StringComparer.OrdinalIgnoreCase)
                {
                    "single", "multi", "uncertain", "judge", "text", "blanks", "number",
                    "match", "order", "subjective",
                };
                if (kind.Length == 0)
                    issues.Add(new("INVALID_ANSWER_STATE", "answerState.kind 缺失", position, questionGid));
                else if (!supportedKinds.Contains(kind))
                    issues.Add(new("INVALID_ANSWER_STATE", $"不支持的 answerState.kind：{kind}", position, questionGid));
            }
            var mediaIds = new List<string>();
            if (node.TryGetProperty("attachments", out var attachments) && attachments.ValueKind == JsonValueKind.Array)
            {
                foreach (var attachment in attachments.EnumerateArray())
                {
                    var mediaId = Api.Text(attachment, "mediaId");
                    if (mediaId.Length > 0) mediaIds.Add(mediaId);
                }
            }
            answers.Add(new AttemptAnswer(
                questionGid, Api.Text(node, "stableNo"), position, state,
                Api.Text(node, "userAnswer"),
                node.TryGetProperty("marked", out var markedNode) && markedNode.ValueKind == JsonValueKind.True,
                Math.Clamp(Api.Int(node, "spentSec"), 0, int.MaxValue),
                node.TryGetProperty("clientResult", out var cr) && cr.ValueKind == JsonValueKind.Object ? cr.Clone() : null,
                mediaIds));
            index++;
        }

        if (root.TryGetProperty("attachments", out var attachmentNodes)
            && attachmentNodes.ValueKind == JsonValueKind.Array)
        {
            foreach (var attachment in attachmentNodes.EnumerateArray())
            {
                var path = Api.Text(attachment, "path");
                if (path.Length > 0 && (path.Length > 260 || Path.IsPathRooted(path)
                    || path.Contains('\\') || path.Contains("..", StringComparison.Ordinal)
                    || path.StartsWith('/')))
                {
                    issues.Add(new("UNSAFE_ATTACHMENT_PATH", $"附件路径不安全：{path}"));
                }
                if (!attachment.TryGetProperty("sha256", out var hashNode)
                    || !System.Text.RegularExpressions.Regex.IsMatch(
                        hashNode.GetString() ?? "", "^[a-fA-F0-9]{64}$"))
                    issues.Add(new("INVALID_ATTACHMENT_HASH", "附件缺少有效 SHA-256"));
            }
        }

        var snapshots = new List<AttemptSnapshot>();
        if (root.TryGetProperty("questionSnapshots", out var snapshotNodes)
            && snapshotNodes.ValueKind == JsonValueKind.Array)
        {
            foreach (var node in snapshotNodes.EnumerateArray())
            {
                var gid = Api.Text(node, "questionGid");
                if (gid.Length == 0 || !node.TryGetProperty("content", out var content)
                    || content.ValueKind != JsonValueKind.Object)
                {
                    issues.Add(new("INVALID_SNAPSHOT", "题目快照必须包含 questionGid 和对象 content"));
                    continue;
                }
                var json = content.GetRawText();
                if (json.Length > 2_000_000)
                    issues.Add(new("SNAPSHOT_TOO_LARGE", $"题目 {gid} 的快照超过 2MB", null, gid));
                snapshots.Add(new(gid, Api.Text(node, "fingerprint"), json));
            }
        }

        var package = new AttemptPackage
        {
            SubmissionId = submissionId,
            RecordGid = recordGid,
            ClientSessionId = Api.Text(record, "clientSessionId"),
            PaperGid = paperGid.Length > 0 ? paperGid : Api.Text(root, "targetPaperGid"),
            PaperName = Api.Text(record, "paperName"),
            Status = status,
            SessionMode = Api.Text(record, "sessionMode", "exam"),
            SourceType = Api.Text(record, "sourceType", "paper"),
            SourceKey = Api.Text(record, "sourceKey"),
            Scope = Api.Text(record, "scope"),
            ContentFingerprint = Api.Text(record, "contentFingerprint"),
            StartedAt = ReadInt64(record, "startedAt"),
            SubmittedAt = ReadInt64(record, "submittedAt"),
            DurationSec = Math.Max(0, Api.Int(record, "durationSec")),
            Marked = ReadStringArray(record, "marked"),
            Answers = answers,
            Snapshots = snapshots,
            ClientSummary = record.TryGetProperty("clientSummary", out var summary) ? summary.Clone() : null,
        };
        return issues.Count == 0 ? (package, issues) : (null, issues);
    }

    private static long ReadInt64(JsonElement element, string name) =>
        element.TryGetProperty(name, out var node) && node.ValueKind == JsonValueKind.Number
        && node.TryGetInt64(out var value) ? Math.Max(0, value) : 0;

    public static bool IsId(string value) =>
        value.Length is > 0 and <= 160 && value.All(c => char.IsLetterOrDigit(c) || c is '_' or '.' or ':' or '-');

    private static IReadOnlyList<string> ReadStringArray(JsonElement root, string name)
    {
        if (!root.TryGetProperty(name, out var node) || node.ValueKind != JsonValueKind.Array) return [];
        return node.EnumerateArray().Where(x => x.ValueKind == JsonValueKind.String)
            .Select(x => x.GetString() ?? "").Where(x => x.Length <= 160).Distinct().Take(20000).ToList();
    }
}
