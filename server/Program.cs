using Microsoft.Data.Sqlite;
using Microsoft.EntityFrameworkCore;
using Microsoft.AspNetCore.StaticFiles;

var builder = WebApplication.CreateBuilder(args);
var dbPath = builder.Configuration["Db:Path"]
    ?? Environment.GetEnvironmentVariable("QBANK_DB")
    ?? "data/qbank.sqlite";
var connectionString = new SqliteConnectionStringBuilder { DataSource = dbPath }.ToString();
var mediaPath = builder.Configuration["Files:Path"]
    ?? Path.Combine(Path.GetDirectoryName(Path.GetFullPath(dbPath)) ?? ".", "media");
builder.Services.AddDbContext<QBankDbContext>(options => options.UseSqlite(connectionString));
builder.Services.AddSingleton(new MediaStore(mediaPath));
builder.WebHost.ConfigureKestrel(options => options.Limits.MaxRequestBodySize = Api.MaxZipBytes);
var app = builder.Build();

using (var scope = app.Services.CreateScope())
{
    var dir = Path.GetDirectoryName(Path.GetFullPath(dbPath));
    if (!string.IsNullOrEmpty(dir)) Directory.CreateDirectory(dir);
    var db = scope.ServiceProvider.GetRequiredService<QBankDbContext>();
    db.Database.EnsureCreated();
    db.EnsureExtraSchema();
    db.EnsureRecordSessionColumns();
    db.EnsurePaperMetadataColumns();
    db.Database.ExecuteSqlRaw("PRAGMA journal_mode = WAL;");
    var bootstrap = await Accounts.EnsureBootstrapAdminAsync(db, builder.Configuration, Api.Now());
    if (bootstrap is { } created)
    {
        Console.WriteLine($"[qbank] 已创建管理员 {created.Identifier}");
        if (created.Generated)
        {
            Console.WriteLine($"[qbank] 初始密码：{created.Password}（仅本次打印，请立即配置 QBANK_ADMIN_PASSWORD）");
        }
    }
}

// CORS：Web 编辑器可以跨域只读
app.Use(async (ctx, next) =>
{
    ctx.Response.Headers["access-control-allow-origin"] = "*";
    ctx.Response.Headers["access-control-allow-headers"] = "authorization, content-type, x-qbank-manifest, x-qbank-device";
    ctx.Response.Headers["access-control-allow-methods"] = "GET, POST, PUT, DELETE, OPTIONS";
    if (HttpMethods.IsOptions(ctx.Request.Method))
    {
        ctx.Response.StatusCode = StatusCodes.Status204NoContent;
        return;
    }
    await next();
});

// 统一兜底异常：500 只回固定文案 + requestId，内部异常/上游消息只进服务端日志。
// 放在 CORS 之后，错误响应仍带跨域头；放在限流与所有端点之前，覆盖整个 /v1 与 /mcp。
app.UseMiddleware<UnifiedExceptionMiddleware>();

app.MapGet("/healthz", () => Results.Json(new { ok = true }));

// 限流：读 600/min、写 120/min、sync push 60/min、检索 60/min（docs/21 §13）。
// 放在端点映射之前、鉴权之前：未登录的暴力请求同样按来源 IP 计数。
app.Use(async (ctx, next) =>
{
    var path = ctx.Request.Path;
    if (!path.StartsWithSegments("/v1") && !path.StartsWithSegments("/mcp"))
    {
        await next();
        return;
    }
    if (!RateLimits.TryAcquire(ctx.Request, Api.Now(), out var retryAfterSec, out var rule))
    {
        ctx.Response.Headers["Retry-After"] = retryAfterSec.ToString();
        await Api.Error(429, "RATE_LIMITED", "请求过于频繁，请稍后再试", new
        {
            retryAfterSec,
            rule,
        }).ExecuteAsync(ctx);
        return;
    }
    await next();
});

// ---------------------------------------------------------------- Web 编辑器托管
// 题目编辑已从手机端搬到服务器：构建产物在 wwwroot/editor，浏览器打开 /web/ 即可编辑。
var webRoot = app.Environment.WebRootPath
    ?? Path.Combine(app.Environment.ContentRootPath, "wwwroot");
var editorRoot = Path.GetFullPath(Path.Combine(webRoot, "editor"));
if (Directory.Exists(editorRoot))
{
    var contentTypes = new FileExtensionContentTypeProvider();
    var rootPrefix = editorRoot + Path.DirectorySeparatorChar;
    app.Use(async (ctx, next) =>
    {
        var requestPath = ctx.Request.Path;
        if (!requestPath.StartsWithSegments("/web"))
        {
            await next();
            return;
        }
        if (requestPath == "/web")
        {
            ctx.Response.Redirect("/web/");
            return;
        }
        var relative = requestPath.Value!.Substring("/web".Length).TrimStart('/');
        if (relative.Length == 0) relative = "index.html";
        var full = Path.GetFullPath(Path.Combine(editorRoot, relative.Replace('\\', '/')));
        if (!full.StartsWith(rootPrefix, StringComparison.Ordinal) || !File.Exists(full))
        {
            ctx.Response.StatusCode = StatusCodes.Status404NotFound;
            return;
        }
        ctx.Response.ContentType = contentTypes.TryGetContentType(full, out var contentType)
            ? contentType
            : "application/octet-stream";
        await ctx.Response.SendFileAsync(full);
    });
    app.MapGet("/", () => Results.Redirect("/web/"));
}

app.MapAuthEndpoints();
app.MapDeviceEndpoints();
app.MapLibraryEndpoints();
app.MapPaperEndpoints();
app.MapQuestionEndpoints();
app.MapLessonEndpoints();
app.MapSearchEndpoints();
app.MapDedupeEndpoints();
app.MapImportEndpoints();
app.MapReciteEndpoints();
app.MapAiEndpoints();
app.MapRecordEndpoints();
app.MapReviewEndpoints();
app.MapAuditEndpoints();
app.MapMcpEndpoints();
app.MapBackupEndpoints();
app.MapSyncEndpoints();
app.MapFileEndpoints();

app.Run();

public partial class Program { }
