using System.ComponentModel.DataAnnotations.Schema;

namespace QBank.Server.Data.Entities;

/// <summary>History of a deleted source profile imported only as a result dependency.
/// No active profile or sync change is emitted. It cannot be resurrected by an old create.</summary>
[Table("study_pace_profile_dependencies")]
public sealed class PaceProfileDependency
{
    [Column("account_id")] public string AccountId { get; set; } = "";
    [Column("gid")] public string Gid { get; set; } = "";
}
