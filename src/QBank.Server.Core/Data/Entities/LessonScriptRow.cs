using System.ComponentModel.DataAnnotations;
using System.ComponentModel.DataAnnotations.Schema;

namespace QBank.Server.Data.Entities;

[Table("lesson_scripts")]
public sealed class LessonScriptRow
{
    [Key, Column("question_gid")] public string QuestionGid { get; set; } = "";
    [Column("account_id")] public string AccountId { get; set; } = "";
    [Column("script_json")] public string ScriptJson { get; set; } = "";
    [Column("content_version")] public string ContentVersion { get; set; } = "";
    [Column("rev")] public int Rev { get; set; } = 1;
    [Column("updated_at")] public long UpdatedAt { get; set; }
}
