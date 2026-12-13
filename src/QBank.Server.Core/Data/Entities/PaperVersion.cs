using System.ComponentModel.DataAnnotations;
using System.ComponentModel.DataAnnotations.Schema;

namespace QBank.Server.Data.Entities;

[Table("paper_versions")]
public sealed class PaperVersion
{
    [Column("deleted_at")] public long DeletedAt { get; set; }
    [Key, DatabaseGenerated(DatabaseGeneratedOption.Identity), Column("id")]
    public long Id { get; set; }
    [Column("account_id")] public string AccountId { get; set; } = "";
    [Column("paper_gid")] public string PaperGid { get; set; } = "";
    [Column("title")] public string Title { get; set; } = "";
    /** publish = 发布 / 修改前的旧版；restore = 回滚前的旧版；manual = 手动存档 */
    [Column("reason")] public string Reason { get; set; } = "publish";
    [Column("saved_at")] public long SavedAt { get; set; }
    [Column("question_count")] public int QuestionCount { get; set; }
    [Column("payload_json")] public string PayloadJson { get; set; } = "{}";
}
