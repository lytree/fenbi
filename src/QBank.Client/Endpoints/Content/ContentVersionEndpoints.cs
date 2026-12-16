using Microsoft.EntityFrameworkCore;

namespace QBank.Server.Endpoints.Content;

/// <summary>
/// 轻量内容版本清单。默认只读取目录列，不加载/返回题目正文；多卷可用重复 paperGid 参数，
/// 也支持逗号分隔。所有查询都限定当前账号，显式请求他人 gid 时按不存在处理（不出现在结果中）。
/// </summary>
public static class ContentVersionEndpoints
{
    public static IEndpointRouteBuilder MapContentVersionEndpoints(this IEndpointRouteBuilder app)
    {
        app.MapGet("/v1/content/versions", async (HttpRequest request, QBankDbContext db,
            string? libraryGid, string? setGid, bool? includeHash) =>
        {
            var account = await Api.Auth(request, db, Api.Now());
            if (account is null) return Api.Unauthorized();

            var paperGids = request.Query["paperGid"]
                .SelectMany(v => (v ?? string.Empty).Split(',',
                    StringSplitOptions.RemoveEmptyEntries | StringSplitOptions.TrimEntries))
                .Where(g => g.Length > 0).Distinct(StringComparer.Ordinal).ToList();
            if (paperGids.Count > 500)
            {
                return Api.Error(400, "VERSION_SCOPE_LIMIT", "一次最多查询 500 份试卷",
                    new { field = "paperGid" });
            }

            var ownedLibraryIds = db.Libraries.AsNoTracking()
                .Where(l => l.AccountId == account.Id).Select(l => l.Gid);
            var setQuery = db.PaperSets.AsNoTracking()
                .Where(s => ownedLibraryIds.Contains(s.LibraryGid));
            if (!string.IsNullOrWhiteSpace(libraryGid))
                setQuery = setQuery.Where(s => s.LibraryGid == libraryGid);
            if (!string.IsNullOrWhiteSpace(setGid))
                setQuery = setQuery.Where(s => s.Gid == setGid);

            var sets = await setQuery
                .Select(s => new
                {
                    gid = s.Gid,
                    setGid = s.Gid,
                    libraryGid = s.LibraryGid,
                    rev = s.Rev,
                    contentRev = s.ContentRev,
                    updatedAt = s.UpdatedAt,
                })
                .ToListAsync();
            var setIds = sets.Select(s => s.gid).ToHashSet(StringComparer.Ordinal);

            var paperQuery = db.VisiblePapers(request).AsNoTracking()
                .Where(p => setIds.Contains(p.SetGid));
            if (paperGids.Count > 0) paperQuery = paperQuery.Where(p => paperGids.Contains(p.Gid));
            var papers = await paperQuery
                .OrderBy(p => p.Gid)
                .Select(p => new
                {
                    gid = p.Gid,
                    paperGid = p.Gid,
                    setGid = p.SetGid,
                    rev = p.Rev,
                    contentRev = p.ContentRev,
                    updatedAt = p.UpdatedAt,
                    contentHash = (string?)null,
                })
                .ToListAsync();

            var libraries = await db.Libraries.AsNoTracking()
                .Where(l => l.AccountId == account.Id)
                .Where(l => string.IsNullOrWhiteSpace(libraryGid) || l.Gid == libraryGid)
                .OrderBy(l => l.Gid)
                .Select(l => new
                {
                    gid = l.Gid,
                    libraryGid = l.Gid,
                    rev = l.Rev,
                    contentRev = l.ContentRev,
                    updatedAt = l.UpdatedAt,
                })
                .ToListAsync();

            var hashes = new Dictionary<string, string>(StringComparer.Ordinal);
            if (includeHash == true && papers.Count > 0)
            {
                var ids = papers.Select(p => p.gid).ToList();
                var paperEntities = await db.Papers.AsNoTracking().Where(p => ids.Contains(p.Gid)).ToListAsync();
                var questions = await db.Questions.AsNoTracking()
                    .Where(q => ids.Contains(q.PaperGid)).ToListAsync();
                foreach (var paper in paperEntities)
                {
                    hashes[paper.Gid] = ContentVersioning.PaperHash(
                        paper, questions.Where(q => q.PaperGid == paper.Gid));
                }
            }

            var paperVersions = papers.Select(p => new
            {
                p.gid,
                p.paperGid,
                p.setGid,
                p.rev,
                p.contentRev,
                p.updatedAt,
                contentHash = hashes.GetValueOrDefault(p.gid),
            }).ToList();

            var etagSource = string.Join("|",
                libraries.Select(l => $"{l.gid}:{l.contentRev}:{l.rev}:{l.updatedAt}")
                    .Concat(sets.Select(s => $"{s.gid}:{s.contentRev}:{s.rev}:{s.updatedAt}"))
                    .Concat(paperVersions.Select(p =>
                        $"{p.paperGid}:{p.contentRev}:{p.rev}:{p.updatedAt}:{p.contentHash}")));
            var etag = $"\"{ContentVersioning.Sha256(etagSource)}\"";
            if (request.Headers.IfNoneMatch.Any(v => v is not null && (v == etag || v == "*")))
            {
                return Results.StatusCode(StatusCodes.Status304NotModified);
            }

            return Results.Json(new
            {
                papers = paperVersions,
                sets,
                libraries,
                serverTime = Api.Now(),
            }, contentType: "application/json", statusCode: StatusCodes.Status200OK)
                .WithETag(etag);
        });

        return app;
    }
}

internal static class ContentVersionResultExtensions
{
    public static IResult WithETag(this IResult result, string etag) => new ETagResult(result, etag);

    private sealed class ETagResult(IResult inner, string etag) : IResult
    {
        public Task ExecuteAsync(HttpContext httpContext)
        {
            httpContext.Response.Headers.ETag = etag;
            return inner.ExecuteAsync(httpContext);
        }
    }
}
