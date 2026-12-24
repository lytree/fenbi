#if QBANK_CONTRACT_TESTS
using System.Text.Json;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Routing;
using Microsoft.Data.Sqlite;
using Microsoft.Extensions.Logging;
using Microsoft.Extensions.Logging.Abstractions;
using QBank.Admin.Services;
using QBank.Server.Http;
using Xunit;

namespace QBank.Server.ContractTests;

public sealed class StructuredLoggingTests
{
    private static string Format(LogLevel level, string category, string message,
        Exception? error = null, Dictionary<string, object?>? fields = null)
    {
        using var writer = new StringWriter();
        var formatter = new QBankJsonLogFormatter();
        var state = fields ?? new();
        var entry = new LogEntry<Dictionary<string, object?>>(level, category,
            new EventId(42, "TestEvent"), state, error, (_, _) => message);
        formatter.Write(in entry, null, writer);
        return writer.ToString();
    }

    [Fact]
    public void Request_event_is_one_json_line_and_admin_preserves_typed_metadata()
    {
        var line = Format(LogLevel.Warning, "QBank.Http", "GET /v1/papers/{gid} → 404", fields: new()
        {
            ["Method"] = "GET", ["Route"] = "/v1/papers/{gid}", ["StatusCode"] = 404,
            ["ElapsedMs"] = 4.2, ["RequestId"] = "req-7", ["Password"] = "secret"
        });
        Assert.Single(line.Split('\n', StringSplitOptions.RemoveEmptyEntries));
        using var json = JsonDocument.Parse(line);
        Assert.Equal(404, json.RootElement.GetProperty("properties").GetProperty("StatusCode").GetInt32());
        Assert.DoesNotContain("secret", line);
        var evt = Assert.IsType<LogEvent>(new ServerLogParser().Parse(line));
        Assert.Equal(LogLevels.Warn, evt.Level);
        Assert.Equal("QBank.Http", evt.Category);
        Assert.Equal("42", evt.EventId);
        Assert.Contains("req-7", evt.Metadata);
        using var exported = JsonDocument.Parse(evt.ToJson());
        Assert.Equal(404, exported.RootElement.GetProperty("properties").GetProperty("StatusCode").GetInt32());
        Assert.Equal("TestEvent", exported.RootElement.GetProperty("eventName").GetString());
    }

    [Theory]
    [InlineData("Microsoft.EntityFrameworkCore.Database.Command")]
    [InlineData("Microsoft.EntityFrameworkCore.Query")]
    [InlineData("Npgsql.Command")]
    public void Database_success_is_suppressed_and_errors_are_sanitized(string category)
    {
        const string sql = "SELECT secret FROM answers WHERE token='private'";
        Assert.Empty(Format(LogLevel.Information, category, sql));
        string line = Format(LogLevel.Error, category, sql, new SqliteException(sql, 19),
            new() { ["Method"] = sql, ["RequestId"] = "db-request" });
        using var doc = JsonDocument.Parse(line);
        Assert.Equal(19, doc.RootElement.GetProperty("exception").GetProperty("sqliteErrorCode").GetInt32());
        Assert.DoesNotContain("SELECT", line);
        Assert.DoesNotContain("private", line);
        var evt = Assert.IsType<LogEvent>(new ServerLogParser().Parse(line));
        Assert.Equal(LogLevels.Error, evt.Level);
        Assert.Contains("19", evt.Metadata);
        Assert.DoesNotContain("SELECT", evt.ToJson());
    }

    [Fact]
    public void Generic_exception_and_sql_in_structured_properties_cannot_leak()
    {
        var line = Format(LogLevel.Error, "QBank.Http", "Operation failed",
            new InvalidOperationException("SELECT * FROM private_table; password=private-value"),
            new() { ["Path"] = "SELECT private FROM answers", ["RequestId"] = "req-2" });
        Assert.DoesNotContain("private", line);
        Assert.DoesNotContain("SELECT", line);
        Assert.Contains("InvalidOperationException", line);
        Assert.Contains("req-2", line);
        var raw = Format(LogLevel.Information, "Other", "SELECT 1");
        Assert.DoesNotContain("SELECT", raw);
    }

    [Fact]
    public void Legacy_multiline_ef_sql_never_becomes_a_visible_row()
    {
        var parser = new ServerLogParser();
        Assert.Null(parser.Parse("info: Microsoft.EntityFrameworkCore.Database.Command[20101]"));
        Assert.Null(parser.Parse("      Executed DbCommand (3ms) [Parameters=[@p='secret']]"));
        Assert.Null(parser.Parse("      SELECT * FROM answers"));
        Assert.Null(parser.Parse("      WHERE token = 'secret'"));
        var failure = Assert.IsType<LogEvent>(parser.Parse("fail: Microsoft.EntityFrameworkCore.Database.Command[20102]"));
        Assert.Equal(LogLevels.Error, failure.Level);
        Assert.Null(parser.Parse("      Failed executing DbCommand (1ms)"));
        Assert.Null(parser.Parse("      INSERT INTO answers VALUES ('secret')"));
        Assert.Null(parser.Parse("warn: Microsoft.Hosting.Lifetime[1]"));
        Assert.Equal(LogLevels.Warn, parser.Parse("      host warning")!.Level);
        Assert.Null(parser.Parse("SELECT 1"));
        Assert.Equal(LogLevels.Info, parser.Parse("[qbank] server ready")!.Level);
    }

    [Fact]
    public void Older_json_console_does_not_leak_database_query_on_failure()
    {
        var parser = new ServerLogParser();
        Assert.Null(parser.Parse("""{"LogLevel":"Information","Category":"Npgsql.Command","Message":"SELECT * FROM answers"}"""));
        var evt = Assert.IsType<LogEvent>(parser.Parse("""{"LogLevel":"Error","Category":"Npgsql.Command","Message":"SELECT * FROM answers","Exception":"secret"}"""));
        Assert.Equal(LogLevels.Error, evt.Level);
        Assert.DoesNotContain("SELECT", evt.ToJson());
        Assert.DoesNotContain("secret", evt.ToJson());
    }

    [Fact]
    public void Bootstrap_is_a_separate_handoff_not_a_log_and_invalid_rows_are_safe()
    {
        const string setup = "[qbank] 初始密码：synthetic-secret（仅首次打印，可通过配置覆盖）";
        Assert.Equal("synthetic-secret", ServerLogParser.BootstrapSecret(setup));
        Assert.Null(new ServerLogParser().Parse(setup));
        Assert.Null(ServerLogParser.BootstrapSecret("a user message 初始密码：untrusted"));
        var parser = new ServerLogParser(stderr: true);
        Assert.Equal(LogLevels.Error, parser.Parse("legacy runtime error")!.Level);
        Assert.NotNull(parser.Parse("""{"schemaVersion":"bad","message":"legacy"}"""));
    }

    [Fact]
    public async Task Access_log_uses_route_template_not_raw_path_and_query()
    {
        var context = new DefaultHttpContext();
        context.Request.Method = "GET";
        context.Request.Path = "/v1/papers/private-id";
        context.Request.QueryString = new QueryString("?token=private-token");
        context.TraceIdentifier = "request-test";
        context.SetEndpoint(new RouteEndpoint(_ => Task.CompletedTask,
            Microsoft.AspNetCore.Routing.Patterns.RoutePatternFactory.Parse("/v1/papers/{gid}"), 0,
            EndpointMetadataCollection.Empty, "test"));
        var logger = new TestLogger();
        await new StructuredRequestLogMiddleware(c => { c.Response.StatusCode = 404; return Task.CompletedTask; }, logger).InvokeAsync(context);
        Assert.Equal(LogLevel.Warning, logger.Level);
        Assert.Contains("/v1/papers/{gid}", logger.Message);
        Assert.Contains("request-test", logger.Message);
        Assert.DoesNotContain("private-id", logger.Message);
        Assert.DoesNotContain("private-token", logger.Message);
    }

    private sealed class TestLogger : ILogger<StructuredRequestLogMiddleware>
    {
        public LogLevel Level;
        public string Message = "";
        public IDisposable? BeginScope<TState>(TState state) where TState : notnull => null;
        public bool IsEnabled(LogLevel logLevel) => true;
        public void Log<TState>(LogLevel logLevel, EventId eventId, TState state, Exception? exception, Func<TState, Exception?, string> formatter)
        { Level = logLevel; Message = formatter(state, exception); }
    }
}
#endif