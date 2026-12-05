using System.ComponentModel.DataAnnotations;
using System.ComponentModel.DataAnnotations.Schema;

namespace QBank.Server.Data.Entities;

[Table("tokens")]
public sealed class Token
{
    [Key, Column("token")] public string Value { get; set; } = "";
    [Column("account_id")] public string AccountId { get; set; } = "";
    [Column("created_at")] public long CreatedAt { get; set; }
    [Column("expires_at")] public long ExpiresAt { get; set; }
}
