using System.ComponentModel.DataAnnotations;
using System.ComponentModel.DataAnnotations.Schema;

namespace QBank.Server.Data.Entities;

/// <summary>作答记录：上行后不可变，只有评分修订会递增 rev。</summary>
[Table("records")]
public sealed class RecordRow
{
    [Key, Column("gid")] public string Gid { get; set; } = "";
    [Column("account_id")] public string AccountId { get; set; } = "";
    [Column("source_device_id")] public string SourceDeviceId { get; set; } = "";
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
    [Column("client_session_id")] public string ClientSessionId { get; set; } = "";
    [Column("session_mode")] public string SessionMode { get; set; } = "";
    [Column("source_type")] public string SourceType { get; set; } = "";
    [Column("source_key")] public string SourceKey { get; set; } = "";
    [Column("preset")] public string Preset { get; set; } = "";
    [Column("grading_status")] public string GradingStatus { get; set; } = "";
    [Column("submission_id")] public string SubmissionId { get; set; } = "";
    [Column("grading_version")] public string GradingVersion { get; set; } = "";
    [Column("grading_source")] public string GradingSource { get; set; } = "";
    [Column("teacher_comment")] public string TeacherComment { get; set; } = "";
    [Column("graded_by")] public string GradedBy { get; set; } = "";
    [Column("graded_at")] public long GradedAt { get; set; }
    [Column("settings_json")] public string SettingsJson { get; set; } = "{}";
    [Column("selection_json")] public string SelectionJson { get; set; } = "{}";
    [Column("content_fingerprint")] public string ContentFingerprint { get; set; } = "";
    [Column("last_position")] public int LastPosition { get; set; }
    [Column("last_saved_at")] public long LastSavedAt { get; set; }
    [Column("paper_kind_snapshot")] public string PaperKindSnapshot { get; set; } = "";
    [Column("profile_snapshot")] public string ProfileSnapshot { get; set; } = "";
    [Column("rev")] public int Rev { get; set; } = 1;
    [Column("updated_at")] public long UpdatedAt { get; set; }
}
