using System.Text.Json;
using Microsoft.EntityFrameworkCore;

namespace QBank.Server.Endpoints.Sync;

public static class SyncEndpoints
{
    public static IEndpointRouteBuilder MapSyncEndpoints(this IEndpointRouteBuilder app)
    {
        // ---------------------------------------------------------------- 同步上行

        app.MapPost("/v1/sync/push", async (HttpRequest request, QBankDbContext db) =>
        {
            var account = await Api.Auth(request, db, Api.Now());
            if (account is null) return Api.Unauthorized();
            var root = await Api.ReadJson(request, Api.MaxJsonBytes);
            if (root is null) return Api.Error(400, "BAD_JSON", "请求不是合法 JSON");
            if (!root.Value.TryGetProperty("items", out var items) || items.ValueKind != JsonValueKind.Array)
            {
                return Api.Error(400, "BAD_REQUEST", "缺少 items");
            }

            // 响应丢失后客户端可重发同一批次。按账号隔离重放结果，避免重复应用已提交的写入。
            var key = request.Headers["Idempotency-Key"].ToString().Trim();
            if (key.Length > 0)
            {
                var replay = await db.IdempotencyKeys.AsNoTracking()
                    .FirstOrDefaultAsync(k => k.AccountId == account.Id && k.Key == key);
                if (replay is not null) return Results.Content(replay.ResponseJson, "application/json");
            }

            var results = new List<PushResult>();
            await using var tx = await db.Database.BeginTransactionAsync();
            try
            {
                var index = 0;
                var deviceId = request.Headers["x-qbank-device"].ToString();
                foreach (var item in items.EnumerateArray())
                {
                    var result = await SyncPush.ApplyPushItemAsync(db, account, index++, item, deviceId, Api.Now());
                    results.Add(result);
                    Audit.Write(db, account.Id, deviceId, "sync.push", Api.Text(item, "entity"), Api.Text(item, "gid"),
                        result.Status, Api.Now());
                }
                await db.SaveChangesAsync();
                var body = JsonSerializer.Serialize(new { results, serverTime = Api.Now() }, Api.PushJson);
                if (key.Length > 0)
                {
                    db.IdempotencyKeys.Add(new IdempotencyKey
                    {
                        AccountId = account.Id,
                        Key = key,
                        ResponseJson = body,
                        CreatedAt = Api.Now(),
                    });
                    await db.SaveChangesAsync();
                }
                await tx.CommitAsync();
                return Results.Content(body, "application/json");
            }
            catch
            {
                await tx.RollbackAsync();
                throw;
            }
        });

        app.MapGet("/v1/sync/changes", async (HttpRequest request, QBankDbContext db, long? cursor, int? limit, string? expand) =>
        {
            var account = await Api.Auth(request, db, Api.Now());
            if (account is null) return Api.Unauthorized();
            var from = cursor ?? 0;
            var take = Math.Clamp(limit ?? 200, 1, 500);
            var papers = db.VisiblePapers(request);
            var rows = await db.Changes.AsNoTracking()
                .Where(c => c.AccountId == account.Id && c.Seq > from)
                .Where(c => c.Op == "delete" ||
                    ((c.Entity != "paper" || papers.Any(p => p.Gid == c.Gid)) &&
                     (c.Entity != "question" || db.Questions.Any(q => q.Gid == c.Gid &&
                         papers.Any(p => p.Gid == q.PaperGid)))))
                .OrderBy(c => c.Seq)
                .Take(take)
                .ToListAsync();
            var changes = new List<object>();
            foreach (var change in rows)
            {
                var expanded = expand is "1" or "true" or "True" or "TRUE";
                object? payload = expanded
                    ? await SyncPush.LoadChangePayloadAsync(db, account.Id, change.Entity, change.Gid, change.ContextGid)
                    : null;
                changes.Add(new
                {
                    seq = change.Seq,
                    entity = change.Entity,
                    gid = change.Gid,
                    contextGid = change.ContextGid,
                    op = change.Op,
                    rev = change.Rev,
                    updatedAt = change.UpdatedAt,
                    payload,
                });
            }
            // 游标只推进到本页实际返回的最后一项。满页时还需再查一次，下一页可能为空。
            var next = rows.Count > 0 ? rows[^1].Seq : from;
            return Results.Json(new { changes, nextCursor = next.ToString(), hasMore = rows.Count == take }, Api.PushJson);
        });

        app.MapGet("/v1/sync/status", async (HttpRequest request, QBankDbContext db, long? cursor) =>
        {
            var account = await Api.Auth(request, db, Api.Now());
            if (account is null) return Api.Unauthorized();
            var latest = await db.Changes.Where(c => c.AccountId == account.Id)
                .MaxAsync(c => (long?)c.Seq) ?? 0;
            var lastPush = await db.Changes.Where(c => c.AccountId == account.Id)
                .MaxAsync(c => (long?)c.UpdatedAt) ?? 0;
            return Results.Json(new
            {
                latestSeq = latest,
                deviceCursor = cursor ?? 0,
                pendingConflicts = 0,
                lastPushAt = lastPush,
                lastPullAt = (long?)null,
            }, Api.PushJson);
        });

        // 修订历史：用于冲突对比与回滚
        app.MapGet("/v1/revisions/{entity}/{gid}", async (HttpRequest request, QBankDbContext db,
            string entity, string gid, int? limit) =>
        {
            var account = await Api.Auth(request, db, Api.Now());
            if (account is null) return Api.Unauthorized();
            entity = entity.Trim().ToLowerInvariant();
            var papers = db.VisiblePapers(request);
            if (!await SyncPush.OwnsEntityAsync(db, account.Id, entity, gid)
                || (entity == "paper" && !await papers.AnyAsync(p => p.Gid == gid))
                || (entity == "question" && !await db.Questions.AnyAsync(q => q.Gid == gid &&
                    papers.Any(p => p.Gid == q.PaperGid))))
            {
                return Api.Error(404, "NOT_FOUND", "找不到这个对象的修订历史");
            }
            var take = Math.Clamp(limit ?? 50, 1, 200);
            var rows = await db.Revisions.AsNoTracking()
                .Where(r => r.AccountId == account.Id && r.Entity == entity && r.Gid == gid)
                .OrderByDescending(r => r.Rev)
                .Take(take)
                .ToListAsync();
            return Results.Json(new
            {
                revisions = rows.Select(r => new
                {
                    rev = r.Rev,
                    payload = Api.ParseJson(r.PayloadJson, null),
                    actorDeviceId = r.ActorDeviceId,
                    createdAt = r.CreatedAt,
                }),
            });
        });

        return app;
    }
}
