#if QBANK_CONTRACT_TESTS
using System.Text.Json.Nodes;
using QBank.Server.Domain;
using Xunit;

namespace QBank.Server.ContractTests;

/// <summary>背诵内容：填空数 / 分类 / 标签引用校验与摘要计数。</summary>
public sealed class ReciteContentTests
{
    private static JsonObject Cards()
    {
        return new JsonObject
        {
            ["title"] = "常识",
            ["categories"] = new JsonArray(
                new JsonObject { ["id"] = "c1", ["name"] = "法律", ["group"] = "" }),
            ["cards"] = new JsonArray(
                new JsonObject
                {
                    ["id"] = "k1",
                    ["cat"] = "c1",
                    ["text"] = "宪法是 ____ 年颁布的。",
                    ["answers"] = new JsonArray("1982"),
                }),
        };
    }

    [Fact]
    public void Card_validation_passes_for_matching_blank_and_answer()
    {
        Assert.Empty(ReciteContent.ValidateCards(Cards()));
    }

    [Fact]
    public void Card_validation_reports_blank_mismatch_and_unknown_category()
    {
        var catalog = Cards();
        var card = (JsonObject)((JsonArray)catalog["cards"]!)[0]!;
        card["answers"] = new JsonArray("1982", "多余");
        card["cat"] = "missing";

        var issues = ReciteContent.ValidateCards(catalog);

        Assert.Contains(issues, x => x.Contains("____"));
        Assert.Contains(issues, x => x.Contains("所属分类不存在"));
    }

    [Fact]
    public void Library_validation_requires_topic_tag_and_matching_blanks()
    {
        var catalog = new JsonObject
        {
            ["tags"] = new JsonArray(
                new JsonObject { ["id"] = "t1", ["name"] = "新思想", ["kind"] = "topic" },
                new JsonObject { ["id"] = "s1", ["name"] = "导论", ["kind"] = "source" }),
            ["items"] = new JsonArray(
                new JsonObject
                {
                    ["id"] = "i1",
                    ["text"] = "____ 是重大成果。",
                    ["answers"] = new JsonArray("两个结合"),
                    ["tags"] = new JsonArray("t1"),
                },
                new JsonObject
                {
                    ["id"] = "i2",
                    ["text"] = "只有来源标签",
                    ["answers"] = new JsonArray(),
                    ["tags"] = new JsonArray("s1"),
                }),
        };

        var issues = ReciteContent.ValidateLibrary(catalog);

        Assert.Contains(issues, x => x.Contains("i2") && x.Contains("内容标签"));
        Assert.DoesNotContain(issues, x => x.Contains("i1"));
    }

    [Fact]
    public void Summary_counts_categories_and_nodes()
    {
        var catalog = Cards();
        var summary = ReciteContent.SummarizeCards(catalog, "common", true);

        Assert.True(summary["hasEdits"]!.GetValue<bool>());
        Assert.Equal(1, summary["cards"]!.AsArray().Count);
        Assert.Equal(1, summary["categories"]![0]!["count"]!.GetValue<int>());
    }

    [Fact]
    public void Tag_normalization_strips_group_prefix_and_deduplicates()
    {
        Assert.Equal("对比辨析·动作", ReciteContent.NormalizeTag("第十一组 对比辨析；动作·对比辨析"));
        Assert.Equal("", ReciteContent.NormalizeTag("  "));
    }

    [Fact]
    public void Pinyin_falls_back_to_builtin_table()
    {
        var pinyin = ReciteContent.PinyinFor("成语", "");
        Assert.Equal("cheng yu", pinyin);
        Assert.Equal("C", ReciteContent.InitialFor(pinyin));
    }
}
#endif
