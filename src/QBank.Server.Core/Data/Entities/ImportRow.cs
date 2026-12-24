using System.ComponentModel.DataAnnotations;
using System.ComponentModel.DataAnnotations.Schema;

namespace QBank.Server.Data.Entities;

/// <summary>导入解析任务（docs/21 §8）：服务端只产出候选与异常，不直接写题库。</summary>
[Table("imports")]
public sealed class ImportRow
{
    [Key, Column("import_id")] public string ImportId { get; set; } = "";
    [Column("account_id")] public string AccountId { get; set; } = "";
    [Column("device_id")] public string DeviceId { get; set; } = "";
    [Column("file_name")] public string FileName { get; set; } = "";
    /// <summary>parsing / ready / failed</summary>
    [Column("status")] public string Status { get; set; } = "parsing";
    [Column("candidates_json")] public string CandidatesJson { get; set; } = "[]";
    [Column("issues_json")] public string IssuesJson { get; set; } = "[]";
    [Column("result_json")] public string ResultJson { get; set; } = "";
    [Column("confirmed_at")] public long ConfirmedAt { get; set; }
    [Column("target_paper_gid")] public string TargetPaperGid { get; set; } = "";
    [Column("error")] public string Error { get; set; } = "";
    [Column("created_at")] public long CreatedAt { get; set; }
    [Column("updated_at")] public long UpdatedAt { get; set; }
}
