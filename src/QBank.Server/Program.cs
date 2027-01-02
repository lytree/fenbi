using Microsoft.AspNetCore.Http.Features;
using Microsoft.EntityFrameworkCore;
using QBank.Server.Http;
using QBank.Rendering;

var builder = WebApplication.CreateBuilder(args);
ImplementedFeatureDefaults.Apply(builder.Configuration);
StructuredLogging.Configure(builder.Logging);
var dbPath = builder.Configuration["Db:Path"]
    ?? Environment.GetEnvironmentVariable("QBANK_DB")
    ?? "data/qbank.sqlite";
var backupPath = builder.Configuration["Backup:Output"];
var mediaPath = builder.Configuration["Files:Path"]
    ?? Path.Combine(Path.GetDirectoryName(Path.GetFullPath(dbPath)) ?? ".", "media");
// 池化 DbContext：导入 / 同步这类高频短请求不再反复构造模型与 ChangeTracker。
// 连接级 PRAGMA 由拦截器统一设置（journal_size_limit / wal_autocheckpoint / busy_timeout），
// 只在启动时对一条连接跑 PRAGMA 是无效的 —— EF 每条新连接都是默认值。
builder.Services.AddDbContextPool<QBankDbContext>(
    options => DatabaseSetup.Configure(options, builder.Configuration["Db:Provider"],
        builder.Configuration["Db:ConnectionString"], dbPath, backupPath is not null),
    poolSize: 8);
builder.Services.AddSingleton(_ => new MediaStore(mediaPath));
builder.Services.AddHttpClient("grading-ai").ConfigurePrimaryHttpMessageHandler(()=>new HttpClientHandler{AllowAutoRedirect=false});
builder.Services.AddHttpClient("visual-model", client=>client.Timeout=TimeSpan.FromSeconds(20)).ConfigurePrimaryHttpMessageHandler(()=>new HttpClientHandler{AllowAutoRedirect=false,UseProxy=false});
builder.Services.AddHostedService<AiGradingWorker>();
builder.Services.AddHostedService<EssayAttemptExpiryWorker>();
builder.Services.AddHostedService<MathTimedExpiryWorker>();
// 题库导入 / 媒体上传不限制 multipart 体积（请求体上限在下面一并放开）。
builder.Services.Configure<FormOptions>(options => options.MultipartBodyLengthLimit = long.MaxValue);
// 局域网自动发现：UDP 48787 应答探测包 + mDNS 广告 _qbank._tcp.local，
// 前者给客户端一条最短路，后者让 dns-sd / Avahi / Bonjour 这类工具也能看到服务端。
builder.Services.AddHostedService<DiscoveryService>();
builder.Services.AddHostedService<MdnsAdvertiserService>();
builder.Services.AddQBankRendering(builder.Configuration, Path.GetDirectoryName(Path.GetFullPath(dbPath)));
// 不限制请求体：管理端导入题库 / 试卷包 / 媒体时不希望被体积卡住；
// 各写接口仍按自己的 JSON 上限做校验。
builder.WebHost.ConfigureKestrel(options => options.Limits.MaxRequestBodySize = null);
var app = builder.Build();

try
{
    using (var scope = app.Services.CreateScope())
    {
        var db = scope.ServiceProvider.GetRequiredService<QBankDbContext>();
        if (backupPath is not null)
        {
            await FullBackup.CreateAsync(db, mediaPath, backupPath, builder.Configuration["Backup:PgDump"] ?? "pg_dump");
            app.Logger.LogInformation(new EventId(1001, "BackupCompleted"), "全量备份完成");
            return;
        }
        if (db.Database.IsSqlite()) Directory.CreateDirectory(Path.GetDirectoryName(Path.GetFullPath(dbPath))!);
        DatabaseSetup.Initialize(db);
        var bootstrap = await Accounts.EnsureBootstrapAdminAsync(db, builder.Configuration, Api.Now());
        if (bootstrap is { } created)
        {
            app.Logger.LogInformation(new EventId(1002, "BootstrapAdminCreated"), "已创建初始化管理员");
            if (created.Generated)
            {
                Console.WriteLine($"[qbank] 初始密码：{created.Password}（仅本次打印，请立即配置 QBANK_ADMIN_PASSWORD）");
            }
        }
    }

}
catch (Exception ex)
{
    app.Logger.LogCritical(new EventId(1003, "StartupFailed"), ex, "服务初始化失败");
    Environment.ExitCode = 1;
    return;
}

app.UseMiddleware<StructuredRequestLogMiddleware>();

// CORS：Web 编辑器可以跨域只读
app.Use(async (ctx, next) =>
{
    ctx.Response.Headers["access-control-allow-origin"] = "*";
    ctx.Response.Headers["access-control-allow-headers"] = "authorization, content-type, x-qbank-manifest, x-qbank-device, idempotency-key";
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

// 渲染可用性只报能力与版本，不暴露工具路径或配置（docs/25 FR-2.5）：
// 缺 RaTeX / Typst 时公式和导出会失败，但题库 CRUD、登录与同步照常，健康检查能看出来。
// app / name / version 同时是自动发现的校验依据：客户端连上后用 /healthz 确认对端是本项目。
app.MapGet("/healthz", (IFormulaRenderer formula, IPaperLayoutRenderer paper) => Results.Json(new
{
    ok = true,
    app = "qbank",
    name = Environment.MachineName,
    version = typeof(Program).Assembly.GetName().Version?.ToString(3) ?? "0.0.0",
    rendering = new
    {
        formula = formula.IsAvailable,
        paper = paper.IsAvailable,
        renderer = $"{FormulaContract.RendererName}@{FormulaContract.RendererVersion}",
        template = PaperRenderModel.CurrentTemplateVersion,
    },
}));

// 限流：读 600/min、写 120/min、sync push 60/min、检索 60/min（docs/21 §13）。
// 放在端点映射之前、鉴权之前：未登录的暴力请求同样按来源 IP 计数。
app.Use(async (ctx, next) =>
{
    var path = ctx.Request.Path;
    if (!path.StartsWithSegments("/v1") && !path.StartsWithSegments("/v2") && !path.StartsWithSegments("/mcp"))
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

app.MapClientEndpoints();
app.MapEditorEndpoints();

// 客户端 / 编辑器路由别名：/v1/client/** 与 /v1/editor/**（保留原 /v1/**）。
app.MapRoleAliases();

try { app.Run(); }
catch (Exception ex)
{
    app.Logger.LogCritical(new EventId(1004, "HostFailed"), ex, "服务运行失败");
    Environment.ExitCode = 1;
}

public partial class Program { }
