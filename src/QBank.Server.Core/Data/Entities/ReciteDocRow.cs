using System.ComponentModel.DataAnnotations.Schema;

namespace QBank.Server.Data.Entities;

/// <summary>
/// 背诵内容（政治大纲 / 常识卡片 / 思维导图 / 词库）的整份覆盖文档。
/// 内置资产只读，用户编辑后的版本按账号 + subject 存一份 JSON。
/// </summary>
[Table("recite_docs")]
public sealed class ReciteDocRow
{
    [Column("deleted_at")] public long DeletedAt { get; set; }
    [Column("account_id")] public string AccountId { get; set; } = "";
    [Column("subject")] public string Subject { get; set; } = "";
    [Column("payload_json")] public string PayloadJson { get; set; } = "{}";
    [Column("rev")] public int Rev { get; set; }
    [Column("updated_at")] public long UpdatedAt { get; set; }
}
