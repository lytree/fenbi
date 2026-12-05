using Microsoft.EntityFrameworkCore;

namespace QBank.Server.Endpoints.Support;

public static class FileEndpoints
{
    public static IEndpointRouteBuilder MapFileEndpoints(this IEndpointRouteBuilder app)
    {
        // ---------------------------------------------------------------- 媒体文件

        app.MapPost("/v1/files", async (HttpRequest request, QBankDbContext db, MediaStore store) =>
        {
            var account = await Api.Auth(request, db, Api.Now());
            if (account is null) return Api.Unauthorized();
            if (!request.HasFormContentType)
            {
                return Api.Error(415, "UNSUPPORTED_MEDIA_TYPE", "请用 multipart/form-data 上传，字段名 file");
            }
            var form = await request.ReadFormAsync();
            var file = form.Files.GetFile("file");
            if (file is null || file.Length == 0) return Api.Error(400, "BAD_REQUEST", "缺少 file 字段或文件为空");
            if (file.Length > Api.MaxFileBytes) return Api.Error(413, "PAYLOAD_TOO_LARGE", "单个文件超过 25MB");

            var contentType = string.IsNullOrWhiteSpace(file.ContentType) ? "application/octet-stream" : file.ContentType;
            var kind = Api.MediaKind(contentType, file.FileName);
            if (kind is null) return Api.Error(415, "UNSUPPORTED_MEDIA_TYPE", "只接受图片 / 音频 / 视频文件");

            var id = Guid.NewGuid().ToString();
            var relative = Path.Combine(id[..2], id + Api.SafeExtension(file.FileName, contentType));
            var full = store.Resolve(relative);
            Directory.CreateDirectory(Path.GetDirectoryName(full)!);
            string sha;
            try
            {
                await using (var output = File.Create(full))
                {
                    await file.CopyToAsync(output);
                }
                sha = await Api.HashFileAsync(full);
            }
            catch
            {
                if (File.Exists(full)) File.Delete(full);
                throw;
            }

            var name = form["name"].ToString().Trim();
            if (name.Length == 0) name = Path.GetFileName(file.FileName);
            if (name.Length == 0) name = id;
            var now = Api.Now();
            var media = new MediaFile
            {
                Id = id,
                AccountId = account.Id,
                Name = name,
                ContentType = contentType,
                Kind = kind,
                Bytes = file.Length,
                Sha256 = sha,
                StoragePath = relative,
                CreatedAt = now,
            };
            db.MediaFiles.Add(media);
            try
            {
                await db.SaveChangesAsync();
            }
            catch
            {
                if (File.Exists(full)) File.Delete(full);
                throw;
            }
            return Results.Json(Api.MediaDto(media), statusCode: 201);
        });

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

        app.MapDelete("/v1/files/{id}", async (HttpRequest request, QBankDbContext db, MediaStore store, string id) =>
        {
            var account = await Api.Auth(request, db, Api.Now());
            if (account is null) return Api.Unauthorized();
            var media = await db.MediaFiles.FirstOrDefaultAsync(f => f.Id == id && f.AccountId == account.Id);
            if (media is null) return Api.Error(404, "NOT_FOUND", "找不到这个文件");
            db.MediaFiles.Remove(media);
            await db.SaveChangesAsync();
            store.Delete(media.StoragePath);
            return Results.Json(new { ok = true, id });
        });

        return app;
    }
}
