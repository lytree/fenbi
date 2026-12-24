using Microsoft.EntityFrameworkCore;
using QBank.Server.Grading;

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
            var teachingLibraries = ContentStore.TeachingLibraries(db, account.Id);
            var keyword = (q ?? "").Trim();
            var skip = Math.Max(offset ?? 0, 0);
            var take = Math.Clamp(limit ?? 50, 1, 200);

            // 过滤条件统一作用在实体上，避免先投影成 record 再访问其成员导致 EF 无法翻译
            var visiblePapers = db.VisiblePapers(request);
            var scoped = db.Questions.AsNoTracking().Where(x =>
                visiblePapers.Any(p => p.Gid == x.PaperGid &&
                    db.PaperSets.Any(s => s.Gid == p.SetGid &&
                        teachingLibraries.Any(l => l.Gid == s.LibraryGid))));

            if (includeDisabled != true) scoped = scoped.Where(x => x.Disabled == 0);
            if (!string.IsNullOrWhiteSpace(type) && type != "all") scoped = scoped.Where(x => x.Type == type);
            if (!string.IsNullOrWhiteSpace(profile) && profile != "all")
                scoped = scoped.Where(x => db.Papers.Any(p => p.Gid == x.PaperGid && p.Profile == profile));
            if (!string.IsNullOrWhiteSpace(subject)) scoped = scoped.Where(x => x.Subject == subject);
            if (difficulty is > 0) scoped = scoped.Where(x => x.Difficulty == difficulty);
            if (!string.IsNullOrWhiteSpace(setId))
                scoped = scoped.Where(x => db.Papers.Any(p => p.Gid == x.PaperGid && p.SetGid == setId));
            if (!string.IsNullOrWhiteSpace(paperId)) scoped = scoped.Where(x => x.PaperGid == paperId);
            if (!string.IsNullOrWhiteSpace(missing) && missing != "all")
            {
                scoped = missing switch
                {
                    "answer" => scoped.Where(x => x.Answer.Trim() == ""),
                    "analysis" => scoped.Where(x => x.Analysis.Trim() == ""),
                    "knowledge" => scoped.Where(x => x.Knowledge.Trim() == ""),
                    _ => scoped,
                };
            }
            if (keyword.Length > 0)
            {
                var like = $"%{Api.EscapeLike(keyword)}%";
                scoped = scoped.Where(x =>
                    EF.Functions.Like(x.Stem, like, "\\") ||
                    EF.Functions.Like(x.Material, like, "\\") ||
                    EF.Functions.Like(x.Analysis, like, "\\") ||
                    EF.Functions.Like(x.OptionsJson, like, "\\") ||
                    EF.Functions.Like(x.Knowledge, like, "\\") ||
                    EF.Functions.Like(x.Keywords, like, "\\"));
            }

            if (missing == "answer")
            {
                var valid = (await ScoringBasisCounts.ValidBlankAnswers(scoped)).Select(x => x.Gid).ToArray();
                if (valid.Length > 0) scoped = scoped.Where(x => !valid.Contains(x.Gid));
            }
            var total = await scoped.CountAsync();
            var rows = await (from x in scoped
                              join p in db.Papers on x.PaperGid equals p.Gid
                              join s in db.PaperSets on p.SetGid equals s.Gid
                              join l in db.Libraries on s.LibraryGid equals l.Gid
                              where teachingLibraries.Any(allowed => allowed.Gid == l.Gid)
                              orderby x.UpdatedAt descending
                              select new SearchHit(x, p.Name, s.Gid, s.Title, p.Profile))
                             .Skip(skip)
                             .Take(take)
                             .ToListAsync();

            var items = rows.Select(hit =>
            {
                var question = hit.Question;
                var missingAnswer = !ServerGradingEngine.HasScoringBasis(question.Type, question.Answer, question.Keywords, question.GradingJson, question.Score);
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
