using System.ComponentModel.DataAnnotations;
using System.ComponentModel.DataAnnotations.Schema;

namespace QBank.Server.Data.Entities;

[Table("paper_sets")]
public sealed class PaperSet
{
    [Key, Column("gid")] public string Gid { get; set; } = "";
    [Column("library_gid")] public string LibraryGid { get; set; } = "";
    [Column("title")] public string Title { get; set; } = "";
    [Column("source")] public string Source { get; set; } = "";
    [Column("archived")] public int Archived { get; set; }
    [Column("rev")] public int Rev { get; set; } = 1;
    [Column("updated_at")] public long UpdatedAt { get; set; }
}
