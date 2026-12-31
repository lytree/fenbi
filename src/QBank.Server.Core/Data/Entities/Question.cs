using System.ComponentModel.DataAnnotations;
using System.ComponentModel.DataAnnotations.Schema;

namespace QBank.Server.Data.Entities;

[Table("questions")]
public sealed class Question
{
    [Column("deleted_at")] public long DeletedAt { get; set; }
    [Key, Column("gid")] public string Gid { get; set; } = "";
    [Column("paper_gid")] public string PaperGid { get; set; } = "";
    [Column("position")] public int Position { get; set; }
    [Column("type")] public string Type { get; set; } = "single";
    [Column("stem")] public string Stem { get; set; } = "";
    [Column("material")] public string Material { get; set; } = "";
    [Column("options_json")] public string OptionsJson { get; set; } = "[]";
    [Column("answer")] public string Answer { get; set; } = "";
    [Column("analysis")] public string Analysis { get; set; } = "";
    [Column("knowledge")] public string Knowledge { get; set; } = "";
    [Column("difficulty")] public int Difficulty { get; set; }
    [Column("region")] public string Region { get; set; } = "";
    [Column("subject")] public string Subject { get; set; } = "";
    [Column("source")] public string Source { get; set; } = "";
    [Column("year")] public string Year { get; set; } = "";
    [Column("score")] public double Score { get; set; }
    [Column("keywords")] public string Keywords { get; set; } = "";
    [Column("option_layout")] public string OptionLayout { get; set; } = "";
    [Column("response_json")] public string ResponseJson { get; set; } = "";
    [Column("grading_json")] public string GradingJson { get; set; } = "";
    [Column("disabled")] public int Disabled { get; set; }
    [ConcurrencyCheck, Column("rev")] public int Rev { get; set; } = 1;
    [Column("updated_at")] public long UpdatedAt { get; set; }
}
