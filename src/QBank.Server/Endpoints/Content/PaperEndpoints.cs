using System.IO.Compression;
using System.Text;
using System.Text.Json;
using Microsoft.EntityFrameworkCore;

namespace QBank.Server.Endpoints.Content;

public static class PaperEndpoints
{
    public static IEndpointRouteBuilder MapPaperEndpoints(this IEndpointRouteBuilder app)
    {
        app.MapPut("/v1/papers/{gid}/set", async (HttpRequest request, QBankDbContext db, string gid) =>
        {
            var account = await Api.Auth(request, db, Api.Now());
            if (account is null) return Api.Unauthorized();
            var root = await Api.ReadJson(request, Api.MaxJsonBytes);
            if (root is not { ValueKind: JsonValueKind.Object } body)
                return Api.Error(400, "BAD_JSON", "缺少分组信息");

            await using var tx = await db.Database.BeginTransactionAsync();
            var paper = await ContentStore.LoadPaperAsync(db, account.Id, gid);
            if (paper is null) return Api.Error(404, "NOT_FOUND", "找不到这份试卷");
            if (paper.Rev != Api.Int(body, "baseRev", -1))
                return Api.Error(409, "REVISION_CONFLICT", "试卷已更新，请刷新后再移动");
            var target = await ContentStore.LoadSetAsync(db, account.Id, Api.Text(body, "setGid"));
            if (target is null || target.Archived != 0)
                return Api.Error(404, "NOT_FOUND", "目标分组不存在或已归档");
            if (paper.SetGid == target.Gid) return Results.Json(new { gid, paper.SetGid, paper.Rev });

            var source = (await ContentStore.LoadSetAsync(db, account.Id, paper.SetGid))!;
            var now = Api.Now();
            var device = request.Headers["x-qbank-device"].ToString();
            paper.SetGid = target.Gid;
            paper.Rev++;
            paper.UpdatedAt = now;
            Accounts.RecordChange(db, account.Id, "paper", gid, "upsert", paper.Rev, now);
            foreach (var set in new[] { source, target })
            {
                set.Rev++;
                Accounts.RecordChange(db, account.Id, "set", set.Gid, "upsert", set.Rev, now);
            }
            await db.SaveChangesAsync();
            SyncPush.RecordRevision(db, account.Id, "paper", gid, paper.Rev, ContentStore.PaperDto(paper), device, now);
            foreach (var set in new[] { source, target })
            {
                var payload = await SyncPush.LoadChangePayloadAsync(db, account.Id, "set", set.Gid);
                SyncPush.RecordRevision(db, account.Id, "set", set.Gid, set.Rev, payload!, device, now);
            }
            Audit.Write(db, account.Id, device, "paper.move", "paper", gid, "applied", now);
            await db.SaveChangesAsync();
            await tx.CommitAsync();
            return Results.Json(new { gid, paper.SetGid, paper.Rev });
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

            PaperDto next;
            try
            {
                next = ContentStore.NormalizePaper(payload, existing, gid);
            }
            catch (ContractValidationException ex)
            {
                return Api.Error(400, "VALIDATION_FAILED", ex.Message, new { field = ex.Field });
            }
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
                existing.SourceKind = next.SourceKind;
                existing.ExamYear = next.ExamYear;
                existing.ExamRegion = next.ExamRegion;
                // 聚合版本由 DbContext 依据实际字段变化推进；客户端回传的 contentRev 仅作旧契约兼容。
                existing.Disabled = next.Disabled ? 1 : 0;
                existing.Rev += 1;
                existing.UpdatedAt = now;

                if (payload.TryGetProperty("questions", out var questions) && questions.ValueKind == JsonValueKind.Array)
                {
                    await ContentStore.ReplaceQuestionsAsync(db, gid, questions, now);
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
            if (payload.TryGetProperty("published", out var published) ||
                payload.TryGetProperty("allowDownload", out _))
            {
                if (!request.Path.StartsWithSegments("/v1/editor"))
                    return Api.Error(403, "EDITOR_REQUIRED", "请通过编辑器设置发布状态");
                if (published.ValueKind is not (JsonValueKind.True or JsonValueKind.False) ||
                    !payload.TryGetProperty("allowDownload", out var download) ||
                    download.ValueKind is not (JsonValueKind.True or JsonValueKind.False) ||
                    (!published.GetBoolean() && download.GetBoolean()))
                    return Api.Error(400, "VALIDATION_FAILED", "请同时指定发布和下载开关，草稿不能允许下载");
                if (published.GetBoolean()) {
                    var explicitPoems = await db.Questions.AsNoTracking().Where(q => q.PaperGid == gid && q.Disabled == 0 && q.ResponseJson != "").Select(q => new {q.Gid,q.Type,q.Stem,q.Material,q.ResponseJson}).ToListAsync();
                    var bad = explicitPoems.FirstOrDefault(q => PoemInlineProjection.HasExplicitProperty(q.ResponseJson) && !PoemInlineProjection.ValidIfPresent(q.ResponseJson, QuestionCompleteness.NormalizeType(q.Type), q.Stem, q.Material));
                    if (bad is not null) return Api.Error(400,"VALIDATION_FAILED","诗文空位与题面不匹配",new { questionGid=bad.Gid, field="responseJson" });
                }
                paper.Published = published.GetBoolean();
                paper.AllowDownload = download.GetBoolean();
            }
            if (payload.TryGetProperty("profile", out _)) paper.Profile = Api.Text(payload, "profile", paper.Profile);
            if (payload.TryGetProperty("configJson", out _) || payload.TryGetProperty("config", out _))
            {
                paper.ConfigJson = Api.JsonText(payload, "configJson", "config");
            }
            if (payload.TryGetProperty("sourceKind", out var kindNode))
            {
                var normalized = SessionContract.NormalizePaperKind(
                    kindNode.ValueKind == JsonValueKind.String ? kindNode.GetString() : null);
                if (normalized is null)
                {
                    return Api.Error(400, "VALIDATION_FAILED",
                        "sourceKind 必须是 real / mock / section / exercise / other",
                        new { field = "sourceKind" });
                }
                paper.SourceKind = normalized;
            }
            if (payload.TryGetProperty("examYear", out _)) paper.ExamYear = Api.Text(payload, "examYear").Trim();
            if (payload.TryGetProperty("examRegion", out _)) paper.ExamRegion = Api.Text(payload, "examRegion").Trim();
            paper.Rev += 1;
            paper.UpdatedAt = now;
            Accounts.RecordChange(db, account.Id, "paper", gid, "upsert", paper.Rev, now);
            SyncPush.RecordRevision(db, account.Id, "paper", gid, paper.Rev, ContentStore.PaperDto(paper),
                request.Headers["x-qbank-device"].ToString(), now);
            await db.SaveChangesAsync();
            return Results.Json(new
            {
                gid, rev = paper.Rev, updatedAt = now, paper.Profile, paper.ConfigJson,
                paper.SourceKind, paper.ExamYear, paper.ExamRegion, paper.ContentRev, paper.Published, paper.AllowDownload,
            });
        });

        // 批量改卷级元数据：来源卷种 / 年份 / 地区。逐卷 baseRev 校验，不碰题目与记录。
        app.MapPut("/v1/papers/metadata", async (HttpRequest request, QBankDbContext db) =>
        {
            var account = await Api.Auth(request, db, Api.Now());
            if (account is null) return Api.Unauthorized();
            var root = await Api.ReadJson(request, Api.MaxJsonBytes);
            if (root is null) return Api.Error(400, "BAD_JSON", "请求不是合法 JSON");
            if (!root.Value.TryGetProperty("items", out var items) || items.ValueKind != JsonValueKind.Array)
            {
                return Api.Error(400, "BAD_REQUEST", "缺少 items");
            }

            var now = Api.Now();
            var deviceId = request.Headers["x-qbank-device"].ToString();
            var applied = new List<object>();
            var conflicts = new List<object>();
            var papers = new List<(Paper Paper, string Gid)>();
            foreach (var item in items.EnumerateArray())
            {
                var gid = Api.Text(item, "gid");
                if (gid.Length == 0) return Api.Error(400, "BAD_REQUEST", "items[].gid 不能为空");
                var paper = await ContentStore.LoadPaperAsync(db, account.Id, gid);
                if (paper is null) return Api.Error(404, "NOT_FOUND", $"找不到试卷 {gid}");
                var baseRev = Api.Int(item, "baseRev", -1);
                if (baseRev != paper.Rev)
                {
                    conflicts.Add(new
                    {
                        gid,
                        serverRev = paper.Rev,
                        serverPayload = ContentStore.PaperDto(paper),
                    });
                    continue;
                }
                if (item.TryGetProperty("sourceKind", out var kindNode))
                {
                    var normalized = SessionContract.NormalizePaperKind(
                        kindNode.ValueKind == JsonValueKind.String ? kindNode.GetString() : null);
                    if (normalized is null)
                    {
                        return Api.Error(400, "VALIDATION_FAILED",
                            "sourceKind 必须是 real / mock / section / exercise / other",
                            new { field = "sourceKind", gid });
                    }
                    paper.SourceKind = normalized;
                }
                if (item.TryGetProperty("examYear", out _)) paper.ExamYear = Api.Text(item, "examYear").Trim();
                if (item.TryGetProperty("examRegion", out _)) paper.ExamRegion = Api.Text(item, "examRegion").Trim();
                paper.Rev += 1;
                paper.UpdatedAt = now;
                papers.Add((paper, gid));
            }
            if (conflicts.Count > 0) return Api.Error(409, "REVISION_CONFLICT", "部分试卷已被更新", new { conflicts });

            await using var tx = await db.Database.BeginTransactionAsync();
            try
            {
                foreach (var (paper, gid) in papers)
                {
                    Accounts.RecordChange(db, account.Id, "paper", gid, "upsert", paper.Rev, now);
                    SyncPush.RecordRevision(db, account.Id, "paper", gid, paper.Rev,
                        ContentStore.PaperDto(paper), deviceId, now);
                    applied.Add(new
                    {
                        gid,
                        rev = paper.Rev,
                        paper.SourceKind,
                        paper.ExamYear,
                        paper.ExamRegion,
                    });
                }
                await db.SaveChangesAsync();
                await tx.CommitAsync();
            }
            catch
            {
                await tx.RollbackAsync();
                throw;
            }
            return Results.Json(new { papers = applied });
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
