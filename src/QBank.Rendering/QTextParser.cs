using System.Text;
using System.Text.RegularExpressions;

namespace QBank.Rendering;

/// <summary>qtext-v1 的服务端解析层，与 tools/contracts/qtext.mjs、Android QTextParser 对齐。</summary>
public static partial class QTextParser
{
    public enum Profile { Block, Inline, Reference }
    public enum Align { Left, Center, Right }

    public sealed record ImageNode(string Src, string Alt, bool Full);
    public sealed record TableNode(IReadOnlyList<Align> Align, IReadOnlyList<IReadOnlyList<string>> Rows);

    public abstract record Block
    {
        public sealed record Paragraph(string Raw) : Block;
        public sealed record Heading(int Level, string Raw) : Block;
        public sealed record ListBlock(bool Ordered, int Start, IReadOnlyList<string> Items) : Block;
        public sealed record Quote(string Raw) : Block;
        public sealed record Table(TableNode Value) : Block;
        public sealed record Image(ImageNode Value) : Block;
        public sealed record Code(string Language, string Value) : Block;
        public sealed record Divider : Block;
    }

    public sealed record Document(IReadOnlyList<Block> Blocks, IReadOnlyList<string> Diagnostics);

    private static readonly Regex HeadingRegex = HeadingGenerated();
    private static readonly Regex ListRegex = ListGenerated();
    private static readonly Regex QuoteRegex = QuoteGenerated();
    private static readonly Regex DividerRegex = DividerGenerated();
    private static readonly Regex ImageRegex = ImageGenerated();
    private static readonly Regex BracketImageRegex = BracketImageGenerated();
    private static readonly Regex ImageExtensionRegex = ImageExtensionGenerated();
    private static readonly Regex SizeSuffixRegex = SizeSuffixGenerated();

    public static string Normalize(string input) => input.Replace("\r\n", "\n").Replace('\r', '\n');

    public static Document Parse(string? input, Profile profile = Profile.Block)
    {
        var source = Normalize(input ?? string.Empty).Trim();
        if (source.Length == 0) return new Document([], []);
        var diagnostics = new List<string>();
        if (source.Length > TextLimit) diagnostics.Add("FORMULA_LIMIT");
        if (profile == Profile.Inline)
        {
            InspectInlineDiagnostics(source, diagnostics);
            return new Document([new Block.Paragraph(source)], diagnostics.Distinct().ToList());
        }

        var lines = source.Split('\n');
        var blocks = new List<Block>();
        var paragraph = new List<string>();
        var index = 0;

        void Flush()
        {
            var raw = string.Join('\n', paragraph).Trim();
            if (raw.Length > 0) blocks.Add(new Block.Paragraph(raw));
            paragraph.Clear();
        }

        while (index < lines.Length)
        {
            var raw = lines[index];
            var line = raw.Trim();
            if (line.Length == 0)
            {
                Flush();
                index++;
                continue;
            }

            var displayStart = DisplayStartRegex().Match(raw);
            if (displayStart.Success)
            {
                var closing = displayStart.Groups[1].Value == "$$" ? "$$" : "\\]";
                if (!raw[(displayStart.Index + displayStart.Length)..].Contains(closing, StringComparison.Ordinal))
                {
                    Flush();
                    var formulaLines = new List<string> { raw };
                    index++;
                    while (index < lines.Length)
                    {
                        formulaLines.Add(lines[index]);
                        var closed = lines[index].Contains(closing, StringComparison.Ordinal);
                        index++;
                        if (closed) break;
                    }
                    blocks.Add(new Block.Paragraph(string.Join('\n', formulaLines).Trim()));
                    continue;
                }
            }

            var fence = FenceRegex().Match(raw);
            if (fence.Success)
            {
                Flush();
                var marker = fence.Groups[1].Value[0];
                var length = fence.Groups[1].Value.Length;
                var code = new List<string>();
                index++;
                while (index < lines.Length)
                {
                    if (Regex.IsMatch(lines[index],
                            $"^\\s*{Regex.Escape(marker.ToString())}{{{length},}}\\s*$"))
                    {
                        index++;
                        break;
                    }
                    code.Add(lines[index]);
                    index++;
                }
                blocks.Add(new Block.Code(fence.Groups[2].Value, string.Join('\n', code)));
                continue;
            }

            if (line.Contains('|') && index + 1 < lines.Length && IsTableDelimiter(lines[index + 1]))
            {
                Flush();
                var header = SplitTableRow(line);
                var align = SplitTableRow(lines[index + 1]).Select(TableAlign).ToList();
                var rows = new List<IReadOnlyList<string>> { header };
                index += 2;
                while (index < lines.Length && lines[index].Trim().Length > 0 && lines[index].Contains('|'))
                {
                    rows.Add(SplitTableRow(lines[index]));
                    index++;
                }
                var columns = Math.Max(align.Count, rows.Max(r => r.Count));
                var paddedAlign = Enumerable.Range(0, columns)
                    .Select(i => i < align.Count ? align[i] ?? Align.Left : Align.Left).ToList();
                var paddedRows = rows.Select(row =>
                {
                    if (row.Count != columns) diagnostics.Add("TABLE_CELL_COUNT");
                    return (IReadOnlyList<string>)Enumerable.Range(0, columns)
                        .Select(i => i < row.Count ? row[i] : "").ToList();
                }).ToList();
                blocks.Add(new Block.Table(new TableNode(paddedAlign, paddedRows)));
                continue;
            }

            if (DividerRegex.IsMatch(line))
            {
                Flush();
                blocks.Add(new Block.Divider());
                index++;
                continue;
            }

            var quote = QuoteRegex.Match(line);
            if (quote.Success)
            {
                Flush();
                var quoted = new List<string>();
                while (index < lines.Length)
                {
                    var match = QuoteRegex.Match(lines[index].Trim());
                    if (!match.Success) break;
                    quoted.Add(match.Groups[1].Value.Trim());
                    index++;
                }
                blocks.Add(new Block.Quote(string.Join('\n', quoted)));
                continue;
            }

            var heading = HeadingRegex.Match(line);
            if (heading.Success)
            {
                Flush();
                blocks.Add(new Block.Heading(heading.Groups[1].Value.Length, heading.Groups[2].Value.Trim()));
                index++;
                continue;
            }

            var item = ListRegex.Match(line);
            if (item.Success)
            {
                Flush();
                var ordered = item.Groups[2].Success;
                var start = ordered && int.TryParse(item.Groups[2].Value, out var n) ? n : 1;
                var items = new List<string>();
                while (index < lines.Length)
                {
                    var next = ListRegex.Match(lines[index].Trim());
                    if (!next.Success || next.Groups[2].Success != ordered) break;
                    items.Add(next.Groups[3].Value.Trim());
                    index++;
                }
                blocks.Add(new Block.ListBlock(ordered, start, items));
                continue;
            }

            var image = ParseImageLine(line);
            if (image is not null)
            {
                Flush();
                blocks.Add(new Block.Image(image));
                index++;
                continue;
            }

            paragraph.Add(raw);
            index++;
        }
        Flush();
        foreach (var block in blocks)
        {
            switch (block)
            {
                case Block.Paragraph p: InspectInlineDiagnostics(p.Raw, diagnostics); break;
                case Block.Heading h: InspectInlineDiagnostics(h.Raw, diagnostics); break;
                case Block.Quote q: InspectInlineDiagnostics(q.Raw, diagnostics); break;
                case Block.ListBlock list:
                    foreach (var item in list.Items) InspectInlineDiagnostics(item, diagnostics);
                    break;
                case Block.Table table:
                    foreach (var row in table.Value.Rows)
                        foreach (var cell in row) InspectInlineDiagnostics(cell, diagnostics);
                    break;
                case Block.Image image when image.Value.Src.StartsWith("http", StringComparison.OrdinalIgnoreCase):
                    diagnostics.Add("REMOTE_IMAGE");
                    break;
                case Block.Image:
                    break;
            }
        }
        return new Document(blocks, diagnostics.Distinct().ToList());
    }

    private static void InspectInlineDiagnostics(string raw, List<string> diagnostics)
    {
        var formulaRanges = LatexSegmenter.Extract(raw)
            .Select(f => new Range(f.Start, f.Start + f.Raw.Length)).ToList();
        var formulaIndex = 0;
        var codeFence = 0;
        for (var i = 0; i < raw.Length; i++)
        {
            if (formulaIndex < formulaRanges.Count && i == formulaRanges[formulaIndex].Start.Value)
            {
                i = formulaRanges[formulaIndex].End.Value - 1;
                formulaIndex++;
                continue;
            }
            if (raw[i] == '\\' && i + 1 < raw.Length && raw[i + 1] == '$')
            {
                i++;
                continue;
            }
            if (raw[i] == '`')
            {
                var fence = 1;
                while (i + fence < raw.Length && raw[i + fence] == '`') fence++;
                codeFence = codeFence == 0 ? fence : codeFence == fence ? 0 : codeFence;
                i += fence - 1;
                continue;
            }
            if (codeFence != 0) continue;
            if (raw[i] == '$' || (raw[i] == '\\' && i + 1 < raw.Length &&
                                  (raw[i + 1] == '(' || raw[i + 1] == '[')))
                diagnostics.Add("UNCLOSED_FORMULA");
            if (raw[i] == '<' && Regex.IsMatch(raw[i..], "^</?[A-Za-z][^>]*>"))
                diagnostics.Add("UNSUPPORTED_SYNTAX");
            if (raw[i] == '[' && (i == 0 || raw[i - 1] != '!') &&
                (i + 1 >= raw.Length || raw[i + 1] != '[') &&
                LinkRegex().IsMatch(raw[i..]))
                diagnostics.Add("UNSUPPORTED_SYNTAX");
            if (raw[i] == '!' && i + 1 < raw.Length && raw[i + 1] == '[' &&
                RemoteImageRegex().IsMatch(raw[i..]))
                diagnostics.Add("REMOTE_IMAGE");
        }
    }

    public static ImageNode? ParseImageLine(string line)
    {
        var value = line.Trim();
        var full = false;
        var suffix = SizeSuffixRegex.Match(value);
        if (suffix.Success)
        {
            full = suffix.Groups[1].Value.Contains("full", StringComparison.OrdinalIgnoreCase) ||
                   suffix.Groups[1].Value.Contains("fill", StringComparison.OrdinalIgnoreCase) ||
                   suffix.Groups[1].Value.Contains('满') || suffix.Groups[1].Value.Contains('铺');
            value = value[..suffix.Index].Trim();
        }
        var match = ImageRegex.Match(value);
        if (match.Success && match.Index == 0 && match.Length == value.Length)
            return new ImageNode(match.Groups[2].Value.Trim(), match.Groups[1].Value.Trim(), full);
        var bracket = BracketImageRegex.Match(value);
        if (bracket.Success) return new ImageNode(bracket.Groups[1].Value.Trim(), "", full);
        var bare = value.Replace("[图片]", "").Trim();
        var looksLikePath = bare.Contains("://", StringComparison.Ordinal) || bare.StartsWith('/') ||
                            DrivePathRegex().IsMatch(bare) || bare.StartsWith("data:", StringComparison.OrdinalIgnoreCase);
        if (looksLikePath && (ImageExtensionRegex.IsMatch(bare) ||
                              bare.StartsWith("data:image/", StringComparison.OrdinalIgnoreCase) ||
                              bare.Contains("/v1/files/", StringComparison.OrdinalIgnoreCase)))
            return new ImageNode(bare, "", full);
        return null;
    }

    public static bool IsTableDelimiter(string line)
    {
        var cells = SplitTableRow(line);
        return cells.Count > 0 && cells.All(c => TableAlign(c) is not null);
    }

    private static Align? TableAlign(string cell)
    {
        var compact = Regex.Replace(cell, @"\s", "");
        if (!Regex.IsMatch(compact, "^:?-+:?$")) return null;
        var left = compact.StartsWith(':');
        var right = compact.EndsWith(':');
        if (left && right) return Align.Center;
        return right ? Align.Right : Align.Left;
    }

    public static List<string> SplitTableRow(string line)
    {
        var protectedFormula = new bool[line.Length];
        foreach (var formula in LatexSegmenter.Extract(line))
        {
            for (var i = formula.Start; i < Math.Min(line.Length, formula.Start + formula.Raw.Length); i++)
                protectedFormula[i] = true;
        }
        var pipes = new List<int>();
        for (var i = 0; i < line.Length; i++)
        {
            if (protectedFormula[i]) continue;
            if (line[i] == '\\') { i++; continue; }
            if (line[i] == '`')
            {
                var fence = 1;
                while (i + fence < line.Length && line[i + fence] == '`') fence++;
                var close = line.IndexOf(new string('`', fence), i + fence, StringComparison.Ordinal);
                if (close >= 0) { i = close + fence - 1; continue; }
            }
            if (line[i] == '|') pipes.Add(i);
        }
        if (pipes.Count == 0) return [line.Trim()];
        var bounds = new List<int> { -1 };
        bounds.AddRange(pipes);
        bounds.Add(line.Length);
        var cells = new List<string>();
        for (var i = 0; i < bounds.Count - 1; i++)
            cells.Add(line[(bounds[i] + 1)..bounds[i + 1]].Trim().Replace("\\|", "|"));
        if (line[..pipes[0]].Trim().Length == 0 && cells.Count > 0) cells.RemoveAt(0);
        if (line[(pipes[^1] + 1)..].Trim().Length == 0 && cells.Count > 0) cells.RemoveAt(cells.Count - 1);
        return cells;
    }

    [GeneratedRegex(@"^(#{1,6})\s+(.+)$")] private static partial Regex HeadingGenerated();
    [GeneratedRegex(@"^\s*([-*+]|(\d+)[.)])\s+(.+)$")] private static partial Regex ListGenerated();
    [GeneratedRegex(@"^>\s?(.*)$")] private static partial Regex QuoteGenerated();
    [GeneratedRegex(@"^(?:-{3,}|\*{3,}|_{3,})$")] private static partial Regex DividerGenerated();
    [GeneratedRegex(@"^!\[([^\]]*)]\(\s*([^)\n]+?)\s*\)")] private static partial Regex ImageGenerated();
    [GeneratedRegex(@"^\[\s*(?:图片|图片地址|图)\s*]\(\s*([^)\n]+?)\s*\)$")] private static partial Regex BracketImageGenerated();
    [GeneratedRegex(@".*\.(png|jpe?g|webp|gif|bmp)(\?.*)?$", RegexOptions.IgnoreCase)] private static partial Regex ImageExtensionGenerated();
    [GeneratedRegex(@"\{\s*(?:(?:size|尺寸|fit|适配)\s*[:=]\s*)?(full|fill|natural|original|满宽|铺满|原尺寸|原图)\s*}\s*$", RegexOptions.IgnoreCase)] private static partial Regex SizeSuffixGenerated();
    [GeneratedRegex(@"^[A-Za-z]:[\\/]")] private static partial Regex DrivePathRegex();
    [GeneratedRegex(@"^\s*(`{3,}|~{3,})\s*([^\s`~]*)\s*$")] private static partial Regex FenceRegex();
    [GeneratedRegex(@"^\s*(\$\$|\\\[)")] private static partial Regex DisplayStartRegex();
    [GeneratedRegex(@"^\[[^]]*]\([^)\n]+\)")] private static partial Regex LinkRegex();
    [GeneratedRegex(@"^!\[[^]]*]\(\s*https?://", RegexOptions.IgnoreCase)] private static partial Regex RemoteImageRegex();
    private const int TextLimit = 32768;
}
