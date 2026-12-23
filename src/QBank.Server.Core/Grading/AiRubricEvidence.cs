using System.Security.Cryptography;
using System.Text;
using System.Text.Json;

namespace QBank.Server.Grading;

public sealed record AiRubricPoint(string Id, string Text, double MaxScore);
public sealed record AiPointEvidence(string Id, string Text, double MaxScore, double Score,
    string Status, string Quote, int Start, int End, string Reason);

/// <summary>模型仅提供逐点评价；总分、证据位置和上限由程序校验。</summary>
public static class AiRubricEvidence
{
    public const string Version = "grading-evidence-v2";
    private const double Epsilon = 1e-7;

    public static bool IsCurrentSuggestion(string? json)
    {
        if (string.IsNullOrWhiteSpace(json)) return false;
        try
        {
            using var doc=JsonDocument.Parse(json);
            var root=doc.RootElement;
            return root.ValueKind==JsonValueKind.Object && root.TryGetProperty("schemaVersion",out var v)
                && v.ValueKind==JsonValueKind.Number && v.TryGetInt32(out var version) && version==2
                && root.TryGetProperty("advisoryOnly",out var advisory) && advisory.ValueKind==JsonValueKind.True
                && root.TryGetProperty("evidence",out var rows) && rows.ValueKind==JsonValueKind.Array && rows.GetArrayLength()>0;
        }
        catch(JsonException){return false;}
    }

    public static string Fingerprint(AiGradingRequest request) =>
        Convert.ToHexString(SHA256.HashData(Encoding.UTF8.GetBytes(request.GradingJson + "\n" + request.ResponseJson))).ToLowerInvariant();

    public static IReadOnlyList<AiRubricPoint>? Read(AiGradingRequest request)
    {
        if (!double.IsFinite(request.FullScore) || request.FullScore <= 0) return null;
        if (string.IsNullOrWhiteSpace(request.GradingJson)) return [];
        try
        {
            using var doc = JsonDocument.Parse(request.GradingJson);
            if (doc.RootElement.ValueKind != JsonValueKind.Object) return null;
            if (!doc.RootElement.TryGetProperty("rubric", out var rows)) return [];
            if (rows.ValueKind != JsonValueKind.Array || rows.GetArrayLength() > 80) return null;
            var points = new List<AiRubricPoint>();
            var ids = new HashSet<string>(StringComparer.Ordinal);
            foreach (var row in rows.EnumerateArray())
            {
                if (row.ValueKind != JsonValueKind.Object) return null;
                var id = Text(row, "id");
                var text = Text(row, "text");
                if (text.Length == 0) text = Text(row, "label");
                if (id.Length == 0 || id.Length > 160 || !ids.Add(id) || text.Length == 0 || text.Length > 4000
                    || !Number(row, "maxScore", out var max) || max <= 0) return null;
                points.Add(new(id, text, max));
            }
            if (points.Count > 0 && Math.Abs(points.Sum(p => p.MaxScore) - request.FullScore) > Epsilon) return null;
            return points;
        }
        catch (JsonException) { return null; }
    }

    public static AiGradingSuggestion? Parse(string content, AiGradingRequest request, string model)
    {
        var points = Read(request);
        if (points is null || points.Count == 0 || content.Length > 100_000) return null;
        try
        {
            using var doc = JsonDocument.Parse(content, new JsonDocumentOptions { MaxDepth = 16 });
            var root = doc.RootElement;
            if (root.ValueKind != JsonValueKind.Object || !root.TryGetProperty("points", out var rows)
                || rows.ValueKind != JsonValueKind.Array || rows.GetArrayLength() != points.Count
                || !Number(root, "confidence", out var confidence) || confidence < 0 || confidence > 1) return null;
            var byId = points.ToDictionary(p => p.Id, StringComparer.Ordinal);
            var evidence = new Dictionary<string, AiPointEvidence>(StringComparer.Ordinal);
            foreach (var row in rows.EnumerateArray())
            {
                if (row.ValueKind != JsonValueKind.Object) return null;
                var id = Text(row, "id");
                if (!byId.TryGetValue(id, out var point) || evidence.ContainsKey(id)
                    || !Number(row, "score", out var score) || score < 0 || score > point.MaxScore) return null;
                var quote = Text(row, "quote");
                var reason = Text(row, "reason");
                if (reason.Length == 0 || reason.Length > 2000 || quote.Length > 3000) return null;
                var status = score <= Epsilon ? "missing" : score >= point.MaxScore - Epsilon ? "covered" : "partial";
                var start = quote.Length == 0 ? -1 : request.UserAnswer.IndexOf(quote, StringComparison.Ordinal);
                if ((score > 0 && (string.IsNullOrWhiteSpace(quote) || start < 0)) || (quote.Length > 0 && start < 0)) return null;
                evidence.Add(id, new(id, point.Text, point.MaxScore, score, status, quote, start,
                    start < 0 ? -1 : start + quote.Length, reason));
            }
            var ordered = points.Select(p => evidence[p.Id]).ToArray();
            var total = Math.Round(ordered.Sum(p => p.Score), 8);
            if (total > request.FullScore + Epsilon) return null;
            // 同一条逐字证据不能重复计入多个评分点。
            if (ordered.Where(p => p.Score > 0).GroupBy(p => p.Quote, StringComparer.Ordinal).Any(g => g.Count() > 1))
                return null;
            var reasonText = Text(root, "reason");
            if (reasonText.Length == 0 || reasonText.Length > 4000) return null;
            var ruleNote = AnswerRuleNote(request);
            if (ruleNote.Length > 0) { confidence = Math.Min(confidence, .7); reasonText += "\n" + ruleNote; }
            return new(total, confidence, reasonText, ordered.Where(p => p.Score > 0).Select(p => p.Text).ToArray(),
                model, Version, "", ordered, Fingerprint(request));
        }
        catch (JsonException) { return null; }
    }

    private static string AnswerRuleNote(AiGradingRequest request)
    {
        if (string.IsNullOrWhiteSpace(request.ResponseJson)) return "";
        try
        {
            using var doc = JsonDocument.Parse(request.ResponseJson);
            var r=doc.RootElement;
            if (r.ValueKind != JsonValueKind.Object) return "";
            var exclude=Text(r,"charCount")=="excluding_punctuation";
            var count=request.UserAnswer.EnumerateRunes().Count(c=>!Rune.IsWhiteSpace(c)&&(!exclude||!Rune.IsPunctuation(c)));
            var min=Number(r,"minChars",out var minValue)?minValue:0;
            var max=Number(r,"maxChars",out var maxValue)?maxValue:0;
            if ((min>0&&count<min)||(max>0&&count>max))
                return $"程序字数检查：{count} 字，要求 {min}–{(max>0?max.ToString():"不限")}；请按正式评分细则人工核对，不额外自动扣分。";
            return "";
        }
        catch(JsonException){return "";}
    }

    private static string Text(JsonElement row, string key) =>
        row.TryGetProperty(key, out var value) && value.ValueKind == JsonValueKind.String ? value.GetString() ?? "" : "";
    private static bool Number(JsonElement row, string key, out double result)
    {
        result = 0;
        return row.TryGetProperty(key, out var node) && node.ValueKind == JsonValueKind.Number
            && node.TryGetDouble(out result) && double.IsFinite(result);
    }
}
