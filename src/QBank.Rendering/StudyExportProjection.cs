using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using System.Text.Json.Nodes;
using System.Text.RegularExpressions;

namespace QBank.Rendering;

/// <summary>
/// M6 冻结选材投影。调用方负责账号/来源/版本/资源授权，mediaSha256 必须来自已验证的真实资源字节。
/// 这里只生成可交给现有 TypstPaperRenderer 的重做卷或解析卷，不读取数据库、不接受用户文件路径。
/// </summary>
public sealed record StudyExportQuestion(
    string RecordGid,
    int Position,
    int ContentRev,
    string SnapshotFingerprint,
    PaperSourceQuestion Question,
    IReadOnlyDictionary<string, string> MediaSha256);

public static partial class StudyExportProjection
{
    public const string TemplateVersion = "study-redo-v1";

    /// <summary>
    /// 依次保留选材次序。配置、题次原答、批注、答案标志、判分规则等非白名单字段永不进入重做卷源模型。
    /// 合并材料仅依据原始文字及相应媒体字节的已校验指纹，避免同一资源标识不同版本被静默合并。
    /// </summary>
    public static PaperSource CreatePaper(IReadOnlyList<StudyExportQuestion> snapshots, bool includeReview)
    {
        if (snapshots.Count is < 1 or > 1000)
            throw new ArgumentException("选材数量必须在 1–1000 之间。", nameof(snapshots));

        var materialNumbers = new Dictionary<string, int>(StringComparer.Ordinal);
        var frozenMedia = new Dictionary<string, string>(StringComparer.Ordinal);
        var seen = new HashSet<(string record, int position, string question, int rev, string fingerprint)>();
        var cacheParts = new List<object>();
        var questions = new List<PaperSourceQuestion>();
        foreach (var s in snapshots)
        {
            var q = s.Question;
            if (string.IsNullOrWhiteSpace(s.RecordGid) || s.Position < 0 || s.ContentRev < 0 ||
                string.IsNullOrWhiteSpace(q.Gid) || q.Disabled != 0 || !double.IsFinite(q.Score) || q.Score < 0 || !IsHash(s.SnapshotFingerprint) ||
                !seen.Add((s.RecordGid, s.Position, q.Gid, s.ContentRev, s.SnapshotFingerprint)))
                throw new ArgumentException($"无效或重复选材：{questions.Count + 1}");

            var options = VisibleOptions(q.OptionsJson);
            var response = VisibleResponse(q.Type, q.ResponseJson);
            var fields = new List<string> { q.Material, q.Stem };
            fields.AddRange(options);
            if (includeReview)
            {
                fields.Add(q.Answer);
                fields.Add(q.Analysis);
            }
            // 这里仅允许现有受控资源路由；不转交 URL 或本机路径给 renderer。
            foreach (var field in fields)
            {
                var refs = MarkdownResourceScanner.ImageReferences(field).ToHashSet(StringComparer.Ordinal);
                // 当前整卷渲染器的媒体索引只接受标准 Markdown 形式。遇其他独立图片语法必须明确预检失败，
                // 不生成带“图片未导入”占位的学习导出。
                if (QTextParser.Parse(field).Blocks.OfType<QTextParser.Block.Image>().Any(b => !refs.Contains(b.Value.Src)))
                    throw new ArgumentException($"第 {questions.Count + 1} 题包含未支持的图片引用语法");
            }
            var resources = fields.SelectMany(MarkdownResourceScanner.ImageReferences)
                .Distinct(StringComparer.Ordinal).OrderBy(r => r, StringComparer.Ordinal)
                .Select(reference => new
                {
                    reference,
                    hash = s.MediaSha256.TryGetValue(reference, out var hash) && IsHash(hash) && IsInternalMedia(reference)
                        ? hash.ToLowerInvariant()
                        : throw new ArgumentException($"第 {questions.Count + 1} 题缺少已校验的媒体资源：{reference}"),
                }).ToArray();

            foreach (var resource in resources)
            {
                if (frozenMedia.TryGetValue(resource.reference, out var earlier) && earlier != resource.hash)
                    throw new ArgumentException($"同一媒体引用存在不同历史字节，需先按版本解析：{resource.reference}");
                frozenMedia[resource.reference] = resource.hash;
            }
            var material = q.Material;
            if (!string.IsNullOrWhiteSpace(material))
            {
                var refs = MarkdownResourceScanner.ImageReferences(material).ToHashSet(StringComparer.Ordinal);
                var signature = Sha256(JsonSerializer.Serialize(new
                {
                    text = material,
                    media = resources.Where(r => refs.Contains(r.reference)).ToArray(),
                }));
                if (materialNumbers.TryGetValue(signature, out var number))
                    material = $"材料 {number}（见前文）";
                else
                {
                    number = materialNumbers.Count + 1;
                    materialNumbers.Add(signature, number);
                    material = $"材料 {number}\n\n{material}";
                }
            }
            // 注意：不使用 q with {...}，未来 PaperSourceQuestion 新增字段时默认仍不泄露。
            var visible = new PaperSourceQuestion
            {
                Gid = $"study-occurrence-{questions.Count + 1}",
                Position = questions.Count + 1,
                Type = q.Type,
                Score = q.Score,
                Material = material,
                Stem = q.Stem,
                OptionsJson = JsonSerializer.Serialize(options),
                ResponseJson = response,
                Answer = includeReview ? q.Answer : "",
                Analysis = includeReview ? q.Analysis : "",
            };
            questions.Add(visible);
            cacheParts.Add(new
            {
                s.RecordGid, s.Position, q.Gid, s.ContentRev, s.SnapshotFingerprint,
                resources,
                visible,
            });
        }
        // 账号仍由 TypstPaperRenderer 的独立缓存空间隔离；此 GID 固化选择顺序、版本与可见字段。
        return new PaperSource
        {
            Gid = "study-" + Sha256(JsonSerializer.Serialize(new { TemplateVersion, includeReview, cacheParts })),
            Name = includeReview ? "错题复盘册" : "错题重做卷",
            TotalScore = questions.Sum(q => q.Score),
            Questions = questions,
        };
    }

    private static bool IsHash(string? value) => value is not null && Sha256Pattern().IsMatch(value);
    private static bool IsInternalMedia(string reference)
    {
        const string route = "/v1/files/";
        const string scheme = "media://";
        var id = reference.StartsWith(route, StringComparison.Ordinal) ? reference[route.Length..] :
            reference.StartsWith(scheme, StringComparison.Ordinal) ? reference[scheme.Length..] : "";
        return id.Length is > 0 and <= 512 && !id.Split('/').Any(p => p is "." or "..") && InternalMediaPattern().IsMatch(id);
    }

    private static string Sha256(string value) =>
        Convert.ToHexStringLower(SHA256.HashData(Encoding.UTF8.GetBytes(value)));

    private static IReadOnlyList<string> VisibleOptions(string json)
    {
        if (string.IsNullOrWhiteSpace(json)) return [];
        try
        {
            using var document = JsonDocument.Parse(json);
            if (document.RootElement.ValueKind != JsonValueKind.Array)
                throw new ArgumentException("无效题目选项：必须为数组");
            var list = new List<string>();
            foreach (var option in document.RootElement.EnumerateArray())
            {
                if (option.ValueKind == JsonValueKind.String)
                    list.Add(option.GetString()!);
                else if (option.ValueKind == JsonValueKind.Object)
                {
                    if (option.EnumerateObject().Select(p => p.Name).Distinct(StringComparer.Ordinal).Count() !=
                        option.EnumerateObject().Count())
                        throw new ArgumentException("无效题目选项：属性重复");
                    if ((!option.TryGetProperty("text", out var value) && !option.TryGetProperty("t", out value)) ||
                        value.ValueKind != JsonValueKind.String)
                        throw new ArgumentException("无效题目选项：只允许字符串题面");
                    list.Add(value.GetString()!);
                }
                else throw new ArgumentException("无效题目选项：只允许字符串题面");
            }
            return list;
        }
        catch (JsonException e) { throw new ArgumentException("无法解析题目选项", e); }
    }

    /// <summary>只保留现有排版模板真正使用的字段；尤其不保留配对答案、原顺序或隐藏参考值。</summary>
    private static string VisibleResponse(string type, string json)
    {
        var src = PaperRenderModelBuilder.ParseObject(json);
        var target = new JsonObject();
        if (src is null)
        {
            // Ordinary choice questions legitimately serialize their absent response spec as JSON null.
            // Do not mistake an absent spec for unsafe malformed data, but match/order require a real body.
            if ((string.IsNullOrWhiteSpace(json) || json.Trim() == "null") && type is not ("match" or "order")) return "{}";
            throw new ArgumentException("无法解析题型响应字段");
        }
        void Count(string key)
        {
            if (src[key] is JsonValue v && v.TryGetValue<int>(out var count) && count is >= 1 and <= 40)
                target[key] = count;
        }
        void TextList(string key)
        {
            if (src[key] is not JsonArray arr) return;
            var result = new JsonArray();
            foreach (var item in arr)
            {
                if (item is not JsonObject entry || entry["text"] is not JsonValue value ||
                    !value.TryGetValue<string>(out var text))
                    throw new ArgumentException($"无效题面选项字段：{key}");
                // Current renderer does not resolve images originating in match/order response fields.
                if (MarkdownResourceScanner.ImageReferences(text).Any() || QTextParser.Parse(text).Blocks.OfType<QTextParser.Block.Image>().Any())
                    throw new ArgumentException($"题型响应字段的图片暂不可受控排版：{key}");
                result.Add(new JsonObject { ["text"] = text });
            }
            target[key] = result;
        }
        if (type is "subjective" or "essay" or "writing") Count("lines");
        else if (type is "fill" or "number") Count("expectedCount");
        else if (type is "match") { TextList("lefts"); TextList("rights"); }
        else if (type is "order") TextList("fragments");
        return target.ToJsonString();
    }

    [GeneratedRegex("^[0-9a-fA-F]{64}$", RegexOptions.CultureInvariant)]
    private static partial Regex Sha256Pattern();

    [GeneratedRegex("^[A-Za-z0-9_.-]+(?:/[A-Za-z0-9_.-]+)*$", RegexOptions.CultureInvariant)]
    private static partial Regex InternalMediaPattern();
}
