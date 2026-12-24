using System.ComponentModel.DataAnnotations;
using System.ComponentModel.DataAnnotations.Schema;

namespace QBank.Server.Data.Entities;

[Table("libraries")]
public sealed class Library
{
    [Column("deleted_at")] public long DeletedAt { get; set; }
    [Key, Column("gid")] public string Gid { get; set; } = "";
    [Column("account_id")] public string AccountId { get; set; } = "";
    [Column("name")] public string Name { get; set; } = "";
    [Column("visibility")] public string Visibility { get; set; } = "private";
    [Column("rev")] public int Rev { get; set; } = 1;
    /// <summary>题库内全部试卷正文的最大内容版本；库名称变化不推进它。</summary>
    [Column("content_rev")] public int ContentRev { get; set; }
    [Column("updated_at")] public long UpdatedAt { get; set; }
}
