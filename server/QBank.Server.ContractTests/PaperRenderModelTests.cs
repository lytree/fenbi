using QBank.Rendering;
using Xunit;

namespace QBank.Server.ContractTests;

public sealed class PaperRenderModelTests
{
    private static PaperSource Sample() => new()
    {
        Gid = "paper-1",
        Name = "测试卷",
        DurationMin = 60,
        TotalScore = 10,
        Questions =
        [
            new PaperSourceQuestion
            {
                Gid = "q-1", Position = 0, Type = "single", Stem = "已知 $x^2=4$，则 $x$？",
                OptionsJson = "[\"2\",\"-2\"]", Answer = "A", Analysis = "因为 $x>0$。",
                GradingJson = "{\"points\":[]}", Score = 5,
            },
            new PaperSourceQuestion
            {
                Gid = "q-2", Position = 1, Type = "fill", Stem = "计算 $\\sqrt{2}$。",
                Answer = "1.414", Analysis = "近似值。", Score = 5,
            },
        ],
    };

    [Fact]
    public void Fingerprint_ChangesForContentAndOrderButNotRevisionMetadata()
    {
        var fingerprint = new PaperFingerprint();
        var original = fingerprint.Compute(Sample());
        Assert.Equal(original, fingerprint.Compute(Sample()));
        var changed = Sample();
        changed = changed with { Questions = changed.Questions.Select((q, i) => i == 0 ? q with { Stem = "修改题干" } : q).ToArray() };
        Assert.NotEqual(original, fingerprint.Compute(changed));
        var answerChanged = Sample();
        answerChanged = answerChanged with { Questions = answerChanged.Questions.Select((q, i) => i == 0 ? q with { Answer = "B" } : q).ToArray() };
        Assert.NotEqual(original, fingerprint.Compute(answerChanged));
        var reordered = Sample();
        reordered = reordered with
        {
            Questions = reordered.Questions
                .Select((q, i) => q with { Position = reordered.Questions.Count - 1 - i }).ToArray(),
        };
        Assert.NotEqual(original, fingerprint.Compute(reordered));
        var metadataOnly = Sample() with { ContentRev = 999, TotalScore = 10 };
        Assert.Equal(original, fingerprint.Compute(metadataOnly));
    }

    [Fact]
    public void StudentModel_DoesNotContainAnswersOrGrading()
    {
        var builder = new PaperRenderModelBuilder();
        var model = builder.Build(Sample(), AnswerModes.Student, "fingerprint");
        var json = System.Text.Json.JsonSerializer.Serialize(model);
        Assert.DoesNotContain("因为 $x>0$", json, StringComparison.Ordinal);
        Assert.DoesNotContain("1.414", json, StringComparison.Ordinal);
        Assert.DoesNotContain("\"answer\":\"A\"", json, StringComparison.OrdinalIgnoreCase);
        Assert.DoesNotContain("\"Analysis\":\"", json, StringComparison.OrdinalIgnoreCase);
        Assert.DoesNotContain("\"GradingJson\":\"", json, StringComparison.OrdinalIgnoreCase);
        Assert.Equal(2, model.Questions.Count);
        Assert.Contains(model.Formulas, f => f.Tex == "x^2=4");
        Assert.Equal(model.Formulas.Count, model.Formulas.Select(f => f.Key).Distinct().Count());
    }

    [Fact]
    public void TeacherAndPracticeModels_IncludeOnlyPermittedFields()
    {
        var builder = new PaperRenderModelBuilder();
        var practice = builder.Build(Sample(), AnswerModes.Practice, "fp");
        Assert.All(practice.Questions, q => Assert.False(string.IsNullOrEmpty(q.Answer)));
        Assert.All(practice.Questions, q => Assert.Null(q.GradingJson));
        var teacher = builder.Build(Sample(), AnswerModes.Teacher, "fp");
        Assert.All(teacher.Questions, q => Assert.NotNull(q.GradingJson));
    }

    [Fact]
    public void ResourceScanner_DeduplicatesImagesAndIgnoresInvalidReferences()
    {
        var markdown = "![a](/v1/files/a.png) ![b](media://b.png) ![a](/v1/files/a.png) ![remote](https://example.com/x.png)";
        var images = MarkdownResourceScanner.ImageReferences(markdown);
        Assert.Equal(3, images.Count);
        Assert.Contains("/v1/files/a.png", images);
        Assert.Contains("media://b.png", images);
        Assert.Contains("https://example.com/x.png", images);
    }
}
