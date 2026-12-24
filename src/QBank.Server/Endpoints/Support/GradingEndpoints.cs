using System.Text.Json;
using Microsoft.EntityFrameworkCore;
using QBank.Server.Data;
using QBank.Server.Domain;
using QBank.Server.Grading;
using QBank.Server.Http;

namespace QBank.Server.Endpoints.Support;

public static class GradingEndpoints
{
    public static IEndpointRouteBuilder MapGradingEndpoints(this IEndpointRouteBuilder app)
    {
        app.MapGet("/v1/grading/queue", async (HttpRequest request, QBankDbContext db,
            string? paperGid, string? recordGid, string? status, int? limit, int? offset) =>
        {
            var account = await Api.Auth(request, db, Api.Now());
            if (account is null) return Api.Unauthorized();
            var take = Math.Clamp(limit ?? 50, 1, 200);
            var skip = Math.Max(offset ?? 0, 0);
            var managed = await Access.ManagedClassIdsAsync(db, account);
            var permittedOwners = db.Accounts.AsNoTracking().Where(a => a.Id == account.Id || (a.Role == "student" && a.OrganizationId==account.OrganizationId && (account.Role=="admin" || (account.Role=="teacher" && a.ClassId!=null && managed.Contains(a.ClassId)))));
            var query = from a in db.RecordAnswers.AsNoTracking()
                        join r in db.Records.AsNoTracking() on a.RecordGid equals r.Gid
                        where permittedOwners.Any(a=>a.Id==r.AccountId) && r.Status == "done"
                        select new { a, r };
            if (!string.IsNullOrWhiteSpace(paperGid))
                query = query.Where(x => x.r.PaperGid == paperGid);
            if (!string.IsNullOrWhiteSpace(recordGid))
                query = query.Where(x => x.r.Gid == recordGid);
            if (status == "pending")
                query = query.Where(x => x.a.PendingReview != 0 && x.a.ReviewStatus != "confirmed");
            else if (status == "confirmed")
                query = query.Where(x => x.a.ReviewStatus == "confirmed");
            else if (status == "pending_key")
                query = query.Where(x => x.a.Pending != 0);

            var total = await query.CountAsync();
            var rows = await query.OrderByDescending(x => x.r.SubmittedAt).ThenBy(x => x.r.Gid).ThenBy(x => x.a.Position).ThenBy(x => x.a.QuestionGid)
                .Skip(skip).Take(take).ToListAsync();
            var gids = rows.Select(x => x.a.QuestionGid).Distinct().ToList();
            var snapshots = await db.RecordQuestionSnapshots.AsNoTracking()
                .Where(s => gids.Contains(s.QuestionGid))
                .ToListAsync();
            // 快照键包含 recordGid；不能只按 questionGid 取，避免不同记录串题。
            var snapshotMap = rows
                .Select(x => (x.a.RecordGid, x.a.QuestionGid))
                .Distinct()
                .ToDictionary(k => k, k => snapshots.FirstOrDefault(s =>
                    s.RecordGid == k.RecordGid && s.QuestionGid == k.QuestionGid));
            // 旧记录没有快照时允许用当前题目辅助人工评分，但必须显式标记 current；
            // 通过试卷 → 题组 → 题库校验归属，不能仅凭全局 questionGid 读取他人题目。
            var currentQuestions = await db.Questions.AsNoTracking()
                .Where(q => gids.Contains(q.Gid) && db.Papers.Any(p => p.Gid == q.PaperGid
                    && db.PaperSets.Any(s => s.Gid == p.SetGid
                        && db.Libraries.Any(l => l.Gid == s.LibraryGid && l.AccountId == account.Id))))
                .ToDictionaryAsync(q => q.Gid);
            var result = rows.Select(x =>
            {
                snapshotMap.TryGetValue((x.a.RecordGid, x.a.QuestionGid), out var snapshot);
                Question? current = null;
                if (snapshot is null) currentQuestions.TryGetValue(x.a.QuestionGid, out current);
                return new
                {
                    recordGid = x.a.RecordGid,
                    paperGid = x.r.PaperGid,
                    paperName = x.r.PaperName,
                    submittedAt = x.r.SubmittedAt,
                    gradingStatus = x.r.GradingStatus,
                    questionGid = x.a.QuestionGid,
                    position = x.a.Position,
                    userAnswer = x.a.UserAnswer,
                    answerStateJson = Api.ParseJson(x.a.AnswerStateJson ?? "", null),
                    earned = x.a.Earned,
                    full = x.a.Full,
                    pending = x.a.Pending != 0,
                    pendingReview = x.a.PendingReview != 0,
                    reviewStatus = x.a.ReviewStatus,
                    selfEarned = x.a.SelfEarned,
                    comment = x.a.Comment,
                    aiSuggestionJson = Api.ParseJson(x.a.AiSuggestionJson ?? "", null),
                    rev = x.a.Rev,
                    snapshot = snapshot is null ? null : RecordEvidence.ToDto(snapshot),
                    currentQuestion = current is null ? null : ContentStore.QuestionDto(current),
                    evidenceSource = snapshot is not null ? "snapshot" : current is not null ? "current" : "missing",
                };
            });
            return Results.Json(new { total, offset = skip, limit = take, items = result }, JsonSerializerOptions.Web);
        });

        app.MapGet("/v1/grading/records/{recordGid}", async (
            HttpRequest request, QBankDbContext db, string recordGid) =>
        {
            var account = await Api.Auth(request, db, Api.Now());
            if (account is null) return Api.Unauthorized();
            var record = await db.Records.AsNoTracking().FirstOrDefaultAsync(r =>
                r.Gid == recordGid);
            if (record is null) return Api.Error(404, "NOT_FOUND", "找不到记录");
            if (!await Access.CanAccessRecordAsync(db, account,record)) return Api.Error(404,"NOT_FOUND","记录不存在或无权查看");
            var answers = await db.RecordAnswers.AsNoTracking().Where(a => a.RecordGid == recordGid)
                .OrderBy(a => a.Position).ToListAsync();
            var history = await db.GradingRevisions.AsNoTracking()
                .Where(h => h.AccountId == record.AccountId && h.RecordGid == recordGid)
                .OrderByDescending(h => h.Id).Take(500).ToListAsync();
            return Results.Json(new
            {
                record = RecordStore.ToDto(record),
                answers = answers.Select(a => RecordStore.ToDto(a)),
                revisions = history.Select(RecordEvidence.ToDto),
                aiConfigured = AiGradingSettings.IsConfigured(request.HttpContext.RequestServices.GetRequiredService<IConfiguration>()),
            }, JsonSerializerOptions.Web);
        });

        app.MapPost("/v1/grading/records/{recordGid}/run", async (
            HttpRequest request, QBankDbContext db, string recordGid) =>
        {
            var account = await Api.Auth(request, db, Api.Now());
            if (account is null) return Api.Unauthorized();
            if (!account.CanTeach()) return Api.Error(403,"FORBIDDEN","仅教师可以批改");
            var ownerRecord = await db.Records.AsNoTracking().FirstOrDefaultAsync(r=>r.Gid==recordGid);
            if (ownerRecord is null) return Api.Error(404,"NOT_FOUND","记录不存在");
            if (!await Access.CanAccessRecordAsync(db,account,ownerRecord)) return Api.Error(403,"FORBIDDEN","无权批改该学生记录");
            var now = Api.Now();
            try
            {
                var result = await GradingService.GradeRecordAsync(
                    db, ownerRecord.AccountId, recordGid, account.Id, now, preserveHuman: true,
                    request.HttpContext.RequestAborted);
                return Results.Json(new
                {
                    recordGid,
                    summary = result.Summary,
                    gradedAnswers = result.GradedAnswers,
                    pendingReviews = result.PendingReviews,
                }, JsonSerializerOptions.Web);
            }
            catch (InvalidOperationException ex) when (ex.Message == "RECORD_NOT_FOUND")
            {
                return Api.Error(404, "NOT_FOUND", "找不到记录");
            }
        });

        app.MapPost("/v1/grading/records/{recordGid}/questions/{questionGid}/suggest", async (
            HttpRequest request, QBankDbContext db, string recordGid, string questionGid,
            IHttpClientFactory httpFactory) =>
        {
            var account = await Api.Auth(request, db, Api.Now());
            if (account is null) return Api.Unauthorized();
            if (!account.CanTeach()) return Api.Error(403,"FORBIDDEN","仅教师可以批改");
            var ownerRecord = await db.Records.AsNoTracking().FirstOrDefaultAsync(r=>r.Gid==recordGid);
            if (ownerRecord is null) return Api.Error(404,"NOT_FOUND","记录不存在");
            if (!await Access.CanAccessRecordAsync(db,account,ownerRecord)) return Api.Error(403,"FORBIDDEN","无权批改该学生记录");
            var body = await Api.ReadJson(request, 64 * 1024);
            if (body is null) return Api.Error(400, "BAD_JSON", "请求不是合法 JSON");
            var expectedRev = Api.Int(body.Value, "baseRev");
            var grader = AiGatewaySettings.CreateGrader(httpFactory.CreateClient("grading-ai"), request.HttpContext.RequestServices.GetRequiredService<IConfiguration>());
            var now = Api.Now();
            var (answer, error) = await GradingService.SuggestAiAsync(
                db, ownerRecord.AccountId, recordGid, questionGid, expectedRev, grader,
                account.Id, now, request.HttpContext.RequestAborted,
                body.Value.TryGetProperty("includeMaterial", out var include) && include.ValueKind == JsonValueKind.True);
            if (error == "REV_CONFLICT")
                return Api.Error(409, "REVISION_CONFLICT", "题目已更新，请刷新后重试");
            if (error == "AI_RUBRIC_REQUIRED")
                return Api.Error(400,"AI_RUBRIC_REQUIRED","请先配置完整评分细则，或直接人工评分");
            if (error == "AI_NOT_CONFIGURED")
                return Api.Error(503, "AI_NOT_CONFIGURED", "尚未配置 Server AI，请直接人工评分");
            if (error == "AI_UNAVAILABLE")
                return Api.Error(502, "AI_UNAVAILABLE", "AI 暂时不可用或返回无效建议，请直接人工评分");
            if (error is not null) return Api.Error(400, "AI_SUGGESTION_FAILED", error);
            return Results.Json(new { answer = RecordStore.ToDto(answer!) }, JsonSerializerOptions.Web);
        });

        app.MapPost("/v1/grading/records/{recordGid}/questions/{questionGid}/confirm", async (
            HttpRequest request, QBankDbContext db, string recordGid, string questionGid) =>
        {
            var account = await Api.Auth(request, db, Api.Now());
            if (account is null) return Api.Unauthorized();
            if (!account.CanTeach()) return Api.Error(403,"FORBIDDEN","仅教师可以批改");
            var ownerRecord = await db.Records.AsNoTracking().FirstOrDefaultAsync(r=>r.Gid==recordGid);
            if (ownerRecord is null) return Api.Error(404,"NOT_FOUND","记录不存在");
            if (!await Access.CanAccessRecordAsync(db,account,ownerRecord)) return Api.Error(403,"FORBIDDEN","无权批改该学生记录");
            var body = await Api.ReadJson(request, 1024 * 1024);
            if (body is null) return Api.Error(400, "BAD_JSON", "请求不是合法 JSON");
            var score = Api.Number(body.Value, "score", double.NaN);
            var expectedRev = Api.Int(body.Value, "baseRev");
            var comment = Api.Text(body.Value, "comment");
            var rubric = Api.JsonText(body.Value, "rubricScoresJson", "rubricScores");
            var now = Api.Now();
            var (answer, error) = await GradingService.ConfirmManualAsync(
                db, ownerRecord.AccountId, recordGid, questionGid, score, comment, rubric, expectedRev,
                account.Id, now, request.HttpContext.RequestAborted);
            if (error == "REV_CONFLICT")
            {
                // 返回当前修订供批改人对照草稿，自动重试会覆盖另一端刚确认的成绩。
                var latest = await db.RecordAnswers.AsNoTracking().FirstOrDefaultAsync(a =>
                    a.RecordGid == recordGid && a.QuestionGid == questionGid);
                return Results.Json(new
                {
                    error = new
                    {
                        code = "REVISION_CONFLICT",
                        message = "这道题的成绩已在其他页面更新，请核对后重试",
                        latest = latest is null ? null : RecordStore.ToDto(latest),
                    },
                }, JsonSerializerOptions.Web, statusCode: 409);
            }
            if (error is not null) return Api.Error(400, "GRADE_INVALID", error);
            return Results.Json(new { answer = RecordStore.ToDto(answer!) }, JsonSerializerOptions.Web);
        });

        app.MapAiGradingJobs();
        return app;
    }
}
