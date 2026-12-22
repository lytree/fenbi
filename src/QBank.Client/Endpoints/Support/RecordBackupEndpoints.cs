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
                !schema.TryGetInt32(out var version) || version != 1 ||
                Api.Text(root, "source") is not ("android" or "web") ||
                !root.TryGetProperty("records", out var rows) || rows.ValueKind != JsonValueKind.Array ||
                rows.GetArrayLength() == 0 || rows.EnumerateArray().Any(r => r.ValueKind != JsonValueKind.Object))
                return Api.Error(400, "BAD_BACKUP", "学习记录为空或备份格式不受支持");

            var source = Api.Text(root, "source");
            var count = rows.GetArrayLength();
            var payload = root.GetRawText();
            var bytes = Encoding.UTF8.GetBytes(payload);
            var snapshot = new Snapshot
            {
                Id = "study-" + Guid.CreateVersion7().ToString("N"),
                AccountId = account.Id, CreatedAt = Api.Now(),
                ManifestJson = JsonSerializer.Serialize(new { source, count, schemaVersion = version }),
                PayloadJson = payload, Bytes = bytes.Length,
                Sha256 = Convert.ToHexStringLower(SHA256.HashData(bytes))
            };
            db.Snapshots.Add(snapshot);
            await db.SaveChangesAsync();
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

        app.MapGet(path + "/{id}", async (HttpRequest request, QBankDbContext db, string id) =>
        {
            var account = await Api.Auth(request, db, Api.Now());
            if (account is null) return Api.Unauthorized();
            var payload = await db.Snapshots.AsNoTracking()
                .Where(s => s.AccountId == account.Id && s.Id.StartsWith("study-") && s.Id == id)
                .Select(s => s.PayloadJson).SingleOrDefaultAsync();
            if (payload is null) return Api.Error(404, "NOT_FOUND", "备份版本不存在");
            return Results.File(Encoding.UTF8.GetBytes(payload), "application/json", id + ".json");
        });
        return app;
    }
}
