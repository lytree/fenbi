using Microsoft.EntityFrameworkCore;
using QBank.Server.Contracts;
using QBank.Server.Data.Entities;
using C = QBank.Server.Contracts.EssayTrainingContract;

namespace QBank.Server.Domain;

/// <summary>Server clock boundary for S2. The public learning workflow remains unavailable until submission is complete.</summary>
public static class EssayAttemptClock
{
    public const string Active = "active";
    public const string Locked = "locked";

    /// <summary>Call only with the authoritative receipt timestamp under the owner transaction. Null identifies a legacy record.</summary>
    public static async Task<bool?> CanReceiveAsync(QBankDbContext db, string owner, string recordGid, long serverReceivedAt)
    {
        var a = await db.EssayAttempts.AsNoTracking().SingleOrDefaultAsync(x =>
            x.AccountId == owner && x.RecordGid == recordGid);
        if (a is null) return null;
        return a.State == Active && serverReceivedAt >= a.StartedAt &&
            C.CanReceive(a.Mode, false, serverReceivedAt, a.DeadlineAt);
    }

    public static Task<bool> IsManagedAsync(QBankDbContext db, string owner, string recordGid) =>
        db.EssayAttempts.AsNoTracking().AnyAsync(x => x.AccountId == owner && x.RecordGid == recordGid);

    /// <summary>Owner transaction serializes lock with receipts. Deadline transition wins exactly at T.</summary>
    public static bool LockIfNeeded(EssayAttemptRow row, long serverNow, bool manual = false)
    {
        if (row.State != Active) return false;
        var expired = row.Mode == C.Simulation && row.DeadlineAt > 0 && serverNow >= row.DeadlineAt;
        if (!expired && !manual) return false;
        row.State = Locked;
        row.LockedAt = expired ? row.DeadlineAt : Math.Max(serverNow, row.StartedAt);
        row.LockReason = expired ? "deadline" : "manual";
        row.Revision = checked(row.Revision + 1);
        return true;
    }
}