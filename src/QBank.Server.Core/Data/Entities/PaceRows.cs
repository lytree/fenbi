using System.ComponentModel.DataAnnotations.Schema;

namespace QBank.Server.Data.Entities;

[Table("pace_profiles")]
public sealed class PaceProfileRow
{
    [Column("account_id")] public string AccountId { get; set; } = "";
    [Column("gid")] public string Gid { get; set; } = "";
    [Column("rev")] public int Rev { get; set; }
    [Column("seq")] public long Seq { get; set; }
    [Column("updated_at")] public long UpdatedAt { get; set; }
    [Column("deleted_at")] public long DeletedAt { get; set; }
    [Column("payload_json")] public string PayloadJson { get; set; } = "{}";
}

[Table("pace_results")]
public sealed class PaceResultRow
{
    [Column("account_id")] public string AccountId { get; set; } = "";
    [Column("gid")] public string Gid { get; set; } = "";
    [Column("record_gid")] public string RecordGid { get; set; } = "";
    [Column("rev")] public int Rev { get; set; }
    [Column("seq")] public long Seq { get; set; }
    [Column("updated_at")] public long UpdatedAt { get; set; }
    [Column("deleted_at")] public long DeletedAt { get; set; }
    [Column("payload_json")] public string PayloadJson { get; set; } = "{}";
}
