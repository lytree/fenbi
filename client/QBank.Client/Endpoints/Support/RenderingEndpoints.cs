using System.Text.Json;
using Microsoft.EntityFrameworkCore;
using QBank.Rendering;

namespace QBank.Server.Endpoints.Support;

public static class RenderingEndpoints
{
    public static IEndpointRouteBuilder MapRenderingEndpoints(this IEndpointRouteBuilder app)
    {
        app.MapPost("/v1/rendering/formulas", async (HttpRequest request, QBankDbContext db,
            IFormulaRenderer renderer) =>
        {
            var account = await Api.Auth(request, db, Api.Now());
            if (account is null) return Api.Unauthorized();
            var body = await Api.ReadJson(request, 2 * 1024 * 1024);
            if (body is null || !body.Value.TryGetProperty("items", out var items) || items.ValueKind != JsonValueKind.Array)
                return Api.Error(400, "BAD_REQUEST", "缺少 items");
            var requests = new List<FormulaRequest>();
            foreach (var item in items.EnumerateArray())
            {
                if (requests.Count >= 128) return Api.Error(413, "TOO_MANY_FORMULAS", "单批最多 128 个公式");
                var tex = Api.Text(item, "tex");
                if (string.IsNullOrWhiteSpace(tex)) continue;
                var display = item.TryGetProperty("display", out var d) && d.ValueKind == JsonValueKind.True;
                var theme = Api.Text(item, "theme", FormulaThemes.Light);
                if (theme is not (FormulaThemes.Light or FormulaThemes.Dark))
                    return Api.Error(400, "VALIDATION_FAILED", "theme 必须是 light 或 dark");
                requests.Add(new FormulaRequest(tex, display, theme));
            }
            var result = await renderer.RenderAsync(account.Id, requests, request.HttpContext.RequestAborted);
            return Results.Json(result, Api.PushJson);
        });

        app.MapGet("/v1/rendering/formulas/{key}", async (HttpRequest request, QBankDbContext db,
            IFormulaCache cache, string key) =>
        {
            var account = await Api.Auth(request, db, Api.Now());
            if (account is null) return Api.Unauthorized();
            if (key.Length != 64 || !key.All(Uri.IsHexDigit)) return Api.Error(404, "NOT_FOUND", "公式不存在");
            try
            {
                var path = cache.GetSvgPath(account.Id, key);
                request.HttpContext.Response.Headers.CacheControl = "private, max-age=31536000, immutable";
                request.HttpContext.Response.Headers["X-Content-Type-Options"] = "nosniff";
                request.HttpContext.Response.Headers.ContentSecurityPolicy = "default-src 'none'; style-src 'unsafe-inline'";
                return Results.File(path, "image/svg+xml");
            }
            catch (FileNotFoundException)
            {
                return Api.Error(404, "NOT_FOUND", "公式不存在");
            }
        });

        app.MapGet("/v1/papers/{gid}/render-manifest", async (HttpRequest request, QBankDbContext db,
            PaperFingerprint fingerprint, PaperRenderModelBuilder builder, IFormulaRenderer renderer,
            MediaStore store, string gid, string? mode) =>
        {
            var account = await Api.Auth(request, db, Api.Now());
            if (account is null) return Api.Unauthorized();
            var paper = await ContentStore.LoadPaperAsync(db, account.Id, gid);
            if (paper is null) return Api.Error(404, "NOT_FOUND", "找不到这份试卷");
            var source = await LoadSourceAsync(db, paper);
            var hash = fingerprint.Compute(source);
            var answerMode = AnswerModes.Normalize(mode);
            var model = builder.Build(source, answerMode, hash);
            var formulaResult = await renderer.RenderAsync(account.Id,
                model.Formulas.Select(f => new FormulaRequest(f.Tex, f.Display)).ToList(),
                request.HttpContext.RequestAborted);
            var assets = formulaResult.Items.ToDictionary(f => f.Key, StringComparer.Ordinal);
            foreach (var resource in model.Resources.Where(r => r.Kind == "formula"))
            {
                if (resource.Key is not { } key || !assets.TryGetValue(key, out var asset)) continue;
                resource.Status = asset.Status;
                resource.ErrorCode = asset.ErrorCode;
                resource.WidthEm = asset.WidthEm;
                resource.HeightEm = asset.HeightEm;
                resource.DepthEm = asset.DepthEm;
                resource.BaselineEm = asset.BaselineEm;
            }
            var images = await ResolveImagesAsync(db, store, account.Id, model.Images);
            foreach (var resource in model.Resources.Where(r => r.Kind == "image"))
                resource.Status = images.ContainsKey(resource.Reference) ? "ready" : "missing";
            return Results.Json(model, Api.PushJson);
        });

        app.MapPost("/v1/papers/{gid}/exports", async (HttpRequest request, QBankDbContext db,
PaperFingerprint fingerprint, PaperRenderModelBuilder builder,
            PaperExportService exports, MediaStore mediaStore, string gid, string? mode) =>
        {
            var account = await Api.Auth(request, db, Api.Now());
            if (account is null) return Api.Unauthorized();
            var paper = await ContentStore.LoadPaperAsync(db, account.Id, gid);
            if (paper is null) return Api.Error(404, "NOT_FOUND", "找不到这份试卷");
            if (!exports.IsAvailable) return Api.Error(503, "RENDERER_UNAVAILABLE", "排版工具不可用");
            var source = await LoadSourceAsync(db, paper);
            var answerMode = AnswerModes.Normalize(mode);
            var model = builder.Build(source, answerMode, fingerprint.Compute(source));
            var images = await ResolveImagesAsync(db, mediaStore, account.Id, model.Images);
            var job = exports.Start(account.Id, source, answerMode,
                (_, reference, _) => Task.FromResult(images.GetValueOrDefault(reference)));
            return Results.Json(JobDto(job), Api.PushJson);
        });

        app.MapGet("/v1/papers/{gid}/exports/{id}", async (HttpRequest request, QBankDbContext db,
PaperFingerprint fingerprint, PaperExportService exports,
            string gid, string id) =>
        {
            var account = await Api.Auth(request, db, Api.Now());
            if (account is null) return Api.Unauthorized();
            var paper = await ContentStore.LoadPaperAsync(db, account.Id, gid);
            if (paper is null) return Api.Error(404, "NOT_FOUND", "找不到这份试卷");
            var source = await LoadSourceAsync(db, paper);
            var currentFingerprint = fingerprint.Compute(source);
            var expectedId = PaperExportService.ExportId(account.Id, gid, currentFingerprint,
                exports.Get(account.Id, gid, id)?.AnswerMode ?? AnswerModes.Student);
            if (!string.Equals(id, expectedId, StringComparison.Ordinal))
                return Api.Error(409, "CONTENT_CHANGED", "试卷内容或答案模式已变化，请重新导出");
            var job = exports.Get(account.Id, gid, id);
            if (job is null) return Api.Error(404, "NOT_FOUND", "导出任务不存在");
            return Results.Json(JobDto(job), Api.PushJson);
        });

        app.MapGet("/v1/papers/{gid}/exports/{id}/pdf", async (HttpRequest request, QBankDbContext db,
PaperFingerprint fingerprint, PaperExportService exports,
            string gid, string id) =>
        {
            var access = await AuthorizeArtifactAsync(request, db, fingerprint, exports, gid, id);
            if (access.Error is not null) return access.Error;
            var artifact = access.Job!.Artifact!;
            request.HttpContext.Response.Headers.CacheControl = "private, no-store";
            request.HttpContext.Response.Headers["X-Content-Type-Options"] = "nosniff";
            return Results.File(artifact.PdfPath, "application/pdf", $"qbank-{access.Job.AnswerMode}.pdf");
        });

        app.MapGet("/v1/papers/{gid}/exports/{id}/pages/{page:int}", async (HttpRequest request, QBankDbContext db,
PaperFingerprint fingerprint, PaperExportService exports,
            string gid, string id, int page) =>
        {
            var access = await AuthorizeArtifactAsync(request, db, fingerprint, exports, gid, id);
            if (access.Error is not null) return access.Error;
            var artifact = access.Job!.Artifact!;
            if (page < 1 || page > artifact.PagePaths.Count) return Api.Error(404, "NOT_FOUND", "页面不存在");
            request.HttpContext.Response.Headers.CacheControl = "private, no-store";
            request.HttpContext.Response.Headers["X-Content-Type-Options"] = "nosniff";
            request.HttpContext.Response.Headers.ContentSecurityPolicy = "default-src 'none'; style-src 'unsafe-inline'";
            return Results.File(artifact.PagePaths[page - 1], "image/svg+xml");
        });

        return app;
    }

    private static object JobDto(PaperExportJob job) => new
    {
        id = job.Id,
        status = job.Status,
        mode = job.AnswerMode,
        fingerprint = job.Fingerprint,
        pageCount = job.Artifact?.PageCount ?? 0,
        errorCode = job.ErrorCode,
        pdfUrl = job.Status == "ready" ? $"/v1/papers/{job.PaperGid}/exports/{job.Id}/pdf" : null,
        pageUrlTemplate = job.Status == "ready" ? $"/v1/papers/{job.PaperGid}/exports/{job.Id}/pages/{{page}}" : null,
    };

    private static async Task<(PaperExportJob? Job, IResult? Error)> AuthorizeArtifactAsync(
        HttpRequest request, QBankDbContext db, PaperFingerprint fingerprint,
        PaperExportService exports, string gid, string id)
    {
        var account = await Api.Auth(request, db, Api.Now());
        if (account is null) return (null, Api.Unauthorized());
        var paper = await ContentStore.LoadPaperAsync(db, account.Id, gid);
        if (paper is null) return (null, Api.Error(404, "NOT_FOUND", "找不到这份试卷"));
        var job = exports.Get(account.Id, gid, id);
        if (job is null) return (null, Api.Error(404, "NOT_FOUND", "导出任务不存在"));
        var source = await LoadSourceAsync(db, paper);
        var current = fingerprint.Compute(source);
        if (!string.Equals(current, job.Fingerprint, StringComparison.Ordinal) ||
            !string.Equals(id, PaperExportService.ExportId(account.Id, gid, current, job.AnswerMode), StringComparison.Ordinal))
            return (null, Api.Error(409, "CONTENT_CHANGED", "试卷内容已变化，请重新导出"));
        if (job.Status != "ready" || job.Artifact is null)
            return (null, Api.Error(409, "EXPORT_NOT_READY", "导出尚未完成"));
        if (!System.IO.File.Exists(job.Artifact.PdfPath))
            return (null, Api.Error(404, "NOT_FOUND", "导出文件已失效，请重新导出"));
        return (job, null);
    }

    private static async Task<Dictionary<string, string>> ResolveImagesAsync(QBankDbContext db,
        MediaStore store, string accountId, IEnumerable<string> references)
    {
        var result = new Dictionary<string, string>(StringComparer.Ordinal);
        var ids = references.Select(LocalFileId).Where(x => x is not null).Distinct(StringComparer.Ordinal).ToArray();
        if (ids.Length == 0) return result;
        var media = await db.MediaFiles.AsNoTracking()
            .Where(f => f.AccountId == accountId && ids.Contains(f.Id)).ToListAsync();
        var byId = media.ToDictionary(f => f.Id, f => store.Resolve(f.StoragePath), StringComparer.Ordinal);
        foreach (var reference in references)
            if (LocalFileId(reference) is { } id && byId.TryGetValue(id, out var path)) result[reference] = path;
        return result;
    }

    private static string? LocalFileId(string reference)
    {
        if (string.IsNullOrWhiteSpace(reference) || reference.Length > 2048) return null;
        var path = reference;
        if (Uri.TryCreate(reference, UriKind.Absolute, out var uri)) path = uri.AbsolutePath;
        const string marker = "/v1/files/";
        var at = path.IndexOf(marker, StringComparison.OrdinalIgnoreCase);
        if (at < 0) return null;
        var id = path[(at + marker.Length)..].Split('/', '?', '#')[0];
        return id.Length is > 0 and <= 128 ? id : null;
    }

    internal static async Task<PaperSource> LoadSourceAsync(QBankDbContext db, Paper paper)
    {
        var questions = await db.Questions.AsNoTracking()
            .Where(q => q.PaperGid == gidFor(paper))
            .OrderBy(q => q.Position)
            .Select(q => new PaperSourceQuestion
            {
                Gid = q.Gid,
                Position = q.Position,
                Type = q.Type,
                Stem = q.Stem,
                Material = q.Material,
                OptionsJson = q.OptionsJson,
                Answer = q.Answer,
                Analysis = q.Analysis,
                Score = q.Score,
                OptionLayout = q.OptionLayout,
                ResponseJson = q.ResponseJson,
                GradingJson = q.GradingJson,
                Disabled = q.Disabled,
            }).ToListAsync();
        return new PaperSource
        {
            Gid = paper.Gid,
            Name = paper.Name,
            Description = paper.Description,
            Mode = paper.Mode,
            DurationMin = paper.DurationMin,
            TotalScore = paper.TotalScore,
            ConfigJson = paper.ConfigJson,
            ContentRev = paper.ContentRev,
            Questions = questions,
        };
    }

    private static string gidFor(Paper paper) => paper.Gid;
}
