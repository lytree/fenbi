using System.ComponentModel.DataAnnotations;
using System.ComponentModel.DataAnnotations.Schema;

namespace QBank.Server.Data.Entities;

/// <summary>只追加的评分变更历史；AI 建议与人工确认均留痕，但不覆盖原始作答。</summary>
[Table("grading_revisions")]
public sealed class GradingRevisionRow
{
    [Key, Column("id")] public long Id { get; set; }
    [Column("account_id")] public string AccountId { get; set; } = "";
    [Column("record_gid")] public string RecordGid { get; set; } = "";
    [Column("question_gid")] public string QuestionGid { get; set; } = "";
    [Column("answer_rev")] public int AnswerRev { get; set; }
    [Column("source")] public string Source { get; set; } = "";
    [Column("before_json")] public string BeforeJson { get; set; } = "{}";
    [Column("after_json")] public string AfterJson { get; set; } = "{}";
    [Column("comment")] public string Comment { get; set; } = "";
    [Column("actor_account_id")] public string ActorAccountId { get; set; } = "";
    [Column("model")] public string Model { get; set; } = "";
    [Column("grading_version")] public string GradingVersion { get; set; } = "";
    [Column("reason")] public string Reason { get; set; } = "";
    [Column("created_at")] public long CreatedAt { get; set; }
}
