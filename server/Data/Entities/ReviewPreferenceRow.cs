using System.ComponentModel.DataAnnotations.Schema;

namespace QBank.Server.Data.Entities;

/// <summary>账号级复习偏好；键值形式，避免每加一个开关就改表。</summary>
[Table("review_preferences")]
public sealed class ReviewPreferenceRow
{
    [Column("account_id")] public string AccountId { get; set; } = "";
    [Column("key")] public string Key { get; set; } = "";
    [Column("value")] public string Value { get; set; } = "";
    [Column("rev")] public int Rev { get; set; } = 1;
    [Column("updated_at")] public long UpdatedAt { get; set; }
}
