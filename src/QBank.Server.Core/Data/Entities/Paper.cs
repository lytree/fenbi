using System.ComponentModel.DataAnnotations;
using System.ComponentModel.DataAnnotations.Schema;

namespace QBank.Server.Data.Entities;

[Table("papers")]
public sealed class Paper
{
    [Column("deleted_at")] public long DeletedAt { get; set; }
    [Key, Column("gid")] public string Gid { get; set; } = "";
    [Column("sort_order")] public int SortOrder { get; set; }
    [Column("set_gid")] public string SetGid { get; set; } = "";
    [Column("name")] public string Name { get; set; } = "";
    [Column("description")] public string Description { get; set; } = "";
    [Column("mode")] public string Mode { get; set; } = "";
    [Column("duration_min")] public int DurationMin { get; set; }
    [Column("total_score")] public double TotalScore { get; set; }
    [Column("profile")] public string Profile { get; set; } = "GENERAL";
    [Column("config_json")] public string ConfigJson { get; set; } = "";
    [Column("source_kind")] public string SourceKind { get; set; } = "other";
    [Column("exam_year")] public string ExamYear { get; set; } = "";
    [Column("exam_region")] public string ExamRegion { get; set; } = "";
    [Column("content_rev")] public int ContentRev { get; set; }
    [Column("published")] public bool Published { get; set; }
    [Column("allow_download")] public bool AllowDownload { get; set; }
    [Column("disabled")] public int Disabled { get; set; }
    [ConcurrencyCheck, Column("rev")] public int Rev { get; set; } = 1;
    [Column("updated_at")] public long UpdatedAt { get; set; }

    /// <summary>仅详情/版本投影时计算，不写入 papers 表。</summary>
    [NotMapped] public string? ContentHash { get; set; }
}
