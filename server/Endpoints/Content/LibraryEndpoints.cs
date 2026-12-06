using Microsoft.EntityFrameworkCore;

namespace QBank.Server.Endpoints.Content;

public static class LibraryEndpoints
{
    public static IEndpointRouteBuilder MapLibraryEndpoints(this IEndpointRouteBuilder app)
    {
        app.MapGet("/v1/libraries", async (HttpRequest request, QBankDbContext db) =>
        {
            var account = await Api.Auth(request, db, Api.Now());
            if (account is null) return Api.Unauthorized();
            var libraries = await db.Libraries.AsNoTracking()
                .Where(l => l.AccountId == account.Id)
                .OrderByDescending(l => l.UpdatedAt)
                .Select(l => new
                {
                    gid = l.Gid,
                    name = l.Name,
                    visibility = l.Visibility,
                    rev = l.Rev,
                    updatedAt = l.UpdatedAt,
                    setCount = db.PaperSets.Count(s => s.LibraryGid == l.Gid),
                    paperCount = db.Papers.Count(p =>
                        db.PaperSets.Any(s => s.Gid == p.SetGid && s.LibraryGid == l.Gid)),
                    questionCount = db.Questions.Count(q =>
                        db.Papers.Any(p => p.Gid == q.PaperGid
                            && db.PaperSets.Any(s => s.Gid == p.SetGid && s.LibraryGid == l.Gid))),
                })
                .ToListAsync();
            return Results.Json(new { libraries });
        });

        app.MapPost("/v1/libraries", async (HttpRequest request, QBankDbContext db) =>
        {
            var account = await Api.Auth(request, db, Api.Now());
            if (account is null) return Api.Unauthorized();
            var body = await Api.ReadJson(request, Api.MaxJsonBytes);
            if (body is null) return Api.Error(400, "BAD_JSON", "请求不是合法 JSON");
            var name = Api.Text(body.Value, "name").Trim();
            if (name.Length == 0) return Api.Error(400, "BAD_REQUEST", "题库名称不能为空");
            var gid = Guid.NewGuid().ToString();
            var now = Api.Now();
            db.Libraries.Add(new Library
            {
                Gid = gid,
                AccountId = account.Id,
                Name = name,
                Visibility = "private",
                Rev = 1,
                UpdatedAt = now,
            });
            Accounts.RecordChange(db, account.Id, "library", gid, "upsert", 1, now);
            SyncPush.RecordRevision(db, account.Id, "library", gid, 1,
                new { gid, name, visibility = "private", rev = 1, updatedAt = now },
                request.Headers["x-qbank-device"].ToString(), now);
            Audit.Write(db, account.Id, request.Headers["x-qbank-device"].ToString(), "library.create",
                "library", gid, "applied", now);
            await db.SaveChangesAsync();
            return Results.Json(new { gid, name, rev = 1, updatedAt = now }, statusCode: 201);
        });

        app.MapGet("/v1/sets", async (HttpRequest request, QBankDbContext db, string? libraryGid) =>
        {
            var account = await Api.Auth(request, db, Api.Now());
            if (account is null) return Api.Unauthorized();
            var query = db.PaperSets.AsNoTracking()
                .Where(s => db.Libraries.Any(l => l.Gid == s.LibraryGid && l.AccountId == account.Id));
            if (!string.IsNullOrWhiteSpace(libraryGid))
            {
                query = query.Where(s => s.LibraryGid == libraryGid);
            }
            var sets = await query
                .OrderByDescending(s => s.UpdatedAt)
                .Select(s => new
                {
                    gid = s.Gid,
                    libraryGid = s.LibraryGid,
                    title = s.Title,
                    source = s.Source,
                    archived = s.Archived != 0,
                    rev = s.Rev,
                    updatedAt = s.UpdatedAt,
                    paperCount = db.Papers.Count(p => p.SetGid == s.Gid),
                    questionCount = db.Questions.Count(q => q.Disabled == 0
                        && db.Papers.Any(p => p.Gid == q.PaperGid && p.SetGid == s.Gid)),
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
            var query = db.Papers.AsNoTracking()
                .Where(p => db.PaperSets.Any(s => s.Gid == p.SetGid
                    && db.Libraries.Any(l => l.Gid == s.LibraryGid && l.AccountId == account.Id)));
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
                .OrderByDescending(p => p.UpdatedAt)
                .Select(p => new
                {
                    gid = p.Gid,
                    setGid = p.SetGid,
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
                    questionCount = db.Questions.Count(q => q.PaperGid == p.Gid && q.Disabled == 0),
                    missingAnswers = db.Questions.Count(q => q.PaperGid == p.Gid && q.Disabled == 0
                        && q.Answer.Trim() == ""),
                })
                .ToListAsync();
            return Results.Json(new { papers });
        });

        return app;
    }
}
