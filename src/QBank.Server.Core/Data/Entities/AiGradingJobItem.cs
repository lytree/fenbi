using System.ComponentModel.DataAnnotations;
using System.ComponentModel.DataAnnotations.Schema;
namespace QBank.Server.Data.Entities;
[Table("ai_grading_job_items")]
public sealed class AiGradingJobItem
{
    [Key, Column("id")] public string Id { get; set; } = "";
    [Column("job_id")] public string JobId { get; set; } = "";
    [Column("account_id")] public string AccountId { get; set; } = "";
    [Column("record_gid")] public string RecordGid { get; set; } = "";
    [Column("question_gid")] public string QuestionGid { get; set; } = "";
    [Column("base_rev")] public int BaseRev { get; set; }
    [Column("include_material")] public int IncludeMaterial { get; set; }
    [Column("report_mode")] public string ReportMode { get; set; } = "standard";
    [Column("authorized_fingerprint")] public string AuthorizedFingerprint { get; set; } = "";
    [Column("gateway_fingerprint")] public string GatewayFingerprint { get; set; } = "";
    [Column("specialized_essay")] public int SpecializedEssay { get; set; }
    [Column("essay_material_gids_json")] public string EssayMaterialGidsJson { get; set; }="[]";
    [Column("state")] public string State { get; set; } = "queued";
    [Column("attempts")] public int Attempts { get; set; }
    [Column("error_code")] public string ErrorCode { get; set; } = "";
    [Column("created_at")] public long CreatedAt { get; set; }
    [Column("updated_at")] public long UpdatedAt { get; set; }
}
