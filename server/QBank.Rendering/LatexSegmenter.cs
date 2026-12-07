namespace QBank.Rendering;

/// <summary>
/// 与 tools/contracts/formula.mjs、Android LatexSegmenter.kt 保持一致的轻量扫描器。
/// 只识别边界，不执行或解释 TeX。
/// </summary>
public static class LatexSegmenter
{
    private const string Fence = "```";

    public static IReadOnlyList<FormulaSpan> Extract(string? text)
    {
        var source = text ?? string.Empty;
        if (source.Length == 0 || source.Length > FormulaContract.MaxTextLength) return [];
        if (!source.Contains('$') && !source.Contains("\\(", StringComparison.Ordinal) &&
            !source.Contains("\\[", StringComparison.Ordinal)) return [];

        var formulas = new List<FormulaSpan>();
        var index = 0;
        while (index < source.Length && formulas.Count < FormulaContract.MaxFormulasPerText)
        {
            var ch = source[index];
            if (source.AsSpan(index).StartsWith(Fence) || source.AsSpan(index).StartsWith("~~~"))
            {
                var afterOpening = index + 3;
                while (afterOpening < source.Length && source[afterOpening] == ch) afterOpening++;
                var fence = source[index..afterOpening];
                var close = source.IndexOf(fence, afterOpening, StringComparison.Ordinal);
                index = close < 0 ? source.Length : close + fence.Length;
                continue;
            }
            if (ch == '`')
            {
                var close = FindInlineCodeEnd(source, index + 1);
                index = close > 0 ? close + 1 : index + 1;
                continue;
            }
            if (ch == '\\' && index + 1 < source.Length)
            {
                var next = source[index + 1];
                if (next is '(' or '[')
                {
                    var display = next == '[';
                    var parsed = ParseDelimited(source, index + 2, display ? "\\]" : "\\)", display, index,
                        display, display ? FormulaContract.MaxDisplayLength : FormulaContract.MaxInlineLength);
                    if (parsed is not null)
                    {
                        formulas.Add(parsed.Formula);
                        index = parsed.End;
                        continue;
                    }
                }
                else if (next is '$' or '\\')
                {
                    index += 2;
                    continue;
                }
                index++;
                continue;
            }
            if (ch == '$')
            {
                var doubleDollar = index + 1 < source.Length && source[index + 1] == '$';
                var canStart = doubleDollar || (index + 1 < source.Length && !char.IsWhiteSpace(source[index + 1]));
                if (canStart)
                {
                    var parsed = ParseDelimited(source, index + (doubleDollar ? 2 : 1),
                        doubleDollar ? "$$" : "$", doubleDollar, index, doubleDollar,
                        doubleDollar ? FormulaContract.MaxDisplayLength : FormulaContract.MaxInlineLength);
                    if (parsed is not null)
                    {
                        formulas.Add(parsed.Formula);
                        index = parsed.End;
                        continue;
                    }
                }
                index += doubleDollar && index + 1 < source.Length ? 2 : 1;
                continue;
            }
            index++;
        }
        return formulas;
    }

    private static ParsedFormula? ParseDelimited(string text, int contentStart, string closer, bool display,
        int rawStart, bool allowNewline, int maxScan)
    {
        var cursor = contentStart;
        var limit = Math.Min(text.Length, contentStart + maxScan);
        while (cursor < limit)
        {
            if (text.AsSpan(cursor).StartsWith(closer, StringComparison.Ordinal))
            {
                var tex = text[contentStart..cursor];
                if (string.IsNullOrWhiteSpace(tex)) return null;
                var end = cursor + closer.Length;
                if (closer == "$")
                {
                    if (char.IsWhiteSpace(tex[^1])) return null;
                    if (end < text.Length && (text[end] == '$' || char.IsAsciiDigit(text[end]))) return null;
                }
                return new ParsedFormula(new FormulaSpan(tex, display, text[rawStart..end], rawStart), end);
            }
            var ch = text[cursor];
            if (!allowNewline && ch is '\n' or '\r') return null;
            if (ch == '\\' && cursor + 1 < text.Length)
            {
                if (!allowNewline && text[cursor + 1] is '\n' or '\r') return null;
                cursor += 2;
                continue;
            }
            if (ch == '`' && text.AsSpan(cursor).StartsWith(Fence)) return null;
            cursor++;
        }
        return null;
    }

    private static int FindInlineCodeEnd(string text, int start)
    {
        for (var i = start; i < text.Length; i++)
        {
            if (text[i] == '`') return i;
            if (text[i] is '\n' or '\r') return -1;
        }
        return -1;
    }

    private sealed record ParsedFormula(FormulaSpan Formula, int End);
}
