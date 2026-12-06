using Microsoft.AspNetCore.StaticFiles;

namespace QBank.Server.Http;

/// <summary>
/// 把 Web 客户端构建产物挂到 `/web`：
/// 中心服务端与 QBank.Web 本地服务共用同一套静态托管规则，
/// 浏览器打开 `/web/` 即可使用，刷新与相对资源路径都能命中。
/// </summary>
public static class WebEditorHost
{
    public static WebApplication UseWebEditor(this WebApplication app, string? editorRoot = null)
    {
        var webRoot = app.Environment.WebRootPath
            ?? Path.Combine(app.Environment.ContentRootPath, "wwwroot");
        var root = Path.GetFullPath(editorRoot ?? Path.Combine(webRoot, "editor"));
        if (!Directory.Exists(root)) return app;

        var contentTypes = new FileExtensionContentTypeProvider();
        var rootPrefix = root + Path.DirectorySeparatorChar;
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
            var full = Path.GetFullPath(Path.Combine(root, relative.Replace('\\', '/')));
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
        return app;
    }
}
