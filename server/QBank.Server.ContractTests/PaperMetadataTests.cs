#if QBANK_CONTRACT_TESTS
using System.Text.Json;
using QBank.Server.Contracts;
using QBank.Server.Data.Entities;
using QBank.Server.Domain;
using Xunit;

namespace QBank.Server.ContractTests;

/// <summary>TR-2.3：卷种元数据往返、默认 other、非法值拒绝，且不丢 profile/configJson。</summary>
public sealed class PaperMetadataTests
{
    private static Paper Existing() => new()
    {
        Gid = "p1",
        SetGid = "s1",
        Name = "旧卷",
        Description = "说明",
        Mode = "import",
        DurationMin = 120,
        TotalScore = 100,
        Profile = "XINGCE",
        ConfigJson = "{\"durationMin\":120,\"note\":\"保留我\"}",
        SourceKind = "other",
        ExamYear = "",
        ExamRegion = "",
        ContentRev = 3,
        Rev = 7,
        UpdatedAt = 1000,
    };

    private static JsonElement Json(string text) => JsonDocument.Parse(text).RootElement.Clone();

    [Fact]
    public void Missing_metadata_keeps_existing_values_and_defaults_to_other()
    {
        var existing = Existing();
        var next = ContentStore.NormalizePaper(Json("{\"name\":\"新名\"}"), existing, "p1");

        Assert.Equal("other", next.SourceKind);
        Assert.Equal("", next.ExamYear);
        Assert.Equal("", next.ExamRegion);
        Assert.Equal(3, next.ContentRev);
        Assert.Equal("XINGCE", next.Profile);
        Assert.Equal(existing.ConfigJson, next.ConfigJson);
    }

    [Fact]
    public void Metadata_round_trips_and_only_metadata_payload_keeps_config()
    {
        var existing = Existing();
        var next = ContentStore.NormalizePaper(Json(
            "{\"sourceKind\":\"REAL\",\"examYear\":\"2024下半年\",\"examRegion\":\"国考\",\"contentRev\":4}"),
            existing, "p1");

        Assert.Equal("real", next.SourceKind);
        Assert.Equal("2024下半年", next.ExamYear);
        Assert.Equal("国考", next.ExamRegion);
        Assert.Equal(4, next.ContentRev);
        Assert.Equal("XINGCE", next.Profile);
        Assert.Equal(existing.ConfigJson, next.ConfigJson);
    }

    [Fact]
    public void Unknown_source_kind_is_rejected_with_field()
    {
        var exception = Assert.Throws<ContractValidationException>(() =>
            ContentStore.NormalizePaper(Json("{\"sourceKind\":\"guessed-real\"}"), Existing(), "p1"));
        Assert.Equal("sourceKind", exception.Field);
    }

    [Fact]
    public void Negative_content_rev_is_rejected()
    {
        var exception = Assert.Throws<ContractValidationException>(() =>
            ContentStore.NormalizePaper(Json("{\"contentRev\":-1}"), Existing(), "p1"));
        Assert.Equal("contentRev", exception.Field);
    }

    [Fact]
    public void Apply_paper_without_metadata_does_not_clear_profile_or_config()
    {
        var paper = Existing();
        SyncPush.ApplyPaper(paper, Json("{\"examYear\":\"2025\"}"), 2000);

        Assert.Equal("XINGCE", paper.Profile);
        Assert.Equal("{\"durationMin\":120,\"note\":\"保留我\"}", paper.ConfigJson);
        Assert.Equal("other", paper.SourceKind);
        Assert.Equal("2025", paper.ExamYear);
    }
}
#endif
