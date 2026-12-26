using System.Collections.Concurrent;

namespace QBank.Admin.Services;

/// <summary>日志级别常量，避免散落的字符串字面量。</summary>
public static class LogLevels
{
    public const string Trace = "TRACE";
    public const string Debug = "DEBUG";
    public const string Info = "INFO";
    public const string Warn = "WARN";
    public const string Error = "ERROR";
    public const string Critical = "CRITICAL";
}

/// <summary>日志来源标识。日志页按来源筛选时比对这里的小写形态，显示时统一大写。</summary>
public static class LogSources
{
    public const string Server = "server";
    public const string Admin = "admin";
}

/// <summary>一条日志事件：时间 + 来源 + 级别 + 正文。</summary>
public sealed record LogException(string Type, string? SqlState, int? SqliteErrorCode);

public sealed record LogEvent(DateTimeOffset Timestamp, string Level, string Source, string Message,
    string Category = "", string EventId = "", string EventName = "", IReadOnlyDictionary<string, object?>? Fields = null, LogException? Error = null)
{
    public string TimeText => Timestamp.ToLocalTime().ToString("HH:mm:ss.fff");

    public string SourceUpper => Source.ToUpperInvariant();

    public bool IsError => Level is LogLevels.Error or LogLevels.Critical;

    public bool IsWarn => Level == LogLevels.Warn;

    public string Properties => Fields is null ? "" : string.Join(" · ", Fields.Select(pair => $"{pair.Key}={pair.Value}"));
    public string Exception => Error is null ? "" : string.Join(" · ", new[] { Error.Type, Error.SqlState, Error.SqliteErrorCode?.ToString() }.Where(s => !string.IsNullOrEmpty(s)));
    public string Metadata => string.Join(" · ", new[] { Category, EventName, EventId.Length == 0 ? "" : $"#{EventId}", Properties, Exception }.Where(s => s.Length > 0));
    public bool HasMetadata => Metadata.Length > 0;
    public override string ToString() => $"[{Timestamp:O}] [{Level}] [{SourceUpper}] {Message}" + (HasMetadata ? $" | {Metadata}" : "");
    public string ToJson() => System.Text.Json.JsonSerializer.Serialize(new
    {
        schemaVersion = 1, timestamp = Timestamp.ToUniversalTime(), level = Level, source = Source,
        message = Message, category = Category, eventId = int.TryParse(EventId, out var id) ? (int?)id : null, eventName = EventName,
        properties = Fields, exception = Error is null ? null : new { type = Error.Type, sqlState = Error.SqlState, sqliteErrorCode = Error.SqliteErrorCode }
    });
}

/// <summary>
/// 进程内日志总线：QBank.Server 子进程的 stdout/stderr 与管理端自身事件都汇到这里，
/// 日志页订阅显示、导出时读快照。
/// </summary>
public sealed class LogBus
{
    /// <summary>
    /// 保留最近多少条。管理端是常驻托盘的进程，日志是「出问题时才有用」的调试材料，
    /// 几百条足够定位一次崩溃/导入失败；留五千条只是白占内存（每条一条字符串 + 时间戳）。
    /// </summary>
    private const int Capacity = 800;

    private readonly ConcurrentQueue<LogEvent> _recent = new();

    /// <summary>事件可能来自子进程读取线程，订阅方需自行切到 UI 线程。</summary>
    public event Action<LogEvent>? OnEvent;

    public void Info(string source, string message) => Emit(new LogEvent(DateTimeOffset.Now, LogLevels.Info, source, message));

    public void Warn(string source, string message) => Emit(new LogEvent(DateTimeOffset.Now, LogLevels.Warn, source, message));

    public void Error(string source, string message) => Emit(new LogEvent(DateTimeOffset.Now, LogLevels.Error, source, message));

    public void Emit(LogEvent evt)
    {
        if (ServerLogParser.ContainsSql(evt.Message))
            evt = evt with { Message = "日志包含 SQL 内容，已隐藏", Fields = null };
        _recent.Enqueue(evt);
        while (_recent.Count > Capacity && _recent.TryDequeue(out _)) { }
        try { OnEvent?.Invoke(evt); } catch { /* 订阅方异常不影响发射方 */ }
    }

    /// <summary>回放缓冲区里的历史日志（页面初始化 / 导出用）。</summary>
    public IReadOnlyList<LogEvent> Snapshot() => [.. _recent];
}
