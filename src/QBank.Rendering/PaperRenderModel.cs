using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using System.Text.Json.Nodes;

namespace QBank.Rendering;

public static class AnswerModes
{
    public const string Student = "student";
    public const string Practice = "practice";
    public const string Teacher = "teacher";
    public static readonly string[] All = [Student, Practice, Teacher];

    public static string Normalize(string? value) => value switch
    {
        Practice => Practice,
        Teacher => Teacher,
        _ => Student,
    };
}

public sealed record PaperSourceQuestion
{
    public string Gid { get; init; } = "";
    public int Position { get; init; }
    public string Type { get; init; } = "single";
    public string Stem { get; init; } = "";
    public string Material { get; init; } = "";
    public string OptionsJson { get; init; } = "[]";
    public string Answer { get; init; } = "";
    public string Analysis { get; init; } = "";
    public double Score { get; init; }
    public string OptionLayout { get; init; } = "";
    public string ResponseJson { get; init; } = "";
    public string GradingJson { get; init; } = "";
    public int Disabled { get; init; }
}

public sealed record PaperSource
{
    public string Gid { get; init; } = "";
    public string Name { get; init; } = "";
    public string Description { get; init; } = "";
    public string Mode { get; init; } = "";
    public int DurationMin { get; init; }
    public double TotalScore { get; init; }
    public string ConfigJson { get; init; } = "";
    public int ContentRev { get; init; }
    public IReadOnlyList<PaperSourceQuestion> Questions { get; init; } = [];
}

public sealed class PaperFingerprint
{
    public string Compute(PaperSource paper)
    {
        // 只纳入影响题目内容或打印版式的卷级字段；更新时间、Rev 等元数据不参与。
        var canonical = new
        {
            schema = FormulaContract.SchemaVersion,
            paper.Gid,
            paper.Name,
            paper.Description,
            paper.Mode,
            paper.DurationMin,
            paper.TotalScore,
            paper.ConfigJson,
            questions = paper.Questions
                .Where(q => q.Disabled == 0)
                .OrderBy(q => q.Position).ThenBy(q => q.Gid, StringComparer.Ordinal)
                .Select(q => new
                {
                    q.Gid, q.Position, q.Type, q.Stem, q.Material, q.OptionsJson,
                    q.Answer, q.Analysis, q.Score, q.OptionLayout, q.ResponseJson, q.GradingJson,
                }),
        };
        var json = JsonSerializer.Serialize(canonical, new JsonSerializerOptions(JsonSerializerDefaults.Web));
        return Convert.ToHexStringLower(SHA256.HashData(Encoding.UTF8.GetBytes(json)));
    }
}

public sealed class PaperRenderModelBuilder
{
    public PaperRenderModel Build(PaperSource source, string answerMode, string fingerprint)
    {
        var mode = AnswerModes.Normalize(answerMode);
        var questions = source.Questions.Where(q => q.Disabled == 0)
            .OrderBy(q => q.Position).ThenBy(q => q.Gid, StringComparer.Ordinal)
            .Select((q, index) => BuildQuestion(q, index + 1, mode)).ToList();
        var formulas = new Dictionary<string, FormulaResource>(StringComparer.Ordinal);
        var images = new SortedSet<string>(StringComparer.Ordinal);
        foreach (var field in questions.SelectMany(q => q.ContentFields))
        {
            foreach (var formula in LatexSegmenter.Extract(field.Text))
            {
                var normalized = FormulaContract.NormalizeTex(formula.Tex);
                var key = FormulaContract.Key(normalized, formula.Display);
                formulas.TryAdd(key, new FormulaResource(key, normalized, formula.Display));
            }
            foreach (var image in MarkdownResourceScanner.ImageReferences(field.Text)) images.Add(image);
        }
        var resources = formulas.Values.OrderBy(f => f.Key).Select(f => new RenderResource
        {
            Kind = "formula", Reference = f.Tex, Key = f.Key,
            Url = $"/v1/rendering/formulas/{f.Key}", Status = "pending",
        }).Concat(images.Select(image => new RenderResource
        {
            Kind = "image", Reference = image, Url = image, Status = "pending",
        })).ToList();
        return new PaperRenderModel
        {
            SchemaVersion = 1,
            PaperGid = source.Gid,
            Title = source.Name,
            Description = source.Description,
            DurationMinutes = source.DurationMin,
            TotalScore = source.TotalScore,
            ConfigJson = source.ConfigJson,
            ContentFingerprint = fingerprint,
            AnswerMode = mode,
            Questions = questions,
            Formulas = formulas.Values.OrderBy(f => f.Key).ToList(),
            Images = images.ToList(),
            Resources = resources,
            MissingResources = [],
            RendererVersion = $"{FormulaContract.RendererName}@{FormulaContract.RendererVersion}",
            TemplateVersion = PaperRenderModel.CurrentTemplateVersion,
        };
    }

    private static PaperRenderQuestion BuildQuestion(PaperSourceQuestion q, int number, string mode)
    {
        var options = ParseStringArray(q.OptionsJson);
        var response = ParseObject(q.ResponseJson);
        var showAnswers = mode != AnswerModes.Student;
        var fields = new List<ContentField>();
        void Add(string name, string? text)
        {
            if (!string.IsNullOrWhiteSpace(text)) fields.Add(new ContentField(name, text!));
        }
        Add("material", q.Material);
        Add("stem", q.Stem);
        for (var i = 0; i < options.Count; i++) Add($"option{i + 1}", options[i]);
        if (showAnswers)
        {
            Add("answer", q.Answer);
            Add("analysis", q.Analysis);
            if (mode == AnswerModes.Teacher) Add("grading", q.GradingJson);
        }
        return new PaperRenderQuestion
        {
            Gid = q.Gid,
            Number = number,
            Type = q.Type,
            Score = q.Score,
            Options = options,
            Response = response,
            Answer = showAnswers ? q.Answer : null,
            Analysis = showAnswers ? q.Analysis : null,
            GradingJson = mode == AnswerModes.Teacher ? q.GradingJson : null,
            ContentFields = fields,
        };
    }

    internal static List<string> ParseStringArray(string? json)
    {
        if (string.IsNullOrWhiteSpace(json)) return [];
        try
        {
            var node = JsonNode.Parse(json);
            if (node is JsonArray array)
                return array.Select(x => x is JsonObject option
                    ? (option["text"] ?? option["t"])?.ToString() ?? ""
                    : x?.ToString() ?? "").ToList();
        }
        catch (JsonException) { }
        return [];
    }

    internal static JsonObject? ParseObject(string? json)
    {
        if (string.IsNullOrWhiteSpace(json)) return null;
        try { return JsonNode.Parse(json) as JsonObject; }
        catch (JsonException) { return null; }
    }
}

public sealed record ContentField(string Name, string Text);

public sealed record FormulaResource(string Key, string Tex, bool Display);

public sealed class RenderResource
{
    public required string Kind { get; init; }
    public required string Reference { get; init; }
    public string? Key { get; init; }
    public string? Url { get; init; }
    public string Status { get; set; } = "pending";
    public string? ErrorCode { get; set; }
    public double WidthEm { get; set; }
    public double HeightEm { get; set; }
    public double DepthEm { get; set; }
    public double BaselineEm { get; set; }
}

public sealed class PaperRenderQuestion
{
    public required string Gid { get; init; }
    public int Number { get; init; }
    public string Type { get; init; } = "single";
    public double Score { get; init; }
    public IReadOnlyList<string> Options { get; init; } = [];
    public JsonObject? Response { get; init; }
    public string? Answer { get; init; }
    public string? Analysis { get; init; }
    public string? GradingJson { get; init; }
    public IReadOnlyList<ContentField> ContentFields { get; init; } = [];

    public string Material => ContentFields.FirstOrDefault(f => f.Name == "material")?.Text ?? "";
    public string Stem => ContentFields.FirstOrDefault(f => f.Name == "stem")?.Text ?? "";
}

public sealed class PaperRenderModel
{
    /// <summary>Typst 模板版本；健康检查与清单共用，改模板时一起改。</summary>
    public const string CurrentTemplateVersion = "typst-a4-v3";

    public int SchemaVersion { get; init; }
    public string PaperGid { get; init; } = "";
    public string Title { get; init; } = "";
    public string Description { get; init; } = "";
    public int DurationMinutes { get; init; }
    public double TotalScore { get; init; }
    public string ConfigJson { get; init; } = "";
    public string ContentFingerprint { get; init; } = "";
    public string AnswerMode { get; init; } = AnswerModes.Student;
    public IReadOnlyList<PaperRenderQuestion> Questions { get; init; } = [];
    public IReadOnlyList<FormulaResource> Formulas { get; init; } = [];
    public IReadOnlyList<string> Images { get; init; } = [];
    public IReadOnlyList<RenderResource> Resources { get; init; } = [];
    public IReadOnlyList<string> MissingResources { get; init; } = [];
    public string RendererVersion { get; init; } = "";
    public string TemplateVersion { get; init; } = "";
}

public static partial class MarkdownResourceScanner
{
    public static IReadOnlyList<string> ImageReferences(string markdown)
    {
        var results = new SortedSet<string>(StringComparer.Ordinal);
        foreach (System.Text.RegularExpressions.Match match in ImageRegex().Matches(markdown ?? ""))
        {
            var reference = match.Groups[1].Value.Trim();
            if (reference.Length > 0 && reference.Length <= 2048) results.Add(reference);
        }
        return results.ToList();
    }

    [System.Text.RegularExpressions.GeneratedRegex(@"!\[[^\]]*\]\((?:<)?([^)\s>]+)(?:>)?(?:\s+[""'][^""']*[""'])?\)",
        System.Text.RegularExpressions.RegexOptions.CultureInvariant)]
    private static partial System.Text.RegularExpressions.Regex ImageRegex();
}
