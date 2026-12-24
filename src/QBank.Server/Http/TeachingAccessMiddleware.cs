using QBank.Server.Data;
namespace QBank.Server.Http;

// Teaching restrictions apply to legacy and role-prefixed routes alike.
public sealed class TeachingAccessMiddleware(RequestDelegate next)
{
    public async Task InvokeAsync(HttpContext ctx, QBankDbContext db)
    {
        var path = ctx.Request.Path.Value?.ToLowerInvariant() ?? "";
        if (!(path.StartsWith("/v1/") || path.StartsWith("/v2/") || path.StartsWith("/mcp"))) { await next(ctx); return; }
        if (path is "/v1/auth/login" or "/v1/client/auth/login" or "/v1/editor/auth/login") { await next(ctx); return; }
        var account = await Api.Auth(ctx.Request, db, Api.Now());
        if (account is null || !account.IsStudent()) { await next(ctx); return; }
        var read = HttpMethods.IsGet(ctx.Request.Method) || HttpMethods.IsHead(ctx.Request.Method);
        var normalized = path.Replace("/v1/client/", "/v1/").Replace("/v2/client/", "/v2/");
        bool allow = !path.StartsWith("/v1/editor/") && !path.StartsWith("/v2/editor/") && !path.StartsWith("/mcp") &&
            (read ? (normalized == "/v1/me" || normalized == "/v2/catalog" ||
                new[] {"/v1/libraries", "/v1/sets", "/v1/papers", "/v1/questions", "/v1/search", "/v1/lessons", "/v1/content/versions", "/v1/records", "/v1/sync", "/v1/files", "/v1/rendering", "/v1/devices", "/v1/learning-clients", "/v1/review", "/v2/papers", "/v2/materials", "/v1/recite"}.Any(p => normalized == p || normalized.StartsWith(p + "/")))
            : normalized is "/v1/auth/password" or "/v1/sync/push" or "/v1/devices" or "/v1/rendering/formulas" ||
                (HttpMethods.IsPut(ctx.Request.Method) && normalized.StartsWith("/v1/learning-clients/")) ||
                (HttpMethods.IsPost(ctx.Request.Method) && normalized.StartsWith("/v1/papers/") && normalized.EndsWith("/exports")));
        if (read && (normalized.Contains("/versions/") || normalized.EndsWith("/versions") || normalized.Contains("/completeness") || normalized.Contains("/grading") || normalized.Contains("/annotations"))) allow = normalized == "/v1/content/versions";
        if (allow) { await next(ctx); return; }
        await Api.Error(403,"FORBIDDEN","学生账号只能使用学习与作答同步功能").ExecuteAsync(ctx);
    }
}
