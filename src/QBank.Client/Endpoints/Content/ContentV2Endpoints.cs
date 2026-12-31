using System.Security.Cryptography;
using System.Text;
using Microsoft.EntityFrameworkCore;

namespace QBank.Server.Endpoints.Content;

/// <summary>
/// V2 只读兼容投影：不改原卷、题序、材料字符串或历史记录。学习端仍严格执行 V1 发布权限。
/// </summary>
public static class ContentV2Endpoints
{
    public static IEndpointRouteBuilder MapContentV2Endpoints(this IEndpointRouteBuilder app)
    {
        foreach (var prefix in new[] { "/v2", "/v2/client", "/v2/editor" })
        {
            app.MapGet(prefix + "/catalog", Catalog);
            app.MapGet(prefix + "/papers/{gid}/structure", Structure);
            app.MapGet(prefix + "/materials/{id}", MaterialDetail);
        }
        return app;
    }

    private static bool IsEditor(HttpRequest request) => request.Path.StartsWithSegments("/v2/editor");

    private static IQueryable<Paper> PapersFor(QBankDbContext db, string accountId, bool editor) =>
        db.Papers.AsNoTracking().Where(p => (editor || (p.Published && p.AllowDownload && p.Disabled == 0)) &&
            db.PaperSets.Any(s => s.Gid == p.SetGid &&
                db.Libraries.Any(l => l.Gid == s.LibraryGid && l.AccountId == accountId)));

    private static async Task<IResult> Catalog(HttpRequest request, QBankDbContext db, string? libraryGid, bool? includeDisabled)
    {
        var account = await Api.Auth(request, db, Api.Now());
        if (account is null) return Api.Unauthorized();
        request.HttpContext.Response.Headers.CacheControl = "private, no-store";
        var editor = IsEditor(request);
        await using var tx = await db.Database.BeginTransactionAsync(System.Data.IsolationLevel.Serializable);
        var libs = db.Libraries.AsNoTracking().Where(l => l.AccountId == account.Id);
        if (!string.IsNullOrWhiteSpace(libraryGid)) libs = libs.Where(l => l.Gid == libraryGid);
        var libraries = await libs.OrderByDescending(l => l.UpdatedAt).ThenBy(l => l.Gid)
            .Select(l => new { l.Gid, l.Name, l.Visibility, l.Rev, l.ContentRev, l.UpdatedAt }).ToListAsync();
        var setQuery = db.PaperSets.AsNoTracking().Where(s => libs.Any(l => l.Gid == s.LibraryGid));
        var sets = await setQuery.OrderBy(s => s.SortOrder).ThenBy(s => s.Gid)
            .Select(s => new { s.Gid, s.LibraryGid, s.ParentGid, s.Title, s.Source,
                archived = s.Archived != 0, s.SortOrder, s.Rev, s.ContentRev, s.UpdatedAt }).ToListAsync();
        var paperQuery = PapersFor(db, account.Id, editor).Where(p => setQuery.Any(s => s.Gid == p.SetGid));
        if (!editor || includeDisabled != true) paperQuery = paperQuery.Where(p => p.Disabled == 0);
        var papers = await paperQuery.OrderBy(p => p.SortOrder).ThenBy(p => p.Gid)
            .Select(p => new { p.Gid, p.SetGid, p.SortOrder, p.Name, p.Description, p.Mode, p.DurationMin,
                p.TotalScore, p.Profile, p.ConfigJson, p.SourceKind, p.ExamYear, p.ExamRegion,
                p.ContentRev, disabled = p.Disabled != 0, p.Rev, p.UpdatedAt, p.Published, p.AllowDownload,
                questionCount = db.Questions.Count(q => q.PaperGid == p.Gid && q.Disabled == 0),
                subjectiveCount = db.Questions.Count(q => q.PaperGid == p.Gid && q.Disabled == 0 && q.Type == "subjective"),
                missingAnswers = db.Questions.Count(q => q.PaperGid == p.Gid && q.Disabled == 0 && q.Answer.Trim() == "") })
            .ToListAsync();
        var completeRubrics = (await ScoringBasisCounts.ValidBlankAnswers(db.Questions.AsNoTracking().Where(q =>
            q.Disabled == 0 && paperQuery.Any(p => p.Gid == q.PaperGid))))
            .GroupBy(x => x.PaperGid).ToDictionary(g => g.Key, g => g.Count());
        await tx.CommitAsync();
        papers = papers.Select(p => p with { missingAnswers = Math.Max(0, p.missingAnswers - completeRubrics.GetValueOrDefault(p.Gid)) }).ToList();
        var counts = papers.GroupBy(p => p.SetGid).ToDictionary(g => g.Key, g => (Count: g.Count(), Questions: g.Sum(p => p.questionCount)));
        return Results.Json(new { schemaVersion = 2, libraries, sets = sets.Select(s => new
        {
            s.Gid, s.LibraryGid, s.ParentGid, s.Title, s.Source, s.archived, s.SortOrder, s.Rev, s.ContentRev, s.UpdatedAt,
            paperCount = counts.GetValueOrDefault(s.Gid).Count,
            questionCount = counts.GetValueOrDefault(s.Gid).Questions
        }), papers });
    }

    public sealed record MaterialGroup(string Id, string Body, string BodyHash, string[] QuestionGids);
    public sealed record PaperStructure(MaterialGroup[] Materials, IReadOnlyDictionary<string, string> Memberships);

    // 旧数据没有材料主键。用“整卷 + 连续组首题”的投影 ID；不能当持久材料 ID。
    // 不全局按内容去重、不合并非连续组；与当前学习端渲染顺序一致。
    public static PaperStructure ProjectMaterials(string paperGid, IEnumerable<Question> rows)
    {
        var materials = new List<MaterialGroup>();
        var memberships = new Dictionary<string, string>(StringComparer.Ordinal);
        var current = new List<string>();
        string? body = null;
        string? id = null;
        void Flush()
        {
            if (id is not null && body is not null && current.Count != 0)
                materials.Add(new MaterialGroup(id, body, Hash(body), current.ToArray()));
            current.Clear();
            body = null;
            id = null;
        }
        foreach (var q in rows.OrderBy(q => q.Position).ThenBy(q => q.Gid, StringComparer.Ordinal))
        {
            if (string.IsNullOrWhiteSpace(q.Material)) { Flush(); continue; }
            if (body != q.Material)
            {
                Flush();
                body = q.Material;
                id = "legacy-" + Hash(paperGid + "\n" + q.Gid);
            }
            current.Add(q.Gid);
            memberships[q.Gid] = id!;
        }
        Flush();
        return new(materials.ToArray(), memberships);
    }

    private static string Hash(string text) => Convert.ToHexString(SHA256.HashData(Encoding.UTF8.GetBytes(text))).ToLowerInvariant();

    private static async Task<(Paper? Paper, List<Question> Questions)> Load(HttpRequest request, QBankDbContext db, string accountId, string gid, bool? includeDisabled)
    {
        var editor = IsEditor(request);
        var paper = await PapersFor(db, accountId, editor).SingleOrDefaultAsync(p => p.Gid == gid);
        if (paper is null) return (null, []);
        var rows = await db.Questions.AsNoTracking()
            .Where(q => q.PaperGid == gid && ((editor && includeDisabled == true) || q.Disabled == 0))
            .OrderBy(q => q.Position).ThenBy(q => q.Gid).ToListAsync();
        return (paper, rows);
    }

    private static async Task<IResult> Structure(HttpRequest request, QBankDbContext db, string gid, bool? includeDisabled)
    {
        var account = await Api.Auth(request, db, Api.Now());
        if (account is null) return Api.Unauthorized();
        request.HttpContext.Response.Headers.CacheControl = "private, no-store";
        await using var tx = await db.Database.BeginTransactionAsync(System.Data.IsolationLevel.Serializable);
        var (paper, questions) = await Load(request, db, account.Id, gid, includeDisabled);
        if (paper is null) return Api.Error(404, "NOT_FOUND", "找不到这份试卷");
        var structure = ProjectMaterials(gid, questions);
        var hash = ContentVersioning.PaperHash(paper, questions);
        await tx.CommitAsync();
        return Results.Json(new
        {
            schemaVersion = 2, materialIdentity = "legacy-contiguous-projection", paper = ContentStore.PaperDto(paper),
            paper.Published, paper.AllowDownload, contentHash = hash, structure.Materials,
            questions = questions.Select(q => new { question = ContentStore.QuestionDto(q), materialId = structure.Memberships.GetValueOrDefault(q.Gid) })
        });
    }

    private static async Task<IResult> MaterialDetail(HttpRequest request, QBankDbContext db, string id, string? paperGid, bool? includeDisabled)
    {
        var account = await Api.Auth(request, db, Api.Now());
        if (account is null) return Api.Unauthorized();
        if (string.IsNullOrWhiteSpace(paperGid)) return Api.Error(400, "VALIDATION_FAILED", "缺少 paperGid");
        request.HttpContext.Response.Headers.CacheControl = "private, no-store";
        await using var tx = await db.Database.BeginTransactionAsync(System.Data.IsolationLevel.Serializable);
        var (paper, questions) = await Load(request, db, account.Id, paperGid, includeDisabled);
        var material = paper is null ? null : ProjectMaterials(paperGid, questions).Materials.FirstOrDefault(m => m.Id == id);
        if (material is null) return Api.Error(404, "NOT_FOUND", "材料不存在");
        await tx.CommitAsync();
        return Results.Json(new { schemaVersion = 2, paperGid, material, materialIdentity = "legacy-contiguous-projection" });
    }
}
