using System.ComponentModel.DataAnnotations.Schema;
using Microsoft.EntityFrameworkCore;

namespace QBank.Server.Data.Entities;

[Table("web_state"), PrimaryKey(nameof(AccountId), nameof(Key))]
public sealed class WebState
{
    [Column("account_id")] public string AccountId { get; set; } = "";
    [Column("key")] public string Key { get; set; } = "";
    [Column("value")] public string? Value { get; set; }
    [Column("rev")] public int Rev { get; set; }
}
