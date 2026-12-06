using Microsoft.EntityFrameworkCore;

namespace QBank.Server.Endpoints.Support;

/// <summary>操作审计：管理员可查全站，教师仅查本人；不返回密钥或作答正文。</summary>
public static class AuditEndpoints
{
    public static IEndpointRouteBuilder MapAuditEndpoints(this IEndpointRouteBuilder app)
    {
        app.MapGet("/v1/audit", async (HttpRequest request, QBankDbContext db,
            long? cursor, int? limit, string? entity, string? action, string? accountId) =>
        {
            var account = await Api.Auth(request, db, Api.Now());
            if (account is null) return Api.Unauthorized();
            var from = cursor ?? 0;
            var take = Math.Clamp(limit ?? 100, 1, 500);

            var query = db.AuditLogs.AsNoTracking().Where(a => a.Id > from);
            if (!account.IsAdmin()) query = query.Where(a => a.AccountId == account.Id);
            else if (!string.IsNullOrWhiteSpace(accountId)) query = query.Where(a => a.AccountId == accountId);
            if (entity is { Length: > 0 }) query = query.Where(a => a.Entity == entity);
            if (action is { Length: > 0 }) query = query.Where(a => a.Action == action);

            var rows = await query.OrderBy(a => a.Id).Take(take).ToListAsync();
            var actorIds = rows.Select(a => a.AccountId).Distinct().ToList();
            var actors = await db.Accounts.AsNoTracking().Where(a => actorIds.Contains(a.Id))
                .ToDictionaryAsync(a => a.Id, a => a.DisplayName);
            var items = rows.Select(a => new
            {
                id = a.Id,
                accountId = a.AccountId,
                actorName = actors.GetValueOrDefault(a.AccountId, ""),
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
