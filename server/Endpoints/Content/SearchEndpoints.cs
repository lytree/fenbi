using Microsoft.EntityFrameworkCore;

namespace QBank.Server.Endpoints.Content;

internal sealed record SearchHit(Question Question, string PaperName, string SetTitle);

public static class SearchEndpoints
{
    public static IEndpointRouteBuilder MapSearchEndpoints(this IEndpointRouteBuilder app)
    {
        app.MapGet("/v1/search", async (HttpRequest request, QBankDbContext db, string? q, int? limit) =>
        {
            var account = await Api.Auth(request, db, Api.Now());
            if (account is null) return Api.Unauthorized();
            var keyword = (q ?? "").Trim();
            var take = Math.Clamp(limit ?? 30, 1, 100);

            var query =
                from x in db.Questions.AsNoTracking()
                join p in db.Papers on x.PaperGid equals p.Gid
                join s in db.PaperSets on p.SetGid equals s.Gid
                join l in db.Libraries on s.LibraryGid equals l.Gid
                where l.AccountId == account.Id && x.Disabled == 0
                select new SearchHit(x, p.Name, s.Title);

            if (keyword.Length > 0)
            {
                var like = $"%{Api.EscapeLike(keyword)}%";
                query = query.Where(hit =>
                    EF.Functions.Like(hit.Question.Stem, like, "\\") ||
                    EF.Functions.Like(hit.Question.Material, like, "\\") ||
                    EF.Functions.Like(hit.Question.Analysis, like, "\\"));
            }

            var rows = await query
                .OrderByDescending(hit => hit.Question.UpdatedAt)
                .Take(take)
                .ToListAsync();
            var hits = rows
                .Select(hit => ContentStore.QuestionDto(hit.Question) with { PaperName = hit.PaperName, SetTitle = hit.SetTitle })
                .ToList();
            return Results.Json(new { total = hits.Count, hits });
        });

        return app;
    }
}
