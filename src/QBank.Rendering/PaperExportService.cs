using System.Collections.Concurrent;
using Microsoft.Extensions.Logging;
using Microsoft.Extensions.Logging.Abstractions;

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
    string AnswerMode, string Status, string? ErrorCode = null, PaperArtifact? Artifact = null,
    long CreatedAtMs = 0);

/// <summary>进程内导出去重与状态。下载时仍由端点重新验证试卷归属和当前内容指纹。</summary>
public sealed class PaperExportService
{
    // 任务只保留最近的有限数量：长期运行时旧任务不再需要，否则字典会随导出次数无限增长。
    private const int MaxJobs = 256;
    private const long JobTtlMs = 6 * 60 * 60 * 1000;

    private readonly IPaperLayoutRenderer _renderer;
    private readonly ConcurrentDictionary<string, PaperExportJob> _jobs = new();
    private readonly ConcurrentDictionary<string, Task<PaperArtifact>> _running = new();

    private readonly ILogger<PaperExportService> _logger;
    public PaperExportService(IPaperLayoutRenderer renderer, ILogger<PaperExportService>? logger = null)
    {
        _renderer = renderer;
        _logger = logger ?? NullLogger<PaperExportService>.Instance;
    }

    public bool IsAvailable => _renderer.IsAvailable;

    public PaperExportJob Start(string accountId, PaperSource source, string answerMode,
        Func<string, string, CancellationToken, Task<string?>>? imageResolver = null)
    {
        var mode = AnswerModes.Normalize(answerMode);
        var fingerprint = new PaperFingerprint().Compute(source);
        var id = ExportId(accountId, source.Gid, fingerprint, mode);
        var now = Environment.TickCount64;
        Sweep(now);
        if (_jobs.TryGetValue(id, out var existing) && existing.Status == "ready")
        {
            var refreshed = existing with { CreatedAtMs = now };
            _jobs[id] = refreshed;
            return refreshed;
        }
        var job = new PaperExportJob(id, accountId, source.Gid, fingerprint, mode, "queued", CreatedAtMs: now);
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

    /// <summary>回收过期或超量的已完成任务，避免长生命周期进程里任务字典无界增长。</summary>
    private void Sweep(long now)
    {
        foreach (var (key, job) in _jobs)
        {
            if (job.Status is "queued" || _running.ContainsKey(key)) continue;
            if (job.CreatedAtMs == 0 || now - job.CreatedAtMs > JobTtlMs) _jobs.TryRemove(key, out _);
        }
        if (_jobs.Count <= MaxJobs) return;
        foreach (var (key, job) in _jobs.OrderBy(pair => pair.Value.CreatedAtMs)
                     .Take(_jobs.Count - MaxJobs).ToList())
        {
            if (job.Status is "ready" or "failed") _jobs.TryRemove(key, out _);
        }
    }

    public PaperExportJob? Get(string accountId, string gid, string id) =>
        _jobs.TryGetValue(id, out var job) && job.AccountId == accountId && job.PaperGid == gid ? job : null;

    public static string ExportId(string accountId, string gid, string fingerprint, string mode) =>
        Convert.ToHexStringLower(System.Security.Cryptography.SHA256.HashData(
            System.Text.Encoding.UTF8.GetBytes($"{accountId}|{gid}|{fingerprint}|{mode}|v1")))[..32];

    private string ErrorCode(AggregateException? exception)
    {
        var error = exception?.Flatten().InnerExceptions.FirstOrDefault();
        if (error is RenderingUnavailableException) return "RENDERER_UNAVAILABLE";
        if (error is not null)
            _logger.LogError(new EventId(1100, "PaperExportFailed"), error, "试卷渲染导出失败 {ErrorCode}", "EXPORT_FAILED");
        return "EXPORT_FAILED";
    }
}
