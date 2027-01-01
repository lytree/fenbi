using System.Text.Json;
using System.Text;
using System.Security.Cryptography;
using System.Text.RegularExpressions;
using Microsoft.EntityFrameworkCore;
using QBank.Server.Domain;

namespace QBank.Server.Endpoints.Support;

/// <summary>作答记录只读接口（docs/21 第 10 节）：记录由端上上行，服务端不提供写端点。</summary>
public static class RecordEndpoints
{
    public static IEndpointRouteBuilder MapRecordEndpoints(this IEndpointRouteBuilder app)
    {
        app.MapGet("/v1/records", async (HttpRequest request, QBankDbContext db,
            string? paperGid, string? setId, string? status, string? deviceId, int? limit, int? offset) =>
        {
            var account = await Api.Auth(request, db, Api.Now());
            if (account is null) return Api.Unauthorized();
            var skip = Math.Max(offset ?? 0, 0);
            var take = Math.Clamp(limit ?? 100, 1, 500);

            var query = db.Records.AsNoTracking().Where(r => r.AccountId == account.Id && !db.EssayAttempts.Any(e=>e.AccountId==account.Id&&e.RecordGid==r.Gid)&&!db.MathTimedAttempts.Any(e=>e.AccountId==account.Id&&e.RecordGid==r.Gid&&e.SubmittedAt==0));
            if (deviceId is { Length: > 0 }) query = query.Where(r => r.SourceDeviceId == deviceId);
            if (paperGid is { Length: > 0 }) query = query.Where(r => r.PaperGid == paperGid);
            if (setId is { Length: > 0 })
            {
                query = query.Where(r => db.Papers.Any(p => p.Gid == r.PaperGid && p.SetGid == setId));
            }
            if (status is { Length: > 0 }) query = query.Where(r => r.Status == status);

            var total = await query.CountAsync();
            var rows = await query
                .OrderByDescending(r => r.SubmittedAt)
                .Skip(skip)
                .Take(take)
                .ToListAsync();

            var gids = rows.Select(r => r.Gid).ToList();
            var activePrivate = PrivateAnswerPages.BoundPageQuery(db,account.Id);
            var stats = await db.RecordAnswers.AsNoTracking()
                .Where(a => gids.Contains(a.RecordGid))
                .GroupBy(a => a.RecordGid)
                .Select(g => new
                {
                    Gid = g.Key,
                    Total = g.Count(),
                    Answered = g.Count(a => a.UserAnswer != "" || activePrivate.Any(p=>p.RecordGid==a.RecordGid&&p.QuestionGid==a.QuestionGid)),
                    Correct = g.Count(a => a.Correct != 0),
                    Partial = g.Count(a => a.Partial != 0),
                    PendingReview = g.Count(a => a.PendingReview != 0 || a.ReviewStatus == "pending"),
                })
                .ToDictionaryAsync(x => x.Gid);

            // 待补答案：这道题的标准答案为空（docs/19 §3.6）。
            // 单独查一次再按记录聚合，避免把「题目行缺失」的记录整条过滤掉。
            var pendingAnswers = await db.RecordAnswers.AsNoTracking()
                .Where(a => gids.Contains(a.RecordGid))
                .Join(db.Questions.AsNoTracking(),
                    a => a.QuestionGid, q => q.Gid,
                    (a, q) => new { a.RecordGid, q.Answer, q.Type })
                .Where(x => x.Answer == "" && !new[]{"subjective","主观","主观题","简答","申论","材料分析","论述","essay","6","简答题","论述题","材料分析题"}.Contains(x.Type.Trim().ToLower()))
                .GroupBy(x => x.RecordGid)
                .Select(g => new { Gid = g.Key, Count = g.Count() })
                .ToDictionaryAsync(x => x.Gid, x => x.Count);

            var records = rows.Select(r =>
            {
                stats.TryGetValue(r.Gid, out var s);
                return new
                {
                    gid = r.Gid,
                    sourceDeviceId = r.SourceDeviceId,
                    clientSessionId = r.ClientSessionId,
                    paperGid = r.PaperGid,
                    paperName = r.PaperName,
                    name = r.Name,
                    mode = r.Mode,
                    sessionMode = r.SessionMode,
                    sourceType = r.SourceType,
                    preset = r.Preset,
                    gradingStatus = r.GradingStatus,
                    gradingVersion = r.GradingVersion,
                    gradingSource = r.GradingSource,
                    gradedAt = r.GradedAt,
                    paperKindSnapshot = r.PaperKindSnapshot,
                    profileSnapshot = r.ProfileSnapshot,
                    status = r.Status,
                    scope = r.Scope,
                    startedAt = r.StartedAt,
                    submittedAt = r.SubmittedAt,
                    durationSec = r.DurationSec,
                    total = s?.Total ?? 0,
                    answered = s?.Answered ?? 0,
                    correct = s?.Correct ?? 0,
                    partial = s?.Partial ?? 0,
                    pendingReviewCount = s?.PendingReview ?? 0,
                    pendingAnswerCount = pendingAnswers.TryGetValue(r.Gid, out var pending) ? pending : 0,
                    score = r.Score,
                    fullScore = r.FullScore,
                    correctRate = r.CorrectRate,
                    lastPosition = r.LastPosition,
                    lastSavedAt = r.LastSavedAt,
                    contentFingerprint = r.ContentFingerprint,
                    rev = r.Rev,
                    updatedAt = r.UpdatedAt,
                };
            }).ToList();

            return Results.Json(new { records, total });
        });

        // 记录统计（Task 11）：按模板 / 来源 / 卷种 / 模块聚合，筛选条件与列表一致。
        app.MapGet("/v1/records/stats", async (HttpRequest request, QBankDbContext db,
            string? paperGid, string? setId, string? status) =>
        {
            var account = await Api.Auth(request, db, Api.Now());
            if (account is null) return Api.Unauthorized();
            var stats = await RecordStats.BuildAsync(db, account.Id, paperGid, setId, status);
            return Results.Json(stats);
        });

        app.MapGet("/v1/records/{gid}", async (HttpRequest request, QBankDbContext db, string gid, bool? snapshotOnly) =>
        {
            var account = await Api.Auth(request, db, Api.Now());
            if (account is null) return Api.Unauthorized();
            var record = await db.Records.AsNoTracking()
                .FirstOrDefaultAsync(r => r.Gid == gid && r.AccountId == account.Id && !db.EssayAttempts.Any(e=>e.AccountId==account.Id&&e.RecordGid==r.Gid)&&!db.MathTimedAttempts.Any(e=>e.AccountId==account.Id&&e.RecordGid==r.Gid&&e.SubmittedAt==0));
            if (record is null) return Api.Error(404, "NOT_FOUND", "找不到这条作答记录");

            var answers = await db.RecordAnswers.AsNoTracking()
                .Where(a => a.RecordGid == gid)
                .OrderBy(a => a.Position)
                .ToListAsync();
            var questionGids = answers.Select(a => a.QuestionGid).ToList();
            var strictSnapshot = snapshotOnly == true;
            // Strict replay never resolves today''s question rows, including for missing/corrupt snapshots.
            var questions = strictSnapshot ? new Dictionary<string,Question>(StringComparer.Ordinal) :
                await ContentStore.HistoricalQuestions(db, account.Id).AsNoTracking()
                .Where(q => questionGids.Contains(q.Gid))
                .ToDictionaryAsync(q => q.Gid);
            var notes = await db.Notes.AsNoTracking()
                .Where(n => n.AccountId == account.Id && questionGids.Contains(n.QuestionGid))
                .ToDictionaryAsync(n => n.QuestionGid);

            var snapshots = await db.RecordQuestionSnapshots.AsNoTracking()
                .Where(s => s.RecordGid == gid)
                .ToDictionaryAsync(s => s.QuestionGid);

            var items = await db.RecordItems.AsNoTracking()
                .Where(i => i.RecordGid == gid)
                .OrderBy(i => i.Position).ThenBy(i => i.QuestionGid)
                .ToListAsync();
            var drafts = await db.DraftAnswers.AsNoTracking()
                .Where(d => d.RecordGid == gid)
                .OrderBy(d => d.QuestionGid)
                .ToListAsync();

            var privateCounts = await PrivateAnswerPages.BoundPageQuery(db,account.Id)
                .Where(p=>p.RecordGid==gid).GroupBy(p=>p.QuestionGid)
                .Select(g=>new{QuestionGid=g.Key,Count=g.Count()}).ToDictionaryAsync(p=>p.QuestionGid,p=>p.Count);
            var rows = answers.Select(a =>
            {
                questions.TryGetValue(a.QuestionGid, out var q);
                notes.TryGetValue(a.QuestionGid, out var note);
                JsonElement? snapshot = null;
                if (snapshots.TryGetValue(a.QuestionGid, out var frozen))
                {
                    try
                    {
                        using var document = JsonDocument.Parse(frozen.ContentJson);
                        if(document.RootElement.ValueKind==JsonValueKind.Object)snapshot=document.RootElement.Clone();
                    }
                    catch (JsonException) { snapshot = null; }
                }
                bool snapshotAvailable = strictSnapshot && frozen is {SchemaVersion:1} &&
                    Regex.IsMatch(frozen.ContentFingerprint??"", "^[a-f0-9]{64}$") && IsUsableSnapshot(snapshot);
                string snapshotContentDigest = snapshotAvailable
                    ? Convert.ToHexStringLower(SHA256.HashData(Encoding.UTF8.GetBytes(frozen!.ContentJson))) : "";
                string SnapshotText(string name, string fallback = "") =>
                    snapshot is { } element && element.TryGetProperty(name, out var node) && node.ValueKind == JsonValueKind.String
                        ? node.GetString() ?? fallback : fallback;
                return new
                {
                    questionGid = a.QuestionGid,
                    position = a.Position,
                    type = SnapshotText("type", q?.Type ?? ""),
                    stem = SnapshotText("stem", q?.Stem ?? ""),
                    material = SnapshotText("material", q?.Material ?? ""),
                    options = snapshot is { } snap && snap.TryGetProperty("options", out var optionsNode)
                        ? optionsNode.Clone() : Api.ParseJson(q?.OptionsJson ?? "[]", Array.Empty<object>()),
                    answer = SnapshotText("answer", q?.Answer ?? ""),
                    analysis = SnapshotText("analysis", q?.Analysis ?? ""),
                    knowledge = SnapshotText("knowledge", q?.Knowledge ?? ""),
                    subject = SnapshotText("subject", q?.Subject ?? ""),
                    keywords = SnapshotText("keywords", q?.Keywords ?? ""),
                    optionLayout = SnapshotText("optionLayout", q?.OptionLayout ?? ""),
                    responseJson = snapshot is { } response && response.TryGetProperty("responseJson", out var spec)
                        ? spec.Clone() : Api.ParseJson(q?.ResponseJson ?? "", null),
                    gradingJson = snapshot is { } grading && grading.TryGetProperty("gradingJson", out var rubric)
                        ? rubric.Clone() : Api.ParseJson(q?.GradingJson ?? "", null),
                    score = snapshot is { } scoreSnap && scoreSnap.TryGetProperty("score", out var scoreNode)
                        && scoreNode.ValueKind == JsonValueKind.Number ? scoreNode.GetDouble() : q?.Score ?? 0,
                    snapshotVersion = frozen?.SchemaVersion ?? 0,
                    snapshotFingerprint = frozen?.ContentFingerprint ?? "",
                    snapshotSourceQuestionRev = frozen?.SourceQuestionRev,
                    currentQuestionRev = !strictSnapshot && frozen is null ? q?.Rev : null,
                    currentQuestionFingerprint = !strictSnapshot && frozen is null && q is not null ? LessonScripts.QuestionFingerprint(q) : "",
                    snapshotAvailable,
                    snapshotContentDigest,
                    note = strictSnapshot ? "" : note?.Text ?? "",
                    userAnswer = a.UserAnswer,
                    hasPrivatePages = privateCounts.ContainsKey(a.QuestionGid),
                    privatePageCount = privateCounts.GetValueOrDefault(a.QuestionGid),
                    correct = a.Correct != 0,
                    partial = a.Partial != 0,
                    pending = a.Pending != 0,
                    pendingReview = a.PendingReview != 0,
                    reviewStatus = a.ReviewStatus,
                    selfEarned = a.SelfEarned,
                    earned = a.Earned,
                    full = a.Full,
                    rubricScoresJson = Api.ParseJson(a.RubricScoresJson ?? "", null),
                    aiSuggestionJson = Api.ParseJson(a.AiSuggestionJson ?? "", null),
                    answerStateJson = Api.ParseJson(a.AnswerStateJson ?? "", null),
                    gradingVersion = a.GradingVersion,
                    gradingSource = a.GradingSource,
                    gradedAt = a.GradedAt,
                    comment = a.Comment,
                    rev = a.Rev,
                    updatedAt = a.UpdatedAt,
                };
            }).ToList();

            return Results.Json(new
            {
                gid = record.Gid,
                sourceDeviceId = record.SourceDeviceId,
                clientSessionId = record.ClientSessionId,
                submissionId = record.SubmissionId,
                paperGid = record.PaperGid,
                paperName = record.PaperName,
                name = record.Name,
                mode = record.Mode,
                sessionMode = record.SessionMode,
                sourceType = record.SourceType,
                sourceKey = record.SourceKey,
                preset = record.Preset,
                gradingStatus = record.GradingStatus,
                gradingVersion = record.GradingVersion,
                gradingSource = record.GradingSource,
                gradedAt = record.GradedAt,
                paperKindSnapshot = record.PaperKindSnapshot,
                profileSnapshot = record.ProfileSnapshot,
                status = record.Status,
                scope = record.Scope,
                startedAt = record.StartedAt,
                submittedAt = record.SubmittedAt,
                durationSec = record.DurationSec,
                score = record.Score,
                fullScore = record.FullScore,
                correctRate = record.CorrectRate,
                lastPosition = record.LastPosition,
                lastSavedAt = record.LastSavedAt,
                contentFingerprint = record.ContentFingerprint,
                settingsJson = Api.ParseJson(record.SettingsJson, null),
                selectionJson = Api.ParseJson(record.SelectionJson, null),
                markedJson = record.MarkedJson,
                rev = record.Rev,
                updatedAt = record.UpdatedAt,
                answers = rows,
                items = items.Select(i=>PrivateAnswerSourceEvidence.ItemDto(i,snapshots.GetValueOrDefault(i.QuestionGid))).ToList(),
                drafts = drafts.Select(RecordStore.ToDto).ToList(),
            });
        });

        return app;
    }
    private static bool IsUsableSnapshot(JsonElement? snapshot)
    {
        if(snapshot is not {ValueKind:JsonValueKind.Object} s||
            !s.TryGetProperty("type",out var type)||type.ValueKind!=JsonValueKind.String||string.IsNullOrWhiteSpace(type.GetString())||
            !s.TryGetProperty("stem",out var stem)||stem.ValueKind!=JsonValueKind.String)
            return false;
        if(!s.TryGetProperty("options",out var options)||options.ValueKind!=JsonValueKind.Array)return false;
        foreach(var option in options.EnumerateArray())
        {
            if(option.ValueKind==JsonValueKind.String)continue;
            if(option.ValueKind!=JsonValueKind.Object)return false;
            if(option.TryGetProperty("text",out var text)&&text.ValueKind==JsonValueKind.String)continue;
            if(option.TryGetProperty("t",out var legacy)&&legacy.ValueKind==JsonValueKind.String)continue;
            return false;
        }
        foreach(var field in new[]{"material","answer","analysis","knowledge","keywords"})
            if(s.TryGetProperty(field,out var value)&&value.ValueKind!=JsonValueKind.String)return false;
        return true;
    }
}
