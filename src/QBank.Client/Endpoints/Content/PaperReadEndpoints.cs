using Microsoft.EntityFrameworkCore;

namespace QBank.Server.Endpoints.Content;

/// <summary>学习端整卷读取。PUT /v1/papers/{gid} 仍由 Server 编辑器映射。</summary>
public static class PaperReadEndpoints
{
    public static IEndpointRouteBuilder MapPaperReadEndpoints(this IEndpointRouteBuilder app)
    {
        app.MapGet("/v1/papers/{gid}", async (HttpRequest request, QBankDbContext db, string gid, bool? includeDisabled) =>
        {
            var account = await Api.Auth(request, db, Api.Now());
            if (account is null) return Api.Unauthorized();
            var paper = await db.ReadPaperAsync(request, account.Id, gid);
            if (paper is null) return Api.Error(404, "NOT_FOUND", "找不到这份试卷");
            var questions = await db.Questions.AsNoTracking()
                .Where(q => q.PaperGid == gid && (includeDisabled == true || q.Disabled == 0))
                .OrderBy(q => q.Position)
                .ToListAsync();
            var contentHash = ContentVersioning.PaperHash(paper, questions);
            return Results.Json(new
            {
                paper.Gid,
                paper.SetGid,
                paper.Name,
                paper.Description,
                paper.Mode,
                paper.DurationMin,
                paper.TotalScore,
                paper.Profile,
                paper.ConfigJson,
                paper.SourceKind,
                paper.ExamYear,
                paper.ExamRegion,
                paper.ContentRev,
                paper.Disabled,
                paper.Published,
                paper.AllowDownload,
                paper.Rev,
                paper.UpdatedAt,
                contentHash,
                questions = questions.Select(ContentStore.QuestionDto).ToList(),
            });
        });

        return app;
    }
}
