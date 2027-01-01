using System.ComponentModel.DataAnnotations;
using System.ComponentModel.DataAnnotations.Schema;
using Microsoft.EntityFrameworkCore;

namespace QBank.Server.Data.Entities;

/// <summary>Server-owned, independent maths timed receipt contract (never inferred from client clocks).</summary>
[Table("math_timed_attempts"), PrimaryKey(nameof(AccountId), nameof(RecordGid))]
public sealed class MathTimedAttemptRow
{
    [Column("account_id")] public string AccountId { get; set; } = "";
    [Column("record_gid")] public string RecordGid { get; set; } = "";
    [Column("client_start_id")] public string ClientStartId { get; set; } = "";
    [Column("paper_gid")] public string PaperGid { get; set; } = "";
    [Column("paper_revision")] public int PaperRevision { get; set; }
    [Column("paper_hash")] public string PaperHash { get; set; } = "";
    [Column("selection_json")] public string SelectionJson { get; set; } = "[]";
    [Column("started_at")] public long StartedAt { get; set; }
    [Column("deadline_at")] public long DeadlineAt { get; set; }
    [Column("submitted_at")] public long SubmittedAt { get; set; }
    [ConcurrencyCheck, Column("revision")] public int Revision { get; set; } = 1;
}
