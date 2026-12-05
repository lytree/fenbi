using Microsoft.EntityFrameworkCore;

namespace QBank.Server.Endpoints.Support;

/// <summary>操作审计（docs/21 第 13 节）：只读，仅返回当前账号的元数据。</summary>
public static class AuditEndpoints
{
    public static IEndpointRouteBuilder MapAuditEndpoints(this IEndpointRouteBuilder app)
    {
        app.MapGet("/v1/audit", async (HttpRequest request, QBankDbContext db,
            long? cursor, int? limit, string? entity, string? action) =>
        {
            var account = await Api.Auth(request, db, Api.Now());
            if (account is null) return Api.Unauthorized();
            var from = cursor ?? 0;
            var take = Math.Clamp(limit ?? 100, 1, 500);

            var query = db.AuditLogs.AsNoTracking()
                .Where(a => a.AccountId == account.Id && a.Id > from);
            if (entity is { Length: > 0 }) query = query.Where(a => a.Entity == entity);
            if (action is { Length: > 0 }) query = query.Where(a => a.Action == action);

            var rows = await query.OrderBy(a => a.Id).Take(take).ToListAsync();
            var items = rows.Select(a => new
            {
                id = a.Id,
                action = a.Action,
                entity = a.Entity,
                gid = a.Gid,
                result = a.Result,
                deviceId = a.DeviceId,
                createdAt = a.CreatedAt,
            });
            var next = rows.Count > 0 ? rows[^1].Id : from;
            return Results.Json(new { items, nextCursor = next.ToString(), hasMore = rows.Count == take });
        });

        return app;
    }
}
