using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using Microsoft.EntityFrameworkCore;

namespace QBank.Server.Endpoints.Support;

public static class RecordBackupEndpoints
{
    public static IEndpointRouteBuilder MapRecordBackupEndpoints(this IEndpointRouteBuilder app)
    {
        const string path = "/v1/record-backups";
        app.MapPost(path, async (HttpRequest request, QBankDbContext db) =>
        {
            var account = await Api.Auth(request, db, Api.Now());
            if (account is null) return Api.Unauthorized();
            if (request.ContentLength >= Api.MaxJsonBytes)
                return Api.Error(413, "TOO_LARGE", "学习记录备份需小于 25 MB");
            var json = await Api.ReadJson(request, Api.MaxJsonBytes);
            if (json is not { ValueKind: JsonValueKind.Object } root ||
                !root.TryGetProperty("schemaVersion", out var schema) || schema.ValueKind != JsonValueKind.Number ||
                !schema.TryGetInt32(out var version) || version is not (1 or 2) ||
                Api.Text(root, "source") is not ("android" or "web") ||
                !root.TryGetProperty("records", out var rows) || rows.ValueKind != JsonValueKind.Array ||
                rows.EnumerateArray().Any(r => r.ValueKind != JsonValueKind.Object))
                return Api.Error(400, "BAD_BACKUP", "学习记录为空或备份格式不受支持");

            if (version == 2)
            {
                var gids = new HashSet<string>(StringComparer.Ordinal);
                foreach (var row in rows.EnumerateArray())
                {
                    if (!row.TryGetProperty("gid", out var gid) || gid.ValueKind != JsonValueKind.String ||
                        string.IsNullOrWhiteSpace(gid.GetString()) || !gids.Add(gid.GetString()!) ||
                        !row.TryGetProperty("answers", out var answers) || answers.ValueKind != JsonValueKind.Array ||
                        answers.EnumerateArray().Any(a => a.ValueKind != JsonValueKind.Object ||
                            !a.TryGetProperty("questionGid", out var q) || q.ValueKind != JsonValueKind.String ||
                            string.IsNullOrWhiteSpace(q.GetString())))
                        return Api.Error(400, "BAD_BACKUP", "记录标识重复或作答数据不完整");
                }
            }
            var beforeRestore = root.TryGetProperty("beforeRestore", out var flag) && flag.ValueKind == JsonValueKind.True;
            if(PrivateAnswerPages.ContainsPrivateMetadata(root))return PrivateAnswerPages.PrivatePackageRequired();
            await using var tx=await db.Database.BeginTransactionAsync(request.HttpContext.RequestAborted);
            await StudySync.LockOwnerAsync(db,account.Id);
            // A protective full-device backup or legacy numeric-ID format cannot prove the affected record set.
            var stableIds=version==2?rows.EnumerateArray().Select(r=>Api.Text(r,"gid")).ToArray():null;
            if((beforeRestore||version==1)&&await PrivateAnswerPages.RequiresPrivatePackageAsync(db,account.Id,ct:request.HttpContext.RequestAborted)
                ||stableIds is not null&&await PrivateAnswerPages.RequiresPrivatePackageAsync(db,account.Id,stableIds,includeDeleted:true,ct:request.HttpContext.RequestAborted))
                return PrivateAnswerPages.PrivatePackageRequired();
            if (!beforeRestore && rows.GetArrayLength() == 0)
                return Api.Error(400, "EMPTY_BACKUP", "暂无可备份的学习记录");
            var source = Api.Text(root, "source");
            var deviceId = request.Headers["x-qbank-device"].ToString();
            var client = deviceId.Length == 0 ? null : await db.LearningClients.AsNoTracking()
                .SingleOrDefaultAsync(c => c.AccountId == account.Id && c.ClientId == deviceId);
            if (deviceId.Length > 0 && client is null)
                return Api.Error(400, "UNKNOWN_CLIENT", "请先登记学习端名称");
            var count = rows.GetArrayLength();
            var payload = root.GetRawText();
            var bytes = Encoding.UTF8.GetBytes(payload);
            var snapshot = new Snapshot
            {
                Id = "study-" + Guid.CreateVersion7().ToString("N"),
                AccountId = account.Id, DeviceId = client?.ClientId ?? "", CreatedAt = Api.Now(),
                ManifestJson = JsonSerializer.Serialize(new { source, count, schemaVersion = version, beforeRestore, clientId = client?.ClientId ?? "", clientName = client?.Name ?? "" }),
                PayloadJson = payload, Bytes = bytes.Length,
                Sha256 = Convert.ToHexStringLower(SHA256.HashData(bytes))
            };
            db.Snapshots.Add(snapshot);
            await db.SaveChangesAsync();
            await tx.CommitAsync(request.HttpContext.RequestAborted);
            return Results.Json(new { snapshot.Id, snapshot.CreatedAt, count }, statusCode: 201);
        });

        app.MapGet(path, async (HttpRequest request, QBankDbContext db) =>
        {
            var account = await Api.Auth(request, db, Api.Now());
            if (account is null) return Api.Unauthorized();
            var rows = await db.Snapshots.AsNoTracking()
                .Where(s => s.AccountId == account.Id && s.Id.StartsWith("study-"))
                .OrderByDescending(s => s.CreatedAt).ThenByDescending(s => s.Id)
                .Select(s => new { s.Id, s.CreatedAt, s.ManifestJson, s.Bytes, s.Sha256 }).ToListAsync();
            return Results.Json(new { versions = rows.Select(s => new {
                s.Id, s.CreatedAt, s.Bytes, s.Sha256, manifest = Api.ParseJson(s.ManifestJson, null)
            }) });
        });

        // Server-side migration is a non-destructive assignment of a verified backup to a
        // named target client. It never replaces a remote client's local database silently.
        app.MapPost(path + "/{id}/migrate", async (HttpRequest request, QBankDbContext db, string id) =>
        {
            var account = await Api.Auth(request, db, Api.Now());
            if (account is null) return Api.Unauthorized();
            var body = await Api.ReadJson(request, Api.MaxJsonBytes);
            if (body is null) return Api.Error(400, "BAD_JSON", "无效迁移请求");
            var targetId = Api.Text(body.Value, "targetClientId");
            var target = await db.LearningClients.AsNoTracking()
                .SingleOrDefaultAsync(c => c.AccountId == account.Id && c.ClientId == targetId);
            if (target is null) return Api.Error(404, "UNKNOWN_CLIENT", "目标学习端不存在");
            var source = await db.Snapshots.AsNoTracking().SingleOrDefaultAsync(s =>
                s.AccountId == account.Id && s.Id == id && s.Id.StartsWith("study-"));
            if (source is null) return Api.Error(404, "NOT_FOUND", "源备份不存在");
            if (source.DeviceId == targetId) return Api.Error(400, "SAME_CLIENT", "源端与目标端必须不同");
            var bytes = Encoding.UTF8.GetBytes(source.PayloadJson);
            if (Convert.ToHexStringLower(SHA256.HashData(bytes)) != source.Sha256)
                return Api.Error(409, "BAD_CHECKSUM", "源备份校验失败");
            await using var tx=await db.Database.BeginTransactionAsync(request.HttpContext.RequestAborted);
            await StudySync.LockOwnerAsync(db,account.Id);
            if(await SnapshotRequiresPrivatePackage(db,account.Id,source.PayloadJson,request.HttpContext.RequestAborted))
                return PrivateAnswerPages.PrivatePackageRequired();
            var meta = System.Text.Json.Nodes.JsonNode.Parse(source.ManifestJson)?.AsObject();
            if (meta is null || !(meta["count"]?.GetValue<int>() > 0))
                return Api.Error(400, "EMPTY_BACKUP", "源备份没有学习记录");
            if (meta["targetClientId"] is not null)
                return Api.Error(400, "MIGRATION_SOURCE", "请选择原始备份而不是迁移副本");
            var migrationId = "study-migrate-" + Convert.ToHexStringLower(SHA256.HashData(
                Encoding.UTF8.GetBytes(account.Id + "\n" + id + "\n" + targetId)));
            if (await db.Snapshots.AnyAsync(s => s.Id == migrationId && s.AccountId == account.Id))
                return Results.Json(new { id = migrationId, targetClientId = targetId, replayed = true });
            meta["migrationFrom"] = id;
            meta["targetClientId"] = targetId;
            meta["targetClientName"] = target.Name;
            db.Snapshots.Add(new Snapshot {
                Id = migrationId, AccountId = account.Id, DeviceId = source.DeviceId,
                CreatedAt = Api.Now(), ManifestJson = meta.ToJsonString(), PayloadJson = source.PayloadJson,
                Bytes = source.Bytes, Sha256 = source.Sha256
            });
            try { await db.SaveChangesAsync(); }
            catch (DbUpdateException) {
                if (!await db.Snapshots.AsNoTracking().AnyAsync(s => s.Id == migrationId && s.AccountId == account.Id)) throw;
            }
            await tx.CommitAsync(request.HttpContext.RequestAborted);
            return Results.Json(new { id = migrationId, targetClientId = targetId }, statusCode: 201);
        });
        app.MapGet(path + "/{id}", async (HttpRequest request, QBankDbContext db, string id) =>
        {
            var account = await Api.Auth(request, db, Api.Now());
            if (account is null) return Api.Unauthorized();
            var payload = await db.Snapshots.AsNoTracking()
                .Where(s => s.AccountId == account.Id && s.Id.StartsWith("study-") && s.Id == id)
                .Select(s => new { s.PayloadJson, s.Sha256 }).SingleOrDefaultAsync();
            if (payload is null) return Api.Error(404, "NOT_FOUND", "备份版本不存在");
            var bytes = Encoding.UTF8.GetBytes(payload.PayloadJson);
            if (Convert.ToHexStringLower(SHA256.HashData(bytes)) != payload.Sha256)
                return Api.Error(409, "BAD_CHECKSUM", "备份校验失败，无法恢复");
            if(await SnapshotRequiresPrivatePackage(db,account.Id,payload.PayloadJson,request.HttpContext.RequestAborted))
                return PrivateAnswerPages.PrivatePackageRequired();
            request.HttpContext.Response.Headers.CacheControl="private, no-store";
            return Results.File(bytes, "application/json", id + ".json");
        });
        return app;
    }

    private static async Task<bool> SnapshotRequiresPrivatePackage(QBankDbContext db,string owner,string json,CancellationToken ct)
    {
        using var doc=JsonDocument.Parse(json);
        var root=doc.RootElement;
        if(PrivateAnswerPages.ContainsPrivateMetadata(root))return true;
        if(Api.Int(root,"schemaVersion")!=2||!root.TryGetProperty("records",out var rows)||rows.ValueKind!=JsonValueKind.Array)
            return await PrivateAnswerPages.RequiresPrivatePackageAsync(db,owner,includeDeleted:true,ct:ct);
        var ids=rows.EnumerateArray().Where(r=>r.ValueKind==JsonValueKind.Object).Select(r=>Api.Text(r,"gid"));
        return await PrivateAnswerPages.RequiresPrivatePackageAsync(db,owner,ids,includeDeleted:true,ct:ct);
    }
}
