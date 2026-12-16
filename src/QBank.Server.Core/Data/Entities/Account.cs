using System.ComponentModel.DataAnnotations;
using System.ComponentModel.DataAnnotations.Schema;

namespace QBank.Server.Data.Entities;

[Table("accounts")]
public sealed class Account
{
    [Column("id")] public string Id { get; set; } = "";
    [Column("identifier")] public string Identifier { get; set; } = "";
    [Column("password_hash")] public string PasswordHash { get; set; } = "";
    [Column("created_at")] public long CreatedAt { get; set; }
}
