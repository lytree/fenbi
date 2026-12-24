using System.ComponentModel.DataAnnotations.Schema;

namespace QBank.Server.Data.Entities;

[Table("learning_clients")]
public sealed class LearningClientRow
{
    [Column("account_id")] public string AccountId { get; set; } = "";
    [Column("client_id")] public string ClientId { get; set; } = "";
    [Column("name")] public string Name { get; set; } = "";
    [Column("name_key")] public string NameKey { get; set; } = "";
    [Column("platform")] public string Platform { get; set; } = "";
    [Column("created_at")] public long CreatedAt { get; set; }
    [Column("last_seen_at")] public long LastSeenAt { get; set; }
}