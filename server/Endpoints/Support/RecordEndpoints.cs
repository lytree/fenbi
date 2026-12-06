using System.Text.Json;
using Microsoft.EntityFrameworkCore;

namespace QBank.Server.Endpoints.Support;

/// <summary>学生记录查询、教师筛选和逐题批改。</summary>
public static class RecordEndpoints
{
    public static IEndpointRouteBuilder MapRecordEndpoints(this IEndpointRouteBuilder app)
    {
        app.MapGet("/v1/records", async (HttpRequest request, QBankDbContext db,
            string? paperGid, string? setId, string? status, string? classId, string? studentId,
            string? query, bool? pendingReview, int? limit, int? offset, int? cursor) =>
        {
            var account = await Api.Auth(request, db, Api.Now());
            if (account is null) return Api.Unauthorized();

            var rowsQuery = db.Records.AsNoTracking();
            if (account.IsStudent())
            {
                rowsQuery = rowsQuery.Where(r => r.AccountId == account.Id);
            }
            else
            {
                if (!account.CanTeach()) return Api.Error(403, "FORBIDDEN", "无权查看作答记录");
                var managedClassIds = await Access.ManagedClassIdsAsync(db, account);
                var studentQuery = db.Accounts.AsNoTracking().Where(a => a.Role == "student");
                if (!account.IsAdmin())
                    studentQuery = studentQuery.Where(a => a.ClassId != null && managedClassIds.Contains(a.ClassId));
                if (!string.IsNullOrWhiteSpace(classId))
                {
                    if (!await Access.CanAccessClassAsync(db, account, classId))
                        return Api.Error(403, "FORBIDDEN", "无权查看这个班级的记录");
                    studentQuery = studentQuery.Where(a => a.ClassId == classId);
                }
                if (!string.IsNullOrWhiteSpace(studentId))
                {
                    if (!await Access.CanAccessStudentAsync(db, account, studentId))
                        return Api.Error(403, "FORBIDDEN", "无权查看这个学生的记录");
                    studentQuery = studentQuery.Where(a => a.Id == studentId);
                }
                if (!string.IsNullOrWhiteSpace(query))
                {
                    var keyword = query.Trim();
                    studentQuery = studentQuery.Where(a => a.Identifier.Contains(keyword) || a.DisplayName.Contains(keyword));
                }
                var allowedStudentIds = await studentQuery.Select(a => a.Id).ToListAsync();
                rowsQuery = rowsQuery.Where(r => allowedStudentIds.Contains(r.AccountId));
            }

            if (paperGid is { Length: > 0 }) rowsQuery = rowsQuery.Where(r => r.PaperGid == paperGid);
            if (setId is { Length: > 0 })
            {
                rowsQuery = rowsQuery.Where(r => db.Papers.Any(p => p.Gid == r.PaperGid && p.SetGid == setId));
            }
            if (status is { Length: > 0 })
            {
                rowsQuery = status switch
                {
                    "graded" => rowsQuery.Where(r => r.GradingStatus == "graded"),
                    "pending" => rowsQuery.Where(r => r.GradingStatus == "pending"
                        || db.RecordAnswers.Any(a => a.RecordGid == r.Gid && a.PendingReview == 1)),
                    _ => rowsQuery.Where(r => r.Status == status),
                };
            }
            if (pendingReview == true)
            {
                rowsQuery = rowsQuery.Where(r => r.GradingStatus == "pending"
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
                    paperGid = r.PaperGid,
                    paperName = r.PaperName,
                    name = r.Name,
                    mode = r.Mode,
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
                    score = r.Score,
                    fullScore = r.FullScore,
                    correctRate = r.CorrectRate,
                    teacherComment = r.TeacherComment,
                    gradingStatus = r.GradingStatus,
                    gradedAt = r.GradedAt,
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
            var questions = await db.Questions.AsNoTracking().Where(q => questionGids.Contains(q.Gid))
                .ToDictionaryAsync(q => q.Gid);
            var student = await db.Accounts.AsNoTracking().FirstOrDefaultAsync(a => a.Id == record.AccountId);
            var className = student?.ClassId == null ? "" : await db.Classes.AsNoTracking()
                .Where(c => c.Id == student.ClassId).Select(c => c.Name).FirstOrDefaultAsync() ?? "";

            var rows = answers.Select(a =>
            {
                questions.TryGetValue(a.QuestionGid, out var q);
                return new
                {
                    questionGid = a.QuestionGid,
                    position = a.Position,
                    type = q?.Type ?? "",
                    stem = q?.Stem ?? "",
                    material = q?.Material ?? "",
                    options = Api.ParseJson(q?.OptionsJson ?? "[]", Array.Empty<object>()),
                    answer = q?.Answer ?? "",
                    analysis = q?.Analysis ?? "",
                    knowledge = q?.Knowledge ?? "",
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
                paperGid = record.PaperGid,
                paperName = record.PaperName,
                name = record.Name,
                mode = record.Mode,
                status = record.Status,
                scope = record.Scope,
                startedAt = record.StartedAt,
                submittedAt = record.SubmittedAt,
                durationSec = record.DurationSec,
                score = record.Score,
                fullScore = record.FullScore,
                correctRate = record.CorrectRate,
                teacherComment = record.TeacherComment,
                gradingStatus = record.GradingStatus,
                gradedAt = record.GradedAt,
                markedJson = Api.ParseJson(record.MarkedJson, null),
                rev = record.Rev,
                updatedAt = record.UpdatedAt,
                answers = rows,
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
                        answer.ReviewStatus = Api.Text(item, "reviewStatus", pending ? "pending" : "reviewed");
                        if (item.TryGetProperty("teacherComment", out _))
                            answer.TeacherComment = Api.Text(item, "teacherComment");
                        answer.Rev += 1;
                        answer.UpdatedAt = now;
                        Accounts.RecordChange(db, record.AccountId, "record_answer", answer.QuestionGid,
                            "upsert", answer.Rev, now, record.Gid);
                        SyncPush.RecordRevision(db, record.AccountId, "record_answer", answer.QuestionGid,
                            answer.Rev, RecordStore.ToDto(answer), device, now);
                    }
                }

                var allAnswers = await db.RecordAnswers.Where(a => a.RecordGid == gid).ToListAsync();
                record.Score = allAnswers.Sum(a => a.Earned);
                record.FullScore = allAnswers.Sum(a => a.Full);
                record.CorrectRate = allAnswers.Count == 0 ? 0
                    : (double)allAnswers.Count(a => a.Correct != 0) / allAnswers.Count;
                var pendingCount = allAnswers.Count(a => a.PendingReview != 0 || a.ReviewStatus == "pending");
                record.GradingStatus = finalize ? "graded" : pendingCount > 0 ? "pending" : "reviewed";
                if (finalize)
                {
                    record.GradedAt = now;
                    record.GradedBy = account.Id;
                    foreach (var answer in allAnswers.Where(a => a.PendingReview != 0))
                    {
                        answer.PendingReview = 0;
                        answer.Pending = 0;
                        answer.ReviewStatus = "reviewed";
                        answer.Rev += 1;
                        answer.UpdatedAt = now;
                        Accounts.RecordChange(db, record.AccountId, "record_answer", answer.QuestionGid,
                            "upsert", answer.Rev, now, record.Gid);
                        SyncPush.RecordRevision(db, record.AccountId, "record_answer", answer.QuestionGid,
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
        gradingStatus = r.GradingStatus,
        gradedAt = r.GradedAt,
        submittedAt = r.SubmittedAt,
        rev = r.Rev,
        updatedAt = r.UpdatedAt,
    };
}
