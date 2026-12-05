using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using System.Text.RegularExpressions;

namespace QBank.Server.Domain;

/// <summary>讲解脚本：指纹计算、选项引用与结构校验。</summary>
public static class LessonScripts
{
    public static string TypeName(string code) => code.ToLowerInvariant() switch
    {
        "single" => "SINGLE",
        "multi" => "MULTI",
        "uncertain" => "UNCERTAIN",
        "judge" or "truefalse" => "TRUE_FALSE",
        "fill" => "FILL",
        "subjective" => "SUBJECTIVE",
        "match" => "MATCH",
        "order" => "ORDER",
        _ => code.ToUpperInvariant(),
    };

    public static List<(string Key, string Text)> QuestionOptions(Question question)
    {
        var list = new List<(string, string)>();
        if (string.IsNullOrWhiteSpace(question.OptionsJson)) return list;
        try
        {
            using var doc = JsonDocument.Parse(question.OptionsJson);
            if (doc.RootElement.ValueKind != JsonValueKind.Array) return list;
            var index = 0;
            foreach (var option in doc.RootElement.EnumerateArray())
            {
                var key = ((char)('A' + index)).ToString();
                var text = "";
                if (option.ValueKind == JsonValueKind.Object)
                {
                    if (option.TryGetProperty("key", out var k) && k.ValueKind == JsonValueKind.String
                        && !string.IsNullOrEmpty(k.GetString())) key = k.GetString()!;
                    if (option.TryGetProperty("text", out var t) && t.ValueKind == JsonValueKind.String) text = t.GetString() ?? "";
                }
                list.Add((key, text));
                index++;
            }
        }
        catch
        {
            // 选项 JSON 坏了就按空列表算，不阻断其他字段的读写
        }
        return list;
    }

    /// <summary>与 Android LessonScripts.contentFingerprint 完全同一算法。</summary>
    public static string QuestionFingerprint(Question question)
    {
        var canonical = new StringBuilder();
        canonical.Append("type=").Append(TypeName(question.Type)).Append('\n');
        canonical.Append("stem=").Append(question.Stem).Append('\n');
        canonical.Append("material=").Append(question.Material).Append('\n');
        foreach (var (key, text) in QuestionOptions(question))
        {
            canonical.Append("option=").Append(key).Append(':').Append(text).Append('\n');
        }
        canonical.Append("answer=").Append(question.Answer).Append('\n');
        canonical.Append("analysis=").Append(question.Analysis).Append('\n');
        canonical.Append("keywords=").Append(question.Keywords).Append('\n');
        canonical.Append("response=").Append(question.ResponseJson).Append('\n');
        canonical.Append("grading=").Append(question.GradingJson).Append('\n');
        var digest = SHA256.HashData(Encoding.UTF8.GetBytes(canonical.ToString()));
        return Convert.ToHexString(digest).ToLowerInvariant();
    }

    public static List<string> InvalidOptionRefs(string scriptJson, Question question)
    {
        var invalid = new List<string>();
        var valid = QuestionOptions(question).Select(o => o.Key).ToHashSet(StringComparer.Ordinal);
        if (valid.Count == 0) return invalid;
        try
        {
            using var doc = JsonDocument.Parse(scriptJson);
            if (!doc.RootElement.TryGetProperty("steps", out var steps) || steps.ValueKind != JsonValueKind.Array) return invalid;
            foreach (var step in steps.EnumerateArray())
            {
                if (step.ValueKind != JsonValueKind.Object) continue;
                var optionKey = Api.Text(step, "optionKey");
                if (optionKey.Length == 0 || valid.Contains(optionKey)) continue;
                var stepId = Api.Text(step, "stepId");
                if (stepId.Length > 0) invalid.Add(stepId);
            }
        }
        catch
        {
            // 坏脚本没有选项引用可算
        }
        return invalid;
    }

    public static List<string> ValidateLessonScript(JsonElement script, Question question, out string contentVersion)
    {
        var issues = new List<string>();
        contentVersion = "";
        if (script.ValueKind != JsonValueKind.Object)
        {
            issues.Add("讲解脚本必须是 JSON 对象");
            return issues;
        }

        var allowedRoot = new HashSet<string> { "version", "questionId", "contentVersion", "updatedAt", "steps" };
        foreach (var property in script.EnumerateObject())
        {
            if (!allowedRoot.Contains(property.Name)) issues.Add($"未知脚本字段：{property.Name}");
        }
        if (!script.TryGetProperty("version", out var version) || version.ValueKind != JsonValueKind.Number
            || !version.TryGetInt32(out var versionValue) || versionValue != 1)
        {
            issues.Add("version 必须为 1");
        }
        if (!script.TryGetProperty("questionId", out var questionId))
        {
            issues.Add("questionId 缺失");
        }
        else if (questionId.ValueKind == JsonValueKind.Number)
        {
            if (!questionId.TryGetInt64(out var numeric) || numeric <= 0) issues.Add("questionId 必须为正整数");
        }
        else if (questionId.ValueKind == JsonValueKind.String)
        {
            if (questionId.GetString() != question.Gid) issues.Add("questionId 与当前题目不一致");
        }
        else
        {
            issues.Add("questionId 必须是正整数或题目 gid");
        }
        contentVersion = Api.Text(script, "contentVersion");
        if (!Regex.IsMatch(contentVersion, "^[a-f0-9]{64}$")) issues.Add("contentVersion 必须为 64 位小写 SHA-256");

        if (!script.TryGetProperty("steps", out var steps) || steps.ValueKind != JsonValueKind.Array)
        {
            issues.Add("steps 必须是数组");
            return issues;
        }
        if (steps.GetArrayLength() is < 1 or > 100) issues.Add("步骤数必须为 1–100 页");

        var allowedStep = new HashSet<string>
        {
            "stepId", "type", "title", "text", "optionKey", "showAnswer",
            "showMaterial", "isKeyPoint", "hidden", "script",
        };
        var stepTypes = new HashSet<string> { "STEM", "CONDITION", "OPTION", "ANSWER", "ANALYSIS", "KEY_POINT", "FREE" };
        var ids = new HashSet<string>(StringComparer.Ordinal);
        var validOptions = QuestionOptions(question).Select(o => o.Key).ToHashSet(StringComparer.Ordinal);
        var chars = 0;
        var index = 0;
        foreach (var step in steps.EnumerateArray())
        {
            var at = $"第 {index + 1} 步";
            index++;
            if (step.ValueKind != JsonValueKind.Object)
            {
                issues.Add($"{at} 必须是对象");
                continue;
            }
            var stepId = Api.Text(step, "stepId");
            if (!Regex.IsMatch(stepId, "^[A-Za-z0-9_.-]{1,64}$"))
            {
                issues.Add($"{at} stepId 只能包含字母、数字、_ . -，且最长 64");
            }
            else if (!ids.Add(stepId))
            {
                issues.Add($"{at} stepId 重复：{stepId}");
            }
            var type = Api.Text(step, "type");
            if (!stepTypes.Contains(type)) issues.Add($"{at} type 非法：{type}");
            foreach (var property in step.EnumerateObject())
            {
                if (!allowedStep.Contains(property.Name)) issues.Add($"{at} 包含未知字段：{property.Name}");
            }
            foreach (var field in new[] { "title", "text", "script", "optionKey" })
            {
                if (step.TryGetProperty(field, out var value) && value.ValueKind != JsonValueKind.String)
                {
                    issues.Add($"{at} {field} 必须是字符串");
                }
            }
            foreach (var field in new[] { "showAnswer", "showMaterial", "isKeyPoint", "hidden" })
            {
                if (step.TryGetProperty(field, out var value)
                    && value.ValueKind is not (JsonValueKind.True or JsonValueKind.False))
                {
                    issues.Add($"{at} {field} 必须是布尔值");
                }
            }
            var optionKey = Api.Text(step, "optionKey");
            if (optionKey.Length > 0 && validOptions.Count > 0 && !validOptions.Contains(optionKey))
            {
                issues.Add($"{at} 引用了不存在的选项 {optionKey}");
            }
            chars += Api.Text(step, "title").Length + Api.Text(step, "text").Length + Api.Text(step, "script").Length;
        }
        if (chars > 20_000) issues.Add("标题、正文与讲稿合计不能超过 20000 字");
        return issues;
    }
}
