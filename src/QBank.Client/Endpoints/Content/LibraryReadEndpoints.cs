using Microsoft.EntityFrameworkCore;

namespace QBank.Server.Endpoints.Content;

/// <summary>学习端只读题库、试卷组与试卷列表。</summary>
public static class LibraryReadEndpoints
{
    public static IEndpointRouteBuilder MapLibraryReadEndpoints(this IEndpointRouteBuilder app)
    {
        app.MapGet("/v1/libraries", async (HttpRequest request, QBankDbContext db) =>
        {
            var account = await Api.Auth(request, db, Api.Now());
            if (account is null) return Api.Unauthorized();
            var visiblePapers = db.VisiblePapers(request);
            var teachingLibraries = ContentStore.TeachingLibraries(db, account.Id);
            var libraries = await teachingLibraries.AsNoTracking()
                .OrderByDescending(l => l.UpdatedAt)
                .Select(l => new
                {
                    gid = l.Gid,
                    name = l.Name,
                    visibility = l.Visibility,
                    canManageVisibility = l.AccountId == account.Id && account.Role != "student",
                    rev = l.Rev,
                    contentRev = l.ContentRev,
                    updatedAt = l.UpdatedAt,
                    setCount = db.PaperSets.Count(s => s.LibraryGid == l.Gid),
                    paperCount = visiblePapers.Count(p =>
                        db.PaperSets.Any(s => s.Gid == p.SetGid && s.LibraryGid == l.Gid)),
                    questionCount = db.Questions.Count(q =>
                        visiblePapers.Any(p => p.Gid == q.PaperGid
                            && db.PaperSets.Any(s => s.Gid == p.SetGid && s.LibraryGid == l.Gid))),
                })
                .ToListAsync();
            return Results.Json(new { libraries });
        });

        app.MapGet("/v1/sets", async (HttpRequest request, QBankDbContext db, string? libraryGid) =>
        {
            var account = await Api.Auth(request, db, Api.Now());
            if (account is null) return Api.Unauthorized();
            var visiblePapers = db.VisiblePapers(request);
            var teachingLibraries = ContentStore.TeachingLibraries(db, account.Id);
            var query = db.PaperSets.AsNoTracking()
                .Where(s => teachingLibraries.Any(l => l.Gid == s.LibraryGid));
            if (!string.IsNullOrWhiteSpace(libraryGid))
            {
                query = query.Where(s => s.LibraryGid == libraryGid);
            }
            var sets = await query
                .OrderBy(s => s.SortOrder).ThenBy(s => s.Gid)
                .Select(s => new
                {
                    gid = s.Gid,
                    libraryGid = s.LibraryGid,
                    parentGid = s.ParentGid,
                    title = s.Title,
                    source = s.Source,
                    archived = s.Archived != 0,
                    sortOrder = s.SortOrder,
                    rev = s.Rev,
                    contentRev = s.ContentRev,
                    updatedAt = s.UpdatedAt,
                    paperCount = visiblePapers.Count(p => p.SetGid == s.Gid),
                    questionCount = db.Questions.Count(q => q.Disabled == 0
                        && visiblePapers.Any(p => p.Gid == q.PaperGid && p.SetGid == s.Gid)),
                })
                .ToListAsync();
            return Results.Json(new { sets });
        });

        app.MapGet("/v1/papers", async (HttpRequest request, QBankDbContext db, string? setGid,
            string? sourceKind, string? examYear, string? examRegion, string? profile, string? subject,
            bool? includeDisabled) =>
        {
            var account = await Api.Auth(request, db, Api.Now());
            if (account is null) return Api.Unauthorized();
            var visiblePapers = db.VisiblePapers(request);
            var teachingLibraries = ContentStore.TeachingLibraries(db, account.Id);
            var query = visiblePapers.AsNoTracking()
                .Where(p => db.PaperSets.Any(s => s.Gid == p.SetGid
                    && teachingLibraries.Any(l => l.Gid == s.LibraryGid)));
            if (!string.IsNullOrWhiteSpace(setGid))
            {
                query = query.Where(p => p.SetGid == setGid);
            }
            if (includeDisabled != true)
            {
                query = query.Where(p => p.Disabled == 0);
            }
            if (!string.IsNullOrWhiteSpace(sourceKind))
            {
                var normalized = SessionContract.NormalizePaperKind(sourceKind);
                if (normalized is null)
                {
                    return Api.Error(400, "VALIDATION_FAILED",
                        "sourceKind 必须是 real / mock / section / exercise / other",
                        new { field = "sourceKind" });
                }
                query = query.Where(p => p.SourceKind == normalized);
            }
            if (!string.IsNullOrWhiteSpace(examYear))
            {
                var year = examYear.Trim();
                query = query.Where(p => p.ExamYear == year);
            }
            if (!string.IsNullOrWhiteSpace(examRegion))
            {
                var region = examRegion.Trim();
                query = query.Where(p => p.ExamRegion == region);
            }
            if (!string.IsNullOrWhiteSpace(profile))
            {
                var normalizedProfile = profile.Trim().ToUpperInvariant();
                query = query.Where(p => p.Profile == normalizedProfile);
            }
            if (!string.IsNullOrWhiteSpace(subject))
            {
                var module = subject.Trim();
                query = query.Where(p => db.Questions.Any(q =>
                    q.PaperGid == p.Gid && q.Disabled == 0 && q.Subject == module));
            }
            var papers = await query
                .OrderBy(p => p.SortOrder).ThenBy(p => p.Gid)
                .Select(p => new
                {
                    gid = p.Gid,
                    setGid = p.SetGid,
                    sortOrder = p.SortOrder,
                    name = p.Name,
                    description = p.Description,
                    mode = p.Mode,
                    durationMin = p.DurationMin,
                    totalScore = p.TotalScore,
                    profile = p.Profile,
                    configJson = p.ConfigJson,
                    sourceKind = p.SourceKind,
                    examYear = p.ExamYear,
                    examRegion = p.ExamRegion,
                    contentRev = p.ContentRev,
                    disabled = p.Disabled != 0,
                    rev = p.Rev,
                    updatedAt = p.UpdatedAt,
                    published = p.Published,
                    allowDownload = p.AllowDownload,
                    questionCount = db.Questions.Count(q => q.PaperGid == p.Gid && q.Disabled == 0),
                    missingAnswers = db.Questions.Count(q => q.PaperGid == p.Gid && q.Disabled == 0
                        && q.Answer.Trim() == ""),
                })
                .ToListAsync();
            var completeRubrics = (await ScoringBasisCounts.ValidBlankAnswers(db.Questions.AsNoTracking().Where(q =>
                q.Disabled == 0 && query.Any(p => p.Gid == q.PaperGid))))
                .GroupBy(x => x.PaperGid).ToDictionary(g => g.Key, g => g.Count());
            papers = papers.Select(p => p with { missingAnswers = Math.Max(0, p.missingAnswers - completeRubrics.GetValueOrDefault(p.gid)) }).ToList();
            return Results.Json(new { papers });
        });

        return app;
    }
}
