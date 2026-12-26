using System.Text.Json;
using Microsoft.EntityFrameworkCore;
using C = QBank.Server.Contracts.EssayTrainingContract;

namespace QBank.Server.Endpoints.Content;

/// <summary>S1 第一片：仅编辑端校验手动配置及真实题面版本。不持久化或发布，也不开放申论学习入口。</summary>
public static class EssayConfigurationEndpoints
{
    private const int MaxConfigurationBytes = 1024 * 1024;

    public static IEndpointRouteBuilder MapEssayConfigurationEndpoints(this IEndpointRouteBuilder app)
    {
        // 显式 /editor 路径，MapRoleAliases 不会生成学习端或旧裸路由。
        app.MapPost("/v1/editor/papers/{paperGid}/essay/validate", async (
            HttpContext context, QBankDbContext db, string paperGid, IConfiguration configuration) =>
        {
            var request = context.Request;
            var account = await Api.Auth(request, db, Api.Now());
            if (account is null) return Api.Unauthorized();
            if (!configuration.GetValue<bool>("Training:EnableEssayConfigurationPreview"))
                return Api.Error(503, "ESSAY_PREVIEW_DISABLED", "申论配置预检尚未开放");
            context.Response.Headers.CacheControl = "no-store";
            var paper = await ContentStore.LoadPaperAsync(db, account.Id, paperGid);
            if (paper is null) return Api.Error(404, "NOT_FOUND", "找不到试卷");
            var body = await Api.ReadJson(request, MaxConfigurationBytes);
            if (body is not { ValueKind: JsonValueKind.Object } root
                || !root.TryGetProperty("schemaVersion", out var version)
                || version.ValueKind != JsonValueKind.Number || !version.TryGetInt32(out var v) || v != C.SchemaVersion
                || !root.TryGetProperty("baseRev", out var rev)
                || rev.ValueKind != JsonValueKind.Number || !rev.TryGetInt32(out var baseRev)
                || !root.TryGetProperty("configuration", out var draft) || draft.ValueKind != JsonValueKind.Object)
                return Api.Error(400, "BAD_CONFIGURATION", "缺少版本或申论配置");
            if (baseRev != paper.Rev)
                return Api.Error(409, "REVISION_CONFLICT", "试卷已更新，请刷新后重查", new { paperGid, serverRev = paper.Rev });

            C.Paper spec;
            try { spec = draft.Deserialize<C.Paper>(JsonSerializerOptions.Web)!; }
            catch (JsonException) { return Api.Error(400, "BAD_CONFIGURATION", "申论配置格式有误"); }
            if (spec is null) return Api.Error(400, "BAD_CONFIGURATION", "缺少申论配置");
            if (spec.Gid != paper.Gid || spec.Revision != paper.ContentRev)
                return Api.Error(409, "CONTENT_VERSION_CONFLICT", "配置与当前试卷内容版本不匹配",
                    new { paperGid, contentRev = paper.ContentRev });

            var issues = C.Validate(spec).ToList();
            var actual = await db.Questions.AsNoTracking().Where(q => q.PaperGid == paperGid && q.Disabled == 0)
                .OrderBy(q => q.Position).ThenBy(q => q.Gid)
                .Select(q => new { q.Gid, q.Rev, q.Position, q.Type, q.Score }).ToListAsync();
            var supplied = (spec.Questions ?? []).Where(q => q is not null && !string.IsNullOrWhiteSpace(q.Gid))
                .GroupBy(q => q.Gid, StringComparer.Ordinal).ToDictionary(group => group.Key, group => group.First(), StringComparer.Ordinal);
            var ownQuestions = actual.Select(q => q.Gid).ToHashSet(StringComparer.Ordinal);
            // 每道实际题须人工填写；不从题干、旧类型或 AI 推断细分题型和材料关联。
            foreach (var q in actual)
            {
                if (q.Type != "subjective")
                    issues.Add(new(q.Gid, "type", "NOT_SUBJECTIVE"));
                if (!supplied.TryGetValue(q.Gid, out var configured))
                {
                    issues.Add(new(q.Gid, "configuration", "MISSING_QUESTION_CONFIGURATION"));
                    continue;
                }
                if (configured.Revision != q.Rev)
                    issues.Add(new(q.Gid, "revision", "QUESTION_VERSION_CHANGED"));
                if (!double.IsFinite(q.Score) || q.Score <= 0
                    || Math.Abs(q.Score * 100 - configured.FullCentipoints) > 0.000001)
                    issues.Add(new(q.Gid, "fullCentipoints", "QUESTION_SCORE_MISMATCH"));
            }
            foreach (var qid in supplied.Keys.Where(id => !ownQuestions.Contains(id)))
                issues.Add(new(qid, "questionGid", "QUESTION_NOT_IN_PAPER"));

            var positions = actual.ToDictionary(q => q.Gid, q => (int?)q.Position, StringComparer.Ordinal);
            var result = issues.Select(i => new
            {
                i.QuestionGid,
                position = i.QuestionGid is not null && positions.TryGetValue(i.QuestionGid, out var pos) ? pos : null,
                i.Field, i.Code,
            }).ToList();
            // This is a read-only preview. A valid preview is not publication or learning eligibility.
            return Results.Json(new
            {
                schemaVersion = C.SchemaVersion,
                paperGid,
                paperRev = paper.Rev,
                paperContentRev = paper.ContentRev,
                valid = result.Count == 0,
                readyToPublish = false,
                previewOnly = true,
                issues = result,
            }, JsonSerializerOptions.Web);
        });
        return app;
    }
}
