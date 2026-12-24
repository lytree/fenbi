using System.ComponentModel.DataAnnotations;
using System.ComponentModel.DataAnnotations.Schema;

namespace QBank.Server.Data.Entities;

/// <summary>账号内追加式复习事件；account_seq 由服务端分配，dedupe_key 幂等。</summary>
[Table("review_events")]
public sealed class ReviewEventRow
{
    [Key, Column("id")] public int Id { get; set; }
    [Column("account_id")] public string AccountId { get; set; } = "";
    [Column("event_id")] public string EventId { get; set; } = "";
    [Column("dedupe_key")] public string DedupeKey { get; set; } = "";
    [Column("record_gid")] public string RecordGid { get; set; } = "";
    [Column("question_gid")] public string QuestionGid { get; set; } = "";
    [Column("event_type")] public string EventType { get; set; } = "";
    [Column("outcome")] public string Outcome { get; set; } = "";
    [Column("record_answer_rev")] public int RecordAnswerRev { get; set; }
    [Column("action_id")] public string ActionId { get; set; } = "";
    [Column("occurred_at")] public long OccurredAt { get; set; }
    [Column("account_seq")] public long AccountSeq { get; set; }
    [Column("device_id")] public string DeviceId { get; set; } = "";
    [Column("payload_json")] public string PayloadJson { get; set; } = "{}";
    [Column("created_at")] public long CreatedAt { get; set; }
}
