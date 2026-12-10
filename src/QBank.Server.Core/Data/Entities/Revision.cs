using System.ComponentModel.DataAnnotations;
using System.ComponentModel.DataAnnotations.Schema;

namespace QBank.Server.Data.Entities;

[Table("revisions")]
public sealed class Revision
{
    [Key, DatabaseGenerated(DatabaseGeneratedOption.Identity), Column("id")]
    public long Id { get; set; }
    [Column("account_id")] public string AccountId { get; set; } = "";
    [Column("entity")] public string Entity { get; set; } = "";
    [Column("gid")] public string Gid { get; set; } = "";
    [Column("rev")] public int Rev { get; set; }
    [Column("payload_json")] public string PayloadJson { get; set; } = "{}";
    [Column("actor_device_id")] public string ActorDeviceId { get; set; } = "";
    [Column("created_at")] public long CreatedAt { get; set; }
}
