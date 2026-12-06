using System.ComponentModel.DataAnnotations;
using System.ComponentModel.DataAnnotations.Schema;

namespace QBank.Server.Data.Entities;

/// <summary>会话题集：一次作答固化的题目顺序与来源快照；同会话 question_gid 唯一。</summary>
[Table("record_items")]
public sealed class RecordItemRow
{
    [Column("record_gid")] public string RecordGid { get; set; } = "";
    [Column("question_gid")] public string QuestionGid { get; set; } = "";
    [Column("position")] public int Position { get; set; }
    [Column("source_paper_gid")] public string SourcePaperGid { get; set; } = "";
    [Column("source_paper_name_snapshot")] public string SourcePaperNameSnapshot { get; set; } = "";
    [Column("source_subject_snapshot")] public string SourceSubjectSnapshot { get; set; } = "";
    [Column("source_profile_snapshot")] public string SourceProfileSnapshot { get; set; } = "";
    [Column("source_paper_kind_snapshot")] public string SourcePaperKindSnapshot { get; set; } = "";
    [Column("source_scope_key")] public string SourceScopeKey { get; set; } = "";
    [Column("content_fingerprint")] public string ContentFingerprint { get; set; } = "";
    [Column("rev")] public int Rev { get; set; } = 1;
    [Column("updated_at")] public long UpdatedAt { get; set; }
}
