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
            var previousScore = question.Score;
            var previousType = question.Type;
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
            await QuestionBatchPolicy.MarkManualAsync(db, account.Id, question, previousScore, previousType, now);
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

        // 完整度工作台批量设置分值/题型：逐题 baseRev，全部校验通过后一次 SaveChanges。
        async Task<IResult> RunQuestionBatch(HttpRequest request, QBankDbContext db, string paperGid, bool preview)
        {
            var account = await Api.Auth(request, db, Api.Now());
            if (account is null) return Api.Unauthorized();
            var paper = await ContentStore.LoadPaperAsync(db, account.Id, paperGid);
            if (paper is null) return Api.Error(404, "NOT_FOUND", "找不到这份试卷");
            var root = await Api.ReadJson(request, Api.MaxJsonBytes);
            if (root is null) return Api.Error(400, "BAD_JSON", "请求不是合法 JSON");

            var action = Api.Text(root.Value, "action");
            if (action is not ("set_score" or "set_type"))
                return Api.Error(400, "BATCH_ACTION_INVALID", "仅支持统一设置分值或题型");
            var score = Api.Number(root.Value, "score", double.NaN);
            var type = QuestionCompleteness.NormalizeType(Api.Text(root.Value, "type"));
            var allowedTypes = new HashSet<string>(
                ["single", "multi", "uncertain", "judge", "fill", "numeric", "subjective", "match", "order"],
                StringComparer.Ordinal);
            if (action == "set_score" && (!double.IsFinite(score) || score < 0 || score > 10000))
                return Api.Error(400, "INVALID_SCORE", "分值必须在 0–10000 之间");
            if (action == "set_type" && !allowedTypes.Contains(type))
                return Api.Error(400, "UNSUPPORTED_TYPE", "请选择受支持的题型");

            if (!root.Value.TryGetProperty("questions", out var list) || list.ValueKind != JsonValueKind.Array)
                return Api.Error(400, "BAD_REQUEST", "缺少 questions 列表");
            var requested = new List<(string Gid, int BaseRev)>();
            var seen = new HashSet<string>(StringComparer.Ordinal);
            foreach (var item in list.EnumerateArray())
            {
                var gid = Api.Text(item, "gid");
                if (gid.Length == 0 || !seen.Add(gid))
                    return Api.Error(400, "BAD_REQUEST", "题目 gid 为空或重复");
                requested.Add((gid, Api.Int(item, "baseRev", -1)));
            }
            if (requested.Count == 0 || requested.Count > 500)
                return Api.Error(400, "BATCH_LIMIT", "每批最多 500 题，且至少选择一题");

            var gids = requested.Select(x => x.Gid).ToList();
            var questions = await db.Questions
                .Where(q => q.PaperGid == paperGid && gids.Contains(q.Gid))
                .ToDictionaryAsync(q => q.Gid);
            var missing = requested.Where(x => !questions.ContainsKey(x.Gid)).Select(x => x.Gid).ToList();
            if (missing.Count > 0)
                return Api.Error(404, "NOT_FOUND", "部分题目不属于这份试卷或已不存在", new { gids = missing });

            var conflicts = requested.Where(x => questions[x.Gid].Rev != x.BaseRev)
                .Select(x => new { gid = x.Gid, baseRev = x.BaseRev, serverRev = questions[x.Gid].Rev })
                .ToList();
            if (conflicts.Count > 0)
                return Api.Error(409, "REVISION_CONFLICT", "部分题目已更新，整批未修改；请刷新后重试", new { conflicts });

            var overrides = await db.QuestionBatchOverrides.AsNoTracking()
                .Where(x => x.AccountId == account.Id && x.PaperGid == paperGid && gids.Contains(x.QuestionGid))
                .ToDictionaryAsync(x => x.QuestionGid);
            // Only an explicitly true flag overrides protection for this one request.
            var force = root.Value.TryGetProperty("overrideManual", out var forceValue) && forceValue.ValueKind == JsonValueKind.True;
            var skipped = requested.Where(x => !force && overrides.TryGetValue(x.Gid, out var o)
                && (action == "set_score" ? o.ScoreManual != 0 : o.TypeManual != 0))
                .Select(x => x.Gid).ToList();
            var affected = requested.Where(x => !skipped.Contains(x.Gid))
                .Select(x => questions[x.Gid])
                .Where(q => action == "set_score" ? q.Score != score : q.Type != type).ToList();
            var totalScore = await db.Questions.Where(q => q.PaperGid == paperGid).SumAsync(q => q.Score);
            var history = new List<BatchItem>();
            foreach (var question in affected)
            {
                history.Add(new(question.Gid, question.Rev + 1, question.Score, question.Type));
                if (action == "set_score")
                {
                    totalScore += score - question.Score;
                    question.Score = score;
                }
                else question.Type = type;
                var report = QuestionCompleteness.Evaluate(question);
                if (!report.StructurallyValid)
                    return Api.Error(400, "QUESTION_INVALID", $"第 {question.Position + 1} 题不满足保存条件，整批未修改",
                        new { gid = question.Gid, position = question.Position, issues = report.Issues.Where(i => i.Severity == "error") });
            }
            if (preview)
                return Results.Json(new { paperGid, batchId = (string?)null,
                    updated = affected.Select(q => new { gid = q.Gid, rev = q.Rev, updatedAt = q.UpdatedAt }),
                    skipped, totalScore = Math.Max(0, totalScore) }, JsonSerializerOptions.Web);
            if (affected.Count == 0)
                return Results.Json(new { paperGid, batchId = (string?)null, updated = Array.Empty<object>(), skipped, totalScore }, JsonSerializerOptions.Web);

            var now = Api.Now();
            var batchId = Guid.NewGuid().ToString("N");
            db.QuestionBatchHistory.Add(new QuestionBatchHistoryRow
            {
                AccountId = account.Id, PaperGid = paperGid, BatchId = batchId, Action = action,
                ValueText = action == "set_score" ? score.ToString(System.Globalization.CultureInfo.InvariantCulture) : type,
                PayloadJson = JsonSerializer.Serialize(history, JsonSerializerOptions.Web), CreatedAt = now,
            });
            var device = request.Headers["x-qbank-device"].ToString();
            RecordBatchPaper(db, account.Id, paper, totalScore, device, now);
            var updated = new List<object>();
            foreach (var question in affected)
                updated.Add(RecordBatchQuestion(db, account.Id, question, device, now));
            try { await db.SaveChangesAsync(); }
            catch (DbUpdateConcurrencyException)
            {
                return Api.Error(409, "REVISION_CONFLICT", "部分题目已更新，整批未修改；请刷新后重试");
            }
            return Results.Json(new { paperGid, batchId, updated, skipped, totalScore = paper.TotalScore }, JsonSerializerOptions.Web);
        }
        app.MapPut("/v1/papers/{paperGid}/questions/batch", (HttpRequest request,QBankDbContext db,string paperGid) =>
            RunQuestionBatch(request,db,paperGid,false));
        app.MapPost("/v1/papers/{paperGid}/questions/batch/preview", (HttpRequest request,QBankDbContext db,string paperGid) =>
            RunQuestionBatch(request,db,paperGid,true));

        app.MapGet("/v1/papers/{paperGid}/questions/batch/history", async (
            HttpRequest request, QBankDbContext db, string paperGid) =>
        {
            var account = await Api.Auth(request, db, Api.Now());
            if (account is null) return Api.Unauthorized();
            if (await ContentStore.LoadPaperAsync(db, account.Id, paperGid) is null)
                return Api.Error(404, "NOT_FOUND", "找不到这份试卷");
            var rows = await db.QuestionBatchHistory.AsNoTracking()
                .Where(x => x.AccountId == account.Id && x.PaperGid == paperGid)
                .OrderByDescending(x => x.Id).Take(20).ToListAsync();
            return Results.Json(new { batches = rows.Select(x => new
            {
                x.BatchId, x.Action, x.ValueText, x.CreatedAt, x.UndoneAt
            }) }, JsonSerializerOptions.Web);
        });

        app.MapPost("/v1/papers/{paperGid}/questions/batch/{batchId}/undo", async (
            HttpRequest request, QBankDbContext db, string paperGid, string batchId) =>
        {
            var account = await Api.Auth(request, db, Api.Now());
            if (account is null) return Api.Unauthorized();
            var paper = await ContentStore.LoadPaperAsync(db, account.Id, paperGid);
            if (paper is null) return Api.Error(404, "NOT_FOUND", "找不到这份试卷");
            var batch = await db.QuestionBatchHistory.SingleOrDefaultAsync(x => x.AccountId == account.Id &&
                x.PaperGid == paperGid && x.BatchId == batchId);
            if (batch is null) return Api.Error(404, "NOT_FOUND", "找不到这批校对记录");
            if (batch.UndoneAt != 0) return Api.Error(409, "BATCH_ALREADY_UNDONE", "该批次已撤销，请刷新");
            List<BatchItem>? items;
            try { items = JsonSerializer.Deserialize<List<BatchItem>>(batch.PayloadJson, JsonSerializerOptions.Web); }
            catch (JsonException) { items = null; }
            if (items is null || items.Count is < 1 or > 500 || items.Select(i => i.Gid).Distinct().Count() != items.Count ||
                batch.Action is not ("set_score" or "set_type"))
                return Api.Error(409, "BATCH_HISTORY_INVALID", "历史记录不完整，无法安全撤销");
            var gids = items.Select(i => i.Gid).ToList();
            var questions = await db.Questions.Where(q => q.PaperGid == paperGid && gids.Contains(q.Gid))
                .ToDictionaryAsync(q => q.Gid);
            var totalScore = await db.Questions.Where(q => q.PaperGid == paperGid).SumAsync(q => q.Score);
            var restored = new List<Question>();
            var skipped = new List<string>();
            foreach (var item in items)
            {
                if (!questions.TryGetValue(item.Gid, out var question) || question.Rev != item.AppliedRev)
                { skipped.Add(item.Gid); continue; }
                // Validate the reverted question as a whole; never discard later edits.
                var currentScore = question.Score;
                var currentType = question.Type;
                if (batch.Action == "set_score") question.Score = item.BeforeScore;
                else question.Type = item.BeforeType;
                if (!QuestionCompleteness.Evaluate(question).StructurallyValid)
                {
                    question.Score = currentScore; question.Type = currentType;
                    skipped.Add(item.Gid); continue;
                }
                totalScore += question.Score - currentScore;
                restored.Add(question);
            }
            var now = Api.Now();
            var device = request.Headers["x-qbank-device"].ToString();
            var updated = new List<object>();
            if (restored.Count != 0)
            {
                RecordBatchPaper(db, account.Id, paper, totalScore, device, now);
                foreach (var question in restored)
                    updated.Add(RecordBatchQuestion(db, account.Id, question, device, now));
            }
            batch.UndoneAt = now;
            try { await db.SaveChangesAsync(); }
            catch (DbUpdateConcurrencyException)
            { return Api.Error(409, "REVISION_CONFLICT", "题目或批次已更新，撤销未保存；请刷新后重试"); }
            return Results.Json(new { paperGid, batchId, updated, skipped, totalScore = paper.TotalScore }, JsonSerializerOptions.Web);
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
    private sealed record BatchItem(string Gid, int AppliedRev, double BeforeScore, string BeforeType);

    private static void RecordBatchPaper(QBankDbContext db, string accountId, Paper paper,
        double totalScore, string device, long now)
    {
        paper.TotalScore = Math.Max(0, totalScore);
        paper.Rev += 1;
        paper.UpdatedAt = now;
        Accounts.RecordChange(db, accountId, "paper", paper.Gid, "upsert", paper.Rev, now);
        SyncPush.RecordRevision(db, accountId, "paper", paper.Gid, paper.Rev,
            new { totalScore = paper.TotalScore }, device, now);
    }

    private static object RecordBatchQuestion(QBankDbContext db, string accountId, Question question, string device, long now)
    {
        question.Rev += 1;
        question.UpdatedAt = now;
        Accounts.RecordChange(db, accountId, "question", question.Gid, "upsert", question.Rev, now);
        SyncPush.RecordRevision(db, accountId, "question", question.Gid, question.Rev,
            ContentStore.QuestionDto(question), device, now);
        return new { gid = question.Gid, rev = question.Rev, updatedAt = now };
    }
}
