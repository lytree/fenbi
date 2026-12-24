using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using Microsoft.EntityFrameworkCore;

namespace QBank.Server.Endpoints.Support;

public static class BackupEndpoints
{
    public static IEndpointRouteBuilder MapBackupEndpoints(this IEndpointRouteBuilder app)
    {
        // ---------------------------------------------------------------- 备份：JSON 快照

        app.MapPost("/v1/backups", async (HttpRequest request, QBankDbContext db) =>
        {
            var account = await Api.Auth(request, db, Api.Now());
            if (account is null) return Api.Unauthorized();
            var root = await Api.ReadJson(request, Api.MaxJsonBytes);
            if (root is null) return Api.Error(400, "BAD_JSON", "请求不是合法 JSON");
            var backup = ContentStore.NormalizeBackup(root.Value);
            if (backup is null) return Api.Error(400, "BAD_BACKUP", "备份体需要包含 library.sets");
            var payloadJson = backup.Value.Payload.GetRawText();
            var payloadBytes = Encoding.UTF8.GetBytes(payloadJson);
            if (payloadBytes.Length > Api.MaxJsonBytes) return Api.Error(413, "PAYLOAD_TOO_LARGE", "备份体超过 25MB");
            var id = Guid.NewGuid().ToString();
            var sha = Convert.ToHexString(SHA256.HashData(payloadBytes)).ToLowerInvariant();
            var now = Api.Now();
            db.Snapshots.Add(new Snapshot
            {
                Id = id,
                AccountId = account.Id,
                DeviceId = Api.Text(root.Value, "deviceId"),
                ManifestJson = backup.Value.Manifest.GetRawText(),
                Bytes = payloadBytes.Length,
                Sha256 = sha,
                PayloadJson = payloadJson,
                CreatedAt = now,
            });
            await db.SaveChangesAsync();
            return Results.Json(new { id, bytes = payloadBytes.Length, sha256 = sha, createdAt = now }, statusCode: 201);
        });

        app.MapDelete("/v1/backups/files/{id}", async (HttpRequest request, QBankDbContext db, string id) =>
        {
            var account = await Api.Auth(request, db, Api.Now());
            if (account is null) return Api.Unauthorized();
            var count = await db.SnapshotFiles
                .Where(s => s.Id == id && s.AccountId == account.Id)
                .ExecuteDeleteAsync();
            if (count == 0) return Api.Error(404, "NOT_FOUND", "找不到这份云端备份");
            return Results.NoContent();
        });

        app.MapGet("/v1/backups", async (HttpRequest request, QBankDbContext db) =>
        {
            var account = await Api.Auth(request, db, Api.Now());
            if (account is null) return Api.Unauthorized();
            // 只取元数据列：快照体可能到 25MB，列清单时不能把 payload_json 一起读进内存。
            var rows = await db.Snapshots.AsNoTracking()
                .Where(s => s.AccountId == account.Id && !s.Id.StartsWith("study-"))
                .OrderByDescending(s => s.CreatedAt)
                .Select(s => new { s.Id, s.ManifestJson, s.Bytes, s.Sha256, s.CreatedAt })
                .ToListAsync();
            var backups = rows.Select(s => new
            {
                id = s.Id,
                manifest = Api.ParseJson(s.ManifestJson, null),
                bytes = s.Bytes,
                sha256 = s.Sha256,
                createdAt = s.CreatedAt,
            }).ToList();
            return Results.Json(new { backups });
        });

        app.MapGet("/v1/backups/{id}", async (HttpRequest request, QBankDbContext db, string id) =>
        {
            var account = await Api.Auth(request, db, Api.Now());
            if (account is null) return Api.Unauthorized();
            var snapshot = await db.Snapshots.AsNoTracking()
                .FirstOrDefaultAsync(s => s.Id == id && s.AccountId == account.Id && !s.Id.StartsWith("study-"));
            if (snapshot is null) return Api.Error(404, "NOT_FOUND", "找不到这份快照");
            return Results.Json(new
            {
                id = snapshot.Id,
                manifest = Api.ParseJson(snapshot.ManifestJson, null),
                bytes = snapshot.Bytes,
                sha256 = snapshot.Sha256,
                createdAt = snapshot.CreatedAt,
                payload = Api.ParseJson(snapshot.PayloadJson, null),
            });
        });

        app.MapPost("/v1/backups/{id}/restore", async (HttpRequest request, QBankDbContext db, string id) =>
        {
            var account = await Api.Auth(request, db, Api.Now());
            if (account is null) return Api.Unauthorized();
            var payloadRaw = await db.Snapshots.AsNoTracking()
                .Where(s => s.Id == id && s.AccountId == account.Id && !s.Id.StartsWith("study-"))
                .Select(s => s.PayloadJson)
                .FirstOrDefaultAsync();
            if (payloadRaw is null) return Api.Error(404, "NOT_FOUND", "找不到这份快照");
            using var doc = JsonDocument.Parse(payloadRaw);
            var result = await ContentStore.RestoreAsync(db, account.Id, doc.RootElement);
            return Results.Json(new { ok = true, restoredAt = Api.Now(), result.LibraryGid, result.Sets, result.Papers, result.Questions });
        });

        // ---------------------------------------------------------------- 备份：二进制 zip

        app.MapPost("/v1/backups/files", async (HttpRequest request, QBankDbContext db) =>
        {
            var account = await Api.Auth(request, db, Api.Now());
            if (account is null) return Api.Unauthorized();
            if (request.ContentLength is { } declared && declared > Api.MaxZipBytes)
                return Api.Error(413, "PAYLOAD_TOO_LARGE", "备份包超过 50MB");
            var bytes = await Api.ReadBodyBytes(request, Api.MaxZipBytes);
            if (bytes is null) return Api.Error(413, "PAYLOAD_TOO_LARGE", "备份包超过 50MB");
            if (bytes.Length == 0) return Api.Error(400, "EMPTY_BACKUP", "备份包为空");
            var id = Guid.NewGuid().ToString();
            var sha = Convert.ToHexString(SHA256.HashData(bytes)).ToLowerInvariant();
            var now = Api.Now();
            var manifest = Api.DecodeManifest(request.Headers["x-qbank-manifest"].ToString());
            var device = request.Headers["x-qbank-device"].ToString();
            db.SnapshotFiles.Add(new SnapshotFile
            {
                Id = id,
                AccountId = account.Id,
                DeviceId = device,
                ManifestJson = manifest,
                Bytes = bytes.Length,
                Sha256 = sha,
                Data = bytes,
                CreatedAt = now,
            });
            await db.SaveChangesAsync();
            return Results.Json(new { id, snapshotId = id, bytes = bytes.Length, sha256 = sha, createdAt = now, device }, statusCode: 201);
        });

        app.MapGet("/v1/backups/files", async (HttpRequest request, QBankDbContext db) =>
        {
            var account = await Api.Auth(request, db, Api.Now());
            if (account is null) return Api.Unauthorized();
            // 只取元数据列：data 是整包 zip，列清单时读出来会把内存直接顶满。
            var rows = await db.SnapshotFiles.AsNoTracking()
                .Where(s => s.AccountId == account.Id)
                .OrderByDescending(s => s.CreatedAt)
                .Select(s => new { s.Id, s.DeviceId, s.ManifestJson, s.Bytes, s.Sha256, s.CreatedAt })
                .ToListAsync();
            var snapshots = rows.Select(s => new
            {
                id = s.Id,
                snapshotId = s.Id,
                device = s.DeviceId,
                manifest = Api.ParseJson(s.ManifestJson, null),
                bytes = s.Bytes,
                sha256 = s.Sha256,
                createdAt = s.CreatedAt,
            }).ToList();
            return Results.Json(new { snapshots });
        });

        app.MapGet("/v1/backups/files/{id}", async (HttpRequest request, HttpResponse response, QBankDbContext db, string id) =>
        {
            var account = await Api.Auth(request, db, Api.Now());
            if (account is null) return Api.Unauthorized();
            var file = await db.SnapshotFiles.AsNoTracking()
                .FirstOrDefaultAsync(s => s.Id == id && s.AccountId == account.Id);
            if (file is null) return Api.Error(404, "NOT_FOUND", "找不到这份云端备份");
            response.Headers["x-qbank-sha256"] = file.Sha256;
            return Results.File(file.Data, "application/zip", $"qbank-backup-{id}.zip");
        });

        return app;
    }
}
