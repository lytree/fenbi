using System.ComponentModel.DataAnnotations;
using System.ComponentModel.DataAnnotations.Schema;

namespace QBank.Server.Data.Entities;

[Table("changes")]
public sealed class Change
{
    [Key, DatabaseGenerated(DatabaseGeneratedOption.Identity), Column("seq")]
    public long Seq { get; set; }
    [Column("account_id")] public string AccountId { get; set; } = "";
    [Column("entity")] public string Entity { get; set; } = "";
    [Column("gid")] public string Gid { get; set; } = "";
    /// <summary>逐题答案等复合实体的父对象，例如 recordGid。</summary>
    [Column("context_gid")] public string ContextGid { get; set; } = "";
    [Column("op")] public string Op { get; set; } = "";
    [Column("rev")] public int Rev { get; set; } = 1;
    [Column("updated_at")] public long UpdatedAt { get; set; }
}
