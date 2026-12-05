using Microsoft.EntityFrameworkCore;

namespace QBank.Server.Endpoints.Content;

internal sealed record SearchHit(Question Question, string PaperName, string SetGid, string SetTitle, string Profile);

public static class SearchEndpoints
{
    public static IEndpointRouteBuilder MapSearchEndpoints(this IEndpointRouteBuilder app)
    {
        app.MapGet("/v1/search", async (HttpRequest request, QBankDbContext db,
            string? q, string? type, string? profile, string? subject, int? difficulty, string? missing,
            bool? includeDisabled, string? setId, string? paperId, int? offset, int? limit) =>
        {
            var account = await Api.Auth(request, db, Api.Now());
            if (account is null) return Api.Unauthorized();
            var keyword = (q ?? "").Trim();
            var skip = Math.Max(offset ?? 0, 0);
            var take = Math.Clamp(limit ?? 50, 1, 200);

            var query =
                from x in db.Questions.AsNoTracking()
                join p in db.Papers on x.PaperGid equals p.Gid
                join s in db.PaperSets on p.SetGid equals s.Gid
                join l in db.Libraries on s.LibraryGid equals l.Gid
                where l.AccountId == account.Id
                select new SearchHit(x, p.Name, s.Gid, s.Title, p.Profile);

            if (includeDisabled != true) query = query.Where(hit => hit.Question.Disabled == 0);
            if (!string.IsNullOrWhiteSpace(type) && type != "all") query = query.Where(hit => hit.Question.Type == type);
            if (!string.IsNullOrWhiteSpace(profile) && profile != "all") query = query.Where(hit => hit.Profile == profile);
            if (!string.IsNullOrWhiteSpace(subject)) query = query.Where(hit => hit.Question.Subject == subject);
            if (difficulty is > 0) query = query.Where(hit => hit.Question.Difficulty == difficulty);
            if (!string.IsNullOrWhiteSpace(setId)) query = query.Where(hit => hit.SetGid == setId);
            if (!string.IsNullOrWhiteSpace(paperId)) query = query.Where(hit => hit.Question.PaperGid == paperId);
            if (!string.IsNullOrWhiteSpace(missing) && missing != "all")
            {
                query = missing switch
                {
                    "answer" => query.Where(hit => hit.Question.Answer.Trim() == ""),
                    "analysis" => query.Where(hit => hit.Question.Analysis.Trim() == ""),
                    "knowledge" => query.Where(hit => hit.Question.Knowledge.Trim() == ""),
                    _ => query,
                };
            }
            if (keyword.Length > 0)
            {
                var like = $"%{Api.EscapeLike(keyword)}%";
                query = query.Where(hit =>
                    EF.Functions.Like(hit.Question.Stem, like, "\\") ||
                    EF.Functions.Like(hit.Question.Material, like, "\\") ||
                    EF.Functions.Like(hit.Question.Analysis, like, "\\") ||
                    EF.Functions.Like(hit.Question.OptionsJson, like, "\\") ||
                    EF.Functions.Like(hit.Question.Knowledge, like, "\\") ||
                    EF.Functions.Like(hit.Question.Keywords, like, "\\"));
            }

            var total = await query.CountAsync();
            var rows = await query
                .OrderByDescending(hit => hit.Question.UpdatedAt)
                .Skip(skip)
                .Take(take)
                .ToListAsync();

            var items = rows.Select(hit =>
            {
                var question = hit.Question;
                var missingAnswer = question.Answer.Trim().Length == 0;
                var missingAnalysis = question.Analysis.Trim().Length == 0;
                var missingKnowledge = question.Knowledge.Trim().Length == 0;
                return new
                {
                    questionGid = question.Gid,
                    paperGid = question.PaperGid,
                    paperName = hit.PaperName,
                    setGid = hit.SetGid,
                    setTitle = hit.SetTitle,
                    type = question.Type,
                    subject = question.Subject,
                    difficulty = question.Difficulty,
                    stem = question.Stem,
                    snippet = Snippet(question.Stem, keyword),
                    position = question.Position,
                    missingAnswer,
                    missingAnalysis,
                    missingKnowledge,
                    hasAnswer = !missingAnswer,
                    hasAnalysis = !missingAnalysis,
                    disabled = question.Disabled != 0,
                    rev = question.Rev,
                    updatedAt = question.UpdatedAt,
                };
            }).ToList();

            return Results.Json(new
            {
                total,
                offset = skip,
                limit = take,
                items,
                // 兼容文档早期的 hits 命名
                hits = items,
            });
        });

        return app;
    }

    private static string Snippet(string stem, string keyword)
    {
        var text = (stem ?? "").Replace("\r", " ").Replace("\n", " ").Trim();
        if (text.Length <= 140) return text;
        if (keyword.Length > 0)
        {
            var index = text.IndexOf(keyword, StringComparison.OrdinalIgnoreCase);
            if (index > 40) text = "…" + text[(index - 30)..];
        }
        return text.Length <= 140 ? text : text[..140] + "…";
    }
}
