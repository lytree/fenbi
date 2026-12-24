using System.ComponentModel.DataAnnotations;
using System.ComponentModel.DataAnnotations.Schema;

namespace QBank.Server.Data.Entities;

[Table("accounts")]
public sealed class Account
{
    [Column("id")] public string Id { get; set; } = "";
    [Column("identifier")] public string Identifier { get; set; } = "";
    [Column("password_hash")] public string PasswordHash { get; set; } = "";
    [Column("role")] public string Role { get; set; } = "admin";
    [Column("display_name")] public string DisplayName { get; set; } = "";
    [Column("class_id")] public string? ClassId { get; set; }
    [Column("status")] public string Status { get; set; } = "active";
    [Column("organization_id")] public string OrganizationId { get; set; } = "default";
    [Column("created_at")] public long CreatedAt { get; set; }
    [Column("updated_at")] public long UpdatedAt { get; set; }
    [Column("password_changed_at")] public long PasswordChangedAt { get; set; }
}
