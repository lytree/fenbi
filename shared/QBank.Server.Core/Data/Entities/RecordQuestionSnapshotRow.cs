using System.ComponentModel.DataAnnotations.Schema;

namespace QBank.Server.Data.Entities;

/// <summary>作答时冻结的完整题目；旧记录可为空，禁止用当前题目倒填历史。</summary>
[Table("record_question_snapshots")]
public sealed class RecordQuestionSnapshotRow
{
    [Column("record_gid")] public string RecordGid { get; set; } = "";
    [Column("question_gid")] public string QuestionGid { get; set; } = "";
    [Column("position")] public int Position { get; set; }
    [Column("schema_version")] public int SchemaVersion { get; set; } = 1;
    [Column("content_json")] public string ContentJson { get; set; } = "{}";
    [Column("content_fingerprint")] public string ContentFingerprint { get; set; } = "";
    [Column("source_question_rev")] public int SourceQuestionRev { get; set; }
    [Column("frozen_at")] public long FrozenAt { get; set; }
}
