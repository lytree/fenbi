using Microsoft.Data.Sqlite;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Configuration;
using QBank.Server.Http;
using QBank.Rendering;

namespace QBank.Web;

/// <summary>
/// Web 客户端本地服务的启动装配。命令行（Program.cs）与桌面端（Wails.Net）
/// 共用同一套装配，只是数据库 / 静态资源路径与监听地址由调用方覆盖。
/// </summary>
public static class WebClientApp
{
    public static WebApplication Build(string[] args, IDictionary<string, string?>? overrides = null)
    {
        var builder = WebApplication.CreateBuilder(args);
        ImplementedFeatureDefaults.Apply(builder.Configuration);
        StructuredLogging.Configure(builder.Logging);
        if (overrides is { Count: > 0 })
        {
            builder.Configuration.AddInMemoryCollection(overrides);
        }

        var root = builder.Environment.ContentRootPath;

        var dbPath = builder.Configuration["Db:Path"]
            ?? Environment.GetEnvironmentVariable("QBANK_WEB_DB")
            ?? "data/web-client.sqlite";
        if (!Path.IsPathRooted(dbPath)) dbPath = Path.GetFullPath(Path.Combine(root, dbPath));

        // 默认从数据库所在目录查找媒体。显式指定的相对路径仍以应用内容根目录为基准。
        var mediaPath = builder.Configuration["Files:Path"]
            ?? Path.Combine(Path.GetDirectoryName(dbPath) ?? root, "media");
        if (!Path.IsPathRooted(mediaPath)) mediaPath = Path.GetFullPath(Path.Combine(root, mediaPath));

        var assetsPath = builder.Configuration["Web:Assets"] ?? "../../frontend/dist";
        if (!Path.IsPathRooted(assetsPath)) assetsPath = Path.GetFullPath(Path.Combine(root, assetsPath));

        var connectionString = new SqliteConnectionStringBuilder { DataSource = dbPath }.ToString();
        builder.Services.AddDbContext<QBankDbContext>(options =>
            options.UseSqlite(connectionString).AddInterceptors(new SqlitePragmaInterceptor()));
        builder.Services.AddSingleton(new MediaStore(mediaPath));
        builder.Services.AddHttpClient("grading-ai").ConfigurePrimaryHttpMessageHandler(()=>new HttpClientHandler{AllowAutoRedirect=false});
        builder.Services.AddHttpClient("visual-model", client=>client.Timeout=TimeSpan.FromSeconds(20)).ConfigurePrimaryHttpMessageHandler(()=>new HttpClientHandler{AllowAutoRedirect=false,UseProxy=false});
        builder.Services.AddHostedService<AiGradingWorker>();
        builder.Services.AddHostedService<EssayAttemptExpiryWorker>();
        builder.Services.AddHostedService<MathTimedExpiryWorker>();
        builder.Services.AddQBankRendering(builder.Configuration, Path.GetDirectoryName(dbPath));
        builder.WebHost.ConfigureKestrel(options => options.Limits.MaxRequestBodySize = Api.MaxZipBytes);
        var app = builder.Build();

        using (var scope = app.Services.CreateScope())
        {
            var dir = Path.GetDirectoryName(dbPath);
            if (!string.IsNullOrEmpty(dir)) Directory.CreateDirectory(dir);
            Directory.CreateDirectory(mediaPath);
            var db = scope.ServiceProvider.GetRequiredService<QBankDbContext>();
            DatabaseSetup.Initialize(db);
            var bootstrap = Accounts.EnsureBootstrapAdminAsync(db, builder.Configuration, Api.Now())
                .GetAwaiter().GetResult();
            if (bootstrap is { } created)
            {
                app.Logger.LogInformation(new EventId(1002, "BootstrapAdminCreated"), "已创建本地初始化管理员");
                if (created.Generated)
                {
                    Console.WriteLine($"[qbank-web] 初始密码：{created.Password}（仅本次打印，请立即配置 QBANK_ADMIN_PASSWORD）");
                    var credentialFile = Path.Combine(Path.GetDirectoryName(dbPath) ?? root, "local-admin.txt");
                    File.WriteAllText(credentialFile,
                        $"identifier={created.Identifier}\npassword={created.Password}\n");
                    app.Logger.LogInformation("已写入本地初始化凭据文件");
                }
            }
        }

        // 与中心服务端一致的 CORS 与统一异常出口。
        app.Use(async (ctx, next) =>
        {
            if(ctx.Request.Path=="/v1/library-package" &&
                ctx.Features.Get<Microsoft.AspNetCore.Http.Features.IHttpMaxRequestBodySizeFeature>() is {IsReadOnly:false} limit)
                limit.MaxRequestBodySize=1024L*1024*1024+10485760;
            await next();
        });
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
        app.UseMiddleware<StructuredRequestLogMiddleware>();
        app.UseMiddleware<UnifiedExceptionMiddleware>();

        // 与中心 Server 同一口径：本地宿主也报告渲染可用性，缺工具时公式/导出降级但题库照常。
        app.MapGet("/healthz", (IFormulaRenderer formula, IPaperLayoutRenderer paper) => Results.Json(new
        {
            ok = true,
            mode = "web-client",
            rendering = new
            {
                formula = formula.IsAvailable,
                paper = paper.IsAvailable,
                renderer = $"{FormulaContract.RendererName}@{FormulaContract.RendererVersion}",
                template = PaperRenderModel.CurrentTemplateVersion,
            },
        }));

        // 限流口径与中心服务端一致，避免本地服务被脚本刷爆。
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
                await Api.Error(429, "RATE_LIMITED", "请求过于频繁，请稍后再试", new { retryAfterSec, rule })
                    .ExecuteAsync(ctx);
                return;
            }
            await next();
        });

        // Web 客户端静态资源：默认 frontend/dist，浏览器打开 /web/。
        app.UseWebEditor(assetsPath);

        app.MapClientEndpoints();
        app.MapEditorEndpoints();

        // 仅本地 Web / 桌面宿主提供回环自动会话；中心 Server 不映射。
        app.MapLocalSessionEndpoints();



        // 客户端 / 编辑器路由别名：/v1/client/** 与 /v1/editor/**。
        app.MapRoleAliases();

        return app;
    }
}
