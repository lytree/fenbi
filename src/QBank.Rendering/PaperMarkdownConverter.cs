using System.Text.Json.Nodes;

namespace QBank.Rendering;

/// <summary>把 qtext-v1 原始文本转成纯数据节点；Typst 模板只消费 JSON，不拼接用户代码。</summary>
public static class PaperMarkdownConverter
{
    public static JsonArray Convert(string? markdown, IReadOnlyDictionary<string, string> formulaPaths,
        IReadOnlyDictionary<string, string> imagePaths, QTextParser.Profile profile = QTextParser.Profile.Block)
    {
        var result = new JsonArray();
        var document = QTextParser.Parse(markdown, profile);
        foreach (var block in document.Blocks)
        {
            switch (block)
            {
                case QTextParser.Block.Paragraph p:
                    result.Add(Paragraph(p.Raw, formulaPaths, imagePaths));
                    break;
                case QTextParser.Block.Heading h:
                    result.Add(new JsonObject
                    {
                        ["type"] = "heading", ["level"] = Math.Clamp(h.Level, 1, 6),
                        ["children"] = Inlines(h.Raw, formulaPaths, imagePaths),
                    });
                    break;
                case QTextParser.Block.ListBlock list:
                    var items = new JsonArray();
                    foreach (var item in list.Items)
                    {
                        items.Add(new JsonArray(Paragraph(item, formulaPaths, imagePaths)));
                    }
                    result.Add(new JsonObject
                    {
                        ["type"] = "list", ["ordered"] = list.Ordered, ["start"] = list.Start,
                        ["items"] = items,
                    });
                    break;
                case QTextParser.Block.Quote quote:
                    result.Add(new JsonObject
                    {
                        ["type"] = "quote",
                        ["children"] = new JsonArray(Paragraph(quote.Raw, formulaPaths, imagePaths)),
                    });
                    break;
                case QTextParser.Block.Table table:
                    result.Add(Table(table.Value, formulaPaths, imagePaths));
                    break;
                case QTextParser.Block.Code code:
                    result.Add(new JsonObject { ["type"] = "code", ["text"] = code.Value });
                    break;
                case QTextParser.Block.Image image:
                    result.Add(Image(image.Value, imagePaths));
                    break;
                case QTextParser.Block.Divider:
                    result.Add(new JsonObject { ["type"] = "divider" });
                    break;
            }
        }
        return result;
    }

    private static JsonObject Paragraph(string raw, IReadOnlyDictionary<string, string> formulaPaths,
        IReadOnlyDictionary<string, string> imagePaths) => new()
    {
        ["type"] = "paragraph", ["children"] = Inlines(raw, formulaPaths, imagePaths),
    };

    private static JsonArray Inlines(string raw, IReadOnlyDictionary<string, string> formulaPaths,
        IReadOnlyDictionary<string, string> imagePaths)
    {
        var result = new JsonArray();
        var formulas = LatexSegmenter.Extract(raw);
        var formulaIndex = 0;
        var position = 0;
        var strong = false;
        var strike = false;

        void AppendText(string text)
        {
            if (text.Length == 0) return;
            var node = new JsonObject { ["type"] = "text", ["text"] = text };
            if (strong || strike)
            {
                var children = new JsonArray(node);
                result.Add(new JsonObject
                {
                    ["type"] = strong ? "strong" : "strike",
                    ["children"] = children,
                });
            }
            else result.Add(node);
        }

        while (position < raw.Length)
        {
            var formula = formulaIndex < formulas.Count ? formulas[formulaIndex] : null;
            if (formula is not null && formula.Start == position)
            {
                var tex = FormulaContract.NormalizeTex(formula.Tex);
                var key = FormulaContract.Key(tex, formula.Display);
                result.Add(new JsonObject
                {
                    ["type"] = "formula", ["key"] = key,
                    ["path"] = formulaPaths.TryGetValue(key, out var path) ? path : null,
                    ["display"] = formula.Display, ["tex"] = tex,
                });
                position += formula.Raw.Length;
                formulaIndex++;
                continue;
            }
            if (formula is not null && formula.Start < position)
            {
                formulaIndex++;
                continue;
            }

            if (raw[position] == '\n')
            {
                result.Add(new JsonObject { ["type"] = "break" });
                position++;
                continue;
            }
            if (raw[position] == '\\' && position + 1 < raw.Length &&
                (raw[position + 1] == '(' || raw[position + 1] == '['))
            {
                AppendText("\\");
                position++;
                continue;
            }
            if (raw[position] == '\\' && position + 1 < raw.Length &&
                "\\`*_{}[]()#+-.!|$~>".Contains(raw[position + 1]))
            {
                AppendText(raw[position + 1].ToString());
                position += 2;
                continue;
            }
            if (raw[position] == '`')
            {
                var fence = 1;
                while (position + fence < raw.Length && raw[position + fence] == '`') fence++;
                var marker = new string('`', fence);
                var close = raw.IndexOf(marker, position + fence, StringComparison.Ordinal);
                if (close >= 0 && !raw[(position + fence)..close].Contains('\n'))
                {
                    result.Add(new JsonObject
                    {
                        ["type"] = "code", ["text"] = raw[(position + fence)..close],
                    });
                    position = close + fence;
                    continue;
                }
            }
            if (raw[position] == '!' && position + 1 < raw.Length && raw[position + 1] == '[')
            {
                var closeAlt = raw.IndexOf(']', position + 2);
                if (closeAlt > position + 1 && closeAlt + 1 < raw.Length && raw[closeAlt + 1] == '(')
                {
                    var close = raw.IndexOf(')', closeAlt + 2);
                    if (close > closeAlt + 2)
                    {
                        var src = raw[(closeAlt + 2)..close].Trim();
                        result.Add(Image(new QTextParser.ImageNode(
                            src, raw[(position + 2)..closeAlt].Trim(), false), imagePaths));
                        position = close + 1;
                        continue;
                    }
                }
            }
            if (raw.AsSpan(position).StartsWith("**", StringComparison.Ordinal) ||
                raw.AsSpan(position).StartsWith("~~", StringComparison.Ordinal))
            {
                var marker = raw.Substring(position, 2);
                var close = raw.IndexOf(marker, position + 2, StringComparison.Ordinal);
                if (close > position + 2)
                {
                    var inner = raw[(position + 2)..close];
                    var childNodes = Inlines(inner, formulaPaths, imagePaths);
                    result.Add(new JsonObject
                    {
                        ["type"] = marker == "**" ? "strong" : "strike",
                        ["children"] = childNodes,
                    });
                    position = close + 2;
                    continue;
                }
            }

            var next = formula is not null && formula.Start > position ? formula.Start : raw.Length;
            var special = raw.AsSpan(position, Math.Max(1, next - position)).IndexOfAny(['\n', '\\', '`', '!', '*', '~']);
            if (special > 0) next = position + special;
            else if (special == 0) next = position + 1;
            AppendText(raw[position..next]);
            position = next;
        }
        return MergeTextNodes(result);
    }

    private static JsonArray MergeTextNodes(JsonArray nodes)
    {
        var merged = new JsonArray();
        foreach (var node in nodes)
        {
            if (node is JsonObject current && current["type"]?.GetValue<string>() == "text" &&
                merged.Count > 0 && merged[^1] is JsonObject previous &&
                previous["type"]?.GetValue<string>() == "text")
            {
                previous["text"] = previous["text"]?.GetValue<string>() + current["text"]?.GetValue<string>();
            }
            else merged.Add(node?.DeepClone());
        }
        return merged;
    }

    private static JsonObject Image(QTextParser.ImageNode image, IReadOnlyDictionary<string, string> imagePaths)
    {
        if (imagePaths.TryGetValue(image.Src, out var local))
        {
            return new JsonObject
            {
                ["type"] = "image", ["path"] = local, ["alt"] = image.Alt,
                ["full"] = image.Full,
            };
        }
        return new JsonObject { ["type"] = "missing-image", ["text"] = image.Alt };
    }

    private static JsonObject Table(QTextParser.TableNode table,
        IReadOnlyDictionary<string, string> formulaPaths, IReadOnlyDictionary<string, string> imagePaths)
    {
        var rows = new JsonArray();
        foreach (var row in table.Rows)
        {
            var cells = new JsonArray();
            foreach (var raw in row)
            {
                cells.Add(new JsonArray(Paragraph(raw, formulaPaths, imagePaths)));
            }
            rows.Add(cells);
        }
        return new JsonObject
        {
            ["type"] = "table",
            ["rows"] = rows,
            ["align"] = new JsonArray(table.Align.Select(a => JsonValue.Create(a.ToString().ToLowerInvariant())).ToArray()),
        };
    }
}
