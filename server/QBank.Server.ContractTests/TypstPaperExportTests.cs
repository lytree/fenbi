using QBank.Rendering;
using Xunit;

namespace QBank.Server.ContractTests;

public sealed class TypstPaperExportTests
{
    [Fact]
    public async Task Export_AllModes_HandlesRichContentAndMaliciousText_AndCachesArtifact()
    {
        var root = Path.Combine(Path.GetTempPath(), "qbank-typst-tests-" + Guid.NewGuid().ToString("N"));
        try
        {
            var options = new RenderingOptions { CacheDirectory = root, TypstTimeoutSeconds = 90 };
            var process = new RendererProcess();
            var formulaCache = new FileFormulaCache(options);
            var formulas = new RatexFormulaRenderer(options, process, formulaCache);
            var renderer = new TypstPaperRenderer(options, process, formulas,
                new PaperFingerprint(), new PaperRenderModelBuilder());
            if (!renderer.IsAvailable)
            {
                if (Environment.GetEnvironmentVariable("QBANK_REQUIRE_RENDERING") == "1")
                    Assert.Fail("Typst 测试被要求运行，但可执行文件不存在");
                return;
            }
            try
            {

            var source = Source();
            var first = await renderer.RenderAsync("account-test", source, AnswerModes.Student);
            Assert.True(first.PageCount >= 1);
            Assert.True(new FileInfo(first.PdfPath).Length > 5000);
            Assert.All(first.PagePaths, path => Assert.True(new FileInfo(path).Length > 5000));
            var pdf = await File.ReadAllBytesAsync(first.PdfPath);
            Assert.Equal((byte)'%', pdf[0]);
            Assert.Equal((byte)'P', pdf[1]);
            var second = await renderer.RenderAsync("account-test", source, AnswerModes.Student);
            Assert.Equal(first.PdfPath, second.PdfPath);

            var practice = await renderer.RenderAsync("account-test", source, AnswerModes.Practice);
            var teacher = await renderer.RenderAsync("account-test", source, AnswerModes.Teacher);
            Assert.True(practice.PageCount >= first.PageCount);
            Assert.True(teacher.PageCount >= practice.PageCount);
            Assert.NotEqual(first.PdfPath, teacher.PdfPath);
            Assert.All(teacher.PagePaths, p => Assert.Contains("<path", File.ReadAllText(p), StringComparison.Ordinal));
            await TypstArtifactInspector.AssertAnswerIsolationAsync(first, practice, teacher);
            var studentText = Environment.GetEnvironmentVariable("QBANK_PDF_TEXT_COMMAND") is null
                ? "" : await TypstArtifactInspector.ExtractAsync(first.PdfPath);
            Assert.DoesNotContain("qbfplaceholder", studentText, StringComparison.OrdinalIgnoreCase);
            Assert.DoesNotContain("grid(columns", studentText, StringComparison.Ordinal);
            }
            catch (RenderingException ex)
            {
                Assert.Fail(ex.Message + "\n" + ex.InternalDiagnostic);
                throw;
            }
        }
        finally
        {
            if (Environment.GetEnvironmentVariable("QBANK_KEEP_EXPORT") != "1")
                try { Directory.Delete(root, true); } catch { }
        }
    }

    private static PaperSource Source() => new()
    {
        Gid = "paper-rich",
        Name = "数学 · 函数与化学 \"引号\" #import(\"/etc/passwd\")",
        Description = "请写出必要步骤。#read(\"../../secret\") `#import \"x\"`",
        DurationMin = 90,
        TotalScore = 12,
        Questions =
        [
            new PaperSourceQuestion
            {
                Gid = "q1", Position = 1, Type = "single", Score = 5,
                Material = "阅读材料：已知 $x>0$，且 $$f(x)=\\frac{x^2+1}{x}$$。\n\n- 第一条\n- 第二条",
                Stem = "求 $f(x)$ 的最小值。恶意文本 #import(\"/etc/passwd\") #read(\"secret\") `&& calc`",
                OptionsJson = "[\"2\",\"$\\sqrt{2}$\",\"$\",\"以上都不对\"]",
                Answer = "SECRET_ANSWER_A", Analysis = "SECRET_ANALYSIS_42 由均值不等式，$x+\\frac1x\\ge2$。",
                GradingJson = "{\"points\":[{\"text\":\"等号条件正确\",\"score\":2}]}",
                ResponseJson = "{}",
            },
            new PaperSourceQuestion
            {
                Gid = "q2", Position = 2, Type = "subjective", Score = 7,
                Stem = "配平：$\\ce{H2SO4 + NaOH -> Na2SO4 + H2O}$，并画出实验装置。\n\n| 步骤 | 现象 |\n|---|---|\n| 加入试剂 | 有气泡 |\n| 加热 | 变为蓝色 |\n\n![缺失图片](/v1/files/not-present)",
                Answer = "SECRET_ANSWER_Q2 H2SO4 + 2NaOH",
                Analysis = "SECRET_ANALYSIS_Q2 按原子守恒配平。", GradingJson = "{\"points\":[{\"text\":\"SECRET_GRADING_Q2 配平正确\"}]}",
                ResponseJson = "{\"lines\":6}",
            },
        ],
    };
}
