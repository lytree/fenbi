using System.Text.Json.Nodes;
using System.Text.RegularExpressions;
using Markdig;
using Markdig.Syntax;
using Markdig.Syntax.Inlines;
using Markdig.Extensions.Tables;

namespace QBank.Rendering;

/// <summary>把 Markdown 转成纯数据节点；Typst 模板只消费 JSON，不拼接用户代码。</summary>
public static partial class PaperMarkdownConverter
{
    private static readonly MarkdownPipeline Pipeline = new MarkdownPipelineBuilder()
        .UsePipeTables()
        .UseTaskLists()
        .DisableHtml()
        .Build();

    public static JsonArray Convert(string? markdown, IReadOnlyDictionary<string, string> formulaPaths,
        IReadOnlyDictionary<string, string> imagePaths)
    {
        var result = new JsonArray();
        if (string.IsNullOrWhiteSpace(markdown)) return result;
        var protectedText = ProtectFormulas(markdown, out var formulas);
        var document = Markdown.Parse(protectedText, Pipeline);
        foreach (var block in document)
        {
            switch (block)
            {
                case ParagraphBlock paragraph:
                    result.Add(Paragraph(paragraph.Inline, formulaPaths, imagePaths, formulas));
                    break;
                case HeadingBlock heading:
                    result.Add(new JsonObject
                    {
                        ["type"] = "heading", ["level"] = Math.Clamp(heading.Level, 1, 6),
                        ["children"] = Inlines(heading.Inline, formulaPaths, imagePaths),
                    });
                    break;
                case ListBlock list:
                    result.Add(new JsonObject
                    {
                        ["type"] = "list", ["ordered"] = list.IsOrdered,
                        ["items"] = ListItems(list, formulaPaths, imagePaths),
                    });
                    break;
                case QuoteBlock quote:
                    var quoteChildren = new JsonArray();
                    foreach (var child in quote)
                        if (child is ParagraphBlock p) quoteChildren.Add(Paragraph(p.Inline, formulaPaths, imagePaths));
                    result.Add(new JsonObject { ["type"] = "quote", ["children"] = quoteChildren });
                    break;
                case Table table:
                    result.Add(Table(table, formulaPaths, imagePaths));
                    break;
                case FencedCodeBlock code:
                    result.Add(new JsonObject { ["type"] = "code", ["text"] = NormalizeCode(code) });
                    break;
                case ThematicBreakBlock:
                    result.Add(new JsonObject { ["type"] = "divider" });
                    break;
                default:
                    var text = block.ToString();
                    if (!string.IsNullOrWhiteSpace(text))
                        result.Add(new JsonObject { ["type"] = "text", ["text"] = text.Trim() });
                    break;
            }
        }
        return result;
    }

    private static JsonObject Paragraph(ContainerInline? inline, IReadOnlyDictionary<string, string> formulas,
        IReadOnlyDictionary<string, string> images, IReadOnlyDictionary<string, FormulaSpan>? protectedFormulas = null) => new()
    {
        ["type"] = "paragraph", ["children"] = Inlines(inline, formulas, images, protectedFormulas),
    };

    private static JsonArray Inlines(ContainerInline? container, IReadOnlyDictionary<string, string> formulaPaths,
        IReadOnlyDictionary<string, string> imagePaths, IReadOnlyDictionary<string, FormulaSpan>? protectedFormulas = null)
    {
        var result = new JsonArray();
        if (container is null) return result;
        foreach (var inline in container)
        {
            switch (inline)
            {
                case LiteralInline literal:
                    AddText(result, literal.Content.ToString(), protectedFormulas);
                    break;
                case LineBreakInline:
                    result.Add(new JsonObject { ["type"] = "break" });
                    break;
                case EmphasisInline emphasis:
                    result.Add(new JsonObject
                    {
                        ["type"] = emphasis.DelimiterCount >= 2 ? "strong" : "emphasis",
                        ["children"] = Inlines(emphasis, formulaPaths, imagePaths),
                    });
                    break;
                case CodeInline code:
                    result.Add(new JsonObject { ["type"] = "code", ["text"] = code.Content });
                    break;
                case LinkInline link when link.IsImage:
                    var url = link.Url ?? "";
                    if (imagePaths.TryGetValue(url, out var local))
                        result.Add(new JsonObject { ["type"] = "image", ["path"] = local, ["alt"] = FirstText(link) });
                    else
                        result.Add(new JsonObject { ["type"] = "missing-image", ["text"] = FirstText(link) });
                    break;
                case LinkInline link:
                    result.Add(new JsonObject { ["type"] = "link", ["children"] = Inlines(link, formulaPaths, imagePaths) });
                    break;
                case HtmlInline html:
                    result.Add(new JsonObject { ["type"] = "text", ["text"] = html.Tag });
                    break;
                default:
                    if (inline is ContainerInline nested)
                        foreach (var node in Inlines(nested, formulaPaths, imagePaths)) result.Add(node?.DeepClone());
                    break;
            }
        }
        return result;
    }

    private static void AddText(JsonArray nodes, string text,
        IReadOnlyDictionary<string, FormulaSpan>? protectedFormulas = null)
    {
        if (text.Length == 0) return;
        if (protectedFormulas is not null)
        {
            var protectedPosition = 0;
            foreach (Match match in ProtectedTokenRegex().Matches(text))
            {
                if (match.Index > protectedPosition) nodes.Add(Text(text[protectedPosition..match.Index]));
                if (protectedFormulas.TryGetValue(match.Value, out var formula))
                {
                    var tex = FormulaContract.NormalizeTex(formula.Tex);
                    nodes.Add(new JsonObject
                    {
                        ["type"] = "formula", ["key"] = FormulaContract.Key(tex, formula.Display),
                        ["display"] = formula.Display, ["tex"] = tex,
                    });
                }
                protectedPosition = match.Index + match.Length;
            }
            if (protectedPosition < text.Length) nodes.Add(Text(text[protectedPosition..]));
            return;
        }
        var position = 0;
        foreach (Match match in FormulaTokenRegex().Matches(text))
        {
            if (match.Index > position) nodes.Add(Text(text[position..match.Index]));
            var display = match.Groups[1].Success || match.Groups[3].Success;
            var tex = display
                ? (match.Groups[1].Success ? match.Groups[1].Value : match.Groups[3].Value)
                : (match.Groups[2].Success ? match.Groups[2].Value : match.Groups[4].Value);
            tex = FormulaContract.NormalizeTex(tex);
            var key = FormulaContract.Key(tex, display);
            nodes.Add(new JsonObject { ["type"] = "formula", ["key"] = key, ["display"] = display, ["tex"] = tex });
            position = match.Index + match.Length;
        }
        if (position < text.Length) nodes.Add(Text(text[position..]));
    }

    private static JsonObject Text(string text) => new() { ["type"] = "text", ["text"] = text };

    private static JsonArray ListItems(ListBlock list, IReadOnlyDictionary<string, string> formulas,
        IReadOnlyDictionary<string, string> images)
    {
        var items = new JsonArray();
        foreach (var item in list.OfType<ListItemBlock>())
        {
            var children = new JsonArray();
            foreach (var block in item)
                if (block is ParagraphBlock p) children.Add(Paragraph(p.Inline, formulas, images));
                else if (block is ListBlock nested) children.Add(new JsonObject
                {
                    ["type"] = "list", ["ordered"] = nested.IsOrdered, ["items"] = ListItems(nested, formulas, images),
                });
            items.Add(children);
        }
        return items;
    }

    private static JsonObject Table(Table table, IReadOnlyDictionary<string, string> formulas,
        IReadOnlyDictionary<string, string> images)
    {
        var rows = new JsonArray();
        foreach (var row in table)
        {
            if (row is not TableRow tableRow) continue;
            var cells = new JsonArray();
            foreach (var cell in tableRow.OfType<TableCell>())
            {
                var content = new JsonArray();
                foreach (var block in cell)
                    if (block is ParagraphBlock p) content.Add(Paragraph(p.Inline, formulas, images));
                cells.Add(content);
            }
            rows.Add(cells);
        }
        return new JsonObject { ["type"] = "table", ["rows"] = rows };
    }

    private static string NormalizeCode(FencedCodeBlock code)
    {
        var lines = code.Lines.Lines;
        if (lines is null) return "";
        return string.Join('\n', lines.Select(line => line.Slice.ToString()).ToArray()).TrimEnd();
    }

    private static string FirstText(ContainerInline container) =>
        string.Concat(container.Descendants().OfType<LiteralInline>().Select(x => x.Content.ToString()));

    private static string ProtectFormulas(string markdown, out Dictionary<string, FormulaSpan> formulas)
    {
        formulas = new Dictionary<string, FormulaSpan>(StringComparer.Ordinal);
        var spans = LatexSegmenter.Extract(markdown);
        if (spans.Count == 0) return markdown;
        var builder = new System.Text.StringBuilder(markdown.Length);
        var position = 0;
        var index = 0;
        foreach (var span in spans)
        {
            if (span.Start < position || span.Start + span.Raw.Length > markdown.Length) continue;
            builder.Append(markdown, position, span.Start - position);
            // 纯字母数字占位符不会被 Markdown 定界符拆成多个节点。
            var id = $"qbfplaceholder{index++}end";
            formulas[id] = span;
            builder.Append(id);
            position = span.Start + span.Raw.Length;
        }
        builder.Append(markdown, position, markdown.Length - position);
        return builder.ToString();
    }

    [GeneratedRegex(@"qbfplaceholder\d+end", RegexOptions.CultureInvariant)]
    private static partial Regex ProtectedTokenRegex();

    [GeneratedRegex(@"\$\$(.+?)\$\$|(?<!\\)\$([^$\r\n]+?)(?<!\\)\$|\\\[(.+?)\\\]|\\\((.+?)\\\)",
        RegexOptions.Singleline | RegexOptions.CultureInvariant)]
    private static partial Regex FormulaTokenRegex();
}
