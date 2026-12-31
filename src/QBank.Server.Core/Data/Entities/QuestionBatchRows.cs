using System.ComponentModel.DataAnnotations;
using System.ComponentModel.DataAnnotations.Schema;

namespace QBank.Server.Data.Entities;

/// <summary>单题单独设置标记：单题保存改了分值/题型后置位，批量设置默认跳过；主动覆盖只影响当前批次。</summary>
[Table("question_batch_overrides")]
public sealed class QuestionBatchOverrideRow
{
    [Column("account_id")] public string AccountId { get; set; } = "";
    [Column("question_gid")] public string QuestionGid { get; set; } = "";
    [Column("paper_gid")] public string PaperGid { get; set; } = "";
    [Column("score_manual")] public int ScoreManual { get; set; }
    [Column("type_manual")] public int TypeManual { get; set; }
    [Column("updated_at")] public long UpdatedAt { get; set; }
}

/// <summary>批量设置历史：记录每批改过的题与改前值，供批次撤销时跳过之后的手工修改。</summary>
[Table("question_batch_history")]
public sealed class QuestionBatchHistoryRow
{
    [Key, Column("id")] public long Id { get; set; }
    [Column("account_id")] public string AccountId { get; set; } = "";
    [Column("batch_id")] public string BatchId { get; set; } = "";
    [Column("paper_gid")] public string PaperGid { get; set; } = "";
    [Column("action")] public string Action { get; set; } = "";
    [Column("value_text")] public string ValueText { get; set; } = "";
    [Column("payload_json")] public string PayloadJson { get; set; } = "";
    [Column("created_at")] public long CreatedAt { get; set; }
    [ConcurrencyCheck, Column("undone_at")] public long UndoneAt { get; set; }
}
