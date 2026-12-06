using System.Text;
using System.Text.Json;
using Microsoft.EntityFrameworkCore;

namespace QBank.Server.Endpoints.Content;

public static class LessonEndpoints
{
    public static IEndpointRouteBuilder MapLessonEndpoints(this IEndpointRouteBuilder app)
    {
        app.MapGet("/v1/lessons/{questionGid}", async (HttpRequest request, QBankDbContext db, string questionGid) =>
        {
            var account = await Api.Auth(request, db, Api.Now());
            if (account is null) return Api.Unauthorized();
            var question = await ContentStore.LoadQuestionAsync(db, account.Id, questionGid);
            if (question is null) return Api.Error(404, "NOT_FOUND", "找不到这道题");
            var row = await db.LessonScripts.AsNoTracking()
                .FirstOrDefaultAsync(s => s.QuestionGid == questionGid && s.AccountId == account.Id);
            var saved = row is null ? null : Api.ParseJson(row.ScriptJson, null);
            var invalid = row is null ? new List<string>() : LessonScripts.InvalidOptionRefs(row.ScriptJson, question);
            return Results.Json(new
            {
                saved,
                script = saved,
                currentContentVersion = LessonScripts.QuestionFingerprint(question),
                invalidOptionRefs = invalid,
                rev = row?.Rev ?? 0,
                updatedAt = row?.UpdatedAt ?? 0,
            });
        });

        app.MapPut("/v1/lessons/{questionGid}", async (HttpRequest request, QBankDbContext db, string questionGid) =>
        {
            var account = await Api.Auth(request, db, Api.Now());
            if (account is null) return Api.Unauthorized();
            var question = await ContentStore.LoadQuestionAsync(db, account.Id, questionGid);
            if (question is null) return Api.Error(404, "NOT_FOUND", "找不到这道题");

            var root = await Api.ReadJson(request, Api.MaxJsonBytes);
            if (root is null) return Api.Error(400, "BAD_JSON", "请求不是合法 JSON");
            var script = root.Value.TryGetProperty("script", out var wrapped) && wrapped.ValueKind == JsonValueKind.Object
                ? wrapped
                : root.Value;
            if (script.ValueKind != JsonValueKind.Object) return Api.Error(400, "VALIDATION_FAILED", "讲解脚本必须是 JSON 对象");

            var scriptJson = script.GetRawText();
            if (Encoding.UTF8.GetByteCount(scriptJson) > 100 * 1024)
            {
                return Api.Error(413, "PAYLOAD_TOO_LARGE", "讲解脚本不能超过 100KB");
            }
            var issues = LessonScripts.ValidateLessonScript(script, question, out var contentVersion);
            if (issues.Count > 0)
            {
                return Api.Error(400, "VALIDATION_FAILED", "讲解脚本不合法", new { issues });
            }
            var fingerprint = LessonScripts.QuestionFingerprint(question);
            if (contentVersion != fingerprint)
            {
                return Api.Error(409, "FINGERPRINT_MISMATCH", "contentVersion 与当前题目不一致", new
                {
                    expected = fingerprint,
                    actual = contentVersion,
                });
            }

            var now = Api.Now();
            var row = await db.LessonScripts.FirstOrDefaultAsync(s => s.QuestionGid == questionGid && s.AccountId == account.Id);
            if (row is null)
            {
                row = new LessonScriptRow { QuestionGid = questionGid, AccountId = account.Id, Rev = 0 };
                db.LessonScripts.Add(row);
            }
            row.ScriptJson = scriptJson;
            row.ContentVersion = contentVersion;
            row.Rev += 1;
            row.UpdatedAt = now;
            Accounts.RecordChange(db, account.Id, "lesson_script", questionGid, "upsert", row.Rev, now);
            SyncPush.RecordRevision(db, account.Id, "lesson_script", questionGid, row.Rev, Api.ParseJson(scriptJson, null),
                request.Headers["x-qbank-device"].ToString(), now);
            Audit.Write(db, account.Id, request.Headers["x-qbank-device"].ToString(), "lesson.save",
                "lesson_script", questionGid, "applied", now);
            await db.SaveChangesAsync();
            return Results.Json(new { ok = true, gid = questionGid, rev = row.Rev, updatedAt = now, currentContentVersion = fingerprint });
        });

        return app;
    }
}
