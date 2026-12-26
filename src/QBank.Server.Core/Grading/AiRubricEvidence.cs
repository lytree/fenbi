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

    public static bool IsCurrentSuggestion(string? json, string? sourceAnswer = null, double? expectedFull = null)
    {
        if (AiHolisticReport.IsCurrentSuggestion(json, sourceAnswer, expectedFull)) return true;
        if (string.IsNullOrWhiteSpace(json)) return false;
        try
        {
            using var doc=JsonDocument.Parse(json);
            var root=doc.RootElement;
            if (root.ValueKind != JsonValueKind.Object || !root.TryGetProperty("schemaVersion", out var v)
                || v.ValueKind != JsonValueKind.Number || !v.TryGetInt32(out var version) || version != 2
                || !root.TryGetProperty("advisoryOnly", out var advisory) || advisory.ValueKind != JsonValueKind.True
                || !Number(root, "suggestedScore", out var score) || !Number(root, "fullScore", out var full)
                || full <= 0 || score < 0 || score > full + Epsilon
                || (expectedFull.HasValue && Math.Abs(expectedFull.Value - full) > Epsilon)
                || !root.TryGetProperty("evidence", out var rows) || rows.ValueKind != JsonValueKind.Array
                || rows.GetArrayLength() is < 1 or > 80) return false;
            var ids = new HashSet<string>(StringComparer.Ordinal);
            var quotes = new HashSet<string>(StringComparer.Ordinal);
            double total = 0, maxima = 0;
            var hasDimensions = root.TryGetProperty("dimensionScores", out var dimensions);
            if (hasDimensions && (dimensions.ValueKind != JsonValueKind.Object || dimensions.EnumerateObject().Count() != rows.GetArrayLength())) return false;
            foreach (var row in rows.EnumerateArray())
            {
                if (row.ValueKind != JsonValueKind.Object) return false;
                var id = Text(row, "id"); var text = Text(row, "text"); var quote = Text(row, "quote");
                if (string.IsNullOrWhiteSpace(id) || !ids.Add(id) || string.IsNullOrWhiteSpace(text)
                    || string.IsNullOrWhiteSpace(Text(row, "reason"))
                    || !Number(row, "score", out var points) || !Number(row, "maxScore", out var max)
                    || max <= 0 || points < 0 || points > max
                    || !row.TryGetProperty("start", out var startValue) || startValue.ValueKind != JsonValueKind.Number || !startValue.TryGetInt32(out var start)
                    || !row.TryGetProperty("end", out var endValue) || endValue.ValueKind != JsonValueKind.Number || !endValue.TryGetInt32(out var end)) return false;
                var status = points <= Epsilon ? "missing" : points >= max - Epsilon ? "covered" : "partial";
                if (Text(row, "status") != status
                    || (quote.Length > 0 ? start < 0 || (long)end - start != quote.Length : start != -1 || end != -1)
                    || (points > 0 && (string.IsNullOrWhiteSpace(quote) || !quotes.Add(quote)))
                    || (sourceAnswer is not null && quote.Length > 0 && (end > sourceAnswer.Length || !sourceAnswer.AsSpan(start, end - start).SequenceEqual(quote.AsSpan())))
                    || (hasDimensions && (!Number(dimensions, id, out var dimensionScore) || Math.Abs(dimensionScore - points) > Epsilon))) return false;
                total += points; maxima += max;
            }
            return Math.Abs(total - score) <= Epsilon && Math.Abs(maxima - full) <= Epsilon;
        }
        catch(JsonException){return false;}
    }

    public static string Fingerprint(AiGradingRequest request) =>
        Convert.ToHexString(SHA256.HashData(Encoding.UTF8.GetBytes(request.GradingJson + "\n" + request.ResponseJson))).ToLowerInvariant();

    public static IReadOnlyList<AiRubricPoint>? Read(AiGradingRequest request) => Read(request.GradingJson, request.FullScore);

    public static IReadOnlyList<AiRubricPoint>? Read(string? gradingJson, double fullScore)
    {
        if (!double.IsFinite(fullScore) || fullScore <= 0) return null;
        if (string.IsNullOrWhiteSpace(gradingJson)) return [];
        try
        {
            using var doc = JsonDocument.Parse(gradingJson);
            if (doc.RootElement.ValueKind != JsonValueKind.Object) return null;
            if (!doc.RootElement.TryGetProperty("rubric", out var rows)) return [];
            if (rows.ValueKind != JsonValueKind.Array || rows.GetArrayLength() > 80) return null;
            var points = new List<AiRubricPoint>();
            var ids = new HashSet<string>(StringComparer.Ordinal);
            foreach (var row in rows.EnumerateArray())
            {
                if (row.ValueKind != JsonValueKind.Object) return null;
                var id = Text(row, "id").Trim();
                var text = Text(row, "text").Trim();
                if (text.Length == 0) text = Text(row, "label").Trim();
                if (id.Length == 0 || id.Length > 160 || !ids.Add(id) || text.Length == 0 || text.Length > 4000
                    || !Number(row, "maxScore", out var max) || max <= 0) return null;
                points.Add(new(id, text, max));
            }
            if (points.Count > 0 && Math.Abs(points.Sum(p => p.MaxScore) - fullScore) > Epsilon) return null;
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
