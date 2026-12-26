using System.Globalization;
using System.Text.Json;
using System.Text.RegularExpressions;

namespace QBank.Admin.Services;

/// <summary>Reads current JSON Lines and older Microsoft console output without rendering SQL or bootstrap secrets.</summary>
public sealed partial class ServerLogParser
{
    private string _legacyLevel = LogLevels.Info;
    private string _legacyCategory = "";
    private string _legacyEventId = "";
    private bool _suppressContinuation;
    private readonly bool _stderr;

    public ServerLogParser(bool stderr = false) { _stderr = stderr; Reset(); }

    [GeneratedRegex(@"^\s*(?<level>trce|dbug|info|warn|fail|crit):\s*(?<category>[^\s\[]+)\s*(?:\[(?<id>\d+)\])?\s*(?<message>.*)$", RegexOptions.IgnoreCase | RegexOptions.CultureInvariant)]
    private static partial Regex LegacyHeader();

    [GeneratedRegex(@"(?:^\s*(?:SELECT|INSERT|UPDATE|DELETE|CREATE|ALTER|DROP|PRAGMA|WITH|EXPLAIN|TRUNCATE)\b|\b(?:SELECT\s+[\s\S]*?\bFROM|INSERT\s+INTO|UPDATE\s+[^\r\n]+?\s+SET|DELETE\s+FROM|CREATE\s+(?:TABLE|INDEX)|ALTER\s+TABLE|DROP\s+(?:TABLE|INDEX)|PRAGMA\s+|DbCommand\s*\())", RegexOptions.IgnoreCase | RegexOptions.CultureInvariant, 100)]
    private static partial Regex SqlText();

    [GeneratedRegex(@"\x1B\[[0-?]*[ -/]*[@-~]")]
    private static partial Regex Ansi();

    [GeneratedRegex(@"^\[qbank(?:-web)?\]\s+初始密码：\s*(?<pwd>[^\s（(]+)")]
    private static partial Regex BootstrapPassword();

    public static string? BootstrapSecret(string line)
    {
        var match = BootstrapPassword().Match(line);
        return match.Success ? match.Groups["pwd"].Value : null;
    }

    public void Reset()
    {
        _legacyLevel = _stderr ? LogLevels.Error : LogLevels.Info;
        _legacyCategory = "";
        _legacyEventId = "";
        _suppressContinuation = false;
    }

    public LogEvent? Parse(string line)
    {
        line = Ansi().Replace(line, "");
        if (string.IsNullOrWhiteSpace(line) || BootstrapSecret(line) is not null) return null;
        if (line.TrimStart().StartsWith('{'))
        {
            try
            {
                using var doc = JsonDocument.Parse(line);
                var root = doc.RootElement;
                if (root.ValueKind == JsonValueKind.Object)
                {
                    // Accept the current schema and Microsoft's default JSON console format.
                    if (root.TryGetProperty("schemaVersion", out var version) && version.ValueKind == JsonValueKind.Number && version.TryGetInt32(out var v) && v == 1)
                    {
                        Reset();
                        var level = Normalize(Text(root, "level"));
                        var category = Text(root, "category");
                        var timestamp = DateTimeOffset.TryParse(Text(root, "timestamp"), CultureInfo.InvariantCulture,
                            DateTimeStyles.RoundtripKind, out var parsed) ? parsed : DateTimeOffset.Now;
                        var eventId = Text(root, "eventId");
                        var message = Text(root, "message");
                        if (Database(category))
                        {
                            if (!Severe(level)) return null;
                            message = "数据库操作异常（SQL 与参数已隐藏）";
                        }
                        else if (ContainsSql(message)) message = "日志包含 SQL 内容，已隐藏";
                        var properties = Database(category) ? null : SafeProperties(root);
                        var exception = SafeException(root);
                        return new(timestamp, level, LogSources.Server, message, category, eventId,
                            Text(root, "eventName"), properties, exception);
                    }
                    if (root.TryGetProperty("LogLevel", out _))
                    {
                        Reset();
                        var level = Normalize(Text(root, "LogLevel"));
                        var category = Text(root, "Category");
                        if (Database(category))
                        {
                            if (!Severe(level)) return null;
                            return new(DateTimeOffset.Now, level, LogSources.Server, "数据库操作异常（SQL 与参数已隐藏）", category, Text(root, "EventId"));
                        }
                        var message = Text(root, "Message");
                        return new(DateTimeOffset.Now, level, LogSources.Server, ContainsSql(message) ? "日志包含 SQL 内容，已隐藏" : message, category, Text(root, "EventId"));
                    }
                }
            }
            catch (JsonException) { /* older unrelated/malformed lines fall back to text */ }
        }

        var header = LegacyHeader().Match(line);
        if (header.Success)
        {
            _legacyCategory = header.Groups["category"].Value;
            _legacyLevel = Normalize(header.Groups["level"].Value);
            _legacyEventId = header.Groups["id"].Value;
            _suppressContinuation = Database(_legacyCategory);
            if (_suppressContinuation)
                return Severe(_legacyLevel)
                    ? new(DateTimeOffset.Now, _legacyLevel, LogSources.Server, "数据库操作异常（SQL 与参数已隐藏）", _legacyCategory, header.Groups["id"].Value)
                    : null;
            var message = header.Groups["message"].Value.Trim();
            return message.Length == 0 || ContainsSql(message) ? null : new(DateTimeOffset.Now, _legacyLevel, LogSources.Server, message, _legacyCategory, header.Groups["id"].Value);
        }

        // Old EF SimpleConsole uses a header followed by indented SQL/exception lines.
        // A fresh unindented application message resets the previous category.
        if (line.StartsWith("[qbank", StringComparison.Ordinal) || !char.IsWhiteSpace(line[0]) && !_suppressContinuation)
            Reset();
        if (_suppressContinuation) return null;
        if (ContainsSql(line)) { _suppressContinuation = true; return null; }
        return new(DateTimeOffset.Now, _legacyLevel, LogSources.Server, line.Trim(), _legacyCategory, _legacyEventId);
    }

    private static readonly string[] Fields =
        ["Method", "Route", "StatusCode", "ElapsedMs", "RequestId", "Port", "ErrorCode", "Provider", "Tool", "EventName", "Path"];

    private static IReadOnlyDictionary<string, object?>? SafeProperties(JsonElement root)
    {
        if (!root.TryGetProperty("properties", out var properties) || properties.ValueKind != JsonValueKind.Object) return null;
        var safe = new Dictionary<string, object?>(StringComparer.OrdinalIgnoreCase);
        foreach (var p in properties.EnumerateObject())
        {
            if (!Fields.Contains(p.Name, StringComparer.OrdinalIgnoreCase) || ContainsSql(p.Value.ToString())) continue;
            object? value = p.Value.ValueKind switch
            {
                JsonValueKind.String => p.Value.GetString(),
                JsonValueKind.Number when p.Value.TryGetInt64(out var integer) => integer,
                JsonValueKind.Number when p.Value.TryGetDouble(out var number) => number,
                JsonValueKind.True => true,
                JsonValueKind.False => false,
                _ => null
            };
            if (value is not null) safe[p.Name] = value;
        }
        return safe.Count == 0 ? null : safe;
    }

    private static LogException? SafeException(JsonElement root)
    {
        if (!root.TryGetProperty("exception", out var e) || e.ValueKind != JsonValueKind.Object) return null;
        var type = Text(e, "type");
        var state = Text(e, "sqlState");
        if (ContainsSql(type) || ContainsSql(state)) return null;
        return new(type, state.Length == 0 ? null : state,
            e.TryGetProperty("sqliteErrorCode", out var code) && code.ValueKind == JsonValueKind.Number && code.TryGetInt32(out var n) ? n : null);
    }
    private static string Text(JsonElement root, string key) =>
        root.TryGetProperty(key, out var value) && value.ValueKind is JsonValueKind.String or JsonValueKind.Number
            ? value.ToString() : "";

    private static bool Database(string category) =>
        category.StartsWith("Microsoft.EntityFrameworkCore", StringComparison.OrdinalIgnoreCase)
        || category.StartsWith("Npgsql", StringComparison.OrdinalIgnoreCase);
    private static bool Severe(string level) => level is LogLevels.Warn or LogLevels.Error or LogLevels.Critical;
    private static string Normalize(string level) => level.ToLowerInvariant() switch
    {
        "trace" or "trce" => LogLevels.Trace,
        "debug" or "dbug" => LogLevels.Debug,
        "warn" or "warning" => LogLevels.Warn,
        "error" or "fail" => LogLevels.Error,
        "critical" or "crit" => LogLevels.Critical,
        _ => LogLevels.Info,
    };

    internal static bool ContainsSql(string line)
    {
        try { return SqlText().IsMatch(line) || line.Contains("Executing DbCommand", StringComparison.OrdinalIgnoreCase)
            || line.Contains("Executed DbCommand", StringComparison.OrdinalIgnoreCase) || line.Contains("Failed executing DbCommand", StringComparison.OrdinalIgnoreCase); }
        catch (RegexMatchTimeoutException) { return true; }
    }
}