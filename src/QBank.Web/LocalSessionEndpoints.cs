using System.Net;
using Microsoft.EntityFrameworkCore;

namespace QBank.Web;

/// <summary>
/// 本地 Web / 桌面宿主的自动会话。仅接受回环来源，中心 Server 不注册此端点。
/// 令牌只在响应正文返回，不写日志。
/// </summary>
public static class LocalSessionEndpoints
{
    public static IEndpointRouteBuilder MapLocalSessionEndpoints(this IEndpointRouteBuilder app)
    {
        app.MapGet("/v1/client/local-session", async (
            HttpContext context, QBankDbContext db) =>
        {
            var remote = context.Connection.RemoteIpAddress;
            if (remote is null || !IsLoopback(remote))
            {
                return Results.NotFound();
            }

            // 跨域脚本不应读取本机自动令牌；响应仍由现有异常中间件统一处理。
            context.Response.Headers.Remove("access-control-allow-origin");

            var account = await db.Accounts.AsNoTracking()
                .OrderBy(a => a.CreatedAt)
                .ThenBy(a => a.Id)
                .FirstOrDefaultAsync();
            if (account is null)
            {
                return Api.Error(404, "NOT_FOUND", "本地账号尚未初始化");
            }

            var issued = await Accounts.IssueTokenAsync(db, account.Id, Api.Now());
            return Results.Json(new
            {
                accessToken = issued.AccessToken,
                expiresAt = issued.ExpiresAt,
                identifier = account.Identifier,
                localSpaceId = account.Id,
                accountId = account.Id,
            });
        });

        return app;
    }

    private static bool IsLoopback(IPAddress address)
    {
        if (IPAddress.IsLoopback(address)) return true;
        return address.IsIPv4MappedToIPv6 && IPAddress.IsLoopback(address.MapToIPv4());
    }
}
