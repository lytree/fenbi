using System.ComponentModel.DataAnnotations;
using System.ComponentModel.DataAnnotations.Schema;

namespace QBank.Server.Data.Entities;

/// <summary>设备登记（docs/21 §3）：一台设备一个可吊销令牌，令牌同时进 tokens 表用于鉴权。</summary>
[Table("devices")]
public sealed class DeviceRow
{
    [Key, Column("device_id")] public string DeviceId { get; set; } = "";
    [Column("account_id")] public string AccountId { get; set; } = "";
    [Column("device_name")] public string DeviceName { get; set; } = "";
    [Column("platform")] public string Platform { get; set; } = "";
    [Column("app_version")] public string AppVersion { get; set; } = "";
    [Column("token")] public string Token { get; set; } = "";
    [Column("created_at")] public long CreatedAt { get; set; }
    [Column("last_seen_at")] public long LastSeenAt { get; set; }
    [Column("revoked_at")] public long RevokedAt { get; set; }
}
