namespace QBank.Rendering;

public interface IPaperLayoutRenderer
{
    bool IsAvailable { get; }
    Task<PaperArtifact> RenderAsync(string accountId, PaperSource source, string answerMode,
        CancellationToken cancellationToken = default);
}

public sealed record PaperArtifact(
    string Fingerprint,
    string AnswerMode,
    string DirectoryPath,
    string PdfPath,
    IReadOnlyList<string> SvgPaths,
    int PageCount);

/// <summary>Task 4 实现；先保持可替换的不可用实现，保证宿主和公式功能可独立运行。</summary>
public sealed class TypstPaperRenderer : IPaperLayoutRenderer
{
    private readonly RenderingOptions _options;
    private readonly string _executable;

    public TypstPaperRenderer(RenderingOptions options)
    {
        _options = options;
        _executable = RendererPaths.Resolve("typst", options.TypstPath, "typst" + RendererPaths.ExeSuffix);
    }

    public bool IsAvailable => File.Exists(_executable);

    public Task<PaperArtifact> RenderAsync(string accountId, PaperSource source, string answerMode,
        CancellationToken cancellationToken = default) =>
        throw new RenderingUnavailableException("整卷排版将在 Typst 模板任务中提供");
}
