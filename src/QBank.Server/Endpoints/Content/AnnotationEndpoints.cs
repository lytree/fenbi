using System.Text.Json;
using System.Text.Json.Nodes;
using Microsoft.EntityFrameworkCore;

namespace QBank.Server.Endpoints.Content;

/// <summary>
/// Server 管理/讲解工作台的账号私有批注。
///
/// 只注册 /v1/editor 前缀：现有 MapRoleAliases 会跳过已经带角色前缀的端点，
/// 因此不会再生成 /v1/client 或裸 /v1 的学习端别名。批注也不进入同步变更流。
/// </summary>
public static class AnnotationEndpoints
{
    private const long MaxRequestBytes = 1024 * 1024;
    private const int MaxStrokes = 400;
    private const int MaxPointsPerStroke = 4000;
    private const int MaxTotalPoints = 30000;
    private const int MaxTextNotes = 100;
    private const int MaxTextCharsPerNote = 2000;
    private const int MaxTotalTextChars = 20000;

    public static IEndpointRouteBuilder MapAnnotationEndpoints(this IEndpointRouteBuilder app)
    {
        var prefix = RouteRoles.EditorPrefix;
        app.MapGet(prefix + "/annotations", GetAsync);
        app.MapPut(prefix + "/annotations", PutAsync);
        app.MapDelete(prefix + "/annotations", DeleteAsync);
        app.MapGet(prefix + "/annotation-context", ContextAsync);
        return app;
    }

    private static async Task<IResult> GetAsync(HttpRequest request, QBankDbContext db)
    {
        var account = await Api.Auth(request, db, Api.Now());
        if (account is null) return Api.Unauthorized();

        var (scope, error) = ReadScope(request.Query, null);
        if (error is not null) return error;
        var (normalized, accessError) = await ValidateAccessAsync(db, account.Id, scope!);
        if (accessError is not null) return accessError;
        scope = normalized!;

        var row = await FindAsync(db, account.Id, scope);
        return Results.Json(new
        {
            annotation = row is null ? null : ToDto(row),
            rev = row?.Rev ?? 0,
            updatedAt = row?.UpdatedAt ?? 0,
        });
    }

    private static async Task<IResult> PutAsync(HttpRequest request, QBankDbContext db)
    {
        var account = await Api.Auth(request, db, Api.Now());
        if (account is null) return Api.Unauthorized();

        var (root, tooLarge, badJson) = await ReadJsonLimitedAsync(request);
        if (tooLarge) return Api.Error(413, "PAYLOAD_TOO_LARGE", "批注请求不能超过 1MB");
        if (badJson || root is null) return Api.Error(400, "BAD_JSON", "请求不是合法 JSON");
        if (root.Value.ValueKind != JsonValueKind.Object)
        {
            return Api.Error(400, "VALIDATION_FAILED", "批注必须是 JSON 对象");
        }

        var (scope, scopeError) = ReadScope(null, root.Value);
        if (scopeError is not null) return scopeError;
        var (normalized, accessError) = await ValidateAccessAsync(db, account.Id, scope!);
        if (accessError is not null) return accessError;
        scope = normalized!;

        var expectedRev = ReadRevision(root.Value, "baseRev", "rev", 0);
        if (expectedRev < 0)
        {
            return Api.Error(400, "VALIDATION_FAILED", "baseRev 必须是非负整数");
        }

        var payloadJson = ExtractPayload(root.Value);
        if (payloadJson is null)
        {
            return Api.Error(400, "VALIDATION_FAILED", "批注 payload 必须是 JSON 对象");
        }
        using (var payloadDoc = JsonDocument.Parse(payloadJson))
        {
            var issues = ValidatePayload(payloadDoc.RootElement);
            if (issues.Count > 0)
            {
                return Api.Error(400, "VALIDATION_FAILED", "批注数据不合法", new { issues });
            }
        }

        var overwriteConflict = root.Value.TryGetProperty("conflictResolution", out var resolution) &&
            resolution.ValueKind == JsonValueKind.String &&
            string.Equals(resolution.GetString(), "overwrite", StringComparison.Ordinal);
        var now = Api.Now();
        var row = await FindAsync(db, account.Id, scope!);
        if (row is not null && row.Rev != expectedRev)
        {
            // 弱网重试：同一请求已经成功写入时，按幂等成功返回，避免无意义冲突。
            if (row.Rev == expectedRev + 1 && string.Equals(row.PayloadJson, payloadJson, StringComparison.Ordinal))
            {
                return Results.Json(new
                {
                    ok = true,
                    idempotent = true,
                    annotation = ToDto(row),
                    gid = row.Id,
                    rev = row.Rev,
                    updatedAt = row.UpdatedAt,
                });
            }
            // 只有用户在冲突面板明确选择“保留本地并覆盖”时才允许基于最新 rev 覆盖。
            // 普通自动保存 / 重试永远不能带这个标记，因此不会静默覆盖其他标签页。
            if (!overwriteConflict) return Conflict(row);
            // 用户已明确选择覆盖：以刚读到的最新 rev 作为原子更新条件。
            expectedRev = row.Rev;
        }
        if (row is null && expectedRev != 0)
        {
            return Api.Error(409, "REV_CONFLICT", "批注已在其他标签页更新", new
            {
                currentRev = 0,
                expectedRev,
                server = (object?)null,
                annotation = (object?)null,
            });
        }

        var created = row is null;
        var rowId = row?.Id ?? Guid.NewGuid().ToString("N");
        if (created)
        {
            row = new LessonAnnotationRow
            {
                Id = rowId,
                AccountId = account.Id,
                CreatedAt = now,
                Rev = 0,
            };
            ApplyScope(row, scope);
            row.PayloadJson = payloadJson;
            row.Rev = 1;
            row.UpdatedAt = now;
            db.LessonAnnotations.Add(row);
        }
        else
        {
            // 不能只依赖先查后改：两个请求可能同时通过 rev 检查。
            // 条件 UPDATE 让数据库原子裁决，影响行数 0 时重新读取最新版本并返回 409。
            var affected = await db.LessonAnnotations
                .Where(a => a.Id == rowId && a.AccountId == account.Id && a.Rev == expectedRev)
                .ExecuteUpdateAsync(setters => setters
                    .SetProperty(a => a.PaperGid, scope.PaperGid)
                    .SetProperty(a => a.RecordGid, scope.RecordGid)
                    .SetProperty(a => a.QuestionGid, scope.QuestionGid)
                    .SetProperty(a => a.PageKey, scope.PageKey)
                    .SetProperty(a => a.LessonStep, scope.LessonStep)
                    .SetProperty(a => a.ContentFingerprint, scope.ContentFingerprint)
                    .SetProperty(a => a.PayloadJson, payloadJson)
                    .SetProperty(a => a.Rev, expectedRev + 1)
                    .SetProperty(a => a.UpdatedAt, now));
            if (affected != 1)
            {
                db.ChangeTracker.Clear();
                var latest = await FindAsync(db, account.Id, scope);
                if (latest is not null && latest.Rev == expectedRev + 1 &&
                    string.Equals(latest.PayloadJson, payloadJson, StringComparison.Ordinal))
                {
                    return Results.Json(new
                    {
                        ok = true,
                        idempotent = true,
                        annotation = ToDto(latest),
                        gid = latest.Id,
                        rev = latest.Rev,
                        updatedAt = latest.UpdatedAt,
                    });
                }
                if (latest is not null) return Conflict(latest);
                return Api.Error(409, "REV_CONFLICT", "批注已被删除，请重新读取后保存");
            }
            row!.Rev = expectedRev + 1;
            row.PayloadJson = payloadJson;
            row.UpdatedAt = now;
        }

        try
        {
            if (created) await db.SaveChangesAsync();
        }
        catch (DbUpdateException)
        {
            // 两个标签页同时创建同一作用域时，唯一索引只允许一行；不要把数据库异常带给前端。
            db.ChangeTracker.Clear();
            var latest = await FindAsync(db, account.Id, scope);
            if (latest is not null)
            {
                if (latest.Rev == expectedRev + 1 &&
                    string.Equals(latest.PayloadJson, payloadJson, StringComparison.Ordinal))
                {
                    return Results.Json(new
                    {
                        ok = true,
                        idempotent = true,
                        annotation = ToDto(latest),
                        gid = latest.Id,
                        rev = latest.Rev,
                        updatedAt = latest.UpdatedAt,
                    });
                }
                return Conflict(latest);
            }
            throw;
        }

        return Results.Json(new
        {
            ok = true,
            created,
            annotation = ToDto(row),
            gid = row.Id,
            rev = row.Rev,
            updatedAt = row.UpdatedAt,
        });
    }

    private static async Task<IResult> DeleteAsync(HttpRequest request, QBankDbContext db)
    {
        var account = await Api.Auth(request, db, Api.Now());
        if (account is null) return Api.Unauthorized();

        JsonElement? body = null;
        if (request.ContentLength is > 0 || request.ContentType?.Contains("json", StringComparison.OrdinalIgnoreCase) == true)
        {
            var (root, tooLarge, badJson) = await ReadJsonLimitedAsync(request);
            if (tooLarge) return Api.Error(413, "PAYLOAD_TOO_LARGE", "请求过大");
            if (!badJson && root is { ValueKind: JsonValueKind.Object }) body = root.Value;
        }

        var (scope, error) = ReadScope(request.Query, body);
        if (error is not null) return error;
        var (normalized, accessError) = await ValidateAccessAsync(db, account.Id, scope!);
        if (accessError is not null) return accessError;
        scope = normalized!;

        var expectedRev = ReadRevision(body, "baseRev", "rev",
            request.Query.TryGetValue("rev", out var revText) && int.TryParse(revText, out var queryRev)
                ? queryRev
                : -1);
        if (expectedRev < 0)
        {
            return Api.Error(400, "VALIDATION_FAILED", "删除批注必须提供当前 rev");
        }

        var row = await FindAsync(db, account.Id, scope!);
        if (row is null) return Api.Error(404, "NOT_FOUND", "找不到这页批注");
        if (row.Rev != expectedRev) return Conflict(row);

        var deleted = await db.LessonAnnotations
            .Where(a => a.Id == row.Id && a.AccountId == account.Id && a.Rev == expectedRev)
            .ExecuteUpdateAsync(u => u.SetProperty(a => a.DeletedAt, Api.Now())
                .SetProperty(a => a.Rev, expectedRev + 1)
                // 同页再次书写时分配新行，旧批注保留原页和内容版本信息。
                .SetProperty(a => a.PageKey, "deleted:" + row.Id + ":" + row.PageKey));
        if (deleted != 1)
        {
            db.ChangeTracker.Clear();
            var latest = await FindAsync(db, account.Id, scope);
            if (latest is not null) return Conflict(latest);
        }
        return Results.Json(new { ok = true, deleted = true, rev = expectedRev + 1, updatedAt = Api.Now() });
    }

    /// <summary>只解析当前账号可访问的试卷/记录，并返回题目当前指纹，供工作台稳定定位。</summary>
    private static async Task<IResult> ContextAsync(
        HttpRequest request, QBankDbContext db, string? paperGid, string? recordGid, string? questionGid)
    {
        var account = await Api.Auth(request, db, Api.Now());
        if (account is null) return Api.Unauthorized();

        paperGid = Clean(paperGid);
        recordGid = Clean(recordGid);
        questionGid = Clean(questionGid);
        if (paperGid.Length == 0 && recordGid.Length == 0 && questionGid.Length == 0)
        {
            return Api.Error(400, "VALIDATION_FAILED", "需要 paperGid、recordGid 或 questionGid");
        }

        RecordRow? record = null;
        if (recordGid.Length > 0)
        {
            record = await db.Records.AsNoTracking()
                .FirstOrDefaultAsync(r => r.Gid == recordGid && r.AccountId == account.Id);
            if (record is null) return Api.Error(404, "NOT_FOUND", "找不到这条作答记录");
            if (paperGid.Length > 0 && record.PaperGid.Length > 0 && paperGid != record.PaperGid)
            {
                return Api.Error(400, "SCOPE_MISMATCH", "试卷与作答记录不匹配");
            }
            paperGid = paperGid.Length > 0 ? paperGid : record.PaperGid;
        }

        Question? question = null;
        if (questionGid.Length > 0)
        {
            question = await ContentStore.LoadQuestionAsync(db, account.Id, questionGid);
            if (question is null) return Api.Error(404, "NOT_FOUND", "找不到这道题");
            if (paperGid.Length > 0 && question.PaperGid != paperGid && record is null)
            {
                return Api.Error(400, "SCOPE_MISMATCH", "题目不属于这份试卷");
            }
            paperGid = paperGid.Length > 0 ? paperGid : question.PaperGid;
        }

        Paper? paper = null;
        if (paperGid.Length > 0)
        {
            paper = await ContentStore.LoadPaperAsync(db, account.Id, paperGid);
            if (paper is null && record is null) return Api.Error(404, "NOT_FOUND", "找不到这份试卷");
            if (paper is null) paperGid = "";
        }

        var fingerprints = new Dictionary<string, string>(StringComparer.Ordinal);
        if (paper is not null)
        {
            // 试卷归属已由 ContentStore 校验；指纹只覆盖该试卷的题目。
            foreach (var q in await db.Questions.AsNoTracking().Where(q => q.PaperGid == paper.Gid).ToListAsync())
            {
                fingerprints[q.Gid] = LessonScripts.QuestionFingerprint(q);
            }
        }

        var snapshotFingerprints = new Dictionary<string, string>(StringComparer.Ordinal);
        var itemFingerprints = new Dictionary<string, string>(StringComparer.Ordinal);
        if (record is not null)
        {
            var snapshots = await db.RecordQuestionSnapshots.AsNoTracking()
                .Where(s => s.RecordGid == record.Gid)
                .Select(s => new { s.QuestionGid, s.ContentFingerprint })
                .ToListAsync();
            foreach (var s in snapshots) snapshotFingerprints[s.QuestionGid] = s.ContentFingerprint;
            var items = await db.RecordItems.AsNoTracking()
                .Where(i => i.RecordGid == record.Gid)
                .Select(i => new { i.QuestionGid, i.ContentFingerprint })
                .ToListAsync();
            foreach (var i in items) itemFingerprints[i.QuestionGid] = i.ContentFingerprint;
        }

        return Results.Json(new
        {
            paperGid,
            paperName = paper?.Name ?? record?.PaperName ?? "",
            recordGid,
            questionGid,
            questionPaperGid = question?.PaperGid ?? "",
            recordContentFingerprint = record?.ContentFingerprint ?? "",
            fingerprints,
            snapshotFingerprints,
            itemFingerprints,
        });
    }

    private static async Task<(AnnotationScope? Scope, IResult? Error)> ValidateAccessAsync(
        QBankDbContext db, string accountId, AnnotationScope scope)
    {
        if (scope.PaperGid.Length == 0 && scope.RecordGid.Length == 0)
        {
            return (null, Api.Error(400, "VALIDATION_FAILED", "批注必须关联试卷或作答记录"));
        }

        RecordRow? record = null;
        if (scope.RecordGid.Length > 0)
        {
            record = await db.Records.AsNoTracking()
                .FirstOrDefaultAsync(r => r.Gid == scope.RecordGid && r.AccountId == accountId);
            if (record is null) return (null, Api.Error(404, "NOT_FOUND", "找不到这条作答记录"));
            if (scope.PaperGid.Length > 0 && record.PaperGid.Length > 0 && scope.PaperGid != record.PaperGid)
            {
                return (null, Api.Error(400, "SCOPE_MISMATCH", "试卷与作答记录不匹配"));
            }
            scope = scope with
            {
                PaperGid = scope.PaperGid.Length > 0 ? scope.PaperGid : record.PaperGid,
            };
        }

        Paper? paper = null;
        if (scope.PaperGid.Length > 0)
        {
            paper = await ContentStore.LoadPaperAsync(db, accountId, scope.PaperGid);
            // 历史记录可能对应已删除/不再可见的试卷；只要记录属于当前账号，仍允许按记录定位。
            if (paper is null && record is null) return (null, Api.Error(404, "NOT_FOUND", "找不到这份试卷"));
        }

        if (scope.QuestionGid.Length > 0)
        {
            if (record is not null)
            {
                var inRecord =
                    await db.RecordAnswers.AsNoTracking().AnyAsync(a =>
                        a.RecordGid == record.Gid && a.QuestionGid == scope.QuestionGid) ||
                    await db.RecordItems.AsNoTracking().AnyAsync(i =>
                        i.RecordGid == record.Gid && i.QuestionGid == scope.QuestionGid) ||
                    await db.RecordQuestionSnapshots.AsNoTracking().AnyAsync(s =>
                        s.RecordGid == record.Gid && s.QuestionGid == scope.QuestionGid);
                if (!inRecord) return (null, Api.Error(404, "NOT_FOUND", "这条记录中找不到该题"));
            }
            else
            {
                var question = await ContentStore.LoadQuestionAsync(db, accountId, scope.QuestionGid);
                if (question is null || (paper is not null && question.PaperGid != paper.Gid))
                {
                    return (null, Api.Error(404, "NOT_FOUND", "找不到这道题"));
                }
            }
        }

        return (scope, null);
    }

    private static async Task<LessonAnnotationRow?> FindAsync(
        QBankDbContext db, string accountId, AnnotationScope scope) =>
        await db.LessonAnnotations.FirstOrDefaultAsync(a =>
            a.AccountId == accountId &&
            a.PaperGid == scope.PaperGid &&
            a.RecordGid == scope.RecordGid &&
            a.QuestionGid == scope.QuestionGid &&
            a.PageKey == scope.PageKey &&
            a.LessonStep == scope.LessonStep &&
            a.ContentFingerprint == scope.ContentFingerprint);

    private static void ApplyScope(LessonAnnotationRow row, AnnotationScope scope)
    {
        row.PaperGid = scope.PaperGid;
        row.RecordGid = scope.RecordGid;
        row.QuestionGid = scope.QuestionGid;
        row.PageKey = scope.PageKey;
        row.LessonStep = scope.LessonStep;
        row.ContentFingerprint = scope.ContentFingerprint;
    }

    private static IResult Conflict(LessonAnnotationRow row) => Api.Error(
        409,
        "REV_CONFLICT",
        "这页批注已在其他标签页更新，请选择保留本地或采用服务器版本",
        new
        {
            currentRev = row.Rev,
            expectedRev = row.Rev,
            server = ToDto(row),
            annotation = ToDto(row),
        });

    private static object ToDto(LessonAnnotationRow row) => new
    {
        id = row.Id,
        gid = row.Id,
        accountId = row.AccountId,
        paperGid = row.PaperGid,
        recordGid = row.RecordGid,
        questionGid = row.QuestionGid,
        pageKey = row.PageKey,
        lessonStep = row.LessonStep,
        contentFingerprint = row.ContentFingerprint,
        scope = new
        {
            paperGid = row.PaperGid,
            recordGid = row.RecordGid,
            questionGid = row.QuestionGid,
            pageKey = row.PageKey,
            lessonStep = row.LessonStep,
            contentFingerprint = row.ContentFingerprint,
        },
        payload = Api.ParseJson(row.PayloadJson, new { }),
        rev = row.Rev,
        createdAt = row.CreatedAt,
        updatedAt = row.UpdatedAt,
    };

    private static (AnnotationScope? Scope, IResult? Error) ReadScope(
        IQueryCollection? query, JsonElement? body)
    {
        string Read(string name, string fallback = "")
        {
            if (body is { ValueKind: JsonValueKind.Object } &&
                body.Value.TryGetProperty("scope", out var nested) &&
                nested.ValueKind == JsonValueKind.Object &&
                nested.TryGetProperty(name, out var nestedValue) &&
                nestedValue.ValueKind == JsonValueKind.String)
            {
                return nestedValue.GetString() ?? fallback;
            }
            if (body is { ValueKind: JsonValueKind.Object } &&
                body.Value.TryGetProperty(name, out var value))
            {
                return value.ValueKind == JsonValueKind.String
                    ? value.GetString() ?? fallback
                    : "\u0000invalid";
            }
            return query is not null && query.TryGetValue(name, out var values)
                ? values.ToString()
                : fallback;
        }

        var stepText = Read("lessonStep", "-1");
        if (body is { ValueKind: JsonValueKind.Object } &&
            body.Value.TryGetProperty("scope", out var scopeNode) &&
            scopeNode.ValueKind == JsonValueKind.Object &&
            scopeNode.TryGetProperty("lessonStep", out var nestedStep))
        {
            stepText = nestedStep.ValueKind == JsonValueKind.Number && nestedStep.TryGetInt32(out var n)
                ? n.ToString()
                : "\u0000invalid";
        }
        else if (body is { ValueKind: JsonValueKind.Object } &&
                 body.Value.TryGetProperty("lessonStep", out var directStep))
        {
            stepText = directStep.ValueKind == JsonValueKind.Number && directStep.TryGetInt32(out var n)
                ? n.ToString()
                : "\u0000invalid";
        }

        if (!int.TryParse(stepText, out var lessonStep) || lessonStep < -1 || lessonStep > 10000)
        {
            return (null, Api.Error(400, "VALIDATION_FAILED", "lessonStep 必须是 -1 到 10000 的整数"));
        }

        var scope = new AnnotationScope(
            Clean(Read("paperGid")),
            Clean(Read("recordGid")),
            Clean(Read("questionGid")),
            Clean(Read("pageKey")),
            lessonStep,
            Clean(Read("contentFingerprint")));

        if (!ValidText(scope.PaperGid, 128) || !ValidText(scope.RecordGid, 128) ||
            !ValidText(scope.QuestionGid, 128) || !ValidText(scope.PageKey, 180) ||
            !ValidText(scope.ContentFingerprint, 128))
        {
            return (null, Api.Error(400, "VALIDATION_FAILED", "批注定位字段为空、过长或包含控制字符"));
        }
        if (scope.PageKey.Length == 0)
        {
            return (null, Api.Error(400, "VALIDATION_FAILED", "pageKey 不能为空"));
        }
        if (scope.ContentFingerprint.Length == 0)
        {
            return (null, Api.Error(400, "VALIDATION_FAILED", "contentFingerprint 不能为空"));
        }
        return (scope, null);
    }

    private static string ExtractPayload(JsonElement root)
    {
        if (root.TryGetProperty("payload", out var wrapped) && wrapped.ValueKind == JsonValueKind.Object)
        {
            return wrapped.GetRawText();
        }
        if (root.TryGetProperty("annotation", out var annotation) && annotation.ValueKind == JsonValueKind.Object &&
            annotation.TryGetProperty("payload", out var nestedPayload) &&
            nestedPayload.ValueKind == JsonValueKind.Object)
        {
            return nestedPayload.GetRawText();
        }

        var reserved = new HashSet<string>(StringComparer.Ordinal)
        {
            "scope", "baseRev", "rev", "paperGid", "recordGid", "questionGid", "pageKey",
            "lessonStep", "contentFingerprint", "id", "gid", "accountId", "createdAt", "updatedAt",
        };
        var obj = new JsonObject();
        foreach (var property in root.EnumerateObject())
        {
            if (reserved.Contains(property.Name)) continue;
            obj[property.Name] = JsonNode.Parse(property.Value.GetRawText());
        }
        return obj.ToJsonString();
    }

    private static List<string> ValidatePayload(JsonElement payload)
    {
        var issues = new List<string>();
        if (payload.ValueKind != JsonValueKind.Object)
        {
            issues.Add("payload");
            return issues;
        }

        if (payload.TryGetProperty("canvas", out var canvas))
        {
            if (canvas.ValueKind != JsonValueKind.Object)
            {
                issues.Add("canvas");
            }
            else
            {
                ValidateDimension(canvas, "width", issues);
                ValidateDimension(canvas, "height", issues);
                if (canvas.TryGetProperty("version", out var version) &&
                    (version.ValueKind != JsonValueKind.Number || !version.TryGetInt32(out var v) || v != 1))
                {
                    issues.Add("canvas.version");
                }
                if (canvas.TryGetProperty("transform", out var transform) &&
                    (transform.ValueKind != JsonValueKind.String || transform.GetString() != "normalized-v1"))
                {
                    issues.Add("canvas.transform");
                }
            }
        }

        var totalPoints = 0;
        if (payload.TryGetProperty("strokes", out var strokes))
        {
            if (strokes.ValueKind != JsonValueKind.Array)
            {
                issues.Add("strokes");
            }
            else
            {
                var strokeList = strokes.EnumerateArray().ToList();
                if (strokeList.Count > MaxStrokes) issues.Add("strokes.count");
                foreach (var stroke in strokeList)
                {
                    if (stroke.ValueKind != JsonValueKind.Object)
                    {
                        issues.Add("stroke");
                        continue;
                    }
                    var tool = Api.Text(stroke, "tool");
                    if (tool is not ("pen" or "highlighter" or "eraser")) issues.Add("stroke.tool");
                    ValidateColor(stroke, issues);
                    ValidateWidth(stroke, issues);
                    if (stroke.TryGetProperty("id", out var id) &&
                        (id.ValueKind != JsonValueKind.String || id.GetString()?.Length is 0 or > 80))
                    {
                        issues.Add("stroke.id");
                    }
                    if (!stroke.TryGetProperty("points", out var points) ||
                        points.ValueKind != JsonValueKind.Array)
                    {
                        issues.Add("stroke.points");
                        continue;
                    }
                    var pointList = points.EnumerateArray().ToList();
                    if (pointList.Count is < 1 or > MaxPointsPerStroke) issues.Add("stroke.points.count");
                    totalPoints += pointList.Count;
                    foreach (var point in pointList)
                    {
                        if (point.ValueKind != JsonValueKind.Array || point.GetArrayLength() != 2)
                        {
                            issues.Add("points");
                            continue;
                        }
                        var xy = point.EnumerateArray().ToList();
                        if (!FiniteNumber(xy[0], out var x) || x is < 0 or > 1 ||
                            !FiniteNumber(xy[1], out var y) || y is < 0 or > 1) issues.Add("points");
                    }
                }
                if (totalPoints > MaxTotalPoints) issues.Add("points.total");
            }
        }

        var totalTextChars = 0;
        if (payload.TryGetProperty("textNotes", out var notes))
        {
            if (notes.ValueKind != JsonValueKind.Array)
            {
                issues.Add("textNotes");
            }
            else
            {
                var noteList = notes.EnumerateArray().ToList();
                if (noteList.Count > MaxTextNotes) issues.Add("textNotes.count");
                foreach (var note in noteList)
                {
                    if (note.ValueKind != JsonValueKind.Object)
                    {
                        issues.Add("textNote");
                        continue;
                    }
                    if (!FiniteCoordinate(note, "x") || !FiniteCoordinate(note, "y")) issues.Add("textNote.position");
                    var text = Api.Text(note, "text");
                    if (text.Trim().Length == 0 || text.Length > MaxTextCharsPerNote) issues.Add("textNote.text");
                    totalTextChars += text.Length;
                    ValidateColor(note, issues, required: false);
                    if (note.TryGetProperty("fontSize", out var fontSize) &&
                        (!FiniteNumber(fontSize, out var size) || size is < 8 or > 160))
                    {
                        issues.Add("textNote.fontSize");
                    }
                }
                if (totalTextChars > MaxTotalTextChars) issues.Add("textNotes.total");
            }
        }

        return issues.Distinct().Take(20).ToList();
    }

    private static void ValidateDimension(JsonElement canvas, string name, List<string> issues)
    {
        if (!canvas.TryGetProperty(name, out var value) ||
            !FiniteNumber(value, out var number) || number is < 1 or > 100000)
        {
            issues.Add($"canvas.{name}");
        }
    }

    private static void ValidateColor(JsonElement item, List<string> issues, bool required = true)
    {
        if (!item.TryGetProperty("color", out var color))
        {
            if (required) issues.Add("color");
            return;
        }
        if (color.ValueKind != JsonValueKind.String ||
            !System.Text.RegularExpressions.Regex.IsMatch(color.GetString() ?? "", "^#[0-9a-fA-F]{6}$"))
        {
            issues.Add("color");
        }
    }

    private static void ValidateWidth(JsonElement stroke, List<string> issues)
    {
        if (!stroke.TryGetProperty("width", out var width) ||
            !FiniteNumber(width, out var number) || number is < 0.5 or > 128)
        {
            issues.Add("stroke.width");
        }
    }

    private static bool FiniteCoordinate(JsonElement item, string name) =>
        item.TryGetProperty(name, out var value) &&
        FiniteNumber(value, out var number) && number is >= 0 and <= 1;

    private static bool FiniteNumber(JsonElement value, out double number)
    {
        number = 0;
        return value.ValueKind == JsonValueKind.Number && value.TryGetDouble(out number) && double.IsFinite(number);
    }

    private static string Clean(string? value) => (value ?? "").Trim();

    private static bool ValidText(string value, int maxLength) =>
        value.Length <= maxLength && !value.Any(char.IsControl);

    private static int ReadRevision(JsonElement? body, string primary, string secondary, int fallback)
    {
        if (body is { ValueKind: JsonValueKind.Object })
        {
            var root = body.Value;
            if (root.TryGetProperty(primary, out var direct) && direct.ValueKind == JsonValueKind.Number &&
                direct.TryGetInt32(out var n)) return n;
            if (root.TryGetProperty(secondary, out var second) && second.ValueKind == JsonValueKind.Number &&
                second.TryGetInt32(out var n2)) return n2;
            if (root.TryGetProperty("scope", out var scope) && scope.ValueKind == JsonValueKind.Object &&
                scope.TryGetProperty(primary, out var nested) && nested.ValueKind == JsonValueKind.Number &&
                nested.TryGetInt32(out var n3)) return n3;
        }
        return fallback;
    }

    private static async Task<(JsonElement? Root, bool TooLarge, bool BadJson)> ReadJsonLimitedAsync(
        HttpRequest request)
    {
        if (request.ContentLength is > MaxRequestBytes) return (null, true, false);
        await using var source = request.Body;
        using var memory = new MemoryStream();
        var buffer = new byte[16 * 1024];
        while (true)
        {
            var read = await source.ReadAsync(buffer);
            if (read == 0) break;
            if (memory.Length + read > MaxRequestBytes) return (null, true, false);
            memory.Write(buffer, 0, read);
        }
        if (memory.Length == 0) return (null, false, true);
        try
        {
            using var doc = JsonDocument.Parse(memory.GetBuffer().AsMemory(0, (int)memory.Length),
                new JsonDocumentOptions
            {
                MaxDepth = 64,
                AllowTrailingCommas = false,
                CommentHandling = JsonCommentHandling.Disallow,
            });
            return (doc.RootElement.Clone(), false, false);
        }
        catch (JsonException)
        {
            return (null, false, true);
        }
    }

    private sealed record AnnotationScope(
        string PaperGid,
        string RecordGid,
        string QuestionGid,
        string PageKey,
        int LessonStep,
        string ContentFingerprint);
}
