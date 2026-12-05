using System.ComponentModel.DataAnnotations.Schema;

namespace QBank.Server.Data.Entities;

[Table("idempotency_keys")]
public sealed class IdempotencyKey
{
    [Column("account_id")] public string AccountId { get; set; } = "";
    [Column("key")] public string Key { get; set; } = "";
    [Column("response_json")] public string ResponseJson { get; set; } = "";
    [Column("created_at")] public long CreatedAt { get; set; }
}
