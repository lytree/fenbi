using System.Text;
using System.Text.Json;

namespace QBank.Server.Contracts;

/// <summary>study-v1 速算快照的结构校验；成绩冻结，不按当前判题规则重算。</summary>
public static class StudySessionContract
{
    public const string Scope = "study-v1";
    public const string Entity = "calc_session";
    public const int SchemaVersion = 1;
    private const long MaxSafeInteger = 9_007_199_254_740_991;
    private const long MaxUtcMillis = 253_402_300_799_999;

    public static bool IsGid(string? value) => value is { Length: 36 } && Guid.TryParseExact(value, "D", out var guid) && guid != Guid.Empty;

    /// <summary>校验失败只返回字段名，不泄漏作答内容。未知字段保留。</summary>
    public static string? Validate(JsonElement payload)
    {
        if (payload.ValueKind != JsonValueKind.Object) return "payload";
        if (Encoding.UTF8.GetByteCount(payload.GetRawText()) > 1024 * 1024) return "payload";
        if (!NoDuplicateFields(payload)) return "payload";
        if (!payload.TryGetProperty("schemaVersion", out var version) || !Int(version, SchemaVersion, SchemaVersion))
            return "schemaVersion";
        if (payload.TryGetProperty("deletedAt", out var deleted))
            return Int(deleted, 1, MaxUtcMillis) && payload.EnumerateObject().Count() == 2 ? null : "deletedAt";
        if (!payload.TryGetProperty("finishedAt", out var time) || !Int(time, 1, MaxUtcMillis)) return "finishedAt";
        foreach (var field in new[] { "kind", "mode", "ruleVersion" })
            if (!String(payload, field, 100)) return field;
        if (!OptionalGid(payload, "sourceGid")) return "sourceGid";
        if (!payload.TryGetProperty("items", out var items) || items.ValueKind != JsonValueKind.Array ||
            items.GetArrayLength() is < 1 or > 1000) return "items";
        var ids = new HashSet<Guid>();
        foreach (var item in items.EnumerateArray())
        {
            if (item.ValueKind != JsonValueKind.Object) return "items";
            if (!String(item, "itemId", 36) ||
                !Guid.TryParseExact(item.GetProperty("itemId").GetString(), "D", out var id) ||
                id == Guid.Empty || !ids.Add(id)) return "items.itemId";
            if (!String(item, "prompt", 16000)) return "items.prompt";
            if (!item.TryGetProperty("parameters", out var p) || p.ValueKind != JsonValueKind.Object)
                return "items.parameters";
            if (!p.TryGetProperty("correctValue", out var value) || !Finite(value)) return "items.parameters.correctValue";
            if (!p.TryGetProperty("decimals", out var decimals) || !Int(decimals, 0, 15)) return "items.parameters.decimals";
            if (!p.TryGetProperty("percentInput", out var percent) || !Bool(percent)) return "items.parameters.percentInput";
            if (!p.TryGetProperty("tolerance", out var tolerance) || tolerance.ValueKind != JsonValueKind.Object ||
                !String(tolerance, "kind", 20)) return "items.parameters.tolerance";
            var kind = tolerance.GetProperty("kind").GetString();
            if (kind is not ("exact" or "percent")) return "items.parameters.tolerance.kind";
            if (kind == "percent" && (!tolerance.TryGetProperty("ratio", out var ratio) ||
                !Finite(ratio) || ratio.GetDouble() < 0)) return "items.parameters.tolerance.ratio";
            if (!p.TryGetProperty("targets", out var targets) ||
                (targets.ValueKind != JsonValueKind.Null && targets.ValueKind != JsonValueKind.Object))
                return "items.parameters.targets";
            if (targets.ValueKind == JsonValueKind.Object)
                foreach (var field in new[] { "pass", "good", "excellent" })
                    if (!targets.TryGetProperty(field, out var target) ||
                        (!Finite(target) || target.GetDouble() < 0))
                        return "items.parameters.targets." + field;
            foreach (var field in new[] { "title", "correctAnswer" })
                if (p.TryGetProperty(field, out var text) && text.ValueKind != JsonValueKind.String) return "items.parameters." + field;
            if (!item.TryGetProperty("input", out var input) ||
                (input.ValueKind != JsonValueKind.Null &&
                 (input.ValueKind != JsonValueKind.String || input.GetString()!.Length > 16000)))
                return "items.input";
            if (!item.TryGetProperty("correct", out var correct) ||
                (correct.ValueKind != JsonValueKind.Null && !Bool(correct))) return "items.correct";
            foreach (var field in new[] { "durationMs", "targetMs" })
                if (!item.TryGetProperty(field, out var duration) ||
                    (duration.ValueKind != JsonValueKind.Null && !Int(duration, 0, MaxSafeInteger)))
                    return "items." + field;
            if (!OptionalGid(item, "originItemId")) return "items.originItemId";
        }
        return null;
    }

    private static bool Bool(JsonElement value) => value.ValueKind is JsonValueKind.True or JsonValueKind.False;
    private static bool Finite(JsonElement value) => value.ValueKind == JsonValueKind.Number &&
        value.TryGetDouble(out var number) && double.IsFinite(number);
    private static bool Int(JsonElement value, long min, long max) => value.ValueKind == JsonValueKind.Number &&
        value.TryGetDecimal(out var number) && number == decimal.Truncate(number) && number >= min && number <= max;
    private static bool String(JsonElement element, string name, int max) =>
        element.TryGetProperty(name, out var value) && value.ValueKind == JsonValueKind.String &&
        value.GetString() is { Length: > 0 } str && str.Length <= max && !string.IsNullOrWhiteSpace(str);
    public static string? ReadOptionalGid(JsonElement element, string field) =>
        element.TryGetProperty(field, out var value) && value.ValueKind == JsonValueKind.String
            ? value.GetString()!.ToLowerInvariant() : null;
    private static bool OptionalGid(JsonElement element, string name) =>
        !element.TryGetProperty(name, out var value) || value.ValueKind == JsonValueKind.Null ||
        (value.ValueKind == JsonValueKind.String && IsGid(value.GetString()));
    private static bool NoDuplicateFields(JsonElement value)
    {
        if (value.ValueKind == JsonValueKind.Object)
        {
            var names = new HashSet<string>(StringComparer.Ordinal);
            return value.EnumerateObject().All(p => names.Add(p.Name) && NoDuplicateFields(p.Value));
        }
        return value.ValueKind != JsonValueKind.Array || value.EnumerateArray().All(NoDuplicateFields);
    }
}