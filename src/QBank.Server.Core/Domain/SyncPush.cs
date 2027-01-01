using System.Text.Json;
using System.Text.Json.Nodes;
using Microsoft.EntityFrameworkCore;
using QBank.Server.Contracts;
using QBank.Server.Data.Entities;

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
            "library" => await db.Libraries.AnyAsync(l => l.Gid == gid && l.AccountId == accountId),
            "record" => await RecordStore.OwnsRecordAsync(db, accountId, gid),
            "record_answer" => await RecordStore.LoadAnswerAsync(db, accountId, gid) is not null,
            "record_tombstone" => await db.RecordTombstones.AnyAsync(t => t.RecordGid == gid && t.AccountId == accountId),
            StudyContrastSessionContract.Entity => await ContrastSync.Owns(db,accountId,gid),
            StudyPaceContract.ProfileEntity or StudyPaceContract.ResultEntity => await PaceSync.Owns(db,accountId,entity,gid),
            DailyPlan.Entity => await db.Revisions.AnyAsync(r=>r.AccountId==accountId && r.Entity==entity && r.Gid==gid),
            StudySessionContract.Entity => await db.CalcSessions.AnyAsync(s => s.Gid == gid && s.AccountId == accountId),
            "review_event" => await db.ReviewEvents.AnyAsync(e => e.EventId == gid && e.AccountId == accountId),
            "review_preference" => await db.ReviewPreferences.AnyAsync(p => p.Key == gid && p.AccountId == accountId),
            _ => false,
        };

    public static async Task<object> WithSnapshotAsync(QBankDbContext db, object value, string recordGid, string questionGid)
    {
        var content = await db.RecordQuestionSnapshots.AsNoTracking()
            .Where(s => s.RecordGid == recordGid && s.QuestionGid == questionGid)
            .Select(s => s.ContentJson).FirstOrDefaultAsync();
        if (content is null) return value;
        var payload = JsonSerializer.SerializeToNode(value)!.AsObject();
        payload["questionSnapshot"] = JsonNode.Parse(content);
        return payload;
    }

    public static async Task<object?> LoadChangePayloadAsync(QBankDbContext db, string accountId, string entity, string gid, int? rev = null)
    {
        switch (entity)
        {
            case StudySessionContract.Entity:
                return await StudySync.LoadPayloadAsync(db, accountId, gid, rev);
            case StudyContrastSessionContract.Entity:
                return await ContrastSync.Load(db,accountId,gid,rev);
            case StudyPaceContract.ProfileEntity:
            case StudyPaceContract.ResultEntity:
                return await PaceSync.Load(db,accountId,entity,gid,rev);
            case DailyPlan.Entity:
                return await DailyPlan.Load(db,accountId,gid,rev);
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
                    parentGid = set.ParentGid,
                    title = set.Title,
                    source = set.Source,
                    archived = set.Archived != 0,
                    rev = set.Rev,
                    updatedAt = set.UpdatedAt,
                };
            }
            case "library":
            {
                var library = await db.Libraries.AsNoTracking()
                    .FirstOrDefaultAsync(l => l.Gid == gid && l.AccountId == accountId);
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
                // 老变更只带题号，新的复合键可区分同一题的多次练习。
                var pair = SplitPair(gid);
                var row = pair is null ? null : await db.RecordAnswers.AsNoTracking()
                    .FirstOrDefaultAsync(a => a.RecordGid == pair.Value.Record && a.QuestionGid == pair.Value.Question &&
                        db.Records.Any(r => r.Gid == a.RecordGid && r.AccountId == accountId));
                row ??= await RecordStore.LoadAnswerAsync(db, accountId, gid);
                return row is null ? null : await WithSnapshotAsync(db, RecordStore.ToDto(row), row.RecordGid, row.QuestionGid);
            }
            case "record_item":
            {
                var ids = SplitPair(gid);
                if (ids is null || !await RecordStore.OwnsRecordAsync(db, accountId, ids.Value.Record)) return null;
                var row = await db.RecordItems.AsNoTracking().FirstOrDefaultAsync(i =>
                    i.RecordGid == ids.Value.Record && i.QuestionGid == ids.Value.Question);
                return row is null ? null : await WithSnapshotAsync(db, RecordStore.ToDto(row), row.RecordGid, row.QuestionGid);
            }
            case "draft_answer":
            {
                var ids = SplitPair(gid);
                if (ids is null) return null;
                var row = await db.DraftAnswers.AsNoTracking().FirstOrDefaultAsync(d =>
                    d.RecordGid == ids.Value.Record && d.QuestionGid == ids.Value.Question
                    && db.Records.Any(r => r.Gid == d.RecordGid && r.AccountId == accountId));
                return row is null ? null : RecordStore.ToDto(row);
            }
            case "review_event":
            {
                var row = await db.ReviewEvents.AsNoTracking()
                    .FirstOrDefaultAsync(e => e.EventId == gid && e.AccountId == accountId);
                return row is null ? null : RecordStore.ToDto(row);
            }
            case "review_preference":
            {
                var row = await db.ReviewPreferences.AsNoTracking()
                    .FirstOrDefaultAsync(p => p.Key == gid && p.AccountId == accountId);
                return row is null ? null : RecordStore.ToDto(row);
            }
            case "record_tombstone":
            {
                var row = await db.RecordTombstones.AsNoTracking()
                    .FirstOrDefaultAsync(t => t.RecordGid == gid && t.AccountId == accountId);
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
        paper.SortOrder = Api.Int(payload, "sortOrder", paper.SortOrder);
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
        if (payload.TryGetProperty("sourceKind", out var sourceKind))
        {
            paper.SourceKind = SessionContract.NormalizePaperKind(
                sourceKind.ValueKind == JsonValueKind.String ? sourceKind.GetString() : null) ?? "other";
        }
        if (payload.TryGetProperty("examYear", out _)) paper.ExamYear = Api.Text(payload, "examYear").Trim();
        if (payload.TryGetProperty("examRegion", out _)) paper.ExamRegion = Api.Text(payload, "examRegion").Trim();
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
        // 层级只在显式带上 parentGid 时改：归档、改名这类写操作不该顺手把组挪回顶层。
        if (payload.TryGetProperty("parentGid", out var parentGid))
        {
            set.ParentGid = parentGid.ValueKind == JsonValueKind.String
                ? parentGid.GetString()?.Trim() ?? ""
                : "";
        }
        set.UpdatedAt = now;
    }

    public static void ApplyLibrary(Library library, JsonElement payload, long now)
    {
        library.Name = Api.Text(payload, "name", library.Name);
        library.Visibility = Api.Text(payload, "visibility", library.Visibility);
        library.UpdatedAt = now;
    }

    /// <summary>重试同一条记录时判断是否为同一份内容；指纹优先，没有指纹时比对卷头与时间。</summary>
    private static bool SameRecordContent(RecordRow row, JsonElement payload)
    {
        var fingerprint = Api.Text(payload, "contentFingerprint",
            payload.TryGetProperty("session", out var sessionNode)
            && sessionNode.ValueKind == JsonValueKind.Object
                ? Api.Text(sessionNode, "contentFingerprint")
                : "");
        if (fingerprint.Length > 0 && row.ContentFingerprint.Length > 0)
        {
            return fingerprint == row.ContentFingerprint;
        }

        return Api.Text(payload, "paperGid", row.PaperGid) == row.PaperGid
            && Api.Text(payload, "name", row.Name) == row.Name
            && Api.Text(payload, "status", row.Status) == row.Status
            && (payload.TryGetProperty("startedAt", out var startNode) is false
                || startNode.ValueKind != JsonValueKind.Number
                || startNode.GetInt64() == row.StartedAt)
            && (payload.TryGetProperty("submittedAt", out var submitNode) is false
                || submitNode.ValueKind != JsonValueKind.Number
                || submitNode.GetInt64() == row.SubmittedAt);
    }

    private static bool CompletedRecordIdentityMatches(RecordRow row,JsonElement p)
    {
        bool Number(string name,long value)=>!p.TryGetProperty(name,out var x)||(x.ValueKind==JsonValueKind.Number&&x.TryGetInt64(out var n)&&n==value);
        bool Text(string name,string value)=>!p.TryGetProperty(name,out var x)||(x.ValueKind==JsonValueKind.String&&x.GetString()==value);
        if(!Text("status",row.Status)||!Number("startedAt",row.StartedAt)||!Number("submittedAt",row.SubmittedAt)||!Number("durationSec",row.DurationSec)||!Text("paperGid",row.PaperGid))return false;
        if(!RecordStore.IsServerConfirmed(row.GradingSource))return true;
        var nested=p.TryGetProperty("session",out var session)&&session.ValueKind==JsonValueKind.Object;
        bool SessionText(string name,string value)=>p.TryGetProperty(name,out var direct)?direct.ValueKind==JsonValueKind.String&&direct.GetString()==value:
            !nested||!session.TryGetProperty(name,out var x)||(x.ValueKind==JsonValueKind.String&&x.GetString()==value);
        return Text("mode",row.Mode)&&Text("scope",row.Scope)&&SessionText("sessionMode",row.SessionMode)&&SessionText("sourceType",row.SourceType)&&SessionText("sourceKey",row.SourceKey)&&
            SessionText("contentFingerprint",row.ContentFingerprint)&&SessionText("profileSnapshot",row.ProfileSnapshot)&&SessionText("paperKindSnapshot",row.PaperKindSnapshot);
    }

    private static bool ConfirmedItemMatches(RecordItemRow row,JsonElement p)=>
        Api.Int(p,"position",row.Position)==row.Position&&Api.Text(p,"questionGid",row.QuestionGid)==row.QuestionGid&&
        Api.Text(p,"sourcePaperGid",row.SourcePaperGid)==row.SourcePaperGid&&Api.Text(p,"sourcePaperNameSnapshot",row.SourcePaperNameSnapshot)==row.SourcePaperNameSnapshot&&
        Api.Text(p,"sourceSubjectSnapshot",row.SourceSubjectSnapshot)==row.SourceSubjectSnapshot&&Api.Text(p,"sourceProfileSnapshot",row.SourceProfileSnapshot)==row.SourceProfileSnapshot&&
        Api.Text(p,"sourcePaperKindSnapshot",row.SourcePaperKindSnapshot)==row.SourcePaperKindSnapshot&&Api.Text(p,"sourceScopeKey",row.SourceScopeKey)==row.SourceScopeKey&&Api.Text(p,"contentFingerprint",row.ContentFingerprint)==row.ContentFingerprint;

    private static (string Record, string Question)? SplitPair(string gid)
    {
        var at = gid.IndexOf(':');
        if (at <= 0 || at >= gid.Length - 1) return null;
        return (gid[..at], gid[(at + 1)..]);
    }

    public static void ApplyRecordItem(RecordItemRow row, JsonElement payload, long now)
    {
        row.QuestionGid = Api.Text(payload, "questionGid", row.QuestionGid);
        if (payload.TryGetProperty("position", out _)) row.Position = Math.Max(0, Api.Int(payload, "position", row.Position));
        row.SourcePaperGid = Api.Text(payload, "sourcePaperGid", row.SourcePaperGid);
        row.SourcePaperNameSnapshot = Api.Text(payload, "sourcePaperNameSnapshot", row.SourcePaperNameSnapshot);
        row.SourceSubjectSnapshot = Api.Text(payload, "sourceSubjectSnapshot", row.SourceSubjectSnapshot);
        row.SourceProfileSnapshot = Api.Text(payload, "sourceProfileSnapshot", row.SourceProfileSnapshot);
        row.SourcePaperKindSnapshot = Api.Text(payload, "sourcePaperKindSnapshot", row.SourcePaperKindSnapshot);
        row.SourceScopeKey = Api.Text(payload, "sourceScopeKey", row.SourceScopeKey);
        row.ContentFingerprint = Api.Text(payload, "contentFingerprint", row.ContentFingerprint);
        row.UpdatedAt = now;
    }

    public static void ApplyDraftAnswer(DraftAnswerRow row, JsonElement payload, long now)
    {
        if (payload.TryGetProperty("answerJson", out var answerJson))
        {
            row.AnswerJson = answerJson.ValueKind switch
            {
                JsonValueKind.String => answerJson.GetString() ?? "{}",
                JsonValueKind.Null or JsonValueKind.Undefined => "{}",
                _ => answerJson.GetRawText(),
            };
        }
        else if (payload.TryGetProperty("answer", out var answer) && answer.ValueKind != JsonValueKind.Null)
        {
            row.AnswerJson = answer.GetRawText();
        }
        row.Marked = payload.TryGetProperty("marked", out var marked) && marked.ValueKind == JsonValueKind.True ? 1 : 0;
        if (payload.TryGetProperty("spentSec", out _)) row.SpentSec = Math.Max(0, Api.Int(payload, "spentSec", row.SpentSec));
        row.Dirty = payload.TryGetProperty("dirty", out var dirty) && dirty.ValueKind == JsonValueKind.False ? 0 : 1;
        if (payload.TryGetProperty("localUpdatedAt", out var localUpdatedAt)
            && localUpdatedAt.ValueKind == JsonValueKind.Number
            && localUpdatedAt.TryGetInt64(out var localStamp))
        {
            row.LocalUpdatedAt = Math.Max(0, localStamp);
        }
        row.DeviceId = Api.Text(payload, "deviceId", row.DeviceId);
        row.UpdatedAt = now;
    }

    public static async Task<PushResult> ApplyPushItemAsync(QBankDbContext db, Account account, int index,
        JsonElement item, string deviceId, long now,bool enablePrivateSnapshotVersion2=false)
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

        // S2 attempts have a dedicated server-authoritative clock and will have a dedicated final submission.
        // An old synchronization write must never bypass that clock or fabricate their result.
        if(entity is "record" or "record_answer" or "record_item" or "draft_answer" or "record_tombstone")
        {
            var attemptRecord=entity=="record"?gid:Api.Text(payload,"recordGid",
                entity=="record_tombstone"?gid:SplitPair(gid)?.Record??"");
            if(attemptRecord.Length>0&&await MathTimedReceipt.IsManagedAsync(db,account.Id,attemptRecord))
                return PushRejected(index,"MATH_ATTEMPT_MANAGED","数学限时答卷不可通过旧同步接口提交或修改");
            if(attemptRecord.Length>0&&await EssayAttemptClock.IsManagedAsync(db,account.Id,attemptRecord))
                return PushRejected(index,"ESSAY_ATTEMPT_MANAGED","申论专用会话不可通过旧同步接口提交或修改");
        }

        switch (entity)
        {
            case StudySessionContract.Entity:
                if (!item.TryGetProperty("baseRev", out var studyRev) || studyRev.ValueKind != JsonValueKind.Number ||
                    !studyRev.TryGetInt32(out var studyBaseRev) || studyBaseRev < 0)
                    return PushRejected(index, "VALIDATION_FAILED", "速算场次 baseRev 无效");
                return await StudySync.ApplyAsync(db, account, index, gid, op, studyBaseRev, payload, deviceId, now);
            case StudyContrastSessionContract.Entity:
                return await ContrastSync.Apply(db,account,index,gid,op,Api.Int(item,"baseRev",-1),payload,deviceId,now);
            case StudyPaceContract.ProfileEntity:
            case StudyPaceContract.ResultEntity:
                return await PaceSync.Apply(db,account,index,entity,gid,op,Api.Int(item,"baseRev",-1),payload,deviceId,now);
            case DailyPlan.Entity:
                return await DailyPlan.Save(db,account.Id,index,gid,op,Api.Int(item,"baseRev",-1),payload,deviceId,now);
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
                await PaperVersioning.CaptureOnceAsync(db, account.Id, existing.PaperGid, "publish", now);
                if (op == "disable") existing.Disabled = 1;
                else if (op == "enable") existing.Disabled = 0;
                else
                {
                    var previousScore = existing.Score;
                    var previousType = existing.Type;
                    ContentStore.FillQuestion(existing, payload, now);
                    await QuestionBatchPolicy.MarkManualAsync(db, account.Id, existing, previousScore, previousType, now);
                }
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
                if (payload.TryGetProperty("sourceKind", out var rawKind))
                {
                    var kindText = rawKind.ValueKind == JsonValueKind.String ? rawKind.GetString() : null;
                    if (SessionContract.NormalizePaperKind(kindText) is null)
                    {
                        return PushRejected(index, "VALIDATION_FAILED",
                            "sourceKind 必须是 real / mock / section / exercise / other");
                    }
                }
                var existing = await ContentStore.LoadPaperAsync(db, account.Id, gid);
                if (existing is null)
                {
                    if (op != "upsert") return PushRejected(index, "VALIDATION_FAILED", "新卷只能 upsert");
                    if (baseRev != 0) return PushConflict(index, 0);
                    var setGid = Api.Text(payload, "setGid");
                    var set = setGid.Length == 0 ? null : await ContentStore.LoadSetAsync(db, account.Id, setGid);
                    if (set is null) return PushRejected(index, "VALIDATION_FAILED", "新卷需要有效的 setGid");
                    var paper = new Paper { Gid = gid, SetGid = setGid, Rev = 1, Profile = "GENERAL" };
                    if (!payload.TryGetProperty("sortOrder", out _))
                        paper.SortOrder = await ContentStore.NextPaperOrderAsync(db, setGid);
                    ApplyPaper(paper, payload, now);
                    db.Papers.Add(paper);
                    var change = Accounts.RecordChange(db, account.Id, "paper", gid, "upsert", 1, now);
                    RecordRevision(db, account.Id, "paper", gid, 1, ContentStore.PaperDto(paper), deviceId, now);
                    await db.SaveChangesAsync();
                    return PushApplied(index, 1, change.Seq);
                }
                if (baseRev != existing.Rev) return PushConflict(index, existing.Rev, ContentStore.PaperDto(existing));
                await PaperVersioning.CaptureOnceAsync(db, account.Id, gid, "publish", now);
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
                        .FirstOrDefaultAsync(l => l.Gid == libraryGid && l.AccountId == account.Id);
                    if (library is null) return PushRejected(index, "VALIDATION_FAILED", "新组需要有效的 libraryGid");
                    if (payload.TryGetProperty("parentGid", out var newParentNode))
                    {
                        var parentGid = newParentNode.ValueKind == JsonValueKind.String
                            ? newParentNode.GetString()?.Trim() ?? ""
                            : "";
                        if (parentGid.Length > 0)
                        {
                            var parent = await ContentStore.LoadSetAsync(db, account.Id, parentGid);
                            if (parent is null)
                            {
                                return PushRejected(index, "VALIDATION_FAILED", "父套卷不存在或不属于当前账号",
                                    new { field = "parentGid", parentGid });
                            }
                        }
                    }
                    var set = new PaperSet { Gid = gid, LibraryGid = libraryGid, Rev = 1 };
                    ApplySet(set, payload, now);
                    set.SortOrder = await ContentStore.NextSetOrderAsync(db, account.Id, set.ParentGid);
                    db.PaperSets.Add(set);
                    var change = Accounts.RecordChange(db, account.Id, "set", gid, "upsert", 1, now);
                    RecordRevision(db, account.Id, "set", gid, 1, new
                    {
                        gid = set.Gid,
                        libraryGid = set.LibraryGid,
                        parentGid = set.ParentGid,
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
                if (payload.TryGetProperty("parentGid", out var parentNode)
                    && parentNode.ValueKind == JsonValueKind.String)
                {
                    var parentGid = parentNode.GetString()?.Trim() ?? "";
                    if (parentGid == gid)
                    {
                        return PushRejected(index, "VALIDATION_FAILED", "套卷不能挂在自己下面",
                            new { field = "parentGid", gid });
                    }
                    if (parentGid.Length > 0)
                    {
                        var parent = await ContentStore.LoadSetAsync(db, account.Id, parentGid);
                        if (parent is null)
                        {
                            return PushRejected(index, "VALIDATION_FAILED", "父套卷不存在或不属于当前账号",
                                new { field = "parentGid", parentGid });
                        }
                        // 沿父链往上走：走到自己就说明这次移动会成环
                        var cursor = parent.ParentGid;
                        var guard = 0;
                        while (cursor.Length > 0 && guard++ < 5000)
                        {
                            if (cursor == gid)
                            {
                                return PushRejected(index, "VALIDATION_FAILED", "套卷层级不能成环",
                                    new { field = "parentGid", gid });
                            }
                            cursor = await db.PaperSets.AsNoTracking()
                                .Where(s => s.Gid == cursor)
                                .Select(s => s.ParentGid)
                                .FirstOrDefaultAsync() ?? "";
                        }
                    }
                }
                ApplySet(existing, payload, now);
                existing.Rev += 1;
                existing.UpdatedAt = now;
                var setChange = Accounts.RecordChange(db, account.Id, "set", gid, "upsert", existing.Rev, now);
                RecordRevision(db, account.Id, "set", gid, existing.Rev, new
                {
                    gid = existing.Gid,
                    libraryGid = existing.LibraryGid,
                    parentGid = existing.ParentGid,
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
                var existing = await db.Libraries
                    .FirstOrDefaultAsync(l => l.Gid == gid && l.AccountId == account.Id);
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
                if (await db.RecordTombstones.AnyAsync(t => t.RecordGid == gid))
                    return PushRejected(index, "NOT_FOUND", "作答记录已删除");
                var existing = await db.Records
                    .FirstOrDefaultAsync(r => r.AccountId == account.Id && r.Gid == gid);
                var clientSessionId = Api.Text(payload, "clientSessionId",
                    payload.TryGetProperty("session", out var sessionNode)
                    && sessionNode.ValueKind == JsonValueKind.Object
                        ? Api.Text(sessionNode, "clientSessionId")
                        : "");
                if (existing is null && clientSessionId.Length > 0)
                {
                    var bySession = await db.Records.AsNoTracking().FirstOrDefaultAsync(r =>
                        r.AccountId == account.Id && r.ClientSessionId == clientSessionId);
                    if (bySession is not null)
                    {
                        if (SameRecordContent(bySession, payload))
                        {
                            return new PushResult(index, "merged", Rev: bySession.Rev,
                                Value: new { recordGid = bySession.Gid, clientSessionId });
                        }

                        return PushConflict(index, bySession.Rev, RecordStore.ToDto(bySession));
                    }
                }
                if (existing is null)
                {
                    if (baseRev != 0) return PushConflict(index, 0);
                    var registeredDevice = await db.LearningClients.AnyAsync(c => c.AccountId == account.Id && c.ClientId == deviceId)
                        ? deviceId : "";
                    var record = new RecordRow { Gid = gid, AccountId = account.Id, Rev = 1, SourceDeviceId = registeredDevice };
                    RecordStore.ApplyRecord(record, payload, now);
                    db.Records.Add(record);
                    var change = Accounts.RecordChange(db, account.Id, "record", gid, "upsert", 1, now);
                    RecordRevision(db, account.Id, "record", gid, 1, RecordStore.ToDto(record), deviceId, now);
                    await db.SaveChangesAsync();
                    return PushApplied(index, 1, change.Seq);
                }
                if (baseRev != existing.Rev) return PushConflict(index, existing.Rev, RecordStore.ToDto(existing));
                if (clientSessionId.Length > 0 && existing.ClientSessionId.Length > 0
                    && clientSessionId != existing.ClientSessionId)
                {
                    return PushConflict(index, existing.Rev, RecordStore.ToDto(existing));
                }
                if (!await PrivateAnswerPages.MayApplyRecordAsync(db, account.Id, existing, payload, now))
                    return PushRejected(index, "PRIVATE_PAGES_LOCKED", "已收取原稿，不能重开或改变会话类型/计时");
                // Completed attempts cannot be reopened or have their historical clock/identity overwritten by a legacy writer.
                if(existing.Status==SessionContract.RecordStatusDone&&!CompletedRecordIdentityMatches(existing,payload))
                    return PushConflict(index,existing.Rev,RecordStore.ToDto(existing));
                if(existing.Status==SessionContract.RecordStatusDone && await PrivateAnswerPages.HasCollectionAsync(db,account.Id,gid))
                    return new PushResult(index,"merged",Rev:existing.Rev,Value:RecordStore.ToDto(existing));
                if (existing.SourceDeviceId.Length == 0 && await db.LearningClients.AnyAsync(c => c.AccountId == account.Id && c.ClientId == deviceId))
                    existing.SourceDeviceId = deviceId;
                RecordStore.ApplyRecord(existing, payload, now);
                existing.Rev += 1;
                if (existing.Status == SessionContract.RecordStatusDone)
                {
                    await PrivateAnswerPages.FreezeRecordAsync(db, account.Id, existing, now, deviceId);
                    await db.DraftAnswers.Where(d => d.RecordGid == gid)
                        .ExecuteUpdateAsync(u => u.SetProperty(d => d.DeletedAt, now));
                }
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
                if(payload.TryGetProperty("questionGid",out var answerIdentity)&&(answerIdentity.ValueKind!=JsonValueKind.String||answerIdentity.GetString()!=gid))
                    return PushRejected(index,"VALIDATION_FAILED","逐题结果题目标识与同步键不一致");
                var existing = await db.RecordAnswers
                    .FirstOrDefaultAsync(a => a.RecordGid == recordGid && a.QuestionGid == gid);
                if(existing is null&&await db.PrivateAnswerTransferReceipts.AnyAsync(x=>x.AccountId==account.Id&&x.RecordGid==recordGid&&x.IntroducedCommitment!=0))
                    return PushRejected(index,"PRIVATE_TRANSFER_RECORD_LOCKED","已迁入冻结答卷不能新增答案");
                // Once the private original is bound, legacy answer upserts must not replace it or its report.
                if (existing is not null && (await PrivateAnswerPages.IsBoundAsync(db, account.Id, recordGid, gid)||
                    await db.PrivateAnswerTransferReceipts.AnyAsync(x=>x.AccountId==account.Id&&x.RecordGid==recordGid&&x.IntroducedCommitment!=0)))
                {
                    if (PrivateAnswerPages.SameBoundAnswer(existing,payload))
                        return new PushResult(index,"merged",Rev:existing.Rev,Value:RecordStore.ToDto(existing));
                    return PushConflict(index,existing.Rev,RecordStore.ToDto(existing));
                }
                if (existing is null)
                {
                    if (baseRev != 0) return PushConflict(index, 0);
                    var answer = new RecordAnswerRow { RecordGid = recordGid, QuestionGid = gid, Rev = 1 };
                    RecordStore.ApplyAnswer(answer, payload, now);
                    db.RecordAnswers.Add(answer);
                    await RecordEvidence.FreezeSyncedQuestionAsync(db, account.Id, recordGid, gid,
                        answer.Position, payload, now);
                    await PrivateAnswerPages.BindSyncedAnswerAsync(db,account.Id,answer,now,deviceId);
                    var change = Accounts.RecordChange(db, account.Id, "record_answer", $"{recordGid}:{gid}", "upsert", 1, now);
                    RecordRevision(db, account.Id, "record_answer", gid, 1, RecordStore.ToDto(answer), deviceId, now);
                    await db.SaveChangesAsync();
                    return PushApplied(index, 1, change.Seq);
                }
                if (baseRev != existing.Rev) return PushConflict(index, existing.Rev, RecordStore.ToDto(existing));
                if(RecordStore.IsConfirmedAnswer(existing)&&!await PrivateAnswerPages.HasQuestionCollectionAsync(db,account.Id,recordGid,gid))
                {
                    // A legacy exact/source-compatible refresh is a read-only acknowledgement, not an extra grading revision.
                    if(!PrivateAnswerPages.SameBoundAnswer(existing,payload)||Api.Number(payload,"full",existing.Full)!=existing.Full)
                        return PushConflict(index,existing.Rev,RecordStore.ToDto(existing));
                    return new PushResult(index,"merged",Rev:existing.Rev,Value:RecordStore.ToDto(existing));
                }
                RecordStore.ApplyAnswer(existing, payload, now);
                existing.Rev += 1;
                await PrivateAnswerPages.BindSyncedAnswerAsync(db,account.Id,existing,now,deviceId);
                var answerChange = Accounts.RecordChange(db, account.Id, "record_answer", $"{recordGid}:{gid}", "upsert", existing.Rev, now);
                RecordRevision(db, account.Id, "record_answer", gid, existing.Rev, RecordStore.ToDto(existing), deviceId, now);
                await db.SaveChangesAsync();
                return PushApplied(index, existing.Rev, answerChange.Seq);
            }
            case "record_item":
            {
                if (op != "upsert") return PushRejected(index, "VALIDATION_FAILED", "会话题集只支持 upsert");
                var ids = SplitPair(gid);
                var recordGid = Api.Text(payload, "recordGid", ids?.Record ?? "");
                var questionGid = Api.Text(payload, "questionGid", ids?.Question ?? "");
                if (recordGid.Length == 0 || questionGid.Length == 0)
                {
                    return PushRejected(index, "VALIDATION_FAILED", "会话题集需要 recordGid 与 questionGid");
                }
                if (!await RecordStore.OwnsRecordAsync(db, account.Id, recordGid))
                {
                    return PushRejected(index, "NOT_FOUND", "找不到对应作答记录");
                }
                var existing = await db.RecordItems.FirstOrDefaultAsync(i =>
                    i.RecordGid == recordGid && i.QuestionGid == questionGid);
                if(existing is null&&await db.PrivateAnswerTransferReceipts.AnyAsync(x=>x.AccountId==account.Id&&x.RecordGid==recordGid&&x.IntroducedCommitment!=0))
                    return PushRejected(index,"PRIVATE_TRANSFER_RECORD_LOCKED","已迁入冻结答卷不能新增题目");
                bool authoritative=payload.TryGetProperty("privateSnapshotVersion",out _);
                if(authoritative&&!enablePrivateSnapshotVersion2)
                    return PushRejected(index,"FEATURE_DISABLED","私有权威题面冻结尚未启用");
                if(authoritative&&Api.Int(payload,"privateSnapshotVersion")!=PrivateAnswerSourceEvidence.Version)
                    return PushRejected(index,"PRIVATE_SNAPSHOT_VERSION","不支持的私有题面冻结版本");
                if(authoritative&&existing is not null)
                {
                    try
                    {
                        await PrivateAnswerSourceEvidence.FreezeAsync(db,account.Id,recordGid,questionGid,
                            Api.Int(payload,"position",-1),payload,existing,now);
                        var frozen=await db.RecordQuestionSnapshots.AsNoTracking().SingleAsync(s=>s.RecordGid==recordGid&&s.QuestionGid==questionGid);
                        return new PushResult(index,"merged",Rev:existing.Rev,Value:PrivateAnswerSourceEvidence.ItemDto(existing,frozen));
                    }
                    catch(PrivatePageException e){return PushRejected(index,e.Code,e.Message);}
                }
                if(!authoritative&&existing is not null)
                {
                    var frozen=await db.RecordQuestionSnapshots.AsNoTracking().SingleOrDefaultAsync(s=>s.RecordGid==recordGid&&s.QuestionGid==questionGid);
                    if(PrivateAnswerSourceEvidence.IsAuthoritative(existing,frozen))
                        return Api.Int(payload,"position",existing.Position)==existing.Position&&
                            Api.Text(payload,"contentFingerprint",existing.ContentFingerprint)==existing.ContentFingerprint
                            ?new PushResult(index,"merged",Rev:existing.Rev,Value:PrivateAnswerSourceEvidence.ItemDto(existing,frozen))
                            :PushConflict(index,existing.Rev,PrivateAnswerSourceEvidence.ItemDto(existing,frozen));
                }
                if (existing is null)
                {
                    if (baseRev != 0) return PushConflict(index, 0);
                    var row = new RecordItemRow
                    {
                        RecordGid = recordGid,
                        QuestionGid = questionGid,
                        Rev = 1,
                    };
                    ApplyRecordItem(row, payload, now);
                    if(authoritative)
                    {
                        try{row.ContentFingerprint=await PrivateAnswerSourceEvidence.FreezeAsync(db,account.Id,recordGid,questionGid,row.Position,payload,null,now);}
                        catch(PrivatePageException e){return PushRejected(index,e.Code,e.Message);}
                    }
                    else await RecordEvidence.FreezeSyncedQuestionAsync(db, account.Id, recordGid, questionGid,row.Position,payload,now);
                    db.RecordItems.Add(row);
                    var change = Accounts.RecordChange(db, account.Id, "record_item", gid, "upsert", 1, now);
                    RecordRevision(db, account.Id, "record_item", gid, 1, RecordStore.ToDto(row), deviceId, now);
                    await db.SaveChangesAsync();
                    if(authoritative)
                    {
                        var frozen=await db.RecordQuestionSnapshots.AsNoTracking().SingleAsync(s=>s.RecordGid==recordGid&&s.QuestionGid==questionGid);
                        return new PushResult(index,"applied",Rev:1,Seq:change.Seq,Value:PrivateAnswerSourceEvidence.ItemDto(row,frozen));
                    }
                    return PushApplied(index,1,change.Seq);
                }
                if(await PrivateAnswerPages.HasQuestionCollectionAsync(db,account.Id,recordGid,questionGid))
                    return Api.Int(payload,"position",existing.Position)==existing.Position
                        ? new PushResult(index,"merged",Rev:existing.Rev,Value:RecordStore.ToDto(existing))
                        : PushConflict(index,existing.Rev,RecordStore.ToDto(existing));
                if (baseRev != existing.Rev) return PushConflict(index, existing.Rev, RecordStore.ToDto(existing));
                var historicalParent=await db.Records.AsNoTracking().SingleAsync(r=>r.AccountId==account.Id&&r.Gid==recordGid);
                if(historicalParent.Status==SessionContract.RecordStatusDone&&
                    (RecordStore.IsServerConfirmed(historicalParent.GradingSource)||await db.RecordAnswers.AnyAsync(a=>a.RecordGid==recordGid&&a.QuestionGid==questionGid&&(a.GradingSource=="server_auto"||a.GradingSource=="server_confirmed"||a.GradingSource=="human"||a.ReviewStatus=="confirmed"))))
                    return ConfirmedItemMatches(existing,payload)
                        ?new PushResult(index,"merged",Rev:existing.Rev,Value:RecordStore.ToDto(existing))
                        :PushConflict(index,existing.Rev,RecordStore.ToDto(existing));
                ApplyRecordItem(existing, payload, now);
                existing.Rev += 1;
                var itemChange = Accounts.RecordChange(db, account.Id, "record_item", gid, "upsert", existing.Rev, now);
                RecordRevision(db, account.Id, "record_item", gid, existing.Rev, RecordStore.ToDto(existing), deviceId, now);
                await db.SaveChangesAsync();
                return PushApplied(index, existing.Rev, itemChange.Seq);
            }
            case "draft_answer":
            {
                if (op != "upsert") return PushRejected(index, "VALIDATION_FAILED", "草稿只支持 upsert");
                var ids = SplitPair(gid);
                var recordGid = Api.Text(payload, "recordGid", ids?.Record ?? "");
                var questionGid = Api.Text(payload, "questionGid", ids?.Question ?? "");
                if (recordGid.Length == 0 || questionGid.Length == 0)
                {
                    return PushRejected(index, "VALIDATION_FAILED", "草稿需要 recordGid 与 questionGid");
                }
                if (await db.RecordTombstones.AnyAsync(t => t.RecordGid == recordGid && t.AccountId == account.Id))
                {
                    return PushRejected(index, "GONE", "记录已删除，不再接收草稿");
                }
                if (!await RecordStore.OwnsRecordAsync(db, account.Id, recordGid))
                {
                    return PushRejected(index, "NOT_FOUND", "找不到对应作答记录");
                }
                if(await db.PrivateAnswerTransferReceipts.AnyAsync(x=>x.AccountId==account.Id&&x.RecordGid==recordGid&&x.IntroducedCommitment!=0))
                    return PushRejected(index,"PRIVATE_TRANSFER_RECORD_LOCKED","已迁入冻结答卷不能补写旧草稿");
                var existing = await db.DraftAnswers.IgnoreQueryFilters().FirstOrDefaultAsync(d =>
                    d.RecordGid == recordGid && d.QuestionGid == questionGid);
                var resolution = Api.Text(payload, "resolution").Trim().ToLowerInvariant();
                if (existing?.DeletedAt > 0) return PushRejected(index, "GONE", "已交卷，不再接收草稿");
                if (existing is null)
                {
                    if (baseRev != 0) return PushConflict(index, 0);
                    var draft = new DraftAnswerRow
                    {
                        RecordGid = recordGid,
                        QuestionGid = questionGid,
                        BaseRev = 0,
                        Rev = 1,
                    };
                    ApplyDraftAnswer(draft, payload, now);
                    db.DraftAnswers.Add(draft);
                    var change = Accounts.RecordChange(db, account.Id, "draft_answer", gid, "upsert", 1, now);
                    await db.SaveChangesAsync();
                    return PushApplied(index, 1, change.Seq);
                }

                if (baseRev != existing.Rev)
                {
                    // 显式选择云端：清掉本地 dirty，返回服务端值；显式选择本地才允许覆盖。
                    if (resolution == "use_cloud")
                    {
                        return new PushResult(index, "merged", Rev: existing.Rev,
                            Value: RecordStore.ToDto(existing));
                    }
                    if (resolution != "use_local")
                    {
                        return PushConflict(index, existing.Rev, RecordStore.ToDto(existing));
                    }
                }

                existing.BaseRev = baseRev;
                ApplyDraftAnswer(existing, payload, now);
                existing.Rev += 1;
                var draftChange = Accounts.RecordChange(db, account.Id, "draft_answer", gid, "upsert", existing.Rev, now);
                await db.SaveChangesAsync();
                return PushApplied(index, existing.Rev, draftChange.Seq);
            }
            case "review_event":
            {
                if (op != "upsert") return PushRejected(index, "VALIDATION_FAILED", "复习事件只支持 upsert");
                JsonObject normalized;
                try
                {
                    normalized = SessionContract.NormalizeReviewEvent(JsonNode.Parse(payload.GetRawText()));
                }
                catch (ContractValidationException ex)
                {
                    return PushRejected(index, "VALIDATION_FAILED", ex.Message, new { field = ex.Field });
                }

                var eventId = normalized["eventId"]!.GetValue<string>();
                if (gid != eventId)
                {
                    return PushRejected(index, "VALIDATION_FAILED", "复习事件的 gid 必须等于 eventId");
                }
                var eventType = normalized["eventType"]!.GetValue<string>();
                var recordGid = normalized["recordGid"]!.GetValue<string>();
                var questionGid = normalized["questionGid"]!.GetValue<string>();
                var dedupeKey = normalized["dedupeKey"]!.GetValue<string>();
                var outcome = normalized["outcome"]!.GetValue<string>();
                var occurredAt = normalized["occurredAt"]!.GetValue<long>();

                var answerRev = normalized["recordAnswerRev"] is JsonValue revValue
                    && revValue.TryGetValue<int>(out var revInt) ? revInt : 0;
                var actionId = normalized["actionId"]?.GetValue<string>() ?? "";

                var existing = await db.ReviewEvents.FirstOrDefaultAsync(e =>
                    e.AccountId == account.Id && e.DedupeKey == dedupeKey);
                if (existing is not null)
                {
                    return new PushResult(index, "applied", Rev: 1, Seq: 0,
                        Value: new { accountSeq = existing.AccountSeq, dedupeKey = existing.DedupeKey });
                }

                // 斩题可能发生在从未交卷的题上。这类手动状态没有可挂载的成绩记录，
                // 使用保留的 manual 占位 gid；普通结果与撤回仍必须对应真实记录。
                if(await db.PrivateAnswerTransferReceipts.AnyAsync(x=>x.AccountId==account.Id&&x.RecordGid==recordGid&&x.IntroducedCommitment!=0&&x.ImportedAt>=occurredAt))
                    return PushRejected(index,"PRIVATE_TRANSFER_HISTORY_LOCKED","不能重放迁入答卷的历史复核事件");
                var standaloneManual = eventType == SessionContract.ReviewEventTypeManualOverride
                    && recordGid == SessionContract.ManualRecordGid;
                var ownsRecord = standaloneManual || await RecordStore.OwnsRecordAsync(db, account.Id, recordGid);
                if (!ownsRecord)
                {
                    var tombstoned = await db.RecordTombstones
                        .AnyAsync(t => t.RecordGid == recordGid && t.AccountId == account.Id);
                    if (eventType != SessionContract.ReviewEventTypeWithdrawn || !tombstoned)
                    {
                        return PushRejected(index, "NOT_FOUND", "找不到对应作答记录");
                    }
                }

                var seq = (await db.ReviewEvents.Where(e => e.AccountId == account.Id)
                    .MaxAsync(e => (long?)e.AccountSeq) ?? 0) + 1;
                var row = new ReviewEventRow
                {
                    AccountId = account.Id,
                    EventId = eventId,
                    DedupeKey = dedupeKey,
                    RecordGid = recordGid,
                    QuestionGid = questionGid,
                    EventType = eventType,
                    Outcome = outcome,
                    RecordAnswerRev = answerRev,
                    ActionId = actionId,
                    OccurredAt = occurredAt,
                    AccountSeq = seq,
                    DeviceId = deviceId,
                    PayloadJson = normalized.ToJsonString(),
                    CreatedAt = now,
                };
                db.ReviewEvents.Add(row);
                var eventChange = Accounts.RecordChange(db, account.Id, "review_event", eventId, "upsert", 1, now);
                await db.SaveChangesAsync();
                return new PushResult(index, "applied", Rev: 1, Seq: eventChange.Seq,
                    Value: new { accountSeq = seq, dedupeKey });
            }
            case "review_preference":
            {
                if (op != "upsert") return PushRejected(index, "VALIDATION_FAILED", "复习偏好只支持 upsert");
                if (gid.Length == 0 || gid.Length > 160)
                {
                    return PushRejected(index, "VALIDATION_FAILED", "复习偏好键不合法");
                }
                var value = payload.TryGetProperty("value", out var valueNode)
                    ? valueNode.ValueKind switch
                    {
                        JsonValueKind.String => valueNode.GetString() ?? "",
                        JsonValueKind.True => "true",
                        JsonValueKind.False => "false",
                        JsonValueKind.Null or JsonValueKind.Undefined => "",
                        _ => valueNode.GetRawText(),
                    }
                    : "";
                var existing = await db.ReviewPreferences.FirstOrDefaultAsync(p =>
                    p.AccountId == account.Id && p.Key == gid);
                if (existing is null)
                {
                    if (baseRev != 0) return PushConflict(index, 0);
                    existing = new ReviewPreferenceRow { AccountId = account.Id, Key = gid, Rev = 1 };
                    db.ReviewPreferences.Add(existing);
                }
                else
                {
                    if (baseRev != existing.Rev) return PushConflict(index, existing.Rev, RecordStore.ToDto(existing));
                    existing.Rev += 1;
                }
                existing.Value = value;
                existing.UpdatedAt = now;
                var preferenceChange = Accounts.RecordChange(db, account.Id, "review_preference", gid, "upsert", existing.Rev, now);
                RecordRevision(db, account.Id, "review_preference", gid, existing.Rev,
                    RecordStore.ToDto(existing), deviceId, now);
                await db.SaveChangesAsync();
                return PushApplied(index, existing.Rev, preferenceChange.Seq);
            }
            case "record_tombstone":
            {
                if (op != "upsert") return PushRejected(index, "VALIDATION_FAILED", "墓碑只支持 upsert");
                var recordGid = Api.Text(payload, "recordGid", gid);
                if (recordGid.Length == 0) return PushRejected(index, "VALIDATION_FAILED", "墓碑缺少 recordGid");
                var existing = await db.RecordTombstones
                    .FirstOrDefaultAsync(t => t.RecordGid == recordGid && t.AccountId == account.Id);
                if (existing is not null)
                {
                    return PushApplied(index, existing.Rev, 0);
                }
                var record = await db.Records
                    .FirstOrDefaultAsync(r => r.Gid == recordGid && r.AccountId == account.Id);
                if (record is null) return PushRejected(index, "NOT_FOUND", "找不到对应作答记录");

                var deletedAt = payload.TryGetProperty("deletedAt", out var deleted)
                    && deleted.TryGetInt64(out var deletedStamp) ? deletedStamp : now;
                if(await db.PrivateAnswerTransferReceipts.AnyAsync(x=>x.AccountId==account.Id&&x.RecordGid==recordGid&&x.IntroducedCommitment!=0&&x.ImportedAt>=deletedAt))
                    return PushRejected(index,"PRIVATE_TRANSFER_HISTORY_LOCKED","不能重放迁入答卷之前的删除记录");
                var tombstone = new RecordTombstoneRow
                {
                    RecordGid = recordGid,
                    AccountId = account.Id,
                    ClientSessionId = Api.Text(payload, "clientSessionId", record.ClientSessionId),
                    DeletedAt = deletedAt,
                    Rev = 1,
                    CreatedAt = now,
                };
                db.RecordTombstones.Add(tombstone);

                // 同事务补 withdraw：其他端即使拉到旧 result 事件，投影也会把这题作废。
                var seq = (await db.ReviewEvents.Where(e => e.AccountId == account.Id)
                    .MaxAsync(e => (long?)e.AccountSeq) ?? 0) + 1;
                var questionGids = await db.ReviewEvents
                    .Where(e => e.AccountId == account.Id && e.RecordGid == recordGid
                        && e.EventType == SessionContract.ReviewEventTypeResult)
                    .Select(e => e.QuestionGid)
                    .Distinct()
                    .ToListAsync();
                foreach (var questionGid in questionGids)
                {
                    var dedupeKey = SessionContract.ReviewDedupeKey(
                        SessionContract.ReviewEventTypeWithdrawn, recordGid, questionGid);
                    if (await db.ReviewEvents.AnyAsync(e =>
                        e.AccountId == account.Id && e.DedupeKey == dedupeKey)) continue;
                    var eventId = $"withdraw:{recordGid}:{questionGid}";
                    db.ReviewEvents.Add(new ReviewEventRow
                    {
                        AccountId = account.Id,
                        EventId = eventId,
                        DedupeKey = dedupeKey,
                        RecordGid = recordGid,
                        QuestionGid = questionGid,
                        EventType = SessionContract.ReviewEventTypeWithdrawn,
                        Outcome = "",
                        OccurredAt = deletedAt,
                        AccountSeq = seq++,
                        DeviceId = deviceId,
                        PayloadJson = "{}",
                        CreatedAt = now,
                    });
                    Accounts.RecordChange(db, account.Id, "review_event", eventId, "upsert", 1, now);
                }

                Accounts.RecordChange(db, account.Id, "record", recordGid, "delete", 0, now);
                var tombstoneChange = Accounts.RecordChange(db, account.Id, "record_tombstone", recordGid, "upsert", 1, now);
                await PaceSync.DeleteForRecord(db,account.Id,recordGid,deviceId,now);
                // Record tombstones are reversible. Keep private originals hidden by owner/record
                // guards; the legacy restore endpoint rejects creating an image-less copy.
                await db.SaveChangesAsync();
                return PushApplied(index, 1, tombstoneChange.Seq);
            }
            default:
                return PushRejected(index, "VALIDATION_FAILED", $"暂不支持的实体：{entity}");
        }
    }
}
