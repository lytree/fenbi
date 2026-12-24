using Microsoft.AspNetCore.StaticFiles;

namespace QBank.Server.Http;

/// <summary>
/// 把同一套 Web 构建产物挂到 `/web` 与 `/client`：
/// `/web/` 是编辑器，`/client/` 是学习端；学习端资源仍使用 `/web/assets`。
/// 中心服务端与 QBank.Web 本地服务共用这些规则。
/// </summary>
public static class WebEditorHost
{
    public static WebApplication UseWebEditor(this WebApplication app, string? editorRoot = null)
    {
        var webRoot = app.Environment.WebRootPath
            ?? Path.Combine(app.Environment.ContentRootPath, "wwwroot");
        var root = Path.GetFullPath(editorRoot ?? Path.Combine(webRoot, "editor"));
        // 允许只运行 API。目录检查只在注册中间件时执行，首次补齐前端目录后需要重启服务。
        if (!Directory.Exists(root)) return app;

        var contentTypes = new FileExtensionContentTypeProvider();
        // 保留目录分隔符，避免规范化后的同级目录（如 editor-old）也匹配 editor 前缀。
        var rootPrefix = root + Path.DirectorySeparatorChar;
        app.Use(async (ctx, next) =>
        {
            var requestPath = ctx.Request.Path;
            var isWeb = requestPath.StartsWithSegments("/web");
            var isClient = requestPath.StartsWithSegments("/client");
            if (!isWeb && !isClient)
            {
                await next();
                return;
            }

            if (requestPath == "/web")
            {
                ctx.Response.Redirect("/web/");
                return;
            }
            if (requestPath == "/client")
            {
                ctx.Response.Redirect("/client/");
                return;
            }

            // /web/** 沿用原路径；/client/ 与 /client/index.html 使用 client.html，
            // 其余 /client 路径不映射为静态资源或 SPA 回退。
            string relative;
            if (isClient)
            {
                if (requestPath.Value is "/client/" or "/client/index.html")
                {
                    relative = "client.html";
                }
                else
                {
                    await next();
                    return;
                }
            }
            else
            {
                relative = requestPath.Value!.Substring("/web".Length).TrimStart('/');
                if (relative.Length == 0) relative = "index.html";
            }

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
