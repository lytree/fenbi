using System.Collections.Concurrent;

namespace QBank.Rendering;

public sealed record PaperArtifact(
    string Fingerprint,
    string AnswerMode,
    string Directory,
    string PdfPath,
    IReadOnlyList<string> PagePaths,
    int PageCount);

public interface IPaperLayoutRenderer
{
    bool IsAvailable { get; }
    Task<PaperArtifact> RenderAsync(string accountId, PaperSource source, string answerMode,
        CancellationToken cancellationToken = default,
        Func<string, string, CancellationToken, Task<string?>>? imageResolver = null);
}

public sealed record PaperExportJob(string Id, string AccountId, string PaperGid, string Fingerprint,
    string AnswerMode, string Status, string? ErrorCode = null, PaperArtifact? Artifact = null);

/// <summary>进程内导出去重与状态。下载时仍由端点重新验证试卷归属和当前内容指纹。</summary>
public sealed class PaperExportService
{
    private readonly IPaperLayoutRenderer _renderer;
    private readonly ConcurrentDictionary<string, PaperExportJob> _jobs = new();
    private readonly ConcurrentDictionary<string, Task<PaperArtifact>> _running = new();

    public PaperExportService(IPaperLayoutRenderer renderer) => _renderer = renderer;

    public bool IsAvailable => _renderer.IsAvailable;

    public PaperExportJob Start(string accountId, PaperSource source, string answerMode,
        Func<string, string, CancellationToken, Task<string?>>? imageResolver = null)
    {
        var mode = AnswerModes.Normalize(answerMode);
        var fingerprint = new PaperFingerprint().Compute(source);
        var id = ExportId(accountId, source.Gid, fingerprint, mode);
        if (_jobs.TryGetValue(id, out var existing) && existing.Status == "ready") return existing;
        var job = new PaperExportJob(id, accountId, source.Gid, fingerprint, mode, "queued");
        _jobs[id] = job;
        if (!_renderer.IsAvailable)
            return _jobs[id] = job with { Status = "failed", ErrorCode = "RENDERER_UNAVAILABLE" };
        var task = _running.GetOrAdd(id, _ => _renderer.RenderAsync(accountId, source, mode, default, imageResolver));
        task.ContinueWith(t =>
        {
            _running.TryRemove(id, out _);
            _jobs[id] = t.Status == TaskStatus.RanToCompletion
                ? job with { Status = "ready", Artifact = t.Result }
                : job with { Status = "failed", ErrorCode = ErrorCode(t.Exception) };
        }, TaskScheduler.Default);
        return job;
    }

    public PaperExportJob? Get(string accountId, string gid, string id) =>
        _jobs.TryGetValue(id, out var job) && job.AccountId == accountId && job.PaperGid == gid ? job : null;

    public static string ExportId(string accountId, string gid, string fingerprint, string mode) =>
        Convert.ToHexStringLower(System.Security.Cryptography.SHA256.HashData(
            System.Text.Encoding.UTF8.GetBytes($"{accountId}|{gid}|{fingerprint}|{mode}|v1")))[..32];

    private static string ErrorCode(AggregateException? exception)
    {
        var error = exception?.Flatten().InnerExceptions.FirstOrDefault();
        if (error is RenderingUnavailableException) return "RENDERER_UNAVAILABLE";
        if (error is RenderingException renderingError)
            Console.Error.WriteLine("paper export failed: " + renderingError.InternalDiagnostic);
        return "EXPORT_FAILED";
    }
}
