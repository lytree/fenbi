using Microsoft.EntityFrameworkCore;

namespace QBank.Server.Endpoints.Content;

/// <summary>学习端讲解读取；讲稿保存仍属于编辑器。</summary>
public static class LessonReadEndpoints
{
    public static IEndpointRouteBuilder MapLessonReadEndpoints(this IEndpointRouteBuilder app)
    {
        app.MapGet("/v1/lessons/{questionGid}", async (HttpRequest request, QBankDbContext db, string questionGid) =>
        {
            var account = await Api.Auth(request, db, Api.Now());
            if (account is null) return Api.Unauthorized();
            var question = await ContentStore.LoadQuestionAsync(db, account.Id, questionGid);
            if (question is null) return Api.Error(404, "NOT_FOUND", "找不到这道题");
            var row = await db.LessonScripts.AsNoTracking()
                .FirstOrDefaultAsync(s => s.QuestionGid == questionGid && s.AccountId == account.Id);
            var saved = row is null ? null : Api.ParseJson(row.ScriptJson, null);
            var invalid = row is null ? new List<string>() : LessonScripts.InvalidOptionRefs(row.ScriptJson, question);
            return Results.Json(new
            {
                saved,
                script = saved,
                currentContentVersion = LessonScripts.QuestionFingerprint(question),
                invalidOptionRefs = invalid,
                rev = row?.Rev ?? 0,
                updatedAt = row?.UpdatedAt ?? 0,
            });
        });

        return app;
    }
}
