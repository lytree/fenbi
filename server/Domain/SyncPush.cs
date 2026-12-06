using System.Text.Json;
using Microsoft.EntityFrameworkCore;

namespace QBank.Server.Domain;

public sealed record PushResult(int Index, string Status, int? Rev = null, long? Seq = null,
    int? ServerRev = null, object? ServerPayload = null, object? Error = null, object? Value = null);

/// <summary>同步上行：按实体分派、幂等落库与修订历史登记。</summary>
public static class SyncPush
{
    public static PushResult PushApplied(int index, int rev, long seq) =>
        new(index, "applied", Rev: rev, Seq: seq);

    public static PushResult PushConflict(int index, int serverRev, object? serverPayload = null) =>
        new(index, "conflict", ServerRev: serverRev, ServerPayload: serverPayload);

    public static PushResult PushRejected(int index, string code, string message, object? details = null) =>
        new(index, "rejected", Error: new { code, message, details });

    public static async Task<bool> OwnsEntityAsync(QBankDbContext db, string accountId, string entity, string gid) =>
        entity switch
        {
            "question" or "lesson_script" or "note" or "favorite" =>
                await ContentStore.LoadQuestionAsync(db, accountId, gid) is not null,
            "paper" => await ContentStore.LoadPaperAsync(db, accountId, gid) is not null,
            "set" => await ContentStore.LoadSetAsync(db, accountId, gid) is not null,
            "library" => await db.Libraries.AnyAsync(l => l.Gid == gid),
            "record" => await RecordStore.OwnsRecordAsync(db, accountId, gid),
            "record_answer" => await RecordStore.LoadAnswerAsync(db, accountId, gid) is not null,
            _ => false,
        };

    public static async Task<object?> LoadChangePayloadAsync(QBankDbContext db, string accountId, string entity,
        string gid, string contextGid = "")
    {
        switch (entity)
        {
            case "question":
            {
                var question = await ContentStore.LoadQuestionAsync(db, accountId, gid);
                return question is null ? null : ContentStore.QuestionDto(question);
            }
            case "paper":
            {
                var paper = await ContentStore.LoadPaperAsync(db, accountId, gid);
                return paper is null ? null : ContentStore.PaperDto(paper);
            }
            case "set":
            {
                var set = await ContentStore.LoadSetAsync(db, accountId, gid);
                return set is null ? null : new
                {
                    gid = set.Gid,
                    libraryGid = set.LibraryGid,
                    title = set.Title,
                    source = set.Source,
                    archived = set.Archived != 0,
                    rev = set.Rev,
                    updatedAt = set.UpdatedAt,
                };
            }
            case "library":
            {
                var library = await db.Libraries.AsNoTracking().FirstOrDefaultAsync(l => l.Gid == gid);
                return library is null ? null : new
                {
                    gid = library.Gid,
                    name = library.Name,
                    visibility = library.Visibility,
                    rev = library.Rev,
                    updatedAt = library.UpdatedAt,
                };
            }
            case "lesson_script":
            {
                var row = await db.LessonScripts.AsNoTracking()
                    .FirstOrDefaultAsync(s => s.AccountId == accountId && s.QuestionGid == gid);
                return row is null ? null : Api.ParseJson(row.ScriptJson, null);
            }
            case "note":
            {
                var row = await db.Notes.AsNoTracking()
                    .FirstOrDefaultAsync(n => n.AccountId == accountId && n.QuestionGid == gid);
                return row is null ? null : new { text = row.Text, rev = row.Rev, updatedAt = row.UpdatedAt };
            }
            case "favorite":
            {
                var row = await db.Favorites.AsNoTracking()
                    .FirstOrDefaultAsync(f => f.AccountId == accountId && f.QuestionGid == gid);
                return row is null ? null : new
                {
                    value = row.Value != 0,
                    rev = row.Rev,
                    updatedAt = row.UpdatedAt,
                };
            }
            case "record":
            {
                var row = await db.Records.AsNoTracking()
                    .FirstOrDefaultAsync(r => r.Gid == gid && r.AccountId == accountId);
                return row is null ? null : RecordStore.ToDto(row);
            }
            case "record_answer":
            {
                RecordAnswerRow? row = null;
                if (contextGid.Length > 0)
                {
                    row = await db.RecordAnswers.AsNoTracking()
                        .FirstOrDefaultAsync(a => a.RecordGid == contextGid && a.QuestionGid == gid
                            && db.Records.Any(r => r.Gid == contextGid && r.AccountId == accountId));
                }
                row ??= await RecordStore.LoadAnswerAsync(db, accountId, gid);
                return row is null ? null : RecordStore.ToDto(row);
            }
            default:
                return null;
        }
    }

    /// <summary>把一次写操作的内容快照登记进修订历史（由调用方负责 SaveChanges）。</summary>
    public static Revision RecordRevision(QBankDbContext db, string accountId, string entity, string gid, int rev,
        object? payload, string deviceId, long now)
    {
        var revision = new Revision
        {
            AccountId = accountId,
            Entity = entity,
            Gid = gid,
            Rev = rev,
            PayloadJson = JsonSerializer.Serialize(payload, JsonSerializerOptions.Web),
            ActorDeviceId = deviceId,
            CreatedAt = now,
        };
        db.Revisions.Add(revision);
        return revision;
    }

    public static void ApplyPaper(Paper paper, JsonElement payload, long now)
    {
        paper.Name = Api.Text(payload, "name", paper.Name);
        paper.Description = Api.Text(payload, "description", paper.Description);
        paper.Mode = Api.Text(payload, "mode", paper.Mode);
        if (payload.TryGetProperty("durationMin", out _)) paper.DurationMin = Api.Int(payload, "durationMin", paper.DurationMin);
        if (payload.TryGetProperty("totalScore", out _)) paper.TotalScore = Api.Number(payload, "totalScore", paper.TotalScore);
        paper.Profile = Api.Text(payload, "profile", paper.Profile);
        if (payload.TryGetProperty("configJson", out _) || payload.TryGetProperty("config", out _))
        {
            paper.ConfigJson = Api.JsonText(payload, "configJson", "config");
        }
        if (payload.TryGetProperty("disabled", out var disabled))
        {
            paper.Disabled = disabled.ValueKind == JsonValueKind.True ? 1 : 0;
        }
        paper.UpdatedAt = now;
    }

    public static void ApplySet(PaperSet set, JsonElement payload, long now)
    {
        set.Title = Api.Text(payload, "title", set.Title);
        set.Source = Api.Text(payload, "source", set.Source);
        if (payload.TryGetProperty("archived", out var archived))
        {
            set.Archived = archived.ValueKind == JsonValueKind.True ? 1 : 0;
        }
        set.UpdatedAt = now;
    }

    public static void ApplyLibrary(Library library, JsonElement payload, long now)
    {
        library.Name = Api.Text(payload, "name", library.Name);
        library.Visibility = Api.Text(payload, "visibility", library.Visibility);
        library.UpdatedAt = now;
    }

    public static async Task<PushResult> ApplyPushItemAsync(QBankDbContext db, Account account, int index,
        JsonElement item, string deviceId, long now)
    {
        var entity = Api.Text(item, "entity").Trim().ToLowerInvariant();
        var gid = Api.Text(item, "gid").Trim();
        var op = Api.Text(item, "op", "upsert").Trim().ToLowerInvariant();
        var baseRev = Api.Int(item, "baseRev", 0);
        if (gid.Length == 0) return PushRejected(index, "VALIDATION_FAILED", "缺少 gid");
        if (!item.TryGetProperty("payload", out var payload) || payload.ValueKind != JsonValueKind.Object)
        {
            return PushRejected(index, "VALIDATION_FAILED", "缺少 payload");
        }
        if (op is not ("upsert" or "disable" or "enable"))
        {
            return PushRejected(index, "VALIDATION_FAILED", $"未知操作：{op}");
        }
        if (account.IsStudent() && entity is not ("record" or "record_answer"))
        {
            return PushRejected(index, "FORBIDDEN", "学生只能同步作答记录");
        }

        switch (entity)
        {
            case "question":
            {
                var existing = await ContentStore.LoadQuestionAsync(db, account.Id, gid);
                if (existing is null)
                {
                    if (op != "upsert") return PushRejected(index, "VALIDATION_FAILED", "新题只能 upsert");
                    if (baseRev != 0) return PushConflict(index, 0);
                    var paperGid = Api.Text(payload, "paperGid");
                    var paper = paperGid.Length == 0 ? null : await ContentStore.LoadPaperAsync(db, account.Id, paperGid);
                    if (paper is null) return PushRejected(index, "VALIDATION_FAILED", "新题需要有效的 paperGid");
                    var position = payload.TryGetProperty("position", out var positionValue)
                        && positionValue.TryGetInt32(out var explicitPosition)
                        ? explicitPosition
                        : (await db.Questions.Where(q => q.PaperGid == paperGid)
                            .MaxAsync(q => (int?)q.Position) ?? -1) + 1;
                    var created = ContentStore.NewQuestion(payload, paperGid, position, now);
                    created.Gid = gid;
                    db.Questions.Add(created);
                    var change = Accounts.RecordChange(db, account.Id, "question", gid, "upsert", 1, now);
                    RecordRevision(db, account.Id, "question", gid, 1, ContentStore.QuestionDto(created), deviceId, now);
                    await db.SaveChangesAsync();
                    return PushApplied(index, 1, change.Seq);
                }
                if (baseRev != existing.Rev) return PushConflict(index, existing.Rev, ContentStore.QuestionDto(existing));
                if (op == "disable") existing.Disabled = 1;
                else if (op == "enable") existing.Disabled = 0;
                else ContentStore.FillQuestion(existing, payload, now);
                existing.Rev += 1;
                existing.UpdatedAt = now;
                var questionChange = Accounts.RecordChange(db, account.Id, "question", gid,
                    op == "disable" ? "disable" : "upsert", existing.Rev, now);
                RecordRevision(db, account.Id, "question", gid, existing.Rev, ContentStore.QuestionDto(existing), deviceId, now);
                await db.SaveChangesAsync();
                return PushApplied(index, existing.Rev, questionChange.Seq);
            }
            case "paper":
            {
                var existing = await ContentStore.LoadPaperAsync(db, account.Id, gid);
                if (existing is null)
                {
                    if (op != "upsert") return PushRejected(index, "VALIDATION_FAILED", "新卷只能 upsert");
                    if (baseRev != 0) return PushConflict(index, 0);
                    var setGid = Api.Text(payload, "setGid");
                    var set = setGid.Length == 0 ? null : await ContentStore.LoadSetAsync(db, account.Id, setGid);
                    if (set is null) return PushRejected(index, "VALIDATION_FAILED", "新卷需要有效的 setGid");
                    var paper = new Paper { Gid = gid, SetGid = setGid, Rev = 1, Profile = "GENERAL" };
                    ApplyPaper(paper, payload, now);
                    db.Papers.Add(paper);
                    var change = Accounts.RecordChange(db, account.Id, "paper", gid, "upsert", 1, now);
                    RecordRevision(db, account.Id, "paper", gid, 1, ContentStore.PaperDto(paper), deviceId, now);
                    await db.SaveChangesAsync();
                    return PushApplied(index, 1, change.Seq);
                }
                if (baseRev != existing.Rev) return PushConflict(index, existing.Rev, ContentStore.PaperDto(existing));
                if (op == "disable") existing.Disabled = 1;
                else if (op == "enable") existing.Disabled = 0;
                else ApplyPaper(existing, payload, now);
                existing.Rev += 1;
                existing.UpdatedAt = now;
                var paperChange = Accounts.RecordChange(db, account.Id, "paper", gid,
                    op == "disable" ? "disable" : "upsert", existing.Rev, now);
                RecordRevision(db, account.Id, "paper", gid, existing.Rev, ContentStore.PaperDto(existing), deviceId, now);
                await db.SaveChangesAsync();
                return PushApplied(index, existing.Rev, paperChange.Seq);
            }
            case "set":
            {
                var existing = await ContentStore.LoadSetAsync(db, account.Id, gid);
                if (existing is null)
                {
                    if (op != "upsert") return PushRejected(index, "VALIDATION_FAILED", "新组只能 upsert");
                    if (baseRev != 0) return PushConflict(index, 0);
                    var libraryGid = Api.Text(payload, "libraryGid");
                    var library = libraryGid.Length == 0 ? null : await db.Libraries
                        .FirstOrDefaultAsync(l => l.Gid == libraryGid);
                    if (library is null) return PushRejected(index, "VALIDATION_FAILED", "新组需要有效的 libraryGid");
                    var set = new PaperSet { Gid = gid, LibraryGid = libraryGid, Rev = 1 };
                    ApplySet(set, payload, now);
                    db.PaperSets.Add(set);
                    var change = Accounts.RecordChange(db, account.Id, "set", gid, "upsert", 1, now);
                    RecordRevision(db, account.Id, "set", gid, 1, new
                    {
                        gid = set.Gid,
                        libraryGid = set.LibraryGid,
                        title = set.Title,
                        source = set.Source,
                        archived = set.Archived != 0,
                        rev = set.Rev,
                        updatedAt = set.UpdatedAt,
                    }, deviceId, now);
                    await db.SaveChangesAsync();
                    return PushApplied(index, 1, change.Seq);
                }
                if (op != "upsert") return PushRejected(index, "VALIDATION_FAILED", "组只支持 upsert");
                if (baseRev != existing.Rev) return PushConflict(index, existing.Rev);
                ApplySet(existing, payload, now);
                existing.Rev += 1;
                existing.UpdatedAt = now;
                var setChange = Accounts.RecordChange(db, account.Id, "set", gid, "upsert", existing.Rev, now);
                RecordRevision(db, account.Id, "set", gid, existing.Rev, new
                {
                    gid = existing.Gid,
                    libraryGid = existing.LibraryGid,
                    title = existing.Title,
                    source = existing.Source,
                    archived = existing.Archived != 0,
                    rev = existing.Rev,
                    updatedAt = existing.UpdatedAt,
                }, deviceId, now);
                await db.SaveChangesAsync();
                return PushApplied(index, existing.Rev, setChange.Seq);
            }
            case "library":
            {
                var existing = await db.Libraries.FirstOrDefaultAsync(l => l.Gid == gid);
                if (existing is null)
                {
                    if (op != "upsert") return PushRejected(index, "VALIDATION_FAILED", "新题库只能 upsert");
                    if (baseRev != 0) return PushConflict(index, 0);
                    var library = new Library
                    {
                        Gid = gid,
                        AccountId = account.Id,
                        Name = Api.Text(payload, "name", "未命名题库"),
                        Visibility = "private",
                        Rev = 1,
                    };
                    ApplyLibrary(library, payload, now);
                    db.Libraries.Add(library);
                    var change = Accounts.RecordChange(db, account.Id, "library", gid, "upsert", 1, now);
                    RecordRevision(db, account.Id, "library", gid, 1, new
                    {
                        gid = library.Gid,
                        name = library.Name,
                        visibility = library.Visibility,
                        rev = library.Rev,
                        updatedAt = library.UpdatedAt,
                    }, deviceId, now);
                    await db.SaveChangesAsync();
                    return PushApplied(index, 1, change.Seq);
                }
                if (op != "upsert") return PushRejected(index, "VALIDATION_FAILED", "题库只支持 upsert");
                if (baseRev != existing.Rev) return PushConflict(index, existing.Rev);
                ApplyLibrary(existing, payload, now);
                existing.Rev += 1;
                existing.UpdatedAt = now;
                var libraryChange = Accounts.RecordChange(db, account.Id, "library", gid, "upsert", existing.Rev, now);
                RecordRevision(db, account.Id, "library", gid, existing.Rev, new
                {
                    gid = existing.Gid,
                    name = existing.Name,
                    visibility = existing.Visibility,
                    rev = existing.Rev,
                    updatedAt = existing.UpdatedAt,
                }, deviceId, now);
                await db.SaveChangesAsync();
                return PushApplied(index, existing.Rev, libraryChange.Seq);
            }
            case "lesson_script":
            {
                if (op != "upsert") return PushRejected(index, "VALIDATION_FAILED", "讲解脚本只支持 upsert");
                var question = await ContentStore.LoadQuestionAsync(db, account.Id, gid);
                if (question is null) return PushRejected(index, "VALIDATION_FAILED", "找不到对应题目");
                var fingerprint = LessonScripts.QuestionFingerprint(question);
                var issues = LessonScripts.ValidateLessonScript(payload, question, out var contentVersion);
                if (issues.Count > 0)
                {
                    return PushRejected(index, "VALIDATION_FAILED", "讲解脚本不合法", new { issues });
                }
                if (contentVersion != fingerprint)
                {
                    return PushRejected(index, "FINGERPRINT_MISMATCH", "contentVersion 与当前题目不一致",
                        new { expected = fingerprint, actual = contentVersion });
                }
                var row = await db.LessonScripts
                    .FirstOrDefaultAsync(s => s.QuestionGid == gid && s.AccountId == account.Id);
                if (row is null)
                {
                    if (baseRev != 0) return PushConflict(index, 0);
                    row = new LessonScriptRow { QuestionGid = gid, AccountId = account.Id, Rev = 0 };
                    db.LessonScripts.Add(row);
                }
                else if (baseRev != row.Rev)
                {
                    return PushConflict(index, row.Rev, Api.ParseJson(row.ScriptJson, null));
                }
                row.ScriptJson = payload.GetRawText();
                row.ContentVersion = contentVersion;
                row.Rev += 1;
                row.UpdatedAt = now;
                var scriptChange = Accounts.RecordChange(db, account.Id, "lesson_script", gid, "upsert", row.Rev, now);
                RecordRevision(db, account.Id, "lesson_script", gid, row.Rev, Api.ParseJson(row.ScriptJson, null), deviceId, now);
                await db.SaveChangesAsync();
                return PushApplied(index, row.Rev, scriptChange.Seq);
            }
            case "note":
            {
                if (op != "upsert") return PushRejected(index, "VALIDATION_FAILED", "笔记只支持 upsert");
                var question = await ContentStore.LoadQuestionAsync(db, account.Id, gid);
                if (question is null) return PushRejected(index, "VALIDATION_FAILED", "找不到对应题目");
                var clientUpdatedAt = item.TryGetProperty("clientUpdatedAt", out var stamp) && stamp.TryGetInt64(out var stampValue)
                    ? stampValue : now;
                var text = Api.Text(payload, "text", Api.Text(payload, "note", ""));
                var row = await db.Notes.FirstOrDefaultAsync(n => n.AccountId == account.Id && n.QuestionGid == gid);
                if (row is null)
                {
                    row = new NoteRow { AccountId = account.Id, QuestionGid = gid, Rev = 0 };
                    db.Notes.Add(row);
                }
                else if (baseRev != row.Rev && clientUpdatedAt <= row.UpdatedAt)
                {
                    return new PushResult(index, "merged", Rev: row.Rev,
                        Value: new { text = row.Text, updatedAt = row.UpdatedAt });
                }
                row.Text = text;
                row.Rev += 1;
                row.UpdatedAt = clientUpdatedAt > 0 ? clientUpdatedAt : now;
                var noteChange = Accounts.RecordChange(db, account.Id, "note", gid, "upsert", row.Rev, now);
                RecordRevision(db, account.Id, "note", gid, row.Rev,
                    new { text = row.Text, rev = row.Rev, updatedAt = row.UpdatedAt }, deviceId, now);
                await db.SaveChangesAsync();
                return PushApplied(index, row.Rev, noteChange.Seq);
            }
            case "favorite":
            {
                if (op != "upsert") return PushRejected(index, "VALIDATION_FAILED", "收藏只支持 upsert");
                var question = await ContentStore.LoadQuestionAsync(db, account.Id, gid);
                if (question is null) return PushRejected(index, "VALIDATION_FAILED", "找不到对应题目");
                var clientUpdatedAt = item.TryGetProperty("clientUpdatedAt", out var stamp) && stamp.TryGetInt64(out var stampValue)
                    ? stampValue : now;
                var value = payload.TryGetProperty("value", out var flag) && flag.ValueKind == JsonValueKind.True;
                var row = await db.Favorites.FirstOrDefaultAsync(f => f.AccountId == account.Id && f.QuestionGid == gid);
                if (row is null)
                {
                    row = new FavoriteRow { AccountId = account.Id, QuestionGid = gid, Rev = 0 };
                    db.Favorites.Add(row);
                }
                else if (baseRev != row.Rev && clientUpdatedAt <= row.UpdatedAt)
                {
                    return new PushResult(index, "merged", Rev: row.Rev,
                        Value: new { value = row.Value != 0, updatedAt = row.UpdatedAt });
                }
                row.Value = value ? 1 : 0;
                row.Rev += 1;
                row.UpdatedAt = clientUpdatedAt > 0 ? clientUpdatedAt : now;
                var favoriteChange = Accounts.RecordChange(db, account.Id, "favorite", gid, "upsert", row.Rev, now);
                RecordRevision(db, account.Id, "favorite", gid, row.Rev,
                    new { value = row.Value != 0, rev = row.Rev, updatedAt = row.UpdatedAt }, deviceId, now);
                await db.SaveChangesAsync();
                return PushApplied(index, row.Rev, favoriteChange.Seq);
            }
            case "record":
            {
                // 记录上行后不可变：首次 baseRev=0；之后只允许评分修订（rev 递增，不覆盖历史）
                if (op != "upsert") return PushRejected(index, "VALIDATION_FAILED", "记录只支持 upsert");
                var existing = await db.Records
                    .FirstOrDefaultAsync(r => r.AccountId == account.Id && r.Gid == gid);
                if (existing is null)
                {
                    if (baseRev != 0) return PushConflict(index, 0);
                    var record = new RecordRow { Gid = gid, AccountId = account.Id, Rev = 1 };
                    RecordStore.ApplyRecord(record, payload, now);
                    db.Records.Add(record);
                    var change = Accounts.RecordChange(db, account.Id, "record", gid, "upsert", 1, now);
                    RecordRevision(db, account.Id, "record", gid, 1, RecordStore.ToDto(record), deviceId, now);
                    await db.SaveChangesAsync();
                    return PushApplied(index, 1, change.Seq);
                }
                if (baseRev != existing.Rev) return PushConflict(index, existing.Rev, RecordStore.ToDto(existing));
                // 教师已批改的成绩不能被学生旧端再次上报覆盖；只返回服务端版本。
                if (account.IsStudent() && existing.GradedAt is not null)
                    return PushConflict(index, existing.Rev, RecordStore.ToDto(existing));
                RecordStore.ApplyRecord(existing, payload, now);
                existing.Rev += 1;
                var recordChange = Accounts.RecordChange(db, account.Id, "record", gid, "upsert", existing.Rev, now);
                RecordRevision(db, account.Id, "record", gid, existing.Rev, RecordStore.ToDto(existing), deviceId, now);
                await db.SaveChangesAsync();
                return PushApplied(index, existing.Rev, recordChange.Seq);
            }
            case "record_answer":
            {
                if (op != "upsert") return PushRejected(index, "VALIDATION_FAILED", "逐题结果只支持 upsert");
                var recordGid = Api.Text(payload, "recordGid");
                if (recordGid.Length == 0) return PushRejected(index, "VALIDATION_FAILED", "逐题结果缺少 recordGid");
                if (!await RecordStore.OwnsRecordAsync(db, account.Id, recordGid))
                {
                    return PushRejected(index, "NOT_FOUND", "找不到对应作答记录");
                }
                var existing = await db.RecordAnswers
                    .FirstOrDefaultAsync(a => a.RecordGid == recordGid && a.QuestionGid == gid);
                if (existing is null)
                {
                    if (baseRev != 0) return PushConflict(index, 0);
                    var answer = new RecordAnswerRow { RecordGid = recordGid, QuestionGid = gid, Rev = 1 };
                    RecordStore.ApplyAnswer(answer, payload, now);
                    db.RecordAnswers.Add(answer);
                    var change = Accounts.RecordChange(db, account.Id, "record_answer", gid, "upsert", 1, now);
                    RecordRevision(db, account.Id, "record_answer", gid, 1, RecordStore.ToDto(answer), deviceId, now);
                    await db.SaveChangesAsync();
                    return PushApplied(index, 1, change.Seq);
                }
                if (baseRev != existing.Rev) return PushConflict(index, existing.Rev, RecordStore.ToDto(existing));
                var parentRecord = await db.Records.AsNoTracking().FirstOrDefaultAsync(r => r.Gid == recordGid);
                if (account.IsStudent() && parentRecord?.GradedAt is not null)
                    return PushConflict(index, existing.Rev, RecordStore.ToDto(existing));
                RecordStore.ApplyAnswer(existing, payload, now);
                existing.Rev += 1;
                var answerChange = Accounts.RecordChange(db, account.Id, "record_answer", gid, "upsert", existing.Rev, now);
                RecordRevision(db, account.Id, "record_answer", gid, existing.Rev, RecordStore.ToDto(existing), deviceId, now);
                await db.SaveChangesAsync();
                return PushApplied(index, existing.Rev, answerChange.Seq);
            }
            default:
                return PushRejected(index, "VALIDATION_FAILED", $"暂不支持的实体：{entity}");
        }
    }
}
