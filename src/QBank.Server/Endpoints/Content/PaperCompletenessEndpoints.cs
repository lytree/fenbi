using Microsoft.EntityFrameworkCore;
using QBank.Server.Domain;

namespace QBank.Server.Endpoints.Content;

public static class PaperCompletenessEndpoints
{
    /// <summary>逐题完整度与汇总；只读，不阻止保存缺答案/缺解析的草稿。</summary>
    public static IEndpointRouteBuilder MapPaperCompletenessEndpoints(this IEndpointRouteBuilder app)
    {
        app.MapGet("/v1/papers/{paperGid}/completeness", async (
            HttpRequest request, QBankDbContext db, string paperGid) =>
        {
            var account = await Api.Auth(request, db, Api.Now());
            if (account is null) return Api.Unauthorized();
            var paper = await ContentStore.LoadPaperAsync(db, account.Id, paperGid);
            if (paper is null) return Api.Error(404, "NOT_FOUND", "找不到试卷");
            var questions = await db.Questions.AsNoTracking()
                .Where(q => q.PaperGid == paperGid && q.Disabled == 0)
                .OrderBy(q => q.Position).ThenBy(q => q.Gid).ToListAsync();
            var overrides = await db.QuestionBatchOverrides.AsNoTracking()
                .Where(x => x.AccountId == account.Id && x.PaperGid == paperGid)
                .ToDictionaryAsync(x => x.QuestionGid);
            var items = questions.Select(q =>
            {
                var report = QuestionCompleteness.Evaluate(q);
                overrides.TryGetValue(q.Gid, out var flags);
                return new
                {
                    questionGid = q.Gid,
                    scoreManual = flags?.ScoreManual == 1,
                    typeManual = flags?.TypeManual == 1,
                    position = q.Position,
                    type = report.Type,
                    report.ContentComplete,
                    answerReady = report.AnswerReady,
                    autoGradable = report.AutoGradable,
                    analysisMissing = report.AnalysisMissing,
                    rubricMissing = report.RubricMissing,
                    scoreValid = report.ScoreValid,
                    issues = report.Issues,
                };
            }).ToList();
            return Results.Json(new
            {
                paperGid,
                total = items.Count,
                contentComplete = items.Count(i => i.ContentComplete),
                answerReady = items.Count(i => i.answerReady),
                autoGradable = items.Count(i => i.autoGradable),
                analysisMissing = items.Count(i => i.analysisMissing),
                rubricMissing = items.Count(i => i.rubricMissing),
                errors = items.Sum(i => i.issues.Count(x => x.Severity == "error")),
                warnings = items.Sum(i => i.issues.Count(x => x.Severity == "warning")),
                items,
            }, System.Text.Json.JsonSerializerOptions.Web);
        });
        return app;
    }
}
