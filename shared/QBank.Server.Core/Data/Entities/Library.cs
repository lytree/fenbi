using System.ComponentModel.DataAnnotations;
using System.ComponentModel.DataAnnotations.Schema;

namespace QBank.Server.Data.Entities;

[Table("libraries")]
public sealed class Library
{
    [Key, Column("gid")] public string Gid { get; set; } = "";
    [Column("account_id")] public string AccountId { get; set; } = "";
    [Column("name")] public string Name { get; set; } = "";
    [Column("visibility")] public string Visibility { get; set; } = "private";
    [Column("rev")] public int Rev { get; set; } = 1;
    [Column("updated_at")] public long UpdatedAt { get; set; }
}
