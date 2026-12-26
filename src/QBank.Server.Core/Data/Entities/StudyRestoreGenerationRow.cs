using System.ComponentModel.DataAnnotations.Schema;

namespace QBank.Server.Data.Entities;
[Table("study_restore_generation")]
public sealed class StudyRestoreGenerationRow
{
    [Column("id")] public int Id { get; set; }
    [Column("generation")] public string Generation { get; set; }="";
}