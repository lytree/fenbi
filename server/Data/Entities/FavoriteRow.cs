using System.ComponentModel.DataAnnotations.Schema;

namespace QBank.Server.Data.Entities;

[Table("favorites")]
public sealed class FavoriteRow
{
    [Column("question_gid")] public string QuestionGid { get; set; } = "";
    [Column("account_id")] public string AccountId { get; set; } = "";
    [Column("value")] public int Value { get; set; }
    [Column("rev")] public int Rev { get; set; } = 1;
    [Column("updated_at")] public long UpdatedAt { get; set; }
}
