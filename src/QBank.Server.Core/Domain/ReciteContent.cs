using System.Text;
using System.Text.Json.Nodes;
using System.Text.RegularExpressions;

namespace QBank.Server.Domain;

/// <summary>
/// 背诵内容的内置资产读取、结构校验与摘要计算。
///
/// 内容分四块：政治大纲（library）、常识卡片（common）、思维导图（mindmap）、词库（words）。
/// 内置资产与 App 共用同一份文件，用户编辑后的整份覆盖存在 recite_docs 表。
/// </summary>
public static class ReciteContent
{
    public const string SubjectLibrary = "library";
    public const string SubjectCommon = "common";
    public const string SubjectMindMap = "mindmap";
    public const string SubjectWords = "words";

    private static readonly Regex BlankPattern = new("____", RegexOptions.Compiled);
    private static readonly Regex TagSplit = new("[·；;]", RegexOptions.Compiled);
    private static readonly Regex GroupPrefix = new(
        @"^第\s*[0-9零〇一二三四五六七八九十百千两]{1,4}\s*组[\s:：、,，\-—]*",
        RegexOptions.Compiled);

    private static readonly Lazy<JsonObject> LibraryAsset = new(() => LoadJson("recite_library.json"));
    private static readonly Lazy<JsonObject> CommonAsset = new(() => LoadJson("recite_common.json"));
    private static readonly Lazy<JsonObject> MindMapAsset = new(() => LoadJson("recite_mindmap.json"));
    private static readonly Lazy<JsonArray> WordsAsset = new(BuildWords);
    // JsonNode can have only one parent. Cache the entire read-only document wrapper,
    // not a fresh object that would attempt to reparent the cached array on every read.
    private static readonly Lazy<JsonObject> WordsReadOnlyDocument = new(() => new JsonObject { ["words"] = WordsAsset.Value });
    private static readonly Lazy<Dictionary<char, string>> PinyinAsset = new(LoadPinyin);

    /* ------------------------------------------------------------------ 资产读取 */

    public static JsonObject Default(string subject) => subject switch
    {
        SubjectLibrary => SafeClone(LibraryAsset, () => EmptyLibrary()),
        SubjectCommon => SafeClone(CommonAsset, () => EmptyCommon()),
        SubjectMindMap => SafeClone(MindMapAsset, () => EmptyMindMap()),
        SubjectWords => new JsonObject { ["words"] = SafeClone(WordsAsset, () => new JsonArray()) },
        _ => new JsonObject(),
    };

    // 迁移不能将缺失资产当作用户主动清空。
    internal static JsonObject RequiredDefault(string subject) => subject switch
    {
        SubjectLibrary => LibraryAsset.Value.DeepClone().AsObject(),
        SubjectCommon => CommonAsset.Value.DeepClone().AsObject(),
        SubjectMindMap => MindMapAsset.Value.DeepClone().AsObject(),
        SubjectWords when WordsAsset.Value.Count > 0 => new() { ["words"] = WordsAsset.Value.DeepClone() },
        _ => throw new InvalidDataException($"缺少内置资料 {subject}"),
    };

    private static T SafeClone<T>(Lazy<T> lazy, Func<T> fallback) where T : JsonNode
    {
        try
        {
            return (T)lazy.Value.DeepClone();
        }
        catch
        {
            return fallback();
        }
    }

    /// <summary>
    /// 只读默认资产：直接返回缓存节点，不做整份深拷贝。调用方不得修改返回值。
    /// 用于「摘要 / 列表」这类只读接口，避免每次请求都复制 0.5MB 以上的大纲或词库。
    /// </summary>
    public static JsonObject ReadOnlyDefault(string subject) => subject switch
    {
        SubjectLibrary => SafeAsset(LibraryAsset, EmptyLibrary),
        SubjectCommon => SafeAsset(CommonAsset, EmptyCommon),
        SubjectMindMap => SafeAsset(MindMapAsset, EmptyMindMap),
        SubjectWords => SafeAsset(WordsReadOnlyDocument, () => new JsonObject { ["words"] = new JsonArray() }),
        _ => new JsonObject(),
    };

    private static T SafeAsset<T>(Lazy<T> lazy, Func<T> fallback) where T : JsonNode
    {
        try
        {
            return lazy.Value;
        }
        catch
        {
            return fallback();
        }
    }

    private static JsonObject EmptyLibrary() => new()
    {
        ["version"] = 1,
        ["title"] = "政治理论",
        ["intro"] = "",
        ["updated"] = "",
        ["tags"] = new JsonArray(),
        ["items"] = new JsonArray(),
    };

    private static JsonObject EmptyCommon() => new()
    {
        ["title"] = "常识背诵",
        ["intro"] = "",
        ["updated"] = "",
        ["categories"] = new JsonArray(),
        ["cards"] = new JsonArray(),
    };

    private static JsonObject EmptyMindMap() => new()
    {
        ["version"] = 2,
        ["title"] = "思维导图",
        ["intro"] = "",
        ["updated"] = "",
        ["sections"] = new JsonArray(),
    };

    private static JsonObject LoadJson(string file)
    {
        var path = FindAssetPath(file) ?? throw new FileNotFoundException(file);
        var root = JsonNode.Parse(File.ReadAllText(path, Encoding.UTF8)) as JsonObject;
        return root ?? throw new InvalidDataException(file);
    }

    private static string? FindAssetPath(string relative)
    {
        foreach (var start in new[] { AppContext.BaseDirectory, Directory.GetCurrentDirectory() })
        {
            if (string.IsNullOrWhiteSpace(start)) continue;
            var dir = new DirectoryInfo(start);
            while (dir is not null)
            {
                foreach (var candidate in new[]
                         {
                             Path.Combine(dir.FullName, "Assets", relative),
                             Path.Combine(dir.FullName, "assets", "shared", relative),
                             Path.Combine(dir.FullName, "app", "src", "main", "assets", relative),
                         })
                {
                    if (File.Exists(candidate)) return candidate;
                }
                dir = dir.Parent;
            }
        }
        return null;
    }

    /* ------------------------------------------------------------------ 摘要 */

    public static JsonObject SummarizeLibrary(JsonObject catalog, bool hasEdits, bool includeItems = true)
    {
        var items = catalog["items"] as JsonArray ?? new JsonArray();
        var tagCounts = new Dictionary<string, int>(StringComparer.Ordinal);
        foreach (var node in items)
        {
            if (node is not JsonObject item) continue;
            if (item["tags"] is not JsonArray tags) continue;
            foreach (var tag in tags)
            {
                var id = tag?.GetValue<string>() ?? "";
                if (id.Length == 0) continue;
                tagCounts[id] = tagCounts.GetValueOrDefault(id) + 1;
            }
        }

        var tagsOut = new JsonArray();
        if (catalog["tags"] is JsonArray tagsIn)
        {
            foreach (var node in tagsIn)
            {
                if (node is not JsonObject tag) continue;
                var id = Str(tag, "id");
                tagsOut.Add(new JsonObject
                {
                    ["id"] = id,
                    ["name"] = Str(tag, "name"),
                    ["kind"] = Str(tag, "kind", "topic"),
                    ["count"] = tagCounts.GetValueOrDefault(id),
                });
            }
        }

        return new JsonObject
        {
            ["version"] = Int(catalog, "version", 1),
            ["title"] = Str(catalog, "title"),
            ["intro"] = Str(catalog, "intro"),
            ["updated"] = Str(catalog, "updated"),
            ["hasEdits"] = hasEdits,
            ["itemCount"] = items.Count,
            ["tags"] = tagsOut,
            // 侧栏只需要计数；完整正文仅在打开编辑器时复制，避免每次刷新都分配整份目录。
            ["items"] = includeItems ? (JsonArray)items.DeepClone() : new JsonArray(),
        };
    }

    public static JsonObject SummarizeCards(JsonObject catalog, string subject, bool hasEdits,
        bool includeCards = true)
    {
        var cards = catalog["cards"] as JsonArray ?? new JsonArray();
        var counts = new Dictionary<string, int>(StringComparer.Ordinal);
        foreach (var node in cards)
        {
            if (node is not JsonObject card) continue;
            var cat = Str(card, "cat");
            if (cat.Length > 0) counts[cat] = counts.GetValueOrDefault(cat) + 1;
        }

        var categoriesOut = new JsonArray();
        if (catalog["categories"] is JsonArray categoriesIn)
        {
            foreach (var node in categoriesIn)
            {
                if (node is not JsonObject category) continue;
                var id = Str(category, "id");
                categoriesOut.Add(new JsonObject
                {
                    ["id"] = id,
                    ["name"] = Str(category, "name"),
                    ["group"] = Str(category, "group"),
                    ["count"] = counts.GetValueOrDefault(id),
                });
            }
        }

        return new JsonObject
        {
            ["subject"] = subject,
            ["title"] = Str(catalog, "title"),
            ["intro"] = Str(catalog, "intro"),
            ["updated"] = Str(catalog, "updated"),
            ["hasEdits"] = hasEdits,
            ["categories"] = categoriesOut,
            ["cards"] = includeCards ? (JsonArray)cards.DeepClone() : new JsonArray(),
        };
    }

    public static JsonObject SummarizeMindMap(JsonObject catalog, bool hasEdits, bool includeSections = true)
    {
        var sections = catalog["sections"] as JsonArray ?? new JsonArray();
        var topicCount = 0;
        var nodeCount = 0;
        foreach (var node in sections)
        {
            if (node is not JsonObject section) continue;
            if (section["topics"] is not JsonArray topics) continue;
            foreach (var topicNode in topics)
            {
                if (topicNode is not JsonObject topic) continue;
                topicCount++;
                nodeCount += CountNodes(topic["nodes"]);
            }
        }

        return new JsonObject
        {
            ["version"] = Int(catalog, "version", 2),
            ["title"] = Str(catalog, "title"),
            ["intro"] = Str(catalog, "intro"),
            ["updated"] = Str(catalog, "updated"),
            ["hasEdits"] = hasEdits,
            ["topicCount"] = topicCount,
            ["nodeCount"] = nodeCount,
            ["sections"] = includeSections ? (JsonArray)sections.DeepClone() : new JsonArray(),
        };
    }

    public static (int CategoryCount, int CardCount) CardCounts(JsonObject catalog)
    {
        var categories = catalog["categories"] as JsonArray;
        var cards = catalog["cards"] as JsonArray;
        return (categories?.Count ?? 0, cards?.Count ?? 0);
    }

    public static int NodeCount(JsonObject catalog)
    {
        var summary = SummarizeMindMap(catalog, false, includeSections: false);
        return summary["nodeCount"] is JsonValue value && value.TryGetValue<int>(out var count) ? count : 0;
    }

    private static int CountNodes(JsonNode? node)
    {
        if (node is not JsonArray nodes) return 0;
        var total = 0;
        foreach (var child in nodes)
        {
            if (child is not JsonObject item) continue;
            total++;
            total += CountNodes(item["children"]);
        }
        return total;
    }

    /* ------------------------------------------------------------------ 校验 */

    public static List<string> ValidateCards(JsonObject catalog)
    {
        var issues = new List<string>();
        var categories = new HashSet<string>(StringComparer.Ordinal);
        if (catalog["categories"] is JsonArray cats)
        {
            foreach (var node in cats)
            {
                if (node is not JsonObject category) continue;
                var id = Str(category, "id");
                if (id.Length == 0) { issues.Add("分类 id 不能为空"); continue; }
                if (!categories.Add(id)) issues.Add($"分类 id 重复：{id}");
            }
        }

        var cardIds = new HashSet<string>(StringComparer.Ordinal);
        if (catalog["cards"] is JsonArray cards)
        {
            foreach (var node in cards)
            {
                if (node is not JsonObject card) continue;
                var id = Str(card, "id");
                if (id.Length == 0) issues.Add("卡片 id 不能为空");
                else if (!cardIds.Add(id)) issues.Add($"卡片 id 重复：{id}");

                var text = Str(card, "text");
                if (text.Trim().Length == 0) issues.Add($"{id}：正文为空");
                var blanks = BlankCount(text);
                var answers = card["answers"] as JsonArray;
                var count = answers?.Count ?? 0;
                if (blanks != count) issues.Add($"{id}：正文有 {blanks} 个 ____，但给了 {count} 个答案");
                if (answers is not null && answers.Any(a => (a?.GetValue<string>() ?? "").Trim().Length == 0))
                {
                    issues.Add($"{id}：有空答案");
                }
                var cat = Str(card, "cat");
                if (cat.Length > 0 && !categories.Contains(cat)) issues.Add($"{id}：所属分类不存在（{cat}）");
            }
        }

        return issues;
    }

    public static List<string> ValidateLibrary(JsonObject catalog)
    {
        var issues = new List<string>();
        var topicTags = new HashSet<string>(StringComparer.Ordinal);
        if (catalog["tags"] is JsonArray tags)
        {
            var seen = new HashSet<string>(StringComparer.Ordinal);
            foreach (var node in tags)
            {
                if (node is not JsonObject tag) continue;
                var id = Str(tag, "id");
                if (id.Length == 0) { issues.Add("标签 id 不能为空"); continue; }
                if (!seen.Add(id)) issues.Add($"标签 id 重复：{id}");
                if (Str(tag, "kind", "topic") == "topic") topicTags.Add(id);
            }
        }

        if (catalog["items"] is JsonArray items)
        {
            var ids = new HashSet<string>(StringComparer.Ordinal);
            foreach (var node in items)
            {
                if (node is not JsonObject item) continue;
                var id = Str(item, "id");
                if (id.Length == 0) issues.Add("条目 id 不能为空");
                else if (!ids.Add(id)) issues.Add($"条目 id 重复：{id}");

                var text = Str(item, "text");
                if (text.Trim().Length == 0) { issues.Add($"{id}：正文是空的"); continue; }
                var blanks = BlankCount(text);
                var answers = item["answers"] as JsonArray;
                var count = answers?.Count ?? 0;
                if (blanks != count) issues.Add($"{id}：正文有 {blanks} 个 ____，答案是 {count} 个");

                var hasTopic = false;
                if (item["tags"] is JsonArray itemTags)
                {
                    foreach (var tag in itemTags)
                    {
                        if (topicTags.Contains(tag?.GetValue<string>() ?? "")) { hasTopic = true; break; }
                    }
                }
                if (!hasTopic) issues.Add($"{id}：没挂到任何内容标签");
            }
        }

        return issues;
    }

    public static List<string> ValidateMindMap(JsonObject catalog)
    {
        var issues = new List<string>();
        var sectionIds = new HashSet<string>(StringComparer.Ordinal);
        var topicIds = new HashSet<string>(StringComparer.Ordinal);
        if (catalog["sections"] is not JsonArray sections) return issues;

        foreach (var node in sections)
        {
            if (node is not JsonObject section) continue;
            var sid = Str(section, "id");
            if (sid.Length == 0) issues.Add("板块 id 不能为空");
            else if (!sectionIds.Add(sid)) issues.Add($"板块 id 重复：{sid}");

            if (section["topics"] is not JsonArray topics) continue;
            foreach (var topicNode in topics)
            {
                if (topicNode is not JsonObject topic) continue;
                var tid = Str(topic, "id");
                if (tid.Length == 0) issues.Add("主题 id 不能为空");
                else if (!topicIds.Add(tid)) issues.Add($"主题 id 重复：{tid}");
            }
        }

        return issues;
    }

    public static int BlankCount(string text) => BlankPattern.Matches(text).Count;

    /// <summary>来源表给了拼音就归一化，否则按内置字表逐字拼。</summary>
    public static string PinyinFor(string text, string? rawPinyin)
    {
        var raw = (rawPinyin ?? "").Trim();
        return raw.Length > 0 ? NormalizePinyin(raw) : FullPinyin(text);
    }

    public static string InitialFor(string pinyin) => InitialOf(pinyin);

    public static string NormalizeTag(string? raw)
    {
        var text = (raw ?? "").Trim();
        if (text.Length == 0) return "";
        var parts = new List<string>();
        var seen = new HashSet<string>(StringComparer.Ordinal);
        foreach (var segment in TagSplit.Split(text))
        {
            var value = GroupPrefix.Replace(segment.Trim(), "").Trim();
            if (value.Length == 0 || !seen.Add(value)) continue;
            parts.Add(value);
        }
        return string.Join("·", parts);
    }

    /* ------------------------------------------------------------------ 词库 */

    private static JsonArray BuildWords()
    {
        var path = FindAssetPath(Path.Combine("builtin", "words.csv"));
        if (path is null) return new JsonArray();
        var rows = ParseCsv(File.ReadAllText(path, Encoding.UTF8));
        if (rows.Count == 0) return new JsonArray();

        var start = 0;
        var header = rows[0];
        if (header.Count > 0 && header[0].TrimStart('\uFEFF').Contains("词条", StringComparison.Ordinal))
        {
            start = 1;
        }

        var words = new JsonArray();
        long id = 0;
        for (var i = start; i < rows.Count; i++)
        {
            var row = rows[i];
            var text = Cell(row, 0).Trim();
            if (text.Length == 0) continue;
            var rawPinyin = Cell(row, 1).Trim();
            var pinyin = rawPinyin.Length > 0 ? NormalizePinyin(rawPinyin) : FullPinyin(text);
            var category = ParseCategory(Cell(row, 2));
            id++;
            words.Add(new JsonObject
            {
                ["id"] = id,
                ["text"] = text,
                ["pinyin"] = pinyin,
                ["initial"] = InitialOf(pinyin),
                ["category"] = category,
                ["tag"] = NormalizeTag(Cell(row, 3)),
                ["meaning"] = Cell(row, 4).Trim(),
                ["example"] = "",
                ["source"] = Cell(row, 5).Trim(),
            });
        }
        return words;
    }

    private static string Cell(List<string> row, int index) => index < row.Count ? row[index] : "";

    private static string ParseCategory(string raw)
    {
        var text = raw.Trim();
        if (text.Contains("成语", StringComparison.Ordinal)) return "idiom";
        if (text.Contains("实词", StringComparison.Ordinal) || text.Contains("词语", StringComparison.Ordinal)) return "word";
        return "word";
    }

    private static List<List<string>> ParseCsv(string text)
    {
        var rows = new List<List<string>>();
        var row = new List<string>();
        var field = new StringBuilder();
        var quoted = false;
        for (var i = 0; i < text.Length; i++)
        {
            var c = text[i];
            if (quoted)
            {
                if (c == '"')
                {
                    if (i + 1 < text.Length && text[i + 1] == '"') { field.Append('"'); i++; }
                    else quoted = false;
                }
                else field.Append(c);
                continue;
            }
            switch (c)
            {
                case '"':
                    quoted = true;
                    break;
                case ',':
                    row.Add(field.ToString());
                    field.Clear();
                    break;
                case '\r':
                    break;
                case '\n':
                    row.Add(field.ToString());
                    field.Clear();
                    rows.Add(row);
                    row = new List<string>();
                    break;
                default:
                    field.Append(c);
                    break;
            }
        }
        if (field.Length > 0 || row.Count > 0)
        {
            row.Add(field.ToString());
            rows.Add(row);
        }
        return rows;
    }

    private static Dictionary<char, string> LoadPinyin()
    {
        var table = new Dictionary<char, string>();
        var path = FindAssetPath("pinyin.txt");
        if (path is null) return table;
        foreach (var line in File.ReadLines(path, Encoding.UTF8))
        {
            if (line.Length == 0 || line[0] == '#') continue;
            var space = line.IndexOf(' ');
            if (space < 1) continue;
            var pinyin = line[(space + 1)..].Trim();
            if (pinyin.Length == 0) continue;
            table[line[0]] = pinyin;
        }
        return table;
    }

    private static string FullPinyin(string text)
    {
        var table = PinyinAsset.Value;
        var parts = new List<string>();
        foreach (var c in text)
        {
            if (char.IsWhiteSpace(c)) continue;
            if (table.TryGetValue(c, out var pinyin))
            {
                parts.Add(pinyin);
                continue;
            }
            if (c is >= 'a' and <= 'z' or >= 'A' and <= 'Z' or >= '0' and <= '9')
            {
                parts.Add(char.ToLowerInvariant(c).ToString());
            }
        }
        return string.Join(' ', parts);
    }

    private static string NormalizePinyin(string raw)
    {
        var builder = new StringBuilder();
        foreach (var ch in raw.Trim())
        {
            var lower = char.ToLowerInvariant(ch);
            if (Tones.TryGetValue(lower, out var plain))
            {
                builder.Append(plain);
            }
            else if (lower is >= 'a' and <= 'z')
            {
                builder.Append(lower);
            }
            else if (char.IsWhiteSpace(lower) || lower is ',' or '，' or '/' or '·')
            {
                if (builder.Length > 0 && builder[^1] != ' ') builder.Append(' ');
            }
        }
        return Regex.Replace(builder.ToString().Trim(), "\\s+", " ");
    }

    private static string InitialOf(string pinyin)
    {
        foreach (var c in pinyin)
        {
            if (c is >= 'a' and <= 'z') return char.ToUpperInvariant(c).ToString();
            if (c is >= 'A' and <= 'Z') return c.ToString();
        }
        return "#";
    }

    private static readonly Dictionary<char, char> Tones = new()
    {
        ['ā'] = 'a', ['á'] = 'a', ['ǎ'] = 'a', ['à'] = 'a',
        ['ē'] = 'e', ['é'] = 'e', ['ě'] = 'e', ['è'] = 'e', ['ê'] = 'e',
        ['ī'] = 'i', ['í'] = 'i', ['ǐ'] = 'i', ['ì'] = 'i',
        ['ō'] = 'o', ['ó'] = 'o', ['ǒ'] = 'o', ['ò'] = 'o',
        ['ū'] = 'u', ['ú'] = 'u', ['ǔ'] = 'u', ['ù'] = 'u',
        ['ǖ'] = 'v', ['ǘ'] = 'v', ['ǚ'] = 'v', ['ǜ'] = 'v', ['ü'] = 'v',
        ['ń'] = 'n', ['ň'] = 'n', ['ǹ'] = 'n', ['ḿ'] = 'm',
    };

    /* ------------------------------------------------------------------ JSON 小工具 */

    internal static string Str(JsonObject obj, string name, string fallback = "") =>
        obj[name] is JsonValue value && value.TryGetValue<string>(out var text) ? text : fallback;

    internal static int Int(JsonObject obj, string name, int fallback = 0)
    {
        if (obj[name] is not JsonValue value) return fallback;
        if (value.TryGetValue<int>(out var number)) return number;
        if (value.TryGetValue<long>(out var longer)) return (int)longer;
        if (value.TryGetValue<double>(out var real)) return (int)real;
        return fallback;
    }
}
