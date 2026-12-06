using Microsoft.EntityFrameworkCore;

namespace QBank.Server.Endpoints.Support;

/// <summary>学习端媒体列表与内容读取；上传、删除仍由 Server 映射。</summary>
public static class FileReadEndpoints
{
    public static IEndpointRouteBuilder MapFileReadEndpoints(this IEndpointRouteBuilder app)
    {
        app.MapGet("/v1/files", async (HttpRequest request, QBankDbContext db, string? kind) =>
        {
            var account = await Api.Auth(request, db, Api.Now());
            if (account is null) return Api.Unauthorized();
            var query = db.MediaFiles.AsNoTracking().Where(f => f.AccountId == account.Id);
            if (!string.IsNullOrWhiteSpace(kind)) query = query.Where(f => f.Kind == kind);
            var rows = await query.OrderByDescending(f => f.CreatedAt).ToListAsync();
            return Results.Json(new { files = rows.Select(Api.MediaDto).ToList() });
        });

        // 读取不校验令牌：路径是不可猜的 GUID，可直接作为 <img src> / <video src> 使用
        app.MapGet("/v1/files/{id}", async (HttpResponse response, QBankDbContext db, MediaStore store, string id) =>
        {
            var media = await db.MediaFiles.AsNoTracking().FirstOrDefaultAsync(f => f.Id == id);
            if (media is null) return Api.Error(404, "NOT_FOUND", "找不到这个文件");
            var full = store.Resolve(media.StoragePath);
            if (!File.Exists(full)) return Api.Error(404, "NOT_FOUND", "文件已丢失");
            response.Headers["x-content-type-options"] = "nosniff";
            response.Headers["cache-control"] = "public, max-age=31536000, immutable";
            return Results.File(full, media.ContentType, enableRangeProcessing: true);
        });

        return app;
    }
}
