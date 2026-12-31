using System.Globalization;
using System.Text;
using System.Text.RegularExpressions;

namespace QBank.Server.Grading;

internal static partial class AnswerText
{
    private static readonly char[] ChoiceSeparators =
        { ',', ' ', '，', '、', ';', '；', '|' };

    public static HashSet<string> ChoiceKeys(string raw)
    {
        var result = new HashSet<string>(StringComparer.Ordinal);
        foreach (var part in raw.Split(ChoiceSeparators, StringSplitOptions.None))
        {
            var key = part.Trim().ToUpperInvariant();
            if (key.Length > 0) result.Add(key);
        }
        return result;
    }

    public static HashSet<string> NormalizeJudge(
        IEnumerable<string> keys, bool lenient)
    {
        if (!lenient) return new HashSet<string>(keys, StringComparer.Ordinal);
        var result = new HashSet<string>(StringComparer.Ordinal);
        foreach (var key in keys)
        {
            result.Add(key switch
            {
                "T" or "TRUE" or "Y" or "YES" or "正确" or "对" or "√" or "A" or "1" => "T",
                "F" or "FALSE" or "N" or "NO" or "错误" or "错" or "×" or "B" or "0" => "F",
                _ => key,
            });
        }
        return result;
    }

    /// <summary>去空白、全角转半角；`ignorePunctuation` 时再移除标点，大小写口径互不影响。</summary>
    public static string NormalizeText(string? raw, bool ignoreCase = true, bool ignorePunctuation = true)
    {
        if (string.IsNullOrEmpty(raw)) return "";
        var sb = new StringBuilder(raw.Length);
        foreach (var original in raw)
        {
            var ch = ignoreCase ? char.ToLowerInvariant(original) : original;
            var code = (int)ch;
            if (code is >= 0xFF01 and <= 0xFF5E)
            {
                sb.Append((char)(code - 0xFEE0));
            }
            else if (ch == '　' || char.IsWhiteSpace(ch))
            {
                continue;
            }
            else if (ignorePunctuation && "，。！？；：、,.!?;:()（）【】[]<>《》\"'“”‘’~-_—".Contains(ch))
            {
                continue;
            }
            else
            {
                sb.Append(ch);
            }
        }
        return sb.ToString();
    }

    public static bool MatchesText(
        string actual, string accepted, ResponseSpecData? spec)
    {
        // 大小写与标点两个口径独立：默认不区分大小写、忽略标点；显式 IgnorePunctuation=false 时标点参与比较。
        var ignoreCase = spec?.CaseSensitive != true;
        var ignorePunctuation = spec?.IgnorePunctuation != false;
        if (!ignoreCase && !ignorePunctuation) return actual.Trim() == accepted.Trim();
        return NormalizeText(actual, ignoreCase, ignorePunctuation)
            == NormalizeText(accepted, ignoreCase, ignorePunctuation);
    }

    public static List<List<string>> SplitStandardBlanks(string raw)
    {
        if (string.IsNullOrWhiteSpace(raw)) return [];
        var blankParts = raw.Contains("||", StringComparison.Ordinal)
            ? raw.Split(["||"], StringSplitOptions.None)
            : Regex.Split(raw, @"\r\n?|\n|\u0085|\u2028|\u2029|；|;");
        return blankParts.Select(blank =>
        {
            var value = blank.Trim();
            if (value.Length == 0) return new List<string>();
            return value.Split('|')
                .Select(x => x.Trim())
                .Where(x => x.Length > 0)
                .ToList();
        }).ToList();
    }

    public static Dictionary<string, string> ParsePairs(string raw)
    {
        if (string.IsNullOrWhiteSpace(raw)) return new Dictionary<string, string>();
        var trimmed = raw.Trim();
        if (trimmed.StartsWith('{'))
        {
            try
            {
                using var doc = System.Text.Json.JsonDocument.Parse(trimmed);
                var root = doc.RootElement;
                if (root.ValueKind == System.Text.Json.JsonValueKind.Object
                    && root.TryGetProperty("pairs", out var pairs)
                    && pairs.ValueKind == System.Text.Json.JsonValueKind.Array)
                {
                    var jsonPairs = new Dictionary<string, string>(StringComparer.Ordinal);
                    foreach (var item in pairs.EnumerateArray())
                    {
                        if (item.ValueKind != System.Text.Json.JsonValueKind.Object) continue;
                        var left = PairField(item, "leftId", "left");
                        var right = PairField(item, "rightId", "right");
                        if (!string.IsNullOrWhiteSpace(left)
                            && !string.IsNullOrWhiteSpace(right))
                        {
                            jsonPairs[left] = right;
                        }
                    }
                    return jsonPairs;
                }
            }
            catch (System.Text.Json.JsonException)
            {
                // 与 Android 相同：不是合法 pairs JSON 时继续尝试旧文本格式。
            }
        }

        var result = new Dictionary<string, string>(StringComparer.Ordinal);
        foreach (var entry in Regex.Split(raw,
                     @"\r\n?|\n|\u0085|\u2028|\u2029|;|；|,|，"))
        {
            var parts = entry.Split(['=', '→', ':', '：']);
            if (parts.Length >= 2 && !string.IsNullOrWhiteSpace(parts[0])
                && !string.IsNullOrWhiteSpace(parts[1]))
            {
                result[parts[0].Trim()] = parts[1].Trim();
            }
        }
        return result;
    }

    private static string PairField(
        System.Text.Json.JsonElement item, string preferred, string fallback)
    {
        if (item.TryGetProperty(preferred, out var first))
        {
            var value = PairFieldText(first);
            if (value.Length > 0) return value;
        }
        return item.TryGetProperty(fallback, out var second)
            ? PairFieldText(second)
            : "";
    }

    private static string PairFieldText(System.Text.Json.JsonElement value) =>
        value.ValueKind switch
        {
            System.Text.Json.JsonValueKind.String => value.GetString() ?? "",
            System.Text.Json.JsonValueKind.Number => value.GetRawText(),
            _ => "",
        };

    public static List<string> ParseOrderIds(string raw)
    {
        var trimmed = raw.Trim();
        if (trimmed.StartsWith('['))
        {
            try
            {
                using var doc = System.Text.Json.JsonDocument.Parse(trimmed);
                if (doc.RootElement.ValueKind == System.Text.Json.JsonValueKind.Array)
                {
                    var ids = new List<string>();
                    foreach (var item in doc.RootElement.EnumerateArray())
                    {
                        var id = item.ValueKind == System.Text.Json.JsonValueKind.String
                            ? item.GetString() ?? ""
                            : item.ValueKind == System.Text.Json.JsonValueKind.Number
                                ? item.GetRawText()
                                : "";
                        if (!string.IsNullOrWhiteSpace(id)) ids.Add(id);
                    }
                    return ids;
                }
            }
            catch (System.Text.Json.JsonException)
            {
                // 非法 JSON 回退旧分隔符解析，最终由重复/未知 id 校验决定是否得分。
            }
        }

        return Regex.Split(trimmed, @"\|\||[,，;；\s]+")
            .Select(x => x.Trim())
            .Where(x => x.Length > 0)
            .ToList();
    }

    public static string NormalizeWidth(string raw)
    {
        var trimmed = raw.Trim();
        var sb = new StringBuilder(trimmed.Length);
        foreach (var ch in trimmed)
        {
            var code = (int)ch;
            if (code == 0x3000) sb.Append(' ');
            else if (code is >= 0xFF01 and <= 0xFF5E) sb.Append((char)(code - 0xFEE0));
            else sb.Append(ch);
        }
        return sb.ToString();
    }

    public static bool NumberEquals(
        double actual, double expected, NumberSpecData spec)
    {
        var abs = Math.Abs(actual - expected);
        var rel = abs / Math.Max(Math.Abs(expected), 1e-12);
        var absOk = abs <= spec.ToleranceAbs + 1e-12;
        var relOk = rel <= spec.ToleranceRel + 1e-12;
        return spec.ToleranceMode switch
        {
            "abs_and_rel" => absOk && relOk,
            "abs" => absOk,
            "rel" => relOk,
            _ => absOk || relOk,
        };
    }

    public static bool UnitMatches(string actual, NumberSpecData spec)
    {
        var expected = NormalizeUnit(spec.Unit);
        if (expected.Length == 0)
        {
            return actual.Length == 0 || !spec.UnitRequired;
        }

        // 可选单位允许省略；必填单位缺单位即不匹配；错误单位两种模式都拒绝。
        if (NormalizeUnit(actual).Length == 0) return !spec.UnitRequired;

        var aliases = new Dictionary<string, string>(StringComparer.Ordinal);
        foreach (var pair in spec.UnitAliases)
        {
            // 与 Kotlin associate 一致：规范化后重名时后者覆盖，不让坏配置中断整份记录。
            aliases[NormalizeUnit(pair.Key)] = NormalizeUnit(pair.Value);
        }
        var normalizedActual = NormalizeUnit(actual);
        var mapped = aliases.TryGetValue(normalizedActual, out var target)
            ? target
            : normalizedActual;
        return mapped == expected || mapped == NormalizeUnit(spec.Unit);
    }

    private static string NormalizeUnit(string raw) =>
        NormalizeWidth(raw).Trim().ToLowerInvariant().Replace(" ", "");

    public static bool LooksNumeric(string raw) => NumericPrefixRegex().IsMatch(raw);

    [GeneratedRegex(@"^[+-]?(?:[0-9]+(?:\.[0-9]*)?|\.[0-9]+)(?:[eE][+-]?[0-9]+)?$",
        RegexOptions.CultureInvariant)]
    private static partial Regex NumberRegex();

    [GeneratedRegex(
        @"^([+-]?[0-9]+(?:\.[0-9]+)?)\s*/\s*([+-]?[0-9]+(?:\.[0-9]+)?)$",
        RegexOptions.CultureInvariant)]
    private static partial Regex FractionRegex();

    [GeneratedRegex(
        @"^([+-]?(?:[0-9]+(?:\.[0-9]*)?|\.[0-9]+)(?:[eE][+-]?[0-9]+)?)\s*(.*)\z",
        RegexOptions.CultureInvariant | RegexOptions.Singleline)]
    private static partial Regex NumberWithUnitRegex();

    [GeneratedRegex(@"(?i)nan|infinity|∞", RegexOptions.CultureInvariant)]
    private static partial Regex NonFiniteTextRegex();

    [GeneratedRegex(@"^[+-]?(?:[0-9]+(?:\.[0-9]*)?|\.[0-9]+)(?:[eE][+-]?[0-9]+)?",
        RegexOptions.CultureInvariant)]
    private static partial Regex NumericPrefixRegex();

    public static (double Value, string Unit)? ParseNumber(string raw)
    {
        var normalized = NormalizeWidth(raw).Trim();
        if (normalized.Length == 0 || NonFiniteTextRegex().IsMatch(normalized)) return null;

        var fraction = FractionRegex().Match(normalized);
        if (fraction.Success)
        {
            if (!double.TryParse(fraction.Groups[1].Value, NumberStyles.Float,
                    CultureInfo.InvariantCulture, out var numerator)
                || !double.TryParse(fraction.Groups[2].Value, NumberStyles.Float,
                    CultureInfo.InvariantCulture, out var denominator)
                || denominator == 0.0)
            {
                return null;
            }
            var fractionValue = numerator / denominator;
            return double.IsFinite(fractionValue) ? (fractionValue, "") : null;
        }

        var match = NumberWithUnitRegex().Match(normalized);
        if (!match.Success || !NumberRegex().IsMatch(match.Groups[1].Value)) return null;
        if (!double.TryParse(match.Groups[1].Value, NumberStyles.Float,
                CultureInfo.InvariantCulture, out var value) || !double.IsFinite(value))
        {
            return null;
        }

        var unit = match.Groups[2].Value.Trim();
        if (unit.Length > 12 || unit.Any(ch =>
                char.IsDigit(ch) || ch is '.' or ',' or '，' or '。' or ';' or '；'))
        {
            return null;
        }
        return (value, unit);
    }
}
