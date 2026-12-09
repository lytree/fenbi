using Microsoft.AspNetCore.Routing;

namespace QBank.Server.Http;

/// <summary>
/// 按角色拆分的路由前缀（docs/20、docs/21）。
///
/// 服务端沿用 `/v1/**` 作为唯一实现；客户端与编辑器可以分别使用：
///   - `/v1/editor/**`：题库编辑与预览（题库 / 组 / 卷 / 题 / 讲稿 / 导入 / 检索 / 背诵 / 资源）
///   - `/v1/client/**`：作答与同步（登录 / 设备 / 记录 / 复习 / 收藏 / 同步 / 备份 / AI）
///
/// 两个前缀是运行时生成的别名，指向同一套端点实现，因此旧客户端无需改动，
/// 新客户端也能按角色拆分部署或做网关转发。
/// </summary>
public static class RouteRoles
{
    public const string EditorPrefix = "/v1/editor";
    public const string ClientPrefix = "/v1/client";

    /// <summary>这些是 Server 管理能力，不得生成 /v1/client 别名；裸 /v1 仅保留旧兼容。</summary>
    private static readonly string[] EditorOnlyPaths =
    [
        "/v1/grading/", "/v1/attempts/", "/v1/imports/",
    ];

    public static bool IsEditorOnly(string path) =>
        EditorOnlyPaths.Any(prefix => path.StartsWith(prefix, StringComparison.OrdinalIgnoreCase))
        || path.Contains("/completeness", StringComparison.OrdinalIgnoreCase)
        || path.Contains("/questions/batch", StringComparison.OrdinalIgnoreCase);

    /// <summary>
    /// 在全部端点映射完成后调用：为每个 `/v1/**` 端点补上编辑器与客户端两个角色别名。
    /// 这里使用 RouteEndpoint 的 RequestDelegate 复制端点，避免改动 60+ 处硬编码路径。
    /// </summary>
    public static WebApplication MapRoleAliases(this WebApplication app)
    {
        var endpoints = ((IEndpointRouteBuilder)app).DataSources
            .SelectMany(source => source.Endpoints)
            .OfType<RouteEndpoint>()
            .ToList();

        foreach (var endpoint in endpoints)
        {
            var pattern = endpoint.RoutePattern.RawText;
            if (string.IsNullOrEmpty(pattern)) continue;
            if (!pattern.StartsWith("/v1/", StringComparison.OrdinalIgnoreCase)) continue;
            if (pattern.StartsWith(EditorPrefix + "/", StringComparison.OrdinalIgnoreCase)
                || pattern.StartsWith(ClientPrefix + "/", StringComparison.OrdinalIgnoreCase))
            {
                continue;
            }

            var handler = endpoint.RequestDelegate;
            if (handler is null) continue;
            var suffix = pattern[3..]; // "/v1" 之后的路径，保留开头的 "/"
            var methods = endpoint.Metadata.GetMetadata<HttpMethodMetadata>()?.HttpMethods
                ?? new[] { "GET", "POST", "PUT", "DELETE", "PATCH", "OPTIONS", "HEAD" };

            foreach (var prefix in new[] { EditorPrefix, ClientPrefix })
            {
                if (prefix == ClientPrefix && IsEditorOnly(pattern)) continue;
                app.MapMethods(prefix + suffix, methods, handler);
            }
        }

        return app;
    }
}
