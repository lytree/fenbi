using System.Text.Json;
using Microsoft.EntityFrameworkCore;
using QBank.Server.Data;
using QBank.Server.Data.Entities;

namespace QBank.Server.Domain;

public sealed record ImportCommitOptions(
    string TargetPaperGid,
    string NewPaperName,
    string SetGid,
    string LibraryGid,
    string DuplicateStrategy,
    long BaseRev);

public sealed record ImportCommitItemResult(
    string TempId,
    string QuestionGid,
    string Action,
    int Position,
    List<QuestionCompleteness.Issue> Issues);

/// <summary>导入确认的事务边界；端点负责鉴权、读取请求和 HTTP 映射。</summary>
public static class ImportCommitService
{
    public static async Task<(List<ImportCommitItemResult>? Results, string? Error)> CommitAsync(
        QBankDbContext db,
        Account account,
        ImportRow import,
        JsonElement root,
        string deviceId,
        long now,
        CancellationToken cancellationToken = default)
    {
        // 提交后响应可能丢失。先重放已确认的结果，避免重试时再次追加题目或误报任务版本冲突。
        if (import.Status == "confirmed" && import.ConfirmedAt > 0)
            return (DeserializeResults(import.ResultJson), null);
        if (import.Status != "ready")
            return (null, "当前导入任务不是可确认状态，请重新上传");

        var options = ReadOptions(root);
        // 外层 baseRev 对应导入预览的更新时间，覆盖单题时还要单独核对题目修订号。
        if (options.BaseRev != 0 && options.BaseRev != import.UpdatedAt)
            return (null, "IMPORT_REVISION_CONFLICT");

        var items = ReadItems(root, import);
        if (items.Count == 0) return (null, "没有可导入的题目");
        if (items.Count > 20000) return (null, "单次最多导入 20000 题");
        if (options.DuplicateStrategy is not ("ask" or "skip" or "new" or "overwrite"))
            return (null, "重复题处理策略无效");
        if (options.TargetPaperGid.Length == 0 && options.NewPaperName.Trim().Length == 0)
            return (null, "请选择已有试卷或填写新试卷名称");

        var existingPaper = options.TargetPaperGid.Length > 0
            ? await ContentStore.LoadPaperAsync(db, account.Id, options.TargetPaperGid)
            : null;
        if (options.TargetPaperGid.Length > 0 && existingPaper is null)
            return (null, "找不到目标试卷");

        var setGid = options.SetGid;
        if (existingPaper is null)
        {
            var resolved = await ResolveNewPaperSetAsync(db, account, options, now, cancellationToken);
            if (resolved.Error is not null) return (null, resolved.Error);
            setGid = resolved.Gid;
        }

        var existingByStem = new Dictionary<string, Question>(StringComparer.Ordinal);
        if (existingPaper is not null)
        {
            var existing = await db.Questions.Where(q => q.PaperGid == existingPaper.Gid).ToListAsync(cancellationToken);
            foreach (var question in existing)
            {
                var key = StemKey(question.Stem);
                if (key.Length > 0 && !existingByStem.ContainsKey(key)) existingByStem[key] = question;
            }
        }

        var results = new List<ImportCommitItemResult>();
        var planned = new List<PlannedItem>();
        var seenTemp = new HashSet<string>(StringComparer.Ordinal);
        for (var i = 0; i < items.Count; i++)
        {
            var raw = items[i];
            var tempId = Api.Text(raw, "tempId", Api.Text(raw, "importTempId", $"row-{i + 1}"));
            if (!seenTemp.Add(tempId)) return (null, $"题目临时标识重复：{tempId}");
            var selected = !raw.TryGetProperty("selected", out var sel) || sel.ValueKind != JsonValueKind.False;
            if (!selected)
            {
                results.Add(new(tempId, "", "skipped", i, []));
                continue;
            }

            JsonElement payload;
            try { payload = ImportCommit.ToQuestionPayload(raw); }
            catch (Exception ex) when (ex is InvalidDataException or JsonException)
            {
                return (null, $"第 {i + 1} 题格式无效：{ex.Message}");
            }

            var probe = new Question();
            ContentStore.FillQuestion(probe, payload, now);
            var report = QuestionCompleteness.Evaluate(probe);
            var errors = report.Issues.Where(x => x.Severity == "error").ToList();
            if (errors.Count > 0)
            {
                results.Add(new(tempId, "", "invalid", i, errors));
                continue;
            }

            var duplicateOf = Api.Text(raw, "duplicateOf");
            var baseRev = Api.Int(raw, "baseRev", -1);
            var action = Api.Text(raw, "action");
            if (action.Length == 0)
            {
                if (duplicateOf.Length == 0 && existingByStem.TryGetValue(StemKey(probe.Stem), out var duplicate))
                {
                    duplicateOf = duplicate.Gid;
                    if (baseRev < 0) baseRev = duplicate.Rev;
                }
                action = duplicateOf.Length > 0 && options.DuplicateStrategy != "new"
                    ? options.DuplicateStrategy == "overwrite" ? "overwrite"
                    : options.DuplicateStrategy == "skip" ? "skip" : "needs_choice"
                    : "new";
            }
            if (action is not ("new" or "skip" or "overwrite" or "needs_choice"))
                return (null, $"第 {i + 1} 题的重复处理动作无效");
            if (action == "needs_choice")
            {
                results.Add(new(tempId, duplicateOf, "needs_choice", i,
                    [new("DUPLICATE_STEM", "duplicateOf", "与目标试卷中的题干重复，请选择跳过、新建或覆盖", "warning")]));
                continue;
            }
            if (action == "overwrite" && duplicateOf.Length == 0)
                return (null, $"第 {i + 1} 题缺少要覆盖的目标题");
            if (action == "overwrite" && baseRev < 0)
                return (null, $"覆盖第 {i + 1} 题时缺少 baseRev");
            planned.Add(new(payload, action, duplicateOf, Api.Int(raw, "position", -1), tempId, baseRev, raw.Clone()));
        }

        if (results.Any(r => r.Action == "invalid"))
            return (results, "请先修正标记为错误的题目；缺答案和缺解析可作为待补全项保留");
        if (results.Any(r => r.Action == "needs_choice"))
            return (results, "DUPLICATE_CHOICE_REQUIRED");
        if (planned.Count == 0) return (null, "没有选中的题目");

        await using var tx = await db.Database.BeginTransactionAsync(cancellationToken);
        Paper paper;
        if (existingPaper is null)
        {
            paper = new Paper
            {
                Gid = Guid.NewGuid().ToString(), SetGid = setGid, Name = options.NewPaperName.Trim(),
                SortOrder = await ContentStore.NextPaperOrderAsync(db, setGid),
                SourceKind = "other", Rev = 0, ContentRev = 0, UpdatedAt = now,
            };
            db.Papers.Add(paper);
        }
        else paper = existingPaper;

        var nextPosition = await db.Questions.Where(q => q.PaperGid == paper.Gid)
            .MaxAsync(q => (int?)q.Position, cancellationToken) ?? -1;
        foreach (var item in planned)
        {
            if (item.Action == "skip")
            {
                results.Add(new(item.TempId, item.ExistingGid, "skipped", item.Position, []));
                continue;
            }

            if (item.Action == "overwrite")
            {
                var question = await db.Questions.FirstOrDefaultAsync(q =>
                    q.Gid == item.ExistingGid && q.PaperGid == paper.Gid, cancellationToken);
                if (question is null) return (null, $"要覆盖的题目不存在或不属于目标试卷：{item.ExistingGid}");
                if (question.Rev != item.BaseRev)
                    return (null, $"题目 {item.ExistingGid} 已被修改，请刷新后重试");
                ContentStore.FillQuestion(question, item.Payload, now);
                question.Rev += 1;
                Accounts.RecordChange(db, account.Id, "question", question.Gid, "upsert", question.Rev, now);
                SyncPush.RecordRevision(db, account.Id, "question", question.Gid, question.Rev,
                    ContentStore.QuestionDto(question), deviceId, now);
                results.Add(new(item.TempId, question.Gid, "updated", question.Position,
                    QuestionCompleteness.Evaluate(question).Issues.ToList()));
            }
            else
            {
                var position = item.Position >= 0 ? item.Position : ++nextPosition;
                nextPosition = Math.Max(nextPosition, position);
                var question = ContentStore.NewQuestion(item.Payload, paper.Gid, position, now);
                question.Gid = Guid.NewGuid().ToString();
                db.Questions.Add(question);
                Accounts.RecordChange(db, account.Id, "question", question.Gid, "upsert", 1, now);
                SyncPush.RecordRevision(db, account.Id, "question", question.Gid, 1,
                    ContentStore.QuestionDto(question), deviceId, now);
                results.Add(new(item.TempId, question.Gid, "created", position,
                    QuestionCompleteness.Evaluate(question).Issues.ToList()));
            }
        }

        // 先在同一事务内保存新增/更新题目，再由数据库汇总整卷分值。
        await db.SaveChangesAsync(cancellationToken);
        paper.Rev += 1;
        paper.ContentRev += 1;
        paper.UpdatedAt = now;
        paper.TotalScore = await db.Questions.Where(q => q.PaperGid == paper.Gid)
            .SumAsync(q => q.Score, cancellationToken);
        Accounts.RecordChange(db, account.Id, "paper", paper.Gid, "upsert", paper.Rev, now);
        SyncPush.RecordRevision(db, account.Id, "paper", paper.Gid, paper.Rev,
            ContentStore.PaperDto(paper), deviceId, now);

        import.Status = "confirmed";
        import.TargetPaperGid = paper.Gid;
        import.ConfirmedAt = now;
        import.UpdatedAt = now;
        import.ResultJson = JsonSerializer.Serialize(results, JsonSerializerOptions.Web);
        Audit.Write(db, account.Id, deviceId, "imports.commit", "import", import.ImportId, "confirmed", now);
        await db.SaveChangesAsync(cancellationToken);
        await tx.CommitAsync(cancellationToken);
        return (results, null);
    }

    private sealed record PlannedItem(
        JsonElement Payload, string Action, string ExistingGid, int Position,
        string TempId, int BaseRev, JsonElement Raw);

    private static string StemKey(string stem) =>
        new string((stem ?? "").Where(c => !char.IsWhiteSpace(c)).ToArray());

    private static ImportCommitOptions ReadOptions(JsonElement root)
    {
        var target = root.TryGetProperty("target", out var t) && t.ValueKind == JsonValueKind.Object ? t : root;
        return new ImportCommitOptions(
            Api.Text(target, "paperGid"),
            Api.Text(target, "paperName"),
            Api.Text(target, "setGid"),
            Api.Text(target, "libraryGid"),
            Api.Text(root, "duplicateStrategy", "ask"),
            root.TryGetProperty("baseRev", out var revNode) && revNode.ValueKind == JsonValueKind.Number
                && revNode.TryGetInt64(out var baseRev) ? baseRev : 0);
    }

    private static async Task<(string Gid, string? Error)> ResolveNewPaperSetAsync(
        QBankDbContext db, Account account, ImportCommitOptions options, long now,
        CancellationToken cancellationToken)
    {
        if (options.SetGid.Length > 0)
        {
            var owns = await db.PaperSets.AnyAsync(s => s.Gid == options.SetGid &&
                db.Libraries.Any(l => l.Gid == s.LibraryGid && l.AccountId == account.Id), cancellationToken);
            return owns ? (options.SetGid, null) : ("", "找不到目标题组");
        }

        var libraryGid = options.LibraryGid;
        if (libraryGid.Length > 0)
        {
            var ownsLibrary = await db.Libraries.AnyAsync(l =>
                l.Gid == libraryGid && l.AccountId == account.Id, cancellationToken);
            if (!ownsLibrary) return ("", "找不到目标题库");
        }
        else
        {
            libraryGid = await db.Libraries.Where(l => l.AccountId == account.Id)
                .OrderBy(l => l.UpdatedAt).Select(l => l.Gid).FirstOrDefaultAsync(cancellationToken) ?? "";
        }

        if (libraryGid.Length == 0)
        {
            libraryGid = Guid.NewGuid().ToString();
            db.Libraries.Add(new Library
            {
                Gid = libraryGid, AccountId = account.Id, Name = "默认题库", Visibility = "private",
                Rev = 1, UpdatedAt = now,
            });
            Accounts.RecordChange(db, account.Id, "library", libraryGid, "upsert", 1, now);
        }

        var setGid = Guid.NewGuid().ToString();
        db.PaperSets.Add(new PaperSet
        {
            SortOrder = await ContentStore.NextSetOrderAsync(db, account.Id, ""),
            Gid = setGid, LibraryGid = libraryGid, Title = "导入试卷", Rev = 1, UpdatedAt = now,
        });
        Accounts.RecordChange(db, account.Id, "set", setGid, "upsert", 1, now);
        return (setGid, null);
    }

    private static List<JsonElement> ReadItems(JsonElement root, ImportRow import)
    {
        if (root.TryGetProperty("questions", out var q) && q.ValueKind == JsonValueKind.Array)
            return FlattenQuestionElements(q);
        if (root.TryGetProperty("items", out var items) && items.ValueKind == JsonValueKind.Array)
            return FlattenQuestionElements(items);

        using var doc = JsonDocument.Parse(import.CandidatesJson);
        var first = doc.RootElement.EnumerateArray().FirstOrDefault();
        if (first.ValueKind == JsonValueKind.Undefined) return [];
        return FlattenQuestionElements(first.GetProperty("questions"));
    }

    /// <summary>GET candidates 是组数组 {questions}；确认请求既接受平铺题，也接受原样回传组。</summary>
    private static List<JsonElement> FlattenQuestionElements(JsonElement array)
    {
        var result = new List<JsonElement>();
        foreach (var element in array.EnumerateArray())
        {
            if (element.ValueKind != JsonValueKind.Object) continue;
            if (element.TryGetProperty("questions", out var nested) && nested.ValueKind == JsonValueKind.Array
                && !element.TryGetProperty("stem", out _))
            {
                result.AddRange(FlattenQuestionElements(nested));
            }
            else result.Add(element.Clone());
        }
        return result;
    }

    private static List<ImportCommitItemResult>? DeserializeResults(string json) =>
        string.IsNullOrWhiteSpace(json) ? null :
            JsonSerializer.Deserialize<List<ImportCommitItemResult>>(json, JsonSerializerOptions.Web);
}
