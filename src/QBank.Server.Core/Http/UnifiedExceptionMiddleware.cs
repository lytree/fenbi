namespace QBank.Server.Http;

/// <summary>
/// 统一兜底异常处理（docs/21 §13）。
///
/// 目标：任何未处理异常都只返回固定的 <c>{ error: { code, message, details } }</c>，
/// 不把异常消息、SQL、文件路径、上游地址或请求正文带回客户端；排障靠 requestId + 服务端日志。
/// 已知的 400 契约/JSON 错误保留可定位字段，但同样不回传底层异常文本。
/// </summary>
public sealed class UnifiedExceptionMiddleware
{
    private readonly RequestDelegate _next;
    private readonly ILogger<UnifiedExceptionMiddleware> _logger;

    public UnifiedExceptionMiddleware(RequestDelegate next, ILogger<UnifiedExceptionMiddleware> logger)
    {
        _next = next;
        _logger = logger;
    }

    public async Task InvokeAsync(HttpContext context)
    {
        try
        {
            await _next(context);
        }
        catch (OperationCanceledException) when (context.RequestAborted.IsCancellationRequested)
        {
            // 客户端已断开：不再写 500，避免日志里出现误导性的服务端故障。
            _logger.LogDebug(
                "请求已取消 requestId={RequestId} method={Method} route={Route}",
                context.TraceIdentifier, context.Request.Method, StructuredLogging.Route(context));
            if (!context.Response.HasStarted) context.Response.StatusCode = 499;
        }
        catch (Exception ex)
        {
            _logger.LogError(
                ex,
                "未处理异常 requestId={RequestId} method={Method} route={Route}",
                context.TraceIdentifier, context.Request.Method, StructuredLogging.Route(context));
            if (context.Response.HasStarted)
            {
                // 响应头已发出，无法改成 JSON；只能记录并结束，避免二次写响应。
                return;
            }
            await WriteAsync(context, ex, context.TraceIdentifier);
        }
    }

    /// <summary>
    /// 写统一的错误响应；异常文本只进日志，不进响应。测试直接调用这一入口校验脱敏。
    /// </summary>
    public static async Task WriteAsync(HttpContext context, Exception exception, string requestId)
    {
        var (status, code, message) = exception switch
        {
            BadHttpRequestException bad => (bad.StatusCode,
                bad.StatusCode == StatusCodes.Status413PayloadTooLarge ? "PAYLOAD_TOO_LARGE" : "BAD_REQUEST",
                bad.StatusCode == StatusCodes.Status413PayloadTooLarge ? "请求体过大" : "请求格式不正确"),
            ContractValidationException => (StatusCodes.Status400BadRequest, "VALIDATION_FAILED", "请求参数不符合契约"),
            System.Text.Json.JsonException => (StatusCodes.Status400BadRequest, "BAD_REQUEST", "请求 JSON 格式不正确"),
            _ => (StatusCodes.Status500InternalServerError, "INTERNAL", "服务器内部错误，请稍后重试"),
        };
        var field = exception is ContractValidationException validation ? validation.Field : null;

        // 不清空响应头：CORS 中间件已写入的 Access-Control-* 需要保留在 500 上。
        context.Response.StatusCode = status;
        context.Response.ContentType = "application/json; charset=utf-8";
        context.Response.ContentLength = null;
        context.Response.Headers["X-Request-Id"] = requestId;
        await context.Response.WriteAsJsonAsync(new
        {
            error = new
            {
                code,
                message,
                details = new { requestId, field },
            },
        });
    }
}
