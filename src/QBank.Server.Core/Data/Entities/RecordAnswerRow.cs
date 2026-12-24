using System.ComponentModel.DataAnnotations;
using System.ComponentModel.DataAnnotations.Schema;

namespace QBank.Server.Data.Entities;

/// <summary>作答记录里的一道题：用户答案、对错与得分（评分修订会更新）。</summary>
[Table("record_answers")]
public sealed class RecordAnswerRow
{
    [Column("record_gid")] public string RecordGid { get; set; } = "";
    [Column("question_gid")] public string QuestionGid { get; set; } = "";
    [Column("position")] public int Position { get; set; }
    [Column("user_answer")] public string UserAnswer { get; set; } = "";
    [Column("earned")] public double Earned { get; set; }
    [Column("full")] public double Full { get; set; }
    [Column("correct")] public int Correct { get; set; }
    [Column("partial")] public int Partial { get; set; }
    [Column("pending")] public int Pending { get; set; }
    [Column("pending_review")] public int PendingReview { get; set; }
    [Column("review_status")] public string ReviewStatus { get; set; } = "";
    [Column("self_earned")] public double? SelfEarned { get; set; }
    [Column("rubric_scores_json")] public string? RubricScoresJson { get; set; }
    [Column("ai_suggestion_json")] public string? AiSuggestionJson { get; set; }
    [Column("answer_state_json")] public string? AnswerStateJson { get; set; }
    [Column("grading_version")] public string GradingVersion { get; set; } = "";
    [Column("grading_source")] public string GradingSource { get; set; } = "";
    [Column("graded_at")] public long GradedAt { get; set; }
    [Column("teacher_comment")] public string TeacherComment { get; set; } = "";
    [Column("comment")] public string Comment { get; set; } = "";
    [ConcurrencyCheck]
    [Column("rev")] public int Rev { get; set; } = 1;
    [Column("updated_at")] public long UpdatedAt { get; set; }
}
