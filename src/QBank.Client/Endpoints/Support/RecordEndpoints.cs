using System.Text.Json;
using Microsoft.EntityFrameworkCore;
using QBank.Server.Domain;

namespace QBank.Server.Endpoints.Support;

/// <summary>学生记录查询、教师筛选和逐题批改。</summary>
public static class RecordEndpoints
{
    public static IEndpointRouteBuilder MapRecordEndpoints(this IEndpointRouteBuilder app)
    {
        app.MapGet("/v1/records", async (HttpRequest request, QBankDbContext db,
            string? paperGid, string? setId, string? status, string? deviceId, int? limit, int? offset, string? classId, string? studentId, string? query, bool? pendingReview, int? cursor) =>
        {
            var account = await Api.Auth(request, db, Api.Now());
            if (account is null) return Api.Unauthorized();

            var rowsQuery = db.Records.AsNoTracking();
            if (account.IsStudent()) rowsQuery = rowsQuery.Where(r => r.AccountId == account.Id);
            else if (account.CanTeach()) {
                var allowed = db.Accounts.AsNoTracking().Where(a => (a.Role == "student" && a.OrganizationId == account.OrganizationId) || a.Id == account.Id);
                if (account.IsTeacher()) {
                    var classes = await Access.ManagedClassIdsAsync(db, account);
                    allowed = allowed.Where(a => a.Id == account.Id || (a.ClassId != null && classes.Contains(a.ClassId)));
                }
                if (!string.IsNullOrWhiteSpace(classId)) {
                    if (!await Access.CanAccessClassAsync(db, account, classId)) return Api.Error(403,"FORBIDDEN","无权查看班级");
                    allowed = allowed.Where(a => a.ClassId == classId && a.Role == "student");
                }
                if (!string.IsNullOrWhiteSpace(studentId)) {
                    if (!await Access.CanAccessStudentAsync(db,account,studentId)) return Api.Error(403,"FORBIDDEN","无权查看学生");
                    allowed = allowed.Where(a => a.Id == studentId);
                }
                if (!string.IsNullOrWhiteSpace(query)) { var kw=query.Trim(); allowed = allowed.Where(a => a.Identifier.Contains(kw) || a.DisplayName.Contains(kw)); }
                rowsQuery = rowsQuery.Where(r => allowed.Any(a => a.Id == r.AccountId));
            } else return Api.Error(403,"FORBIDDEN","无权查看记录");
            if (deviceId is { Length: > 0 }) rowsQuery = rowsQuery.Where(r => r.SourceDeviceId == deviceId);
            if (paperGid is { Length: > 0 }) rowsQuery = rowsQuery.Where(r => r.PaperGid == paperGid);
            if (setId is { Length: > 0 })
            {
                rowsQuery = rowsQuery.Where(r => db.Papers.Any(p => p.Gid == r.PaperGid && p.SetGid == setId));
            }
            if (status is { Length: > 0 })
            {
                rowsQuery = status switch
                {
                    "graded" => rowsQuery.Where(r => r.GradingStatus == "graded" || r.GradingStatus == "complete"),
                    "pending" => rowsQuery.Where(r => (r.GradingStatus == "pending" || r.GradingStatus == "pending_review")
                        || db.RecordAnswers.Any(a => a.RecordGid == r.Gid && a.PendingReview == 1)),
                    _ => rowsQuery.Where(r => r.Status == status),
                };
            }
            if (pendingReview == true)
            {
                rowsQuery = rowsQuery.Where(r => (r.GradingStatus == "pending" || r.GradingStatus == "pending_review")
                    || db.RecordAnswers.Any(a => a.RecordGid == r.Gid && a.PendingReview == 1));
            }
            var skip = Math.Max(offset ?? cursor ?? 0, 0);
            var take = Math.Clamp(limit ?? 100, 1, 500);

            var total = await rowsQuery.CountAsync();
            var rows = await rowsQuery.OrderByDescending(r => r.SubmittedAt).ThenByDescending(r => r.Gid)
                .Skip(skip).Take(take).ToListAsync();
            var gids = rows.Select(r => r.Gid).ToList();
            var stats = gids.Count == 0 ? new Dictionary<string, AnswerStats>() : await db.RecordAnswers.AsNoTracking()
                .Where(a => gids.Contains(a.RecordGid))
                .GroupBy(a => a.RecordGid)
                .Select(g => new AnswerStats(g.Key, g.Count(),
                    g.Count(a => a.UserAnswer != ""),
                    g.Count(a => a.Correct != 0),
                    g.Count(a => a.Partial != 0),
                    g.Count(a => a.PendingReview != 0 || a.ReviewStatus == "pending")))
                .ToDictionaryAsync(x => x.Gid);

            var pendingAnswers = await db.RecordAnswers.AsNoTracking().Where(a=>gids.Contains(a.RecordGid))
                .Join(db.Questions.AsNoTracking(), a=>a.QuestionGid, q=>q.Gid, (a,q)=>new {a.RecordGid, q.Answer})
                .Where(x=>x.Answer == "").GroupBy(x=>x.RecordGid).Select(g=>new {Gid=g.Key,Count=g.Count()}).ToDictionaryAsync(x=>x.Gid,x=>x.Count);
            var accountIds = rows.Select(r => r.AccountId).Distinct().ToList();
            var students = await db.Accounts.AsNoTracking().Where(a => accountIds.Contains(a.Id))
                .ToDictionaryAsync(a => a.Id);
            var classIds = students.Values.Select(a => a.ClassId).Where(x => x != null).Cast<string>().Distinct().ToList();
            var classNames = await db.Classes.AsNoTracking().Where(c => classIds.Contains(c.Id))
                .ToDictionaryAsync(c => c.Id, c => c.Name);

            var records = rows.Select(r =>
            {
                stats.TryGetValue(r.Gid, out var s);
                students.TryGetValue(r.AccountId, out var student);
                return new
                {
                    gid = r.Gid,
                    accountId = r.AccountId,
                    studentNo = student?.Identifier ?? "",
                    studentName = student?.DisplayName ?? r.Name,
                    classId = student?.ClassId ?? "",
                    className = student?.ClassId == null ? "" : classNames.GetValueOrDefault(student.ClassId, ""),
                    teacherComment = r.TeacherComment,
                    gradedBy = r.GradedBy,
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
                    pendingAnswerCount = pendingAnswers.GetValueOrDefault(r.Gid),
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
            return Results.Json(new
            {
                records,
                total,
                nextCursor = skip + rows.Count,
                hasMore = skip + rows.Count < total,
            });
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

        app.MapGet("/v1/records/{gid}", async (HttpRequest request, QBankDbContext db, string gid) =>
        {
            var account = await Api.Auth(request, db, Api.Now());
            if (account is null) return Api.Unauthorized();
            var record = await db.Records.AsNoTracking().FirstOrDefaultAsync(r => r.Gid == gid);
            if (record is null) return Api.Error(404, "NOT_FOUND", "找不到这条作答记录");
            if (!await Access.CanAccessRecordAsync(db, account, record))
                return Api.Error(403, "FORBIDDEN", "无权查看这条作答记录");

            var answers = await db.RecordAnswers.AsNoTracking()
                .Where(a => a.RecordGid == gid).OrderBy(a => a.Position).ToListAsync();
            var questionGids = answers.Select(a => a.QuestionGid).ToList();
            var questions = await ContentStore.HistoricalQuestions(db, account.Id).AsNoTracking()
                .Where(q => questionGids.Contains(q.Gid))
                .ToDictionaryAsync(q => q.Gid);
            var student = await db.Accounts.AsNoTracking().FirstOrDefaultAsync(a => a.Id == record.AccountId);
            var className = student?.ClassId == null ? "" : await db.Classes.AsNoTracking()
                .Where(c => c.Id == student.ClassId).Select(c => c.Name).FirstOrDefaultAsync() ?? "";

            var notes = await db.Notes.AsNoTracking().Where(n => n.AccountId == account.Id && questionGids.Contains(n.QuestionGid)).ToDictionaryAsync(n => n.QuestionGid);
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

            var rows = answers.Select(a =>
            {
                questions.TryGetValue(a.QuestionGid, out var q);
                notes.TryGetValue(a.QuestionGid, out var note);
                JsonElement? snapshot = null;
                if (snapshots.TryGetValue(a.QuestionGid, out var frozen))
                {
                    try { snapshot = JsonDocument.Parse(frozen.ContentJson).RootElement.Clone(); }
                    catch (JsonException) { snapshot = null; }
                }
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
                    note = note?.Text ?? "",
                    userAnswer = a.UserAnswer,
                    correct = a.Correct != 0,
                    partial = a.Partial != 0,
                    pending = a.Pending != 0,
                    pendingReview = a.PendingReview != 0,
                    reviewStatus = a.ReviewStatus,
                    selfEarned = a.SelfEarned,
                    earned = a.Earned,
                    full = a.Full,
                    teacherComment = a.TeacherComment,
                    rubricScoresJson = Api.ParseJson(a.RubricScoresJson ?? "", null),
                    aiSuggestionJson = Api.ParseJson(a.AiSuggestionJson ?? "", null),
                    answerStateJson = Api.ParseJson(a.AnswerStateJson ?? "", null),
                    gradingVersion = a.GradingVersion,
                    gradingSource = a.GradingSource,
                    gradedAt = a.GradedAt,
                    comment = a.Comment,
                    rev = a.Rev,
                    updatedAt = a.UpdatedAt,
                    question = q is null ? null : new
                    {
                        stem = q.Stem,
                        material = q.Material,
                        type = q.Type,
                        options = Api.ParseJson(q.OptionsJson, Array.Empty<object>()),
                        answer = q.Answer,
                        analysis = q.Analysis,
                        score = q.Score,
                    },
                };
            }).ToList();

            return Results.Json(new
            {
                record = RecordDto(record, student, className),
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
                items = items.Select(RecordStore.ToDto).ToList(),
                drafts = drafts.Select(RecordStore.ToDto).ToList(),
            });
        });

        app.MapPut("/v1/records/{gid}/grading", async (HttpRequest request, QBankDbContext db, string gid) =>
        {
            var account = await Api.Auth(request, db, Api.Now());
            if (account is null) return Api.Unauthorized();
            if (!account.CanTeach()) return Api.Error(403, "FORBIDDEN", "仅教师或管理员可批改");
            var record = await db.Records.FirstOrDefaultAsync(r => r.Gid == gid);
            if (record is null) return Api.Error(404, "NOT_FOUND", "找不到这条作答记录");
            if (!await Access.CanAccessRecordAsync(db, account, record))
                return Api.Error(403, "FORBIDDEN", "无权批改这个学生的记录");
            if (record.Status != "done") return Api.Error(409,"CONFLICT","只能批改已完成的作答记录");
            var body = await Api.ReadJson(request, Api.MaxJsonBytes);
            if (body is null) return Api.Error(400, "BAD_JSON", "请求不是合法 JSON");
            var finalize = body.Value.TryGetProperty("finalize", out var f) && f.ValueKind == JsonValueKind.True;
            var now = Api.Now();
            var device = request.Headers["x-qbank-device"].ToString();

            await using var tx = await db.Database.BeginTransactionAsync();
            try
            {
                if (body.Value.TryGetProperty("comment", out _))
                    record.TeacherComment = Api.Text(body.Value, "comment");
                if (body.Value.TryGetProperty("answers", out var answerArray) && answerArray.ValueKind == JsonValueKind.Array)
                {
                    foreach (var item in answerArray.EnumerateArray())
                    {
                        var questionGid = Api.Text(item, "questionGid");
                        var answer = await db.RecordAnswers.FirstOrDefaultAsync(a =>
                            a.RecordGid == gid && a.QuestionGid == questionGid);
                        if (answer is null) continue;
                        if (item.TryGetProperty("earned", out var earned) && earned.ValueKind == JsonValueKind.Number
                            && earned.TryGetDouble(out var score))
                        {
                            answer.Earned = Math.Clamp(score, 0, Math.Max(answer.Full, 0));
                            answer.SelfEarned = answer.Earned;
                        }
                        if (item.TryGetProperty("correct", out var correct))
                            answer.Correct = correct.ValueKind == JsonValueKind.True ? 1 : 0;
                        var pending = item.TryGetProperty("pendingReview", out var pendingValue)
                            ? pendingValue.ValueKind == JsonValueKind.True
                            : answer.PendingReview == 1;
                        answer.PendingReview = pending ? 1 : 0;
                        answer.Pending = pending ? 1 : 0;
                        answer.ReviewStatus = pending ? "pending_review" : "confirmed";
                        if (item.TryGetProperty("teacherComment", out _))
                            answer.TeacherComment = Api.Text(item, "teacherComment");
                        answer.GradingSource = "human";
                        answer.GradedAt = now;
                        answer.Rev += 1;
                        answer.UpdatedAt = now;
                        Accounts.RecordChange(db, record.AccountId, "record_answer", $"{gid}:{answer.QuestionGid}",
                            "upsert", answer.Rev, now, record.Gid);
                        SyncPush.RecordRevision(db, record.AccountId, "record_answer", $"{gid}:{answer.QuestionGid}",
                            answer.Rev, RecordStore.ToDto(answer), device, now);
                    }
                }

                var allAnswers = await db.RecordAnswers.Where(a => a.RecordGid == gid).ToListAsync();
                record.Score = allAnswers.Sum(a => a.Earned);
                record.FullScore = allAnswers.Sum(a => a.Full);
                record.CorrectRate = allAnswers.Count == 0 ? 0
                    : (double)allAnswers.Count(a => a.Correct != 0) / allAnswers.Count;
                var pendingCount = allAnswers.Count(a => a.PendingReview != 0 || a.ReviewStatus == "pending");
                record.GradedBy = account.Id;
                record.GradingSource = "human";
                record.GradingStatus = finalize ? "complete" : pendingCount > 0 ? "pending_review" : "complete";
                if (finalize)
                {
                    record.GradedAt = now;
                    record.GradedBy = account.Id;
                    record.GradingSource = "human";
                    foreach (var answer in allAnswers.Where(a => a.PendingReview != 0))
                    {
                        answer.PendingReview = 0;
                        answer.Pending = 0;
                        answer.ReviewStatus = "confirmed";
                        answer.GradingSource = "human";
                        answer.GradedAt = now;
                        answer.Rev += 1;
                        answer.UpdatedAt = now;
                        Accounts.RecordChange(db, record.AccountId, "record_answer", $"{gid}:{answer.QuestionGid}",
                            "upsert", answer.Rev, now, record.Gid);
                        SyncPush.RecordRevision(db, record.AccountId, "record_answer", $"{gid}:{answer.QuestionGid}",
                            answer.Rev, RecordStore.ToDto(answer), device, now);
                    }
                }
                record.Rev += 1;
                record.UpdatedAt = now;
                Accounts.RecordChange(db, record.AccountId, "record", gid, "upsert", record.Rev, now);
                SyncPush.RecordRevision(db, record.AccountId, "record", gid, record.Rev,
                    RecordStore.ToDto(record), device, now);
                Audit.Write(db, account.Id, device, finalize ? "record.grade.finalize" : "record.grade.save",
                    "record", gid, "success", now);
                await db.SaveChangesAsync();
                await tx.CommitAsync();
            }
            catch
            {
                await tx.RollbackAsync();
                throw;
            }

            var student = await db.Accounts.AsNoTracking().FirstOrDefaultAsync(a => a.Id == record.AccountId);
            var className = student?.ClassId == null ? "" : await db.Classes.AsNoTracking()
                .Where(c => c.Id == student.ClassId).Select(c => c.Name).FirstOrDefaultAsync() ?? "";
            var freshAnswers = await db.RecordAnswers.AsNoTracking().Where(a => a.RecordGid == gid)
                .OrderBy(a => a.Position).ToListAsync();
            return Results.Json(new
            {
                record = RecordDto(record, student, className),
                answers = freshAnswers.Select(RecordStore.ToDto),
            });
        });

        return app;
    }

    private sealed record AnswerStats(string Gid, int Total, int Answered, int Correct, int Partial, int PendingReview);

    private static object RecordDto(RecordRow r, Account? student, string className) => new
    {
        gid = r.Gid,
        accountId = r.AccountId,
        studentNo = student?.Identifier ?? "",
        studentName = student?.DisplayName ?? r.Name,
        classId = student?.ClassId ?? "",
        className,
        paperGid = r.PaperGid,
        paperName = r.PaperName,
        status = r.Status,
        score = r.Score,
        fullScore = r.FullScore,
        correctRate = r.CorrectRate,
        teacherComment = r.TeacherComment,
                    gradedBy = r.GradedBy,
        gradingStatus = r.GradingStatus,
        gradedAt = r.GradedAt,
        submittedAt = r.SubmittedAt,
        rev = r.Rev,
        updatedAt = r.UpdatedAt,
    };
}
