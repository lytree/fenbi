using System.Text.Json;
using System.Text.RegularExpressions;
using Microsoft.EntityFrameworkCore;

namespace QBank.Server.Endpoints.Support;

/// <summary>
/// Server 端 MCP 网关（docs/21 §12）：把 /v1 能力包装成 MCP 工具，
/// 通过 Streamable HTTP（POST /mcp，JSON-RPC 2.0）暴露给 AI 客户端。
///
/// 工具名沿用 tools/qbank-mcp，入参改为服务端 gid（UUID）；私有状态
/// （书签、播放进度、笔迹、作答分数）一律不暴露，写操作落审计。
/// </summary>
public static class McpEndpoints
{
    private const string ProtocolVersion = "2025-06-18";
    private const string ServerName = "fenbi-qbank-server";
    private const string ServerVersion = "0.1.0";

    private static readonly JsonSerializerOptions OutJson = new(JsonSerializerDefaults.Web)
    {
        WriteIndented = true,
    };

    private static readonly JsonElement EmptyObject = Parse("{}");

    public static IEndpointRouteBuilder MapMcpEndpoints(this IEndpointRouteBuilder app)
    {
        app.MapPost("/mcp", HandleAsync);
        app.MapPost("/v1/mcp", HandleAsync);
        var get = () => Results.Json(
            new { error = "MCP 网关只接受 POST（Streamable HTTP JSON-RPC 2.0）" }, statusCode: 405);
        app.MapGet("/mcp", get);
        app.MapGet("/v1/mcp", get);
        return app;
    }

    // ---------------------------------------------------------------- 协议层

    private static async Task<IResult> HandleAsync(HttpRequest request, QBankDbContext db)
    {
        var root = await Api.ReadJson(request, Api.MaxJsonBytes);
        if (root is null)
        {
            return Results.Json(RpcError(null, -32700, "请求不是合法 JSON"), statusCode: 400);
        }
        var body = root.Value;
        if (body.ValueKind != JsonValueKind.Object)
        {
            return Results.Json(RpcError(null, -32600, "JSON-RPC 请求必须是对象"), statusCode: 400);
        }

        var method = Api.Text(body, "method");
        if (method.Length == 0)
        {
            return Results.Json(RpcError(null, -32600, "缺少 method"), statusCode: 400);
        }
        // 通知（无 id）不需要响应体
        if (!body.TryGetProperty("id", out var id) || id.ValueKind == JsonValueKind.Null)
        {
            return Results.StatusCode(202);
        }

        switch (method)
        {
            case "initialize":
                return RpcOk(id, new
                {
                    protocolVersion = ProtocolVersion,
                    capabilities = new { tools = new { listChanged = false } },
                    serverInfo = new { name = ServerName, version = ServerVersion },
                    instructions =
                        "粉笔题库服务端 MCP。先用 qbank_list_libraries / qbank_list_sets / qbank_list_papers "
                        + "定位题库、组与卷，再用 qbank_get_paper 读题；所有 gid 都是服务端 UUID。"
                        + "写操作需 Authorization: Bearer <设备令牌>，并自动落审计。",
                });

            case "ping":
                return RpcOk(id, new { });

            case "tools/list":
                return RpcOk(id, new
                {
                    tools = Tools.Select(tool => new
                    {
                        name = tool.Name,
                        title = tool.Title,
                        description = tool.Description,
                        inputSchema = tool.InputSchema,
                    }),
                });

            case "tools/call":
                return await CallToolAsync(id, body, request, db);

            case "resources/list":
                return RpcOk(id, new { resources = Array.Empty<object>() });

            case "prompts/list":
                return RpcOk(id, new { prompts = Array.Empty<object>() });

            default:
                return RpcError(id, -32601, $"未知方法：{method}");
        }
    }

    private static async Task<IResult> CallToolAsync(
        JsonElement id, JsonElement body, HttpRequest request, QBankDbContext db)
    {
        if (!body.TryGetProperty("params", out var parameters) || parameters.ValueKind != JsonValueKind.Object)
        {
            return RpcError(id, -32602, "tools/call 缺少 params");
        }
        var name = Api.Text(parameters, "name");
        var tool = Tools.FirstOrDefault(t => t.Name == name);
        if (tool is null) return RpcError(id, -32602, $"未知工具：{name}");

        var account = await Api.Auth(request, db, Api.Now());
        if (account is null)
        {
            return RpcError(id, -32001, "需要登录：请带 Authorization: Bearer <设备令牌>");
        }

        var args = parameters.TryGetProperty("arguments", out var arguments)
                   && arguments.ValueKind == JsonValueKind.Object
            ? arguments
            : EmptyObject;
        var deviceId = request.Headers["x-qbank-device"].ToString();
        try
        {
            var result = await tool.Handler(account, args, db, deviceId);
            return RpcOk(id, new
            {
                content = new object[]
                {
                    new { type = "text", text = JsonSerializer.Serialize(result, OutJson) },
                },
            });
        }
        catch (McpToolException e)
        {
            return ToolError(id, e.Message);
        }
        catch (Exception e)
        {
            // 工具内部的异常消息可能带 SQL/文件路径/上游地址，只进日志，不回给调用方。
            request.HttpContext.RequestServices
                .GetRequiredService<ILoggerFactory>()
                .CreateLogger("QBank.Mcp")
                .LogError(e, "MCP 工具执行失败 requestId={RequestId} tool={Tool}",
                    request.HttpContext.TraceIdentifier, name);
            return ToolError(id, "工具执行失败，请稍后重试");
        }
    }

    private static IResult ToolError(JsonElement id, string message) => RpcOk(id, new
    {
        content = new object[] { new { type = "text", text = message } },
        isError = true,
    });

    private static IResult RpcOk(JsonElement id, object result) =>
        Results.Json(new { jsonrpc = "2.0", id, result });

    private static IResult RpcError(JsonElement? id, int code, string message) =>
        Results.Json(RpcErrorBody(id, code, message), statusCode: 200);

    private static object RpcErrorBody(JsonElement? id, int code, string message) => new
    {
        jsonrpc = "2.0",
        id,
        error = new { code, message },
    };

    // ---------------------------------------------------------------- 工具表

    private sealed record ToolDef(
        string Name,
        string Title,
        string Description,
        object InputSchema,
        Func<Account, JsonElement, QBankDbContext, string, Task<object>> Handler);

    private static readonly ToolDef[] Tools =
    [
        new("qbank_list_libraries", "列出题库",
            "列出当前账号下的题库（library），带组数 / 卷数 / 题数。AI 编题的第一步。",
            Schema(Props(), []),
            async (account, _, db, _) =>
            {
                var libraries = await db.Libraries.AsNoTracking()
                    .Where(l => l.AccountId == account.Id)
                    .OrderByDescending(l => l.UpdatedAt)
                    .Select(l => new
                    {
                        gid = l.Gid,
                        name = l.Name,
                        visibility = l.Visibility,
                        rev = l.Rev,
                        updatedAt = l.UpdatedAt,
                        setCount = db.PaperSets.Count(s => s.LibraryGid == l.Gid),
                        paperCount = db.Papers.Count(p =>
                            db.PaperSets.Any(s => s.Gid == p.SetGid && s.LibraryGid == l.Gid)),
                        questionCount = db.Questions.Count(q =>
                            db.Papers.Any(p => p.Gid == q.PaperGid
                                && db.PaperSets.Any(s => s.Gid == p.SetGid && s.LibraryGid == l.Gid))),
                    })
                    .ToListAsync();
                return new { libraries };
            }),

        new("qbank_list_sets", "列出导入组",
            "列出题库下的导入组（paper_sets，App 首页那一层标题），带卷数与题数。",
            Schema(Props(("libraryGid", Str("题库 gid；不传就是全部"))), []),
            async (account, args, db, _) =>
            {
                var libraryGid = Api.Text(args, "libraryGid");
                var query = db.PaperSets.AsNoTracking()
                    .Where(s => db.Libraries.Any(l => l.Gid == s.LibraryGid && l.AccountId == account.Id));
                if (libraryGid.Length > 0) query = query.Where(s => s.LibraryGid == libraryGid);
                var sets = await query
                    .OrderBy(s => s.SortOrder).ThenBy(s => s.Gid)
                    .Select(s => new
                    {
                        gid = s.Gid,
                        libraryGid = s.LibraryGid,
                        parentGid = s.ParentGid,
                        title = s.Title,
                        source = s.Source,
                        archived = s.Archived != 0,
                        sortOrder = s.SortOrder,
                        rev = s.Rev,
                        updatedAt = s.UpdatedAt,
                        paperCount = db.Papers.Count(p => p.SetGid == s.Gid),
                        questionCount = db.Questions.Count(q => q.Disabled == 0
                            && db.Papers.Any(p => p.Gid == q.PaperGid && p.SetGid == s.Gid)),
                    })
                    .ToListAsync();
                return new { sets };
            }),

        new("qbank_list_papers", "列出试卷",
            "列出组下的试卷（不含题目），带题数与缺答案数。",
            Schema(Props(("setGid", Str("组 gid；不传就是全部")), ("includeDisabled", Bool("是否连禁用题一起统计"))), []),
            async (account, args, db, _) =>
            {
                var setGid = Api.Text(args, "setGid");
                var includeDisabled = Flag(args, "includeDisabled");
                var query = db.Papers.AsNoTracking()
                    .Where(p => db.PaperSets.Any(s => s.Gid == p.SetGid
                        && db.Libraries.Any(l => l.Gid == s.LibraryGid && l.AccountId == account.Id)));
                if (setGid.Length > 0) query = query.Where(p => p.SetGid == setGid);
                var papers = await query
                    .OrderBy(p => p.SortOrder).ThenBy(p => p.Gid)
                    .Select(p => new
                    {
                        gid = p.Gid,
                        setGid = p.SetGid,
                        sortOrder = p.SortOrder,
                        name = p.Name,
                        description = p.Description,
                        mode = p.Mode,
                        durationMin = p.DurationMin,
                        totalScore = p.TotalScore,
                        profile = p.Profile,
                        configJson = p.ConfigJson,
                        disabled = p.Disabled != 0,
                        rev = p.Rev,
                        updatedAt = p.UpdatedAt,
                        questionCount = db.Questions.Count(q => q.PaperGid == p.Gid
                            && (includeDisabled || q.Disabled == 0)),
                        missingAnswers = db.Questions.Count(q => q.PaperGid == p.Gid
                            && (includeDisabled || q.Disabled == 0) && q.Answer.Trim() == ""),
                    })
                    .ToListAsync();
                return new { papers };
            }),

        new("qbank_get_paper", "读一份试卷的全部题目",
            "读整卷：卷级配置 + 按卷面顺序排列的全部题目（含选项 / 答案 / 解析 / 规格）。"
            + "默认不返回禁用题；要恢复禁用题时传 includeDisabled=true。",
            Schema(Props(("paperGid", Str("试卷 gid")), ("includeDisabled", Bool("连禁用题一起读"))),
                ["paperGid"]),
            async (account, args, db, _) =>
            {
                var paper = await RequirePaperAsync(db, account.Id, args);
                var includeDisabled = Flag(args, "includeDisabled");
                var questions = await db.Questions.AsNoTracking()
                    .Where(q => q.PaperGid == paper.Gid && (includeDisabled || q.Disabled == 0))
                    .OrderBy(q => q.Position)
                    .ToListAsync();
                return new
                {
                    gid = paper.Gid,
                    setGid = paper.SetGid,
                    name = paper.Name,
                    description = paper.Description,
                    mode = paper.Mode,
                    durationMin = paper.DurationMin,
                    totalScore = paper.TotalScore,
                    profile = paper.Profile,
                    configJson = Api.ParseJson(paper.ConfigJson, null),
                    disabled = paper.Disabled != 0,
                    rev = paper.Rev,
                    updatedAt = paper.UpdatedAt,
                    questions = questions.Select(ContentStore.QuestionDto).ToList(),
                };
            }),

        new("qbank_get_question", "读一道题",
            "按 questionGid 读单题（含选项、答案、解析、作答与评分规格）。",
            Schema(Props(("questionGid", Str("题目 gid"))), ["questionGid"]),
            async (account, args, db, _) =>
            {
                var question = await RequireQuestionAsync(db, account.Id, args);
                return ContentStore.QuestionDto(question);
            }),

        new("qbank_search_questions", "检索题目",
            "按关键词（题干 / 材料 / 解析 / 知识点）与题型、科目、缺答案 / 缺解析过滤。"
            + "返回 gid、卷名、题干片段与缺项标记；只读。",
            Schema(Props(
                ("q", Str("关键词；空串 = 不过滤")),
                ("type", Str("题型：single / multi / uncertain / truefalse / fill / subjective / match / order")),
                ("subject", Str("科目")),
                ("paperGid", Str("只看这一份卷")),
                ("setGid", Str("只看这一组")),
                ("missing", Str("answer / analysis / knowledge")),
                ("includeDisabled", Bool("连禁用题一起搜")),
                ("limit", Num("最多返回几条，默认 50，上限 200"))), []),
            async (account, args, db, _) =>
            {
                var keyword = Api.Text(args, "q").Trim();
                var take = Math.Clamp(Api.Int(args, "limit", 50), 1, 200);
                var query =
                    from x in db.Questions.AsNoTracking()
                    join p in db.Papers on x.PaperGid equals p.Gid
                    join s in db.PaperSets on p.SetGid equals s.Gid
                    join l in db.Libraries on s.LibraryGid equals l.Gid
                    where l.AccountId == account.Id
                    select new { x, p, s };
                if (!Flag(args, "includeDisabled")) query = query.Where(hit => hit.x.Disabled == 0);
                var type = Api.Text(args, "type").Trim();
                if (type.Length > 0) query = query.Where(hit => hit.x.Type == type);
                var subject = Api.Text(args, "subject").Trim();
                if (subject.Length > 0) query = query.Where(hit => hit.x.Subject == subject);
                var paperGid = Api.Text(args, "paperGid").Trim();
                if (paperGid.Length > 0) query = query.Where(hit => hit.x.PaperGid == paperGid);
                var setGid = Api.Text(args, "setGid").Trim();
                if (setGid.Length > 0) query = query.Where(hit => hit.s.Gid == setGid);
                switch (Api.Text(args, "missing").Trim())
                {
                    case "answer":
                        query = query.Where(hit => hit.x.Answer.Trim() == "");
                        break;
                    case "analysis":
                        query = query.Where(hit => hit.x.Analysis.Trim() == "");
                        break;
                    case "knowledge":
                        query = query.Where(hit => hit.x.Knowledge.Trim() == "");
                        break;
                }
                if (keyword.Length > 0)
                {
                    var like = $"%{Api.EscapeLike(keyword)}%";
                    query = query.Where(hit =>
                        EF.Functions.Like(hit.x.Stem, like, "\\") ||
                        EF.Functions.Like(hit.x.Material, like, "\\") ||
                        EF.Functions.Like(hit.x.Analysis, like, "\\") ||
                        EF.Functions.Like(hit.x.OptionsJson, like, "\\") ||
                        EF.Functions.Like(hit.x.Knowledge, like, "\\"));
                }
                var total = await query.CountAsync();
                var rows = await query.OrderByDescending(hit => hit.x.UpdatedAt).Take(take).ToListAsync();
                return new
                {
                    total,
                    items = rows.Select(hit => new
                    {
                        questionGid = hit.x.Gid,
                        paperGid = hit.x.PaperGid,
                        paperName = hit.p.Name,
                        setGid = hit.s.Gid,
                        setTitle = hit.s.Title,
                        position = hit.x.Position,
                        type = hit.x.Type,
                        subject = hit.x.Subject,
                        stem = Snippet(hit.x.Stem),
                        missingAnswer = hit.x.Answer.Trim() == "",
                        missingAnalysis = hit.x.Analysis.Trim() == "",
                        disabled = hit.x.Disabled != 0,
                        rev = hit.x.Rev,
                        updatedAt = hit.x.UpdatedAt,
                    }).ToList(),
                };
            }),

        new("qbank_update_question", "改一道题（局部字段）",
            "按 questionGid 合并 patch（只传要改的字段），服务端 rev 自动 +1。"
            + "baseRev 不传就用当前 rev；显式传旧 rev 会返回冲突并给出服务端 rev。",
            Schema(Props(
                ("questionGid", Str("题目 gid")),
                ("baseRev", Num("客户端读到的 rev；不传 = 用服务端当前 rev")),
                ("patch", ObjSchema("要改的字段，如 {\"answer\":\"B\"}"))),
                ["questionGid", "patch"]),
            async (account, args, db, deviceId) =>
            {
                var gid = RequireString(args, "questionGid");
                if (!args.TryGetProperty("patch", out var patch) || patch.ValueKind != JsonValueKind.Object)
                {
                    throw new McpToolException("patch 必须是 JSON 对象");
                }
                var question = await ApplyQuestionPatchAsync(db, account.Id, gid, patch,
                    Api.Int(args, "baseRev", -1), deviceId);
                await db.SaveChangesAsync();
                return new { gid = question.Gid, rev = question.Rev, updatedAt = question.UpdatedAt };
            }),

        new("qbank_batch_update_questions", "批量改题",
            "一次改多道题：updates 里每条给 questionGid 与 patch。"
            + "先整体校验，任何一条找不到或 rev 冲突就整批不写。",
            Schema(Props(
                ("updates", new
                {
                    type = "array",
                    minItems = 1,
                    maxItems = 200,
                    description = "要改的题目",
                    items = new
                    {
                        type = "object",
                        properties = Props(
                            ("questionGid", Str("题目 gid")),
                            ("baseRev", Num("可选：客户端读到的 rev")),
                            ("patch", ObjSchema("要改的字段"))),
                        required = new[] { "questionGid", "patch" },
                        additionalProperties = false,
                    },
                })),
                ["updates"]),
            async (account, args, db, deviceId) =>
            {
                if (!args.TryGetProperty("updates", out var updates) || updates.ValueKind != JsonValueKind.Array
                    || updates.GetArrayLength() == 0)
                {
                    throw new McpToolException("updates 必须是非空数组");
                }
                if (updates.GetArrayLength() > 200) throw new McpToolException("一次最多改 200 道题");

                var pending = new List<(Question Question, JsonElement Patch)>();
                var index = 0;
                foreach (var item in updates.EnumerateArray())
                {
                    var at = $"第 {index + 1} 条";
                    index++;
                    var gid = RequireString(item, "questionGid");
                    if (!item.TryGetProperty("patch", out var patch) || patch.ValueKind != JsonValueKind.Object)
                    {
                        throw new McpToolException($"{at} 的 patch 必须是 JSON 对象");
                    }
                    var question = await db.Questions
                        .Where(q => q.Gid == gid
                            && db.Papers.Any(p => p.Gid == q.PaperGid
                                && db.PaperSets.Any(s => s.Gid == p.SetGid
                                    && db.Libraries.Any(l => l.Gid == s.LibraryGid && l.AccountId == account.Id))))
                        .FirstOrDefaultAsync();
                    if (question is null) throw new McpToolException($"{at}：找不到题目 {gid}，整批未写入");
                    var baseRev = Api.Int(item, "baseRev", -1);
                    if (baseRev >= 0 && baseRev != question.Rev)
                    {
                        throw new McpToolException(
                            $"{at}：题目 {gid} 的 rev 冲突（baseRev={baseRev}，服务端 rev={question.Rev}），整批未写入");
                    }
                    pending.Add((question, patch));
                }

                var now = Api.Now();
                var results = new List<object>();
                await using var tx = await db.Database.BeginTransactionAsync();
                foreach (var (question, patch) in pending)
                {
                    var merged = MergeQuestionPatch(question, patch);
                    var previousScore = question.Score;
                    var previousType = question.Type;
                    ContentStore.FillQuestion(question, merged, now);
                    await QuestionBatchPolicy.MarkManualAsync(db, account.Id, question, previousScore, previousType, now);
                    if (patch.TryGetProperty("position", out var position) && position.TryGetInt32(out var pos))
                    {
                        question.Position = pos;
                    }
                    question.Rev += 1;
                    question.UpdatedAt = now;
                    Accounts.RecordChange(db, account.Id, "question", question.Gid, "upsert", question.Rev, now);
                    SyncPush.RecordRevision(db, account.Id, "question", question.Gid, question.Rev,
                        ContentStore.QuestionDto(question), deviceId, now);
                    Audit.Write(db, account.Id, deviceId, "mcp.question.update", "question", question.Gid,
                        "applied", now);
                    results.Add(new { gid = question.Gid, rev = question.Rev, updatedAt = question.UpdatedAt });
                }
                await db.SaveChangesAsync();
                await tx.CommitAsync();
                return new { updated = results.Count, results };
            }),

        new("qbank_add_questions", "往卷尾加题",
            "往指定试卷末尾追加题目（服务端直接落库，不需要整组发布）。"
            + "只传新题即可，题号自动接在卷尾；卷 rev 同时 +1。",
            Schema(Props(
                ("paperGid", Str("试卷 gid")),
                ("questions", new
                {
                    type = "array",
                    minItems = 1,
                    maxItems = 500,
                    description = "题目数组；字段与网页编辑器一致",
                    items = new { type = "object" },
                })),
                ["paperGid", "questions"]),
            async (account, args, db, deviceId) =>
            {
                var paper = await RequirePaperAsync(db, account.Id, args);
                if (!args.TryGetProperty("questions", out var questions)
                    || questions.ValueKind != JsonValueKind.Array || questions.GetArrayLength() == 0)
                {
                    throw new McpToolException("questions 必须是非空数组");
                }
                if (questions.GetArrayLength() > 500) throw new McpToolException("一次最多追加 500 题");

                var now = Api.Now();
                var start = (await db.Questions.Where(q => q.PaperGid == paper.Gid)
                    .MaxAsync(q => (int?)q.Position) ?? -1) + 1;
                var added = new List<object>();
                await using var tx = await db.Database.BeginTransactionAsync();
                foreach (var item in questions.EnumerateArray())
                {
                    if (item.ValueKind != JsonValueKind.Object) continue;
                    var question = ContentStore.NewQuestion(item, paper.Gid, start++, now);
                    db.Questions.Add(question);
                    SyncPush.RecordRevision(db, account.Id, "question", question.Gid, 1,
                        ContentStore.QuestionDto(question), deviceId, now);
                    added.Add(new { gid = question.Gid, position = question.Position });
                }
                paper.Rev += 1;
                paper.UpdatedAt = now;
                Accounts.RecordChange(db, account.Id, "paper", paper.Gid, "upsert", paper.Rev, now);
                SyncPush.RecordRevision(db, account.Id, "paper", paper.Gid, paper.Rev,
                    ContentStore.PaperDto(paper), deviceId, now);
                Audit.Write(db, account.Id, deviceId, "mcp.question.add", "paper", paper.Gid, "applied", now);
                await db.SaveChangesAsync();
                await tx.CommitAsync();
                return new { paperGid = paper.Gid, rev = paper.Rev, added = added.Count, questions = added };
            }),

        new("qbank_disable_question", "禁用一道题（不删除）",
            "把题目标为禁用：题、收藏、笔记与历史作答都保留，只是不再出现在卷面与统计中。",
            Schema(Props(("questionGid", Str("题目 gid"))), ["questionGid"]),
            async (account, args, db, deviceId) =>
            {
                var question = await RequireQuestionAsync(db, account.Id, args);
                if (question.Disabled == 0)
                {
                    var now = Api.Now();
                    question.Disabled = 1;
                    question.Rev += 1;
                    question.UpdatedAt = now;
                    Accounts.RecordChange(db, account.Id, "question", question.Gid, "disable",
                        question.Rev, now);
                    SyncPush.RecordRevision(db, account.Id, "question", question.Gid, question.Rev,
                        ContentStore.QuestionDto(question), deviceId, now);
                    Audit.Write(db, account.Id, deviceId, "mcp.question.disable", "question",
                        question.Gid, "applied", now);
                    await db.SaveChangesAsync();
                }
                return new { gid = question.Gid, disabled = true, rev = question.Rev };
            }),

        new("qbank_restore_question", "启用一道被禁用的题",
            "把禁用题恢复为启用；重复调用幂等。",
            Schema(Props(("questionGid", Str("题目 gid"))), ["questionGid"]),
            async (account, args, db, deviceId) =>
            {
                var question = await RequireQuestionAsync(db, account.Id, args);
                if (question.Disabled != 0)
                {
                    var now = Api.Now();
                    question.Disabled = 0;
                    question.Rev += 1;
                    question.UpdatedAt = now;
                    Accounts.RecordChange(db, account.Id, "question", question.Gid, "upsert", question.Rev, now);
                    SyncPush.RecordRevision(db, account.Id, "question", question.Gid, question.Rev,
                        ContentStore.QuestionDto(question), deviceId, now);
                    Audit.Write(db, account.Id, deviceId, "mcp.question.enable", "question",
                        question.Gid, "applied", now);
                    await db.SaveChangesAsync();
                }
                return new { gid = question.Gid, disabled = false, rev = question.Rev };
            }),

        new("qbank_publish_paper", "整卷覆盖写",
            "按 payload 覆盖卷级字段；payload.questions 存在时整卷题目一并替换。"
            + "baseRev 不传就用当前 rev；冲突时拒绝写入并回传服务端 rev。",
            Schema(Props(
                ("paperGid", Str("试卷 gid")),
                ("baseRev", Num("客户端读到的 rev；不传 = 服务端当前 rev")),
                ("payload", ObjSchema("卷级字段 + 可选 questions 数组"))),
                ["paperGid", "payload"]),
            async (account, args, db, deviceId) =>
            {
                var paper = await RequirePaperAsync(db, account.Id, args);
                var baseRev = Api.Int(args, "baseRev", paper.Rev);
                if (baseRev != paper.Rev)
                {
                    throw new McpToolException(
                        $"REVISION_CONFLICT：baseRev={baseRev} 已被服务端 rev={paper.Rev} 取代");
                }
                if (!args.TryGetProperty("payload", out var payload) || payload.ValueKind != JsonValueKind.Object)
                {
                    throw new McpToolException("payload 必须是 JSON 对象");
                }

                var next = ContentStore.NormalizePaper(payload, paper, paper.Gid);
                var now = Api.Now();
                await using var tx = await db.Database.BeginTransactionAsync();
                paper.Name = next.Name;
                paper.Description = next.Description;
                paper.Mode = next.Mode;
                paper.DurationMin = next.DurationMin;
                paper.TotalScore = next.TotalScore;
                paper.Profile = next.Profile;
                paper.ConfigJson = next.ConfigJson;
                paper.SourceKind = next.SourceKind;
                paper.ExamYear = next.ExamYear;
                paper.ExamRegion = next.ExamRegion;
                // contentRev 由服务端推进，禁止 MCP 用旧快照覆盖。
                paper.Disabled = next.Disabled ? 1 : 0;
                paper.Rev += 1;
                paper.UpdatedAt = now;

                var replaced = 0;
                if (payload.TryGetProperty("questions", out var questions)
                    && questions.ValueKind == JsonValueKind.Array)
                {
                    await ContentStore.ReplaceQuestionsAsync(db, paper.Gid, questions, now);
                    replaced = questions.GetArrayLength();
                }
                Accounts.RecordChange(db, account.Id, "paper", paper.Gid, "upsert", paper.Rev, now);
                SyncPush.RecordRevision(db, account.Id, "paper", paper.Gid, paper.Rev,
                    ContentStore.PaperDto(paper), deviceId, now);
                Audit.Write(db, account.Id, deviceId, "mcp.paper.publish", "paper", paper.Gid,
                    "applied", now);
                await db.SaveChangesAsync();
                await tx.CommitAsync();
                return new { gid = paper.Gid, rev = paper.Rev, updatedAt = now, replacedQuestions = replaced };
            }),

        new("qbank_audit_paper", "体检一份卷",
            "检查缺答案、缺解析、选项不足、答案越界、单选多答案、空题干与重复题干。只报不改。",
            Schema(Props(("paperGid", Str("试卷 gid")), ("includeDisabled", Bool("连禁用题一起体检"))),
                ["paperGid"]),
            async (account, args, db, _) =>
            {
                var paper = await RequirePaperAsync(db, account.Id, args);
                var includeDisabled = Flag(args, "includeDisabled");
                var questions = await db.Questions.AsNoTracking()
                    .Where(q => q.PaperGid == paper.Gid && (includeDisabled || q.Disabled == 0))
                    .OrderBy(q => q.Position)
                    .ToListAsync();

                var issues = new List<object>();
                var seen = new Dictionary<string, string>(StringComparer.Ordinal);
                foreach (var question in questions)
                {
                    var at = question.Position + 1;
                    void Add(string code, string message) => issues.Add(new
                    {
                        questionGid = question.Gid,
                        position = at,
                        code,
                        message,
                    });

                    if (question.Stem.Trim().Length == 0) Add("MISSING_STEM", "题干为空");
                    if (question.Answer.Trim().Length == 0) Add("MISSING_ANSWER", "缺少答案");
                    if (question.Analysis.Trim().Length == 0) Add("MISSING_ANALYSIS", "缺少解析");

                    var options = LessonScripts.QuestionOptions(question);
                    var isChoice = question.Type is "single" or "multi" or "uncertain" or "truefalse";
                    if (isChoice && options.Count < 2) Add("MISSING_OPTIONS", "选择题少于两个选项");

                    var answer = question.Answer.Trim();
                    if (isChoice && answer.Length > 0)
                    {
                        var letters = Regex.Split(answer.ToUpperInvariant(), @"[,，、\s|/]+")
                            .Where(letter => letter.Length > 0)
                            .ToList();
                        var keys = options.Select(o => o.Key.ToUpperInvariant()).ToHashSet(StringComparer.Ordinal);
                        foreach (var letter in letters.Where(letter => !keys.Contains(letter)))
                        {
                            Add("ANSWER_OUT_OF_RANGE", $"答案 {letter} 不在选项范围");
                        }
                        if (question.Type == "single" && letters.Count > 1)
                        {
                            Add("SINGLE_WITH_MULTI_ANSWER", "单选题给出多个答案");
                        }
                    }

                    var stem = question.Stem.Trim();
                    if (stem.Length > 0)
                    {
                        if (seen.TryGetValue(stem, out var first))
                        {
                            Add("DUPLICATE_STEM", $"与第 {first} 题题干重复");
                        }
                        else
                        {
                            seen[stem] = at.ToString();
                        }
                    }
                }
                return new
                {
                    paperGid = paper.Gid,
                    paperName = paper.Name,
                    scanned = questions.Count,
                    issueCount = issues.Count,
                    issues,
                };
            }),

        new("qbank_list_records", "列出作答记录（只读）",
            "列出服务端已收到的作答记录：分数、正确率、用时、待复核数。不提供改分端点。",
            Schema(Props(
                ("paperGid", Str("只看这一份卷")),
                ("status", Str("ongoing / done / abandoned")),
                ("limit", Num("最多返回几条，默认 50，上限 500"))), []),
            async (account, args, db, _) =>
            {
                var take = Math.Clamp(Api.Int(args, "limit", 50), 1, 500);
                var query = db.Records.AsNoTracking().Where(r => r.AccountId == account.Id);
                var paperGid = Api.Text(args, "paperGid").Trim();
                if (paperGid.Length > 0) query = query.Where(r => r.PaperGid == paperGid);
                var status = Api.Text(args, "status").Trim();
                if (status.Length > 0) query = query.Where(r => r.Status == status);
                var total = await query.CountAsync();
                var rows = await query.OrderByDescending(r => r.SubmittedAt).Take(take).ToListAsync();
                var gids = rows.Select(r => r.Gid).ToList();
                var stats = await db.RecordAnswers.AsNoTracking()
                    .Where(a => gids.Contains(a.RecordGid))
                    .GroupBy(a => a.RecordGid)
                    .Select(g => new
                    {
                        Gid = g.Key,
                        Total = g.Count(),
                        Answered = g.Count(a => a.UserAnswer != ""),
                        Correct = g.Count(a => a.Correct != 0),
                        Partial = g.Count(a => a.Partial != 0),
                        PendingReview = g.Count(a => a.PendingReview != 0 || a.ReviewStatus == "pending"),
                    })
                    .ToDictionaryAsync(x => x.Gid);
                return new
                {
                    total,
                    records = rows.Select(r =>
                    {
                        stats.TryGetValue(r.Gid, out var s);
                        return new
                        {
                            gid = r.Gid,
                            paperGid = r.PaperGid,
                            paperName = r.PaperName,
                            status = r.Status,
                            scope = r.Scope,
                            submittedAt = r.SubmittedAt,
                            durationSec = r.DurationSec,
                            score = r.Score,
                            fullScore = r.FullScore,
                            correctRate = r.CorrectRate,
                            totalQuestions = s?.Total ?? 0,
                            answered = s?.Answered ?? 0,
                            correct = s?.Correct ?? 0,
                            partial = s?.Partial ?? 0,
                            pendingReviewCount = s?.PendingReview ?? 0,
                        };
                    }).ToList(),
                };
            }),

        new("qbank_get_record", "读一次作答的逐题明细（只读）",
            "返回逐题的用户答案、正确答案、对错、得分与解析；wrongOnly=true 只看没答对的题。"
            + "只读：不改分数、不改作答记录。",
            Schema(Props(
                ("recordGid", Str("作答记录 gid")),
                ("wrongOnly", Bool("只看错误 / 部分得分题")),
                ("limit", Num("最多返回几题，默认 200"))), ["recordGid"]),
            async (account, args, db, _) =>
            {
                var gid = RequireString(args, "recordGid");
                var record = await db.Records.AsNoTracking()
                    .FirstOrDefaultAsync(r => r.Gid == gid && r.AccountId == account.Id);
                if (record is null) throw new McpToolException($"找不到作答记录 {gid}");
                var wrongOnly = Flag(args, "wrongOnly");
                var take = Math.Clamp(Api.Int(args, "limit", 200), 1, 1000);
                var answers = await db.RecordAnswers.AsNoTracking()
                    .Where(a => a.RecordGid == gid)
                    .OrderBy(a => a.Position)
                    .Take(take)
                    .ToListAsync();
                var questionGids = answers.Select(a => a.QuestionGid).ToList();
                var questions = await db.Questions.AsNoTracking()
                    .Where(q => questionGids.Contains(q.Gid))
                    .ToDictionaryAsync(q => q.Gid);
                var notes = await db.Notes.AsNoTracking()
                    .Where(n => n.AccountId == account.Id && questionGids.Contains(n.QuestionGid))
                    .ToDictionaryAsync(n => n.QuestionGid);

                var rows = answers
                    .Where(a => !wrongOnly || (a.Correct == 0 && a.Pending == 0 && a.PendingReview == 0))
                    .Select(a =>
                    {
                        questions.TryGetValue(a.QuestionGid, out var q);
                        notes.TryGetValue(a.QuestionGid, out var note);
                        return new
                        {
                            questionGid = a.QuestionGid,
                            position = a.Position,
                            type = q?.Type ?? "",
                            stem = q?.Stem ?? "",
                            options = Api.ParseJson(q?.OptionsJson ?? "[]", Array.Empty<object>()),
                            answer = q?.Answer ?? "",
                            analysis = q?.Analysis ?? "",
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
                            rubricScores = Api.ParseJson(a.RubricScoresJson ?? "", null),
                            aiSuggestion = Api.ParseJson(a.AiSuggestionJson ?? "", null),
                        };
                    }).ToList();
                return new
                {
                    gid = record.Gid,
                    paperGid = record.PaperGid,
                    paperName = record.PaperName,
                    status = record.Status,
                    score = record.Score,
                    fullScore = record.FullScore,
                    correctRate = record.CorrectRate,
                    submittedAt = record.SubmittedAt,
                    durationSec = record.DurationSec,
                    answers = rows,
                };
            }),

        new("qbank_get_lesson_script", "读一道题的共用讲解脚本",
            "返回已保存脚本、当前题目指纹与失效选项引用。未保存时 saved=null。"
            + "个人书签 / 播放进度 / 笔迹 / 作答字段不会返回。",
            Schema(Props(("questionGid", Str("题目 gid"))), ["questionGid"]),
            async (account, args, db, _) =>
            {
                var question = await RequireQuestionAsync(db, account.Id, args);
                var row = await db.LessonScripts.AsNoTracking()
                    .FirstOrDefaultAsync(s => s.QuestionGid == question.Gid && s.AccountId == account.Id);
                var saved = row is null ? null : Api.ParseJson(row.ScriptJson, null);
                return new
                {
                    questionGid = question.Gid,
                    saved,
                    script = saved,
                    currentContentVersion = LessonScripts.QuestionFingerprint(question),
                    invalidOptionRefs = row is null
                        ? new List<string>()
                        : LessonScripts.InvalidOptionRefs(row.ScriptJson, question),
                    rev = row?.Rev ?? 0,
                    updatedAt = row?.UpdatedAt ?? 0,
                };
            }),

        new("qbank_save_lesson_script", "整份保存一道题的共用讲解脚本",
            "传入完整 LessonScript；服务端按与 App 相同规则校验（版本、指纹、步骤、选项引用、体积）。"
            + "只写共用脚本，不碰个人状态与作答。",
            Schema(Props(
                ("questionGid", Str("题目 gid")),
                ("script", ObjSchema("完整 LessonScript 对象"))),
                ["questionGid", "script"]),
            async (account, args, db, deviceId) =>
            {
                var question = await RequireQuestionAsync(db, account.Id, args);
                if (!args.TryGetProperty("script", out var script) || script.ValueKind != JsonValueKind.Object)
                {
                    throw new McpToolException("script 必须是完整 LessonScript 对象");
                }
                var scriptJson = script.GetRawText();
                if (System.Text.Encoding.UTF8.GetByteCount(scriptJson) > 100 * 1024)
                {
                    throw new McpToolException("讲解脚本不能超过 100KB");
                }
                var issues = LessonScripts.ValidateLessonScript(script, question, out var contentVersion);
                if (issues.Count > 0)
                {
                    throw new McpToolException("讲解脚本不合法：" + string.Join("；", issues));
                }
                var fingerprint = LessonScripts.QuestionFingerprint(question);
                if (contentVersion != fingerprint)
                {
                    throw new McpToolException(
                        $"FINGERPRINT_MISMATCH：contentVersion 与当前题目不一致（期望 {fingerprint}）");
                }

                var now = Api.Now();
                var row = await db.LessonScripts
                    .FirstOrDefaultAsync(s => s.QuestionGid == question.Gid && s.AccountId == account.Id);
                if (row is null)
                {
                    row = new LessonScriptRow
                    {
                        QuestionGid = question.Gid,
                        AccountId = account.Id,
                        Rev = 0,
                    };
                    db.LessonScripts.Add(row);
                }
                row.ScriptJson = scriptJson;
                row.ContentVersion = contentVersion;
                row.Rev += 1;
                row.UpdatedAt = now;
                Accounts.RecordChange(db, account.Id, "lesson_script", question.Gid, "upsert", row.Rev, now);
                SyncPush.RecordRevision(db, account.Id, "lesson_script", question.Gid, row.Rev,
                    Api.ParseJson(scriptJson, null), deviceId, now);
                Audit.Write(db, account.Id, deviceId, "mcp.lesson.save", "lesson_script",
                    question.Gid, "applied", now);
                await db.SaveChangesAsync();
                return new { ok = true, questionGid = question.Gid, rev = row.Rev, currentContentVersion = fingerprint };
            }),

        new("qbank_list_revisions", "列修订历史",
            "列出某个内容对象（question / paper / lesson_script 等）的历史修订，用于冲突对比与回滚。",
            Schema(Props(
                ("entity", Str("实体：question / paper / lesson_script / library / set")),
                ("gid", Str("对象 gid")),
                ("limit", Num("最多返回几条，默认 50"))),
                ["entity", "gid"]),
            async (account, args, db, _) =>
            {
                var entity = RequireString(args, "entity").Trim().ToLowerInvariant();
                var gid = RequireString(args, "gid");
                if (!await SyncPush.OwnsEntityAsync(db, account.Id, entity, gid))
                {
                    throw new McpToolException($"找不到 {entity} {gid} 的修订历史");
                }
                var take = Math.Clamp(Api.Int(args, "limit", 50), 1, 200);
                var rows = await db.Revisions.AsNoTracking()
                    .Where(r => r.AccountId == account.Id && r.Entity == entity && r.Gid == gid)
                    .OrderByDescending(r => r.Rev)
                    .Take(take)
                    .ToListAsync();
                return new
                {
                    entity,
                    gid,
                    revisions = rows.Select(r => new
                    {
                        rev = r.Rev,
                        payload = Api.ParseJson(r.PayloadJson, null),
                        actorDeviceId = r.ActorDeviceId,
                        createdAt = r.CreatedAt,
                    }),
                };
            }),

        new("qbank_list_audit", "列审计日志",
            "最近的服务端操作审计（只记元数据，不含作答正文与密钥）。",
            Schema(Props(("limit", Num("最多返回几条，默认 50"))), []),
            async (account, args, db, _) =>
            {
                var take = Math.Clamp(Api.Int(args, "limit", 50), 1, 200);
                var rows = await db.AuditLogs.AsNoTracking()
                    .Where(a => a.AccountId == account.Id)
                    .OrderByDescending(a => a.Id)
                    .Take(take)
                    .ToListAsync();
                return new
                {
                    items = rows.Select(a => new
                    {
                        id = a.Id,
                        action = a.Action,
                        entity = a.Entity,
                        gid = a.Gid,
                        result = a.Result,
                        deviceId = a.DeviceId,
                        createdAt = a.CreatedAt,
                    }),
                };
            }),
    ];

    // ---------------------------------------------------------------- 共用辅助

    private sealed class McpToolException(string message) : Exception(message);

    private static async Task<Paper> RequirePaperAsync(QBankDbContext db, string accountId, JsonElement args)
    {
        var gid = RequireString(args, "paperGid");
        return await ContentStore.LoadPaperAsync(db, accountId, gid)
               ?? throw new McpToolException($"找不到试卷 {gid}");
    }

    private static async Task<Question> RequireQuestionAsync(QBankDbContext db, string accountId, JsonElement args)
    {
        var gid = RequireString(args, "questionGid");
        return await ContentStore.LoadQuestionAsync(db, accountId, gid)
               ?? throw new McpToolException($"找不到题目 {gid}");
    }

    private static string RequireString(JsonElement args, string name)
    {
        var value = Api.Text(args, name).Trim();
        if (value.Length == 0) throw new McpToolException($"缺少参数 {name}");
        return value;
    }

    private static bool Flag(JsonElement args, string name) =>
        args.TryGetProperty(name, out var value)
        && (value.ValueKind == JsonValueKind.True
            || (value.ValueKind == JsonValueKind.Number && value.TryGetInt32(out var n) && n != 0));

    /// <summary>把当前题目 DTO 与 patch 合并成一份完整载荷，再交给 FillQuestion 铺写。</summary>
    private static JsonElement MergeQuestionPatch(Question question, JsonElement patch)
    {
        using var current = JsonDocument.Parse(
            JsonSerializer.Serialize(ContentStore.QuestionDto(question), Api.PushJson));
        var merged = new Dictionary<string, JsonElement>();
        foreach (var property in current.RootElement.EnumerateObject())
        {
            merged[property.Name] = property.Value.Clone();
        }
        foreach (var property in patch.EnumerateObject())
        {
            merged[property.Name] = property.Value.Clone();
        }
        using var output = JsonDocument.Parse(JsonSerializer.Serialize(merged, Api.PushJson));
        return output.RootElement.Clone();
    }

    private static async Task<Question> ApplyQuestionPatchAsync(
        QBankDbContext db, string accountId, string gid, JsonElement patch, int baseRev, string deviceId)
    {
        var question = await ContentStore.LoadQuestionAsync(db, accountId, gid)
                       ?? throw new McpToolException($"找不到题目 {gid}");
        var expected = baseRev >= 0 ? baseRev : question.Rev;
        if (expected != question.Rev)
        {
            throw new McpToolException(
                $"REVISION_CONFLICT：baseRev={expected} 已被服务端 rev={question.Rev} 取代");
        }
        var now = Api.Now();
        var merged = MergeQuestionPatch(question, patch);
        var previousScore = question.Score;
        var previousType = question.Type;
        ContentStore.FillQuestion(question, merged, now);
        await QuestionBatchPolicy.MarkManualAsync(db, accountId, question, previousScore, previousType, now);
        if (patch.TryGetProperty("position", out var position) && position.TryGetInt32(out var pos))
        {
            question.Position = pos;
        }
        question.Rev += 1;
        question.UpdatedAt = now;
        Accounts.RecordChange(db, accountId, "question", question.Gid, "upsert", question.Rev, now);
        SyncPush.RecordRevision(db, accountId, "question", question.Gid, question.Rev,
            ContentStore.QuestionDto(question), deviceId, now);
        Audit.Write(db, accountId, deviceId, "mcp.question.update", "question", question.Gid,
            "applied", now);
        return question;
    }

    private static string Snippet(string stem)
    {
        var text = (stem ?? "").Replace("\r", " ").Replace("\n", " ").Trim();
        return text.Length <= 140 ? text : text[..140] + "…";
    }

    private static JsonElement Parse(string json)
    {
        using var document = JsonDocument.Parse(json);
        return document.RootElement.Clone();
    }

    private static Dictionary<string, object> Props(params (string Name, object Schema)[] entries) =>
        entries.ToDictionary(entry => entry.Name, entry => entry.Schema);

    private static object Schema(Dictionary<string, object> properties, string[] required) => new
    {
        type = "object",
        properties,
        required,
        additionalProperties = false,
    };

    private static object Str(string description) => new { type = "string", description };

    private static object Num(string description) => new { type = "number", description };

    private static object Bool(string description) => new { type = "boolean", description };

    private static object ObjSchema(string description) => new
    {
        type = "object",
        description,
        additionalProperties = true,
    };
}
