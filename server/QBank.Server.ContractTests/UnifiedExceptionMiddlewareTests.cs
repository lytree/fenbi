#if QBANK_CONTRACT_TESTS
using System.Text.Json;
using Microsoft.AspNetCore.Http;
using Microsoft.Extensions.Logging.Abstractions;
using QBank.Server.Contracts;
using QBank.Server.Http;
using Xunit;

namespace QBank.Server.ContractTests;

/// <summary>统一异常出口：500 不回内部消息，只回固定文案 + requestId；已知 400 才给字段。</summary>
public sealed class UnifiedExceptionMiddlewareTests
{
    private static DefaultHttpContext Context()
    {
        var context = new DefaultHttpContext();
        context.TraceIdentifier = "req-test-1";
        context.Response.Body = new MemoryStream();
        return context;
    }

    private static async Task<JsonDocument> BodyAsync(HttpContext context)
    {
        context.Response.Body.Position = 0;
        using var reader = new StreamReader(context.Response.Body);
        var text = await reader.ReadToEndAsync();
        return JsonDocument.Parse(text);
    }

    [Fact]
    public async Task Internal_exception_returns_generic_500_without_message()
    {
        var context = Context();
        context.Response.Headers["Access-Control-Allow-Origin"] = "*";
        var exception = new InvalidOperationException(
            "SQLite Error 1: no such table 'answers'; token=Bearer secret-token; path=C:\\data\\qbank.sqlite");

        await UnifiedExceptionMiddleware.WriteAsync(context, exception, "req-test-1");

        Assert.Equal(500, context.Response.StatusCode);
        Assert.Equal("*", context.Response.Headers["Access-Control-Allow-Origin"].ToString());
        Assert.Equal("req-test-1", context.Response.Headers["X-Request-Id"].ToString());
        using var doc = await BodyAsync(context);
        var error = doc.RootElement.GetProperty("error");
        Assert.Equal("INTERNAL", error.GetProperty("code").GetString());
        Assert.Equal("服务器内部错误，请稍后重试", error.GetProperty("message").GetString());
        Assert.Equal("req-test-1", error.GetProperty("details").GetProperty("requestId").GetString());
        var raw = doc.RootElement.GetRawText();
        Assert.DoesNotContain("no such table", raw);
        Assert.DoesNotContain("secret-token", raw);
        Assert.DoesNotContain("qbank.sqlite", raw);
    }

    [Fact]
    public async Task Middleware_catches_unhandled_exception_and_writes_json()
    {
        var context = Context();
        var middleware = new UnifiedExceptionMiddleware(
            _ => throw new InvalidOperationException("内部实现细节：SELECT * FROM secrets"),
            NullLogger<UnifiedExceptionMiddleware>.Instance);

        await middleware.InvokeAsync(context);

        Assert.Equal(500, context.Response.StatusCode);
        using var doc = await BodyAsync(context);
        Assert.Equal("INTERNAL", doc.RootElement.GetProperty("error").GetProperty("code").GetString());
        Assert.DoesNotContain("SELECT", doc.RootElement.GetRawText());
    }

    [Fact]
    public async Task Client_cancellation_is_not_reported_as_500()
    {
        var context = Context();
        context.RequestAborted = new CancellationToken(canceled: true);
        var middleware = new UnifiedExceptionMiddleware(
            _ => throw new OperationCanceledException(),
            NullLogger<UnifiedExceptionMiddleware>.Instance);

        await middleware.InvokeAsync(context);

        Assert.Equal(499, context.Response.StatusCode);
        Assert.Equal(0, context.Response.Body.Length);
    }

    [Fact]
    public async Task Contract_validation_returns_400_with_field_only()
    {
        var context = Context();

        await UnifiedExceptionMiddleware.WriteAsync(context, new ContractValidationException("settings.durationMin", "must be positive"), "req-test-1");

        Assert.Equal(400, context.Response.StatusCode);
        using var doc = await BodyAsync(context);
        var error = doc.RootElement.GetProperty("error");
        Assert.Equal("VALIDATION_FAILED", error.GetProperty("code").GetString());
        Assert.Equal("settings.durationMin", error.GetProperty("details").GetProperty("field").GetString());
        Assert.DoesNotContain("must be positive", doc.RootElement.GetRawText());
    }

}
#endif
