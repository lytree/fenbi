using System.Text.Json;
using Microsoft.EntityFrameworkCore;
using QBank.Server.Domain;

namespace QBank.Server.Endpoints.Content;

public static class QuestionEndpoints
{
    public static IEndpointRouteBuilder MapQuestionEndpoints(this IEndpointRouteBuilder app)
    {
        // 单题整份覆盖写（带 baseRev），不改所属卷与题号；题号可显式传 position
        app.MapPut("/v1/questions/{gid}", async (HttpRequest request, QBankDbContext db, string gid) =>
        {
            var account = await Api.Auth(request, db, Api.Now());
            if (account is null) return Api.Unauthorized();
            var question = await ContentStore.LoadQuestionAsync(db, account.Id, gid);
            if (question is null) return Api.Error(404, "NOT_FOUND", "找不到这道题");

            var root = await Api.ReadJson(request, Api.MaxJsonBytes);
            if (root is null) return Api.Error(400, "BAD_JSON", "请求不是合法 JSON");
            var baseRev = Api.Int(root.Value, "baseRev", -1);
            if (baseRev != question.Rev)
            {
                return Api.Error(409, "REVISION_CONFLICT", $"baseRev={baseRev} 已被服务端 rev={question.Rev} 取代", new
                {
                    gid,
                    serverRev = question.Rev,
                    serverPayload = ContentStore.QuestionDto(question),
                    serverUpdatedAt = question.UpdatedAt,
                });
            }
            if (!root.Value.TryGetProperty("payload", out var payload) || payload.ValueKind != JsonValueKind.Object)
            {
                return Api.Error(400, "BAD_REQUEST", "缺少 payload");
            }

            var now = Api.Now();
            ContentStore.FillQuestion(question, payload, now);
            var completeness = QuestionCompleteness.Evaluate(question);
            if (!completeness.StructurallyValid)
            {
                return Api.Error(400, "QUESTION_INVALID", "题目结构或答案不合法，请按字段提示修正", new
                {
                    issues = completeness.Issues.Where(i => i.Severity == "error"),
                });
            }
            if (payload.TryGetProperty("position", out var position) && position.TryGetInt32(out var pos))
            {
                question.Position = pos;
            }
            question.Rev += 1;
            question.UpdatedAt = now;
            Accounts.RecordChange(db, account.Id, "question", gid, "upsert", question.Rev, now);
            SyncPush.RecordRevision(db, account.Id, "question", gid, question.Rev, ContentStore.QuestionDto(question),
                request.Headers["x-qbank-device"].ToString(), now);
            await db.SaveChangesAsync();
            return Results.Json(new { gid, rev = question.Rev, updatedAt = now });
        });

        // 语义删除 = 禁用；重复调用幂等
        app.MapDelete("/v1/questions/{gid}", async (HttpRequest request, QBankDbContext db, string gid) =>
        {
            var account = await Api.Auth(request, db, Api.Now());
            if (account is null) return Api.Unauthorized();
            var question = await ContentStore.LoadQuestionAsync(db, account.Id, gid);
            if (question is null) return Api.Error(404, "NOT_FOUND", "找不到这道题");
            if (question.Disabled == 0)
            {
                var now = Api.Now();
                question.Disabled = 1;
                question.Rev += 1;
                question.UpdatedAt = now;
                Accounts.RecordChange(db, account.Id, "question", gid, "disable", question.Rev, now);
                SyncPush.RecordRevision(db, account.Id, "question", gid, question.Rev, ContentStore.QuestionDto(question),
                    request.Headers["x-qbank-device"].ToString(), now);
                await db.SaveChangesAsync();
            }
            return Results.Json(new { gid, disabled = true, rev = question.Rev, updatedAt = question.UpdatedAt });
        });

        app.MapPost("/v1/questions/{gid}/enable", async (HttpRequest request, QBankDbContext db, string gid) =>
        {
            var account = await Api.Auth(request, db, Api.Now());
            if (account is null) return Api.Unauthorized();
            var question = await ContentStore.LoadQuestionAsync(db, account.Id, gid);
            if (question is null) return Api.Error(404, "NOT_FOUND", "找不到这道题");
            if (question.Disabled != 0)
            {
                var now = Api.Now();
                question.Disabled = 0;
                question.Rev += 1;
                question.UpdatedAt = now;
                Accounts.RecordChange(db, account.Id, "question", gid, "upsert", question.Rev, now);
                SyncPush.RecordRevision(db, account.Id, "question", gid, question.Rev, ContentStore.QuestionDto(question),
                    request.Headers["x-qbank-device"].ToString(), now);
                await db.SaveChangesAsync();
            }
            return Results.Json(new { gid, disabled = false, rev = question.Rev, updatedAt = question.UpdatedAt });
        });

        // 只改作答题型 / 评分规格，不动题面与答案
        app.MapPut("/v1/questions/{gid}/spec", async (HttpRequest request, QBankDbContext db, string gid) =>
        {
            var account = await Api.Auth(request, db, Api.Now());
            if (account is null) return Api.Unauthorized();
            var question = await ContentStore.LoadQuestionAsync(db, account.Id, gid);
            if (question is null) return Api.Error(404, "NOT_FOUND", "找不到这道题");

            var root = await Api.ReadJson(request, Api.MaxJsonBytes);
            if (root is null) return Api.Error(400, "BAD_JSON", "请求不是合法 JSON");
            var baseRev = Api.Int(root.Value, "baseRev", -1);
            if (baseRev != question.Rev)
            {
                return Api.Error(409, "REVISION_CONFLICT", $"baseRev={baseRev} 已被服务端 rev={question.Rev} 取代", new
                {
                    gid,
                    serverRev = question.Rev,
                    serverPayload = new { question.ResponseJson, question.GradingJson },
                    serverUpdatedAt = question.UpdatedAt,
                });
            }
            if (!root.Value.TryGetProperty("payload", out var payload) || payload.ValueKind != JsonValueKind.Object)
            {
                return Api.Error(400, "BAD_REQUEST", "缺少 payload");
            }

            var now = Api.Now();
            question.ResponseJson = Api.JsonText(payload, "responseJson", "responseSpec");
            question.GradingJson = Api.JsonText(payload, "gradingJson", "gradingSpec");
            var specReport = QuestionCompleteness.Evaluate(question);
            if (!specReport.StructurallyValid)
                return Api.Error(400, "QUESTION_INVALID", "作答或评分规格不合法", new
                {
                    issues = specReport.Issues.Where(i => i.Field is "responseJson" or "gradingJson"),
                });
            question.Rev += 1;
            question.UpdatedAt = now;
            var revisionPayload = new { question.ResponseJson, question.GradingJson };
            Accounts.RecordChange(db, account.Id, "question", gid, "upsert", question.Rev, now);
            SyncPush.RecordRevision(db, account.Id, "question", gid, question.Rev, revisionPayload,
                request.Headers["x-qbank-device"].ToString(), now);
            await db.SaveChangesAsync();
            return Results.Json(new { gid, rev = question.Rev, updatedAt = now });
        });

        return app;
    }
}
