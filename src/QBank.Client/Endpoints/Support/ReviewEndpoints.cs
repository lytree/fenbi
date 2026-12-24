using System.Text.Json;
using Microsoft.EntityFrameworkCore;
using QBank.Server.Data.Entities;

namespace QBank.Server.Endpoints.Support;

/// <summary>复习事件、偏好与队列（docs/21 第 11 节）：事件追加写，队列按事件重放。</summary>
public static class ReviewEndpoints
{
    public static IEndpointRouteBuilder MapReviewEndpoints(this IEndpointRouteBuilder app)
    {
        app.MapGet("/v1/favorites", async (HttpRequest request, QBankDbContext db) =>
        {
            var account = await Api.Auth(request, db, Api.Now());
            if (account is null) return Api.Unauthorized();
            var rows = await db.Favorites.AsNoTracking()
                .Where(f => f.AccountId == account.Id && f.Value != 0)
                .OrderByDescending(f => f.UpdatedAt)
                .ToListAsync();
            return Results.Json(new
            {
                items = rows.Select(f => new
                {
                    questionGid = f.QuestionGid,
                    rev = f.Rev,
                    updatedAt = f.UpdatedAt,
                }).ToList(),
            });
        });

        app.MapGet("/v1/review/events", async (HttpRequest request, QBankDbContext db,
            long? sinceSeq, int? limit) =>
        {
            var account = await Api.Auth(request, db, Api.Now());
            if (account is null) return Api.Unauthorized();
            var since = Math.Max(sinceSeq ?? 0, 0);
            var take = Math.Clamp(limit ?? 500, 1, 2000);
            var query = db.ReviewEvents.AsNoTracking()
                .Where(e => e.AccountId == account.Id && e.AccountSeq > since)
                .OrderBy(e => e.AccountSeq).ThenBy(e => e.Id);
            var rows = await query.Take(take + 1).ToListAsync();
            var hasMore = rows.Count > take;
            if (hasMore) rows.RemoveAt(rows.Count - 1);
            var events = rows.Select(RecordStore.ToDto).ToList();
            return Results.Json(new
            {
                events,
                nextSeq = rows.Count == 0 ? since : rows[^1].AccountSeq,
                hasMore,
            });
        });

        app.MapGet("/v1/review/preferences", async (HttpRequest request, QBankDbContext db) =>
        {
            var account = await Api.Auth(request, db, Api.Now());
            if (account is null) return Api.Unauthorized();
            var rows = await db.ReviewPreferences.AsNoTracking()
                .Where(p => p.AccountId == account.Id)
                .OrderBy(p => p.Key)
                .ToListAsync();
            var preferences = rows.ToDictionary(p => p.Key, p => p.Value, StringComparer.Ordinal);
            return Results.Json(new
            {
                preferences,
                items = rows.Select(RecordStore.ToDto).ToList(),
            });
        });

        app.MapPut("/v1/review/preferences", async (HttpRequest request, QBankDbContext db) =>
        {
            var account = await Api.Auth(request, db, Api.Now());
            if (account is null) return Api.Unauthorized();
            using var doc = await JsonDocument.ParseAsync(request.Body);
            if (!doc.RootElement.TryGetProperty("preferences", out var preferences)
                || preferences.ValueKind != JsonValueKind.Object)
            {
                return Api.Error(400, "VALIDATION_FAILED", "缺少 preferences 对象");
            }

            var now = Api.Now();
            var deviceId = Api.Text(doc.RootElement, "deviceId");
            foreach (var property in preferences.EnumerateObject())
            {
                var key = property.Name.Trim();
                if (key.Length == 0 || key.Length > 160)
                {
                    return Api.Error(400, "VALIDATION_FAILED", $"复习偏好键不合法：{property.Name}");
                }

                var value = property.Value.ValueKind switch
                {
                    JsonValueKind.String => property.Value.GetString() ?? "",
                    JsonValueKind.True => "true",
                    JsonValueKind.False => "false",
                    JsonValueKind.Null or JsonValueKind.Undefined => "",
                    _ => property.Value.GetRawText(),
                };
                var row = await db.ReviewPreferences
                    .FirstOrDefaultAsync(p => p.AccountId == account.Id && p.Key == key);
                if (row is null)
                {
                    row = new ReviewPreferenceRow { AccountId = account.Id, Key = key, Rev = 1 };
                    db.ReviewPreferences.Add(row);
                }
                else
                {
                    row.Rev += 1;
                }

                row.Value = value;
                row.UpdatedAt = now;
                Accounts.RecordChange(db, account.Id, "review_preference", key, "upsert", row.Rev, now);
                SyncPush.RecordRevision(db, account.Id, "review_preference", key, row.Rev,
                    RecordStore.ToDto(row), deviceId, now);
            }

            await db.SaveChangesAsync();
            var rows = await db.ReviewPreferences.AsNoTracking()
                .Where(p => p.AccountId == account.Id)
                .OrderBy(p => p.Key)
                .ToListAsync();
            return Results.Json(new
            {
                preferences = rows.ToDictionary(p => p.Key, p => p.Value, StringComparer.Ordinal),
                items = rows.Select(RecordStore.ToDto).ToList(),
            });
        });

        app.MapGet("/v1/review/queue", async (HttpRequest request, QBankDbContext db,
            string? view, bool? includePartial, long? now) =>
        {
            var account = await Api.Auth(request, db, Api.Now());
            if (account is null) return Api.Unauthorized();
            var key = (view ?? "due").Trim().ToLowerInvariant();
            if (key is not ("due" or "weak" or "favorite" or "mastered" or "suspended"))
            {
                return Api.Error(400, "VALIDATION_FAILED", "view 必须是 due / weak / favorite / mastered / suspended");
            }

            // 先取撤回键（仅两个短字符串），再流式重放其余事件。
            // 不把账号全部复习事件及其 PayloadJson 物化成 List，避免长期使用后队列接口出现大对象峰值。
            var withdrawn = new HashSet<string>(StringComparer.Ordinal);
            var withdrawals = db.ReviewEvents.AsNoTracking()
                .Where(e => e.AccountId == account.Id && e.EventType == "withdrawn")
                .Select(e => new { e.RecordGid, e.QuestionGid })
                .AsAsyncEnumerable();
            await foreach (var withdrawal in withdrawals.WithCancellation(request.HttpContext.RequestAborted))
                withdrawn.Add(ReviewProjection.WithdrawalKey(withdrawal.RecordGid, withdrawal.QuestionGid));
            var events = db.ReviewEvents.AsNoTracking()
                .Where(e => e.AccountId == account.Id)
                .OrderBy(e => e.AccountSeq).ThenBy(e => e.Id)
                .AsAsyncEnumerable();
            var states = await ReviewProjection.ProjectOrderedAsync(
                events, withdrawn, request.HttpContext.RequestAborted);
            var include = includePartial ?? await IncludePartialAsync(db, account.Id);
            var favorites = key == "favorite"
                ? await db.Favorites.AsNoTracking()
                    .Where(f => f.AccountId == account.Id && f.Value != 0)
                    .Select(f => f.QuestionGid)
                    .ToListAsync()
                : new List<string>();
            var items = ReviewProjection.QueueStates(states, favorites, key, now ?? Api.Now(), include);
            return Results.Json(new
            {
                view = key,
                includePartial = include,
                count = items.Count,
                items,
            });
        });

        return app;
    }

    private static async Task<bool> IncludePartialAsync(QBankDbContext db, string accountId)
    {
        var row = await db.ReviewPreferences.AsNoTracking()
            .FirstOrDefaultAsync(p => p.AccountId == accountId && p.Key == "includePartialWrong");
        return row is null || row.Value != "false";
    }
}
