using System.ComponentModel.DataAnnotations.Schema;

namespace QBank.Server.Data.Entities;

/// <summary>账号内不可变的速算场次；删除后保留修订与墓碑，不回填旧记录。</summary>
[Table("calc_sessions")]
public sealed class CalcSessionRow
{
    [Column("account_id")] public string AccountId { get; set; } = "";
    [Column("gid")] public string Gid { get; set; } = "";
    [Column("rev")] public int Rev { get; set; }
    [Column("seq")] public long Seq { get; set; }
    [Column("finished_at")] public long FinishedAt { get; set; }
    [Column("updated_at")] public long UpdatedAt { get; set; }
    [Column("deleted_at")] public long DeletedAt { get; set; }
    [Column("source_device_id")] public string SourceDeviceId { get; set; } = "";
    [Column("payload_json")] public string PayloadJson { get; set; } = "{}";
}

/// <summary>学习同步独立收据。按账号隔离，保存摘要及响应。</summary>
[Table("study_push_receipts")]
public sealed class StudyPushReceipt
{
    [Column("account_id")] public string AccountId { get; set; } = "";
    [Column("key")] public string Key { get; set; } = "";
    [Column("request_hash")] public string RequestHash { get; set; } = "";
    [Column("response_json")] public string ResponseJson { get; set; } = "";
    [Column("created_at")] public long CreatedAt { get; set; }
}