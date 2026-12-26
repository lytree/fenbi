using System.ComponentModel.DataAnnotations.Schema;

namespace QBank.Server.Data.Entities;

[Table("contrast_sessions")]
public sealed class ContrastSessionRow
{
    [Column("account_id")] public string AccountId { get; set; } = "";
    [Column("gid")] public string Gid { get; set; } = "";
    [Column("rev")] public int Rev { get; set; }
    [Column("seq")] public long Seq { get; set; }
    [Column("finished_at")] public long FinishedAt { get; set; }
    [Column("updated_at")] public long UpdatedAt { get; set; }
    [Column("deleted_at")] public long DeletedAt { get; set; }
    [Column("source")] public string Source { get; set; } = "";
    [Column("group_gid")] public string GroupGid { get; set; } = "";
    [Column("content_rev")] public long ContentRev { get; set; }
    [Column("content_hash")] public string ContentHash { get; set; } = "";
    [Column("payload_json")] public string PayloadJson { get; set; } = "{}";
}
