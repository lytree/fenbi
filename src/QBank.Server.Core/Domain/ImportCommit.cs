using System.Text.Json;

namespace QBank.Server.Domain;

/// <summary>把已校对的导入候选转换为正式题目载荷，不绕过 ContentStore 的字段口径。</summary>
public static class ImportCommit
{
    public static JsonElement ToQuestionPayload(JsonElement item)
    {
        if (item.ValueKind != JsonValueKind.Object)
            throw new InvalidDataException("题目必须是对象");

        var rawType = Api.Text(item, "type", "single").Trim().ToLowerInvariant();
        var cloze = rawType is "cloze" or "完形" or "完形填空" or "完形填空题" ||
            item.TryGetProperty("cloze", out var marker) && marker.ValueKind == JsonValueKind.True;
        var type = cloze ? "fill" : QuestionCompleteness.NormalizeType(rawType);
        var stem = Api.Text(item, "stem");
        var material = Api.Text(item, "material");
        var answer = Api.Text(item, "answer");
        var scoreText = Api.Text(item, "score");
        var score = Api.Number(item, "score");
        if (score == 0 && double.TryParse(scoreText, out var parsed)) score = parsed;
        var difficultyText = Api.Text(item, "difficulty");
        var difficulty = Api.Int(item, "difficulty");
        if (difficulty == 0 && int.TryParse(difficultyText, out var parsedDifficulty)) difficulty = parsedDifficulty;

        var options = item.TryGetProperty("options", out var optionsNode)
            ? NormalizeOptions(optionsNode)
            : [];
        var keywords = Api.Text(item, "keywords");
        var result = new Dictionary<string, object?>
        {
            ["gid"] = Api.Text(item, "gid"),
            ["type"] = type,
            ["stem"] = stem,
            ["material"] = material,
            ["options"] = options,
            ["answer"] = answer,
            ["analysis"] = Api.Text(item, "analysis"),
            ["knowledge"] = Api.Text(item, "knowledge"),
            ["difficulty"] = difficulty,
            ["region"] = Api.Text(item, "region"),
            ["subject"] = Api.Text(item, "subject"),
            ["source"] = Api.Text(item, "source"),
            ["year"] = Api.Text(item, "year"),
            ["score"] = score,
            ["keywords"] = keywords,
            ["responseJson"] = Api.JsonText(item, "responseJson", "responseSpec"),
            ["gradingJson"] = Api.JsonText(item, "gradingJson", "gradingSpec"),
            ["position"] = Api.Int(item, "position", -1),
            ["importTempId"] = Api.Text(item, "tempId", Api.Text(item, "importTempId")),
        };
        if (cloze)
        {
            var responseJson = Api.JsonText(item, "responseJson", "responseSpec");
            var response = string.IsNullOrEmpty(responseJson)
                ? new System.Text.Json.Nodes.JsonObject { ["version"] = 1, ["kind"] = "blanks" }
                : System.Text.Json.Nodes.JsonNode.Parse(responseJson) as System.Text.Json.Nodes.JsonObject
                    ?? throw new InvalidDataException("完形作答规格必须是对象");
            response["cloze"] = true;
            result["responseJson"] = response.ToJsonString();
        }
        return JsonSerializer.SerializeToElement(result, JsonSerializerOptions.Web);
    }

    private static List<object> NormalizeOptions(JsonElement node)
    {
        var result = new List<object>();
        if (node.ValueKind == JsonValueKind.Array)
        {
            var index = 0;
            foreach (var option in node.EnumerateArray())
            {
                var defaultKey = ((char)('A' + Math.Min(index, 25))).ToString();
                if (option.ValueKind == JsonValueKind.String)
                {
                    var text = option.GetString() ?? "";
                    if (text.Trim().Length > 0) result.Add(new { key = defaultKey, text });
                }
                else if (option.ValueKind == JsonValueKind.Object)
                {
                    var key = Api.Text(option, "key", Api.Text(option, "label", Api.Text(option, "id", defaultKey)));
                    var text = Api.Text(option, "text", Api.Text(option, "content"));
                    if (text.Trim().Length > 0) result.Add(new { key, text });
                }
                index++;
            }
        }
        else if (node.ValueKind == JsonValueKind.String)
        {
            // 兼容直接粘贴的 A. xxx / B. xxx 选项文本。
            var lines = node.GetString()?.Split('\n', StringSplitOptions.RemoveEmptyEntries) ?? [];
            foreach (var line in lines)
            {
                var trimmed = line.Trim();
                if (trimmed.Length == 0) continue;
                var match = System.Text.RegularExpressions.Regex.Match(trimmed,
                    @"^([A-H])[\.、．:：\s]+(.*)$", System.Text.RegularExpressions.RegexOptions.IgnoreCase);
                var key = match.Success ? match.Groups[1].Value.ToUpperInvariant() : ((char)('A' + result.Count)).ToString();
                var text = match.Success ? match.Groups[2].Value.Trim() : trimmed;
                result.Add(new { key, text });
            }
        }
        return result;
    }
}
