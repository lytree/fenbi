using System.ComponentModel.DataAnnotations.Schema;

namespace QBank.Server.Data.Entities;

/// <summary>按会话 + 题目保存的结构化草稿；不同题的修改可以合并，同一题冲突由 rev 判定。</summary>
[Table("draft_answers")]
public sealed class DraftAnswerRow
{
    [Column("record_gid")] public string RecordGid { get; set; } = "";
    [Column("deleted_at")] public long DeletedAt { get; set; }
    [Column("question_gid")] public string QuestionGid { get; set; } = "";
    [Column("answer_json")] public string AnswerJson { get; set; } = "{}";
    [Column("marked")] public int Marked { get; set; }
    [Column("spent_sec")] public int SpentSec { get; set; }
    [Column("base_rev")] public int BaseRev { get; set; }
    [Column("rev")] public int Rev { get; set; } = 1;
    [Column("dirty")] public int Dirty { get; set; }
    [Column("local_updated_at")] public long LocalUpdatedAt { get; set; }
    [Column("device_id")] public string DeviceId { get; set; } = "";
    [Column("updated_at")] public long UpdatedAt { get; set; }
}
