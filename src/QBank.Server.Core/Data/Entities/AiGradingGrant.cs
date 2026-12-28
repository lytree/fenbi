using System.ComponentModel.DataAnnotations;
using System.ComponentModel.DataAnnotations.Schema;
namespace QBank.Server.Data.Entities;
[Table("ai_grading_grants")]
public sealed class AiGradingGrant
{
    [Key, Column("token_hash")] public string TokenHash { get; set; } = "";
    [Column("account_id")] public string AccountId { get; set; } = "";
    [Column("scope")] public string Scope { get; set; } = "";
    [Column("fingerprint")] public string Fingerprint { get; set; } = "";
    [Column("expires_at")] public long ExpiresAt { get; set; }
    [Column("consumed_at")] public long ConsumedAt { get; set; }
}
