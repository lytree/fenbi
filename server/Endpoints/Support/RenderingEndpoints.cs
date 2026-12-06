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
            PaperFingerprint fingerprint, PaperRenderModelBuilder builder, string gid, string? mode) =>
        {
            var account = await Api.Auth(request, db, Api.Now());
            if (account is null) return Api.Unauthorized();
            var paper = await ContentStore.LoadPaperAsync(db, account.Id, gid);
            if (paper is null) return Api.Error(404, "NOT_FOUND", "找不到这份试卷");
            var source = await LoadSourceAsync(db, paper);
            var hash = fingerprint.Compute(source);
            var answerMode = AnswerModes.Normalize(mode);
            var model = builder.Build(source, answerMode, hash);
            return Results.Json(model, Api.PushJson);
        });

        return app;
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
