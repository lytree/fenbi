using System.IO.Compression;
using System.Text.Json;
using Microsoft.EntityFrameworkCore;
using QBank.Server.Data;
using QBank.Server.Domain;
using QBank.Server.Grading;
using QBank.Server.Http;

namespace QBank.Server.Endpoints.Support;

public static class AttemptImportEndpoints
{
    private const long MaxPackageBytes = 25 * 1024 * 1024;
    private const long MaxZipBytes = 50 * 1024 * 1024;
    private const long MaxUncompressedBytes = 100 * 1024 * 1024;

    public static IEndpointRouteBuilder MapAttemptImportEndpoints(this IEndpointRouteBuilder app)
    {
        // 预览只解析和匹配，不创建记录；confirm 才写入并进入后续批改队列。
        app.MapPost("/v1/attempts/preview", async (HttpRequest request, QBankDbContext db) =>
        {
            var account = await Api.Auth(request, db, Api.Now());
            if (account is null) return Api.Unauthorized();
            var (root, error) = await ReadPackageAsync(request);
            if (root is null) return Api.Error(400, "INVALID_PACKAGE", error ?? "无法读取作答包");
            if(PrivateAnswerPages.ContainsPrivateMetadata(root.Value))return PrivateAnswerPages.PrivatePackageRequired();
            if(root.Value.ValueKind==JsonValueKind.Object&&root.Value.TryGetProperty("record",out var header)&&header.ValueKind==JsonValueKind.Object&&
                await PrivateAnswerPages.RequiresPrivatePackageAsync(db,account.Id,new[]{Api.Text(header,"recordGid")},includeDeleted:true))
                return PrivateAnswerPages.PrivatePackageRequired();
            var (package, parseIssues) = AttemptPackageParser.Parse(root.Value);
            if (package is null)
                return Results.Json(new { error = new { code = "INVALID_PACKAGE", message = "作答包校验失败", issues = parseIssues } },
                    JsonSerializerOptions.Web, statusCode: 400);
            var (preview, issues) = await AttemptImportService.PreviewAsync(db, account.Id, package, request.HttpContext.RequestAborted);
            if (preview is null)
                return Results.Json(new { error = new { code = "ATTEMPT_MATCH_FAILED", message = "无法匹配试卷", issues } },
                    JsonSerializerOptions.Web, statusCode: 400);
            return Results.Json(new { preview, issues }, JsonSerializerOptions.Web);
        });

        app.MapPost("/v1/attempts/confirm", async (HttpRequest request, QBankDbContext db) =>
        {
            var account = await Api.Auth(request, db, Api.Now());
            if (account is null) return Api.Unauthorized();
            var (root, error) = await ReadPackageAsync(request);
            if (root is null) return Api.Error(400, "INVALID_PACKAGE", error ?? "无法读取作答包");
            if(PrivateAnswerPages.ContainsPrivateMetadata(root.Value))return PrivateAnswerPages.PrivatePackageRequired();
            if(root.Value.ValueKind==JsonValueKind.Object&&root.Value.TryGetProperty("record",out var header)&&header.ValueKind==JsonValueKind.Object&&
                await PrivateAnswerPages.RequiresPrivatePackageAsync(db,account.Id,new[]{Api.Text(header,"recordGid")},includeDeleted:true))
                return PrivateAnswerPages.PrivatePackageRequired();
            var (package, parseIssues) = AttemptPackageParser.Parse(root.Value);
            if (package is null)
                return Results.Json(new { error = new { code = "INVALID_PACKAGE", message = "作答包校验失败", issues = parseIssues } },
                    JsonSerializerOptions.Web, statusCode: 400);
            var record = await db.Records.AsNoTracking().FirstOrDefaultAsync(r =>
                r.AccountId == account.Id && r.SubmissionId == package.SubmissionId, request.HttpContext.RequestAborted);
            if (record is not null)
                return Results.Json(new { recordGid = record.Gid, duplicate = true, status = record.Status },
                    JsonSerializerOptions.Web);

            var (saved, importError) = await AttemptImportService.ConfirmAsync(
                db, account, package, request.Headers["x-qbank-device"].ToString(), Api.Now(),
                request.HttpContext.RequestAborted);
            if (saved is null) return importError==AttemptImportService.HistoryLocked?Api.Error(409,"ATTEMPT_HISTORY_LOCKED",importError):Api.Error(400, "ATTEMPT_IMPORT_INVALID", importError ?? "导入失败");
            return Results.Json(new
            {
                recordGid = saved.Gid,
                status = saved.Status,
                submissionId = saved.SubmissionId,
                duplicate = false,
                gradingRequired = saved.Status == "done",
            }, JsonSerializerOptions.Web);
        });

        return app;
    }

    /// <summary>支持 JSON body、单个 .json 文件和含 manifest.json 的 .zip。</summary>
    private static async Task<(JsonElement? Root, string? Error)> ReadPackageAsync(HttpRequest request)
    {
        try
        {
            if (request.HasFormContentType)
            {
                var form = await request.ReadFormAsync(request.HttpContext.RequestAborted);
                var file = form.Files.GetFile("file") ?? form.Files.FirstOrDefault();
                if (file is null || file.Length <= 0) return (null, "请选择作答包文件");
                if (file.Length > MaxPackageBytes) return (null, "作答包超过 25MB");
                await using var stream = file.OpenReadStream();
                if (file.FileName.EndsWith(".zip", StringComparison.OrdinalIgnoreCase))
                    return await ReadZipAsync(stream, request.HttpContext.RequestAborted);
                using var doc = await JsonDocument.ParseAsync(stream, cancellationToken: request.HttpContext.RequestAborted);
                return (doc.RootElement.Clone(), null);
            }

            if (request.ContentLength > MaxPackageBytes) return (null, "作答包超过 25MB");
            // 走统一的有界读取：分块传输（无 Content-Length）也不会无界读入内存。
            var root = await Api.ReadJson(request, MaxPackageBytes);
            return root is null ? (null, "作答包超过 25MB 或 JSON 格式无效") : (root, null);
        }
        catch (JsonException)
        {
            return (null, "JSON 格式无效");
        }
        catch (InvalidDataException ex)
        {
            return (null, ex.Message);
        }
        catch (OperationCanceledException)
        {
            throw;
        }
        catch
        {
            return (null, "作答包读取失败");
        }
    }

    private static async Task<(JsonElement? Root, string? Error)> ReadZipAsync(Stream stream, CancellationToken ct)
    {
        using var archive = new ZipArchive(stream, ZipArchiveMode.Read, leaveOpen: false);
        if (archive.Entries.Count > 200) return (null, "ZIP 最多包含 200 个条目");
        long total = 0;
        JsonElement? manifest = null;
        foreach (var entry in archive.Entries)
        {
            if (entry.FullName.Length > 260 || Path.IsPathRooted(entry.FullName)
                || entry.FullName.Contains("..", StringComparison.Ordinal)
                || entry.FullName.Contains('\\')
                || entry.FullName.StartsWith('/'))
                return (null, "ZIP 包含不安全的路径");
            total += entry.Length;
            if (total > MaxUncompressedBytes) return (null, "ZIP 解压后超过 100MB");
            if (entry.FullName == "manifest.json" || entry.FullName.EndsWith("/manifest.json", StringComparison.OrdinalIgnoreCase))
            {
                if (manifest is not null) return (null, "ZIP 只能有一个 manifest.json");
                if (entry.Length > MaxPackageBytes) return (null, "manifest.json 过大");
                await using var entryStream = entry.Open();
                using var doc = await JsonDocument.ParseAsync(entryStream, cancellationToken: ct);
                manifest = doc.RootElement.Clone();
            }
        }
        if (manifest is null) return (null, "ZIP 缺少 manifest.json");
        await Task.CompletedTask;
        return (manifest, null);
    }
}
