using System.ComponentModel.DataAnnotations;
using System.ComponentModel.DataAnnotations.Schema;

namespace QBank.Server.Data.Entities;

/// <summary>作答记录：上行后不可变，只有评分修订会递增 rev。</summary>
[Table("records")]
public sealed class RecordRow
{
    [Key, Column("gid")] public string Gid { get; set; } = "";
    [Column("account_id")] public string AccountId { get; set; } = "";
    [Column("paper_gid")] public string PaperGid { get; set; } = "";
    [Column("paper_name")] public string PaperName { get; set; } = "";
    [Column("name")] public string Name { get; set; } = "";
    [Column("mode")] public string Mode { get; set; } = "";
    [Column("status")] public string Status { get; set; } = "";
    [Column("scope")] public string Scope { get; set; } = "";
    [Column("started_at")] public long StartedAt { get; set; }
    [Column("submitted_at")] public long SubmittedAt { get; set; }
    [Column("duration_sec")] public int DurationSec { get; set; }
    [Column("score")] public double Score { get; set; }
    [Column("full_score")] public double FullScore { get; set; }
    [Column("correct_rate")] public double CorrectRate { get; set; }
    [Column("marked_json")] public string MarkedJson { get; set; } = "";
    [Column("teacher_comment")] public string TeacherComment { get; set; } = "";
    [Column("graded_at")] public long? GradedAt { get; set; }
    [Column("graded_by")] public string GradedBy { get; set; } = "";
    [Column("grading_status")] public string GradingStatus { get; set; } = "";
    [Column("rev")] public int Rev { get; set; } = 1;
    [Column("updated_at")] public long UpdatedAt { get; set; }
}
