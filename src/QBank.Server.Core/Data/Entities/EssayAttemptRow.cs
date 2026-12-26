using System.ComponentModel.DataAnnotations;
using System.ComponentModel.DataAnnotations.Schema;
using Microsoft.EntityFrameworkCore;

namespace QBank.Server.Data.Entities;

/// <summary>Private authoritative S2 clock binding. A client clock can never set these fields.</summary>
[Table("essay_attempts"), PrimaryKey(nameof(AccountId), nameof(RecordGid))]
public sealed class EssayAttemptRow
{
    [Column("account_id")] public string AccountId { get; set; } = "";
    [Column("record_gid")] public string RecordGid { get; set; } = "";
    [Column("client_start_id")] public string ClientStartId { get; set; } = "";
    [Column("paper_gid")] public string PaperGid { get; set; } = "";
    [Column("config_revision")] public int ConfigRevision { get; set; }
    [Column("config_hash")] public string ConfigHash { get; set; } = "";
    [Column("mode")] public string Mode { get; set; } = "";
    [Column("selection_json")] public string SelectionJson { get; set; } = "[]";
    [Column("request_hash")] public string RequestHash { get; set; } = "";
    [Column("started_at")] public long StartedAt { get; set; }
    [Column("deadline_at")] public long DeadlineAt { get; set; }
    [Column("state")] public string State { get; set; } = "active";
    [Column("locked_at")] public long LockedAt { get; set; }
    [Column("lock_reason")] public string LockReason { get; set; } = "";
    [ConcurrencyCheck, Column("revision")] public int Revision { get; set; } = 1;
}