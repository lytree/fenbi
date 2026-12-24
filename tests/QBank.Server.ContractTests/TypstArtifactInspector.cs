using System.Diagnostics;
using QBank.Rendering;
using Xunit;

namespace QBank.Server.ContractTests;

/// <summary>仅在 QBANK_PDF_TEXT_COMMAND 指定可用的 Python/PyMuPDF 检查器时运行文本层断言。</summary>
internal static class TypstArtifactInspector
{
    public static async Task AssertAnswerIsolationAsync(PaperArtifact student, PaperArtifact practice,
        PaperArtifact teacher)
    {
        var command = Environment.GetEnvironmentVariable("QBANK_PDF_TEXT_COMMAND");
        if (string.IsNullOrWhiteSpace(command)) return;
        foreach (var secret in new[] { "SECRET_ANSWER_A", "SECRET_ANALYSIS_42", "SECRET_GRADING_Q2" })
        {
            Assert.DoesNotContain(secret, await ExtractAsync(student.PdfPath, command), StringComparison.Ordinal);
            if (secret == "SECRET_GRADING_Q2")
            {
                Assert.DoesNotContain(secret, await ExtractAsync(practice.PdfPath, command), StringComparison.Ordinal);
                Assert.Contains(secret, await ExtractAsync(teacher.PdfPath, command), StringComparison.Ordinal);
            }
            else
            {
                Assert.Contains(secret, await ExtractAsync(practice.PdfPath, command), StringComparison.Ordinal);
                Assert.Contains(secret, await ExtractAsync(teacher.PdfPath, command), StringComparison.Ordinal);
            }
        }
    }

    public static async Task<string> ExtractAsync(string pdf)
    {
        var command = Environment.GetEnvironmentVariable("QBANK_PDF_TEXT_COMMAND") ?? "python";
        return await ExtractAsync(pdf, command);
    }

    private static async Task<string> ExtractAsync(string pdf, string command)
    {
        var start = new ProcessStartInfo(command)
        {
            UseShellExecute = false, RedirectStandardOutput = true, RedirectStandardError = true,
            StandardOutputEncoding = System.Text.Encoding.UTF8,
        };
        start.ArgumentList.Add("-c");
        start.ArgumentList.Add("import pymupdf,sys; d=pymupdf.open(sys.argv[1]); print('\\n'.join(p.get_text() for p in d))");
        start.ArgumentList.Add(pdf);
        using var process = Process.Start(start)!;
        var output = await process.StandardOutput.ReadToEndAsync();
        await process.WaitForExitAsync();
        Assert.Equal(0, process.ExitCode);
        return output;
    }
}
