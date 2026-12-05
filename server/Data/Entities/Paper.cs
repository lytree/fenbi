using System.ComponentModel.DataAnnotations;
using System.ComponentModel.DataAnnotations.Schema;

namespace QBank.Server.Data.Entities;

[Table("papers")]
public sealed class Paper
{
    [Key, Column("gid")] public string Gid { get; set; } = "";
    [Column("set_gid")] public string SetGid { get; set; } = "";
    [Column("name")] public string Name { get; set; } = "";
    [Column("description")] public string Description { get; set; } = "";
    [Column("mode")] public string Mode { get; set; } = "";
    [Column("duration_min")] public int DurationMin { get; set; }
    [Column("total_score")] public double TotalScore { get; set; }
    [Column("profile")] public string Profile { get; set; } = "GENERAL";
    [Column("config_json")] public string ConfigJson { get; set; } = "";
    [Column("disabled")] public int Disabled { get; set; }
    [Column("rev")] public int Rev { get; set; } = 1;
    [Column("updated_at")] public long UpdatedAt { get; set; }
}
