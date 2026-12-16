using Microsoft.EntityFrameworkCore;

namespace QBank.Server.Endpoints.Content;

/// <summary>学习端单题读取。</summary>
public static class QuestionReadEndpoints
{
    public static IEndpointRouteBuilder MapQuestionReadEndpoints(this IEndpointRouteBuilder app)
    {
        app.MapGet("/v1/questions/{gid}", async (HttpRequest request, QBankDbContext db, string gid) =>
        {
            var account = await Api.Auth(request, db, Api.Now());
            if (account is null) return Api.Unauthorized();
            var question = await ContentStore.LoadQuestionAsync(db, account.Id, gid);
            if (question is null || !await db.VisiblePapers(request).AnyAsync(p => p.Gid == question.PaperGid))
                return Api.Error(404, "NOT_FOUND", "找不到这道题");
            return Results.Json(ContentStore.QuestionDto(question));
        });

        return app;
    }
}
