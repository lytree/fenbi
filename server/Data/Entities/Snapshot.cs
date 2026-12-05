using System.ComponentModel.DataAnnotations;
using System.ComponentModel.DataAnnotations.Schema;

namespace QBank.Server.Data.Entities;

[Table("snapshots")]
public sealed class Snapshot
{
    [Key, Column("id")] public string Id { get; set; } = "";
    [Column("account_id")] public string AccountId { get; set; } = "";
    [Column("device_id")] public string DeviceId { get; set; } = "";
    [Column("manifest_json")] public string ManifestJson { get; set; } = "{}";
    [Column("bytes")] public long Bytes { get; set; }
    [Column("sha256")] public string Sha256 { get; set; } = "";
    [Column("payload_json")] public string PayloadJson { get; set; } = "";
    [Column("created_at")] public long CreatedAt { get; set; }
}
