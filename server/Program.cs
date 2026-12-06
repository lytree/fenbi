using Microsoft.Data.Sqlite;
using Microsoft.EntityFrameworkCore;
using QBank.Server.Http;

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

// ---------------------------------------------------------------- Web 客户端托管
// 构建产物默认在 wwwroot/editor；QBank.Web 会传入自己的 dist 目录。
app.UseWebEditor();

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

// 客户端 / 编辑器路由别名：/v1/client/** 与 /v1/editor/**（保留原 /v1/**）。
app.MapRoleAliases();

app.Run();

public partial class Program { }
