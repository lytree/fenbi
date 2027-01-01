using System.Text.Json;

namespace QBank.Server.Domain;

/// <summary>题目内容完整度与可自动判分判断；导入、编辑器和批改共用。</summary>
public static class QuestionCompleteness
{
    public static readonly string[] ObjectiveTypes =
        ["single", "multi", "uncertain", "judge", "fill", "numeric", "match", "order"];

    public sealed record Issue(string Code, string Field, string Message, string Severity = "error");

    public sealed record Report(
        string Type,
        bool StructurallyValid,
        bool AnswerReady,
        bool AutoGradable,
        bool AnalysisMissing,
        bool RubricMissing,
        bool ScoreValid,
        IReadOnlyList<Issue> Issues)
    {
        public bool ContentComplete => Issues.All(i => i.Severity != "error");
    }

    public static Report Evaluate(Question q)
    {
        var issues = new List<Issue>();
        var type = NormalizeType(q.Type);
        if (type.Length == 0)
        {
            issues.Add(new("UNKNOWN_TYPE", "type", "请选择题型"));
            type = "single";
        }

        if (string.IsNullOrWhiteSpace(q.Stem) && string.IsNullOrWhiteSpace(q.Material))
            issues.Add(new("MISSING_STEM", "stem", "题干和材料不能同时为空"));

        if (q.Score < 0 || q.Score > 10000 || !double.IsFinite(q.Score) || (type == "subjective" && q.Score <= 0))
            issues.Add(new("INVALID_SCORE", "score", type=="subjective"?"主观题满分必须大于 0 且不超过 10000":"分值必须在 0–10000 之间"));

        var options = ParseOptions(q.OptionsJson);
        if (type is "single" or "multi" or "uncertain")
        {
            if (options.Count < 2)
                issues.Add(new("INVALID_OPTIONS", "options", "选择题至少需要两个有效选项"));
            if (options.Select(o => o.Key).Distinct(StringComparer.OrdinalIgnoreCase).Count() != options.Count)
                issues.Add(new("DUPLICATE_OPTION_KEY", "options", "选项标识不能重复"));
        }
        if (type == "judge" && options.Count is > 0 and < 2)
            issues.Add(new("INVALID_OPTIONS", "options", "判断题选项不完整"));

        var answer = q.Answer?.Trim() ?? "";
        var answerReady = answer.Length > 0 || type == "subjective";
        if (!answerReady)
            issues.Add(new("MISSING_ANSWER", "answer", "缺少标准答案；可保存待补，但不能自动判分", "warning"));
        else if (type is "single" or "multi" or "uncertain" or "judge")
        {
            if (options.Count >= 2)
            {
                var keys = options.Select(o => o.Key).ToHashSet(StringComparer.OrdinalIgnoreCase);
                var answerKeys = type == "judge" && (answer is "正确" or "错误")
                    ? [answer]
                    : AnswerLetters(answer);
                var validKeys = type == "judge" && (answer is "正确" or "错误")
                    ? ["正确", "错误"]
                    : keys;
                if (type is "single" or "multi" or "uncertain" && options.Count >= 2)
                {
                    // 导入答案统一使用 A/B/C…位置；自定义 key 不影响答案字母校验。
                    validKeys = options.Select((_, index)
                        => ((char)('A' + Math.Min(index, 25))).ToString()).ToHashSet(StringComparer.OrdinalIgnoreCase);
                }
                if (answerKeys.Count == 0 || answerKeys.Any(k => !validKeys.Contains(k)))
                    issues.Add(new("INVALID_ANSWER", "answer", "答案引用了不存在的选项"));
                if (type == "single" && answerKeys.Count > 1)
                    issues.Add(new("INVALID_ANSWER", "answer", "单选题只能有一个正确选项"));
                if (type == "judge" && answerKeys.Count > 1)
                    issues.Add(new("INVALID_ANSWER", "answer", "判断题只能有一个正确答案"));
            }
        }

        if (q.Analysis.Trim().Length == 0)
            issues.Add(new("MISSING_ANALYSIS", "analysis", "缺少解析", "warning"));

        var rubricMissing = type == "subjective" && q.Keywords.Trim().Length == 0 && !HasReferenceRubric(q.GradingJson);
        // 参考答案和要点均为选填，不阻塞发布、作答或 AI/人工批改。

        var responseValid = ValidJsonIfPresent(q.ResponseJson);
        var gradingValid = ValidJsonIfPresent(q.GradingJson);
        if (!responseValid)
            issues.Add(new("INVALID_RESPONSE_SPEC", "responseJson", "作答规格不是合法 JSON 对象"));
        if (responseValid && !PoemInlineProjection.ValidIfPresent(q.ResponseJson,type,q.Stem,q.Material))
            issues.Add(new("INVALID_POEM_INLINE", "responseJson", "诗文文中空位须与确认的遮挡题干和稳定编号一致"));
        if (!gradingValid)
            issues.Add(new("INVALID_GRADING_SPEC", "gradingJson", "评分规格不是合法 JSON 对象"));

        if (gradingValid && MaterialEvidenceAnnotation.Warning(q.GradingJson, q.Material) is { } evidenceWarning)
            issues.Add(new(evidenceWarning, "gradingJson",
                evidenceWarning == "MATERIAL_EVIDENCE_PENDING" ? "材料依据待补；可先发布" : "材料依据已失效，请解除或重新标注后发布", MaterialEvidenceAnnotation.BlocksPublish(q.GradingJson,q.Material) ? "error" : "warning"));

        var supported = IsSupportedType(type);
        if (!supported)
            issues.Add(new("UNSUPPORTED_GRADING_TYPE", "type", "该题型需要人工处理", "warning"));

        var structurallyValid = issues.All(i => i.Severity != "error");
        var scoreValid = q.Score >= 0 && q.Score <= 10000 && double.IsFinite(q.Score) && (type != "subjective" || q.Score > 0);
        var autoGradable = structurallyValid && answerReady && supported && responseValid && gradingValid
            && type != "subjective" && type != "essay" && type != "material";
        return new Report(type, structurallyValid, answerReady, autoGradable,
            q.Analysis.Trim().Length == 0, rubricMissing, scoreValid, issues);
    }

    public static string NormalizeType(string? raw)
    {
        var type = (raw ?? "").Trim().ToLowerInvariant();
        if (QBank.Server.Grading.ServerGradingEngine.NormalizeQuestionType(type) == "subjective") return "subjective";
        return type switch
        {
            "单选题" or "单项选择" or "single_choice" or "choice" => "single",
            "多选题" or "多项选择" or "multiple" or "multiple_choice" => "multi",
            "不定项" or "不定项选择" => "uncertain",
            "判断题" or "判断" or "true_false" or "tf" => "judge",
            "填空题" or "填空" or "blank" or "blanks" => "fill",
            "数值题" or "数字题" or "number" => "numeric",
            "配对题" or "匹配题" or "matching" => "match",
            "排序题" or "ordering" => "order",
            "简答题" or "论述题" or "材料分析题" or "申论" => "subjective",
            _ => type,
        };
    }

    public static bool IsSupportedType(string type) =>
        ObjectiveTypes.Contains(type) || type == "subjective";

    public static List<(string Key, string Text)> ParseOptions(string? json)
    {
        var result = new List<(string, string)>();
        if (string.IsNullOrWhiteSpace(json)) return result;
        try
        {
            using var doc = JsonDocument.Parse(json);
            if (doc.RootElement.ValueKind != JsonValueKind.Array) return result;
            var index = 0;
            foreach (var item in doc.RootElement.EnumerateArray())
            {
                index++;
                if (item.ValueKind == JsonValueKind.String)
                {
                    result.Add((((char)('A' + Math.Min(index - 1, 25))).ToString(), item.GetString() ?? ""));
                    continue;
                }
                var key = item.TryGetProperty("key", out var k) ? k.GetString() ?? "" :
                    item.TryGetProperty("label", out var l) ? l.GetString() ?? "" :
                    item.TryGetProperty("id", out var id) ? id.GetString() ?? "" : "";
                var text = item.TryGetProperty("text", out var t) ? t.GetString() ?? "" :
                    item.TryGetProperty("content", out var c) ? c.GetString() ?? "" : "";
                if (key.Length == 0) key = ((char)('A' + Math.Min(result.Count, 25))).ToString();
                if (text.Length > 0) result.Add((key, text));
            }
        }
        catch (JsonException)
        {
            // 调用方通过 INVALID_OPTIONS/INVALID_RESPONSE_SPEC 报告，不在此抛出。
        }
        return result;
    }

    private static HashSet<string> AnswerLetters(string answer) =>
        new(answer.ToUpperInvariant().Where(char.IsLetter).Select(c => c.ToString()),
            StringComparer.OrdinalIgnoreCase);

    private static bool HasReferenceRubric(string? raw)
    {
        if(string.IsNullOrWhiteSpace(raw))return false;
        try
        {
            using var doc=JsonDocument.Parse(raw);
            return doc.RootElement.ValueKind==JsonValueKind.Object &&
                doc.RootElement.TryGetProperty("rubric",out var points)&&points.ValueKind==JsonValueKind.Array&&
                points.EnumerateArray().Any(p=>p.ValueKind==JsonValueKind.Object&&
                    (!string.IsNullOrWhiteSpace(Api.Text(p,"text"))||!string.IsNullOrWhiteSpace(Api.Text(p,"label"))));
        }
        catch(JsonException){return false;}
    }

    private static bool ValidJsonIfPresent(string? raw)
    {
        if (string.IsNullOrWhiteSpace(raw)) return true;
        try
        {
            using var doc = JsonDocument.Parse(raw);
            return doc.RootElement.ValueKind is JsonValueKind.Object or JsonValueKind.Array;
        }
        catch (JsonException)
        {
            return false;
        }
    }
}
