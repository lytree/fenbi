using System.IO.Compression;
using System.Text;
using System.Text.Json;
using Microsoft.EntityFrameworkCore;

namespace QBank.Server.Endpoints.Content;

public static class PaperEndpoints
{
    public static IEndpointRouteBuilder MapPaperEndpoints(this IEndpointRouteBuilder app)
    {
        app.MapGet("/v1/papers/{gid}", async (HttpRequest request, QBankDbContext db, string gid, bool? includeDisabled) =>
        {
            var account = await Api.Auth(request, db, Api.Now());
            if (account is null) return Api.Unauthorized();
            var paper = await ContentStore.LoadPaperAsync(db, account.Id, gid);
            if (paper is null) return Api.Error(404, "NOT_FOUND", "找不到这份试卷");
            var questions = await db.Questions.AsNoTracking()
                .Where(q => q.PaperGid == gid && (includeDisabled == true || q.Disabled == 0))
                .OrderBy(q => q.Position)
                .ToListAsync();
            return Results.Json(new
            {
                paper.Gid,
                paper.SetGid,
                paper.Name,
                paper.Description,
                paper.Mode,
                paper.DurationMin,
                paper.TotalScore,
                paper.Profile,
                paper.ConfigJson,
                paper.Disabled,
                paper.Rev,
                paper.UpdatedAt,
                questions = questions.Select(ContentStore.QuestionDto).ToList(),
            });
        });

        app.MapPut("/v1/papers/{gid}", async (HttpRequest request, QBankDbContext db, string gid) =>
        {
            var account = await Api.Auth(request, db, Api.Now());
            if (account is null) return Api.Unauthorized();
            var existing = await ContentStore.LoadPaperAsync(db, account.Id, gid);
            if (existing is null) return Api.Error(404, "NOT_FOUND", "找不到这份试卷");

            var root = await Api.ReadJson(request, Api.MaxJsonBytes);
            if (root is null) return Api.Error(400, "BAD_JSON", "请求不是合法 JSON");
            var baseRev = Api.Int(root.Value, "baseRev", -1);
            if (baseRev != existing.Rev)
            {
                return Api.Error(409, "REVISION_CONFLICT", $"baseRev={baseRev} 已被服务端 rev={existing.Rev} 取代", new
                {
                    gid,
                    serverRev = existing.Rev,
                    serverPayload = ContentStore.PaperDto(existing),
                    serverUpdatedAt = existing.UpdatedAt,
                });
            }
            if (!root.Value.TryGetProperty("payload", out var payload) || payload.ValueKind != JsonValueKind.Object)
            {
                return Api.Error(400, "BAD_REQUEST", "缺少 payload");
            }

            var next = ContentStore.NormalizePaper(payload, existing, gid);
            var now = Api.Now();
            await using var tx = await db.Database.BeginTransactionAsync();
            try
            {
                existing.Name = next.Name;
                existing.Description = next.Description;
                existing.Mode = next.Mode;
                existing.DurationMin = next.DurationMin;
                existing.TotalScore = next.TotalScore;
                existing.Profile = next.Profile;
                existing.ConfigJson = next.ConfigJson;
                existing.Disabled = next.Disabled ? 1 : 0;
                existing.Rev += 1;
                existing.UpdatedAt = now;

                if (payload.TryGetProperty("questions", out var questions) && questions.ValueKind == JsonValueKind.Array)
                {
                    await db.Questions.Where(q => q.PaperGid == gid).ExecuteDeleteAsync();
                    var index = 0;
                    foreach (var question in questions.EnumerateArray())
                    {
                        db.Questions.Add(ContentStore.NewQuestion(question, gid, index++, now));
                    }
                }
                Accounts.RecordChange(db, account.Id, "paper", gid, "upsert", existing.Rev, now);
                SyncPush.RecordRevision(db, account.Id, "paper", gid, existing.Rev, ContentStore.PaperDto(existing),
                    request.Headers["x-qbank-device"].ToString(), now);
                await db.SaveChangesAsync();
                await tx.CommitAsync();
            }
            catch
            {
                await tx.RollbackAsync();
                throw;
            }
            return Results.Json(new { gid, rev = existing.Rev, updatedAt = now });
        });

        // 只改卷级配置：不动题目，也不碰题库 / 组
        app.MapPut("/v1/papers/{gid}/config", async (HttpRequest request, QBankDbContext db, string gid) =>
        {
            var account = await Api.Auth(request, db, Api.Now());
            if (account is null) return Api.Unauthorized();
            var paper = await ContentStore.LoadPaperAsync(db, account.Id, gid);
            if (paper is null) return Api.Error(404, "NOT_FOUND", "找不到这份试卷");

            var root = await Api.ReadJson(request, Api.MaxJsonBytes);
            if (root is null) return Api.Error(400, "BAD_JSON", "请求不是合法 JSON");
            var baseRev = Api.Int(root.Value, "baseRev", -1);
            if (baseRev != paper.Rev)
            {
                return Api.Error(409, "REVISION_CONFLICT", $"baseRev={baseRev} 已被服务端 rev={paper.Rev} 取代", new
                {
                    gid,
                    serverRev = paper.Rev,
                    serverPayload = ContentStore.PaperDto(paper),
                    serverUpdatedAt = paper.UpdatedAt,
                });
            }
            if (!root.Value.TryGetProperty("payload", out var payload) || payload.ValueKind != JsonValueKind.Object)
            {
                return Api.Error(400, "BAD_REQUEST", "缺少 payload");
            }

            var now = Api.Now();
            if (payload.TryGetProperty("profile", out _)) paper.Profile = Api.Text(payload, "profile", paper.Profile);
            if (payload.TryGetProperty("configJson", out _) || payload.TryGetProperty("config", out _))
            {
                paper.ConfigJson = Api.JsonText(payload, "configJson", "config");
            }
            paper.Rev += 1;
            paper.UpdatedAt = now;
            Accounts.RecordChange(db, account.Id, "paper", gid, "upsert", paper.Rev, now);
            SyncPush.RecordRevision(db, account.Id, "paper", gid, paper.Rev, ContentStore.PaperDto(paper),
                request.Headers["x-qbank-device"].ToString(), now);
            await db.SaveChangesAsync();
            return Results.Json(new { gid, rev = paper.Rev, updatedAt = now, paper.Profile, paper.ConfigJson });
        });

        // 追加题目：题号接在卷尾，卷 rev 同时 +1，避免后续整卷覆盖写踩掉新题
        app.MapPost("/v1/papers/{gid}/questions", async (HttpRequest request, QBankDbContext db, string gid) =>
        {
            var account = await Api.Auth(request, db, Api.Now());
            if (account is null) return Api.Unauthorized();
            var paper = await ContentStore.LoadPaperAsync(db, account.Id, gid);
            if (paper is null) return Api.Error(404, "NOT_FOUND", "找不到这份试卷");

            var root = await Api.ReadJson(request, Api.MaxJsonBytes);
            if (root is null) return Api.Error(400, "BAD_JSON", "请求不是合法 JSON");
            var items = ContentStore.ExtractQuestions(root.Value);
            if (items.Count == 0) return Api.Error(400, "BAD_REQUEST", "没有要追加的题目");

            var now = Api.Now();
            var start = (await db.Questions.Where(q => q.PaperGid == gid)
                .MaxAsync(q => (int?)q.Position) ?? -1) + 1;
            var added = new List<object>();
            foreach (var item in items)
            {
                var question = ContentStore.NewQuestion(item, gid, start++, now);
                db.Questions.Add(question);
                SyncPush.RecordRevision(db, account.Id, "question", question.Gid, 1, ContentStore.QuestionDto(question),
                    request.Headers["x-qbank-device"].ToString(), now);
                added.Add(new { gid = question.Gid, position = question.Position });
            }
            paper.Rev += 1;
            paper.UpdatedAt = now;
            Accounts.RecordChange(db, account.Id, "paper", gid, "upsert", paper.Rev, now);
            SyncPush.RecordRevision(db, account.Id, "paper", gid, paper.Rev, ContentStore.PaperDto(paper),
                request.Headers["x-qbank-device"].ToString(), now);
            await db.SaveChangesAsync();
            return Results.Json(new { gid, rev = paper.Rev, updatedAt = now, questions = added }, statusCode: 201);
        });

        // 批量导出本卷讲解脚本：zip 内一份 <questionGid>.json + manifest.json
        app.MapGet("/v1/papers/{paperGid}/lessons/export", async (HttpRequest request, QBankDbContext db, string paperGid) =>
        {
            var account = await Api.Auth(request, db, Api.Now());
            if (account is null) return Api.Unauthorized();
            var paper = await ContentStore.LoadPaperAsync(db, account.Id, paperGid);
            if (paper is null) return Api.Error(404, "NOT_FOUND", "找不到这份试卷");
            var questionGids = await db.Questions.AsNoTracking()
                .Where(q => q.PaperGid == paperGid)
                .Select(q => q.Gid)
                .ToListAsync();
            var rows = await db.LessonScripts.AsNoTracking()
                .Where(s => s.AccountId == account.Id && questionGids.Contains(s.QuestionGid))
                .ToListAsync();

            using var memory = new MemoryStream();
            using (var zip = new ZipArchive(memory, ZipArchiveMode.Create, true))
            {
                foreach (var row in rows)
                {
                    var entry = zip.CreateEntry($"{row.QuestionGid}.json", CompressionLevel.Optimal);
                    await using var stream = entry.Open();
                    await using var writer = new StreamWriter(stream, Encoding.UTF8);
                    await writer.WriteAsync(row.ScriptJson);
                }
                var manifest = zip.CreateEntry("manifest.json", CompressionLevel.Optimal);
                await using var manifestStream = manifest.Open();
                await using var manifestWriter = new StreamWriter(manifestStream, Encoding.UTF8);
                await manifestWriter.WriteAsync(JsonSerializer.Serialize(new
                {
                    paperGid,
                    paper = paper.Name,
                    exportedAt = Api.Now(),
                    scripts = rows.Select(r => new
                    {
                        questionGid = r.QuestionGid,
                        rev = r.Rev,
                        r.ContentVersion,
                        r.UpdatedAt,
                    }),
                }, Api.PushJson));
            }
            return Results.File(memory.ToArray(), "application/zip", $"lessons-{paperGid}.zip");
        });

        return app;
    }
}
