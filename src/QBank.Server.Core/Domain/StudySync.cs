using System.Text.Json;
using Microsoft.EntityFrameworkCore;
using QBank.Server.Contracts;
using QBank.Server.Data.Entities;

namespace QBank.Server.Domain;

public static class StudySync
{
    public static readonly string[] Entities=[StudySessionContract.Entity,DailyPlan.Entity,StudyPaceContract.ProfileEntity,StudyPaceContract.ResultEntity,StudyContrastSessionContract.Entity];
    public static bool IsEntity(string entity)=>Entities.Contains(entity,StringComparer.Ordinal);
    /// <summary>同账号学习写入串行化，避免 PG 较早序号在较晚事务提交而被拉取游标跳过。</summary>
    public static async Task LockOwnerAsync(QBankDbContext db, string accountId)
    {
        // SQLite 的写事务已串行。PG 对该账号加行锁，事务结束自动释放。
        if (db.Database.IsNpgsql())
            await db.Database.ExecuteSqlInterpolatedAsync($"SELECT id FROM accounts WHERE id = {accountId} FOR UPDATE");
    }

    private static JsonElement Parse(string json)
    {
        using var document = JsonDocument.Parse(json);
        return document.RootElement.Clone();
    }

    public static async Task<object?> LoadPayloadAsync(QBankDbContext db, string accountId, string gid, int? rev = null)
    {
        if (rev is not null)
        {
            var revision = await db.Revisions.AsNoTracking().Where(r => r.AccountId == accountId &&
                r.Entity == StudySessionContract.Entity && r.Gid == gid && r.Rev == rev)
                .Select(r => r.PayloadJson).FirstOrDefaultAsync();
            return revision is null ? null : Parse(revision);
        }
        var row = await db.CalcSessions.AsNoTracking().SingleOrDefaultAsync(r => r.AccountId == accountId && r.Gid == gid);
        return row is null ? null : Parse(row.PayloadJson);
    }

    public static async Task<PushResult> ApplyAsync(QBankDbContext db, Account account, int index,
        string gid, string op, int baseRev, JsonElement payload, string deviceId, long now)
    {
        if (op != "upsert" || baseRev < 0 || !StudySessionContract.IsGid(gid))
            return SyncPush.PushRejected(index, "VALIDATION_FAILED", "速算场次标识或操作无效");
        gid = gid.ToLowerInvariant();
        var invalid = StudySessionContract.Validate(payload);
        if (invalid is not null)
            return SyncPush.PushRejected(index, "VALIDATION_FAILED", "速算场次字段无效", new { field = invalid });
        var row = await db.CalcSessions.SingleOrDefaultAsync(r => r.AccountId == account.Id && r.Gid == gid);
        var deleting = payload.TryGetProperty("deletedAt", out var deleted);
        if (row is not null)
        {
            using var previous = JsonDocument.Parse(row.PayloadJson);
            if (JsonElement.DeepEquals(previous.RootElement, payload))
                return SyncPush.PushApplied(index, row.Rev, row.Seq);
            if (row.DeletedAt > 0)
                return SyncPush.PushRejected(index, "STUDY_SESSION_DELETED", "场次已删除，不能覆盖墓碑");
            if (!deleting)
                return SyncPush.PushRejected(index, "IMMUTABLE_SESSION", "已确认场次不能更改");
            if (baseRev != row.Rev)
                return SyncPush.PushConflict(index, row.Rev, previous.RootElement.Clone());
            row.DeletedAt = (long)deleted.GetDecimal();
            row.Rev++;
        }
        else
        {
            if (deleting)
                return SyncPush.PushRejected(index, "NOT_FOUND", "找不到速算场次");
            if (baseRev != 0)
                return SyncPush.PushConflict(index, 0);
            // 重练源必须为同账号已经同步的场次，否则禁止越权引用。
            var sourceGid = StudySessionContract.ReadOptionalGid(payload, "sourceGid");
            var strictReplay = Api.Text(payload,"mode") == "replay";
            if(strictReplay && sourceGid is null)
                return SyncPush.PushRejected(index,"VALIDATION_FAILED","原题重练必须指定根场次");
            var origins = payload.GetProperty("items").EnumerateArray()
                .Select(i => StudySessionContract.ReadOptionalGid(i, "originItemId")).Where(id => id is not null).ToArray();
            if (sourceGid is not null)
            {
                var source = await db.CalcSessions.AsNoTracking().SingleOrDefaultAsync(r =>
                    r.AccountId == account.Id && r.Gid == sourceGid && r.DeletedAt == 0);
                if (source is null) return SyncPush.PushRejected(index, "NOT_FOUND", "找不到重练来源");
                using var sourceDoc = JsonDocument.Parse(source.PayloadJson);
                if(strictReplay && !StudyCalculationReview.IsFrozenReplay(sourceDoc.RootElement,payload))
                    return SyncPush.PushRejected(index,"VALIDATION_FAILED","重练题次必须与根题冻结快照一致");
                var sourceItems = sourceDoc.RootElement.GetProperty("items").EnumerateArray()
                    .Select(i => i.GetProperty("itemId").GetString()!.ToLowerInvariant()).ToHashSet();
                if (origins.Any(origin => !sourceItems.Contains(origin!)))
                    return SyncPush.PushRejected(index, "VALIDATION_FAILED", "找不到对应重练题次");
            }
            else if (origins.Length > 0)
                return SyncPush.PushRejected(index, "VALIDATION_FAILED", "题次来源缺少场次标识");
            row = new CalcSessionRow
            {
                AccountId = account.Id, Gid = gid, Rev = 1,
                FinishedAt = (long)payload.GetProperty("finishedAt").GetDecimal(), SourceDeviceId = deviceId,
            };
            db.CalcSessions.Add(row);
        }
        row.PayloadJson = payload.GetRawText();
        row.UpdatedAt = now;
        var change = Accounts.RecordChange(db, account.Id, StudySessionContract.Entity, gid, "upsert", row.Rev, now);
        SyncPush.RecordRevision(db, account.Id, StudySessionContract.Entity, gid, row.Rev, payload, deviceId, now);
        await db.SaveChangesAsync();
        row.Seq = change.Seq;
        await db.SaveChangesAsync();
        return SyncPush.PushApplied(index, row.Rev, row.Seq);
    }
}