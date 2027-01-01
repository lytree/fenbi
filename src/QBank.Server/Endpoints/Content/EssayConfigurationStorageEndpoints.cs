using System.Data;
using System.Text.Json;
using Microsoft.Data.Sqlite;
using Microsoft.EntityFrameworkCore;
using Npgsql;
using C = QBank.Server.Contracts.EssayTrainingContract;

namespace QBank.Server.Endpoints.Content;

/// <summary>Private S1 draft and immutable publication. Does not open the essay learning entry.</summary>
public static class EssayConfigurationStorageEndpoints
{
    private const string Route = "/v1/editor/papers/{paperGid}/essay";
    private const int MaxBytes = 1024 * 1024;
    private sealed record ActualQuestion(string Gid, int Rev, int Position, string Type, double Score, string Stem);
    private sealed record CheckIssue(string? QuestionGid, int? Position, string Field, string Code);

    public static IEndpointRouteBuilder MapEssayConfigurationStorageEndpoints(this IEndpointRouteBuilder app)
    {
        app.MapGet(Route + "/configuration", async (HttpContext context, QBankDbContext db, string paperGid, IConfiguration configuration) =>
        {
            var owner = await Api.Auth(context.Request, db, Api.Now());
            if (owner is null) return Api.Unauthorized();
            if (!Enabled(configuration)) return Disabled();
            context.Response.Headers.CacheControl = "no-store";
            var paper = await ContentStore.LoadPaperAsync(db, owner.Id, paperGid);
            if (paper is null) return NotFound();
            var draft = await Draft(db, owner.Id, paperGid);
            var latest = await db.EssayConfigurationVersions.AsNoTracking().Where(x => x.AccountId == owner.Id && x.PaperGid == paperGid)
                .OrderByDescending(x => x.Revision).FirstOrDefaultAsync();
            var actual = await Questions(db, paperGid);
            var spec = draft is null ? null : JsonSerializer.Deserialize<C.Paper>(draft.ConfigurationJson, JsonSerializerOptions.Web);
            var issues = spec is null ? new List<CheckIssue>() : Check(spec, actual);
            var stale = draft is not null && (draft.PaperRev != paper.Rev || draft.PaperContentRev != paper.ContentRev);
            return Results.Json(new
            {
                schemaVersion = C.SchemaVersion, paperGid, paperRev = paper.Rev, paperContentRev = paper.ContentRev,
                draftRev = draft?.Revision ?? 0, configuration = spec, stale,
                publishedRevision = latest?.Revision,
                publishedStale = latest is not null && latest.PaperContentRev != paper.ContentRev,
                readyToPublish = spec is not null && !stale && issues.Count == 0 && ReadyPaper(paper),
                learningEnabled = false, issues, questions = actual, durationMinutes = paper.DurationMin,
            }, JsonSerializerOptions.Web);
        });

        app.MapPut(Route + "/configuration", async (HttpContext context, QBankDbContext db, string paperGid, IConfiguration configuration) =>
        {
            var owner = await Api.Auth(context.Request, db, Api.Now());
            if (owner is null) return Api.Unauthorized();
            if (!Enabled(configuration)) return Disabled();
            context.Response.Headers.CacheControl = "no-store";
            var body = await Api.ReadJson(context.Request, MaxBytes);
            if (body is not { ValueKind: JsonValueKind.Object } root || !TryVersions(root, out var baseRev, out var baseDraftRev)
                || !root.TryGetProperty("configuration", out var payload) || payload.ValueKind != JsonValueKind.Object) return Bad();
            C.Paper? spec;
            try { spec = payload.Deserialize<C.Paper>(JsonSerializerOptions.Web); }
            catch (JsonException) { return Bad(); }
            if (spec is null) return Bad();
            try
            {
                await using var tx = await db.Database.BeginTransactionAsync(IsolationLevel.Serializable);
                await StudySync.LockOwnerAsync(db, owner.Id);
                var paper = await ContentStore.LoadPaperAsync(db, owner.Id, paperGid);
                if (paper is null) return NotFound();
                if (VersionConflict(paper, spec, baseRev) is { } conflict) return conflict;
                var draft = await Draft(db, owner.Id, paperGid);
                // Old editors may omit the new optional field; only an explicit null (or a changed kind) clears it.
                if(draft is not null&&spec.Questions is not null&&payload.TryGetProperty("questions",out var inputs)&&inputs.ValueKind==JsonValueKind.Array)
                {
                    var prior=JsonSerializer.Deserialize<C.Paper>(draft.ConfigurationJson,JsonSerializerOptions.Web);
                    var raw=inputs.EnumerateArray().ToArray();
                    if(raw.Length==spec.Questions.Length)spec=spec with{Questions=spec.Questions.Select((q,i)=>q is not null&&q.Kind=="application"&&raw[i].ValueKind==JsonValueKind.Object&&!raw[i].TryGetProperty("answerFormat",out _) ? q with{AnswerFormat=prior?.Questions?.FirstOrDefault(p=>p is not null&&p.Gid==q.Gid)?.AnswerFormat} : q!).ToArray()};
                }
                var issues = Check(spec, await Questions(db, paperGid));
                var json = JsonSerializer.Serialize(spec, JsonSerializerOptions.Web);
                if (draft is not null && draft.Revision == baseDraftRev + 1 && draft.ConfigurationJson == json
                    && draft.PaperRev == paper.Rev && draft.PaperContentRev == paper.ContentRev)
                    return DraftResult(draft, issues, paper); // retry after lost receipt
                if ((draft?.Revision ?? 0) != baseDraftRev) return DraftConflict(draft?.Revision ?? 0);
                if (draft is null)
                {
                    draft = new EssayConfigurationDraftRow { AccountId = owner.Id, PaperGid = paperGid };
                    db.EssayConfigurationDrafts.Add(draft);
                }
                draft.Revision = checked(baseDraftRev + 1);
                draft.PaperRev = paper.Rev;
                draft.PaperContentRev = paper.ContentRev;
                draft.ConfigurationJson = json;
                draft.UpdatedAt = Api.Now();
                await db.SaveChangesAsync();
                await tx.CommitAsync();
                return DraftResult(draft, issues, paper);
            }
            catch (Exception e) when (Concurrent(e)) { return Conflict(); }
        });

        app.MapPost(Route + "/publish", async (HttpContext context, QBankDbContext db, string paperGid, IConfiguration configuration) =>
        {
            var owner = await Api.Auth(context.Request, db, Api.Now());
            if (owner is null) return Api.Unauthorized();
            if (!Enabled(configuration)) return Disabled();
            context.Response.Headers.CacheControl = "no-store";
            var body = await Api.ReadJson(context.Request, MaxBytes);
            if (body is not { ValueKind: JsonValueKind.Object } root || !TryVersions(root, out var baseRev, out var baseDraftRev)) return Bad();
            try
            {
                await using var tx = await db.Database.BeginTransactionAsync(IsolationLevel.Serializable);
                await StudySync.LockOwnerAsync(db, owner.Id);
                var paper = await ContentStore.LoadPaperAsync(db, owner.Id, paperGid);
                if (paper is null) return NotFound();
                if (paper.Rev != baseRev)
                    return Api.Error(409, "REVISION_CONFLICT", "试卷已更新，请刷新后重查", new { paperGid, serverRev = paper.Rev });
                var draft = await Draft(db, owner.Id, paperGid);
                if (draft is null || draft.Revision != baseDraftRev) return DraftConflict(draft?.Revision ?? 0);
                var spec = JsonSerializer.Deserialize<C.Paper>(draft.ConfigurationJson, JsonSerializerOptions.Web)!;
                if (VersionConflict(paper, spec, draft.PaperRev) is { } conflict) return conflict;
                if (!ReadyPaper(paper)) return Api.Error(422, "PAPER_CONTENT_NOT_READY", "试卷须具备有效内容版本并启用");
                var actual = await Questions(db, paperGid);
                var issues = Check(spec, actual);
                if (issues.Count > 0) return Results.Json(new { code = "ESSAY_CONFIGURATION_INVALID", issues }, statusCode: 422);
                var existing = await db.EssayConfigurationVersions.AsNoTracking().SingleOrDefaultAsync(x =>
                    x.AccountId == owner.Id && x.PaperGid == paperGid && x.Revision == baseDraftRev);
                if (existing is not null) return Published(existing);
                var snapshot = JsonSerializer.Serialize(new
                {
                    schemaVersion = C.SchemaVersion, configuration = spec, questions = actual,
                    paperName = paper.Name, paperRev = paper.Rev, paperContentRev = paper.ContentRev,
                }, JsonSerializerOptions.Web);
                var row = new EssayConfigurationVersionRow
                {
                    AccountId = owner.Id, PaperGid = paperGid, Revision = draft.Revision,
                    PaperRev = paper.Rev, PaperContentRev = paper.ContentRev,
                    SnapshotJson = snapshot, SnapshotHash = ContentVersioning.Sha256(snapshot), PublishedAt = Api.Now(),
                };
                db.EssayConfigurationVersions.Add(row);
                await db.SaveChangesAsync();
                await tx.CommitAsync();
                return Published(row);
            }
            catch (Exception e) when (Concurrent(e)) { return Conflict(); }
        });

        app.MapGet(Route + "/versions/{revision:int}", async (HttpContext context, QBankDbContext db, string paperGid,
            int revision, IConfiguration configuration) =>
        {
            var owner = await Api.Auth(context.Request, db, Api.Now());
            if (owner is null) return Api.Unauthorized();
            if (!Enabled(configuration)) return Disabled();
            context.Response.Headers.CacheControl = "no-store";
            if (await ContentStore.LoadPaperAsync(db, owner.Id, paperGid) is null) return NotFound();
            var version = await db.EssayConfigurationVersions.AsNoTracking().SingleOrDefaultAsync(x =>
                x.AccountId == owner.Id && x.PaperGid == paperGid && x.Revision == revision);
            if (version is null) return NotFound();
            using var doc = JsonDocument.Parse(version.SnapshotJson);
            return Results.Json(new
            {
                version.Revision, version.SnapshotHash, version.PublishedAt, learningEnabled = false,
                snapshot = doc.RootElement.Clone(),
            }, JsonSerializerOptions.Web);
        });
        return app;
    }

    private static bool Enabled(IConfiguration c) => c.GetValue<bool>("Training:EnableEssayConfigurationStorage");
    private static bool ReadyPaper(Paper p) => p.ContentRev > 0 && p.Disabled == 0;
    private static IResult Disabled() => Api.Error(503, "ESSAY_CONFIGURATION_DISABLED", "申论配置保存尚未开放");
    private static IResult NotFound() => Api.Error(404, "NOT_FOUND", "找不到试卷或申论配置");
    private static IResult Bad() => Api.Error(400, "BAD_CONFIGURATION", "缺少版本或申论配置");
    private static IResult Conflict() => Api.Error(409, "ESSAY_CONFIGURATION_CONFLICT", "配置已更新，请重新加载");
    private static IResult DraftConflict(int rev) => Api.Error(409, "DRAFT_VERSION_CONFLICT", "配置草稿已更新", new { draftRev = rev });
    private static bool GetInt(JsonElement root, string key, out int v)
    {
        v = 0;
        return root.TryGetProperty(key, out var p) && p.ValueKind == JsonValueKind.Number && p.TryGetInt32(out v) && v >= 0;
    }
    private static bool TryVersions(JsonElement root, out int baseRev, out int draftRev)
    {
        baseRev = draftRev = 0;
        return GetInt(root, "schemaVersion", out var v) && v == C.SchemaVersion
            && GetInt(root, "baseRev", out baseRev) && GetInt(root, "baseDraftRev", out draftRev) && draftRev < int.MaxValue;
    }
    private static IResult? VersionConflict(Paper p, C.Paper spec, int baseRev)
    {
        if (p.Rev != baseRev) return Api.Error(409, "REVISION_CONFLICT", "试卷已更新，请刷新后重查", new { paperGid = p.Gid, serverRev = p.Rev });
        if (spec.Gid != p.Gid || spec.Revision != p.ContentRev)
            return Api.Error(409, "CONTENT_VERSION_CONFLICT", "配置与当前试卷内容版本不匹配", new { paperGid = p.Gid, contentRev = p.ContentRev });
        return null;
    }
    private static Task<EssayConfigurationDraftRow?> Draft(QBankDbContext db, string owner, string paper) =>
        db.EssayConfigurationDrafts.SingleOrDefaultAsync(x => x.AccountId == owner && x.PaperGid == paper);
    private static Task<List<ActualQuestion>> Questions(QBankDbContext db, string paper) =>
        db.Questions.AsNoTracking().Where(q => q.PaperGid == paper && q.Disabled == 0)
            .OrderBy(q => q.Position).ThenBy(q => q.Gid)
            .Select(q => new ActualQuestion(q.Gid, q.Rev, q.Position, q.Type, q.Score, q.Stem)).ToListAsync();

    private static List<CheckIssue> Check(C.Paper spec, List<ActualQuestion> actual)
    {
        var issues = C.Validate(spec).ToList();
        if ((spec.Materials ?? []).Any(m => m is not null && m.Paragraphs is not { Length: > 0 }))
            issues.Add(new(null, "materials", "MISSING_PARAGRAPH_BODY"));
        var supplied = (spec.Questions ?? []).Where(q => q is not null && !string.IsNullOrWhiteSpace(q.Gid))
            .GroupBy(q => q.Gid, StringComparer.Ordinal).ToDictionary(g => g.Key, g => g.First(), StringComparer.Ordinal);
        var ids = actual.Select(q => q.Gid).ToHashSet(StringComparer.Ordinal);
        foreach (var q in actual)
        {
            if (q.Type != "subjective") issues.Add(new(q.Gid, "type", "NOT_SUBJECTIVE"));
            if (!supplied.TryGetValue(q.Gid, out var configured))
            { issues.Add(new(q.Gid, "configuration", "MISSING_QUESTION_CONFIGURATION")); continue; }
            if (configured.Revision != q.Rev) issues.Add(new(q.Gid, "revision", "QUESTION_VERSION_CHANGED"));
            if (!double.IsFinite(q.Score) || q.Score <= 0 || Math.Abs(q.Score * 100 - configured.FullCentipoints) > 0.000001)
                issues.Add(new(q.Gid, "fullCentipoints", "QUESTION_SCORE_MISMATCH"));
        }
        foreach (var id in supplied.Keys.Where(id => !ids.Contains(id))) issues.Add(new(id, "questionGid", "QUESTION_NOT_IN_PAPER"));
        var positions = actual.ToDictionary(q => q.Gid, q => (int?)q.Position, StringComparer.Ordinal);
        return issues.Select(i => new CheckIssue(i.QuestionGid,
            i.QuestionGid is not null && positions.TryGetValue(i.QuestionGid, out var pos) ? pos : null, i.Field, i.Code)).ToList();
    }
    private static IResult DraftResult(EssayConfigurationDraftRow d, List<CheckIssue> issues, Paper p) =>
        Results.Json(new { draftRev = d.Revision, d.UpdatedAt, valid = issues.Count == 0, issues,
            readyToPublish = issues.Count == 0 && ReadyPaper(p), learningEnabled = false }, JsonSerializerOptions.Web);
    private static IResult Published(EssayConfigurationVersionRow p) =>
        Results.Json(new { publishedRevision = p.Revision, p.SnapshotHash, p.PublishedAt, learningEnabled = false }, JsonSerializerOptions.Web);
    private static bool Concurrent(Exception e) =>
        e is DbUpdateConcurrencyException || e is PostgresException { SqlState: "40001" or "40P01" or "23505" }
        || e is SqliteException { SqliteErrorCode: 5 or 6 or 19 } || (e.InnerException is { } inner && Concurrent(inner));
}