using System.ComponentModel.DataAnnotations;
using System.ComponentModel.DataAnnotations.Schema;

namespace QBank.Server.Data.Entities;

/// <summary>删除记录的墓碑：避免另一端用旧草稿/旧记录把已删除会话复活。</summary>
[Table("record_tombstones")]
public sealed class RecordTombstoneRow
{
    [Key, Column("record_gid")] public string RecordGid { get; set; } = "";
    [Column("account_id")] public string AccountId { get; set; } = "";
    [Column("client_session_id")] public string ClientSessionId { get; set; } = "";
    [Column("deleted_at")] public long DeletedAt { get; set; }
    [Column("rev")] public int Rev { get; set; } = 1;
    [Column("created_at")] public long CreatedAt { get; set; }
}
