using System.Data;
using System.Text.Json;
using Microsoft.Data.Sqlite;
using Microsoft.EntityFrameworkCore;
using Npgsql;
using C = QBank.Server.Contracts.EssayTrainingContract;

namespace QBank.Server.Endpoints.Content;

/// <summary>S2 gated editor/QA clock endpoints. Do not register a student entry until the dedicated submit/freeze pipeline is complete.</summary>
public static class EssayAttemptClockEndpoints
{
    private const string Root = "/v1/editor/essay-attempts";
    private sealed record SourceQuestion(string Gid, int Rev, int Position, string Type, double Score, string Stem);

    public static IEndpointRouteBuilder MapEssayAttemptClockEndpoints(this IEndpointRouteBuilder app,string routePattern=Root)
    {
        app.MapGet(routePattern+"/catalog",Catalog);
        app.MapPost(routePattern, async (HttpContext context, QBankDbContext db, IConfiguration configuration) =>
        {
            var owner = await Api.Auth(context.Request, db, Api.Now());
            if (owner is null) return Api.Unauthorized();
            if (!Enabled(configuration)) return Disabled();
            context.Response.Headers.CacheControl = "no-store";
            var body = await Api.ReadJson(context.Request, 64 * 1024);
            if (body is not { ValueKind: JsonValueKind.Object } input) return Invalid();
            var paperGid = Api.Text(input, "paperGid");
            var clientStartId = Api.Text(input, "clientStartId");
            var mode = Api.Text(input, "mode");
            if (string.IsNullOrWhiteSpace(paperGid) || !Guid.TryParseExact(clientStartId, "D", out var startId)
                || startId == Guid.Empty || mode is not (C.Practice or C.Simulation)
                || !input.TryGetProperty("publishedRevision", out var rev) || rev.ValueKind != JsonValueKind.Number
                || !rev.TryGetInt32(out var revision) || revision < 1) return Invalid();
            clientStartId = startId.ToString("D");
            var selected = new List<string>();
            if (input.TryGetProperty("questionGids", out var questions))
            {
                if (questions.ValueKind != JsonValueKind.Array || questions.GetArrayLength() > 100) return Invalid();
                foreach (var q in questions.EnumerateArray())
                {
                    if (q.ValueKind != JsonValueKind.String || string.IsNullOrWhiteSpace(q.GetString())) return Invalid();
                    selected.Add(q.GetString()!);
                }
            }
            if (selected.Distinct(StringComparer.Ordinal).Count() != selected.Count
                || (mode == C.Practice && selected.Count == 0)) return Invalid();
            var requestHash = ContentVersioning.Sha256(JsonSerializer.Serialize(new
            { paperGid, revision, mode, selected = selected.Order(StringComparer.Ordinal).ToArray() }, JsonSerializerOptions.Web));
            try
            {
                await using var tx = await db.Database.BeginTransactionAsync(IsolationLevel.Serializable);
                await StudySync.LockOwnerAsync(db, owner.Id);
                var existing = await db.EssayAttempts.SingleOrDefaultAsync(a => a.AccountId == owner.Id && a.ClientStartId == clientStartId);
                if (existing is not null)
                {
                    if (existing.RequestHash != requestHash)
                        return Api.Error(409, "ESSAY_START_ID_CONFLICT", "启动请求标识已用于不同配置");
                    var retryNow = Now(context);
                    if (EssayAttemptSubmission.Enabled(configuration) && EssayAttemptSubmission.IsDue(existing,retryNow))
                        await EssayAttemptSubmission.FinalizeAsync(db,existing,retryNow,false);
                    else if (EssayAttemptClock.LockIfNeeded(existing, retryNow)) await db.SaveChangesAsync();
                    var summary=await EssayAttemptSubmission.SummaryAsync(db,existing);
                    await tx.CommitAsync();
                    return Result(existing,retryNow,EssayAttemptSubmission.Enabled(configuration),summary,EssayLearningEndpoints.IsClient(context));
                }
                var paper = await ContentStore.LoadPaperAsync(db, owner.Id, paperGid);
                if (paper is null) return Missing();
                var published = await db.EssayConfigurationVersions.AsNoTracking().Where(x => x.AccountId == owner.Id && x.PaperGid == paperGid)
                    .OrderByDescending(x => x.Revision).FirstOrDefaultAsync();
                if (published is null || published.Revision != revision || published.PaperContentRev != paper.ContentRev || paper.Disabled != 0)
                    return Api.Error(409, "ESSAY_PUBLICATION_STALE", "申论配置未发布或题面版本已变化");
                if (published.SnapshotHash != ContentVersioning.Sha256(published.SnapshotJson))
                    return Api.Error(422, "ESSAY_SNAPSHOT_INVALID", "配置快照校验失败");
                C.Paper? spec; SourceQuestion[]? source;
                try
                {
                    using var doc = JsonDocument.Parse(published.SnapshotJson);
                    spec = doc.RootElement.GetProperty("configuration").Deserialize<C.Paper>(JsonSerializerOptions.Web);
                    source = doc.RootElement.GetProperty("questions").Deserialize<SourceQuestion[]>(JsonSerializerOptions.Web);
                }
                catch (Exception e) when (e is JsonException or KeyNotFoundException or InvalidOperationException)
                { return Api.Error(422, "ESSAY_SNAPSHOT_INVALID", "配置快照格式无效"); }
                if (spec is null || source is null || C.Validate(spec).Count > 0 || spec.Gid != paperGid
                    || spec.Revision != published.PaperContentRev || spec.Materials.Any(m => m.Paragraphs is not { Length: > 0 })
                    || source.Length != spec.Questions.Length || source.Any(q => q is null)
                    || source.Select(q => q.Gid).Distinct(StringComparer.Ordinal).Count() != source.Length)
                    return Api.Error(422, "ESSAY_SNAPSHOT_INVALID", "配置快照不完整");
                var configQuestions = spec.Questions.ToDictionary(q => q.Gid, StringComparer.Ordinal);
                if (source.Any(q => !configQuestions.TryGetValue(q.Gid, out var cq) || q.Rev != cq.Revision
                    || q.Type != "subjective" || !double.IsFinite(q.Score) || Math.Abs(q.Score * 100 - cq.FullCentipoints) > 0.000001))
                    return Api.Error(422, "ESSAY_SNAPSHOT_INVALID", "冻结题目与配置不匹配");
                var ids = source.Select(q => q.Gid).ToHashSet(StringComparer.Ordinal);
                if (selected.Any(q => !ids.Contains(q)) || (mode == C.Simulation && selected.Count != 0 && selected.Count != source.Length))
                    return Invalid();
                var selectedIds = mode == C.Simulation ? ids : selected.ToHashSet(StringComparer.Ordinal);
                var frozen = source.Where(q => selectedIds.Contains(q.Gid)).OrderBy(q => q.Position).ThenBy(q => q.Gid, StringComparer.Ordinal).ToArray();
                var now = Now(context);
                var recordGid = Guid.NewGuid().ToString("D");
                var attempt = new EssayAttemptRow
                {
                    AccountId = owner.Id, RecordGid = recordGid, ClientStartId = clientStartId,
                    PaperGid = paperGid, ConfigRevision = revision, ConfigHash = published.SnapshotHash, Mode = mode,
                    SelectionJson = JsonSerializer.Serialize(frozen.Select(q => q.Gid), JsonSerializerOptions.Web), RequestHash = requestHash,
                    StartedAt = now, DeadlineAt = mode == C.Simulation ? checked(now + spec.DurationMinutes * 60_000L) : 0,
                };
                db.EssayAttempts.Add(attempt);
                // No sync change/revision or official result is generated by this QA slice.
                // The ordinary record exists for P2 private collection binding only; generic writes must reject it.
                var record = new RecordRow
                {
                    Gid = recordGid, AccountId = owner.Id, PaperGid = paperGid, PaperName = paper.Name, Name = paper.Name,
                    Mode = mode == C.Simulation ? SessionContract.SessionModeExam : SessionContract.SessionModePractice,
                    SessionMode = mode == C.Simulation ? SessionContract.SessionModeExam : SessionContract.SessionModePractice,
                    Status = SessionContract.RecordStatusOngoing, Scope = "essay", SourceType = SessionContract.SourceTypePaper,
                    SourceKey = paperGid, ClientSessionId = recordGid, StartedAt = now, UpdatedAt = now, LastSavedAt = now,
                    FullScore = frozen.Sum(q => configQuestions[q.Gid].FullCentipoints) / 100d,
                    GradingStatus = SessionContract.GradingStatusPendingReview, ContentFingerprint = published.SnapshotHash,
                    ProfileSnapshot = "SHENLUN", PaperKindSnapshot = paper.SourceKind,
                };
                db.Records.Add(record);
                var materials = spec.Materials.ToDictionary(m => m.Gid, StringComparer.Ordinal);
                for (var position = 0; position < frozen.Length; position++)
                {
                    var q = frozen[position];
                    var cq = configQuestions[q.Gid];
                    // Freeze only question-facing content, never private reference answers or scoring points.
                    var question = new Question
                    {
                        Gid = q.Gid, PaperGid = paperGid, Position = position, Rev = q.Rev, Type = "subjective", Stem = q.Stem,
                        Score = q.Score, Subject = "申论",
                        Material = string.Join("\n\n", cq.MaterialGids.Select(id => materials[id].Title + "\n" +
                            string.Join("\n", materials[id].Paragraphs!.Select(p => p.Text)))),
                    };
                    db.RecordItems.Add(new RecordItemRow
                    {
                        RecordGid = recordGid, QuestionGid = q.Gid, Position = position, SourcePaperGid = paperGid,
                        SourcePaperNameSnapshot = paper.Name, SourceSubjectSnapshot = "申论", SourceProfileSnapshot = "SHENLUN",
                        SourcePaperKindSnapshot = paper.SourceKind, ContentFingerprint = LessonScripts.QuestionFingerprint(question), UpdatedAt = now,
                    });
                    await RecordEvidence.FreezeQuestionAsync(db, recordGid, question, position, now);
                }
                await db.SaveChangesAsync();
                await tx.CommitAsync();
                return Result(attempt, now, EssayAttemptSubmission.Enabled(configuration),await EssayAttemptSubmission.SummaryAsync(db,attempt),EssayLearningEndpoints.IsClient(context));
            }
            catch(PrivatePageException e){return Api.Error(e.Status,e.Code,e.Message);}
            catch (Exception e) when (Concurrent(e)) { return Conflict(); }
        });

        app.MapGet(routePattern + "/{recordGid}", (HttpContext ctx, QBankDbContext db, IConfiguration conf, string recordGid) =>
            Status(ctx, db, conf, recordGid, false));
        app.MapPost(routePattern + "/{recordGid}/lock", (HttpContext ctx, QBankDbContext db, IConfiguration conf, string recordGid) =>
            Status(ctx, db, conf, recordGid, true));
        app.MapEssayAttemptSubmissionEndpoints(routePattern+"/{recordGid}");
        app.MapEssayStudyPreviewEndpoints(routePattern+"/{recordGid}/study/{questionGid}");
        app.MapEssayRecitationPreviewEndpoints(routePattern+"/{recordGid}/recitation/{questionGid}");
        return app;
    }

    private static async Task<IResult> Catalog(HttpContext context,QBankDbContext db,IConfiguration config)
    {
        var owner=await Api.Auth(context.Request,db,Api.Now());if(owner is null)return Api.Unauthorized();
        if(!EssayAttemptSubmission.Enabled(config)||!config.GetValue<bool>("Training:EnableEssayCatalogPreview"))
            return Api.Error(503,"ESSAY_CATALOG_DISABLED","申论专用开考目录尚未开放");
        context.Response.Headers.CacheControl="no-store";
        // Latest private publication per paper, never ordinary published paper/answer DTO.
        var versions=await db.EssayConfigurationVersions.AsNoTracking().Where(v=>v.AccountId==owner.Id&&
            !db.EssayConfigurationVersions.Any(n=>n.AccountId==v.AccountId&&n.PaperGid==v.PaperGid&&n.Revision>v.Revision))
            .OrderByDescending(v=>v.PublishedAt).ThenBy(v=>v.PaperGid).Take(100).ToListAsync();
        var papers=new List<object>();
        foreach(var v in versions)
        {
            var paper=await ContentStore.LoadPaperAsync(db,owner.Id,v.PaperGid);
            if(paper is null||paper.Disabled!=0||paper.ContentRev!=v.PaperContentRev||v.SnapshotHash!=ContentVersioning.Sha256(v.SnapshotJson))continue;
            try{
                using var json=JsonDocument.Parse(v.SnapshotJson);
                var spec=json.RootElement.GetProperty("configuration").Deserialize<C.Paper>(JsonSerializerOptions.Web);
                var source=json.RootElement.GetProperty("questions").Deserialize<SourceQuestion[]>(JsonSerializerOptions.Web);
                if(spec is null||source is null||C.Validate(spec).Count>0||spec.Gid!=v.PaperGid||spec.Revision!=v.PaperContentRev||spec.Materials.Any(m=>m.Paragraphs is not{Length:>0}))continue;
                var qspec=spec.Questions.ToDictionary(q=>q.Gid,StringComparer.Ordinal);
                if(source.Length!=qspec.Count||source.Select(q=>q.Gid).Distinct(StringComparer.Ordinal).Count()!=source.Length
                    ||source.Any(q=>!qspec.TryGetValue(q.Gid,out var cq)||q.Type!="subjective"||q.Rev!=cq.Revision||!double.IsFinite(q.Score)||Math.Abs(q.Score*100-cq.FullCentipoints)>0.000001))continue;
                // Only title/kind/position/full score. No pre-start stem/material preview or reference leakage.
                papers.Add(new{paperGid=v.PaperGid,paper.Name,publishedRevision=v.Revision,spec.DurationMinutes,
                    questions=source.OrderBy(q=>q.Position).Select(q=>new{questionGid=q.Gid,q.Position,kind=qspec[q.Gid].Kind,fullCentipoints=qspec[q.Gid].FullCentipoints})});
            }catch(Exception e)when(e is JsonException or InvalidOperationException or KeyNotFoundException or ArgumentException){}
        }
        var attempts=await (from a in db.EssayAttempts.AsNoTracking()
            join r in db.Records.AsNoTracking() on a.RecordGid equals r.Gid
            where a.AccountId==owner.Id&&r.AccountId==owner.Id
            orderby a.StartedAt descending,a.RecordGid
            select new{a.RecordGid,a.PaperGid,name=r.PaperName,a.Mode,a.State,a.StartedAt,a.DeadlineAt,a.ConfigRevision,a.Revision})
            .Take(100).ToListAsync();
        var now=Now(context);
        return Results.Json(new{papers,attempts,serverNow=now,learningEnabled=EssayLearningEndpoints.IsClient(context)},JsonSerializerOptions.Web);
    }

    private static async Task<IResult> Status(HttpContext context, QBankDbContext db, IConfiguration configuration, string recordGid, bool manual)
    {
        var owner = await Api.Auth(context.Request, db, Api.Now());
        if (owner is null) return Api.Unauthorized();
        if (!Enabled(configuration)) return Disabled();
        context.Response.Headers.CacheControl = "no-store";
        try
        {
            await using var tx = await db.Database.BeginTransactionAsync(IsolationLevel.Serializable);
            await StudySync.LockOwnerAsync(db, owner.Id);
            var attempt = await db.EssayAttempts.SingleOrDefaultAsync(a => a.AccountId == owner.Id && a.RecordGid == recordGid);
            if (attempt is null) return Missing();
            var now = Now(context);
            if(EssayAttemptSubmission.Enabled(configuration)&&EssayAttemptSubmission.IsDue(attempt,now))
                await EssayAttemptSubmission.FinalizeAsync(db,attempt,now,false);
            else if (EssayAttemptClock.LockIfNeeded(attempt, now, manual)) await db.SaveChangesAsync();
            var summary=await EssayAttemptSubmission.SummaryAsync(db,attempt);
            await tx.CommitAsync();
            return Result(attempt,now,EssayAttemptSubmission.Enabled(configuration),summary,EssayLearningEndpoints.IsClient(context));
        }
        catch(PrivatePageException e){return Api.Error(e.Status,e.Code,e.Message);}
        catch (Exception e) when (Concurrent(e)) { return Conflict(); }
    }
    internal static object Describe(EssayAttemptRow a,long now,bool submissionEnabled,IReadOnlyList<EssayAttemptSubmission.AnswerSummary>? answers=null,bool learningEnabled=false) => new
    {
        a.RecordGid, a.PaperGid, a.ConfigRevision, a.ConfigHash, a.Mode, a.StartedAt, a.DeadlineAt,
        a.State, a.LockedAt, a.LockReason, a.Revision, serverNow = now,
        canReceive = a.State == EssayAttemptClock.Active && now >= a.StartedAt && C.CanReceive(a.Mode, false, now, a.DeadlineAt),
        submissionEnabled, learningEnabled, submitted = a.State == EssayAttemptSubmission.Submitted, answers,
    };
    private static IResult Result(EssayAttemptRow a,long now,bool submissionEnabled,IReadOnlyList<EssayAttemptSubmission.AnswerSummary>? answers=null,bool learningEnabled=false)=>Results.Json(Describe(a,now,submissionEnabled,answers,learningEnabled),JsonSerializerOptions.Web);
    internal static long Now(HttpContext context) => (context.RequestServices.GetService<TimeProvider>() ?? TimeProvider.System).GetUtcNow().ToUnixTimeMilliseconds();
    private static bool Enabled(IConfiguration c) => c.GetValue<bool>("Training:EnableEssayAttemptClock");
    private static IResult Disabled() => Api.Error(503, "ESSAY_ATTEMPT_CLOCK_DISABLED", "申论尝试时钟尚未开放");
    private static IResult Missing() => Api.Error(404, "NOT_FOUND", "找不到申论试卷或尝试");
    private static IResult Invalid() => Api.Error(400, "BAD_ESSAY_START", "启动标识、题集或配置版本无效");
    private static IResult Conflict() => Api.Error(409, "ESSAY_ATTEMPT_CONFLICT", "尝试已更新，请重新查询");
    internal static bool Concurrent(Exception e) =>
        e is DbUpdateConcurrencyException || e is PostgresException { SqlState: "40001" or "40P01" or "23505" }
        || e is SqliteException { SqliteErrorCode: 5 or 6 or 19 } || (e.InnerException is { } inner && Concurrent(inner));
}