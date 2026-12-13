using System.ComponentModel.DataAnnotations;
using System.ComponentModel.DataAnnotations.Schema;

namespace QBank.Server.Data.Entities;

[Table("paper_sets")]
public sealed class PaperSet
{
    [Column("deleted_at")] public long DeletedAt { get; set; }
    [Key, Column("gid")] public string Gid { get; set; } = "";
    [Column("library_gid")] public string LibraryGid { get; set; } = "";
    [Column("title")] public string Title { get; set; } = "";
    [Column("source")] public string Source { get; set; } = "";
    [Column("archived")] public int Archived { get; set; }

    /// <summary>
    /// 父套卷的 gid；空串 = 顶层。套卷可以任意层级嵌套，
    /// 一个父套卷既能直接挂试卷，也能挂子套卷。
    /// </summary>
    [Column("parent_gid")] public string ParentGid { get; set; } = "";

    /// <summary>
    /// 组在列表里的次序，越小越靠前；同值时按 gid 升序。
    /// 用户拖一次就整串重编号（0..n-1），所以换设备、换浏览器看到的顺序一致。
    /// </summary>
    [Column("sort_order")] public int SortOrder { get; set; }
    [Column("rev")] public int Rev { get; set; } = 1;
    /// <summary>组内试卷正文的最大内容版本；组标题变化不推进它。</summary>
    [Column("content_rev")] public int ContentRev { get; set; }
    [Column("updated_at")] public long UpdatedAt { get; set; }
}
