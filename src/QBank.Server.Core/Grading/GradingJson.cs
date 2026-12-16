using System.Globalization;
using System.Text.Json;

namespace QBank.Server.Grading;

internal sealed record NumberSpecData(
    double ToleranceAbs,
    double ToleranceRel,
    string ToleranceMode,
    string Unit,
    bool UnitRequired,
    IReadOnlyDictionary<string, string> UnitAliases);

internal sealed record ResponseSpecData(
    string Kind,
    int ExpectedCount,
    NumberSpecData? Number,
    bool CaseSensitive,
    bool IgnorePunctuation)
{
    public bool IsNumber => Kind == "number" || Number is not null;

    public static readonly ResponseSpecData Empty = new(
        "", 0, null, false, true);
}

internal sealed record GradingSpecData(string Mode, bool KeywordHintsOnly)
{
    public static readonly GradingSpecData Empty = new("", true);
}

internal sealed record AnswerStateData(
    string? Text,
    IReadOnlyList<string>? Items,
    IReadOnlyDictionary<string, string>? Map,
    string Summary,
    bool HasContent,
    bool InvalidStructure = false)
{
    public static readonly AnswerStateData None = new(null, null, null, "", false);

    public string CompatibleText(string userAnswer) =>
        !string.IsNullOrEmpty(userAnswer) ? userAnswer : Summary;
}

internal static class GradingJson
{
    public static ResponseSpecData ParseResponse(string? raw)
    {
        if (string.IsNullOrWhiteSpace(raw)) return ResponseSpecData.Empty;
        try
        {
            using var doc = JsonDocument.Parse(raw);
            var o = doc.RootElement;
            if (o.ValueKind != JsonValueKind.Object) return ResponseSpecData.Empty;

            var kind = String(o, "kind");
            var expected = Math.Max(0, Int(o, "expectedCount", 0));
            var caseSensitive = Bool(o, "caseSensitive", false);
            var ignorePunctuation = Bool(o, "ignorePunctuation", true);

            JsonElement numberObject = default;
            var hasNestedNumber = o.TryGetProperty("number", out numberObject)
                && numberObject.ValueKind == JsonValueKind.Object;
            var hasFlatNumber = o.TryGetProperty("toleranceAbs", out _)
                || o.TryGetProperty("toleranceRel", out _)
                || o.TryGetProperty("unit", out _)
                || o.TryGetProperty("unitRequired", out _);

            NumberSpecData? number = null;
            if (hasNestedNumber || hasFlatNumber)
            {
                var n = hasNestedNumber ? numberObject : o;
                var aliases = new Dictionary<string, string>(StringComparer.Ordinal);
                if (n.TryGetProperty("unitAliases", out var aliasNode)
                    && aliasNode.ValueKind == JsonValueKind.Object)
                {
                    foreach (var property in aliasNode.EnumerateObject())
                    {
                        if (property.Value.ValueKind == JsonValueKind.String)
                        {
                            aliases[property.Name] = property.Value.GetString() ?? "";
                        }
                    }
                }

                number = new NumberSpecData(
                    NonNegative(Double(n, "toleranceAbs", 0.0)),
                    NonNegative(Double(n, "toleranceRel", 0.0)),
                    String(n, "toleranceMode", "abs_or_rel"),
                    String(n, "unit"),
                    Bool(n, "unitRequired", false),
                    aliases);
            }

            return new ResponseSpecData(
                kind, expected, number, caseSensitive, ignorePunctuation);
        }
        catch (JsonException)
        {
            return ResponseSpecData.Empty;
        }
        catch (FormatException)
        {
            return ResponseSpecData.Empty;
        }
    }

    public static GradingSpecData ParseGrading(string? raw)
    {
        if (string.IsNullOrWhiteSpace(raw)) return GradingSpecData.Empty;
        try
        {
            using var doc = JsonDocument.Parse(raw);
            var o = doc.RootElement;
            return o.ValueKind == JsonValueKind.Object
                ? new GradingSpecData(
                    String(o, "mode").Trim().ToLowerInvariant(),
                    Bool(o, "keywordHintsOnly", true))
                : GradingSpecData.Empty;
        }
        catch (JsonException)
        {
            return GradingSpecData.Empty;
        }
    }

    public static AnswerStateData ParseAnswerState(GradingInput input)
    {
        try
        {
            if (input.AnswerState is { } element)
            {
                return FromElement(element);
            }

            var raw = input.AnswerStateJson;
            if (string.IsNullOrWhiteSpace(raw)) return AnswerStateData.None;
            try
            {
                using var doc = JsonDocument.Parse(raw);
                return FromElement(doc.RootElement);
            }
            catch (JsonException)
            {
                // 旧字段可能直接保存普通文本；明显的 JSON 片段损坏不能当作合法结构。
                var trimmed = raw.Trim();
                if (trimmed.StartsWith('{') || trimmed.StartsWith('[')
                    || trimmed.StartsWith('"'))
                {
                    return AnswerStateData.None with { InvalidStructure = true };
                }
                return new AnswerStateData(trimmed, null, null, trimmed,
                    !string.IsNullOrWhiteSpace(trimmed));
            }
        }
        catch (InvalidOperationException)
        {
            return AnswerStateData.None;
        }
    }

    private static AnswerStateData FromElement(JsonElement root)
    {
        if (root.ValueKind == JsonValueKind.Null || root.ValueKind == JsonValueKind.Undefined)
        {
            return AnswerStateData.None;
        }

        var summary = "";
        var payload = root;
        if (root.ValueKind == JsonValueKind.Object
            && root.TryGetProperty("payload", out var envelopePayload)
            && (root.TryGetProperty("kind", out _) || root.TryGetProperty("version", out _)
                || root.TryGetProperty("summary", out _) || root.TryGetProperty("questionId", out _)))
        {
            summary = String(root, "summary");
            payload = envelopePayload;
        }

        switch (payload.ValueKind)
        {
            case JsonValueKind.String:
                var text = payload.GetString() ?? "";
                return new AnswerStateData(text, null, null, summary,
                    !string.IsNullOrWhiteSpace(text) || !string.IsNullOrWhiteSpace(summary));

            case JsonValueKind.Array:
                var items = new List<string>();
                foreach (var item in payload.EnumerateArray()) items.Add(ScalarText(item));
                return new AnswerStateData(null, items, null, summary,
                    items.Any(x => !string.IsNullOrWhiteSpace(x))
                    || !string.IsNullOrWhiteSpace(summary));

            case JsonValueKind.Object:
                var map = new Dictionary<string, string>(StringComparer.Ordinal);
                foreach (var property in payload.EnumerateObject())
                {
                    var value = ScalarText(property.Value);
                    if (!string.IsNullOrWhiteSpace(property.Name)
                        && !string.IsNullOrWhiteSpace(value))
                    {
                        map[property.Name] = value;
                    }
                }
                return new AnswerStateData(null, null, map, summary,
                    map.Count > 0 || !string.IsNullOrWhiteSpace(summary));

            default:
                return AnswerStateData.None with { Summary = summary };
        }
    }

    private static string ScalarText(JsonElement value) => value.ValueKind switch
    {
        JsonValueKind.String => value.GetString() ?? "",
        JsonValueKind.Number => value.GetRawText(),
        JsonValueKind.True => "true",
        JsonValueKind.False => "false",
        _ => "",
    };

    private static string String(JsonElement o, string name, string fallback = "") =>
        o.TryGetProperty(name, out var value) && value.ValueKind == JsonValueKind.String
            ? value.GetString() ?? fallback
            : fallback;

    private static int Int(JsonElement o, string name, int fallback) =>
        o.TryGetProperty(name, out var value) && value.ValueKind == JsonValueKind.Number
        && value.TryGetInt32(out var result)
            ? result
            : fallback;

    private static bool Bool(JsonElement o, string name, bool fallback) =>
        o.TryGetProperty(name, out var value)
            ? value.ValueKind switch
            {
                JsonValueKind.True => true,
                JsonValueKind.False => false,
                _ => fallback,
            }
            : fallback;

    private static double Double(JsonElement o, string name, double fallback)
    {
        if (!o.TryGetProperty(name, out var value)) return fallback;
        if (value.ValueKind == JsonValueKind.Number && value.TryGetDouble(out var number))
        {
            return number;
        }
        return value.ValueKind == JsonValueKind.String
            && double.TryParse(value.GetString(), NumberStyles.Float,
                CultureInfo.InvariantCulture, out var parsed)
                ? parsed
                : fallback;
    }

    private static double NonNegative(double value) =>
        double.IsFinite(value) ? Math.Max(0.0, value) : 0.0;
}
