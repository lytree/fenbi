using System.ComponentModel.DataAnnotations;
using System.ComponentModel.DataAnnotations.Schema;

namespace QBank.Server.Data.Entities;

/// <summary>审计日志：只记操作元数据，不记作答正文与密钥。</summary>
[Table("audit_logs")]
public sealed class AuditLogRow
{
    [Key, DatabaseGenerated(DatabaseGeneratedOption.Identity), Column("id")]
    public long Id { get; set; }
    [Column("account_id")] public string AccountId { get; set; } = "";
    [Column("device_id")] public string DeviceId { get; set; } = "";
    [Column("action")] public string Action { get; set; } = "";
    [Column("entity")] public string Entity { get; set; } = "";
    [Column("gid")] public string Gid { get; set; } = "";
    [Column("result")] public string Result { get; set; } = "";
    [Column("detail_json")] public string DetailJson { get; set; } = "";
    [Column("created_at")] public long CreatedAt { get; set; }
}
