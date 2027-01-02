using System.Text;
using System.Text.Json.Serialization;

namespace QBank.Server.Contracts;

/// <summary>第五阶段申论 V1 基础契约。独立于旧主观题判分；不得推断缺失配置。</summary>
public static class EssayTrainingContract
{
    public const int SchemaVersion = 1;
    public const string Practice = "practice";
    public const string Simulation = "simulation";
    public const int MaxPageBytes = 10 * 1024 * 1024;
    public const int MaxAttemptPages = 40;
    public const int MaxAttemptBytes = 100 * 1024 * 1024;

    public static readonly IReadOnlySet<string> QuestionKinds = new HashSet<string>(StringComparer.Ordinal)
    {
        "summary", "analysis", "countermeasure", "application", "essay",
    };

    public sealed record Paragraph(string Id, string Text);
    public sealed record Material(string Gid, int Revision, string Title, string[] ParagraphIds, [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] Paragraph[]? Paragraphs = null);
    public sealed record Point(string Id, string Text, int MaxCentipoints);
    public sealed record Question(string Gid, int Revision, string Kind, string[] MaterialGids,
        int MinWords, int MaxWords, int FullCentipoints, [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] Point[]? Rubric = null,
        [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] string[]? ReferenceAnswers = null,
        [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] string? FormatHint = null,
        [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] string? AnswerFormat = null);
    public sealed record Paper(string Gid, int Revision, int DurationMinutes, Material[] Materials, Question[] Questions);
    public sealed record Issue(string? QuestionGid, string Field, string Code);

    private static bool ValidId(string? value) => value is { Length: > 0 and <= 160 }
        && char.IsAsciiLetterOrDigit(value[0])
        && value.All(c => char.IsAsciiLetterOrDigit(c) || c is '.' or '_' or ':' or '-');
    private static bool UniqueIds(IEnumerable<string> ids) =>
        ids.All(ValidId) && ids.Distinct(StringComparer.Ordinal).Count() == ids.Count();

    /// <summary>缺项允许暂存；只有无错误的完整配置才可开放新申论入口。</summary>
    public static IReadOnlyList<Issue> Validate(Paper paper)
    {
        var issues = new List<Issue>();
        void PaperError(string field, string code) => issues.Add(new(null, field, code));
        // 旧卷 contentRev=0 可预检人工配置，发布阶段仍须冻结实际内容版本。
        if (!ValidId(paper.Gid) || paper.Revision < 0) PaperError("version", "INVALID_VERSION");
        if (paper.DurationMinutes is < 1 or > 360) PaperError("durationMinutes", "INVALID_DURATION");
        var materials = paper.Materials ?? [];
        var questions = paper.Questions ?? [];
        if (materials.Length is < 1 or > 100 || materials.Any(m => m is null)
            || !UniqueIds(materials.Select(m => m.Gid))) PaperError("materials", "INVALID_MATERIALS");
        foreach (var m in materials.Where(m => m is not null))
        {
            if (m.Revision < 1 || string.IsNullOrWhiteSpace(m.Title)
                || m.ParagraphIds is not { Length: > 0 } || !UniqueIds(m.ParagraphIds))
                PaperError("materials", "INVALID_MATERIAL_VERSION");
            if (m.Paragraphs is not null && (m.ParagraphIds is null
                || m.Paragraphs.Any(p => p is null || string.IsNullOrWhiteSpace(p.Text))
                || !m.ParagraphIds.SequenceEqual(m.Paragraphs.Select(p => p.Id), StringComparer.Ordinal)))
                PaperError("materials", "INVALID_PARAGRAPH_BODY");
        }
        if (questions.Length is < 1 or > 100 || questions.Any(q => q is null)
            || !UniqueIds(questions.Select(q => q.Gid))) PaperError("questions", "INVALID_QUESTIONS");
        var allowed = materials.Where(m => m is not null).Select(m => m.Gid).ToHashSet(StringComparer.Ordinal);
        foreach (var q in questions.Where(q => q is not null))
        {
            void Error(string field, string code) => issues.Add(new(q.Gid, field, code));
            if (q.Revision < 1) Error("revision", "INVALID_VERSION");
            if (q.Kind is null || !QuestionKinds.Contains(q.Kind)) Error("kind", "MISSING_KIND");
            if (q.MaterialGids is not { Length: > 0 } || !UniqueIds(q.MaterialGids)
                || q.MaterialGids.Any(g => !allowed.Contains(g)))
                Error("materialGids", "INVALID_MATERIAL_LINK");
            if (q.MinWords < 0 || q.MaxWords < 1 || q.MaxWords > 30000 || q.MinWords > q.MaxWords)
                Error("wordLimit", "INVALID_WORD_LIMIT");
            if (q.FullCentipoints is < 1 or > 100000) Error("fullCentipoints", "INVALID_FULL_SCORE");
            if (q.Rubric is { Length: > 0 } && (q.Rubric.Length > 80 || q.Rubric.Any(p => p is null)
                || !UniqueIds(q.Rubric.Select(p => p.Id))
                || q.Rubric.Any(p => string.IsNullOrWhiteSpace(p.Text) || p.MaxCentipoints <= 0)
                || q.Rubric.Sum(p => (long)p.MaxCentipoints) > q.FullCentipoints))
                Error("rubric", "INVALID_RUBRIC");
            if (q.FormatHint is not null && (q.FormatHint.Length > 500 || string.IsNullOrWhiteSpace(q.FormatHint)))
                Error("formatHint", "INVALID_FORMAT_HINT");
            if(q.AnswerFormat is not null && (q.AnswerFormat != EssayNoticeSections.Format || q.Kind != "application")) Error("answerFormat","INVALID_ANSWER_FORMAT");
            if (q.ReferenceAnswers is { Length: > 0 } && q.ReferenceAnswers.Any(string.IsNullOrWhiteSpace))
                Error("referenceAnswers", "INVALID_REFERENCE");
        }
        return issues;
    }

    /// <summary>批改预选可由用户本次调整；不改变编辑端人工关联。</summary>
    public static string[] DefaultGradeMaterials(Paper paper, Question question) =>
        question.Kind is "analysis" or "essay"
            ? paper.Materials.Select(m => m.Gid).ToArray() : question.MaterialGids.ToArray();

    /// <summary>Unicode 码点，忽略空白及换行，标点照计。禁止截断原文。</summary>
    public static int CountWords(string value) => value.EnumerateRunes().Count(r => !Rune.IsWhiteSpace(r));

    // 严格小于服务器截止时刻；恰好 T 不接受新关联。
    public static bool CanReceive(string mode, bool submitted, long now, long deadline) =>
        !submitted && (mode == Practice || (mode == Simulation && deadline > 0 && now < deadline));
    public static bool CanUseStudyTools(string mode, bool submitted) =>
        mode == Practice || (mode == Simulation && submitted);
    public static bool CanGrade(bool submitted, string? answer, int frozenPageCount) =>
        submitted && (!string.IsNullOrWhiteSpace(answer) || frozenPageCount > 0);
}



/// <summary>P0 外发授权绑定值。生产 S4 仍需后端持久化、原子核销、状态查询和审计。</summary>
public sealed record EssayModelDispatchBinding(string Owner, string AttemptGid, string QuestionGid,
    int AnswerRevision, int RubricRevision, string TargetService, string Model,
    IReadOnlyList<string> OrderedPageHashes, IReadOnlyList<string> OrderedMaterialRefs)
{
    public string Fingerprint()
    {
        // serialize exact ordered inputs; no answer text or raw photo bytes are stored in grants.
        var bytes = System.Text.Json.JsonSerializer.SerializeToUtf8Bytes(this);
        return Convert.ToHexStringLower(System.Security.Cryptography.SHA256.HashData(bytes));
    }
}

/// <summary>单进程 P0 验证一次性授权；禁止把本对象当作可跨进程部署的生产凭据。</summary>
public sealed class EssayDispatchGrant
{
    private readonly string _fingerprint;
    private int _consumed;
    private EssayDispatchGrant(string fingerprint) => _fingerprint = fingerprint;
    public static EssayDispatchGrant? Approve(EssayModelDispatchBinding binding, bool explicitConsent) =>
        explicitConsent ? new(binding.Fingerprint()) : null;
    public bool TryConsume(EssayModelDispatchBinding current) =>
        _fingerprint == current.Fingerprint() && Interlocked.CompareExchange(ref _consumed, 1, 0) == 0;
}
