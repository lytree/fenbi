using System.Text.Json;
using Microsoft.EntityFrameworkCore;

namespace QBank.Server.Endpoints.Content;

/// <summary>单卷版本存档：创建 / 查看 / 恢复 / 删除；不影响作答记录与其他试卷。</summary>
public static class PaperVersionEndpoints
{
    public static IEndpointRouteBuilder MapPaperVersionEndpoints(this IEndpointRouteBuilder app)
    {
        app.MapGet("/v1/papers/{gid}/versions", async (HttpRequest request, QBankDbContext db, string gid, int? limit) =>
        {
            var account = await Api.Auth(request, db, Api.Now());
            if (account is null) return Api.Unauthorized();
            if (await ContentStore.LoadPaperAsync(db, account.Id, gid) is null)
                return Api.Error(404, "NOT_FOUND", "找不到这张试卷");

            var versions = await PaperVersioning.ListAsync(db, account.Id, gid, limit ?? PaperVersioning.MaxVersionsPerPaper);
            return Results.Json(new { versions });
        });

        app.MapGet("/v1/papers/{gid}/versions/{versionId:long}",
            async (HttpRequest request, QBankDbContext db, string gid, long versionId) =>
        {
            var account = await Api.Auth(request, db, Api.Now());
            if (account is null) return Api.Unauthorized();
            var version = await db.PaperVersions.AsNoTracking().SingleOrDefaultAsync(v =>
                v.Id == versionId && v.AccountId == account.Id && v.PaperGid == gid);
            if (version is null || await ContentStore.LoadPaperAsync(db, account.Id, gid) is null)
                return Api.Error(404, "NOT_FOUND", "找不到这一版存档");

            var snapshot = JsonSerializer.Deserialize<PaperVersioning.PaperVersionPayload>(
                version.PayloadJson, JsonSerializerOptions.Web);
            if (snapshot?.Paper.Gid != gid) return Api.Error(422, "INVALID_VERSION", "快照内容无效");
            return Results.Json(new
            {
                id = version.Id.ToString(), version.SavedAt, version.Reason,
                paper = ContentStore.PaperDto(snapshot.Paper),
                questions = snapshot.Questions.Select(ContentStore.QuestionDto),
            });
        });

        app.MapPost("/v1/papers/{gid}/versions", async (HttpRequest request, QBankDbContext db, string gid) =>
        {
            var account = await Api.Auth(request, db, Api.Now());
            if (account is null) return Api.Unauthorized();
            if (await ContentStore.LoadPaperAsync(db, account.Id, gid) is null)
                return Api.Error(404, "NOT_FOUND", "找不到这张试卷");

            var now = Api.Now();
            var deviceId = request.Headers["x-qbank-device"].ToString();
            await using var tx = await db.Database.BeginTransactionAsync();
            try
            {
                var created = await PaperVersioning.CaptureAsync(db, account.Id, gid, "manual", now);
                if (created is null)
                {
                    await tx.RollbackAsync();
                    return Api.Error(404, "NOT_FOUND", "找不到这张试卷");
                }
                Audit.Write(db, account.Id, deviceId, "paper.version.create", "paper", gid, "applied", now);
                await db.SaveChangesAsync();
                await tx.CommitAsync();
                var version = (await PaperVersioning.ListAsync(db, account.Id, gid, PaperVersioning.MaxVersionsPerPaper))
                    .FirstOrDefault(v => v.Id == created.Id.ToString());
                return Results.Json(new { ok = true, version }, statusCode: 201);
            }
            catch
            {
                await tx.RollbackAsync();
                throw;
            }
        });

        app.MapPost("/v1/papers/{gid}/versions/{versionId:long}/restore",
            async (HttpRequest request, QBankDbContext db, string gid, long versionId) =>
        {
            var account = await Api.Auth(request, db, Api.Now());
            if (account is null) return Api.Unauthorized();
            if (await ContentStore.LoadPaperAsync(db, account.Id, gid) is null)
                return Api.Error(404, "NOT_FOUND", "找不到这张试卷");

            var now = Api.Now();
            var deviceId = request.Headers["x-qbank-device"].ToString();
            await using var tx = await db.Database.BeginTransactionAsync();
            try
            {
                var restored = await PaperVersioning.RestoreAsync(db, account.Id, gid, versionId, deviceId, now);
                if (restored is null)
                {
                    await tx.RollbackAsync();
                    return Api.Error(404, "NOT_FOUND", "找不到这一版存档");
                }
                Audit.Write(db, account.Id, deviceId, "paper.version.restore", "paper", gid, "applied", now);
                await db.SaveChangesAsync();
                await tx.CommitAsync();
                var paper = await ContentStore.LoadPaperAsync(db, account.Id, gid);
                return Results.Json(new
                {
                    ok = true,
                    gid,
                    versionId = versionId.ToString(),
                    rev = paper?.Rev ?? 0,
                    updatedAt = paper?.UpdatedAt ?? now,
                });
            }
            catch
            {
                await tx.RollbackAsync();
                throw;
            }
        });

        app.MapDelete("/v1/papers/{gid}/versions/{versionId:long}",
            async (HttpRequest request, QBankDbContext db, string gid, long versionId) =>
        {
            var account = await Api.Auth(request, db, Api.Now());
            if (account is null) return Api.Unauthorized();
            if (await ContentStore.LoadPaperAsync(db, account.Id, gid) is null)
                return Api.Error(404, "NOT_FOUND", "找不到这张试卷");

            var now = Api.Now();
            var deviceId = request.Headers["x-qbank-device"].ToString();
            var removed = await PaperVersioning.DeleteAsync(db, account.Id, gid, versionId);
            if (!removed) return Api.Error(404, "NOT_FOUND", "找不到这一版存档");
            Audit.Write(db, account.Id, deviceId, "paper.version.delete", "paper", gid, "applied", now);
            await db.SaveChangesAsync();
            return Results.Json(new { ok = true, gid, versionId = versionId.ToString() });
        });

        return app;
    }
}
