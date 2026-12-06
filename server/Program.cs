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

// 学生只允许设备登记、修改本人密码和作答记录上行；其余写操作统一拒绝。
// 角色/班级/对象级权限仍由各端点继续校验。
app.Use(async (ctx, next) =>
{
    if (HttpMethods.IsGet(ctx.Request.Method) || HttpMethods.IsHead(ctx.Request.Method)
        || HttpMethods.IsOptions(ctx.Request.Method) || !ctx.Request.Path.StartsWithSegments("/v1"))
    {
        await next();
        return;
    }
    var path = ctx.Request.Path.Value ?? "";
    if (path is "/v1/auth/login" or "/v1/auth/password" or "/v1/sync/push" or "/v1/devices")
    {
        await next();
        return;
    }
    var db = ctx.RequestServices.GetRequiredService<QBankDbContext>();
    var account = await Api.Auth(ctx.Request, db, Api.Now());
    if (account is { Role: "student" })
    {
        await Api.Error(403, "FORBIDDEN", "学生账号只能同步作答记录").ExecuteAsync(ctx);
        return;
    }
    await next();
});

app.MapAuthEndpoints();
app.MapDeviceEndpoints();
app.MapLibraryEndpoints();
app.MapPaperEndpoints();
app.MapQuestionEndpoints();
app.MapLessonEndpoints();
app.MapSearchEndpoints();
app.MapDedupeEndpoints();
app.MapImportEndpoints();
app.MapAiEndpoints();
app.MapRecordEndpoints();
app.MapManagementEndpoints();
app.MapAuditEndpoints();
app.MapMcpEndpoints();
app.MapBackupEndpoints();
app.MapSyncEndpoints();
app.MapFileEndpoints();

app.Run();

public partial class Program { }
