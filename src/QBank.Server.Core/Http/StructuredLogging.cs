using System.Diagnostics;
using System.Text.Encodings.Web;
using System.Text.Json;
using System.Text.RegularExpressions;
using Microsoft.Data.Sqlite;
using Microsoft.Extensions.Logging.Abstractions;
using Microsoft.Extensions.Logging.Console;
using Npgsql;

namespace QBank.Server.Http;

/// <summary>One JSON object per event. SQL and database parameters are never rendered, even on errors.</summary>
public static class StructuredLogging
{
    public static void Configure(ILoggingBuilder logging)
    {
        logging.ClearProviders();
        logging.AddConsole(o => o.FormatterName = QBankJsonLogFormatter.FormatterName);
        logging.AddConsoleFormatter<QBankJsonLogFormatter, ConsoleFormatterOptions>();
        logging.SetMinimumLevel(LogLevel.Information);
        logging.AddFilter("Microsoft.EntityFrameworkCore", LogLevel.Warning);
        logging.AddFilter("Npgsql", LogLevel.Warning);
        logging.AddFilter("Microsoft.AspNetCore", LogLevel.Warning);
        logging.AddFilter("System.Net.Http.HttpClient", LogLevel.Warning);
    }

    internal static string Route(HttpContext context) =>
        (context.GetEndpoint() as RouteEndpoint)?.RoutePattern.RawText ?? "(unmatched)";
}

public sealed partial class QBankJsonLogFormatter() : ConsoleFormatter(FormatterName)
{
    public const string FormatterName = "qbank-json";
    private static readonly JsonSerializerOptions Json = new() { Encoder = JavaScriptEncoder.UnsafeRelaxedJsonEscaping };
    private static readonly HashSet<string> SafeKeys = new(StringComparer.OrdinalIgnoreCase)
    {
        "Method", "Route", "StatusCode", "ElapsedMs", "RequestId", "Port", "ErrorCode", "Provider",
        "Tool", "EventName", "Path"
    };

    [GeneratedRegex(@"(?:^\s*(?:SELECT|INSERT|UPDATE|DELETE|CREATE|ALTER|DROP|PRAGMA|WITH|EXPLAIN|TRUNCATE)\b|\b(?:SELECT\s+[\s\S]*?\bFROM|INSERT\s+INTO|UPDATE\s+[^\r\n]+?\s+SET|DELETE\s+FROM|CREATE\s+(?:TABLE|INDEX)|ALTER\s+TABLE|DROP\s+(?:TABLE|INDEX)|PRAGMA\s+|DbCommand\s*\())", RegexOptions.IgnoreCase | RegexOptions.CultureInvariant, 100)]
    private static partial Regex SqlText();

    public override void Write<TState>(in LogEntry<TState> entry, IExternalScopeProvider? scopeProvider, TextWriter writer)
    {
        var database = entry.Category.StartsWith("Microsoft.EntityFrameworkCore", StringComparison.Ordinal)
            || entry.Category.StartsWith("Npgsql", StringComparison.Ordinal);
        if (entry.LogLevel == LogLevel.None || (database && entry.LogLevel < LogLevel.Warning)) return;

        var fields = new Dictionary<string, object?>(StringComparer.OrdinalIgnoreCase);
        if (!database && entry.State is IEnumerable<KeyValuePair<string, object?>> values)
            foreach (var pair in values)
                if (SafeKeys.Contains(pair.Key) && pair.Value is string or int or long or double or float or decimal or bool)
                    if (pair.Value is not string text || !ContainsSql(text)) fields[pair.Key] = pair.Value;

        // Driver and EF formatters include SQL and parameter values on command failures.
        // Do not invoke them at all. Preserve only severity, category, event and safe error codes.
        var message = database ? "数据库操作异常（SQL 与参数已隐藏）" : entry.Formatter(entry.State, entry.Exception);
        if (!database && ContainsSql(message))
        {
            message = "日志包含 SQL 内容，已隐藏";
            fields.Clear();
        }

        var exception = DescribeException(entry.Exception);
        writer.WriteLine(JsonSerializer.Serialize(new
        {
            schemaVersion = 1,
            timestamp = DateTimeOffset.UtcNow,
            level = entry.LogLevel.ToString(),
            category = entry.Category,
            eventId = entry.EventId.Id,
            eventName = entry.EventId.Name,
            message,
            properties = fields,
            exception
        }, Json));
    }

    private static bool ContainsSql(string message)
    {
        try { return SqlText().IsMatch(message); }
        catch (RegexMatchTimeoutException) { return true; }
    }

    internal static object? DescribeException(Exception? error)
    {
        if (error is null) return null;
        string? sqlState = null;
        int? sqliteErrorCode = null;
        for (var current = error; current is not null; current = current.InnerException)
        {
            if (current is PostgresException pg) sqlState = pg.SqlState;
            if (current is SqliteException sqlite) sqliteErrorCode = sqlite.SqliteErrorCode;
        }
        // Exception.Message, Data and full stack strings may include SQL, file paths or credentials.
        return new { type = error.GetType().FullName, sqlState, sqliteErrorCode };
    }
}

/// <summary>API access log: a single completion event, no request body, headers, query or raw resource IDs.</summary>
public sealed class StructuredRequestLogMiddleware(RequestDelegate next, ILogger<StructuredRequestLogMiddleware> logger)
{
    public async Task InvokeAsync(HttpContext context)
    {
        var path = context.Request.Path;
        if (!path.StartsWithSegments("/v1") && !path.StartsWithSegments("/v2") && !path.StartsWithSegments("/mcp"))
        {
            await next(context);
            return;
        }

        var started = Stopwatch.GetTimestamp();
        var failed = false;
        try { await next(context); }
        catch { failed = true; throw; }
        finally
        {
            var status = failed ? 500 : context.Response.StatusCode;
            var level = status >= 500 ? LogLevel.Error : status >= 400 && status != 499 ? LogLevel.Warning : LogLevel.Information;
            logger.Log(level, new EventId(1000, "HttpRequestCompleted"),
                "{Method} {Route} → {StatusCode} ({ElapsedMs} ms), requestId={RequestId}",
                context.Request.Method, StructuredLogging.Route(context), status,
                Math.Round(Stopwatch.GetElapsedTime(started).TotalMilliseconds, 1), context.TraceIdentifier);
        }
    }
}