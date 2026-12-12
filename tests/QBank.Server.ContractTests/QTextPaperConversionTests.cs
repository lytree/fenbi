using System.Text.Json;
using System.Text.Json.Nodes;
using QBank.Rendering;
using Xunit;

namespace QBank.Server.ContractTests;

public class QTextPaperConversionTests
{
    [Fact]
    public void OptionNumberRemainsLiteralInPrint()
    {
        var paths = new Dictionary<string, string>();
        var option = PaperMarkdownConverter.Convert("1. 甲", paths, paths, QTextParser.Profile.Inline);
        Assert.Equal("paragraph", option[0]!["type"]!.GetValue<string>());
        Assert.Equal("1. 甲", option[0]!["children"]![0]!["text"]!.GetValue<string>());
        Assert.Equal("list", PaperMarkdownConverter.Convert("1. 甲", paths, paths)[0]!["type"]!.GetValue<string>());
    }

    [Fact]
    public void SharedVectorsMatchServerStructure()
    {
        var root = FindWorkspaceRoot();
        using var document = JsonDocument.Parse(File.ReadAllText(
            Path.Combine(root, "tools", "contracts", "qtext-vectors.json")));
        foreach (var vector in document.RootElement.EnumerateArray())
        {
            var name = vector.GetProperty("name").GetString();
            var profile = vector.TryGetProperty("profile", out var p) && p.GetString() == "inline"
                ? QTextParser.Profile.Inline : QTextParser.Profile.Block;
            var parsed = QTextParser.Parse(vector.GetProperty("input").GetString(), profile);
            var expected = vector.GetProperty("expected");
            Assert.Equal(expected.GetProperty("types").EnumerateArray().Select(x => x.GetString()),
                parsed.Blocks.Select(BlockType));
            if (expected.TryGetProperty("diagnosticCodes", out var codes))
                Assert.Equal(codes.EnumerateArray().Select(x => x.GetString()), parsed.Diagnostics);
            if (expected.TryGetProperty("listStarts", out var starts))
                Assert.Equal(starts.EnumerateArray().Select(x => x.GetInt32()),
                    parsed.Blocks.OfType<QTextParser.Block.ListBlock>().Select(x => x.Start));
            if (expected.TryGetProperty("codeValues", out var codeValues))
                Assert.Equal(codeValues.EnumerateArray().Select(x => x.GetString()),
                    parsed.Blocks.OfType<QTextParser.Block.Code>().Select(x => x.Value));
            if (expected.TryGetProperty("imageSrcs", out var srcs))
                Assert.Equal(srcs.EnumerateArray().Select(x => x.GetString()),
                    parsed.Blocks.OfType<QTextParser.Block.Image>().Select(x => x.Value.Src));
            if (expected.TryGetProperty("table", out var tableExpectation))
            {
                var table = parsed.Blocks.OfType<QTextParser.Block.Table>().Single().Value;
                Assert.Equal(tableExpectation.GetProperty("rows").GetInt32(), table.Rows.Count);
                Assert.All(table.Rows, row => Assert.Equal(tableExpectation.GetProperty("columns").GetInt32(), row.Count));
                if (tableExpectation.TryGetProperty("align", out var align))
                    Assert.Equal(align.EnumerateArray().Select(x => x.GetString()),
                        table.Align.Select(x => x.ToString().ToLowerInvariant()));
                if (tableExpectation.TryGetProperty("lastRowText", out var last))
                    Assert.Equal(last.EnumerateArray().Select(x => x.GetString()), table.Rows.Last());
            }
            _ = name;
        }
    }

    private static string BlockType(QTextParser.Block block) => block switch
    {
        QTextParser.Block.Paragraph => "paragraph",
        QTextParser.Block.Heading => "heading",
        QTextParser.Block.ListBlock => "list",
        QTextParser.Block.Quote => "quote",
        QTextParser.Block.Table => "table",
        QTextParser.Block.Image => "image",
        QTextParser.Block.Code => "code",
        QTextParser.Block.Divider => "divider",
        _ => "unknown",
    };

    private static string FindWorkspaceRoot()
    {
        var dir = new DirectoryInfo(AppContext.BaseDirectory);
        while (dir is not null)
        {
            if (File.Exists(Path.Combine(dir.FullName, "fenbi.slnx")) ||
                File.Exists(Path.Combine(dir.FullName, "settings.gradle.kts"))) return dir.FullName;
            dir = dir.Parent;
        }
        throw new DirectoryNotFoundException("workspace root");
    }

    [Fact]
    public void FormulaPipeDoesNotSplitTableAndAlignmentIsPreserved()
    {
        const string markdown = "| 函数 | 条件 |\n| :--- | ---: |\n| $|x|$ | 值 |\n| a\\|b | `c|d` |";
        var nodes = PaperMarkdownConverter.Convert(markdown,
            new Dictionary<string, string>(), new Dictionary<string, string>());
        var table = Assert.Single(nodes.OfType<JsonObject>());
        Assert.Equal("table", table["type"]!.GetValue<string>());
        Assert.Equal(2, table["rows"]![0]!.AsArray().Count);
        Assert.Equal(3, table["rows"]!.AsArray().Count);
        Assert.Equal("left", table["align"]![0]!.GetValue<string>());
        Assert.Equal("right", table["align"]![1]!.GetValue<string>());
        var firstFormula = table["rows"]![1]![0]![0]!["children"]!.AsArray()
            .Single(n => n!["type"]?.GetValue<string>() == "formula");
        Assert.Equal("|x|", firstFormula!["tex"]!.GetValue<string>());
    }

    [Fact]
    public void MissingCellsArePadded()
    {
        var doc = QTextParser.Parse("| A | B | C |\n| --- | --- | --- |\n| 1 | 2 |");
        var table = Assert.IsType<QTextParser.Block.Table>(Assert.Single(doc.Blocks)).Value;
        Assert.Equal(3, table.Rows.Last().Count);
        Assert.Equal("", table.Rows.Last()[2]);
        Assert.Contains("TABLE_CELL_COUNT", doc.Diagnostics);
    }

    [Fact]
    public void CodeFenceDoesNotExposeFormulaOrMarkdown()
    {
        var doc = QTextParser.Parse("```text\n$notFormula$ **原样**\n```");
        var code = Assert.IsType<QTextParser.Block.Code>(Assert.Single(doc.Blocks));
        Assert.Equal("$notFormula$ **原样**", code.Value);
        var nodes = PaperMarkdownConverter.Convert("```text\n$x$\n```",
            new Dictionary<string, string>(), new Dictionary<string, string>());
        Assert.DoesNotContain(nodes, n => n!["type"]?.GetValue<string>() == "formula");
    }

    [Fact]
    public void OrderedListKeepsStartAndInlineProfileKeepsMarkers()
    {
        var list = Assert.IsType<QTextParser.Block.ListBlock>(Assert.Single(
            QTextParser.Parse("3. 丙\n4. 丁").Blocks));
        Assert.True(list.Ordered);
        Assert.Equal(3, list.Start);
        var inline = QTextParser.Parse("- 甲", QTextParser.Profile.Inline);
        Assert.IsType<QTextParser.Block.Paragraph>(Assert.Single(inline.Blocks));
    }
}
