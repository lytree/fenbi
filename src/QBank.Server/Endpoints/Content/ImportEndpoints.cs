using System.Text.Json;
using Microsoft.EntityFrameworkCore;

namespace QBank.Server.Endpoints.Content;

/// <summary>
/// 导入解析（docs/21 §8）：上传文件 → 候选题目 + 异常清单，只读不写题库。
/// 选定候选后由 Web 端组装成试卷，再走 /v1/papers 的写接口。
/// </summary>
public static class ImportEndpoints
{
    private static readonly JsonSerializerOptions Json = Api.PushJson;

    public static IEndpointRouteBuilder MapImportEndpoints(this IEndpointRouteBuilder app)
    {
        // 管理端导入不限制文件体积：Kestrel 请求体上限与 multipart 上限已在 Program 里全局放开。
        app.MapPost("/v1/imports", async (HttpRequest request, QBankDbContext db) =>
        {
            var account = await Api.Auth(request, db, Api.Now());
            if (account is null) return Api.Unauthorized();

            string fileName;
            byte[] bytes;
            if (request.HasFormContentType)
            {
                var form = await request.ReadFormAsync();
                var file = form.Files.FirstOrDefault(f => f.Name == "file") ?? form.Files.FirstOrDefault();
                if (file is null || file.Length == 0) return Api.Error(400, "BAD_REQUEST", "没有上传文件");
                if (file.Length > Array.MaxLength) return Api.Error(413, "PAYLOAD_TOO_LARGE", "导入文件过大");
                fileName = file.FileName;
                // 长度已知：只分配一次精确数组，避免 MemoryStream + ToArray 双份缓冲。
                bytes = new byte[(int)file.Length];
                await using var stream = file.OpenReadStream();
                var offset = 0;
                while (offset < bytes.Length)
                {
                    var read = await stream.ReadAsync(bytes.AsMemory(offset));
                    if (read == 0) break;
                    offset += read;
                }
                if (offset == 0) return Api.Error(400, "BAD_REQUEST", "没有上传文件");
                if (offset < bytes.Length) Array.Resize(ref bytes, offset);
            }
            else
            {
                var root = await Api.ReadJson(request, Api.MaxFileBytes);
                if (root is null) return Api.Error(400, "BAD_JSON", "请求不是合法 JSON");
                fileName = Api.Text(root.Value, "fileName", "import.txt");
                var text = Api.Text(root.Value, "text");
                if (string.IsNullOrWhiteSpace(text))
                {
                    return Api.Error(400, "BAD_REQUEST", "缺 fileName / text 或 multipart 文件");
                }
                bytes = System.Text.Encoding.UTF8.GetBytes(text);
            }

            var now = Api.Now();
            var row = new ImportRow
            {
                ImportId = Guid.NewGuid().ToString(),
                AccountId = account.Id,
                DeviceId = request.Headers["x-qbank-device"].ToString(),
                FileName = Path.GetFileName(fileName),
                Status = "parsing",
                CreatedAt = now,
                UpdatedAt = now,
            };

            var candidateCount = 0;
            var issueCount = 0;
            try
            {
                var result = ImportParser.Parse(row.FileName, bytes);
                candidateCount = result.Candidates.Count;
                issueCount = result.Issues.Count;
                row.Status = "ready";
                row.CandidatesJson = JsonSerializer.Serialize(result.Candidates, Json);
                row.IssuesJson = JsonSerializer.Serialize(result.Issues, Json);
            }
            catch (InvalidOperationException ex)
            {
                // 解析器主动给出的用户可读提示（文件类型、表头、空内容）。
                row.Status = "failed";
                row.Error = ex.Message;
            }
            catch (Exception ex)
            {
                // 其他异常可能来自 OpenXML/压缩/IO，消息里可能带内部路径，只进日志。
                row.Status = "failed";
                row.Error = "文件解析失败，请检查格式后重试";
                request.HttpContext.RequestServices
                    .GetRequiredService<ILoggerFactory>()
                    .CreateLogger("QBank.Import")
                    .LogError(ex, "导入解析失败 requestId={RequestId} file={File}",
                        request.HttpContext.TraceIdentifier, Path.GetFileName(fileName));
            }

            // 解析失败也保留任务，方便按 importId 查询原因。201 表示任务已创建，能否提交取决于 status。
            db.Imports.Add(row);
            Audit.Write(db, account.Id, row.DeviceId, "imports.parse", "import", row.ImportId,
                row.Status, now);
            await db.SaveChangesAsync();

            return Results.Json(new
            {
                importId = row.ImportId,
                status = row.Status,
                fileName = row.FileName,
                error = row.Error.Length > 0 ? row.Error : null,
                candidateCount,
                issueCount,
            }, Json, statusCode: 201);
        });

        app.MapGet("/v1/imports/{importId}", async (HttpRequest request, QBankDbContext db, string importId) =>
        {
            var account = await Api.Auth(request, db, Api.Now());
            if (account is null) return Api.Unauthorized();
            var row = await db.Imports.AsNoTracking()
                .FirstOrDefaultAsync(i => i.ImportId == importId && i.AccountId == account.Id);
            if (row is null) return Api.Error(404, "NOT_FOUND", "找不到这次导入任务");

            return Results.Json(new
            {
                importId = row.ImportId,
                status = row.Status,
                fileName = row.FileName,
                error = row.Error.Length > 0 ? row.Error : null,
                createdAt = row.CreatedAt,
                updatedAt = row.UpdatedAt,
                candidates = Api.ParseJson(row.CandidatesJson, Array.Empty<object>()),
                issues = Api.ParseJson(row.IssuesJson, Array.Empty<object>()),
            }, Json);
        });

        // 确认入库：候选可在浏览器中逐题修改；整批事务，不覆盖未包含的既有题目。
        app.MapPost("/v1/imports/{importId}/commit", async (HttpRequest request, QBankDbContext db, string importId) =>
        {
            var account = await Api.Auth(request, db, Api.Now());
            if (account is null) return Api.Unauthorized();
            var import = await db.Imports.FirstOrDefaultAsync(i =>
                i.ImportId == importId && i.AccountId == account.Id);
            if (import is null) return Api.Error(404, "NOT_FOUND", "找不到这次导入任务");

            var root = await Api.ReadJson(request, Api.MaxJsonBytes);
            if (root is null) return Api.Error(400, "BAD_JSON", "请求不是合法 JSON");
            var now = Api.Now();
            var (results, error) = await ImportCommitService.CommitAsync(
                db, account, import, root.Value, request.Headers["x-qbank-device"].ToString(), now,
                request.HttpContext.RequestAborted);
            if (error is not null)
            {
                var code = error == "IMPORT_REVISION_CONFLICT" ? "REVISION_CONFLICT" :
                    error == "DUPLICATE_CHOICE_REQUIRED" ? "DUPLICATE_CHOICE_REQUIRED" : "IMPORT_COMMIT_INVALID";
                var status = code == "REVISION_CONFLICT" ? 409 : 400;
                return Api.Error(status, code, error, new { results });
            }

            return Results.Json(new
            {
                importId,
                status = "confirmed",
                confirmedAt = import.ConfirmedAt,
                targetPaperGid = import.TargetPaperGid,
                results,
            }, Json);
        });

        app.MapGet("/v1/imports/{importId}/duplicates", async (
            HttpRequest request, QBankDbContext db, string importId, string paperGid) =>
        {
            var account = await Api.Auth(request, db, Api.Now());
            if (account is null) return Api.Unauthorized();
            var import = await db.Imports.AsNoTracking().FirstOrDefaultAsync(i =>
                i.ImportId == importId && i.AccountId == account.Id);
            if (import is null) return Api.Error(404, "NOT_FOUND", "找不到这次导入任务");
            var paper = await ContentStore.LoadPaperAsync(db, account.Id, paperGid);
            if (paper is null) return Api.Error(404, "NOT_FOUND", "找不到目标试卷");

            var questions = await db.Questions.AsNoTracking().Where(q => q.PaperGid == paperGid).ToListAsync();
            var byStem = questions.GroupBy(q => StemKey(q.Stem))
                .Where(g => g.Key.Length > 0).ToDictionary(g => g.Key, g => g.First());
            using var doc = JsonDocument.Parse(import.CandidatesJson);
            var candidates = doc.RootElement.EnumerateArray().FirstOrDefault();
            var matches = new List<object>();
            if (candidates.ValueKind != JsonValueKind.Undefined)
            {
                foreach (var item in candidates.GetProperty("questions").EnumerateArray())
                {
                    var stem = Api.Text(item, "stem");
                    if (!byStem.TryGetValue(StemKey(stem), out var duplicate)) continue;
                    matches.Add(new
                    {
                        tempId = Api.Text(item, "tempId"),
                        duplicateOf = duplicate.Gid,
                        baseRev = duplicate.Rev,
                        position = duplicate.Position,
                        stem = duplicate.Stem,
                    });
                }
            }
            return Results.Json(new { paperGid, matches }, Json);
        });

        return app;
    }

    private static string StemKey(string stem) =>
        new((stem ?? "").Where(c => !char.IsWhiteSpace(c)).ToArray());
}
