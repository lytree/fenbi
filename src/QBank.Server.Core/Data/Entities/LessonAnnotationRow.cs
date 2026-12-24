using System.ComponentModel.DataAnnotations;
using System.ComponentModel.DataAnnotations.Schema;

namespace QBank.Server.Data.Entities;

/// <summary>Server 讲解工作台的账号私有笔迹/文字，按题目或页、讲稿步骤和内容版本定位。</summary>
[Table("lesson_annotations")]
public sealed class LessonAnnotationRow
{
    [Column("deleted_at")] public long DeletedAt { get; set; }
    [Key, Column("id")] public string Id { get; set; } = "";
    [Column("account_id")] public string AccountId { get; set; } = "";
    [Column("paper_gid")] public string PaperGid { get; set; } = "";
    [Column("record_gid")] public string RecordGid { get; set; } = "";
    [Column("question_gid")] public string QuestionGid { get; set; } = "";
    [Column("page_key")] public string PageKey { get; set; } = "";
    [Column("lesson_step")] public int LessonStep { get; set; } = -1;
    [Column("content_fingerprint")] public string ContentFingerprint { get; set; } = "";
    [Column("payload_json")] public string PayloadJson { get; set; } = "{}";
    [Column("rev")] public int Rev { get; set; } = 1;
    [Column("created_at")] public long CreatedAt { get; set; }
    [Column("updated_at")] public long UpdatedAt { get; set; }
}
